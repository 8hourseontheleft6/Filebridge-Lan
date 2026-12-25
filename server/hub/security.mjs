/**
 * Filebridge-Lan - Node Hub security.
 *
 * Host/Origin guard, bearer-token extraction/verification, pairing rate
 * limiting and token issuance, plus the session/pair handlers. Every rule here
 * is part of the Hub contract: keep it in step with src-tauri/src/hub/auth.rs.
 */

import crypto from 'node:crypto';

import { PORT, TOKEN_TTL_MS, newSessionCode, state } from './state.mjs';
import {
  isLoopback,
  readJson,
  secureEqual,
  sendJson,
  setCors,
  splitHost,
} from './http.mjs';
import { lanIps } from './network.mjs';

export function allowedHosts() {
  return new Set(['localhost', '127.0.0.1', '::1', ...lanIps().map((x) => x.ip)]);
}

export function allowedHost(req) {
  const { host, port } = splitHost(req.headers.host || '');
  if (!host) return false;
  if (port !== null && port !== PORT) return false;
  return allowedHosts().has(host);
}

export function allowedOrigin(origin) {
  if (!origin || origin === 'null') return false;
  if (origin === 'http://tauri.localhost') return true;
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:') return false;
  const host = parsed.hostname.toLowerCase();
  const local = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  const lan = lanIps().some((x) => x.ip === host);
  if (!local && !lan) return false;
  const port = Number(parsed.port || 80);
  return port === PORT || port === 5173;
}

export function securityGuard(req, res) {
  if (!allowedHost(req)) {
    sendJson(res, 403, { error: 'Host 不允许' });
    return false;
  }
  const origin = req.headers.origin;
  if (origin && (origin === 'null' || !allowedOrigin(origin))) {
    sendJson(res, 403, { error: 'Origin 不允许' });
    return false;
  }
  setCors(req, res, allowedOrigin);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return false;
  }
  return true;
}

export function requestToken(req, url) {
  const authorization = String(req.headers.authorization || '');
  const bearer = authorization.startsWith('Bearer ')
    ? authorization.slice(7).trim()
    : '';
  return String(
    bearer
    || req.headers['x-filebridge-token']
    || url.searchParams.get('token')
    || ''
  ).trim();
}

export function requireToken(req, res, url) {
  const token = requestToken(req, url);
  if (!token) {
    sendJson(res, 401, { error: '未授权' });
    return false;
  }
  const now = Date.now();
  for (const [stored, entry] of state.tokens) {
    if (!entry || entry.expiresAt <= now
      || (entry.deviceFingerprint && !state.trust?.isTrusted(entry.deviceFingerprint))) {
      state.tokens.delete(stored);
    }
  }
  const stored = [...state.tokens.keys()].find((candidate) => secureEqual(candidate, token));
  if (!stored) {
    sendJson(res, 401, { error: '未授权' });
    return false;
  }
  req.filebridgeAuth = state.tokens.get(stored);
  return true;
}

export function isTokenActive(token, now = Date.now()) {
  const entry = state.tokens.get(token);
  if (!entry || entry.expiresAt <= now) return false;
  if (entry.deviceFingerprint && !state.trust?.isTrusted(entry.deviceFingerprint)) return false;
  return true;
}

export function pairRateLimited(req) {
  const ip = req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const item = state.pairFailures.get(ip);
  if (!item || now >= item.resetAt) {
    state.pairFailures.set(ip, { count: 0, resetAt: now + 60_000 });
  }
  const current = state.pairFailures.get(ip);
  if (current.count >= 10) return true;

  if (now >= state.pairGlobal.resetAt) {
    state.pairGlobal = { count: 0, resetAt: now + 60_000 };
  }
  if (state.pairGlobal.count >= 300) return true;

  current.count += 1;
  state.pairGlobal.count += 1;
  return false;
}

export function browserDeviceLabel() {
  return `浏览器 ${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
}

export function issueToken(deviceFingerprint = null, ttlMs = TOKEN_TTL_MS, deviceLabel = null) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  for (const [stored, entry] of state.tokens) {
    if (!entry || entry.expiresAt <= now
      || (entry.deviceFingerprint && !state.trust?.isTrusted(entry.deviceFingerprint))) {
      state.tokens.delete(stored);
    }
  }
  if (state.tokens.size >= 256) {
    const oldest = state.tokens.keys().next().value;
    if (oldest) state.tokens.delete(oldest);
  }
  const expiresAt = now + ttlMs;
  state.tokens.set(token, { expiresAt, deviceFingerprint, deviceLabel });
  return { token, expiresAt };
}

export function handleSession(req, res) {
  if (!isLoopback(req)) {
    sendJson(res, 403, { error: '会话码只允许本机读取' });
    return;
  }
  sendJson(res, 200, { code: state.sessionCode });
}

export function handleSessionRotate(req, res) {
  if (!isLoopback(req)) {
    sendJson(res, 403, { error: '会话码只允许本机轮换' });
    return;
  }
  state.sessionCode = newSessionCode();
  state.tokens.clear();
  state.inboxes.clear();
  sendJson(res, 200, { code: state.sessionCode });
}

export async function handlePair(req, res) {
  if (pairRateLimited(req)) {
    sendJson(res, 429, { error: '配对尝试次数过多，请稍后再试' });
    return;
  }
  let body;
  try {
    body = await readJson(req);
  } catch {
    sendJson(res, 400, { error: '请求格式错误' });
    return;
  }
  const code = String(body.code || '').trim();
  if (!secureEqual(code, state.sessionCode)) {
    sendJson(res, 401, { error: '配对失败' });
    return;
  }
  state.pairFailures.delete(req.socket.remoteAddress || 'unknown');
  sendJson(res, 200, issueToken(null, TOKEN_TTL_MS, browserDeviceLabel()));
}
