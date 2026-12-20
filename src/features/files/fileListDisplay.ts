import type { HubFile } from './types';

/** Latest completion time in a folder batch; missing metadata is ignored. */
export function latestUploadTime(files: ReadonlyArray<Pick<HubFile, 'createdAt'>>): number | null {
  let latest = 0;
  for (const file of files) {
    if (Number.isFinite(file.createdAt) && file.createdAt > latest) latest = file.createdAt;
  }
  return latest > 0 ? latest : null;
}

/** The hash is opt-in; when shown, keep the compact prefix used by the list. */
export function hashPreview(hash: string, visible: boolean): string {
  if (!visible || !hash) return '';
  return `${hash.slice(0, 10)}${hash.length > 10 ? '…' : ''}`;
}
