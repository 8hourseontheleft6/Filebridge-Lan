# 前端架构与迁移边界

> 状态：**迁移完成（1.6.2-preview.3）**。本文件描述目标分层、当前真实状态、临时例外清单和迁移规则。
> 1.6.1 稳定基线（HEAD `924842b`）是本次重构的起点；F–I 完成后 allowlist 仍为 0。

## 1. 分层与依赖方向

```text
UI 组件（components / 各 feature 的 *.tsx）
   │ 只显示状态、收集输入、调用 controller 提供的 action
   ▼
Feature Hook / Controller（use*.ts）
   │ 组合 service、管理 effect 生命周期（轮询、SSE、清理）
   ▼
Application Service（*Service.ts）
   │ 业务规则：状态转换、重试、续传、同步、错误映射、去重
   ▼
API Client（*Api.ts） / Platform Adapter（platform/*）
   │ HTTP 细节：URL、header、超时、状态码；Tauri invoke 只在这里
   ▼
Node Hub / Rust Hub（同一 HTTP 契约）
```

依赖必须单向：上层可以 import 下层，下层**不得**反向 import 上层。

| 层 | 允许 | 禁止 |
|---|---|---|
| `src/components/**` | 通用展示组件、props、样式 | `fetch`/`invoke`/`EventSource`/`API_BASE`、业务状态机 |
| `src/features/**/use*.ts` | React hooks、effect 生命周期、调用 service | 直接拼 HTTP、直接 `invoke`、解释状态码 |
| `src/features/**/*Service.ts` | 业务规则、重试/续传/同步、错误映射 | import react、import 组件、直接 `fetch`/`invoke` |
| `src/features/**/*Api.ts` | `fetch`、URL、header、超时、JSON 解析 | 业务规则、hook、组件 |
| `src/api/**` | 通用 `httpClient`、`ApiError`、各领域 API 模块 | import react/features/components/http |
| `src/platform/**` | 运行环境判断、`API_BASE`、**唯一** Tauri invoke / listen 入口 | 业务规则、import react/features |

## 2. 状态码与错误归属

- **API 层**把 HTTP 响应转换成 `ApiError`（`status` + 业务 `code` + 服务端 message），并区分 timeout / network / invalid-json。
- **Service 层**决定业务语义：401 token 失效要清理什么、409 offset 冲突如何续传、413 大小上限、429 限流提示。
- **Controller**把错误转成界面状态（notice/error），**组件**只渲染字符串。
- 组件内不得出现 `response.status === 401` 这类判断。

`ApiError` 统一保留服务端 `error` 字段（例如 `clipboard_rate_limited`、`upload_offset_mismatch`），不允许吞掉后重新拼字符串。

## 3. 当前真实状态（迁移起点）

### 3.1 已存在、必须保留复用的边界

| 模块 | 职责 | 迁移后去向 |
|---|---|---|
| `src/lib/clipboard.ts` | 剪贴板纯函数（大小、去重、错误文案、系统剪贴板判断） | `features/clipboard/clipboardService.ts` 复用 |
| `src/lib/uploadOffsets.ts` | offset 校正纯函数 | `features/uploads/` 复用 |
| `src/lib/connectionMonitor.ts` | 心跳陈旧、探测失败阈值 | `features/connection/` 复用 |
| `src/http/connect.ts` | 连接请求 HTTP | `api/connectionApi.ts` |
| `src/features/relay/relayApi.ts` | Relay HTTP 唯一出口 | 已归入 `features/relay`（阶段 F） |
| `src-tauri/src/hub/`（mod/auth/connect/clipboard/uploads/files/events） | Rust Hub 已按职责拆分 | 保留，服务化后继续复用 |

### 3.2 仍承担过多职责的文件

| 文件 | 行数 | 混合的职责 |
|---|---|---|
| `src/http/HttpTransfer.tsx` | 904 | 速率统计、presence、页面编排与连接卡（session/pairing E1、文件列表 E2、上传 E3、下载 E4、连接/SSE E5、卡片 UI E6 已迁出） |

