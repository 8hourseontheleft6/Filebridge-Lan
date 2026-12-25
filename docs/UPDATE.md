# 自动检查更新与回滚边界（1.8.0 规划）

> 当前 1.7.x 不启用联网检查更新。本文定义 1.8.0 的可验证最小骨架，不改变局域网直传和离线运行约束。

## 检查策略

- 固定官方 HTTPS 来源：`https://api.github.com/repos/8hourseontheleft6/Filebridge-Lan/releases`，不默认接受任意更新地址。
- 启动后做一次低优先级检查，并限制为低频；离线、超时、限流或 GitHub 不可用时静默失败，不阻塞任何本地功能。
- 只读公开版本元数据，不上传设备 ID、文件信息或使用遥测。
- 稳定通道只提示稳定版；预览通道需用户明确开启，忽略 Draft。提示只链接到官方 Release，不静默下载或安装。
- 下载前核对 Release 资产 SHA-256；接入代码签名后增加 Authenticode 发布者校验。

## 后续发布清单结构

Release 正文可附加机器可读的 JSON 代码块（由后续 Release workflow 生成），用于验证版本、通道、资产名、大小与 SHA-256：

```json
{
  "version": "1.8.0",
  "tag": "v1.8.0",
  "channel": "stable",
  "prerelease": false,
  "assetName": "Filebridge-Lan_1.8.0_x64-setup.exe",
  "assetSha256": "<64-hex>",
  "publishedAt": "<ISO-8601>",
  "minimumVersion": "1.7.0"
}
```

`scripts/version-consistency.mjs` 继续校验 `package.json`、`package-lock.json`、`tauri.conf.json`、`Cargo.toml`、`Cargo.lock`、Node Hub 和 Bridge 的版本；后续增加对上述清单与 tag/CI 资产哈希的一致性检查。

## 回滚边界

- 自动检查只提示，不自动安装，不自动降级。
- 回滚由用户明确确认并手工安装上一份官方 Release 资产；应用数据不做破坏性自动迁移。
- 已发布 tag/资产不可覆盖；修复通过新版本发布。
- 任何更新检查失败都不能影响离线局域网发现、传输、剪贴板和本地文件操作。
