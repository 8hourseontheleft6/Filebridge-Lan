# Filebridge-Lan 1.7.0 Preview 1

构建日期：2026-12-13
状态：**Draft 候选，未正式发布**

这一版集中完善设备互联后的实际操作体验：支持保留目录结构的文件夹传输，完善浏览器与电脑之间的文字剪贴板同步，并增加前台文件收件提醒。

## 文件夹传输

- 通过“上传文件夹”读取完整文件清单，确认文件数与总大小后再开始逐个分块上传。
- 保留根目录和子目录；每个文件继续使用断点续传和 SHA-256 校验。
- 文件列表中的文件夹默认收起，名称负责展开/收起，整组选择使用独立按钮。
- 桌面端保存时恢复目录结构；浏览器按文件夹或多选下载时使用流式 ZIP。
- 只选择一个文件夹时，ZIP 使用原文件夹名；混合选择继续使用 `FileBridge-selected.zip`。
- 路径经过双端校验，拒绝穿越、绝对路径、Windows 保留名、文件与目录重名及批次超限。

当前限制：一次最多 100 个文件、100 GiB；空目录不传输；首版不支持文件夹拖放。

## 文字剪贴板

- 浏览器可以读取本机剪贴板到草稿，点击发送后才共享；收到的文字可一键复制。
- 草稿与共享文字分别清空，支持按光标插入和选区替换。
- 页面进入后台时暂停轮询，返回前台后刷新共享状态。
- 电脑端继续执行系统剪贴板与 Hub 的双向同步，并避免回声循环、迟到响应覆盖和会话切换后误发送。

## 前台收件提醒

- 电脑端选择已配对浏览器后发送文件提醒，浏览器保持页面打开即可接收。
- 提醒只针对当前配对会话，不改变文件权限，不会复制文件或自动下载。
- 未处理提醒 15 分钟后过期；主机重启或轮换配对码会清空提醒。

## 可靠性与安全

- Node Hub 与 Rust Hub 共用文件夹、收件提醒和下载命名的协议约定测试。
- 文件夹上传继续限制批次数量、大小、路径层级和重复路径。
- 下载记录 ZIP 条目 SHA-256 与大小，内容变化时中断响应。
- Public/未知网络门禁、主机显式批准、路径穿越防护和 .part 原子写入保持不变。

## 自动化验证

- `npm run check`
- `npm run check:architecture`
- `npm run build`
- `npm run test:api`
- `npm run test:features`
- `npm run test:clipboard`
- `npm run test:selection-ui`
- `npm run test:contract`
- `npm run test:hub`
- `npm run test:bridge`
- `cargo test --manifest-path src-tauri/Cargo.toml --locked`
- `git diff --check`

最终以 tag `v1.7.0-preview.1` 触发的 Release workflow 结果和 Draft 资产 digest 为准。

## 已知限制

- 局域网 HTTP 是明文传输；配对码/token 是访问控制，不是内容加密，只应在可信专用网络使用。
- 安装包未签名，Windows 可能显示“未知发布者”。
- 跨网络中继仍是实验性、自建能力，不属于本预览的生产验收范围。
- 安装后仍需在真实手机、双电脑和 Private/Public 切换场景复核完整流程。

## 发布边界

- Release workflow 从同一个 `v1.7.0-preview.1` tag 构建安装包并创建 **Draft + Pre-release**。
- 不设置 Latest、不覆盖旧版本 tag 或资产；Draft 通过人工复核后再决定是否公开。
- 安装包 SHA-256 见 Draft 资产和 Release 正文。