已迁移（阶段 C）：`src/http/ClipboardPanel.tsx` 从 404 行降到 142 行，只剩布局与本地输入状态；
通信与同步逻辑进入 `src/features/clipboard/`（controller 293 行、service 243 行、types 20 行），
该文件已不在 allowlist 中。

已迁移（阶段 D）：

| 文件 | 迁移前 | 迁移后 | 逻辑去向 |
|---|---|---|---|
| `src/App.tsx` | 402 | 347 | `features/network/useNetworkGate.ts`（5s 轮询、签名重置、dismiss） |
| `src/components/SettingsPanel.tsx` | 223 | 117 | `features/settings/{settingsService,useSettings}.ts` |
| `src/http/NearbyComputers.tsx` | 157 | 85 | `features/connection/useNearbyComputers.ts`（2s 轮询） |
| `src/http/ConnectPanel.tsx` | 183 | 38 | `features/connection/useConnectRequest.ts` |
| `src/http/HostApprovalGate.tsx` | 67 | 16 | `features/connection/useHostApproval.ts`（2s 轮询） |
| `src/http/ConnectApproval.tsx` | 88 | 81 | 仅类型迁到 `features/connection/types.ts` |

已迁移（阶段 E1）：

| 项 | 迁移前 | 迁移后 |
|---|---|---|
| `src/http/HttpTransfer.tsx` | 2236 | **2089** |
| session/pairing 逻辑 | 内联在组件中 | `features/session/{sessionService,useSessionController,types}.ts` |

`src/features/session/` 职责：sessionStorage key、URL hash 配对码、桌面 loopback session 读取、
配对与 token 持久化、Hub 重启后的自动恢复（3s）、配对码轮换、`expireToken`、
`acceptConnectedToken`、子窗口 `filebridge-peer-connected` postMessage、StrictMode/卸载竞态清理。
HttpTransfer 现在只调用 `useSessionController` 暴露的状态与 actions，并保留配对区展开、
`showCode`、手动输入框 UI 与「配对成功但读文件失败」的文件预检回调。

已迁移（阶段 E2）：

| 项 | 迁移前 | 迁移后 |
|---|---|---|
| `src/http/HttpTransfer.tsx` | 2089 | **2043** |
| 文件列表 / 选择 / 刷新 / 删除 | 内联在组件中（含 `/api/files` GET/DELETE fetch、选中集合、批量删除计数） | `features/files/{filesService,useFilesController,types}.ts` |

`src/features/files/` 职责：`HubFile` 单一定义、列表刷新与 401 映射、刷新失败保留旧列表、
选择集合的 toggle/全选/清空、刷新后清理已消失的选中项、单个与批量删除（逐条、首错即停、
保留原错误文案）、删除后清理选择。列表刷新仍按 `PROBE_TIMEOUT_MS`（2s）超时，离线判定
时机与迁移前一致；只有 401 视为 token 失效，403（Host/Origin 门禁）保持探测失败/删除错误，
不触发会话过期。HttpTransfer 只保留展示层（确认框、toast、刷新动画）
和连接探针包装（`connectionMonitor` / `sseLastEventAt` 属 E5 SSE 范围）。

已迁移（阶段 E3）：

| 项 | 迁移前 | 迁移后 |
|---|---|---|
| `src/http/HttpTransfer.tsx` | 2043 | **1562** |
| 上传队列 / 分块传输 / 续传 / 重试 / 取消 | 内联在组件中（XHR 与 Safari fetch+Blob 两条传输、offset 409 校正、4 次重试、最终零长度分块、诊断轮询、取消 DELETE） | `features/uploads/{uploadsService,useUploadController,types}.ts` + `api/uploadApi.ts` 的 `uploadChunkXhr` / `uploadChunkFetch` |

`src/features/uploads/` 职责：单一上传状态、批次队列与进度元数据、per-file retry/backoff、
服务端 offset 对账（409 与失败后均以服务端为准）、XHR 401 触发会话过期（fetch 路径保持原行为）、
取消与恢复决策、2s 诊断轮询。`api/uploadApi.ts` 只负责两条分块传输、URL/header/timeout（90s）、
409 offset 解析和状态查询；`HttpTransfer` 仍负责在线门禁、文件选择/拖拽、确认框、toast、
速率统计和全部视觉，未改动上传协议、SHA-256 校验、`.part` 原子性、大小限制或 Safari 路径。

