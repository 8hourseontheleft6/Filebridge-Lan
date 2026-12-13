/**
 * Filebridge-Lan - Node Hub uploads.
 *
 * Two upload paths, both writing through a `.part` file so an interrupted
 * request never becomes a visible file:
 * - POST /api/upload: raw request body, streamed while hashing
 * - POST /api/upload/chunk: offset-resumable chunks, hashed once complete
 * Mirrors src-tauri/src/hub/uploads.rs.
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import crypto from 'node:crypto';

import { partPath, state, filePath, metaPath } from './state.mjs';
import { log, sanitizeName, sendJson } from './http.mjs';
import { broadcastUpload } from './events.mjs';
import { folderFields, matchFolderChunk, reserveFolderEntry, releaseFolderEntry } from './folders.mjs';
import { MAX_FOLDER_BYTES } from '../../src/lib/folderPath.mjs';

async function publish(meta, res, broadcast) {
  const reserved = reserveFolderEntry(meta);
  try {
    if (!reserved) {
      await fsp.unlink(filePath(meta.id)).catch(() => {});
      broadcast('failed');
      sendJson(res, 400, { error: '文件夹数量、路径或大小与清单不符' });
      return false;
    }
    await fsp.writeFile(metaPath(meta.id), JSON.stringify(meta, null, 2));
    state.metaMap.set(meta.id, meta);
    return true;
  } catch (error) {
    await fsp.unlink(filePath(meta.id)).catch(() => {});
    broadcast('failed');
    sendJson(res, 500, { error: `写入元数据失败: ${error.message}` });
    return false;
  } finally {
    releaseFolderEntry(meta);
  }
}

export async function handleUpload(req, res, url) {
  const rawName = url.searchParams.get('name');
  if (!rawName) {
    sendJson(res, 400, { error: '缺少 name 参数' });
    return;
  }

  const name = sanitizeName(rawName);
  const id = crypto.randomUUID();
  const part = partPath(id);
  const total = Number(req.headers['content-length'] || 0);
  const folder = folderFields(url.searchParams, rawName, total);
  if (!folder) return sendJson(res, 400, { error: '文件夹信息无效' });
  const hash = crypto.createHash('sha256');
  const ws = fs.createWriteStream(part, { flags: 'wx' });

  let received = 0;
  let aborted = false;
  let lastEmit = 0;

  const broadcast = (status) => {
    broadcastUpload({ id, name, loaded: received, total, status });
  };

  const cleanup = async () => {
    try { await fsp.unlink(part); } catch { /* ignore */ }
  };

  broadcast('started');
  req.on('data', (chunk) => {
    received += chunk.length;
    hash.update(chunk);
    const now = Date.now();
    if (now - lastEmit >= 200) {
      lastEmit = now;
      broadcast('progress');
    }
  });
  req.on('aborted', () => {
    aborted = true;
    ws.destroy();
    broadcast('failed');
    void cleanup();
  });
  req.on('error', () => {
    aborted = true;
    ws.destroy();
    broadcast('failed');
    void cleanup();
  });

  req.pipe(ws);

  try {
    await new Promise((resolve, reject) => {
      ws.on('finish', resolve);
      ws.on('close', resolve);
      ws.on('error', reject);
      req.on('error', reject);
    });
  } catch (error) {
    ws.destroy();
    await cleanup();
    if (!aborted) {
      broadcast('failed');
      sendJson(res, 500, { error: `写入失败: ${error.message}` });
    }
    return;
  }

  if (aborted) {
    await cleanup();
    return;
  }

  if (total > 0 && received !== total) {
    await cleanup();
    broadcast('failed');
    sendJson(res, 400, { error: `上传不完整：期望 ${total}，实际 ${received}` });
    return;
  }

  const finalPath = filePath(id);
  if (folder.relativePath && received > MAX_FOLDER_BYTES) {
    await cleanup();
    broadcast('failed');
    return sendJson(res, 413, { error: '文件超过文件夹传输限制' });
  }
  try {
    await fsp.rename(part, finalPath);
  } catch (error) {
    await cleanup();
    broadcast('failed');
    sendJson(res, 500, { error: `保存失败: ${error.message}` });
    return;
  }

  const meta = {
    id,
    name,
    ...folder,
    size: received,
    sha256: hash.digest('hex'),
    mime: String(req.headers['content-type'] || 'application/octet-stream').split(';')[0],
    createdAt: Date.now(),
  };

  if (!await publish(meta, res, broadcast)) return;
  log(`上传完成: ${name} (${received} bytes, sha256=${meta.sha256.slice(0, 12)}…)`);
  broadcast('completed');
  sendJson(res, 201, meta);
}

