/**
 * Device identity, challenge-response authentication and trusted-device
 * endpoints. Mirrors src-tauri/src/hub/device_auth.rs.
 */

import crypto from 'node:crypto';

import {
  PROTOCOL_VERSION,
  autoResultTranscript,
  b64,
  canonicalB64,
  clientProofTranscript,
  decodeB64Exact,
  deriveSessionKey,
  encryptSessionToken,
  generateX25519,
  helloTranscript,
  randomBytes,
  saveAutoConnectEnabled,
  validatePublicIdentity,
  verifySignature,
  x25519Shared,
} from './identity.mjs';
import { isLoopback, readJson, sendJson } from './http.mjs';
import { issueToken } from './security.mjs';
import { DATA_DIR, state } from './state.mjs';

const CHALLENGE_TTL_MS = 30_000;
const AUTO_TOKEN_TTL_MS = 60 * 60 * 1000;
const MAX_CHALLENGES = 128;
const AUTH_WINDOW_MS = 60_000;
const AUTH_PER_IP = 60;
const AUTH_GLOBAL = 600;

function authLimited(req) {
  const ip = req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  let item = state.authRate.get(ip);
  if (!item || now >= item.resetAt) {
    item = { count: 0, resetAt: now + AUTH_WINDOW_MS };
    state.authRate.set(ip, item);
  }
  if (now >= state.authGlobal.resetAt) {
    state.authGlobal = { count: 0, resetAt: now + AUTH_WINDOW_MS };
  }
  if (item.count >= AUTH_PER_IP || state.authGlobal.count >= AUTH_GLOBAL) return true;
  item.count += 1;
  state.authGlobal.count += 1;
  return false;
}

function cleanChallenges() {
  const now = Date.now();
  for (const [id, challenge] of state.challenges) {
    if (challenge.expiresAt <= now) state.challenges.delete(id);
  }
}

export function takeChallenge(id) {
  cleanChallenges();
  const challenge = state.challenges.get(id);
  if (!challenge) return { status: 404, error: '认证挑战不存在或已使用' };
  state.challenges.delete(id);
  if (challenge.expiresAt <= Date.now()) return { status: 410, error: '认证挑战已过期' };
  return { challenge };
}

export function handleGetIdentity(req, res) {
  sendJson(res, 200, state.identity.publicIdentity);
}

export async function handleCreateChallenge(req, res) {
  if (authLimited(req)) {
    sendJson(res, 429, { error: '认证请求过多，请稍后再试' });
    return;
  }
  let body;
  try {
    body = await readJson(req);
  } catch {
    sendJson(res, 400, { error: '认证请求格式错误' });
    return;
  }
  if (body?.protocol !== PROTOCOL_VERSION) {
    sendJson(res, 400, { error: '不支持的认证协议' });
    return;
  }
  try {
    validatePublicIdentity(body.clientIdentity);
  } catch (error) {
    sendJson(res, 400, { error: error.message });
    return;
  }
  let clientNonce;
  let clientEphemeral;
  try {
    clientNonce = canonicalB64(body.clientNonce, 32);
    clientEphemeral = canonicalB64(body.clientEphemeralPublicKey, 32);
  } catch (error) {
    sendJson(res, 400, { error: error.message });
    return;
  }
  cleanChallenges();
  if (state.challenges.size >= MAX_CHALLENGES) {
    sendJson(res, 429, { error: '待处理认证挑战过多，请稍后再试' });
    return;
  }

  const hostIdentity = state.identity.publicIdentity;
  const hostNonce = b64(randomBytes(32));
  const hostKey = generateX25519();
  const hostEphemeral = hostKey.publicKeyB64;
  const hello = helloTranscript(
    hostIdentity,
    body.clientIdentity,
    clientNonce,
    hostNonce,
    clientEphemeral,
    hostEphemeral,
  );
  const hostSignature = state.identity.sign(hello);
  const challengeId = crypto.randomUUID();
  const expiresAt = Date.now() + CHALLENGE_TTL_MS;
  state.challenges.set(challengeId, {
    clientIdentity: body.clientIdentity,
    clientNonce,
    hostNonce,
    clientEphemeral,
    hostEphemeral,
    hostPrivateKey: hostKey.privateKey,
    expiresAt,
  });
  sendJson(res, 201, {
    protocol: PROTOCOL_VERSION,
    challengeId,
    expiresAt,
    hostNonce,
    hostEphemeralPublicKey: hostEphemeral,
    hostIdentity,
    hostSignature,
  });
}