已迁移（阶段 E4）：

| 项 | 迁移前 | 迁移后 |
|---|---|---|
| `src/http/HttpTransfer.tsx` | 1562 | **1432** |
| 桌面保存 / 进度 / 取消 / 打开目录 / 浏览器下载链接 | 内联在组件中（`save_download`、`cancel_download`、`download-progress` listen、350ms 批量 anchor、toast 文案） | `features/downloads/{downloadService,useDownloadController,types}.ts` |

`src/features/downloads/` 职责：`activeDownload` / `savingId` / `batchSaving` / `savedPaths` 状态、
`download-progress` 订阅（仅桌面）、`save_download` / `cancel_download` / `open_path` /
`open_download_dir` 经 `platform/tauri` 调用、批量保存顺序与首错即停、已存在/取消/失败 toast 文案、
浏览器批量下载 350ms 间隔 anchor 与 `fileDownloadUrl`。HttpTransfer 只保留进度卡、速率统计、
按钮禁用与视觉；Range 下载、保存路径与 `existed` 语义、Tauri 命令参数均未改。

同一提交移除了 HttpTransfer 对 `@tauri-apps/api/core` / `@tauri-apps/api/event` 的直接 import：
allowlist 从 6 条规则降到 **3 条**（均为 E5 范围）。

已迁移（阶段 E5）：

| 项 | 迁移前 | 迁移后 |
|---|---|---|
| `src/http/HttpTransfer.tsx` | 1432 | **1275** |
| 连接探针 / SSE / 在线状态 / 接收进度 | 内联在组件中（`/api/info` fetch、EventSource、heartbeat watchdog、ConnectionMonitor、liveUpload、5s 无事件清理） | `features/connection/{useHubConnection,hubEventService,types}.ts` + `api/infoApi` / `filesApi.fileEventsUrl` |

`src/features/connection/useHubConnection.ts` 职责：online/offline 状态、2s files 探针预算、
`/api/info`（3s）加载、3s 列表轮询、SSE 生命周期（1s heartbeat watchdog、5s 无事件清理）、
接收进度事件与 toast、`clearLiveUploadFor`。`hubEventService` 只做 SSE JSON 解析。
HttpTransfer 保留页面编排、速率统计与 UI；未改 SSE endpoint、heartbeat 间隔与格式、探测成功/
失败阈值、离线提示或配对恢复行为。

E5 完成后 HttpTransfer 不再直接使用 `fetch` / `API_BASE` / `EventSource` / Tauri import：
**architecture allowlist 归零（0 个文件）**。

已迁移（阶段 E6）：

| 项 | 迁移前 | 迁移后 |
|---|---|---|
| `src/http/HttpTransfer.tsx` | 1275 | **904** |
| 文件列表卡片 / 上传下载进度 / 配对详情 | 内联 JSX（约 370 行） | `components/{FileListCard,TransferProgress,PairingDetails}.tsx` |

三个组件只接收 props、回调与既有展示类型，并渲染原来的根元素（`article.files-card`、
`div.progress-column`、`div.pairing-details`）；DOM 层级、class、aria、禁用条件与文案不变，
排序/选择/上传/下载/取消仍由各 controller 提供。HttpTransfer 保留速率统计、presence、
页面编排、连接卡与 toast。

阶段 E 收口：E1–E6 完成，HttpTransfer 1275 → 904，allowlist 保持 0。

已迁移（阶段 F）：

| 项 | 迁移前 | 迁移后 |
|---|---|---|
| `src/relay/RelayTransfer.tsx` | 604 | **110** |
| Relay API / AES-GCM 分片 | `src/relay/{api,crypto}.ts` | `features/relay/{relayApi,crypto}.ts`（移动，算法与参数不变） |
| 配置校验、加密上传、下载解密、SHA-256/大小校验、取消 | 内联在组件中 | `features/relay/relayService.ts` |
| 发送/接收状态、AbortController、对象 URL 与定时器清理 | 内联在组件中 | `features/relay/useRelayTransfer.ts` |
| 发送步骤 / 接收面板 JSX | 内联在组件中 | `features/relay/{RelaySendPanel,RelayReceivePanel}.tsx` |

