import { MAX_FOLDER_BYTES, MAX_FOLDER_FILES, validFolderPath } from '../../src/lib/folderPath.mjs';
import fsp from 'node:fs/promises';
import { state } from './state.mjs';

// The Hub's data files and partial transfers remain keyed by file UUID.
export function folderFields(params, name, total) {
  const keys = ['relativePath', 'folderId', 'folderCount'];
  if (!keys.some(key => params.has(key))) return {};
  if (keys.some(key => params.getAll(key).length !== 1)) return null;
  const relativePath = params.get('relativePath');
  const folderId = params.get('folderId');
  const count = params.get('folderCount');
  if (!validFolderPath(relativePath, name) || total > MAX_FOLDER_BYTES ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(folderId) ||
      !/^[1-9]\d{0,3}$/.test(count) || Number(count) > MAX_FOLDER_FILES) return null;
  return { relativePath, folderId, folderCount: Number(count) };
}

// Bind a resumable upload to its first path, including across Hub restarts.
export async function matchFolderChunk(part, folder, total, offset) {
  const sidecar = `${part}.folder`;
  const { folderCount, folderId, relativePath } = folder;
  const expected = folderId ? JSON.stringify({ folderCount, folderId, relativePath, total }) : null;
  if (expected && offset === 0) {
    try {
      await fsp.writeFile(sidecar, expected, { flag: 'wx' });
      return true;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  try { return await fsp.readFile(sidecar, 'utf8') === expected; }
  catch (error) {
    if (error.code === 'ENOENT') return !expected;
    throw error;
  }
}

const pending = new Set();

// Include concurrent publications until the metadata is visible in metaMap.
export function reserveFolderEntry(meta) {
  if (!meta.folderId) return true;
  const root = meta.relativePath.split('/')[0];
  const path = meta.relativePath.toLowerCase();
  let count = 1;
  let bytes = meta.size;
  for (const source of [state.metaMap.values(), pending]) {
    for (const other of source) {
      if (other.folderId !== meta.folderId) continue;
      count++;
      bytes += other.size;
      const previous = other.relativePath?.toLowerCase();
      if (count > meta.folderCount || bytes > MAX_FOLDER_BYTES || other.folderCount !== meta.folderCount ||
          !previous || other.relativePath.split('/')[0] !== root || previous === path ||
          previous.startsWith(`${path}/`) || path.startsWith(`${previous}/`)) return false;
    }
  }
  pending.add(meta);
  return true;
}

export function releaseFolderEntry(meta) {
  pending.delete(meta);
}
