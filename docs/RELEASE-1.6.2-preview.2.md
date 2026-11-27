# Filebridge-Lan 1.6.2-preview.2

构建日期：2026-11-27
状态：**Draft 候选，未公开发布**

本版本在 `1.6.2-preview.1` 的基础上修复**安装器防火墙升级漏检**；应用功能、HTTP 协议、加密、
大小限制、TTL、Public/Private 门禁与主窗口行为均未改变。

## 安装器防火墙修复

旧逻辑（v1.6.1 与 1.6.2-preview.1 相同）在 NSIS 钩子里用 `netsh ... | findstr` 只匹配程序路径和
端口文本，没有核对 Profile / Enabled / Direction / Action，也不会发现同程序下的旧额外规则。
因此同路径、同端口的旧 `Any` 规则可能被误判为已配置，跳过修复却显示“专用 + 域”。

本版本改为：

- 安装前后都调用嵌入的 `install-firewall.ps1 -Mode check`，不再使用 `netsh` / `findstr` 文本匹配；
- 每条规则必须是唯一、启用、入站、Allow、`Profile=Domain,Private`、精确协议/端口、精确程序路径；
- 该可执行文件的启用入站 Allow 规则只能有两条（`Filebridge-Lan`、`Filebridge-Lan Discovery`）；
  旧 `filebridge-lan.exe` 的 Any/Public 规则、禁用规则、重复规则、错误协议/端口都会触发修复；
- 写入后用同一严格检查；失败分支不会显示“已放行/专用 + 域”成功文案；
- 已合规时不提权；只有缺失/不合规时才请求一次管理员授权。

## 自动化验证

| 命令 | 结果 |
|---|---|
| `npm run check:architecture` | 通过，77 文件，allowlist 0 |
| `npm run check` / `npm run build` | 通过 |
| `npm run test:hub` | `HUB_SMOKE_OK`、`RESUME_SMOKE_OK` |
| `npm run test:contract` | `HUB_CONTRACT_OK node/rust/both` |
| `npm run test:bridge` | `BRIDGE_SMOKE_OK` |
| `npm run test:connection` / `test:lan` / `test:clipboard` / `test:offsets` | 通过 |
| `npm run test:firewall` | `FIREWALL_INSTALLER_TEST_OK`（10 个 mock 场景） |
| `npm run test:version` | `VERSION_OK 1.6.2-preview.2` |
| `cargo test` / `cargo check` | 44 passed / 2 ignored；check 通过（仅既有 deprecation 警告） |
| `git diff --check` | 通过 |

防火墙 mock 场景：正确规则、Any、Public、禁用、错误协议、错误端口、重复规则、旧额外 Any 规则、
错误程序路径、紧凑 `Domain,Private`。测试不读取/写入真实防火墙，不执行 apply。

## 人工验收状态

- `1.6.2-preview.1` 的宿主机 + Windows 虚拟机结果（Private 发现/显式批准/连接、Public 门禁、
  切回 Private 后新请求与连接）是**历史证据**；本版本没有重新执行该环境验证。
- 本版本的安装器/UAC/升级场景**尚未在隔离环境运行**：未运行安装器、未改宿主机防火墙/Defender。
- 真实双物理机、本包完整传输/续传、本包 Safari、Public 切换精确计时仍待验收。

安装器特别需要复核：合规规则升级应无 UAC；旧 Any/Public 或 legacy 规则应触发一次提权并只留下
两条 Domain/Private 规则；取消 UAC 不得显示成功；非管理员应能完成合规预检查。

## 安全边界

- 局域网 HTTP 明文；配对码/token 是访问控制，不是内容加密；只在可信专用网络使用。
- 不要把 42080 暴露到公网；防火墙只放行 Domain/Private 的 TCP 42080 + UDP 42081。
- 跨网络 Relay 只保存 AES-GCM 密文，需要自建 HTTPS Relay，仍是实验性。
- 安装包未签名，Windows SmartScreen 可能提示“未知发布者”。

## 构建与发布

- 由 Release workflow 从 `v1.6.2-preview.2` 构建
  `Filebridge-Lan_1.6.2-preview.2_x64-setup.exe` 并生成 **Draft**；不发布、不设置 Latest。
- `v1.6.2-preview.1` 的 tag、Draft 和资产保持不变。
- 安装包 SHA-256 见 Draft 资产与最终交付报告；本文件不预先写入 CI 资产哈希。