`relayService.ts` 的职责：Relay 地址规则（非 loopback 必须 HTTPS、公网必须 access token）、
4 MB 分片循环、明文 SHA-256、完整链接生成、下载分片解密、总大小与 SHA-256 校验；网络调用通过
可注入的 `RelayTransport`（默认 HTTP 实现），测试可替换为内存实现。`useRelayTransfer.ts` 负责
tab、配置持久化、发送/接收状态、取消、卸载时 abort、对象 URL 60s 后 revoke 及卸载清理。
`RelayTransfer.tsx` 只组合警告、tab 与两个面板。

新增 9 个服务测试：配置与 loopback 判定、进度/错误文案、分片顺序与链接、取消、接收往返、
篡改分片、大小与 SHA-256 不匹配、元数据查询。Relay 仍为实验性；本轮只做本地/离线验证，
未连接公网 Relay，也未推进 WAN 验收。

已迁移（阶段 H）：

| 项 | 迁移前 | 迁移后 |
|---|---|---|
| `server/hub.mjs` | 1281 | **61（入口）** |
| Node Hub 业务职责 | 单文件（状态、安全、连接、剪贴板、上传、文件、SSE、路由混在一起） | `server/hub/{state,http,network,security,connect,clipboard,uploads,files,events,router}.mjs` |

Node Hub 的模块划分与 Rust 对应：`state`（env 常量与单一可变 `state` 对象）、`http`（响应/读取/
Host 工具）、`network`（网卡与局域网地址）、`security`（Host/Origin、token、pair/session）、
`connect`（连接请求与批准）、`clipboard`、`uploads`（流式与分块续传）、`files`（列表/下载/
Range/删除/静态页）、`events`（SSE/heartbeat）、`router`（仅路由）。入口只负责建目录、载入
元数据、监听与退出。

新增 `scripts/hub-contract.mjs`：同一套断言分别启动 Node 与 Rust Hub（随机端口、临时数据目录），
覆盖 info 版本、401、Host/Origin、主机批准/拒绝/过期/重复决定、pending 上限、上传/409 offset/
续传/完成、SHA-256、下载/Range、删除、剪贴板大小/去重/source/开关、SSE upload 与 heartbeat。
首轮发现并单独修复：Rust connect 创建返回 201（原 200）、Rust 409 补 `offset` 字段；
`FILEBRIDGE_CONNECT_TTL_MS` 在两端都可用于测试过期（默认仍 60s）。

删除的旧文件：`src/http/connect.ts`（并入 `src/api/connectionApi.ts`）、`src/lib/hub.ts`
（运行环境判断与 `API_BASE` → `platform/runtime.ts`；`fetchHubInfo` → `api/infoApi.ts`；
手机地址函数 → `features/network/lanAddress.ts`）。

### 3.3 临时例外清单（Architecture allowlist）

`scripts/check-architecture.mjs` 中的 `ALLOWLIST` 是唯一合法的例外来源。当前 **0 个文件**（无例外）：

```text
（空）
```

`src/http/HttpTransfer.tsx` 已于 E5 移出例外清单。规则：**只减不增**。新增条目必须在提交说明里
给出理由，并在后续阶段移除。

## 4. 迁移阶段

| 阶段 | 内容 | 状态 |
|---|---|---|
| A | 架构文档 + `check:architecture` 门禁 + 基线记录 | 已完成 |
| B | `platform/runtime`、`api/httpClient`、`api/errors`、`platform/tauri`、各领域 API 模块 + 测试 | 已完成 |
| C | 剪贴板纵向切片（api/service/controller + 面板改造） | 已完成（UI 四态回归待补） |
| D | 设置、网络门禁、连接模块 | 已完成 |
| E | HttpTransfer 拆分：E1 session、E2 files、E3 upload、E4 download、E5 SSE、E6 UI | E1–E6 已完成，allowlist 归零 |
| F | Relay 模块 | 已完成（service/controller/两面板，9 个服务测试） |
| G | Rust Hub 服务化 | 已完成（`hub/` 按职责拆分；TCP/UDP 端口冲突测试改用临时端口） |
| H | Node Hub 服务化 + 双端契约 fixture | 已完成（`server/hub/` 按职责拆分 + Node/Rust 契约测试） |
| I | 收尾、性能、可访问性、文档 | 已完成（自动化回归 + 文档；真机/安装包人工验收见 §9） |

