/**
 * Filebridge-Lan - Node Hub connect requests.
 *
 * The browser/desktop connect handshake: create, list, status and decision,
 * plus the pending cap, per-IP/global rate limit and TTL cleanup. Mirrors
 * src-tauri/src/hub/connect.rs.
 */

import crypto from 'node:crypto';

import { CONNECT_MAX_PENDING, CONNECT_TTL_MS, state } from './state.mjs';
import { isLoopback, readJson, secureEqual, sendJson } from './http.mjs';
import { issueToken } from './security.mjs';
import { takeChallenge } from './device-auth.mjs';
import {
  approvedTranscript,
  connectRequestTranscript,
  tokenHash,
  verifySignature,
} from './identity.mjs';

function connectRateLimited(req) {
  const ip = req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  let item = state.connectRate.get(ip);
  if (!item || now >= item.resetAt) {
    item = { count: 0, resetAt: now + 60_000 };
    state.connectRate.set(ip, item);
  }
  if (now >= state.connectGlobal.resetAt) {
    state.connectGlobal = { count: 0, resetAt: now + 60_000 };
  }
  if (item.count >= 10 || state.connectGlobal.count >= 120) return true;
  item.count += 1;
  state.connectGlobal.count += 1;
  return false;
}

function cleanConnectRequests() {
  const now = Date.now();
  for (const [id, request] of state.connectRequests) {
    if (request.expiresAt + 5 * 60_000 < now) state.connectRequests.delete(id);
  }
}

function pendingConnectRequests() {
  cleanConnectRequests();
  return [...state.connectRequests.values()]
    .filter((request) => request.status === 'pending' && request.expiresAt > Date.now())
    .sort((a, b) => a.createdAt - b.createdAt);
}

function connectRequestName(value) {
  const clean = String(value || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 40);
  return clean || '未命名设备';
}

function connectSecretFrom(req) {
  return String(req.headers['x-connect-secret'] || '').trim();
}

export async function handleCreateConnectRequest(req, res) {
  if (connectRateLimited(req)) {
    sendJson(res, 429, { error: '连接请求过多，请稍后再试' });
    return;
  }
  let body;
  try {
    body = await readJson(req);
  } catch {
    sendJson(res, 400, { error: '请求格式错误' });
    return;
  }
  cleanConnectRequests();
  const pending = [...state.connectRequests.values()].filter(
    (request) => request.status === 'pending' && request.expiresAt > Date.now()
  );
  if (pending.length >= CONNECT_MAX_PENDING) {
    sendJson(res, 429, { error: '主机待确认请求过多，请稍后再试' });
    return;
  }
  const now = Date.now();
  const name = connectRequestName(body.name);
  let clientIdentity = null;
  const hasChallenge = body.challengeId !== undefined || body.clientSignature !== undefined;
  if (hasChallenge) {
    if (typeof body.challengeId !== 'string' || typeof body.clientSignature !== 'string') {
      sendJson(res, 400, { error: '认证挑战参数不完整' });
      return;
    }
    const taken = takeChallenge(body.challengeId);
    if (!taken.challenge) {
      sendJson(res, taken.status, { error: taken.error });
      return;
    }
    const challenge = taken.challenge;
    const transcript = connectRequestTranscript(
      state.identity.publicIdentity,
      challenge.clientIdentity,
      challenge.clientNonce,
      challenge.hostNonce,
      challenge.clientEphemeral,
      challenge.hostEphemeral,
      name,
    );
    if (!verifySignature(challenge.clientIdentity, transcript, body.clientSignature)) {
      sendJson(res, 401, { error: '设备身份校验失败' });
      return;
    }
    clientIdentity = challenge.clientIdentity;
  }
  const request = {
    id: crypto.randomUUID(),
    secret: crypto.randomBytes(32).toString('base64url'),
    name,
    ip: req.socket.remoteAddress || 'unknown',
    createdAt: now,
    expiresAt: now + CONNECT_TTL_MS,
    status: 'pending',
    clientIdentity,
    remembered: false,
    hostSignature: null,
  };
  state.connectRequests.set(request.id, request);
  sendJson(res, 201, {
    requestId: request.id,
    requestSecret: request.secret,
    expiresAt: request.expiresAt,
    ttlMs: CONNECT_TTL_MS,
  });
}

export function handleListConnectRequests(req, res) {
  if (!isLoopback(req)) {
    sendJson(res, 403, { error: '只有主机本机可以查看连接请求' });
    return;
  }
  sendJson(res, 200, {
    requests: pendingConnectRequests().map((request) => ({
      id: request.id,
      name: request.name,
      ip: request.ip,
      createdAt: request.createdAt,
      expiresAt: request.expiresAt,
      identity: request.clientIdentity || undefined,
      canRemember: Boolean(request.clientIdentity),
    })),
  });
}

function sendConnectStatus(res, request) {
  if (request.status === 'approved' && request.token) {
    const payload = {
      status: 'approved',
      token: request.token,
      expiresAt: request.tokenExpiresAt,
    };
    if (request.clientIdentity) {
      payload.hostIdentity = state.identity.publicIdentity;
      payload.remembered = Boolean(request.remembered);
      payload.hostSignature = request.hostSignature;
    }
    sendJson(res, 200, payload);
    return;
  }
  if (request.status === 'denied') {
    sendJson(res, 200, { status: 'denied' });
    return;
  }
  if (request.expiresAt <= Date.now()) {
    sendJson(res, 200, { status: 'expired' });
    return;
  }
  sendJson(res, 200, { status: 'pending', expiresAt: request.expiresAt });
}

export function handleConnectStatus(req, res, id) {
  const request = state.connectRequests.get(id);
  if (!request || !secureEqual(connectSecretFrom(req), request.secret)) {
    sendJson(res, 404, { error: '连接请求不存在' });
    return;
  }
  sendConnectStatus(res, request);
}

export async function handleConnectDecision(req, res, id) {
  if (!isLoopback(req)) {
    sendJson(res, 403, { error: '只有主机本机可以确认连接' });
    return;
  }
  let body;
  try {
    body = await readJson(req);
  } catch {
    sendJson(res, 400, { error: '请求格式错误' });
    return;
  }
  cleanConnectRequests();
  const request = state.connectRequests.get(id);
  if (!request) {
    sendJson(res, 404, { error: '连接请求不存在' });
    return;
  }
  if (request.expiresAt <= Date.now()) {
    sendJson(res, 410, { error: '连接请求已过期' });
    return;
  }
  if (request.status !== 'pending') {
    sendJson(res, 409, { error: '连接请求已处理' });
    return;
  }
  if (body.approve === true) {
    const remember = body.remember === true && Boolean(request.clientIdentity);
    if (remember) {
      state.trust.remember(request.clientIdentity, request.name, true);
      state.trust.touchConnected(request.clientIdentity.fingerprint);
    }
    const issued = issueToken(
      request.clientIdentity?.fingerprint || null,
      undefined,
      request.clientIdentity ? request.name : null,
    );
    if (request.clientIdentity) {
      request.remembered = remember;
      request.hostSignature = state.identity.sign(approvedTranscript(
        state.identity.publicIdentity,
        request.clientIdentity,
        request.id,
        remember,
        tokenHash(issued.token),
        issued.expiresAt,
      ));
    }
    request.status = 'approved';
    request.token = issued.token;
    request.tokenExpiresAt = issued.expiresAt;
    sendJson(res, 200, { status: 'approved', expiresAt: request.expiresAt });
    return;
  }
  request.status = 'denied';
  sendJson(res, 200, { status: 'denied' });
}
