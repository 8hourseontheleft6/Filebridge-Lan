/**
 * Filebridge-Lan - Node Hub HTTP helpers.
 *
 * Small, policy-free primitives shared by the router and handlers. The
 * Host/Origin allowlist lives in security.mjs; setCors takes the origin
 * predicate as an argument rather than importing policy into this module.
 */

import crypto from 'node:crypto';

export function log(...args) {
  console.log('[hub]', ...args);
}

export function sendJson(res, status, data) {
  if (res.writableEnded) return;
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

export async function readJson(req, limit = 4096) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('请求体过大');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function secureEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function isLoopback(req) {
  const address = req.socket.remoteAddress || '';
  return address === '127.0.0.1'
    || address === '::1'
    || address === '::ffff:127.0.0.1';
}

export function splitHost(value) {
  let host = String(value || '').toLowerCase();
  let port = null;
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    if (end > 0) {
      const tail = host.slice(end + 1);
      if (tail.startsWith(':')) {
        const parsed = Number(tail.slice(1));
        if (Number.isInteger(parsed)) port = parsed;
      }
      return { host: host.slice(1, end), port };
    }
  }
  const index = host.lastIndexOf(':');
  if (index > 0) {
    const parsed = Number(host.slice(index + 1));
    if (Number.isInteger(parsed)) {
      port = parsed;
      host = host.slice(0, index);
    }
  }
  return { host, port };
}

export function sanitizeName(raw) {
  const base = String(raw || 'file').split(/[\\/]/).pop() || 'file';
  let safe = base
    .replace(/[\u0000-\u001f<>:"|?*]/g, '_')
    .replace(/^\s+|\s+$/g, '')
    .slice(0, 200);
  if (!safe) safe = 'file';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(safe)) {
    safe = `_${safe}`;
  }
  return safe;
}

export function contentDisposition(name) {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/**
 * Emit CORS headers for an allowed Origin.
 * @param {(origin: string) => boolean} allowedOrigin policy predicate from security.mjs
 */
export function setCors(req, res, allowedOrigin) {
  const origin = req.headers.origin;
  if (origin && allowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Range, Authorization, X-Filebridge-Token, X-Connect-Secret'
    );
    res.setHeader(
      'Access-Control-Expose-Headers',
      'Content-Length, Content-Range, Content-Disposition'
    );
  }
}
