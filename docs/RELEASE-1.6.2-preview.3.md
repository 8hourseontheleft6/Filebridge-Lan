# Filebridge-Lan 1.6.2-preview.3

构建日期：2026-11-28
状态：**Draft 候选，未公开发布**

本版本修复 `1.6.2-preview.2` 安装器在规则较多的机器上静默升级后长时间不退出、留下两个
PowerShell 子进程执行 `-Mode check` 的问题。应用功能、HTTP 协议、加密、大小限制、TTL、
Public/Private 门禁与主窗口行为均未改变。

## 安装器检查修复

`install-firewall.ps1` 的 `Test-ProgramAllowRules` 原来先枚举全部 `Get-NetFirewallRule`，
再对每条规则调用一次 `Get-NetFirewallApplicationFilter`，属于 N+1 全量查询；规则多时导致
安装器假死。

本版本改为：

- 先用一次 `Get-NetFirewallApplicationFilter -Program $resolvedExe` 定位该程序的过滤器；
- 只解析这些过滤器关联的规则，并按规则去重；
- 仍然要求该程序只有两条启用、入站、Allow、`Domain,Private` 的规则，协议/端口/路径精确；
- check 与 apply 使用同一个 `Test-ProgramAllowRules`；post-apply 校验失败不会显示成功；
- 已合规时不提权，只有缺失/不合规才请求一次管理员授权。

## 自动化验证

| 命令 | 结果 |
|---|---|
| `npm run check:architecture` | 通过，77 文件，allowlist 0 |
| `npm run check` / `npm run build` | 通过 |
| `npm run test:hub` | `HUB_SMOKE_OK`、`RESUME_SMOKE_OK` |
| `npm run test:contract` | `HUB_CONTRACT_OK node/rust/both` |
| `npm run test:bridge` | `BRIDGE_SMOKE_OK` |
| `npm run test:connection` / `test:lan` / `test:clipboard` / `test:offsets` | 通过 |
| `npm run test:firewall` | `FIREWALL_INSTALLER_TEST_OK`（11 个场景，含 500 条无关规则耗时断言） |
| `npm run test:version` | `VERSION_OK 1.6.2-preview.3` |
| `cargo test` / `cargo check` | 44 passed / 2 ignored；check 通过（仅既有 deprecation 警告） |
| `git diff --check` | 通过 |

防火墙回归新增断言：

- 不再调用无 `-DisplayName` 的全量 `Get-NetFirewallRule`（`all-rule` 计数为 0）；
- `Get-NetFirewallApplicationFilter -Program` 恰好调用 1 次；
- 500 条无关规则下 check 在 6 秒内退出（mock 对每条旧式 Program 查询人为加 20ms 延迟）；
- 其余 10 个场景（正确、Any、Public、禁用、错误协议/端口、重复、旧额外 Any、错误路径、紧凑 profile）保持不变。

测试使用 mock cmdlet，不读取/写入真实防火墙、不执行 apply、不运行安装器。

## 人工验收状态

- `1.6.2-preview.2` 的宿主机升级成功、规则正确，但安装器静默升级后长时间不退出；该现象已在本版本修复，
  但**本版本安装器尚未实际运行**。
- 安装器/UAC/升级、真实双物理机、本包 Safari、完整传输/续传、Public 切换精确计时仍待验收。
- 未修改宿主机防火墙/Defender，未启动虚拟机，未设置 Latest，未正式发布。

## 仍需用户复核

1. 从 `1.6.1` 或 `1.6.2-preview.1` / `.2` 升级到 `.3`：安装器应在合理时间内退出，不留下执行
   `-Mode check` 的 PowerShell 子进程。
2. 规则已合规时无 UAC、无 PowerShell 窗口；旧 Any/Public/legacy 规则触发一次 UAC 并只留下两条
   Domain/Private 规则；取消 UAC 不得显示成功。
3. 安装后在 Public 网络确认 Hub 不可达，Private 下显式批准/连接正常。
4. 真实双物理机、本包 Safari、完整传输/续传、Public 切换计时仍按证据记录，不能写成已通过。

## 安全边界

- 局域网 HTTP 明文；配对码/token 是访问控制，不是内容加密；只在可信专用网络使用。
- 不要把 42080 暴露到公网；防火墙只放行 Domain/Private 的 TCP 42080 + UDP 42081。
- 跨网络 Relay 只保存 AES-GCM 密文，需要自建 HTTPS Relay，仍是实验性。
- 安装包未签名，Windows SmartScreen 可能提示“未知发布者”。

## 构建与发布

- 由 Release workflow 从 `v1.6.2-preview.3` 构建
  `Filebridge-Lan_1.6.2-preview.3_x64-setup.exe` 并生成 **Draft**；不发布、不设置 Latest。
- `v1.6.2-preview.1` 与 `v1.6.2-preview.2` 的 tag、Draft 和资产保持不变。
- 安装包 SHA-256 见 Draft 资产与最终交付报告。
