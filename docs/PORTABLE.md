# Portable 打包与数据隔离

现有 Windows NSIS 安装流程不变。Portable 是 opt-in 的附加构建，用于验证不安装运行场景。

## 启用方式

- 可执行文件旁存在 `portable.mode` 文件，或设置 `FILEBRIDGE_LAN_PORTABLE_ROOT=<目录>` 时进入便携数据模式。
- 数据目录使用可执行文件旁的 `Filebridge-Lan-Data/`（或显式 env 目录）；不存在标记时继续沿用安装版的既有数据目录，不影响现有用户。
- 便携模式下 WebView2 用户数据默认指向 `<便携数据目录>/webview2`，与系统安装版缓存隔离。
- 原始 exe 会从 exe 目录的 `dist/` 或 `resources/dist/` 读取前端资源；构建脚本将 `dist/` 与 exe 放在同一目录。

## 构建命令

```powershell
npm run build:portable
```

脚本调用 `npx tauri build --no-bundle`（内部触发前端构建），在 `src-tauri/target/release/portable/` 生成包含 exe、`dist/`、`portable.mode` 与说明的 zip，并输出 SHA-256。该命令不替代、不修改现有 `npm run tauri build` / NSIS Release 流程。

当前本地验证产物：`Filebridge-Lan_1.7.0-preview.3_x64-portable.zip`（`5,577,673` bytes，SHA-256 `767bdde5f3a4a706e188b3d89539842a3b94d0b39da997c5ff1ab284a3a9ff0d`）。

## 限制

- Portable 版不会自动创建防火墙规则；仍只在 Private/Domain 网络启动服务，首次使用由用户按 README 手动配置程序级规则。
- 不要把便携目录放在 `Program Files` 等不可写系统目录。
- 便携模式不改变配对、token、设备身份或异地中继协议。
