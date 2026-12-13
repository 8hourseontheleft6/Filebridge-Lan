/** One authenticated ZIP attachment, matching the Rust Hub contract. */
import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import yazl from 'yazl';
import { contentDisposition, sanitizeName, sendJson } from './http.mjs';
import { filePath, state } from './state.mjs';
import { validFolderPath } from '../../src/lib/folderPath.mjs';

const MAX_FILES = 100;
const ZIP_NAME = 'FileBridge-selected.zip';
const FILE_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
let activeZips = 0;

function archiveName(entries) {
  const folderId = entries[0]?.folderId;
  const root = entries[0]?.relativePath?.split('/')[0];
  if (!folderId || !root || entries.some((meta) =>
    meta.folderId !== folderId || meta.relativePath?.split('/')[0] !== root)) return ZIP_NAME;
  return root.toLowerCase().endsWith('.zip') ? root : `${root}.zip`;
}

function uniqueName(raw, prefix, used) {
  const safe = sanitizeName(raw).replace(/[. ]+$/u, '') || 'file';
  const dot = safe.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [safe.slice(0, dot), safe.slice(dot)] : [safe, ''];
  let name = prefix + safe;
  for (let index = 1; used.has(name.toLowerCase()); index++) name = `${prefix}${stem} (${index})${ext}`;
  used.add(name.toLowerCase());
  return name;
}

async function* verifiedStream(file, meta) {
  const hash = createHash('sha256');
  let length = 0;
  const input = file.createReadStream({ autoClose: false, highWaterMark: 128 * 1024 });
  for await (const chunk of input) {
    length += chunk.length;
    if (length > meta.size) throw new Error('File length changed');
    hash.update(chunk);
    yield chunk;
  }
  if (length !== meta.size || hash.digest('hex') !== meta.sha256.toLowerCase()) {
    throw new Error('File checksum changed');
  }
}

export async function handleBatchDownload(res, params) {
  const ids = params.length === 1 ? params[0].split(',') : [];
  if (!ids.length || ids.length > MAX_FILES || new Set(ids).size !== ids.length
    || ids.some((id) => !FILE_ID.test(id) || id.length !== 36)) {
    return sendJson(res, 400, { error: '请选择 1–100 个不同的有效文件' });
  }
  if (activeZips >= 4) return sendJson(res, 429, { error: '正在打包的下载过多，请稍后再试' });
  activeZips++;
  const opened = [];
  let current;
  try {
    const entries = ids.map((id) => state.metaMap.get(id));
    if (entries.some((meta) => !meta)) return sendJson(res, 404, { error: '所选文件不存在' });
    const used = new Set();
    const prefixes = [];
    for (const [index, meta] of entries.entries()) {
      let prefix = '';
      if (meta.relativePath != null) {
        if (!validFolderPath(meta.relativePath, meta.name)) return sendJson(res, 400, { error: '文件夹信息无效' });
        for (const segment of meta.relativePath.split('/').slice(0, -1)) {
          used.add((prefix + segment).toLowerCase());
          prefix += segment + '/';
        }
      }
      prefixes.push(prefix);
      if (res.destroyed) return;
      const file = await open(filePath(ids[index]), 'r').catch(() => null);
      if (!file) return sendJson(res, 404, { error: '所选文件已丢失' });
      opened.push(file);
      const stat = await file.stat();
      if (!stat.isFile() || stat.size !== meta.size) {
        return sendJson(res, 409, { error: '所选文件已变化，请刷新后重试' });
      }
    }
    if (res.destroyed) return;
    const zip = new yazl.ZipFile();
    zip.on('error', (error) => zip.outputStream.destroy(error));
    zip.outputStream.on('close', () => current?.destroy());
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', contentDisposition(archiveName(entries)));
    res.setHeader('Cache-Control', 'no-store');
    for (const [index, meta] of entries.entries()) {
      zip.addReadStreamLazy(uniqueName(meta.name, prefixes[index], used), { compress: false, size: meta.size }, (cb) => {
        if (res.destroyed) return cb(new Error('Download cancelled'));
        current = Readable.from(verifiedStream(opened[index], meta), { objectMode: false });
        current.on('error', (error) => zip.outputStream.destroy(error));
        cb(null, current);
      });
    }
    zip.end();
    await pipeline(zip.outputStream, res);
  } catch {
    if (!res.headersSent && !res.destroyed) {
      res.removeHeader('Content-Disposition');
      sendJson(res, 500, { error: '无法完成 ZIP 下载，请刷新后重试' });
    } else res.destroy();
  } finally {
    current?.destroy();
    await Promise.allSettled(opened.map((file) => file.close()));
    activeZips--;
  }
}