每个阶段结束时必须：测试通过 → `npm run check:architecture` 通过 → 审阅 diff → 单独提交。

## 5. 目标目录

```text
src/
  app/            AppShell、路由组合
  platform/       runtime.ts（环境与 API base）、tauri.ts（唯一 invoke）、tauriEvents.ts（唯一 listen）
  api/            httpClient.ts、errors.ts、infoApi.ts、sessionApi.ts、filesApi.ts、
                  uploadApi.ts、downloadApi.ts、clipboardApi.ts、connectionApi.ts、networkApi.ts
  features/
    session/  files/  uploads/  downloads/  clipboard/
    connection/  network/  settings/  relay/
  components/     纯展示组件（Button、Icon、Dialog、RateCard、JoinQr、BrandMark…）
  styles/
```

各 feature 内部约定：`*Api.ts`（传输）→ `*Service.ts`（业务）→ `use*.ts`（controller）→ `*.tsx`（UI）。

## 6. HTTP / Tauri 契约约束（不得改变）

- 端点、方法、状态码、错误 code、大小限制、TTL、限流规则与 1.6.1 完全一致。
- 上传：`201` 完成、`200` 未完成分块、`409` offset 冲突（带服务端 offset）。
- 剪贴板：`401` 未授权、`403 clipboard_host_only`、`409` 无变化、`413` 超限、`429` 限流；`source` 由服务端推导。
- 文字只存内存，不进日志、URL、SSE 事件或诊断。
- Node Hub 与 Rust Hub 必须继续一致；共享 fixture 位于 `scripts/fixtures/`。
- `docs/HTTP-HUB.md` 与 `docs/CLIPBOARD.md` 是契约事实来源，改动需与两端同步。

## 7. 检查方式

```bash
npm run check:architecture   # 边界扫描；legacy 例外见脚本 ALLOWLIST
npm run check                # tsc
npm run build
# 完整门禁见 README「测试」章节
```

扫描规则：

1. `invoke(` 与 `@tauri-apps/api/core` 只允许在 `src/platform/tauri.ts`；
2. `@tauri-apps/api/event` 只允许在 `src/platform/tauriEvents.ts`；
3. `fetch(` 只允许在 `src/api/**`、`src/features/**`；
4. `API_BASE` 只允许在 `src/platform/runtime.ts` 与 `src/api/**`；
5. `new EventSource(` 只允许在 `src/features/**` 的事件传输模块；
6. `src/api/**` 不得 import react/features/components/http/App；`src/platform/**` 不得 import react/features/components；feature service 不得 import react/components。

## 8. 最终调用链

| 能力 | UI | Controller | Service | API / Platform | Hub |
|---|---|---|---|---|---|
| session / 配对 | `PairingDetails`、`HttpTransfer` | `useSessionController` | `sessionService` | `sessionApi`、`platform/tauri` | `/api/session`、`/api/pair`、`/api/session/rotate` |
| 文件列表 / 删除 | `FileListCard` | `useFilesController` | `filesService` | `filesApi` / `httpClient` | `/api/files` |
| 上传 / 续传 | `FileListCard`、`TransferProgress` | `useUploadController` | `uploadsService` | `uploadApi`（XHR + Safari fetch/Blob） | `/api/upload/chunk` |
| 下载 / 保存 | `FileListCard`、`TransferProgress` | `useDownloadController` | `downloadService` | `filesApi.fileDownloadUrl`、`platform/tauri` | `/api/files/:id` + Tauri 保存 |
| 在线 / SSE | `HttpTransfer` 状态条 | `useHubConnection` | `connectionService`、`hubEventService` | `infoApi`、`filesApi.fileEventsUrl` | `/api/info`、`/api/events` |
| 连接请求 / 附近电脑 | `NearbyComputers`、`ConnectApproval` | `useConnectRequest`、`useHostApproval`、`useNearbyComputers` | — | `connectionApi`、`platform/tauri` | `/api/connect/requests` |
| 文字同步 | `ClipboardPanel` | `useClipboardController` | `clipboardService` | `clipboardApi`、`platform/tauri` | `/api/clipboard` |
| Relay（实验） | `RelaySendPanel`、`RelayReceivePanel` | `useRelayTransfer` | `relayService` | `relayApi`、`relay/crypto` | Bridge Relay |
| 设置 / 网络门禁 | `SettingsPanel`、`NetworkWarning` | `useSettings`、`useNetworkGate` | `settingsService`、`networkService` | `networkApi`、`platform/tauri` | — |

