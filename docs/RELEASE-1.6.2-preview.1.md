# Filebridge-Lan 1.6.2-preview.1

构建日期：2026-11-21
验收更新：2026-11-27
状态：**未发布**（CI Draft 验收中）

这是**架构维护 Preview**，不新增产品功能、不做视觉改版。目标是完成前端 Relay 分层、Rust/Node Hub
按职责拆分，并把 Node/Rust 协议一致性纳入可重复的契约测试。

## 候选资产

| 项 | 值 |
|---|---|
| 版本 | `1.6.2-preview.1` |
| 本地安装包构建 commit | `4b35eee6a2039b3fd4fbbe2c386204ea8f5f2542` |
| 最终待推送提交 | 本文件所在提交（以 `git rev-parse HEAD` 为准），与本地包构建提交分开记录 |
| 本地安装包 | `src-tauri/target/release/bundle/nsis/Filebridge-Lan_1.6.2-preview.1_x64-setup.exe` |
| 大小 | 5,770,115 字节（5.5 MB） |
| SHA-256 | `9CCE728A8BB9909A6F2D489263385204AE36E2510F23D052B5EE1C05AD37C903` |
| 签名 / 发布状态 | 未签名；未打 tag、未推送、未创建 Release |

候选版本未被占用：本地与远端均无 `v1.6.2*` tag，未覆盖任何旧资产。


## 本版本改动

### Relay 前端分层

- `src/relay/` 归入 `src/features/relay/`：`relayApi`（HTTP 唯一出口）、`crypto`（AES-GCM 分片）、
  `types`、`relayService`、`useRelayTransfer`、`RelaySendPanel` / `RelayReceivePanel`。
- `RelayTransfer.tsx` 604 → 110 行，只组合警告、tab 与两个面板。
- 4 MB 分片、AES-GCM 参数、密钥生成/传递、token 权限、TTL、配额、限流、SHA-256 校验均未改。
- 新增 9 个 relayService 测试：分片顺序与链接、加密往返、取消、篡改分片、大小与哈希不匹配、
  配置规则、元数据查询。
- 取消、卸载 abort、对象 URL 60s 后 revoke 与定时器清理已纳入 controller。

### Rust Hub 按职责拆分

`src-tauri/src/hub.rs` → `src-tauri/src/hub/`：

| 模块 | 职责 |
|---|---|
| `mod.rs` | 共享状态/类型、路由、serve 生命周期、测试 |
| `auth.rs` | 配对码、pair/session、bearer token、Host/Origin |
| `connect.rs` | 连接请求、主机批准/拒绝、pending/限流 |
| `clipboard.rs` | 文字同步读/写/清空/开关 |
| `uploads.rs` | 流式上传、分块续传、状态/取消、诊断 |
| `files.rs` | 列表、下载/Range、删除、文件名清洗 |
| `events.rs` | SSE 与 heartbeat |

HTTP 状态码、错误码、大小限制、TTL、offset、Range、Public/Private 门禁均未改。

### Node Hub 按职责拆分

`server/hub.mjs` 1281 → 61 行入口；业务进入 `server/hub/{state,http,network,security,connect,clipboard,uploads,files,events,router}.mjs`。
Node/Rust 保持同一协议，不强行共享代码结构。

### 双端契约测试

新增 `npm run test:contract`：同一套断言分别启动 Node 与 Rust Hub（随机端口、临时数据目录），覆盖：

- `/api/info` 版本、401、失效 token、Host/Origin 拒绝；
- 主机批准前无 token、批准、拒绝、过期、重复决定、pending 上限；
- 文件上传、409 真实 offset、续传、完成、SHA-256、列表、下载、Range、删除；
- 剪贴板大小、去重、source、开关与错误码；
- SSE `upload` 事件与 5s heartbeat。

契约首轮发现并修复两个真实差异：

- Rust `POST /api/connect/requests` 返回 200 → **201**，与 Node 和创建语义一致；
- Rust 分块上传 409 响应补上 **`offset`** 字段，恢复 `docs/HTTP-HUB.md` 已写明的契约。

### 测试可靠性

- Rust TCP/UDP 端口冲突测试改用空闲临时端口；`FILEBRIDGE_DISCOVERY_PORT` 由 guard 恢复。
- 本机运行中的 FileBridge（UDP 42081）不再干扰 `cargo test`。

## 自动化验证

