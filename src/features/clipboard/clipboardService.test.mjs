import assert from 'node:assert/strict';
import test from 'node:test';

import { ApiError } from '../../api/errors.ts';
import {
  canToggleFromThisDevice,
  createClipboardService,
  mapClipboardFailure,
  insertClipboardText,
  validateOutgoingText,
} from './clipboardService.ts';

const SNAPSHOT = {
  enabled: true,
  text: 'hello',
  hash: 'hash-hello',
  updatedAt: 1,
  revision: 3,
  source: 'phone',
  maxBytes: 262144,
};

function fakeApi(overrides = {}) {
  const calls = [];
  const api = {
    get: async (token) => {
      calls.push(['get', token]);
      return { ...SNAPSHOT };
    },
    setText: async (token, text) => {
      calls.push(['setText', token, text]);
      return { ...SNAPSHOT, text, hash: 'hash-' + text };
    },
    clear: async (token) => {
      calls.push(['clear', token]);
      return { ...SNAPSHOT, text: null, hash: null };
    },
    setEnabled: async (token, enabled) => {
      calls.push(['setEnabled', token, enabled]);
      return { ...SNAPSHOT, enabled };
    },
    ...overrides,
  };
  return { api, calls };
}

function fakePlatform(overrides = {}) {
  const calls = [];
  const platform = {
    readSystemText: async () => {
      calls.push(['readSystemText']);
      return 'system text';
    },
    writeSystemText: async (text) => {
      calls.push(['writeSystemText', text]);
    },
    ...overrides,
  };
  return { platform, calls };
}

test('validateOutgoingText rejects empty and oversized text without calling the Hub', () => {
  assert.equal(validateOutgoingText('').ok, false);
  assert.equal(validateOutgoingText('x'.repeat(262145)).ok, false);
  assert.equal(validateOutgoingText('x'.repeat(262144)).ok, true);
});

test('sendText never reaches the API for oversized input', async () => {
  const { api, calls } = fakeApi();
  const service = createClipboardService(api, fakePlatform().platform);
  const result = await service.sendText('t', 'x'.repeat(300000));
  assert.equal(result.ok, false);
  assert.match(result.ok ? '' : result.message, /256 KiB/);
  assert.equal(calls.length, 0);
});

test('mapClipboardFailure maps status codes and marks 401/403 as dropping text', () => {
  const auth = mapClipboardFailure(ApiError.http(401));
  assert.equal(auth.dropsText, true);
  assert.match(auth.message, /重新配对/);

  const tooLarge = mapClipboardFailure(ApiError.http(413, { code: 'clipboard_too_large' }));
  assert.equal(tooLarge.dropsText, false);
  assert.match(tooLarge.message, /256 KiB/);

  const rate = mapClipboardFailure(ApiError.http(429, { code: 'clipboard_rate_limited' }));
  assert.match(rate.message, /过于频繁/);

  const hostOnly = mapClipboardFailure(ApiError.http(403, { code: 'clipboard_host_only' }));
  assert.match(hostOnly.message, /电脑端/);
});

test('missing or malformed snapshots need a fresh read, never a successful send', async () => {
  for (const invalid of [null, {}, { ...SNAPSHOT, text: 7 }, { ...SNAPSHOT, revision: null }]) {
    const { api } = fakeApi({ setText: async () => invalid });
    const result = await createClipboardService(api, fakePlatform().platform).sendText('t', 'draft');
    assert.equal(result.ok, false);
    assert.equal(result.needsRefresh, true);
    assert.equal(result.dropsText, false);
  }
});

test('a lost mutation reply requests reconciliation, not another submission', async () => {
  for (const failure of [ApiError.timeout(100), ApiError.network(new Error('offline'))]) {
    const { api } = fakeApi({ clear: async () => { throw failure; } });
    const result = await createClipboardService(api, fakePlatform().platform).clear('t');
    assert.equal(result.ok, false);
    assert.equal(result.needsRefresh, true);
    assert.equal(result.dropsText, false);
  }
});

