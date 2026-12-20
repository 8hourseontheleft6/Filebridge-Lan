# Filebridge-Lan 架构

> 1.7.0-preview.3 现状：局域网 HTTP Hub + 配对码/bearer token + 分块续传 + 文字同步 + 已匹配电脑自动连接；跨网络加密中继为实验性。WebRTC 房间已移除。

## 局域网

```text
手机浏览器
   │ HTTP（明文，局域网）
   ▼
Rust axum Hub (:42080)
   ├─ /api/session        loopback + 本机 Origin，桌面读取配对码
   ├─ /api/pair           配对码 → 256-bit token（12h）
   ├─ /api/info           公开：版本/端口/IP/文件数
   ├─ /api/files          token 校验 → 文件元数据
   ├─ /api/upload         token 校验 → 流式写盘 + SHA-256（201）
   ├─ /api/upload/chunk   token 校验 → 分块续传（200 未完成 / 201 完成）
   ├─ /api/upload/chunk/:id  token 校验 → 查询已确认 offset / 取消上传
   ├─ /api/events         token 校验 → SSE 上传进度 + 5s heartbeat
   ├─ /api/files/:id      token 校验 → 下载/Range/删除
   ├─ /api/clipboard      token 校验 → 文字同步读/写/清空
   ├─ /api/clipboard/enabled  token + 仅 loopback → 开关文字同步
   ├─ /api/connect/requests   连接请求（创建/查询/主机批准）
   ├─ /api/identity          公开设备公钥与指纹
   ├─ /api/identity/challenge 一次性自动认证挑战
   ├─ /api/connect/auto      已匹配设备签名认证与加密短期 token
   ├─ /api/trust/devices     loopback 信任记录列表/更新/忘记
   └─ dist/              静态页面（SPA）
   │
   ▼
Downloads/Filebridge-Lan（或用户选择的下载目录）
```

- **没有 WebRTC、没有 42070 信令、没有房间**
- 手机扫码链接带 `#code=...`；fragment 不发送到服务器
- 桌面端通过 loopback + 本机 Origin 获取配对码；手机没有这个权限
- 文件 API 使用 `Authorization: Bearer`；SSE/下载使用 `token` 查询参数
- 上传类端点在 Node Hub 与 Rust Hub 使用同一契约：`201` 表示已创建，分块未收完返回 `200`
- Host/Origin 白名单拒绝 DNS rebinding、null Origin 和任意域名
- CORS 不再使用 `*`

## 跨网络

```text
发送方（Tauri/网页）
   │ AES-256-GCM 分片加密
   ▼
Bridge Relay（:43000，HTTPS 反向代理）
   ├─ 传输码/TTL/配额
   └─ 密文分片
   ▲
   │ 接收方打开 https://relay/#receive=CODE&key=...&token=...
接收方（手机浏览器）
```

- 中继只保存密文；key 和 downloadToken 在 URL fragment
- 非 loopback 直连 HTTP 被拒绝；必须 HTTPS
- 中继仍是实验性，未完成真实 WAN 验证；详见 `CROSS-NETWORK.md`

## 组件

| 组件 | 位置 |
|---|---|
| Tauri 桌面壳 | `src-tauri/` |
| Rust Hub | `src-tauri/src/hub/` |
| 原生保存/下载目录 | `src-tauri/src/downloads.rs` |
| React UI | `src/` |
| HTTP 直传 | `src/http/HttpTransfer.tsx` |
| 跨网络中继客户端 | `src/features/relay/` |
| Node Hub（开发/自托管） | `server/hub.mjs` + `server/hub/` |
| 加密中继服务 | `server/bridge.mjs` |

## 当前代码结构（1.6.2-preview.3）

前端已完成 E–F 分层，Hub 已完成 G–H 拆分：

| 文件 | 行数 | 当前职责 |
|---|---|---|
| `src/http/HttpTransfer.tsx` | 904 | 页面编排、速率统计、presence、连接卡与 toast |
| `src/features/relay/RelayTransfer.tsx` | 110 | 中继传输 UI 组合；service/controller 见 `features/relay/` |
| `src/App.tsx` | 371 | 布局与模式切换；网络门禁在 `useNetworkGate` |
| `src/http/ClipboardPanel.tsx` | 157 | 文字同步 UI；逻辑在 `features/clipboard/` |
| `src/components/SettingsPanel.tsx` | 132 | 设置 UI；逻辑在 `features/settings/` |
| `src/http/NearbyComputers.tsx` | 93 | 附近电脑 UI；轮询在 `useNearbyComputers` |
| `src-tauri/src/hub/` | 2112 | Rust Hub 按职责拆分（详见下节） |
| `server/hub.mjs` + `server/hub/` | 1529 | Node Hub 按职责拆分（详见下节） |

已拆分的边界（保留复用）：`src/lib/clipboard.ts`、`src/lib/uploadOffsets.ts`、
`src/lib/connectionMonitor.ts`、`src/http/connect.ts`、`src/features/relay/relayApi.ts`、
`src-tauri/src/{clipboard,downloads,network_profile,discovery,lan_service}.rs`。