| 命令 | 结果 |
|---|---|
| `npm run check:architecture` | 通过，77 文件，allowlist 0 |
| `npm run check` / `npm run build` | 通过 |
| `npm run test:api` | 21/21 |
| `npm run test:features` | 93/93 |
| `npm run test:connection` / `test:offsets` / `test:clipboard` / `test:lan` | 通过 |
| `npm run test:hub` | `HUB_SMOKE_OK`、`RESUME_SMOKE_OK` |
| `npm run test:contract` | `HUB_CONTRACT_OK node`、`rust`、`both` |
| `npm run test:bridge` | `BRIDGE_SMOKE_OK` |
| `npm run test:version` | `VERSION_OK 1.6.2-preview.1` |
| `cargo test` / `cargo check` | 44 passed / 2 ignored；check 通过（仅既有 deprecation 警告） |
| `git diff --check` | 通过 |

## 人工验收（Codex 回传，2026-11-27）

环境是**宿主机 + Windows 虚拟机，两端同版本 1.6.2-preview.1**；不是两台真实物理机。

| 场景 | 结果 |
|---|---|
| Private 下附近发现、主机显式批准、连接 | 通过（同版本 UI） |
| 虚拟机切到 Public 后 Hub 不可达 | 通过；宿主机无需刷新即显示「主机服务不可用」、离线缓存标记、上传禁用 |
| 切回 Private | 出现新的连接请求；手动复测连接可用；远端文件页显示「已连接」、上传入口可用 |

边界说明：

- **不是免批准自动恢复**：切回 Private 后仍出现新的连接请求，主机显式批准机制未改变。
- **不是独立计时的 5 秒验收**：没有测量切 Public/切回 Private 的耗时，不能把 5 秒阈值写成本包实测。
- **旧页一度仍显示离线**只记录为当时的页面状态，不据此判定整体重连失败。
- **不是真实双物理机、不是本包 Safari、不是本包实际文件传输**；历史 Safari 成功只作为历史证据。
- API 层的自动化验证（Hub/契约测试）不等于两台主机之间的真实传输。

完整矩阵、待确认项与 CI Draft 清单见
[ACCEPTANCE-1.6.2-preview.1.md](ACCEPTANCE-1.6.2-preview.1.md)。

## 仍待人工验收

- 两台真实 Windows 电脑：发现、显式批准、实际文件传输；
- 本候选包的完整上传/下载/取消/续传；
- 当前构建在真实 iPhone Safari 的扫码与 Safari fetch+Blob 上传；
- Public 切换的实测计时（切到不可用、切回恢复）；
- 本包 NSIS 安装器的 UAC/防火墙（仅 Domain/Private）；
- Relay 真实 WAN（仍为实验性，未验证）。

## CI Draft 执行顺序（用户已确认推进）

1. 确认工作区干净；本地安装包构建提交为 `4b35eee`，最终待推送提交以 `git rev-parse HEAD` 为准。
2. 用户已确认允许正常推送 `main`；push 后确认新 HEAD 的 CI 全绿，特别是 `npm run test:contract`。
3. CI 全绿后，才为**同一个提交**创建并推送 tag `v1.6.2-preview.1`；不覆盖旧 tag、Release 或资产。
4. 现有 Release workflow 构建 NSIS 并生成 Draft，记录 CI 资产 commit、大小、SHA-256，并与本地包
   `9CCE728A8BB9909A6F2D489263385204AE36E2510F23D052B5EE1C05AD37C903` 对比；不同则记录原因，不静默替换。
5. 下载 CI 资产核对版本/未签名状态；安装、UAC/防火墙检查仍为人工待办。
6. 确认 Draft `draft=true`、`prerelease=true`、tag 指向已通过 CI 的提交；保持 Draft，等最终确认。


## 安全边界

- 局域网 HTTP 明文；配对码/token 是访问控制，不是内容加密；只在可信专用网络使用。
- 不要把 42080 暴露到公网；防火墙规则只放行 Domain/Private。
- 跨网络 Relay 只保存 AES-GCM 密文，需要自建 HTTPS Relay，仍是实验性。
- 安装包未签名，Windows SmartScreen 可能提示“未知发布者”。

## 构建与安装

- 本地构建：`npm run build && npm run tauri build`
- 产物：`src-tauri/target/release/bundle/nsis/Filebridge-Lan_1.6.2-preview.1_x64-setup.exe`
- 本 Preview 不自动安装、不推送、不打 tag、不创建 Release；本地包 SHA-256 见上表。
