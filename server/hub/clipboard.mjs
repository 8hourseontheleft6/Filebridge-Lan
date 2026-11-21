/**
 * Filebridge-Lan - Node Hub clipboard.
 *
 * In-memory text clipboard with a 256 KiB cap, per-IP/global write throttling,
 * SHA-256 dedupe and host-only enable/disable. Mirrors
 * src-tauri/src/hub/clipboard.rs; the text itself is never logged.
 */

import crypto from 'node:crypto';

import {
  CLIPBOARD_MAX_BYTES,
  CLIPBOARD_MAX_WRITES_PER_IP,
  CLIPBOARD_MAX_WRITES_PER_WINDOW,
  CLIPBOARD_WINDOW_MS,
  state,
} from './state.mjs';
import { isLoopback, readJson, sendJson } from './http.mjs';

export function clipboardSnapshot() {
  const clipboard = state.clipboard;
  return {
    enabled: clipboard.enabled,
    text: clipboard.enabled && clipboard.text ? clipboard.text : null,
    hash: clipboard.enabled ? clipboard.hash : null,
    updatedAt: clipboard.enabled ? clipboard.updatedAt : null,
    revision: clipboard.revision,
    source: clipboard.enabled ? clipboard.source : null,
    maxBytes: CLIPBOARD_MAX_BYTES,
  };
}

export function clipboardRateLimited(ip) {
  const now = Date.now();
  const cutoff = now - CLIPBOARD_WINDOW_MS;
  const writes = state.clipboardWrites;
  writes.global = writes.global.filter((value) => value > cutoff);
  const recent = (writes.byIp.get(ip) || []).filter((value) => value > cutoff);
  if (writes.global.length >= CLIPBOARD_MAX_WRITES_PER_WINDOW
    || recent.length >= CLIPBOARD_MAX_WRITES_PER_IP) {
    writes.byIp.set(ip, recent);
    return true;
  }
  writes.global.push(now);
  recent.push(now);
  writes.byIp.set(ip, recent);
  return false;
}

export function clipboardHash(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

export function clearClipboard() {
  const clipboard = state.clipboard;
  clipboard.text = '';
  clipboard.hash = null;
  clipboard.updatedAt = null;
  clipboard.source = null;
  clipboard.revision += 1;
}

export async function handleClipboardEnabled(req, res) {
  if (!isLoopback(req)) {
    sendJson(res, 403, { error: '只有主机本机可以开启文字同步', code: 'clipboard_host_only' });
    return;
  }
  let body;
  try {
    body = await readJson(req);
  } catch {
    sendJson(res, 400, { error: '请求格式错误', code: 'clipboard_bad_request' });
    return;
  }
  if (typeof body.enabled !== 'boolean') {
    sendJson(res, 400, { error: 'enabled 必须是布尔值', code: 'clipboard_bad_request' });
    return;
  }
  state.clipboard.enabled = body.enabled;
  if (!body.enabled) clearClipboard();
  sendJson(res, 200, clipboardSnapshot());
}

export function handleClipboardGet(res) {
  sendJson(res, 200, clipboardSnapshot());
}

export async function handleClipboardWrite(req, res) {
  const ip = req.socket.remoteAddress || 'unknown';
  if (clipboardRateLimited(ip)) {
    sendJson(res, 429, { error: '文字同步过于频繁，请稍后再试', code: 'clipboard_rate_limited' });
    return;
  }
  if (!state.clipboard.enabled) {
    sendJson(res, 409, { error: '文字同步未开启', code: 'clipboard_disabled' });
    return;
  }
  let body;
  try {
    body = await readJson(req, CLIPBOARD_MAX_BYTES * 2 + 4096);
  } catch {
    sendJson(res, 413, { error: '文本超过 256 KiB 限制', code: 'clipboard_too_large' });
    return;
  }
  if (typeof body.text !== 'string') {
    sendJson(res, 400, { error: '请求必须包含 text', code: 'clipboard_bad_request' });
    return;
  }
  if (Buffer.byteLength(body.text, 'utf8') > CLIPBOARD_MAX_BYTES) {
    sendJson(res, 413, { error: '文本超过 256 KiB 限制', code: 'clipboard_too_large' });
    return;
  }
  const hash = clipboardHash(body.text);
  if (hash !== state.clipboard.hash) {
    state.clipboard.text = body.text;
    state.clipboard.hash = hash;
    state.clipboard.updatedAt = Date.now();
    // Derived from the socket, never from the client: a remote caller must not
    // be able to claim "desktop" and suppress the host's clipboard write.
    state.clipboard.source = isLoopback(req) ? 'desktop' : 'phone';
    state.clipboard.revision += 1;
  }
  sendJson(res, 200, clipboardSnapshot());
}

export function handleClipboardDelete(res) {
  clearClipboard();
  sendJson(res, 200, clipboardSnapshot());
}
