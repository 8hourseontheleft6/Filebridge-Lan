/**
 * Filebridge-Lan - Node Hub shared state.
 *
 * Environment-derived constants live here so the entry point, router and every
 * handler agree on the same paths, limits and defaults. Mutable process state is
 * grouped in the exported `state` object instead of module-level globals spread
 * across files; all of it is in-memory and dies with the process.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '../..');
export const DIST = path.join(ROOT, 'dist');

const LEGACY_DATA_DIR = path.join(ROOT, '.filebridge-data');
const DEFAULT_DATA_DIR = path.join(ROOT, '.filebridge-lan-data');
export const DATA_DIR = process.env.FILEBRIDGE_LAN_HUB_DATA
  ? path.resolve(process.env.FILEBRIDGE_LAN_HUB_DATA)
  : (fs.existsSync(LEGACY_DATA_DIR) && !fs.existsSync(DEFAULT_DATA_DIR)
    ? LEGACY_DATA_DIR
    : DEFAULT_DATA_DIR);
export const FILES_DIR = path.join(DATA_DIR, 'files');
export const META_DIR = path.join(DATA_DIR, 'meta');
export const TMP_DIR = path.join(DATA_DIR, 'tmp');

export const PORT = Number(process.env.FILEBRIDGE_LAN_HUB_PORT || 42080);
export const HOST = process.env.FILEBRIDGE_LAN_HUB_HOST || '0.0.0.0';
export const VERSION = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;

// 6 位码只用于配对；配对成功后签发 256-bit token。
export const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
export const CONNECT_TTL_MS = Number(process.env.FILEBRIDGE_CONNECT_TTL_MS || 60_000);
export const CONNECT_MAX_PENDING = Number(process.env.FILEBRIDGE_CONNECT_MAX_PENDING || 8);

export const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

export const CLIPBOARD_MAX_BYTES = 256 * 1024;
export const CLIPBOARD_WINDOW_MS = 60_000;
export const CLIPBOARD_MAX_WRITES_PER_WINDOW = 30;
export const CLIPBOARD_MAX_WRITES_PER_IP = 10;

/** @returns {string} a fresh 6-digit pairing code */
export function newSessionCode() {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

/**
 * All mutable Hub state. One explicit object keeps ownership obvious:
 * - tokens: token -> expiresAt (ms)
 * - pairFailures: ip -> { count, resetAt }
 * - connectRequests: id -> connect request record
 * - connectRate: ip -> { count, resetAt }
 * - metaMap: file id -> file metadata
 * - sseClients: connected /api/events responses
 */
export const state = {
  identity: null,
  trust: null,
  autoConnectEnabled: true,
  sessionCode: newSessionCode(),
  tokens: new Map(),
  inboxes: new Map(),

  pairFailures: new Map(),
  pairGlobal: { count: 0, resetAt: 0 },

  /** @type {Map<string, {id:string,secret:string,name:string,ip:string,createdAt:number,expiresAt:number,status:'pending'|'approved'|'denied',token?:string,tokenExpiresAt?:number}>} */
  connectRequests: new Map(),
  connectRate: new Map(),
  connectGlobal: { count: 0, resetAt: 0 },

  /** @type {Map<string, any>} */
  challenges: new Map(),
  authRate: new Map(),
  authGlobal: { count: 0, resetAt: 0 },

  /** @type {Map<string, {id:string,name:string,size:number,sha256:string,mime:string,createdAt:number}>} */
  metaMap: new Map(),

  /** @type {Set<import('node:http').ServerResponse>} */
  sseClients: new Set(),

  clipboard: {
    enabled: true,
    text: '',
    hash: null,
    updatedAt: null,
    revision: 0,
    source: null,
    sourceDevice: null,
    history: [],
  },
  clipboardWrites: { global: [], byIp: new Map() },
};

/** Final on-disk path for an uploaded file. */
export function filePath(id) {
  return path.join(FILES_DIR, `${id}.bin`);
}

/** Metadata sidecar path for an uploaded file. */
export function metaPath(id) {
  return path.join(META_DIR, `${id}.json`);
}

/** Temporary `wx`/append target used while an upload is in flight. */
export function partPath(id) {
  return path.join(TMP_DIR, `${id}.part`);
}
