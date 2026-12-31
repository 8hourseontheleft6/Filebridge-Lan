import { useCallback, useState } from 'react';

import {
  browserPreferenceStorage,
  readClipboardHistoryCollapsed,
  writeClipboardHistoryCollapsed,
} from './clipboardPanelPreferences';

export interface ClipboardHistoryPreferences {
  collapsed: boolean;
  setCollapsed(value: boolean): void;
}

export function useClipboardPanelPreferences(): ClipboardHistoryPreferences {
  const [storage] = useState(browserPreferenceStorage);
  const [collapsed, setCollapsedState] = useState(() => readClipboardHistoryCollapsed(storage));

  const setCollapsed = useCallback((value: boolean) => {
    setCollapsedState(value);
    writeClipboardHistoryCollapsed(storage, value);
  }, [storage]);

  return { collapsed, setCollapsed };
}
