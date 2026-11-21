import { sha256 } from '@noble/hashes/sha256';

import { decryptChunk, encryptChunk, importTransferKey, randomTransferKey } from './crypto';
import {
  buildRelayLink,
  completeRelayTransfer,
  createRelayTransfer,
  downloadRelayChunk,
  getRelayByCode,
  normalizeRelayBase,
  uploadRelayChunk,
} from './relayApi';
import type {
  CreatedTransfer,
  RelayFileSource,
  RelayMeta,
  RelayProgress,
  RelayResult,
} from './types';

/** Fixed relay chunk size; the server confirms the effective size in `CreatedTransfer`. */
export const RELAY_CHUNK_SIZE = 4 * 1024 * 1024;

/**
 * Network seam for the relay pipeline. The default implementation is the HTTP
 * client; tests pass a fake so chunk ordering, abort and hashing can be checked
 * without a relay server.
 */
export interface RelayTransport {
  create(
    base: string,
    input: { name: string; size: number; chunkSize: number },
    accessToken: string,
    signal?: AbortSignal,
  ): Promise<CreatedTransfer>;
  uploadChunk(
    base: string,
    id: string,
    index: number,
    data: ArrayBuffer,
    uploadToken: string,
    signal?: AbortSignal,
  ): Promise<void>;
  complete(base: string, id: string, uploadToken: string, signal?: AbortSignal): Promise<RelayMeta>;
  getByCode(base: string, code: string, token: string): Promise<RelayMeta>;
  downloadChunk(
    base: string,
    id: string,
    index: number,
    code: string,
    token: string,
    signal?: AbortSignal,
  ): Promise<ArrayBuffer>;
}

export const httpRelayTransport: RelayTransport = {
  create: createRelayTransfer,
  uploadChunk: uploadRelayChunk,
  complete: completeRelayTransfer,
  getByCode: getRelayByCode,
  downloadChunk: downloadRelayChunk,
};

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
}

export function percentOf(loaded: number, total: number): number {
  if (total <= 0) return loaded > 0 ? 100 : 0;
  return Math.min(100, Math.round((loaded / total) * 100));
}

export function errorText(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === 'AbortError') return '已取消';
    return error.message;
  }
  return String(error);
}

export function isLocalRelayBase(base: string): boolean {
  try {
    const host = new URL(normalizeRelayBase(base)).hostname;
    return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(host);
  } catch {
    return false;
  }
}

/**
 * Same ordered rules the UI used inline: non-empty, parseable, HTTPS unless
 * loopback, and an access token for public relays.
 */
export function relayConfigIssue(relayBase: string, accessToken: string): string {
  const normalized = (() => {
    try {
      return normalizeRelayBase(relayBase);
    } catch {
      return '';
    }
  })();
  if (!relayBase.trim()) return '请先填写 Relay 地址';
  if (!normalized) return 'Relay 地址格式不正确，请填写完整 URL';
  if (!isLocalRelayBase(normalized) && !normalized.startsWith('https://')) {
    return '公网 Relay 必须使用 HTTPS；本地 127.0.0.1 才允许 HTTP';
  }
  if (!isLocalRelayBase(normalized) && !accessToken.trim()) {
    return '该公网 Relay 需要 access token；请向 Relay 部署者获取';
  }
  return '';
}

export function relayFileSource(file: File): RelayFileSource {
  return {
    name: file.name,
    size: file.size,
    read: (start, end) => file.slice(start, end).arrayBuffer(),
  };
}

export async function fetchRelayMeta(
  base: string,
  code: string,
  token: string,
  transport: RelayTransport = httpRelayTransport,
): Promise<RelayMeta> {
  if (!token.trim()) throw new Error('缺少接收令牌；请使用完整接收链接');
  const data = await transport.getByCode(normalizeRelayBase(base), code, token.trim());
  if (!data.completed) throw new Error('发送方尚未完成上传，请稍后再试');
  return data;
}

export interface SendRelayFileInput {
  file: RelayFileSource;
  base: string;
  accessToken: string;
  signal: AbortSignal;
  onProgress: (progress: RelayProgress) => void;
}

/**
 * Encrypt + upload one chunk at a time, hashing the *plaintext* so the link can
 * carry a verifiable SHA-256. Aborts are checked between chunks; the caller
 * owns the AbortController.
 */
export async function sendRelayFile(
  input: SendRelayFileInput,
  transport: RelayTransport = httpRelayTransport,
): Promise<RelayResult> {
  const { file, signal, onProgress } = input;
  const base = normalizeRelayBase(input.base);
  const keyText = randomTransferKey();
  const key = await importTransferKey(keyText);
  const created = await transport.create(
    base,
    { name: file.name, size: file.size, chunkSize: RELAY_CHUNK_SIZE },
    input.accessToken.trim(),
    signal,
  );

  const startedAt = Date.now();
  const digest = sha256.create();
  onProgress({ loaded: 0, total: file.size, startedAt });

  for (let index = 0; index < created.chunks; index += 1) {
    if (signal.aborted) throw new DOMException('已取消', 'AbortError');
    const start = index * created.chunkSize;
    const end = Math.min(file.size, start + created.chunkSize);
    const plain = await file.read(start, end);
    digest.update(new Uint8Array(plain));
    const encrypted = await encryptChunk(key, index, plain);
    await transport.uploadChunk(base, created.id, index, encrypted, created.uploadToken, signal);
    onProgress({ loaded: end, total: file.size, startedAt });
  }

  await transport.complete(base, created.id, created.uploadToken, signal);
  const hash = toHex(digest.digest());
  return {
    code: created.code,
    link: buildRelayLink(base, created.code, keyText, created.downloadToken, hash),
    expiresAt: created.expiresAt,
    name: file.name,
    size: file.size,
    chunks: created.chunks,
    hash,
  };
}

export interface ReceiveRelayFileInput {
  meta: RelayMeta;
  base: string;
  keyText: string;
  token: string;
  expectedHash: string;
  signal: AbortSignal;
  onProgress: (progress: RelayProgress) => void;
}

/**
 * Download + decrypt all chunks into a Blob, verifying total size and SHA-256
 * before returning. The controller turns the Blob into a browser download; the
 * service never touches the DOM.
 */
export async function receiveRelayFile(
  input: ReceiveRelayFileInput,
  transport: RelayTransport = httpRelayTransport,
): Promise<Blob> {
  const { meta, signal, onProgress } = input;
  const base = normalizeRelayBase(input.base);
  const key = await importTransferKey(input.keyText.trim());
  const digest = sha256.create();
  const parts: BlobPart[] = [];
  let loaded = 0;
  const startedAt = Date.now();

  for (let index = 0; index < meta.chunks; index += 1) {
    if (signal.aborted) throw new DOMException('已取消', 'AbortError');
    const encrypted = await transport.downloadChunk(
      base,
      meta.id,
      index,
      meta.code,
      input.token.trim(),
      signal,
    );
    const plain = await decryptChunk(key, index, encrypted);
    digest.update(new Uint8Array(plain));
    parts.push(plain);
    loaded += plain.byteLength;
    onProgress({ loaded, total: meta.size, startedAt });
  }

  if (loaded !== meta.size) {
    throw new Error('文件不完整：大小校验失败，已取消下载');
  }
  const actualHash = toHex(digest.digest());
  if (actualHash.toLowerCase() !== input.expectedHash.trim().toLowerCase()) {
    throw new Error('文件不完整：SHA-256 校验失败，已取消下载');
  }
  return new Blob(parts, { type: 'application/octet-stream' });
}
