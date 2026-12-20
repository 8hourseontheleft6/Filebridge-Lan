/**
 * Device identity, trusted-device storage and automatic-connect crypto.
 *
 * Wire format and transcript strings intentionally mirror
 * src-tauri/src/identity.rs. The Node Hub is a development/self-hosted peer;
 * its private key is stored in the Hub data directory, while the Windows
 * desktop client protects its private key with DPAPI.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const PROTOCOL_VERSION = 1;
export const AUTO_AUTH_DOMAIN = 'filebridge-auto-auth-v1';

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');

export function nowMs() {
  return Date.now();
}

export function b64(bytes) {
  return Buffer.from(bytes).toString('base64url');
}

export function randomBytes(length) {
  return crypto.randomBytes(length);
}

export function decodeB64Exact(value, length) {
  const text = String(value || '').trim();
  if (!/^[A-Za-z0-9_-]+$/.test(text)) throw new Error('密钥编码无效');
  const bytes = Buffer.from(text, 'base64url');
  if (bytes.length !== length || b64(bytes) !== text) throw new Error('密钥长度无效');
  return bytes;
}

export function canonicalB64(value, length) {
  return b64(decodeB64Exact(value, length));
}

export function sha256Hex(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

export function tokenHash(token) {
  return sha256Hex(Buffer.from(String(token), 'utf8'));
}

export function fingerprintBytes(rawPublicKey) {
  return sha256Hex(rawPublicKey);
}

export function sanitizeDeviceName(value) {
  const clean = String(value || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 40);
  return clean || '未命名设备';
}

export function loadAutoConnectEnabled(dataDir) {
  try {
    const raw = fs.readFileSync(path.join(dataDir, 'device-settings.json'), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed?.autoConnectEnabled !== false;
  } catch {
    return true;
  }
}

export function saveAutoConnectEnabled(dataDir, enabled) {
  atomicWriteJson(path.join(dataDir, 'device-settings.json'), {
    autoConnectEnabled: Boolean(enabled),
  });
  return Boolean(enabled);
}

export function validatePublicIdentity(identity) {
  if (!identity || identity.version !== PROTOCOL_VERSION) throw new Error('不支持的设备身份协议');
  if (identity.algorithm !== 'ed25519') throw new Error('不支持的设备密钥算法');
  const raw = decodeB64Exact(identity.publicKey, 32);
  if (fingerprintBytes(raw) !== identity.fingerprint) throw new Error('设备公钥指纹不匹配');
  return raw;
}

function ed25519PublicKey(identity) {
  const raw = validatePublicIdentity(identity);
  return crypto.createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, raw]),
    format: 'der',
    type: 'spki',
  });
}

export function verifySignature(identity, message, signatureB64) {
  const signature = decodeB64Exact(signatureB64, 64);
  return crypto.verify(
    null,
    Buffer.from(String(message), 'utf8'),
    ed25519PublicKey(identity),
    signature,
  );
}

function atomicWriteJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(temp, filePath);
}

export class DeviceIdentity {
  constructor(publicIdentity, privateKey) {
    this.publicIdentity = publicIdentity;
    this.privateKey = privateKey;
  }

  static loadOrCreate(dataDir) {
    fs.mkdirSync(dataDir, { recursive: true });
    const filePath = path.join(dataDir, 'device-identity.json');
    if (fs.existsSync(filePath)) {
      const stored = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (stored.version !== PROTOCOL_VERSION || stored.algorithm !== 'ed25519') {
        throw new Error('设备身份文件版本无效');
      }
      const privateKey = crypto.createPrivateKey({
        key: Buffer.from(decodeB64Exact(stored.privateKey, 48), 'base64url'),
        format: 'der',
        type: 'pkcs8',
      });
      const publicIdentity = {
        version: PROTOCOL_VERSION,
        algorithm: 'ed25519',
        publicKey: stored.publicKey,
        fingerprint: stored.fingerprint,
      };
      validatePublicIdentity(publicIdentity);
      return new DeviceIdentity(publicIdentity, privateKey);
    }
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const spki = publicKey.export({ format: 'der', type: 'spki' });
    const raw = spki.subarray(spki.length - 32);
    const publicIdentity = {
      version: PROTOCOL_VERSION,
      algorithm: 'ed25519',
      publicKey: b64(raw),
      fingerprint: fingerprintBytes(raw),
    };
    const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' });
    atomicWriteJson(filePath, {
      version: PROTOCOL_VERSION,
      algorithm: 'ed25519',
      publicKey: publicIdentity.publicKey,
      fingerprint: publicIdentity.fingerprint,
      privateKey: b64(pkcs8),
      protection: 'file',
    });
    return new DeviceIdentity(publicIdentity, privateKey);
  }

  sign(message) {
    return crypto.sign(null, Buffer.from(String(message), 'utf8'), this.privateKey).toString('base64url');
  }
}

export class TrustedDeviceStore {
  constructor(dataDir) {
    this.filePath = path.join(dataDir, 'trusted-devices.json');
    this.devices = new Map();
    if (fs.existsSync(this.filePath)) {
      try {
        const items = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        if (Array.isArray(items)) {
          for (const item of items) {
            try {
              validatePublicIdentity({
                version: PROTOCOL_VERSION,
                algorithm: 'ed25519',
                publicKey: item.publicKey,
                fingerprint: item.fingerprint,
              });
              this.devices.set(item.fingerprint, item);
            } catch {
              // Ignore invalid records; valid devices can still be used.
            }
          }
        }
      } catch {
        // A corrupt trust file fails closed to an empty list.
      }
    }
  }

  persist() {
    const items = [...this.devices.values()].sort((a, b) => a.fingerprint.localeCompare(b.fingerprint));
    atomicWriteJson(this.filePath, items);
  }

  list() {
    return [...this.devices.values()]
      .sort((a, b) => (b.lastConnectedAt || b.pairedAt) - (a.lastConnectedAt || a.pairedAt));
  }

  get(fingerprint) {
    return this.devices.get(fingerprint) || null;
  }

  isTrusted(fingerprint) {
    return this.devices.has(fingerprint);
  }

  remember(identity, name, autoConnect) {
    validatePublicIdentity(identity);
    const cleanName = sanitizeDeviceName(name);
    const existing = this.devices.get(identity.fingerprint);
    const record = existing
      ? {
          ...existing,
          publicKey: identity.publicKey,
          name: cleanName,
          autoConnect: Boolean(autoConnect),
        }
      : {
          version: PROTOCOL_VERSION,
          fingerprint: identity.fingerprint,
          publicKey: identity.publicKey,
          name: cleanName,
          pairedAt: nowMs(),
          lastConnectedAt: null,
          autoConnect: Boolean(autoConnect),
          permissions: ['files'],
        };
    if (!existing && this.devices.size >= 256) throw new Error('已匹配设备数量已达上限');
    this.devices.set(record.fingerprint, record);
    this.persist();
    return record;
  }

  update(fingerprint, { name, autoConnect }) {
    const existing = this.devices.get(fingerprint);
    if (!existing) throw new Error('已匹配设备不存在');
    const next = {
      ...existing,
      ...(name !== undefined ? { name: sanitizeDeviceName(name) } : {}),
      ...(autoConnect !== undefined ? { autoConnect: Boolean(autoConnect) } : {}),
    };
    this.devices.set(fingerprint, next);
    this.persist();
    return next;
  }

  forget(fingerprint) {
    const removed = this.devices.delete(fingerprint);
    if (removed) this.persist();
    return removed;
  }

  touchConnected(fingerprint) {
    const existing = this.devices.get(fingerprint);
    if (!existing) return;
    this.devices.set(fingerprint, { ...existing, lastConnectedAt: nowMs() });
    this.persist();
  }
}

export function helloTranscript(host, client, clientNonce, hostNonce, clientEphemeral, hostEphemeral) {
  return `${AUTO_AUTH_DOMAIN}\nhello\nhost:${host.fingerprint}\nclient:${client.fingerprint}\nclientNonce:${clientNonce}\nhostNonce:${hostNonce}\nclientEphemeral:${clientEphemeral}\nhostEphemeral:${hostEphemeral}`;
}

export function clientProofTranscript(host, client, clientNonce, hostNonce, clientEphemeral, hostEphemeral) {
  return `${AUTO_AUTH_DOMAIN}\nclient-proof\nhost:${host.fingerprint}\nclient:${client.fingerprint}\nclientNonce:${clientNonce}\nhostNonce:${hostNonce}\nclientEphemeral:${clientEphemeral}\nhostEphemeral:${hostEphemeral}`;
}

export function connectRequestTranscript(host, client, clientNonce, hostNonce, clientEphemeral, hostEphemeral, name) {
  return `${AUTO_AUTH_DOMAIN}\nconnect-request\nhost:${host.fingerprint}\nclient:${client.fingerprint}\nclientNonce:${clientNonce}\nhostNonce:${hostNonce}\nclientEphemeral:${clientEphemeral}\nhostEphemeral:${hostEphemeral}\nname:${name}`;
}

export function approvedTranscript(host, client, requestId, remembered, tokenHashValue, expiresAt) {
  return `${AUTO_AUTH_DOMAIN}\nconnect-approved\nhost:${host.fingerprint}\nclient:${client.fingerprint}\nrequestId:${requestId}\nremembered:${Boolean(remembered)}\ntokenHash:${tokenHashValue}\nexpiresAt:${expiresAt}`;
}

export function autoResultTranscript(host, client, clientNonce, hostNonce, clientEphemeral, hostEphemeral, nonce, ciphertext) {
  return `${AUTO_AUTH_DOMAIN}\nauto-result\nhost:${host.fingerprint}\nclient:${client.fingerprint}\nclientNonce:${clientNonce}\nhostNonce:${hostNonce}\nclientEphemeral:${clientEphemeral}\nhostEphemeral:${hostEphemeral}\nnonce:${nonce}\nciphertext:${ciphertext}`;
}

export function deriveSessionKey(shared, host, client, clientNonce, hostNonce, clientEphemeral, hostEphemeral) {
  if (!shared || shared.length !== 32 || shared.every((byte) => byte === 0)) {
    throw new Error('ECDH 共享密钥无效');
  }
  const info = `${AUTO_AUTH_DOMAIN}\nsession-key\nhost:${host.fingerprint}\nclient:${client.fingerprint}\nclientNonce:${clientNonce}\nhostNonce:${hostNonce}\nclientEphemeral:${clientEphemeral}\nhostEphemeral:${hostEphemeral}`;
  return Buffer.from(crypto.hkdfSync(
    'sha256',
    shared,
    Buffer.from(AUTO_AUTH_DOMAIN, 'utf8'),
    Buffer.from(info, 'utf8'),
    32,
  ));
}

export function generateX25519() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const raw = spki.subarray(spki.length - 32);
  return { privateKey, publicKeyObject: publicKey, raw, publicKeyB64: b64(raw) };
}

export function x25519PublicKey(raw) {
  return crypto.createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, raw]),
    format: 'der',
    type: 'spki',
  });
}

export function x25519Shared(privateKey, peerRaw) {
  return crypto.diffieHellman({ privateKey, publicKey: x25519PublicKey(peerRaw) });
}

export function encryptSessionToken(key, aad, token, expiresAt) {
  const nonce = randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(String(aad), 'utf8'));
  const encrypted = Buffer.concat([
    cipher.update(`${token}\n${expiresAt}`, 'utf8'),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return { ciphertext: b64(encrypted), nonce: b64(nonce) };
}

export function decryptSessionToken(key, aad, ciphertextB64, nonceB64) {
  const encrypted = Buffer.from(String(ciphertextB64), 'base64url');
  const nonce = decodeB64Exact(nonceB64, 12);
  if (encrypted.length <= 16) throw new Error('会话密文无效');
  const ciphertext = encrypted.subarray(0, encrypted.length - 16);
  const tag = encrypted.subarray(encrypted.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAAD(Buffer.from(String(aad), 'utf8'));
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  const separator = plain.indexOf('\n');
  if (separator < 1) throw new Error('会话内容无效');
  const token = plain.slice(0, separator);
  const expiresAt = Number(plain.slice(separator + 1));
  if (!token || !Number.isSafeInteger(expiresAt)) throw new Error('会话内容无效');
  return { token, expiresAt };
}
