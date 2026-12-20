import { useCallback, useEffect, useState } from 'react';

import { tauri } from '../../platform/tauri';
import {
  removeTrustedDevice,
  replaceTrustedDevice,
} from './trustService';
import type { TrustedDevice } from './types';

export interface TrustedDevicesController {
  devices: TrustedDevice[];
  loading: boolean;
  autoConnectEnabled: boolean;
  busyFingerprint: string;
  error: string;
  refresh(): Promise<void>;
  rename(fingerprint: string, name: string): Promise<boolean>;
  setAutoConnect(fingerprint: string, enabled: boolean): Promise<boolean>;
  setAutoConnectEnabled(enabled: boolean): Promise<boolean>;
  forget(fingerprint: string): Promise<boolean>;
}

export function useTrustedDevices(enabled: boolean): TrustedDevicesController {
  const [devices, setDevices] = useState<TrustedDevice[]>([]);
  const [loading, setLoading] = useState(enabled);
  const [autoConnectEnabled, setAutoConnectEnabledState] = useState(true);
  const [busyFingerprint, setBusyFingerprint] = useState('');
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    if (!enabled) return;
    setLoading(true);
    try {
      const [items, globalEnabled] = await Promise.all([
        tauri.listTrustedDevices(),
        tauri.getAutoConnectEnabled(),
      ]);
      setDevices(items);
      setAutoConnectEnabledState(globalEnabled);
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const rename = useCallback(async (fingerprint: string, name: string) => {
    const clean = name.trim().slice(0, 40);
    if (!clean) return false;
    setBusyFingerprint(fingerprint);
    try {
      const updated = await tauri.updateTrustedDevice(fingerprint, { name: clean });
      setDevices((items) => replaceTrustedDevice(items, updated));
      setError('');
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      return false;
    } finally {
      setBusyFingerprint('');
    }
  }, []);

  const setAutoConnect = useCallback(async (fingerprint: string, autoConnect: boolean) => {
    setBusyFingerprint(fingerprint);
    try {
      const updated = await tauri.updateTrustedDevice(fingerprint, { autoConnect });
      setDevices((items) => replaceTrustedDevice(items, updated));
      setError('');
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      return false;
    } finally {
      setBusyFingerprint('');
    }
  }, []);

  const setAutoConnectEnabled = useCallback(async (enabled: boolean) => {
    setBusyFingerprint('*');
    try {
      const next = await tauri.setAutoConnectEnabled(enabled);
      setAutoConnectEnabledState(next);
      setError('');
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      return false;
    } finally {
      setBusyFingerprint('');
    }
  }, []);

  const forget = useCallback(async (fingerprint: string) => {
    setBusyFingerprint(fingerprint);
    try {
      await tauri.forgetTrustedDevice(fingerprint);
      setDevices((items) => removeTrustedDevice(items, fingerprint));
      setError('');
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      return false;
    } finally {
      setBusyFingerprint('');
    }
  }, []);

  return {
    devices,
    loading,
    autoConnectEnabled,
    busyFingerprint,
    error,
    refresh,
    rename,
    setAutoConnect,
    setAutoConnectEnabled,
    forget,
  };
}
