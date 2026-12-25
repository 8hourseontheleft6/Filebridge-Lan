# Filebridge-Lan 1.7.0 Preview 3

状态：**预发行版本（Pre-release）**，不是稳定版；最新稳定版仍为 1.6.2。

本版在 Preview 2 基础上加入电脑客户端的设备身份、信任记录与局域网自动连接。手机浏览器、扫码、手动地址、配对码和主机显式批准的既有路径保持不变。

## 体验与交互修复

- 设置页在局域网/中继切换时保持挂载与本地状态，中继模式下仍可返回原设置页；iPhone/iPad 识别优先于 UA 中的 Mac OS X，避免浏览器误报“Mac 电脑”。
- WebView 原生 `confirm/prompt` 弹窗统一替换为复用“使用说明”视觉壳的应用内弹窗，业务弹窗不再展示 `tauri.localhost`，原有确认/取消回调与校验保持不变。
- 文件栏增加桌面悬浮预览（完整路径、大小、上传时间、MIME 与完整 SHA-256）；内联哈希改成紧凑 `SHA` 摘要。多选时“发给手机”进入同一操作栏并以小弹层选择手机，不再新增整行栏。
- 附近电脑/已匹配设备文案精简并去掉空白状态外围灰框；中继页压缩为平铺步骤与单条实验性声明，网页端连接确认面板按 Local Workbench 风格重做。

## 共享文字历史与多设备分栏

- `/api/clipboard/history` 为兼容新增接口；现有 `/api/clipboard` 读写语义不变。历史按 SHA-256 去重，最多 50 条、总文本 4 MiB，并原子持久化到 Hub 数据目录的 `clipboard-history.json`。
- 来源设备由 Hub 根据认证连接推导：本机使用本地设备名，已匹配电脑使用信任记录名称，浏览器使用服务端短会话标签；不信任客户端自报来源。
- 文字同步区域新增共享历史：支持展开长文本、一键复制、清空历史；按设备分组显示最新状态与条数，桌面多列、窄屏纵向堆叠，无历史与单设备均有对应布局。

## 文件夹拖拽与分发骨架

- 支持直接拖入文件夹并递归读取 `webkitGetAsEntry`，保留根目录与相对路径、完整路径校验、重名/保留名/深度/100 GiB 上限；读取大目录分批让出事件循环并显示已发现数量。
- `MAX_FOLDER_FILES` 由 100 提升到 2,000，Node/Rust 校验同步，仍保持路径穿越和精确目录结构校验。
- 新增 opt-in Portable 骨架：`portable.mode`/`FILEBRIDGE_LAN_PORTABLE_ROOT` 隔离数据与 WebView2 缓存，`npm run build:portable` 生成可验证 zip，现有 NSIS 发布流程不变。
- 新增 [UPDATE.md](./UPDATE.md)、[PORTABLE.md](./PORTABLE.md)、[ANDROID.md](./ANDROID.md)，记录 1.8.0 自动检查更新/回滚边界、便携数据隔离与 Android 受限能力阶段计划。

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
- `npm run test:features`（110 项）
- `npm run test:api`（28 项）、`test:connection`（6 项）、`test:offsets`（6 项）、`test:clipboard`（27 项）、`test:lan`（14 项）
- `npm run test:hub`、`test:resume`、`test:bridge`
- `npm run test:selection-ui`（320/390/844/900/1440 px，包含主机记住设备弹窗、已匹配设备设置、历史分栏、悬浮预览、合并发给手机、统一弹窗、连接确认与精简中继布局）
- `npm run test:contract`（Node 与 Rust，包含身份、防重放、错误签名、自动连接、撤销 token、剪贴板历史与 2,000 文件文件夹上限）
- `cargo test --manifest-path src-tauri/Cargo.toml --locked`（56 项通过，2 项既有忽略）
- `cargo check --manifest-path src-tauri/Cargo.toml --locked`

本地开发构建（仅供本机验收，不是 CI Release 资产）：

- 路径：`src-tauri/target/release/bundle/nsis/Filebridge-Lan_1.7.0-preview.3_x64-setup.exe`
- 大小：`6,756,398` bytes
- SHA-256：`f8c1fca3e49df459ae47e49da3fa946c8a6af5d9c993dc0ced065cef281e8ae5`

Portable 验证包：

- 路径：`src-tauri/target/release/portable/Filebridge-Lan_1.7.0-preview.3_x64-portable.zip`
- 大小：`5,577,673` bytes
- SHA-256：`767bdde5f3a4a706e188b3d89539842a3b94d0b39da997c5ff1ab284a3a9ff0d`

最终安装包以本 tag 的 CI Release workflow 构建结果及资产 SHA-256 为准。

## 已知限制

- 局域网 HTTP 是明文传输；设备自动认证用于身份与自动批准，不等于为所有文件内容提供传输加密。
- 真实双机/多机、重启后自动连接、Public/Private 切换与旧版兼容仍必须按 [ACCEPTANCE-1.7.0.md](./ACCEPTANCE-1.7.0.md) 人工验收；完成前不能把本版标为 `v1.7.0` 稳定版。
- Node Hub 的身份私钥保存在其数据目录（开发/自托管用途）；不要共享或提交该目录。
- 安装包未签名，Windows 可能提示“未知发布者”。
- 跨网络中继仍为实验性自建能力，不属于本预览的生产验收范围。

## 发布边界

- 本版使用独立 `v1.7.0-preview.3` tag；不改动 `v1.7.0-preview.1`、`v1.7.0-preview.2` 或 `v1.6.2` 的 tag 与资产，也不将本版标为 Latest 稳定版。
