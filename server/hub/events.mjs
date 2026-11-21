/**
 * Filebridge-Lan - Node Hub server-sent events.
 *
 * Upload progress broadcasts to every connected /api/events client, plus the
 * 5-second heartbeat and per-client cleanup. Mirrors
 * src-tauri/src/hub/events.rs.
 */

import { state } from './state.mjs';
import { requireToken } from './security.mjs';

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
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': connected\n\n');
  state.sseClients.add(res);

  const timer = setInterval(() => {
    try {
      res.write('event: heartbeat\ndata: {}\n\n');
    } catch {
      clearInterval(timer);
      state.sseClients.delete(res);
    }
  }, 5000);

  const cleanup = () => {
    clearInterval(timer);
    state.sseClients.delete(res);
  };
  req.on('close', cleanup);
  res.on('close', cleanup);
}
