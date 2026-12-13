/**
 * File metadata API (`/api/files`, `/api/files/:id`).
 */
import { API_BASE } from '../platform/runtime';
import { validFolderPath } from '../lib/folderPath.mjs';
import { http } from './httpClient';

export interface HubFile {
  relativePath?: string;
  folderId?: string;
  folderCount?: number;
  id: string;
  name: string;
  size: number;
  sha256: string;
  mime: string;
  createdAt: number;
}

/** Token-authorized file list. Throws ApiError (401 = session gone). */
export async function listFiles(token: string, options: { timeoutMs?: number } = {}): Promise<HubFile[]> {
  const data = await http.get<HubFile[]>('/api/files', {
    token,
    timeoutMs: options.timeoutMs,
  });
  return Array.isArray(data) ? data : [];
}

export async function deleteFile(token: string, id: string): Promise<void> {
  await http.requestVoid(`/api/files/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    token,
  });
}

/**
 * Browser download URL. The Hub accepts the bearer token as `token` query for
 * downloads (native desktop downloads use the Tauri `save_download` command).
 */
export function fileDownloadUrl(id: string, token: string, base = API_BASE): string {
  return `${base}/api/files/${encodeURIComponent(id)}?token=${encodeURIComponent(token)}`;
}

export const MAX_BATCH_DOWNLOAD_FILES = 100;
export const BATCH_DOWNLOAD_NAME = 'FileBridge-selected.zip';

/** A selection confined to one folder uses that folder's root name for the archive. */
export function batchDownloadFilename(files: HubFile[]): string {
  if (files.length === 0) return BATCH_DOWNLOAD_NAME;
  const folderId = files[0].folderId;
  const root = files[0].relativePath?.split('/')[0];
  if (!folderId || !root || files.some((file) =>
    file.folderId !== folderId
      || !file.relativePath
      || !validFolderPath(file.relativePath, file.name)
      || file.relativePath.split('/')[0] !== root)) {
    return BATCH_DOWNLOAD_NAME;
  }
  return root.toLowerCase().endsWith('.zip') ? root : `${root}.zip`;
}

export function batchDownloadUrl(ids: string[], token: string, base = API_BASE): string {
  const query = new URLSearchParams({ ids: ids.join(','), token });
  return `${base}/api/files/batch?${query}`;
}

/** SSE stream URL used by the transfer event transport. */
export function fileEventsUrl(token: string, base = API_BASE): string {
  return `${base}/api/events?token=${encodeURIComponent(token)}`;
}
