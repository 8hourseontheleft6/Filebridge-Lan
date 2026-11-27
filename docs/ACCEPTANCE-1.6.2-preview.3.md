# Filebridge-Lan 1.6.2-preview.3 验收记录

记录日期：2026-11-28
候选版本：**1.6.2-preview.3**
N+1 修复提交：`43cdfbb`（完整哈希以本文件所在提交的父提交为准）
最终待推送/tag 提交：本文件所在提交（以 `git rev-parse HEAD` 为准）
CI 安装包：`Filebridge-Lan_1.6.2-preview.3_x64-setup.exe`（大小/SHA-256 见 Draft 与最终报告）

本文件只记录验收事实与边界；不改变功能、协议、主机显式批准或 Public 门禁。

## 1. 本版本范围

修复 `1.6.2-preview.2` 安装器在规则较多的机器上静默升级后长时间不退出、留下两个 PowerShell
子进程执行 `-Mode check` 的问题：

- `Test-ProgramAllowRules` 先一次性 `Get-NetFirewallApplicationFilter -Program $resolvedExe`；
- 只解析关联规则，去重后仍要求该程序只有两条启用、入站、Allow、`Domain,Private` 的规则；
- 协议/端口/精确路径与原有严格条件不变；
- check 与 apply 使用同一函数；post-apply 失败不会显示成功。

应用功能、HTTP 协议、加密、大小限制、TTL、Public/Private 门禁未改变。

## 2. 自动化验证

在修复提交上运行完整回归：

| 命令 | 结果 |
|---|---|
| `npm run check:architecture` | `ARCHITECTURE_OK files=77 allowlist=0` |
| `npm run check` / `npm run build` | 通过 |
| `npm run test:hub` | `HUB_SMOKE_OK`、`RESUME_SMOKE_OK` |
| `npm run test:contract` | `HUB_CONTRACT_OK node/rust/both` |
| `npm run test:bridge` | `BRIDGE_SMOKE_OK` |
| `npm run test:connection` / `test:lan` / `test:clipboard` / `test:offsets` | 通过 |
| `npm run test:firewall` | `FIREWALL_INSTALLER_TEST_OK`（11 个场景） |
| `npm run test:version` | 版本提升前 `VERSION_OK 1.6.2-preview.2` |
| `cargo test` / `cargo check` | 44 passed / 2 ignored；check 通过（仅既有 deprecation 警告） |
| `git diff --check` | 通过 |

N+1 回归断言：

- `Get-NetFirewallRule` 的全量调用（无 `-DisplayName`/filter）计数为 **0**；
- `Get-NetFirewallApplicationFilter -Program` 恰好 **1** 次；
- 500 条无关规则下，mock 对每条旧式 per-rule Program 查询加 20ms 延迟，check 仍在 **6 秒内**退出；
- 其余 10 个规则场景（正确、Any、Public、禁用、错误协议/端口、重复、旧额外 Any、错误路径、紧凑 profile）保持通过。

测试使用 mock cmdlet，不读取/写入真实防火墙、不执行 apply、不运行安装器。

版本提升后由最终 tag 的 CI 再跑完整门禁；结果以最终报告/Draft 为准。

## 3. 人工验收状态

- `1.6.2-preview.2` 已在宿主机升级成功：应用显示 Preview 2，`/api/info` 返回 `1.6.2-preview.2`，
  42080/TCP、42081/UDP 正常，最终只有两条本程序启用的 Domain/Private 入站 Allow 规则，另有两条
  Public Block 规则；但安装器静默升级后数分钟不退出并留下两个 PowerShell 子进程。该现象已在本版本修复。
- **本版本安装器尚未运行**；未启动虚拟机，未修改宿主机防火墙/Defender。
- 真实双物理机、本包 Safari、完整传输/续传、Public 切换精确计时仍待验收。

## 4. 必须由用户复核的安装退出场景

1. 从 `1.6.1` / `1.6.2-preview.1` / `1.6.2-preview.2` 升级到 `.3`：安装器应在合理时间内退出，
   不留下执行 `-Mode check` 的 PowerShell 子进程。
2. 规则已合规：无 UAC、无 PowerShell 窗口、无规则重建，安装器正常退出。
3. 存在旧 Any/Public/legacy 额外规则：触发一次 UAC，apply 后只留下两条 Domain/Private 规则，
   安装器正常退出。
4. 取消 UAC / apply 被拒：不得显示成功，安装器不得挂起。
5. 非管理员合规预检查不应因权限不足而误提权。
6. 安装后在 Public 下确认 Hub 不可达，Private 下显式批准/连接正常。

## 5. 结论

- 代码与自动化回归具备进入 **v1.6.2-preview.3 Draft** 的条件。
- **不具备正式发布条件**：真实安装器退出、UAC/升级、双物理机、本包 Safari、完整传输/续传和
  Public 计时仍待人工验收。
- `v1.6.2-preview.1` 与 `v1.6.2-preview.2` 的 tag、Draft 和资产保持不变。
- 用户需在隔离环境安装本 Draft 资产并确认安装器正常退出后，才能决定是否发布。
