import assert from 'node:assert/strict';
import test from 'node:test';

import { detectDeviceDisplayName } from './deviceName.ts';

test('iPhone and iPad UAs win over the embedded Mac OS X token', () => {
  assert.equal(
    detectDeviceDisplayName({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
    }),
    'iPhone / iPad',
  );
  assert.equal(
    detectDeviceDisplayName({
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15',
      platform: 'MacIntel',
      maxTouchPoints: 5,
    }),
    'iPhone / iPad',
  );
});

test('desktop and Android names stay distinct', () => {
  assert.equal(detectDeviceDisplayName({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }), 'Windows 电脑');
  assert.equal(detectDeviceDisplayName({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)', maxTouchPoints: 0 }), 'Mac 电脑');
  assert.equal(detectDeviceDisplayName({ userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9)' }), 'Android 设备');
  assert.equal(detectDeviceDisplayName({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' }), 'Linux 电脑');
});