test('system pull pushes only new text and returns the snapshot', async () => {
  const { api, calls } = fakeApi();
  const { platform } = fakePlatform({ readSystemText: async () => 'fresh text' });
  const service = createClipboardService(api, platform);

  const pushed = await service.pullSystemText({ token: 't', hubHash: '', lastSystemHash: '' });
  assert.equal(pushed.kind, 'pushed');
  assert.equal(calls[0][0], 'setText');
  assert.equal(calls[0][2], 'fresh text');
});

test('system pull de-duplicates against Hub hash and last system hash (echo loop)', async () => {
  const service = createClipboardService(fakeApi().api, fakePlatform().platform);
  const hash = await service.hash('system text');

  const vsHub = await service.pullSystemText({ token: 't', hubHash: hash, lastSystemHash: '' });
  assert.equal(vsHub.kind, 'skipped');
  assert.equal(vsHub.systemHash, hash, 'remember a match even if the Hub is later cleared');

  const vsSystem = await service.pullSystemText({ token: 't', hubHash: '', lastSystemHash: hash });
  assert.equal(vsSystem.kind, 'skipped');
});

test('manual action baseline is a local hash only and tolerates an unavailable clipboard', async () => {
  const { api, calls } = fakeApi();
  const { platform } = fakePlatform();
  const service = createClipboardService(api, platform);
  assert.equal(await service.systemTextHash(), await service.hash('system text'));
  platform.readSystemText = async () => null;
  assert.equal(await service.systemTextHash(), '');
  platform.readSystemText = async () => { throw Error('busy'); };
  assert.equal(await service.systemTextHash(), null);
  assert.deepEqual(calls, []);
});

test('oversized system clipboard text is rejected locally', async () => {
  const { api, calls } = fakeApi();
  const { platform } = fakePlatform({ readSystemText: async () => 'x'.repeat(270000) });
  const service = createClipboardService(api, platform);

  const result = await service.pullSystemText({ token: 't', hubHash: '', lastSystemHash: '' });
  assert.equal(result.kind, 'failed');
  assert.match(result.kind === 'failed' ? result.message : '', /256 KiB/);
  assert.equal(calls.length, 0);
});

test('auth failure while pushing drops the text', async () => {
  const { api } = fakeApi({
    setText: async () => {
      throw ApiError.http(401);
    },
  });
  const service = createClipboardService(api, fakePlatform().platform);
  const result = await service.pullSystemText({ token: 't', hubHash: '', lastSystemHash: '' });
  assert.equal(result.kind, 'failed');
  assert.equal(result.kind === 'failed' ? result.dropsText : null, true);
});

test('Hub text is written into the system clipboard only for phone-sourced text', async () => {
  const written = [];
  const service = createClipboardService(fakeApi().api, fakePlatform({
    writeSystemText: async (text) => { written.push(text); },
  }).platform);

  const phone = await service.writeHubText({
    desktop: true,
    paused: false,
    snapshot: { ...SNAPSHOT, source: 'phone', hash: 'other-hash' },
    lastSystemHash: '',
  });
  assert.equal(phone.kind, 'written');
  assert.deepEqual(written, ['hello']);

  const fromDesktop = await service.writeHubText({
    desktop: true,
    paused: false,
    snapshot: { ...SNAPSHOT, source: 'desktop' },
    lastSystemHash: '',
  });
  assert.equal(fromDesktop.kind, 'skipped');

  const paused = await service.writeHubText({
    desktop: true,
    paused: true,
    snapshot: { ...SNAPSHOT, source: 'phone' },
    lastSystemHash: '',
  });
  assert.equal(paused.kind, 'skipped');

  const alreadyWritten = await service.writeHubText({
    desktop: true,
    paused: false,
    snapshot: { ...SNAPSHOT, source: 'phone', hash: 'same-hash' },
    lastSystemHash: 'same-hash',
  });
  assert.equal(alreadyWritten.kind, 'skipped');
});

