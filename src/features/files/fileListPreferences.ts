export const SHOW_HASHES_STORAGE_KEY = 'filebridge_show_file_hashes';

export interface PreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function browserPreferenceStorage(): PreferenceStorage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readShowHashes(storage: PreferenceStorage | null): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(SHOW_HASHES_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function writeShowHashes(storage: PreferenceStorage | null, value: boolean): void {
  if (!storage) return;
  try {
    storage.setItem(SHOW_HASHES_STORAGE_KEY, value ? 'true' : 'false');
  } catch {
    // The current view still reflects the choice when storage is unavailable.
  }
}
