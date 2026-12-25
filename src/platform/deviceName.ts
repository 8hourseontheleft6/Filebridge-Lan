export interface DeviceNameEnvironment {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
}

/**
 * Human-readable device name for connection prompts. iOS/iPadOS must be
 * matched before macOS because iPhone and iPad UAs contain "like Mac OS X".
 */
export function detectDeviceDisplayName(environment: DeviceNameEnvironment = {}): string {
  const navigatorLike = typeof navigator === 'undefined' ? undefined : navigator;
  const ua = environment.userAgent ?? navigatorLike?.userAgent ?? '';
  const platform = environment.platform ?? navigatorLike?.platform ?? '';
  const touchPoints = environment.maxTouchPoints ?? navigatorLike?.maxTouchPoints ?? 0;

  if (/iPhone|iPad|iPod/i.test(ua) || (platform === 'MacIntel' && touchPoints > 1)) {
    return 'iPhone / iPad';
  }
  if (/Android/i.test(ua)) return 'Android 设备';
  if (/Windows/i.test(ua)) return 'Windows 电脑';
  if (/Macintosh|Mac OS/i.test(ua)) return 'Mac 电脑';
  if (/Linux/i.test(ua)) return 'Linux 电脑';
  return '另一台电脑';
}
