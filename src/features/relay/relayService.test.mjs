import assert from 'node:assert/strict';
import test from 'node:test';

import { sha256 } from '@noble/hashes/sha256';

import { decryptChunk, importTransferKey } from './crypto.ts';
import {
  errorText,
  fetchRelayMeta,
  isLocalRelayBase,
  percentOf,
  receiveRelayFile,
  relayConfigIssue,
  sendRelayFile,
  toHex,
} from './relayService.ts';

function bytesOf(text) {
  return new TextEncoder().encode(text);
}

function fileSource(bytes, name = 'demo.bin') {
  return {
    name,
    size: bytes.length,
    read: async (start, end) => bytes.slice(start, end).buffer,
  };
}

function concat(chunks) {
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(new Uint8Array(chunk), offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** In-memory relay that records encrypted chunks exactly as the HTTP client would. */
function fakeTransport(chunkSize = 4) {
  const encrypted = new Map();
  const uploads = [];
  let created = null;
  let completeCalls = 0;
  const transport = {
    async create(_base, input) {
      created = {
        id: 'transfer-1',
        code: 'ABCD1234',
        uploadToken: 'upload-token',
        downloadToken: 'download-token',
        name: input.name,
        size: input.size,
        chunkSize,
        chunks: Math.max(1, Math.ceil(input.size / chunkSize)),
        expiresAt: 1_700_000_000_000,
        publicUrl: '',
      };
      return created;
    },
    async uploadChunk(_base, _id, index, data) {
      uploads.push(index);
      encrypted.set(index, data);
    },
    async complete() {
      completeCalls += 1;
      return { ...created, completed: true };
    },
    async getByCode() {
      return { ...created, completed: true };
    },
    async downloadChunk(_base, _id, index) {
      return encrypted.get(index);
    },
  };
  return {
    transport,
    encrypted,
    uploads,
    get created() {
      return created;
    },
    get completeCalls() {
      return completeCalls;
    },
  };
}

test('config rules keep loopback HTTP, require HTTPS and token off-loopback', () => {
  assert.equal(relayConfigIssue('', ''), '请先填写 Relay 地址');
  assert.equal(relayConfigIssue('not a url', ''), 'Relay 地址格式不正确，请填写完整 URL');
  assert.equal(
    relayConfigIssue('http://example.com', 'token'),
    '公网 Relay 必须使用 HTTPS；本地 127.0.0.1 才允许 HTTP',
  );
  assert.equal(
    relayConfigIssue('https://example.com', ''),
    '该公网 Relay 需要 access token；请向 Relay 部署者获取',
  );
  assert.equal(relayConfigIssue('https://example.com', 'token'), '');
  assert.equal(relayConfigIssue('http://127.0.0.1:43000', ''), '');
  assert.equal(relayConfigIssue('http://localhost:43000', ''), '');
});

test('loopback detection covers localhost, 127.0.0.1 and ::1 only', () => {
  assert.equal(isLocalRelayBase('http://127.0.0.1:43000'), true);
  assert.equal(isLocalRelayBase('http://localhost:43000'), true);
  assert.equal(isLocalRelayBase('http://[::1]:43000'), true);
  assert.equal(isLocalRelayBase('https://relay.example.com'), false);
  assert.equal(isLocalRelayBase('not a url'), false);
});

test('progress helpers clamp and classify abort errors', () => {
  assert.equal(percentOf(0, 0), 0);
  assert.equal(percentOf(1, 0), 100);
  assert.equal(percentOf(5, 10), 50);
  assert.equal(percentOf(20, 10), 100);
  assert.equal(errorText(new Error('boom')), 'boom');
  assert.equal(errorText(new DOMException('已取消', 'AbortError')), '已取消');
});

test('send encrypts each chunk, hashes plaintext and builds a full link', async () => {
  const plain = bytesOf('hello relay world');
  const fake = fakeTransport(4);
  const progress = [];

  const result = await sendRelayFile(
    {
      file: fileSource(plain),
      base: 'http://127.0.0.1:43000/',
      accessToken: '',
      signal: new AbortController().signal,
      onProgress: (sample) => progress.push(sample),
    },
    fake.transport,
  );

  assert.equal(fake.uploads.length, Math.ceil(plain.length / 4));
  assert.equal(fake.uploads.join(','), [...Array(fake.uploads.length).keys()].join(','));
  assert.equal(fake.completeCalls, 1);
  assert.equal(progress[0].loaded, 0);
  assert.equal(progress.at(-1).loaded, plain.length);
  assert.equal(progress.at(-1).total, plain.length);

  const expectedHash = toHex(sha256(plain));
  assert.equal(result.hash, expectedHash);
  assert.equal(result.name, 'demo.bin');
  assert.equal(result.size, plain.length);
  assert.equal(result.chunks, fake.created.chunks);

  const link = new URL(result.link);
  assert.equal(link.origin, 'http://127.0.0.1:43000');
  const params = new URLSearchParams(link.hash.replace(/^#/, ''));
  assert.equal(params.get('receive'), 'ABCD1234');
  assert.equal(params.get('hash'), expectedHash);
  assert.equal(params.get('token'), 'download-token');

  const key = await importTransferKey(params.get('key'));
  const decrypted = [];
  for (let index = 0; index < fake.created.chunks; index += 1) {
    decrypted.push(await decryptChunk(key, index, fake.encrypted.get(index)));
  }
  assert.deepEqual([...concat(decrypted)], [...plain]);
});

test('send abort between chunks stops uploading and skips complete', async () => {
  const controller = new AbortController();
  const fake = fakeTransport(4);
  const originalUpload = fake.transport.uploadChunk;
  fake.transport.uploadChunk = async (...args) => {
    await originalUpload(...args);
    controller.abort();
  };

  await assert.rejects(
    sendRelayFile(
      {
        file: fileSource(bytesOf('0123456789ab')),
        base: 'http://127.0.0.1:43000',
        accessToken: '',
        signal: controller.signal,
        onProgress: () => {},
      },
      fake.transport,
    ),
    (error) => error.name === 'AbortError',
  );
  assert.equal(fake.uploads.length, 1);
  assert.equal(fake.completeCalls, 0);
});

test('receive decrypts, verifies hash and returns the original bytes', async () => {
  const plain = bytesOf('round trip payload');
  const fake = fakeTransport(5);
  const sent = await sendRelayFile(
    {
      file: fileSource(plain),
      base: 'http://127.0.0.1:43000',
      accessToken: '',
      signal: new AbortController().signal,
      onProgress: () => {},
    },
    fake.transport,
  );
  const params = new URLSearchParams(new URL(sent.link).hash.replace(/^#/, ''));
  const meta = { ...fake.created, completed: true };

  const progress = [];
  const blob = await receiveRelayFile(
    {
      meta,
      base: 'http://127.0.0.1:43000',
      keyText: params.get('key'),
      token: params.get('token'),
      expectedHash: params.get('hash'),
      signal: new AbortController().signal,
      onProgress: (sample) => progress.push(sample),
    },
    fake.transport,
  );

  assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())], [...plain]);
  assert.equal(progress.at(-1).loaded, plain.length);
});

test('receive rejects tampered chunks before returning a file', async () => {
  const plain = bytesOf('tamper me please');
  const fake = fakeTransport(4);
  const sent = await sendRelayFile(
    {
      file: fileSource(plain),
      base: 'http://127.0.0.1:43000',
      accessToken: '',
      signal: new AbortController().signal,
      onProgress: () => {},
    },
    fake.transport,
  );
  const params = new URLSearchParams(new URL(sent.link).hash.replace(/^#/, ''));
  const meta = { ...fake.created, completed: true };

  const tampered = new Uint8Array(fake.encrypted.get(0));
  tampered[tampered.length - 1] ^= 0xff;
  fake.encrypted.set(0, tampered.buffer);

  await assert.rejects(
    receiveRelayFile(
      {
        meta,
        base: 'http://127.0.0.1:43000',
        keyText: params.get('key'),
        token: params.get('token'),
        expectedHash: params.get('hash'),
        signal: new AbortController().signal,
        onProgress: () => {},
      },
      fake.transport,
    ),
  );
});

test('receive rejects size and SHA-256 mismatches with stable messages', async () => {
  const plain = bytesOf('verify me');
  const fake = fakeTransport(4);
  const sent = await sendRelayFile(
    {
      file: fileSource(plain),
      base: 'http://127.0.0.1:43000',
      accessToken: '',
      signal: new AbortController().signal,
      onProgress: () => {},
    },
    fake.transport,
  );
  const params = new URLSearchParams(new URL(sent.link).hash.replace(/^#/, ''));
  const meta = { ...fake.created, completed: true };

  await assert.rejects(
    receiveRelayFile(
      {
        meta: { ...meta, size: plain.length + 1 },
        base: 'http://127.0.0.1:43000',
        keyText: params.get('key'),
        token: params.get('token'),
        expectedHash: params.get('hash'),
        signal: new AbortController().signal,
        onProgress: () => {},
      },
      fake.transport,
    ),
    /大小校验失败/,
  );

  await assert.rejects(
    receiveRelayFile(
      {
        meta,
        base: 'http://127.0.0.1:43000',
        keyText: params.get('key'),
        token: params.get('token'),
        expectedHash: '0'.repeat(64),
        signal: new AbortController().signal,
        onProgress: () => {},
      },
      fake.transport,
    ),
    /SHA-256 校验失败/,
  );
});

test('fetchRelayMeta validates token and completion state', async () => {
  const fake = fakeTransport(4);
  await sendRelayFile(
    {
      file: fileSource(bytesOf('meta')),
      base: 'http://127.0.0.1:43000',
      accessToken: '',
      signal: new AbortController().signal,
      onProgress: () => {},
    },
    fake.transport,
  );

  await assert.rejects(
    fetchRelayMeta('http://127.0.0.1:43000', 'ABCD1234', '', fake.transport),
    /缺少接收令牌/,
  );

  const incomplete = {
    ...fake.transport,
    getByCode: async () => ({ ...fake.created, completed: false }),
  };
  await assert.rejects(
    fetchRelayMeta('http://127.0.0.1:43000', 'ABCD1234', 'token', incomplete),
    /尚未完成上传/,
  );

  const meta = await fetchRelayMeta('http://127.0.0.1:43000', 'ABCD1234', 'token', fake.transport);
  assert.equal(meta.id, 'transfer-1');
  assert.equal(meta.completed, true);
});