test('toggle and clear go through the API and surface mapped errors', async () => {
  const { api, calls } = fakeApi();
  const service = createClipboardService(api, fakePlatform().platform);

  const enabled = await service.setEnabled('t', false);
  assert.equal(enabled.ok, true);
  assert.deepEqual(calls[0], ['setEnabled', 't', false]);

  const cleared = await service.clear('t');
  assert.equal(cleared.ok, true);
  assert.deepEqual(calls[1], ['clear', 't']);

  const failing = createClipboardService(fakeApi({
    clear: async () => { throw ApiError.http(403, { code: 'clipboard_host_only' }); },
  }).api, fakePlatform().platform);
  const failed = await failing.clear('t');
  assert.equal(failed.ok, false);
  assert.equal(failed.ok ? false : failed.dropsText, true);
});

test('paste respects the caret, selection, textarea line endings and combined byte limit', () => {
  assert.deepEqual(insertClipboardText('前后', 1, 1, '🚀\r\n'), { text: '前🚀\n后', caret: 4 });
  assert.deepEqual(insertClipboardText('前🚀后', 1, 3, '替换'), { text: '前替换后', caret: 3 });
  const limit = 'x'.repeat(262144);
  assert.equal(insertClipboardText(limit, 0, 2, '中'), null);
  assert.equal(insertClipboardText(limit, 0, 3, '中').caret, 1);
});

test('a pending native read cannot publish after sync was paused', async () => {
  const { api, calls } = fakeApi();
  const service = createClipboardService(api, fakePlatform().platform);
  let active = true;
  const pending = service.pullSystemText({ token: 't', hubHash: '', lastSystemHash: '', isCurrent: () => active });
  active = false;
  assert.equal((await pending).kind, 'skipped');
  assert.deepEqual(calls, []);
});

test('only the host may toggle sync', () => {
  // Node has no window/Tauri shell: a LAN browser host name must not allow it.
  assert.equal(canToggleFromThisDevice('192.168.2.53'), false);
  assert.equal(canToggleFromThisDevice('localhost'), true);
});

function mockClipboard(t, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: value } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'navigator', original);
    else delete globalThis.navigator;
  });
}

test('browser reads stay local and copying preserves plain text', async (t) => {
  const { api, calls } = fakeApi();
  const native = fakePlatform();
  const service = createClipboardService(api, native.platform);
  const text = ' 第一行\n<第二行> 🚀 ';
  const writes = [];
  mockClipboard(t, { readText: async () => text, writeText: async (value) => writes.push(value) });
  assert.deepEqual(await service.readClipboardText(false), { ok: true, value: text });
  assert.deepEqual(writes, []);
  assert.equal((await service.copyText(false, text)).ok, true);
  assert.deepEqual(writes, [text]);
  assert.deepEqual(calls, []);
  assert.deepEqual(native.calls, []);
});

test('empty, oversized or denied reads do not replace a draft with a usable result', async (t) => {
  const { api, calls } = fakeApi();
  const service = createClipboardService(api, fakePlatform().platform);
  const clipboard = { readText: async () => '' };
  mockClipboard(t, clipboard);
  assert.match((await service.readClipboardText(false)).message, /没有可用/);
  clipboard.readText = async () => '🚀'.repeat(65537);
  assert.match((await service.readClipboardText(false)).message, /256 KiB/);
  clipboard.readText = async () => { throw new DOMException('Denied', 'NotAllowedError'); };
  assert.match((await service.readClipboardText(false)).message, /粘贴/);
  assert.deepEqual(calls, []);
});

test('browser read/write support is independent and native commands remain separate', async (t) => {
  const native = fakePlatform();
  const service = createClipboardService(fakeApi().api, native.platform);
  const clipboard = { writeText: async () => { throw new DOMException('Denied', 'NotAllowedError'); } };
  mockClipboard(t, clipboard);
  assert.match((await service.readClipboardText(false)).message, /粘贴/);
  assert.equal((await service.copyText(false, 'text')).ok, false);
  assert.deepEqual(native.calls, []);
  assert.equal((await service.readClipboardText(true)).value, 'system text');
  assert.equal((await service.copyText(true, 'local')).ok, true);
  assert.deepEqual(native.calls, [['readSystemText'], ['writeSystemText', 'local']]);
});