页面组件（`App`、`HttpTransfer`）只做布局、模式切换、确认框与 toast；所有网络/协议细节在
service/API/platform 之下。Node Hub 与 Rust Hub 由 `npm run test:contract` 使用同一套断言验证。

## 9. 验证状态

自动化（本轮最终回归，1.6.2-preview.3 代码）：

| 命令 | 结果 |
|---|---|
| `npm run check:architecture` | 通过，77 文件，allowlist 0 |
| `npm run check` / `npm run build` | 通过 |
| `npm run test:api` | 21/21 |
| `npm run test:features` | 93/93（含 relay 9 项） |
| `npm run test:connection` / `test:offsets` / `test:clipboard` / `test:lan` | 通过 |
| `npm run test:hub` | `HUB_SMOKE_OK`、`RESUME_SMOKE_OK` |
| `npm run test:contract` | `HUB_CONTRACT_OK node/rust/both` |
| `npm run test:bridge` | `BRIDGE_SMOKE_OK` |
| `npm run test:version` | `VERSION_OK` |
| `cargo test` / `cargo check` | 44 passed / 2 ignored；check 通过（仅既有 deprecation 警告） |
| `git diff --check` | 通过 |

已人工验证（2026-11-27，Codex 回传；**宿主机 + Windows 虚拟机，同版本 1.6.2-preview.1**，不是两台真实物理机）：

- Private 下附近发现、主机显式批准、连接可用；
- 虚拟机切到 Public 后 Hub 不可达；宿主机无需刷新即显示「主机服务不可用」、离线缓存标记、上传禁用；
- 切回 Private 后出现新的连接请求；手动复测连接可用，远端文件页显示「已连接」、上传入口可用；
- 「旧页一度仍显示离线」只记录为当时的页面状态，不据此判定整体重连失败。

1.6.2-preview.2 增加安装器防火墙严格校验，1.6.2-preview.3 修复该检查的 N+1 全量查询；两者都没有重新做宿主机+VM 连接或真机验证，安装器退出/UAC 行为需按验收文档单独复核。

不据此声称：免批准自动恢复、独立 5 秒计时通过、真实双物理机验收、本包 Safari 验收或本包实际文件传输。

仍需人工验收（自动化不能替代）：
- 两台真实 Windows 电脑的发现、主机批准、实际文件传输；
- 本候选包的完整上传/下载/取消/续传；
- 当前构建在真实 iPhone Safari 的扫码、分块上传、取消/续传；
- Public 切换的实测计时（切到不可用、切回恢复），不预设 5 秒；
- 本包 NSIS 安装器的 UAC/防火墙规则（只允许 Domain/Private）；不自动运行安装器；
- 最终 CI 资产与本地包 SHA-256 的复核。

用户此前对 Safari 上传的确认属于历史构建证据，不代表本轮 1.6.2-preview.2 安装包已重新真机验证。
完整验收矩阵见 [ACCEPTANCE-1.6.2-preview.1.md](ACCEPTANCE-1.6.2-preview.1.md)；
preview.2 安装器严格校验见 [ACCEPTANCE-1.6.2-preview.2.md](ACCEPTANCE-1.6.2-preview.2.md)；
preview.3 安装退出/N+1 修复见 [ACCEPTANCE-1.6.2-preview.3.md](ACCEPTANCE-1.6.2-preview.3.md)。

