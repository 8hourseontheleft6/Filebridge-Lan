/**
 * Filebridge-Lan - Node Hub server-sent events.
 *
 * Upload progress broadcasts to every connected /api/events client, plus the
 * 5-second heartbeat and per-client cleanup. Mirrors
 * src-tauri/src/hub/events.rs.
 */

import { state } from './state.mjs';
import { isTokenActive, requestToken, requireToken } from './security.mjs';

export function broadcastUpload(event) {
  const payload = `event: upload\ndata: ${JSON.stringify(event)}\n\n`;
  for (const client of state.sseClients) {
    try {
      client.write(payload);
    } catch {
      state.sseClients.delete(client);
    }
  }
}

export function handleEvents(req, res, url) {
  if (!requireToken(req, res, url)) return;
  const token = requestToken(req, url);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': connected\n\n');
  state.sseClients.add(res);

  let timer;
  const cleanup = () => {
    if (timer) clearInterval(timer);
    state.sseClients.delete(res);
  };

  timer = setInterval(() => {
    if (!isTokenActive(token)) {
      cleanup();
      res.end();
      return;
    }
    try {
      res.write('event: heartbeat\ndata: {}\n\n');
    } catch {
      cleanup();
    }
  }, 5000);
  req.on('close', cleanup);
  res.on('close', cleanup);
}
