/**
 * Filebridge-Lan - HTTP Hub (MVP)
 *
 * 目标：让手机浏览器用最普通的 HTTP 上传/下载大文件。
 * - 上传：请求体直接是文件字节，流式写入 .part，边写边算 SHA-256
 * - 下载：支持 Content-Disposition / Range，交给浏览器原生下载器
 * - 不依赖 secure context、Service Worker、WebRTC、外部 CDN
 *
 * 启动：node server/hub.mjs
 * 端口：42080（1.4.0 起只有 HTTP Hub）
 *
 * 这是可执行入口：共享状态在 server/hub/state.mjs，路由在
 * server/hub/router.mjs，其余处理按职责分在 server/hub/ 下。
 */

import http from 'node:http';

import { DATA_DIR, HOST, PORT, state } from './hub/state.mjs';
import { log, sendJson } from './hub/http.mjs';
import { primaryIps } from './hub/network.mjs';
import { ensureDirs, loadMeta } from './hub/files.mjs';
import { route } from './hub/router.mjs';
import { loadClipboardHistory } from './hub/clipboard.mjs';
import {
  DeviceIdentity,
  TrustedDeviceStore,
  loadAutoConnectEnabled,
} from './hub/identity.mjs';

async function main() {
  await ensureDirs();
  state.identity = DeviceIdentity.loadOrCreate(DATA_DIR);
  state.trust = new TrustedDeviceStore(DATA_DIR);
  state.autoConnectEnabled = loadAutoConnectEnabled(DATA_DIR);
  state.clipboard.history = await loadClipboardHistory();
  await loadMeta();

  const server = http.createServer((req, res) => {
    route(req, res).catch((error) => {
      console.error('[hub] 请求处理失败:', error);
      if (!res.headersSent) sendJson(res, 500, { error: '服务器内部错误' });
      else res.end();
    });
  });

  server.on('clientError', (err, socket) => {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  });

  server.listen(PORT, HOST, () => {
    log(`HTTP Hub 启动于 http://${HOST}:${PORT}`);
    for (const ip of primaryIps()) {
      log(`  手机访问: http://${ip}:${PORT}`);
    }
    log(`  数据目录: ${DATA_DIR}`);
  });

  const shutdown = () => {
    log('正在关闭…');
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error) => {
  console.error('[hub] 启动失败:', error);
  process.exit(1);
});
