<p align="center">
  <img src="docs/design/brand/filebridge-lan-app-icon.png" width="96" height="96" alt="Filebridge-Lan Logo">
</p>

<h1 align="center">Filebridge-Lan</h1>

<p align="center">手机和电脑、电脑和电脑，在同一局域网内互传文件。手机扫码即可用，无需安装。</p>

**[下载 Windows x64 稳定版](https://github.com/8hourseontheleft6/Filebridge-Lan/releases/latest)** · [全部版本](https://github.com/8hourseontheleft6/Filebridge-Lan/releases) · [快速开始](#快速开始)

[![CI](https://github.com/8hourseontheleft6/Filebridge-Lan/actions/workflows/ci.yml/badge.svg)](https://github.com/8hourseontheleft6/Filebridge-Lan/actions/workflows/ci.yml)
[![MIT License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

## 下载与安装

| 设备 | 如何使用 | 支持范围 |
| --- | --- | --- |
| Windows 主机 | 在稳定版页面的 **Assets** 中下载 `Filebridge-Lan_<版本>_x64-setup.exe` | Windows 10 21H2 及以上、Windows 11（x64）；暂无 ARM64、32 位、macOS 或 Linux 安装包 |
| iPhone / Android | 用手机扫码打开主机页面，不安装 App | iOS Safari 17+、Android Chrome |
| 另一台电脑 | 安装 Windows 客户端使用「附近电脑」，或直接用浏览器连接 | 浏览器方式推荐 Edge / Chrome |

- 安装包未签名，Windows 可能提示「未知发布者」。请从 GitHub Releases 下载，运行前与该发布的 SHA-256 核对；不需要关闭 Defender。
- 首次安装或修复防火墙规则时，可能需要一次管理员授权。只在信任的网络上使用「专用」配置，不要为公用网络放行。系统缺少 WebView2 时，安装阶段可能需要联网下载；装好后，局域网直传不依赖外网。
- 默认按当前用户安装到 `%LOCALAPPDATA%\Filebridge-Lan`。从旧版升级时，首次启动会尝试迁移旧的 `Downloads\FileBridge` 数据目录。
- `main` 上的开发源码可能比稳定版新；普通用户请使用上面的稳定版入口。

## 快速开始

先在 Windows 主机上打开 Filebridge-Lan，并让两台设备连到同一个可信局域网。主机 Wi-Fi 或有线网络应为「专用（Private）」或「域（Domain）」；「公用（Public）」网络不会启动局域网服务。

1. **手机 ↔ 电脑**：手机扫描主机「扫码连接」里的二维码，打开网页后即可上传或下载。扫码不便时，展开主机的「手动连接 / 连接详情」，在手机上输入显示的地址和 6 位配对码。
2. **电脑 ↔ 电脑（两台都安装）**：在一台电脑的「附近电脑」中选中对方，点「连接」，等对方在本机批准；主机可勾选「记住此设备」，之后在专用网络内会自动认证，可从设置逐台关闭或忘记。
3. **电脑 ↔ 电脑（只有主机安装）**：在另一台电脑的浏览器中输入主机显示的局域网地址，发起连接请求，等主机批准。手动配对码也是备选方式；浏览器不会自动发现附近电脑。

已连接设备可使用[文字同步](docs/CLIPBOARD.md)互发纯文本。1.7.0 支持按设备查看、复制和清空共享历史。收起历史不会停止同步。

在支持文件夹拖放的浏览器中，可直接拖入文件夹并保留目录层级。每次最多 2,000 个文件、合计 100 GiB。文件列表显示上传时间，方便区分同名文件。

已匹配电脑的设备身份、信任记录、撤销与自动连接安全边界见 [docs/AUTO-CONNECT.md](docs/AUTO-CONNECT.md)。设备私钥只保存在本机，Windows 上由当前用户 DPAPI 加密；广播载荷不包含密钥或文件信息。

> 从 1.6.2 起，浏览器多选后会将所选文件一次打包下载为 ZIP，单选仍下载原文件；通过「附近电脑」连接的 Windows 客户端则把原文件保存到本机配置的下载目录。

> 局域网直传使用 HTTP，授权不等于加密。只在可信网络中使用，不要把主机的 `42080` 端口暴露到公网。

## 界面预览

![桌面主界面](docs/screenshots/desktop-1440.png)

![手机上传页](docs/screenshots/mobile-390.png)

<details>
<summary>更多界面截图</summary>

![桌面 900px](docs/screenshots/desktop-900.png)

![设置页](docs/screenshots/settings-1440.png)

![上传诊断与续传](docs/screenshots/upload-recovery.png)

![使用说明对话框](docs/screenshots/guide-dialog.png)

</details>

## 连不上时

- 确认两台设备在同一局域网，未使用开启了客户端隔离的访客 Wi-Fi；地址应与主机当前的 Wi-Fi 或有线局域网接口对应。
- 在另一台设备打开 `http://<主机IP>:42080/api/info`。能看到 JSON 表示已连到 Hub，可再检查配对或主机批准；访问不了则先检查地址、网络类型和防火墙。
- Windows 防火墙只应为 `filebridge-lan.exe` 在 Domain/Private 上放行 TCP `42080`（传输）和 UDP `42081`（发现）。开发时不要同时运行占用同一端口的 Node Hub 和桌面客户端。

## 从源码开发

```bash
npm ci
npm run dev:all      # Node Hub + Vite :5173
npm run tauri dev    # Tauri，同时拉起 Rust Hub
npm run tauri build  # 本地 Windows 安装包
```

Node 开发页面为 `http://localhost:5173`，局域网设备使用主机地址的 `42080` 端口。Windows 安装包生成在 `src-tauri/target/release/bundle/nsis/`。开发环境和贡献指南见 [CONTRIBUTING.md](CONTRIBUTING.md)。

<details>
<summary>跨网络中继（实验性、自建）</summary>

如果设备不在同一局域网，可参考[跨网络中继文档](docs/CROSS-NETWORK.md)自行部署 HTTPS Relay。桌面端选择「跨网络中继」，填写 Relay 地址与访问令牌，上传后把**完整接收链接或二维码**交给对方。中继保存的是密文，但仍可见文件大小、时间和 IP 等元数据。项目不提供托管实例，且未完成真实 WAN 生产验收。

</details>

## 架构

```text
手机浏览器 ──HTTP──> Rust axum Hub (:42080) ──流式写盘──> Downloads/Filebridge-Lan
                          │
                          ├─ /api/session（仅 loopback，桌面读取配对码）
                          ├─ /api/pair（配对码 → 12h bearer token）
                          ├─ /api/files /upload /events（token 校验）
                          └─ 静态页面

```

- HTTP Hub 负责上传/下载、SHA-256、Range、SSE 进度
- 配对码/token 是访问控制，不是加密；局域网 HTTP 仍是明文
- 已匹配桌面客户端使用 Ed25519 身份与一次性挑战自动认证，自动连接产生的短期 token 用临时 ECDH 密钥加密返回
- 详细 API：[docs/HTTP-HUB.md](docs/HTTP-HUB.md) · 设计决策：[docs/DECISIONS.md](docs/DECISIONS.md)

## 项目结构

```text
Filebridge-Lan/
├── src/                    # React + Vite 前端
│   ├── http/               # HTTP 直传 + 配对/token 入口
│   ├── relay/              # 跨网络加密中继客户端
│   └── components/         # 二维码、设置等
├── src-tauri/              # Tauri / Rust Hub
│   ├── src/hub/            # 文件 API + 配对/token
│   ├── src/downloads.rs    # 原生保存：进度/取消/原子写入
│   ├── src/peer_downloads.rs # 附近电脑原生保存
│   └── capabilities/
├── server/                 # Node Hub / 加密中继
│   ├── hub.mjs
│   └── bridge.mjs
├── scripts/                # Hub/Relay 冒烟测试与修复脚本
├── docs/                   # API、架构、跨网络、发布记录
└── release/                # 本地安装包（gitignore）
```

## 测试

```bash
npm run check
npm run build
npm run test:version    # package/Tauri/Cargo/Node Hub/Bridge 版本一致性
npm run test:connection # 远端健康探测/心跳状态机
npm run test:hub        # Node Hub 冒烟测试（含配对/鉴权）
npm run test:bridge     # 加密中继 API 冒烟测试
node scripts/relay-hash-test.mjs  # 增量 SHA-256 测试
cargo test --manifest-path src-tauri/Cargo.toml
```

## 安全与隐私

- **局域网模式**：HTTP、SSE 均为明文；配对码/token 只是访问控制，不能防止同网段抓包
- **不要暴露 Hub 到公网**：不要把 42080 映射到公网
- 配对码只在 Hub 内存中保存；`/api/session` 只允许 loopback + 本机 Origin 读取
- `Host`/`Origin` 有白名单，拒绝 null Origin、任意域名和 DNS rebinding；CORS 不使用 `*`
- 配对码 6 位数字，只用于配对；配对成功后签发 256-bit token，12 小时过期；配对失败同时按 IP/全局限流
- 局域网传输的文件写入本机 `Downloads/Filebridge-Lan` 或用户配置的下载目录；浏览器下载由浏览器管理
- 运行时不包含遥测；安装包内嵌 WebView2 bootstrapper，缺失时需联网下载
- 安全问题请按 [SECURITY.md](SECURITY.md) 私下报告

## 已知限制

- 断点续传只在当前页面会话内有效：刷新或关闭页面后，上次的分块 id 与 offset 不再保留，只能重新上传
- 局域网 HTTP 无 TLS；不要用于不可信网络
- 安装包未签名，未构建 MSI
- Windows 以外平台未做发布验证

## 贡献

见 [CONTRIBUTING.md](CONTRIBUTING.md)。提交前请跑 `npm run check`、`npm run test:hub`、`npm run test:bridge` 和 `cargo test`。

## 许可证

本项目使用 [MIT License](LICENSE)。第三方依赖许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 致谢

源码与发布：[8hourseontheleft6/Filebridge-Lan](https://github.com/8hourseontheleft6/Filebridge-Lan)。
