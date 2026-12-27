import { useCallback, useState } from 'react';

import {
  browserPreferenceStorage,
  readClipboardCollapsed,
  writeClipboardCollapsed,
} from './clipboardPanelPreferences';

export interface ClipboardPanelPreferences {
  collapsed: boolean;
  setCollapsed(value: boolean): void;
}

export function useClipboardPanelPreferences(): ClipboardPanelPreferences {
  const [storage] = useState(browserPreferenceStorage);
  const [collapsed, setCollapsedState] = useState(() => readClipboardCollapsed(storage));

  const setCollapsed = useCallback((value: boolean) => {
    setCollapsedState(value);
    writeClipboardCollapsed(storage, value);
  }, [storage]);

  return { collapsed, setCollapsed };
}
