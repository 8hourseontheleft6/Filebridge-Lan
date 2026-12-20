import { formatUploadTime } from '../../lib/format';
import type { TrustedDevice } from './types';

export function shortFingerprint(fingerprint: string): string {
  const clean = String(fingerprint || '').replace(/[^0-9a-f]/gi, '').slice(0, 12).toUpperCase();
  return clean.replace(/(.{4})(?=.)/g, '$1 ');
}

export function trustedDeviceMeta(device: TrustedDevice, now = Date.now()): string {
  if (device.lastConnectedAt) {
    return `最近连接 ${formatUploadTime(device.lastConnectedAt, now) || '时间未知'}`;
  }
  return `配对于 ${formatUploadTime(device.pairedAt, now) || '时间未知'}`;
}

export function replaceTrustedDevice(
  devices: TrustedDevice[],
  updated: TrustedDevice,
): TrustedDevice[] {
  const next = devices.some((item) => item.fingerprint === updated.fingerprint)
    ? devices.map((item) => (item.fingerprint === updated.fingerprint ? updated : item))
    : [updated, ...devices];
  return next.sort((a, b) => (
    (b.lastConnectedAt || b.pairedAt) - (a.lastConnectedAt || a.pairedAt)
  ));
}

export function removeTrustedDevice(
  devices: TrustedDevice[],
  fingerprint: string,
): TrustedDevice[] {
  return devices.filter((item) => item.fingerprint !== fingerprint);
}
