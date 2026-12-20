/**
 * The single Tauri command boundary.
 *
 * Every `invoke` in the frontend goes through this module. Command names,
 * argument names and result shapes mirror `src-tauri/src/lib.rs` exactly; the
 * adapter adds no business rules.
 */
import { invoke } from '@tauri-apps/api/core';

export interface SavedFile {
  path: string;
  existed: boolean;
}

export interface DownloadDirState {
  dir: string;
}

export interface NetworkProfileEntry {
  name: string;
  category: string;
  label: string;
}

export interface NetworkProfileStatus {
  checked: boolean;
  compliant: boolean;
  networks: NetworkProfileEntry[];
  error?: string | null;
}

export interface LanServiceStatus {
  running: boolean;
  gate: string;
  detail: string | null;
  port: number;
}

export interface DiscoveryPeer {
  id: string;
  name: string;
  ip: string;
  port: number;
  version: string;
  url: string;
}

export interface DiscoveryStatus {
  status: string;
  bound: boolean;
  bindAddress?: string | null;
  sendTargets: string[];
  lastSendAt?: number | null;
  lastReceiveAt?: number | null;
  currentError?: string | null;
  lastError?: string | null;
  peerCount: number;
}

export interface DevicePublicIdentity {
  version: number;
  algorithm: string;
  publicKey: string;
  fingerprint: string;
}

export interface TrustedDevice {
  version: number;
  fingerprint: string;
  publicKey: string;
  name: string;
  pairedAt: number;
  lastConnectedAt?: number | null;
  autoConnect: boolean;
  permissions: string[];
}

export interface PeerConnectResult {
  status: 'connected' | 'pending' | 'denied' | 'expired' | 'untrusted' | 'disabled' | 'identity_changed' | 'legacy';
  token?: string;
  expiresAt?: number;
  requestExpiresAt?: number;
  remembered: boolean;
  automatic: boolean;
  peer: DiscoveryPeer;
}

export const tauri = {
  // Downloads
  getDownloadDir: () => invoke<string>('get_download_dir'),
  defaultDownloadDir: () => invoke<string>('default_download_dir'),
  setDownloadDir: (path: string) => invoke<string>('set_download_dir', { path }),
  pickDownloadDir: (current?: string) =>
    invoke<string | null>('pick_download_dir', current ? { current } : {}),
  openDownloadDir: () => invoke<void>('open_download_dir'),
  saveDownload: (id: string, transferId?: string) =>
    invoke<SavedFile>('save_download', transferId ? { id, transferId } : { id }),
  setPeerDownloadTarget: (peerId: string | null) =>
    invoke<DiscoveryPeer | null>('set_peer_download_target', { peerId }),
  cancelDownload: (transferId: string) => invoke<void>('cancel_download', { transferId }),
  openPath: (path: string) => invoke<void>('open_path', { path }),
  openExternal: (url: string) => invoke<void>('open_external', { url }),

  // Clipboard
  clipboardReadText: () => invoke<string | null>('clipboard_read_text'),
  clipboardWriteText: (text: string) => invoke<void>('clipboard_write_text', { text }),

  // Network / LAN gate
  networkProfileStatus: () => invoke<NetworkProfileStatus>('network_profile_status'),
  lanServiceRefresh: (): Promise<LanServiceStatus | null> =>
    invoke<LanServiceStatus | null>('lan_service_refresh'),
  lanServiceStatus: () => invoke<LanServiceStatus>('lan_service_status'),

  // Discovery / nearby computers
  discoveryPeers: () => invoke<DiscoveryPeer[]>('discovery_peers'),
  discoveryStatus: () => invoke<DiscoveryStatus>('discovery_status'),

  // Device identity / trusted computers / automatic peer connect
  identityPublicInfo: () => invoke<DevicePublicIdentity>('identity_public_info'),
  listTrustedDevices: () => invoke<TrustedDevice[]>('list_trusted_devices'),
  getAutoConnectEnabled: () => invoke<boolean>('get_auto_connect_enabled'),
  setAutoConnectEnabled: (enabled: boolean) =>
    invoke<boolean>('set_auto_connect_enabled', { enabled }),
  updateTrustedDevice: (
    fingerprint: string,
    patch: { name?: string; autoConnect?: boolean },
  ) => invoke<TrustedDevice>('update_trusted_device', {
    fingerprint,
    ...(patch.name !== undefined ? { name: patch.name } : {}),
    ...(patch.autoConnect !== undefined ? { autoConnect: patch.autoConnect } : {}),
  }),
  forgetTrustedDevice: (fingerprint: string) =>
    invoke<boolean>('forget_trusted_device', { fingerprint }),
  peerAutoConnect: (peerId: string) =>
    invoke<PeerConnectResult>('peer_auto_connect', { peerId }),
  peerConnectStart: (peerId: string) =>
    invoke<PeerConnectResult>('peer_connect_start', { peerId }),
  peerConnectPoll: (peerId: string) =>
    invoke<PeerConnectResult>('peer_connect_poll', { peerId }),
};

export type TauriAdapter = typeof tauri;
