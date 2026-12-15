# luci-app-static-lease

OpenWrt / ImmortalWrt 的 LuCI 插件：**DHCP 静态分配，并可为每台设备单独指定网关和 DNS**。

想让手机走旁路由、电视走主路由，可以在插件中为每台设备填写网关和 DNS。插件负责创建和维护 dnsmasq 标签。自 v1.2.0 起，新标签也会显示在原生 LuCI 的 **网络 → DHCP/DNS → 静态地址分配 → 标签** 列。

![screenshot](docs/screenshot.jpg)

[English](#english)

## 功能

- 静态分配列表：主机名称、终端 IP、终端 MAC、网关、接口、首选 DNS、备选 DNS、备注、状态
- 每行编辑 / 启用·停用 / 删除；勾选多行后批量启用、停用、删除
- **兼容爱快的导入导出**（CSV），见下文
- 网关、DNS 留空时使用 DHCP 服务器（接口）的默认值；两者可以只设其中一个
- DHCP 终端列表：实时显示当前租约，一键“转为静态”
- 接口列根据 IP 自动判断（dnsmasq 本来就只在 IP 所属网段的接口上应用静态分配）
- 中文界面

## 爱快导入导出

- **导入**：在爱快 *DHCP 服务端 → DHCP 静态分配 → 导出* 得到 `dhcp_static.csv`，在插件里点“导入”选择该文件。导入前会显示预览，每行标明新增、更新或跳过及原因。
  - 勾选“合并到当前数据”（默认）：按 MAC 更新，保留同一条目中的其他 MAC。若 CSV 缺少网关、DNS 或启用状态列，合并时沿用旧值。已有列里的空网关或空 DNS 表示清空相应选项。IP 已被占用、MAC 对应多条记录或同一条记录被重复更新时，预览会注明跳过原因。
  - 不勾选：先删除当前全部静态分配，再导入文件内容。
  - `(none)` 视为没有主机名；dnsmasq 不接受的主机名（含中文、空格等）会放进备注；爱快的接口列（`lan1`/`auto`）会忽略，接口由 IP 自动决定。
  - 导入只是暂存，点“保存并应用”后才生效。
- **导出**：生成与爱快相同格式的 CSV（同样的列、引号、URL 编码和 CRLF 换行，接口写 `auto`），可以直接导回爱快。

## 从 v1.0 或 v1.1 升级

安装新版和打开插件页面都不会自动改写 `/etc/config/dhcp`。旧的 `networkid` 仍可读取和导出。原生 LuCI 的“标签”列读取的是 `host.tag`，所以旧记录在迁移前可能仍显示为空。

1. 进入 **网络 → DHCP 静态分配**，点击 **迁移旧标签**。
2. 核对预览中的设备和原标签名。确认后只会暂存变更。可在原生 LuCI 的“静态地址分配”页检查“标签”列。
3. 核对待应用的更改后，再点 **保存并应用**。应用 DHCP 配置可能触发服务重载，网络使用中可暂缓操作。

迁移保留原标签名，即使设备换过 MAC，也不会按新 MAC 重命名。单独修改兼容条目的网关或 DNS 时会同时转换该条目。旧标签被多处引用、与已有配置段重名、混有其他 DHCP 选项或无法识别时，批量迁移会跳过。旧版没有记录标签归属，迁移前请确认预览中没有同样使用 `sl_` 命名规则的手工配置。

下面是 ImmortalWrt 虚拟机的原生页面。第一台设备保留了原有的 `manual` 标签，第二台仅使用插件标签，第三台沿用默认网关和 DNS。

![原生 LuCI 静态地址分配中的标签](docs/native-tags.png)

## 原理与兼容性

所有配置都保存在 `/etc/config/dhcp` 中。插件为需要单独下发网关或 DNS 的主机写入 `list tag`，并创建同名的 `config tag`。以下示例为一台设备指定网关和两台 DNS 服务器。

```
config host
	option name 'lab10'
	list mac '02:00:00:00:00:10'
	option ip '192.168.1.10'
	list tag 'sl_020000000010'

config tag 'sl_020000000010'
	option static_lease '1'
	list dhcp_option '3,192.168.1.2'
	list dhcp_option '6,192.168.1.3,192.168.1.4'
```

- `tag` 为命中的主机设置标签。`match_tag` 是筛选条件，插件不会改动它。无需把生成的名称填入“匹配标签”。
- `static_lease` 标识插件创建的标签段，仅供插件管理使用。网关和 DNS 由 dnsmasq 原生处理，卸载插件后配置仍然有效。
- 插件保留手工标签和其他 DHCP 选项。通过插件清空网关及 DNS 或删除主机后，插件会清理不再被引用且没有其他选项的自管标签段。直接从原生页删除主机可能留下未使用的标签段。
- `enable '0'` 停用静态分配，设备可按普通动态客户端请求地址。

## 安装

### 直接装 ipk

从 Releases 下载 `luci-app-static-lease_*_all.ipk` 和 `luci-i18n-static-lease-zh-cn_*_all.ipk`（与架构无关），上传到路由器后执行：

```sh
opkg install luci-app-static-lease_*_all.ipk luci-i18n-static-lease-zh-cn_*_all.ipk
```

入口：**网络 → DHCP 静态分配**。

### 编进固件

把仓库里的 `luci-app-static-lease` 目录放进源码的 `package/`（不需要加 feeds）：

```sh
git clone https://github.com/tcpqueue/luci-app-static-lease.git /tmp/sl
cp -a /tmp/sl/luci-app-static-lease package/
make menuconfig   # LuCI → Applications → luci-app-static-lease
make package/luci-app-static-lease/compile
```

也可以把它放进 LuCI feed 的 `applications/` 目录，Makefile 会自动识别两种位置。

## 验证

- 在项目根目录执行 `node --test tests/tags.test.cjs`，使用 Node.js 22 即可，不需要 npm 依赖或路由器。
- v1.2.0 在 ImmortalWrt 24.10.4 x86_64 虚拟机中验证了旧版升级、原生 LuCI 的标签显示、编辑和删除。对比迁移前后的 DHCP OFFER 和 ACK，三台模拟设备的 IP、网关及 DNS 保持一致。

## 限制

- 只处理 IPv4（DHCPv4 的选项 3 和 6）。
- 导入导出只支持爱快的 CSV 格式（不支持 TXT）。
- 一条静态分配有多个 MAC 时，导出只写第一个。
- 已经拿到租约的设备要等续租或重新连接后才会拿到新的网关和 DNS。

## 许可证

Apache-2.0

---

## English

LuCI app for OpenWrt / ImmortalWrt: DHCP static leases with an optional **per-host gateway and DNS servers**.

New entries use a host's `list tag` and a named `config tag` in `/etc/config/dhcp`. The tag is visible in LuCI under **Network → DHCP and DNS → Static Leases**. The app leaves `match_tag` alone. Removing the app leaves the dnsmasq configuration in place.

Older `networkid` entries still work. Installation does not migrate them. **Migrate legacy tags** previews compatible entries before staging changes. Check the list before applying, as older releases had no ownership marker. Changing a compatible lease's gateway or DNS also converts that lease. Bulk migration skips shared IDs, conflicting section names and mixed DHCP options.

It can also import and export the iKuai "DHCP static allocation" CSV format (merge or replace), and supports bulk enable / disable / delete.

Menu: **Network → DHCP Static Leases**. License: Apache-2.0.