## Rust Hub 模块（阶段 G）

`src-tauri/src/hub.rs` 已按职责拆为 `src-tauri/src/hub/`，路由、外部行为和协议不变：

| 文件 | 行数 | 职责 |
|---|---|---|
| `mod.rs` | 869 | 共享状态/类型、`new`、router、serve 生命周期、测试 |
| `auth.rs` | 284 | 配对码、pair/session、bearer token、Host/Origin 门禁 |
| `connect.rs` | 291 | 连接请求创建/查询/主机批准、pending 上限与限流 |
| `clipboard.rs` | 97 | 文字同步读/写/清空/开关 |
| `uploads.rs` | 358 | 流式上传、分块续传、状态/取消、分片诊断 |
| `files.rs` | 185 | 文件列表、下载/Range、删除、文件名清洗 |
| `events.rs` | 28 | SSE 上传事件与 heartbeat |

测试只使用临时端口：`FILEBRIDGE_DISCOVERY_PORT` 指向空闲 UDP 端口，并由 guard 在
结束或 panic 时恢复；TCP 测试绑定 `:0`。因此本机运行中的 FileBridge（UDP 42081）不再
干扰测试。TCP/UDP 端口冲突、失败后恢复、停止与目录清理由 `lan_service` 测试覆盖。

## Node Hub 模块（阶段 H）

`server/hub.mjs` 只保留入口；协议与 Rust Hub 一致，模块按同一职责拆分：

| 文件 | 行数 | 职责 |
|---|---|---|
| `hub.mjs` | 61 | 入口：建目录、载入元数据、监听、退出 |
| `hub/state.mjs` | 111 | env 常量、单一可变 `state`、路径与会话码 |
| `hub/http.mjs` | 118 | JSON 响应/请求体、CORS、Host 解析、文件名清洗 |
| `hub/network.mjs` | 59 | 出站地址、网卡过滤、局域网 IP |
| `hub/security.mjs` | 176 | Host/Origin 门禁、bearer token、配对/session |
| `hub/connect.mjs` | 178 | 连接请求、主机批准/拒绝、pending 与限流 |
| `hub/clipboard.mjs` | 130 | 文字同步读/写/清空/开关 |
| `hub/uploads.mjs` | 283 | 流式上传、分块续传、状态/取消、SHA-256 |
| `hub/files.mjs` | 179 | 列表、下载/Range、删除、静态页 |
| `hub/events.mjs` | 50 | SSE 与 5s heartbeat |
| `hub/router.mjs` | 184 | 仅路由与鉴权调用点 |

`npm run test:contract` 用同一套断言分别验证 Node 与 Rust Hub；详见 `docs/HTTP-HUB.md`。


## 目标结构（重构进行中，尚未实现）

```text
UI 组件 → Feature Hook/Controller → Application Service
        → API Client / Tauri Platform Adapter → Node Hub / Rust Hub
```

- 前端目标目录、依赖方向、临时例外与迁移阶段见 `FRONTEND-ARCHITECTURE.md`；
- 后端目标：`src-tauri/src/hub/`（http handlers、services、storage、events、error）与
  `server/`（http router/security/responses、features、stores）按领域拆分。
- 边界由 `npm run check:architecture` 强制（legacy 例外清单只减不增）。

## 端口

| 端口 | 用途 |
|---|---|
| 42080 | 局域网 HTTP Hub |
| 43000 | 跨网络 Bridge Relay（可选） |
| 5173 | Vite 开发服务器（可选） |

## 安全边界

- 局域网 HTTP 是明文；配对码/token 只是访问控制，不是加密
- 不要把 42080 暴露到公网
- 跨网络必须使用 HTTPS Relay；中继仍是实验性
- 原生下载通过 Tauri 命令直接读 Hub 数据目录，不经过 HTTP token

## 电脑互联

- Rust 桌面 Hub 通过 UDP 42081 广播发现信息（设备名、稳定实例 ID、Hub 端口、版本）
- 前端“附近电脑”卡片轮询 Tauri `discovery_peers`，点击后在应用内嵌入目标 Hub 页面
- 浏览器路径直接打开目标 Hub 地址，通过“请求主机允许”发起同一连接请求
- Node/Rust 共用连接请求协议：创建请求、查询状态、主机批准/拒绝、签发 token
- 每台安装客户端持有 Ed25519 设备密钥；Windows 私钥用 DPAPI 保护，信任记录按公钥指纹保存
- 自动连接采用一次性挑战、双向签名、临时 X25519 ECDH 与 AES-256-GCM 加密短期 token；未匹配或旧主机回退手动批准
- 详细说明见 [AUTO-CONNECT.md](./AUTO-CONNECT.md)
- 主机确认只在 loopback 接口读取和处理
- 发现失败、无 UDP、AP 隔离时保留 IP/二维码/手动配对码回退
