/**
 * Filebridge-Lan - Node Hub files.
 *
 * File metadata loading, listing, downloads with Range support, deletion and
 * the built static UI. Mirrors src-tauri/src/hub/files.rs.
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

import { DIST, FILES_DIR, META_DIR, MIME, TMP_DIR, filePath, metaPath, state } from './state.mjs';
import { contentDisposition, log, sendJson } from './http.mjs';

export async function ensureDirs() {
  await fsp.mkdir(FILES_DIR, { recursive: true });
  await fsp.mkdir(META_DIR, { recursive: true });
  await fsp.mkdir(TMP_DIR, { recursive: true });
}

export async function loadMeta() {
  let entries = [];
  try {
    entries = await fsp.readdir(META_DIR);
  } catch {
    return;
  }

  for (const entry of entries) {
    if (!entry.endsWith('.json')) continue;
    try {
      const raw = await fsp.readFile(path.join(META_DIR, entry), 'utf8');
      const meta = JSON.parse(raw);
      if (!meta?.id || !meta?.name) continue;
      await fsp.access(filePath(meta.id));
      state.metaMap.set(meta.id, meta);
    } catch {
      // 忽略损坏/孤立的元数据
    }
  }
  log(`已加载 ${state.metaMap.size} 个文件索引`);
}

export function handleListFiles(res) {
  const files = Array.from(state.metaMap.values()).sort((a, b) => b.createdAt - a.createdAt);
  sendJson(res, 200, files);
}

export async function handleDownload(req, res, id) {
  const meta = state.metaMap.get(id);
  if (!meta) {
    sendJson(res, 404, { error: '文件不存在' });
    return;
  }

  let stat;
  try {
    stat = await fsp.stat(filePath(id));
  } catch {
    state.metaMap.delete(id);
    sendJson(res, 404, { error: '文件已丢失' });
    return;
  }

  const headers = {
    'Content-Type': meta.mime || 'application/octet-stream',
    'Content-Disposition': contentDisposition(meta.name),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
  };

  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      res.end();
      return;
    }

    let start;
    let end;

    if (!match[1] && match[2]) {
      // suffix range: bytes=-1024（最后 1024 字节）
      const suffix = Number(match[2]);
      if (!Number.isFinite(suffix) || suffix <= 0) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
        res.end();
        return;
      }
      start = Math.max(0, stat.size - suffix);
      end = stat.size - 1;
    } else {
      start = match[1] ? Number(match[1]) : 0;
      end = match[2] ? Number(match[2]) : stat.size - 1;
    }

    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= stat.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      res.end();
      return;
    }
    end = Math.min(end, stat.size - 1);

    res.writeHead(206, {
      ...headers,
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Content-Length': end - start + 1,
    });
    fs.createReadStream(filePath(id), { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, { ...headers, 'Content-Length': stat.size });
  fs.createReadStream(filePath(id)).pipe(res);
}

export async function handleDelete(res, id) {
  const meta = state.metaMap.get(id);
  if (!meta) {
    sendJson(res, 404, { error: '文件不存在' });
    return;
  }
  state.metaMap.delete(id);
  await fsp.unlink(filePath(id)).catch(() => {});
  await fsp.unlink(metaPath(id)).catch(() => {});
  log(`删除文件: ${meta.name}`);
  res.writeHead(204);
  res.end();
}

export async function serveStatic(req, res, pathname) {
  let rel = pathname;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    sendJson(res, 400, { error: '非法路径' });
    return;
  }
  if (rel === '/') rel = '/index.html';

  const target = path.resolve(DIST, `.${rel}`);
  if (target !== DIST && !target.startsWith(`${DIST}${path.sep}`)) {
    sendJson(res, 403, { error: '禁止访问' });
    return;
  }

  try {
    const stat = await fsp.stat(target);
    if (stat.isFile()) {
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(target).toLowerCase()] || 'application/octet-stream',
        'Content-Length': stat.size,
        'Cache-Control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      });
      fs.createReadStream(target).pipe(res);
      return;
    }
  } catch {
    // fall through to SPA fallback
  }

  // SPA fallback
  const index = path.join(DIST, 'index.html');
  try {
    const stat = await fsp.stat(index);
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(index).pipe(res);
  } catch {
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Filebridge-Lan UI 尚未构建。请运行 npm run build，或使用 Vite 开发服务器 :5173。');
  }
}
