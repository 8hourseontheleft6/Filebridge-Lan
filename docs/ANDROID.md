# Android 接入预研

> 本轮只建立边界与阶段计划，不把 Android 工具链加入现有 Windows x64 CI/Release。

## 路径选择

1. **零安装浏览器路径（现有）**：Android Chrome 通过主机二维码/局域网地址访问，已覆盖上传、下载和前台文字同步；不提供系统级收件提醒、可靠后台下载或浏览器自动发现电脑。
2. **Tauri 2 Android 客户端（后续）**：复用 React UI 与 Rust 协议，但需要独立移动平台适配，不能直接复用 Windows 的 DPAPI、防火墙和后台假设。

## 受限能力清单

- **后台生命周期**：长传输需要前台服务与可见通知；Android 会限制后台网络与进程，不能承诺页面关闭后仍自动接收。
- **通知权限**：Android 13+ 需要通知权限；拒绝后只能前台提示。
- **文件访问**：使用 SAF（Storage Access Framework）选择/保存文件与目录；不申请全盘存储权限。
- **设备身份**：Android 没有 Windows DPAPI，改用 Android Keystore 保存 Ed25519 私钥，公钥指纹格式保持兼容。
- **发现**：UDP 广播受 Wi-Fi 省电、路由器和 AP 隔离影响；优先保留扫码/手动 IP，安装版再评估 NSD/mDNS 或用户触发探测，不把它当作已实现能力。
- **剪贴板**：Android 10+ 限制后台读取剪贴板，只能在前台由用户操作；不能后台监听系统剪贴板。
- **自动下载**：浏览器/WebView 均不保证静默后台下载；继续使用前台提醒 + 用户点击保存。

## 分阶段

1. 将核心身份/Hub 协议与 Windows 专属模块（DPAPI、防火墙、桌面窗口）用 `cfg` 隔离，保持 Windows x64 构建不变。
2. 建立独立 Android Tauri 构建目标与最小权限清单：`INTERNET`、`ACCESS_NETWORK_STATE`、必要的 Wi-Fi 多播/前台服务与通知权限；不引入宽泛存储权限。
3. 先实现浏览器等价能力：扫码、手动连接、SAF 上传/下载、前台剪贴板；再做安装版局域网发现、Keystore 身份和前台传输服务。
4. 单独增加 Android CI job，保持现有 Windows NSIS 发布任务不依赖 Android 工具链。
