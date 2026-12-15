// SPDX-License-Identifier: Apache-2.0
// Run with node --test tests/tags.test.cjs. No router, root access or npm packages needed.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(process.env.LEASE_VIEW || path.join(__dirname,
	'../luci-app-static-lease/htdocs/luci-static/resources/view/static-lease.js'), 'utf8');
const rpc = { declare: () => () => {} };
const view = { extend: () => ({}) };
const load = new Function('uci', 'rpc', 'view', '_', source.replace(/return view\.extend\(/,
	'return { getGateway, getDns, migrateTag, removeHost, setHostOptions, syncHostOptions, ' +
	'parseIkuaiCSV, planImport, applyImport, buildIkuaiCSV }; view.extend('));

const mac = '02:00:00:00:00:10', id = 'sl_020000000010', gw = '192.168.1.2';
const host = { '.type': 'host', mac: [mac], ip: '192.168.1.10', name: 'test' };
const legacy = { ...host, networkid: id, dhcp_option: ['3,' + gw] };
const managed = { '.type': 'tag', static_lease: '1', dhcp_option: ['3,' + gw] };

function fixture(sections) {
	const data = structuredClone(sections);
	for (const [sid, section] of Object.entries(data))
		section['.name'] = sid;

	// When provided, exercise LuCI's actual in-memory UCI implementation as well.
	let next = 0;
	let uci = {
		get: (_, sid, opt) => data[sid]?.[opt],
		sections: (_, type) => Object.values(data).filter(s => !type || type === s['.type']),
		add(_, type, sid = 'new' + (++next)) {
			assert.ok(!data[sid], 'must not overwrite another UCI section');
			data[sid] = { '.name': sid, '.type': type };
			return sid;
		},
		set(_, sid, key, value) { data[sid][key] = value; },
		unset(_, sid, key) { delete data[sid][key]; },
		remove(_, sid) { delete data[sid]; }
	};
	if (process.env.LUCI_UCI) {
		uci = new Function('rpc', 'baseclass', fs.readFileSync(process.env.LUCI_UCI, 'utf8'))(
			rpc, { extend: x => x });
		uci.__init__();
		uci.state.values.dhcp = data;
		uci.createSID = () => 'new' + (++next);
	}

	return { ...load(uci, rpc, view, x => x),
		get: (sid, opt) => uci.get('dhcp', sid, opt) ?? null,
		all: type => uci.sections('dhcp', type) };
}

test('v1.1 reads, unchanged modal saves and CSV export are non-mutating', () => {
	const f = fixture({ h: legacy });
	const original = structuredClone(f.all());
	assert.equal(f.getGateway('h'), gw);
	f.syncHostOptions({ formvalue: (_, opt) => opt === '_gateway' ? gw : '' }, 'h');
	assert.match(f.buildIkuaiCSV(), /"192\.168\.1\.2"/);
	assert.deepEqual(f.all(), original);
});

test('migration retains the old ID after a MAC change and preserves the exact option list', () => {
	const options = ['option:router,' + gw, 'option:dns-server,1.1.1.1,8.8.8.8,9.9.9.9'];
	const h = { ...legacy, networkid: 'sl_0200000000ab_2', dhcp_option: options,
		tag: ['manual'], match_tag: ['!guest'], instance: 'main', force: '1', enable: '0' };
	const f = fixture({ h });
	const csv = f.buildIkuaiCSV();
	assert.equal(f.migrateTag('h'), true);
	assert.equal(f.migrateTag('h'), false);
	assert.deepEqual(f.get('h', 'tag'), ['manual', h.networkid]);
	assert.deepEqual(f.get('h', 'match_tag'), h.match_tag);
	assert.equal(f.get('h', 'enable'), '0');
	assert.equal(f.get('h', 'networkid'), null);
	assert.equal(f.get('h', 'dhcp_option'), null);
	for (const key of ['instance', 'force', 'dhcp_option'])
		assert.deepEqual(f.get(h.networkid, key), h[key]);
	assert.deepEqual(f.getDns('h'), ['1.1.1.1','8.8.8.8','9.9.9.9']);
	assert.equal(f.buildIkuaiCSV(), csv);
});

test('new hosts, editing, DNS-only and clearing preserve other host settings', () => {
	const f = fixture({ h: { ...host, tag: 'manual', networkid: 'office',
		match_tag: ['known'], dhcp_option: ['42,10.0.0.2'] } });
	f.setHostOptions('h', gw, '1.1.1.1', '8.8.8.8');
	assert.deepEqual(f.get('h', 'tag'), ['manual', id]);
	assert.equal(f.get(id, '.type'), 'tag');
	assert.equal(f.get(id, 'static_lease'), '1');
	assert.deepEqual(f.get(id, 'dhcp_option'), ['3,' + gw, '6,1.1.1.1,8.8.8.8']);
	f.setHostOptions('h', '', '9.9.9.9');
	assert.equal(f.all('tag').length, 1);
	assert.equal(f.getGateway('h'), '');
	assert.deepEqual(f.getDns('h'), ['9.9.9.9']);
	f.setHostOptions('h', '');
	assert.deepEqual(f.get('h', 'tag'), ['manual']);
	assert.equal(f.all('tag').length, 0);
	assert.deepEqual(f.get('h', 'dhcp_option'), ['42,10.0.0.2']);
	assert.equal(f.get('h', 'networkid'), 'office');
	assert.deepEqual(f.get('h', 'match_tag'), ['known']);
});

test('legacy conversion on editing uses the old ID and keeps manual tags', () => {
	const f = fixture({ h: { ...legacy, tag: ['extra'] } });
	f.setHostOptions('h', '10.0.0.1');
	assert.equal(f.get('h', 'networkid'), null);
	assert.deepEqual(f.get('h', 'tag'), ['extra', id]);
	assert.deepEqual(f.get(id, 'dhcp_option'), ['3,10.0.0.1']);
});

test('skip ambiguous, mixed, shared and colliding legacy entries', () => {
	for (const sections of [
		{ h: { ...legacy, networkid: 'sl_custom' } },
		{ h: { ...legacy, dhcp_option: ['3,' + gw, '42,10.0.0.2'] } },
		{ h: legacy, other: { ...host, tag: [id] } },
		{ h: legacy, other: { ...host, networkid: id } },
		{ h: legacy, other: { ...host, match_tag: ['!' + id] } },
		{ h: legacy, [id]: { '.type': 'tag', dhcp_option: ['6,1.1.1.1'] } }
	]) {
		const f = fixture(sections), original = structuredClone(f.all());
		assert.equal(f.migrateTag('h'), false);
		assert.deepEqual(f.all(), original);
	}
});

test('an unmarked manual tag is never adopted or deleted, even with an sl_ name', () => {
	const f = fixture({ h: { ...host, tag: [id] }, [id]: { '.type': 'tag', dhcp_option: ['42,10.0.0.1'] },
		other: { ...host, match_tag: [id + '_2'] } });
	f.setHostOptions('h', gw);
	assert.deepEqual(f.get('h', 'tag'), [id, id + '_3']);
	f.removeHost('h');
	assert.deepEqual(f.get(id, 'dhcp_option'), ['42,10.0.0.1']);
	assert.equal(f.get(id + '_3', '.type'), null);
});

test('edits split shared managed tags and deletion releases only the last reference', () => {
	const h = { ...host, tag: [id] };
	const f = fixture({ h, other: { ...h, ip: '192.168.1.11', mac: ['02:00:00:00:00:11'] }, [id]: managed });
	f.setHostOptions('h', '10.0.0.5');
	assert.equal(f.getGateway('h'), '10.0.0.5');
	assert.equal(f.getGateway('other'), gw);
	f.removeHost('h');
	assert.equal(f.all('tag').length, 1);
	f.removeHost('other');
	assert.equal(f.all('tag').length, 0);
});

test('extra DHCP options survive editing and clearing the managed gateway', () => {
	const f = fixture({ h: { ...host, tag: [id] }, [id]: { ...managed, dhcp_option: ['3,' + gw, '42,10.0.0.4'] } });
	f.setHostOptions('h', '10.0.0.1');
	f.setHostOptions('h', '');
	assert.deepEqual(f.get(id, 'dhcp_option'), ['42,10.0.0.4']);
	assert.deepEqual(f.get('h', 'tag'), [id]);
});

test('CSV merge updates legacy options and replacement removes stale owned tags', () => {
	const f = fixture({ h: legacy, manual: { '.type': 'tag' } });
	const apply = (ip, address, merge) => {
		const { rows } = f.parseIkuaiCSV('ip_addr,mac,gateway,dns1\r\n' + ip + ',' + address + ',' + gw + ',9.9.9.9\r\n');
		return f.applyImport(f.planImport(rows, merge), merge);
	};
	assert.equal(apply(host.ip, mac, true).update, 1);
	assert.deepEqual(f.get('h', 'tag'), [id]);
	assert.match(f.buildIkuaiCSV(), /"9\.9\.9\.9"/);
	assert.equal(apply('192.168.1.11', '02:00:00:00:00:11', false).removed, 1);
	assert.equal(f.get(id, '.type'), null);
	assert.equal(f.get('manual', '.type'), 'tag');
	assert.deepEqual(f.all('host')[0].tag, ['sl_020000000011']);
});

test('CSV merge preserves additional MACs, absent columns and disabled state', () => {
	const h = { ...legacy, enable: '0', mac: [mac, '02:00:00:00:00:11'],
		dhcp_option: ['3,' + gw, '6,1.1.1.1,8.8.8.8'] };
	const f = fixture({ h });
	const { rows } = f.parseIkuaiCSV('ip_addr,mac\n192.168.1.13,' + mac + '\n192.168.1.14,02:00:00:00:00:11');
	const plan = f.planImport(rows, true);
	assert.deepEqual(plan.map(p => p.action), ['update', 'skip']);
	assert.equal(f.planImport(rows, false)[0].row.gateway, null);
	f.applyImport(plan, true);
	assert.deepEqual(f.get('h', 'mac'), h.mac);
	assert.equal(f.get('h', 'ip'), '192.168.1.13');
	assert.equal(f.get('h', 'enable'), '0');
	assert.deepEqual(f.get('h', 'dhcp_option'), h.dhcp_option);
});

test('CSV rejects truncated data and unmatched quotes before applying', () => {
	const f = fixture({});
	const header = 'ip_addr,mac,gateway\n';
	assert.throws(() => f.parseIkuaiCSV(header + '"192.168.1.10,' + mac), /Unclosed/);
	const bad = f.parseIkuaiCSV(header + '192.168.1.10,' + mac);
	assert.equal(bad.errors.length, 1);
	assert.equal(bad.rows.length, 0);
});

test('shared legacy options are not overwritten by edits or import', () => {
	const f = fixture({ h: legacy, other: { '.type': 'host', tag: [id] } });
	f.setHostOptions('h', '10.0.0.1');
	assert.equal(f.getGateway('h'), gw);
	const { rows } = f.parseIkuaiCSV('ip_addr,mac,gateway\n192.168.1.10,' + mac + ',10.0.0.1');
	assert.equal(f.planImport(rows, true)[0].action, 'skip');
});

test('editing only the gateway retains all original DNS addresses and the alias', () => {
	const dns = 'option:dns-server,1.1.1.1,8.8.8.8,9.9.9.9';
	const f = fixture({ h: { ...legacy, dhcp_option: ['3,' + gw, dns] } });
	f.setHostOptions('h', '10.0.0.1', '1.1.1.1', '8.8.8.8');
	assert.deepEqual(f.get(id, 'dhcp_option'), ['3,10.0.0.1', dns]);
});

test('an explicit empty CSV value clears the gateway but retains absent DNS columns', () => {
	const f = fixture({ h: { ...legacy, dhcp_option: ['3,' + gw, '6,1.1.1.1'] } });
	const { rows } = f.parseIkuaiCSV('ip_addr,mac,gateway\n192.168.1.10,' + mac + ',');
	f.applyImport(f.planImport(rows, true), true);
	assert.equal(f.getGateway('h'), '');
	assert.deepEqual(f.getDns('h'), ['1.1.1.1']);
});

test('merging a DNS2-only CSV retains the existing primary DNS', () => {
	const f = fixture({ h: { ...legacy, dhcp_option: ['3,' + gw, '6,1.1.1.1,8.8.8.8'] } });
	const { rows } = f.parseIkuaiCSV('ip_addr,mac,dns2\n192.168.1.10,' + mac + ',9.9.9.9');
	f.applyImport(f.planImport(rows, true), true);
	assert.deepEqual(f.getDns('h'), ['1.1.1.1', '9.9.9.9']);
});