export async function handleUploadChunk(req, res, url) {
  const rawName = url.searchParams.get('name');
  const id = url.searchParams.get('id');
  const total = Number(url.searchParams.get('total') || 0);
  const offset = Number(url.searchParams.get('offset') || 0);
  if (!rawName) {
    sendJson(res, 400, { error: '缺少 name 参数' });
    return;
  }
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) {
    sendJson(res, 400, { error: 'upload id 不合法' });
    return;
  }
  if (!Number.isSafeInteger(total) || total < 0 || !Number.isSafeInteger(offset) || offset < 0 || offset > total) {
    sendJson(res, 400, { error: 'offset/total 不合法' });
    return;
  }

  const name = sanitizeName(rawName);
  const folder = folderFields(url.searchParams, rawName, total);
  if (!folder) return sendJson(res, 400, { error: '文件夹信息无效' });
  const part = partPath(id);
  let existing = 0;
  if (state.metaMap.has(id)) return sendJson(res, 409, { error: '上传已完成', offset: state.metaMap.get(id).size });
  try { existing = (await fsp.stat(part)).size; } catch { /* missing */ }
  if (offset > 0 && existing !== offset) {
    sendJson(res, 409, { error: `offset mismatch: ${existing}`, offset: existing });
    return;
  }
  if (!await matchFolderChunk(part, folder, total, offset)) return sendJson(res, 400, { error: '续传目录信息不一致' });
  if (offset === 0 && existing > 0) {
    await fsp.unlink(part).catch(() => {});
    existing = 0;
  }
  const ws = fs.createWriteStream(part, { flags: offset === 0 ? 'w' : 'a' });
  let received = 0;
  let lastEmit = 0;
  const broadcast = (status) => {
    broadcastUpload({ id, name, loaded: offset + received, total, status });
  };

  req.on('data', (chunk) => {
    received += chunk.length;
    const now = Date.now();
    if (now - lastEmit >= 200) {
      lastEmit = now;
      broadcast('progress');
    }
  });
  req.on('aborted', () => {
    ws.destroy();
    broadcast('failed');
  });
  req.on('error', () => {
    ws.destroy();
    broadcast('failed');
  });
  req.pipe(ws);

  try {
    await new Promise((resolve, reject) => {
      ws.on('finish', resolve);
      ws.on('close', resolve);
      ws.on('error', reject);
    });
  } catch (error) {
    ws.destroy();
    broadcast('failed');
    sendJson(res, 500, { error: `写入失败: ${error.message}` });
    return;
  }

  const newOffset = offset + received;
  if (newOffset > total) {
    await fsp.truncate(part, offset);
    broadcast('failed');
    sendJson(res, 400, { error: '上传分块超过总大小' });
    return;
  }
  if (newOffset < total) {
    broadcast('progress');
    sendJson(res, 200, { id, offset: newOffset, complete: false });
    return;
  }

  const finalPath = filePath(id);
  try {
    await fsp.rename(part, finalPath);
  } catch (error) {
    broadcast('failed');
    sendJson(res, 500, { error: `保存失败: ${error.message}` });
    return;
  }

  const hash = crypto.createHash('sha256');
  try {
    await new Promise((resolve, reject) => {
      fs.createReadStream(finalPath)
        .on('data', (chunk) => hash.update(chunk))
        .on('end', resolve)
        .on('error', reject);
    });
  } catch (error) {
    await fsp.unlink(finalPath).catch(() => {});
    broadcast('failed');
    sendJson(res, 500, { error: `读取文件失败: ${error.message}` });
    return;
  }

  const meta = {
    id,
    name,
    ...folder,
    size: total,
    sha256: hash.digest('hex'),
    mime: String(req.headers['content-type'] || 'application/octet-stream').split(';')[0],
    createdAt: Date.now(),
  };
  if (folder.folderId) await fsp.unlink(`${part}.folder`).catch(() => {});
  if (!await publish(meta, res, broadcast)) return;
  broadcast('completed');
  log(`分块上传完成: ${name} (${total} bytes)`);
  sendJson(res, 201, { id, offset: total, complete: true, file: meta });
}

export async function handleChunkStatus(res, id) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    sendJson(res, 400, { error: 'upload id 不合法' });
    return;
  }
  const complete = state.metaMap.get(id);
  if (complete) {
    sendJson(res, 200, { id, offset: complete.size, complete: true, file: complete });
    return;
  }
  let offset = 0;
  try { offset = (await fsp.stat(partPath(id))).size; } catch { /* not started */ }
  sendJson(res, 200, { id, offset, complete: false });
}

export async function handleChunkCancel(res, id) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    sendJson(res, 400, { error: 'upload id 不合法' });
    return;
  }
  await fsp.unlink(partPath(id)).catch(() => {});
  await fsp.unlink(`${partPath(id)}.folder`).catch(() => {});
  res.writeHead(204);
  res.end();
}
