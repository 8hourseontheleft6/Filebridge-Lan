# Filebridge-Lan 1.7.0 Preview 3

状态：**预发行版本（Pre-release）**，不是稳定版；最新稳定版仍为 1.6.2。

本版在 Preview 2 基础上加入电脑客户端的设备身份、信任记录与局域网自动连接。手机浏览器、扫码、手动地址、配对码和主机显式批准的既有路径保持不变。

## 设备身份与信任记录

- 每台 Windows 桌面客户端首次启动生成独立 Ed25519 密钥对；公钥的 SHA-256 作为稳定设备指纹。
- 私钥不上传、不写入广播、不进入前端或 URL；Windows 上使用当前用户 DPAPI 加密保存。
- 主机首次批准电脑请求时可勾选“记住此设备”；双方只保存公钥、指纹、显示名、配对时间、最近连接时间与自动连接开关。
- “设置 → 已匹配设备”提供全局自动连接总开关，并支持重命名、逐台关闭/开启自动连接与忘记。忘记主机端记录会立即作废关联的短期 token。
- UDP 42081 发现载荷字段不变，仍只有 `app`、`version`、`id`、`name`、`port`。

## 已匹配设备自动连接

- “附近电脑”在专用网络内对已匹配设备发起一次性挑战；双方以 Ed25519 签名确认身份，使用临时 X25519 ECDH 派生会话密钥，并由主机返回 AES-256-GCM 加密的 1 小时短期 token。
- 挑战 30 秒过期、单次使用并受限流；未匹配设备、自动连接关闭的设备、换密钥设备与已撤销设备会回退到主机显式批准。
- 自动连接只在 Private/Domain 局域网门禁允许且本机 Hub/发现正常运行时发生；切到 Public 后停止，切回后重新认证。
- 仍支持旧主机回退：没有 `/api/identity` 的主机继续使用原有“请求主机允许”流程。
- 浏览器没有安装级密钥，不显示“记住此设备”，继续扫码/手动连接；自动连接不代表局域网 HTTP 传输变成端到端加密。

## 可靠性与兼容

- Node Hub 与 Rust Hub 同步提供身份、挑战、自动连接与信任管理接口；共享合约测试覆盖 Node/Rust 两种实现。
- 保留文件夹传输、ZIP/原文件下载、断点续传、SHA-256 校验、上传时间显示、可选哈希摘要、文字同步、前台收件提醒与 Safari 上传路径。
- 上传时间、文件列表与现有 API 行为不改；新增信任存储文件只位于本机应用数据目录。

## 验证结果

- `npm run check`、`npm run check:architecture`、`npm run build`
- `npm run test:version`
- `npm run test:features`（104 项）
- `npm run test:api`（28 项）、`test:connection`（6 项）、`test:offsets`（6 项）、`test:clipboard`（25 项）、`test:lan`（14 项）
- `npm run test:hub`、`test:resume`、`test:bridge`
- `npm run test:selection-ui`（320/390/844/900/1440 px，包含主机记住设备弹窗、已匹配设备设置与自动连接开关）
- `npm run test:contract`（Node 与 Rust，包含身份、防重放、错误签名、自动连接、关闭/恢复与撤销 token）
- `cargo test --manifest-path src-tauri/Cargo.toml --locked`（54 项通过，2 项既有忽略）
- `cargo check --manifest-path src-tauri/Cargo.toml --locked`

本地开发构建（仅供本机验收，不是 CI Release 资产）：

- 路径：`src-tauri/target/release/bundle/nsis/Filebridge-Lan_1.7.0-preview.3_x64-setup.exe`
- 大小：`6,653,060` bytes
- SHA-256：`cadf363f808736e148e7568d709ccabdf13e59de9fa039a9a3073eff774638a1`

最终安装包以本 tag 的 CI Release workflow 构建结果及资产 SHA-256 为准。

## 已知限制

- 局域网 HTTP 是明文传输；设备自动认证用于身份与自动批准，不等于为所有文件内容提供传输加密。
- 真实双机/多机、重启后自动连接、Public/Private 切换与旧版兼容仍必须按 [ACCEPTANCE-1.7.0.md](./ACCEPTANCE-1.7.0.md) 人工验收；完成前不能把本版标为 `v1.7.0` 稳定版。
- Node Hub 的身份私钥保存在其数据目录（开发/自托管用途）；不要共享或提交该目录。
- 安装包未签名，Windows 可能提示“未知发布者”。
- 跨网络中继仍为实验性自建能力，不属于本预览的生产验收范围。

## 发布边界

- 本版使用独立 `v1.7.0-preview.3` tag；不改动 `v1.7.0-preview.1`、`v1.7.0-preview.2` 或 `v1.6.2` 的 tag 与资产，也不将本版标为 Latest 稳定版。
