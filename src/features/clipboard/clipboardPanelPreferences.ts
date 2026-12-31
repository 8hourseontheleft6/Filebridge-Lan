export const CLIPBOARD_HISTORY_COLLAPSED_STORAGE_KEY = 'filebridge_clipboard_history_collapsed';
const LEGACY_PANEL_COLLAPSED_STORAGE_KEY = 'filebridge_clipboard_panel_collapsed';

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

export function readClipboardHistoryCollapsed(storage: PreferenceStorage | null): boolean {
  if (!storage) return false;
  try {
    const current = storage.getItem(CLIPBOARD_HISTORY_COLLAPSED_STORAGE_KEY);
    if (current === 'true' || current === 'false') return current === 'true';
    // The first implementation collapsed the whole card. Preserve that choice
    // as the narrower history preference after the control moves into it.
    return storage.getItem(LEGACY_PANEL_COLLAPSED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function writeClipboardHistoryCollapsed(storage: PreferenceStorage | null, value: boolean): void {
  if (!storage) return;
  try {
    storage.setItem(CLIPBOARD_HISTORY_COLLAPSED_STORAGE_KEY, value ? 'true' : 'false');
  } catch {
    // The current view still reflects the choice when storage is unavailable.
  }
}
