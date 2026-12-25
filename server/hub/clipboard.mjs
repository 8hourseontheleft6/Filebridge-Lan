/**
 * Filebridge-Lan - Node Hub clipboard and persistent shared-text history.
 * Mirrors src-tauri/src/hub/clipboard.rs; existing /api/clipboard behavior is
 * preserved and history is exposed through additive endpoints.
 */

import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  CLIPBOARD_MAX_BYTES,
  CLIPBOARD_MAX_WRITES_PER_IP,
  CLIPBOARD_MAX_WRITES_PER_WINDOW,
  CLIPBOARD_WINDOW_MS,
  DATA_DIR,
  state,
} from './state.mjs';
import { isLoopback, readJson, sendJson } from './http.mjs';

export const CLIPBOARD_HISTORY_MAX_ITEMS = 50;
export const CLIPBOARD_HISTORY_MAX_TOTAL_BYTES = 4 * 1024 * 1024;
const HISTORY_PATH = path.join(DATA_DIR, 'clipboard-history.json');

function localDeviceName() {
  try { return os.hostname() || '本机'; }
  catch { return '本机'; }
}

function sourceDevice(req, source) {
  if (isLoopback(req)) {
    return { id: 'local', name: localDeviceName(), kind: 'local' };
  }
  const auth = req.filebridgeAuth;
  if (auth?.deviceFingerprint) {
    const record = state.trust?.get(auth.deviceFingerprint);
    return {
      id: auth.deviceFingerprint,
      name: record?.name || auth.deviceLabel || '已匹配电脑',
      kind: 'desktop',
    };
  }
  if (auth?.deviceLabel) {
    return {
      id: `session:${auth.deviceLabel}`,
      name: auth.deviceLabel,
      kind: 'browser',
    };
  }
  return {
    id: 'remote',
    name: '连接设备',
    kind: source === 'phone' ? 'browser' : 'device',
  };
}

export function clipboardSnapshot() {
  const clipboard = state.clipboard;
  return {
    enabled: clipboard.enabled,
    text: clipboard.enabled && clipboard.text ? clipboard.text : null,
    hash: clipboard.enabled ? clipboard.hash : null,
    updatedAt: clipboard.enabled ? clipboard.updatedAt : null,
    revision: clipboard.revision,
    source: clipboard.enabled ? clipboard.source : null,
    sourceDevice: clipboard.enabled ? clipboard.sourceDevice : null,
    maxBytes: CLIPBOARD_MAX_BYTES,
  };
}

function historyResponse() {
  return {
    items: state.clipboard.history,
    maxItems: CLIPBOARD_HISTORY_MAX_ITEMS,
    maxTotalBytes: CLIPBOARD_HISTORY_MAX_TOTAL_BYTES,
  };
}

export async function loadClipboardHistory() {
  try {
    const items = JSON.parse(await fsp.readFile(HISTORY_PATH, 'utf8'));
    if (!Array.isArray(items)) return [];
    const valid = items.filter((item) => item && typeof item.text === 'string'
      && Buffer.byteLength(item.text, 'utf8') <= CLIPBOARD_MAX_BYTES
      && typeof item.hash === 'string' && item.hash);
    while (valid.length > CLIPBOARD_HISTORY_MAX_ITEMS
      || valid.reduce((sum, item) => sum + Buffer.byteLength(item.text, 'utf8'), 0) > CLIPBOARD_HISTORY_MAX_TOTAL_BYTES) {
      valid.pop();
    }
    return valid;
  } catch {
    return [];
  }
}

async function persistHistory() {
  const temp = `${HISTORY_PATH}.tmp-${crypto.randomUUID()}`;
  try {
    await fsp.mkdir(DATA_DIR, { recursive: true });
    await fsp.writeFile(temp, JSON.stringify(state.clipboard.history, null, 2), 'utf8');
    await fsp.rename(temp, HISTORY_PATH);
  } catch {
    await fsp.rm(temp, { force: true }).catch(() => {});
  }
}

function appendHistory(text, hash, source, device, now) {
  const history = state.clipboard.history;
  let entry = history.find((item) => item.hash === hash);
  if (entry) {
    history.splice(history.indexOf(entry), 1);
    entry = { ...entry, text, source, sourceDevice: device, lastSeenAt: now };
  } else {
    entry = {
      id: crypto.randomUUID(),
      text,
      hash,
      source,
      sourceDevice: device,
      firstSeenAt: now,
      lastSeenAt: now,
    };
  }
  history.unshift(entry);
  while (history.length > CLIPBOARD_HISTORY_MAX_ITEMS
    || history.reduce((sum, item) => sum + Buffer.byteLength(item.text, 'utf8'), 0) > CLIPBOARD_HISTORY_MAX_TOTAL_BYTES) {
    history.pop();
  }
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
  clipboard.sourceDevice = null;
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
  if (!body.enabled) {
    clearClipboard();
    state.clipboard.history = [];
    await persistHistory();
  }
  sendJson(res, 200, clipboardSnapshot());
}

export function handleClipboardGet(res) {
  sendJson(res, 200, clipboardSnapshot());
}

export function handleClipboardHistoryGet(res) {
  sendJson(res, 200, historyResponse());
}

export async function handleClipboardHistoryClear(req, res) {
  state.clipboard.history = [];
  await persistHistory();
  sendJson(res, 200, historyResponse());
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
  const source = isLoopback(req) ? 'desktop' : 'phone';
  const device = sourceDevice(req, source);
  const hash = clipboardHash(body.text);
  const now = Date.now();
  if (hash !== state.clipboard.hash) {
    state.clipboard.text = body.text;
    state.clipboard.hash = hash;
    state.clipboard.updatedAt = now;
    state.clipboard.source = source;
    state.clipboard.sourceDevice = device;
    state.clipboard.revision += 1;
  }
  appendHistory(body.text, hash, source, device, now);
  await persistHistory();
  sendJson(res, 200, clipboardSnapshot());
}

export async function handleClipboardDelete(req, res) {
  clearClipboard();
  sendJson(res, 200, clipboardSnapshot());
}