export async function handleAutoConnect(req, res) {
  if (authLimited(req)) {
    sendJson(res, 429, { error: '认证请求过多，请稍后再试' });
    return;
  }
  let body;
  try {
    body = await readJson(req);
  } catch {
    sendJson(res, 400, { error: '自动连接请求格式错误' });
    return;
  }
  if (body?.protocol !== PROTOCOL_VERSION) {
    sendJson(res, 400, { error: '不支持的认证协议' });
    return;
  }
  const taken = takeChallenge(String(body.challengeId || ''));
  if (!taken.challenge) {
    sendJson(res, taken.status, { error: taken.error });
    return;
  }
  const challenge = taken.challenge;
  const hostIdentity = state.identity.publicIdentity;
  const proof = clientProofTranscript(
    hostIdentity,
    challenge.clientIdentity,
    challenge.clientNonce,
    challenge.hostNonce,
    challenge.clientEphemeral,
    challenge.hostEphemeral,
  );
  if (!verifySignature(challenge.clientIdentity, proof, body.clientSignature)) {
    sendJson(res, 401, { error: '设备身份校验失败' });
    return;
  }
  const record = state.trust.get(challenge.clientIdentity.fingerprint);
  if (!record) {
    sendJson(res, 403, { code: 'not_trusted', error: '此设备尚未被主机记住' });
    return;
  }
  if (record.publicKey !== challenge.clientIdentity.publicKey) {
    sendJson(res, 403, { code: 'identity_changed', error: '设备公钥已变化，请重新配对' });
    return;
  }
  if (!state.autoConnectEnabled || !record.autoConnect) {
    sendJson(res, 403, { code: 'auto_connect_disabled', error: '此设备的自动连接已关闭' });
    return;
  }

  try {
    const clientEphemeralRaw = decodeB64Exact(challenge.clientEphemeral, 32);
    const shared = x25519Shared(challenge.hostPrivateKey, clientEphemeralRaw);
    const key = deriveSessionKey(
      shared,
      hostIdentity,
      challenge.clientIdentity,
      challenge.clientNonce,
      challenge.hostNonce,
      challenge.clientEphemeral,
      challenge.hostEphemeral,
    );
    const issued = issueToken(challenge.clientIdentity.fingerprint, AUTO_TOKEN_TTL_MS, null);
    const encrypted = encryptSessionToken(key, proof, issued.token, issued.expiresAt);
    const resultTranscript = autoResultTranscript(
      hostIdentity,
      challenge.clientIdentity,
      challenge.clientNonce,
      challenge.hostNonce,
      challenge.clientEphemeral,
      challenge.hostEphemeral,
      encrypted.nonce,
      encrypted.ciphertext,
    );
    const hostSignature = state.identity.sign(resultTranscript);
    state.trust.touchConnected(challenge.clientIdentity.fingerprint);
    sendJson(res, 200, {
      protocol: PROTOCOL_VERSION,
      nonce: encrypted.nonce,
      ciphertext: encrypted.ciphertext,
      hostSignature,
    });
  } catch (error) {
    sendJson(res, 500, { error: error.message || '自动连接失败' });
  }
}

export function handleGetTrustSettings(req, res) {
  if (!isLoopback(req)) {
    sendJson(res, 403, { error: '只有主机本机可以管理已匹配设备' });
    return;
  }
  sendJson(res, 200, { autoConnectEnabled: state.autoConnectEnabled });
}

export async function handleUpdateTrustSettings(req, res) {
  if (!isLoopback(req)) {
    sendJson(res, 403, { error: '只有主机本机可以管理已匹配设备' });
    return;
  }
  let body;
  try {
    body = await readJson(req);
  } catch {
    sendJson(res, 400, { error: '请求格式错误' });
    return;
  }
  if (typeof body?.enabled !== 'boolean') {
    sendJson(res, 400, { error: '缺少 enabled 设置' });
    return;
  }
  try {
    state.autoConnectEnabled = saveAutoConnectEnabled(DATA_DIR, body.enabled);
    sendJson(res, 200, { autoConnectEnabled: state.autoConnectEnabled });
  } catch (error) {
    sendJson(res, 500, { error: error.message || '保存设置失败' });
  }
}

export function handleListTrustedDevices(req, res) {
  if (!isLoopback(req)) {
    sendJson(res, 403, { error: '只有主机本机可以管理已匹配设备' });
    return;
  }
  sendJson(res, 200, state.trust.list());
}

export async function handleUpdateTrustedDevice(req, res, fingerprint) {
  if (!isLoopback(req)) {
    sendJson(res, 403, { error: '只有主机本机可以管理已匹配设备' });
    return;
  }
  if (!/^[a-f0-9]{64}$/i.test(fingerprint)) {
    sendJson(res, 404, { error: '已匹配设备不存在' });
    return;
  }
  let body;
  try {
    body = await readJson(req);
  } catch {
    sendJson(res, 400, { error: '请求格式错误' });
    return;
  }
  if (body?.name === undefined && body?.autoConnect === undefined) {
    sendJson(res, 400, { error: '没有需要更新的字段' });
    return;
  }
  try {
    const updated = state.trust.update(fingerprint.toLowerCase(), {
      name: body.name,
      autoConnect: body.autoConnect,
    });
    sendJson(res, 200, updated);
  } catch (error) {
    sendJson(res, error.message.includes('不存在') ? 404 : 500, { error: error.message });
  }
}

export function handleForgetTrustedDevice(req, res, fingerprint) {
  if (!isLoopback(req)) {
    sendJson(res, 403, { error: '只有主机本机可以管理已匹配设备' });
    return;
  }
  const key = fingerprint.toLowerCase();
  state.trust.forget(key);
  for (const [token, entry] of state.tokens) {
    if (entry.deviceFingerprint === key) state.tokens.delete(token);
  }
  res.writeHead(204);
  res.end();
}
