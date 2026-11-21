# Filebridge-Lan 1.6.2-preview.1

发布日期：2026-11-21

这是**架构维护 Preview**，不新增产品功能、不做视觉改版。目标是完成前端 Relay 分层、Rust/Node Hub
按职责拆分，并把 Node/Rust 协议一致性纳入可重复的契约测试。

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

## 仍需人工验收

- 两台真实 Windows 电脑：发现、主机批准、文件传输；
- 当前构建在真实 iPhone Safari：扫码、分块上传、取消/续传；
- Public/未知网络门禁与切回 Private 的自动恢复；
- 本轮 NSIS 安装包的 UAC/防火墙规则（仅 Domain/Private）；
- Relay 真实 WAN（仍为实验性，未验证）。

自动化通过不等于以上真机/安装包验收通过；此前 Safari 结论属于历史构建证据。

## 安全边界

- 局域网 HTTP 明文；配对码/token 是访问控制，不是内容加密；只在可信专用网络使用。
- 不要把 42080 暴露到公网；防火墙规则只放行 Domain/Private。
- 跨网络 Relay 只保存 AES-GCM 密文，需要自建 HTTPS Relay，仍是实验性。
- 安装包未签名，Windows SmartScreen 可能提示“未知发布者”。

## 构建与安装

- 本地构建：`npm run build && npm run tauri build`
- 产物：`src-tauri/target/release/bundle/nsis/Filebridge-Lan_1.6.2-preview.1_x64-setup.exe`
- 本 Preview 不自动安装、不推送、不打 tag、不创建 Release；SHA-256 见最终报告。
