import { useCallback, useState } from 'react';

import {
  browserPreferenceStorage,
  readShowHashes,
  writeShowHashes,
} from './fileListPreferences';

export interface FileListPreferences {
  showHashes: boolean;
  setShowHashes(value: boolean): void;
}

export function useFileListPreferences(): FileListPreferences {
  const [storage] = useState(browserPreferenceStorage);
  const [showHashes, setShowHashesState] = useState(() => readShowHashes(storage));

  const setShowHashes = useCallback((value: boolean) => {
    setShowHashesState(value);
    writeShowHashes(storage, value);
  }, [storage]);

  return { showHashes, setShowHashes };
}
