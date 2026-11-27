# Filebridge-Lan 1.6.2-preview.2 验收记录

记录日期：2026-11-27
候选版本：**1.6.2-preview.2**
代码修复提交：`14bc49a903ed66f9237f441cddac660e61cc01d9`
最终待推送/tag 提交：本文件所在提交（以 `git rev-parse HEAD` 为准），与 .1 的构建提交分开记录
CI 安装包：`Filebridge-Lan_1.6.2-preview.2_x64-setup.exe`（大小/SHA-256 见 Draft 与最终报告）

本文件只记录验收事实与边界；不改变功能、协议、主机显式批准或 Public 门禁。

## 1. 本版本范围

相对 `1.6.2-preview.1`，本版本只修复安装器防火墙升级漏检：

- 安装前后使用同一套严格、结构化的规则检查；
- 校验唯一、启用、入站、Allow、`Domain,Private`、精确程序路径、TCP 42080 / UDP 42081；
- 该程序的启用入站 Allow 规则只允许两条；旧 Any/Public、禁用、重复、错误协议/端口、旧额外规则都会触发修复；
- 检查失败不会显示成功；合规时不提权。

应用功能、HTTP 协议、加密、大小限制、TTL、Public/Private 门禁未改变。

## 2. 自动化验证

在代码修复提交 `14bc49a` 上运行完整回归（版本提升前）：

| 命令 | 结果 |
|---|---|
| `npm run check:architecture` | `ARCHITECTURE_OK files=77 allowlist=0` |
| `npm run check` / `npm run build` | 通过 |
| `npm run test:hub` | `HUB_SMOKE_OK`、`RESUME_SMOKE_OK` |
| `npm run test:contract` | `HUB_CONTRACT_OK node/rust/both` |
| `npm run test:bridge` | `BRIDGE_SMOKE_OK` |
| `npm run test:connection` / `test:lan` / `test:clipboard` / `test:offsets` | 通过 |
| `npm run test:firewall` | `FIREWALL_INSTALLER_TEST_OK` |
| `npm run test:version` | `VERSION_OK 1.6.2-preview.1`（版本提升前） |
| `cargo test` / `cargo check` | 44 passed / 2 ignored；check 通过（仅既有 deprecation 警告） |
| `git diff --check` | 通过 |

防火墙 mock 场景共 10 个：正确规则、Any、Public、禁用、错误协议、错误端口、重复规则、旧额外
Any 规则、错误程序路径、紧凑 `Domain,Private`。测试使用 mock cmdlet，不读取/写入真实防火墙，
不执行 apply。

版本提升与文档提交后，由最终 tag 的 CI 再跑完整门禁；结果以最终报告/Draft 为准。

## 3. 人工验收状态

- `1.6.2-preview.1` 的宿主机 + Windows 虚拟机结果（Private 发现/显式批准/连接、Public 门禁、
  切回 Private 后新请求与连接）是**历史证据**，不能写成 .2 已重新验证。
- 本版本的安装器/UAC/升级场景**尚未运行**：未运行安装器、未修改宿主机防火墙/Defender、未启动虚拟机。
- 真实双物理机、本包完整传输/续传、本包 Safari、Public 切换精确计时仍待验收。

## 4. 必须由用户完成的安装器验收

建议在隔离虚拟机或专用测试机执行，至少覆盖：

1. **1.6.1 或 1.6.2-preview.1 → preview.2，规则已合规**：应无 UAC、无 PowerShell 窗口、无规则重建。
2. **存在旧 Any/Public 或 legacy 额外规则**：预检查失败，触发一次 UAC；apply 后只留下两条
   Domain/Private 规则，无额外 Any/Public 规则。
3. **取消 UAC / apply 被拒**：不得显示“已放行/专用 + 域”成功；规则保持原状或提示失败。
4. **干净机首次安装**：一次 UAC，生成两条正确规则。
5. **非管理员合规预检查**：标准用户可读取规则，不应因权限不足而误提权。
6. **真实规则属性/路径**：`Enabled`/`Profile` 实际值、安装路径含空格、PowerShell 5.1 与 BOM。
7. 安装后在 Public 网络确认 Hub 不可达，Private 下连接/显式批准正常。

## 5. 结论

- 代码与自动化回归具备进入 **v1.6.2-preview.2 Draft** 的条件。
- **不具备正式发布条件**：安装器/UAC/升级场景、真实双机、本包 Safari、完整传输/续传和 Public
  计时仍待人工验收。
- `v1.6.2-preview.1` 的 tag、Draft 和资产保持不变。
- 用户需要在隔离环境安装本 Draft 资产并完成上述检查后，才能决定是否发布。
