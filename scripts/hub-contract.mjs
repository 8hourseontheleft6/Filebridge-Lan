#!/usr/bin/env node
/**
 * Node/Rust Hub contract test.
 *
 * Starts both implementations on ephemeral ports with throwaway data
 * directories, then runs the identical request sequence against each. Assertions
 * describe the shared contract; implementation-only differences (message text,
 * extra null fields) are deliberately not compared byte-for-byte.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yauzl from 'yauzl';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const CONNECT_TTL_MS = 5000;
const RUST_BIN = path.join(
  ROOT,
  'src-tauri',
  'target',
  'debug',
  process.platform === 'win32' ? 'hub.exe' : 'hub',
);

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function request(base, pathname, { method = 'GET', headers = {}, body, localAddress } = {}) {
  const url = new URL(pathname, base);
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers, localAddress }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
    res.on('error', reject);
    res.on('end', () => {
        const raw = Buffer.concat(chunks);
        const text = raw.toString('utf8');
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          // non-JSON responses (static files) keep json = null
        }
        resolve({ status: res.statusCode, headers: res.headers, text, json, raw });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function jsonRequest(base, pathname, { method = 'POST', headers = {}, body, localAddress } = {}) {
  return request(base, pathname, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    localAddress,
  });
}

async function waitReady(base, child) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`hub exited early: ${child.exitCode}`);
    try {
      const response = await request(base, '/api/info');
      if (response.status === 200) return;
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`hub did not start at ${base}`);
}

async function startHub(kind) {
  const port = await freePort();
  // Keep throwaway data inside the workspace: a confined child process may not
  // be allowed to create directories under the system temp directory.
  const dataDir = path.join(ROOT, `.tmp-hub-contract-${kind}-${crypto.randomUUID()}`);
  await fs.promises.mkdir(dataDir, { recursive: true });
  const env = {
    ...process.env,
    FILEBRIDGE_LAN_HUB_PORT: String(port),
    FILEBRIDGE_LAN_HUB_DATA: dataDir,
    FILEBRIDGE_CONNECT_TTL_MS: String(CONNECT_TTL_MS),
  };
  let child;
  if (kind === 'node') {
    env.FILEBRIDGE_LAN_HUB_HOST = '127.0.0.1';
    child = spawn(process.execPath, [path.join(ROOT, 'server', 'hub.mjs')], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } else {
    env.FILEBRIDGE_LAN_DIST = path.join(ROOT, 'dist');
    child = spawn(RUST_BIN, [], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  }
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });
  const base = `http://127.0.0.1:${port}`;
  try {
    await waitReady(base, child);
  } catch (error) {
    child.kill();
    throw new Error(`${kind} hub failed to start: ${error.message}\n${stderr}`);
  }
  return { kind, base, port, child, dataDir, stderr: () => stderr };
}

async function stopHub(hub) {
  if (hub.child.exitCode === null) {
    hub.child.kill();
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        hub.child.kill('SIGKILL');
        resolve();
      }, 3000);
      hub.child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  await fs.promises.rm(hub.dataDir, { recursive: true, force: true });
}

function expectStatus(response, status, label) {
  assert.equal(
    response.status,
    status,
    `${label}: expected ${status}, got ${response.status}: ${response.text.slice(0, 200)}`,
  );
}

async function pair(hub) {
  const session = await request(hub.base, '/api/session');
  expectStatus(session, 200, 'session');
  assert.match(session.json.code, /^\d{6}$/);
  const paired = await jsonRequest(hub.base, '/api/pair', { body: { code: session.json.code } });
  expectStatus(paired, 200, 'pair');
  assert.equal(typeof paired.json.token, 'string');
  assert.ok(paired.json.token.length >= 32);
  return paired.json.token;
}

function sseClient(base, token) {
  return new Promise((resolve, reject) => {
    const url = new URL(`/api/events?token=${encodeURIComponent(token)}`, base);
    const req = http.get(url, { headers: { Host: url.host } }, (res) => {
      if (res.statusCode !== 200) {
        reject(new Error(`SSE status ${res.statusCode}`));
        return;
      }
      let text = '';
      const waiters = [];
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        text += chunk;
        for (const waiter of [...waiters]) {
          if (text.includes(waiter.needle)) {
            waiter.cancel();
            waiters.splice(waiters.indexOf(waiter), 1);
            waiter.resolve(text);
          }
        }
      });
      resolve({
        waitFor(needle, timeoutMs) {
          if (text.includes(needle)) return Promise.resolve(text);
          return new Promise((resolveWaiter, rejectWaiter) => {
            const timer = setTimeout(() => {
              rejectWaiter(new Error(`SSE timeout waiting for ${needle}; got: ${text.slice(0, 300)}`));
            }, timeoutMs);
            waiters.push({
              needle,
              resolve: resolveWaiter,
              cancel: () => clearTimeout(timer),
            });
          });
        },
        close() {
          req.destroy();
        },
        text: () => text,
      });
    });
    req.on('error', reject);
  });
}

async function runContract(hub) {
  const label = hub.kind;
  const check = (condition, message) => assert.ok(condition, `${label}: ${message}`);

  // --- info / session / auth / Host+Origin
  const info = await request(hub.base, '/api/info');
  expectStatus(info, 200, 'info');
  assert.equal(info.json.version, VERSION);
  assert.equal(info.json.port, hub.port);
  assert.equal(info.json.files, 0);

  const unauthorized = await request(hub.base, '/api/files');
  expectStatus(unauthorized, 401, 'files without token');
  const badToken = await request(hub.base, '/api/files', { headers: { Authorization: 'Bearer nope' } });
  expectStatus(badToken, 401, 'files with bad token');
  const badHost = await request(hub.base, '/api/info', { headers: { Host: 'evil.example' } });
  expectStatus(badHost, 403, 'bad Host');
  const badOrigin = await request(hub.base, '/api/info', { headers: { Origin: 'http://evil.example' } });
  expectStatus(badOrigin, 403, 'bad Origin');
  const nullOrigin = await request(hub.base, '/api/info', { headers: { Origin: 'null' } });
  expectStatus(nullOrigin, 403, 'null Origin');

  const wrongPair = await jsonRequest(hub.base, '/api/pair', { body: { code: '000000' } });
  expectStatus(wrongPair, 401, 'wrong pairing code');
  const token = await pair(hub);
  const auth = { Authorization: `Bearer ${token}` };

  // --- connect: approval, denial, pending limit, expiry
  const created = await jsonRequest(hub.base, '/api/connect/requests', {
    body: { name: 'contract-a' },
  });
  expectStatus(created, 201, 'create connect request');
  const idA = created.json.requestId;
  const secretA = created.json.requestSecret;
  check(typeof idA === 'string' && idA.length > 10, 'requestId');
  check(typeof secretA === 'string' && secretA.length > 20, 'requestSecret');

  const pendingList = await request(hub.base, '/api/connect/requests');
  expectStatus(pendingList, 200, 'pending list');
  check(Array.isArray(pendingList.json.requests), 'pending list shape');
  check(pendingList.json.requests.some((item) => item.id === idA), 'pending list contains request');
  check(!pendingList.text.includes(secretA), 'pending list must not expose requestSecret');

  const pendingStatus = await request(hub.base, `/api/connect/requests/${idA}`, {
    headers: { 'X-Connect-Secret': secretA },
  });
  expectStatus(pendingStatus, 200, 'pending status');
  assert.equal(pendingStatus.json.status, 'pending');

  const approved = await jsonRequest(hub.base, `/api/connect/requests/${idA}/decision`, {
    body: { approve: true },
  });
  expectStatus(approved, 200, 'approve');
  assert.equal(approved.json.status, 'approved');

  const approvedStatus = await request(hub.base, `/api/connect/requests/${idA}`, {
    headers: { 'X-Connect-Secret': secretA },
  });
  expectStatus(approvedStatus, 200, 'approved status');
  assert.equal(approvedStatus.json.status, 'approved');
  check(typeof approvedStatus.json.token === 'string', 'approved token');

  const duplicate = await jsonRequest(hub.base, `/api/connect/requests/${idA}/decision`, {
    body: { approve: true },
  });
  expectStatus(duplicate, 409, 'duplicate decision');

  const deniedRequest = await jsonRequest(hub.base, '/api/connect/requests', {
    body: { name: 'contract-b' },
  });
  expectStatus(deniedRequest, 201, 'create denied request');
  const denied = await jsonRequest(hub.base, `/api/connect/requests/${deniedRequest.json.requestId}/decision`, {
    body: { approve: false },
  });
  expectStatus(denied, 200, 'deny');
  assert.equal(denied.json.status, 'denied');
  const deniedStatus = await request(hub.base, `/api/connect/requests/${deniedRequest.json.requestId}`, {
    headers: { 'X-Connect-Secret': deniedRequest.json.requestSecret },
  });
  expectStatus(deniedStatus, 200, 'denied status');
  assert.equal(deniedStatus.json.status, 'denied');

  // Eight pending requests from a second loopback address; the ninth must hit
  // the pending cap, not the per-IP rate limit.
  const held = [];
  for (let index = 0; index < 8; index += 1) {
    const response = await jsonRequest(hub.base, '/api/connect/requests', {
      body: { name: `pending-${index}` },
      localAddress: '127.0.0.2',
    });
    expectStatus(response, 201, `pending cap create ${index}`);
    held.push(response.json);
  }
  const overCap = await jsonRequest(hub.base, '/api/connect/requests', {
    body: { name: 'pending-over' },
    localAddress: '127.0.0.2',
  });
  expectStatus(overCap, 429, 'pending cap');
  assert.match(overCap.json.error, /待确认/);
  for (const request of held) {
    const cleared = await jsonRequest(hub.base, `/api/connect/requests/${request.requestId}/decision`, {
      body: { approve: false },
    });
    expectStatus(cleared, 200, 'clear pending');
  }

  const expiring = await jsonRequest(hub.base, '/api/connect/requests', {
    body: { name: 'expiring' },
    localAddress: '127.0.0.3',
  });
  expectStatus(expiring, 201, 'create expiring request');
  await new Promise((resolve) => setTimeout(resolve, CONNECT_TTL_MS + 250));
  const expired = await request(hub.base, `/api/connect/requests/${expiring.json.requestId}`, {
    headers: { 'X-Connect-Secret': expiring.json.requestSecret },
  });
  expectStatus(expired, 200, 'expired status');
  assert.equal(expired.json.status, 'expired');
  const lateDecision = await jsonRequest(hub.base, `/api/connect/requests/${expiring.json.requestId}/decision`, {
    body: { approve: true },
  });
  expectStatus(lateDecision, 410, 'decision after expiry');

  // --- clipboard
  const clipboard = await request(hub.base, '/api/clipboard', { headers: auth });
  expectStatus(clipboard, 200, 'clipboard get');
  assert.equal(clipboard.json.enabled, true);
  assert.equal(clipboard.json.maxBytes, 256 * 1024);

  const write = await jsonRequest(hub.base, '/api/clipboard', {
    headers: auth,
    body: { text: 'contract text', source: 'spoofed' },
  });
  expectStatus(write, 200, 'clipboard write');
  assert.equal(write.json.text, 'contract text');
  assert.equal(write.json.source, 'desktop');
  assert.match(write.json.hash, /^[0-9a-f]{64}$/);

  const duplicateWrite = await jsonRequest(hub.base, '/api/clipboard', {
    headers: auth,
    body: { text: 'contract text' },
  });
  expectStatus(duplicateWrite, 200, 'clipboard duplicate');
  assert.equal(duplicateWrite.json.revision, write.json.revision);

  const tooLarge = await jsonRequest(hub.base, '/api/clipboard', {
    headers: auth,
    body: { text: 'x'.repeat(256 * 1024 + 1) },
  });
  expectStatus(tooLarge, 413, 'clipboard too large');
  assert.equal(tooLarge.json.code, 'clipboard_too_large');

  const disabled = await jsonRequest(hub.base, '/api/clipboard/enabled', {
    headers: auth,
    body: { enabled: false },
  });
  expectStatus(disabled, 200, 'clipboard disable');
  assert.equal(disabled.json.enabled, false);
  assert.equal(disabled.json.text, null);

  const blockedWrite = await jsonRequest(hub.base, '/api/clipboard', {
    headers: auth,
    body: { text: 'blocked' },
  });
  expectStatus(blockedWrite, 409, 'clipboard write while disabled');
  assert.equal(blockedWrite.json.code, 'clipboard_disabled');

  const enabled = await jsonRequest(hub.base, '/api/clipboard/enabled', {
    headers: auth,
    body: { enabled: true },
  });
  expectStatus(enabled, 200, 'clipboard enable');
  assert.equal(enabled.json.enabled, true);

  // --- chunked upload / offset reconciliation / download / Range / delete
  const bytes = crypto.randomBytes(10_000);
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const uploadId = crypto.randomUUID();
  const uploadName = 'contract-测试.bin';
  const query = (offset) =>
    `/api/upload/chunk?name=${encodeURIComponent(uploadName)}&id=${uploadId}&offset=${offset}&total=${bytes.length}`;

  const first = await request(hub.base, query(0), {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/octet-stream' },
    body: bytes.subarray(0, 4000),
  });
  expectStatus(first, 200, 'first chunk');
  assert.equal(first.json.offset, 4000);
  assert.equal(first.json.complete, false);

  const status = await request(hub.base, `/api/upload/chunk/${uploadId}`, { headers: auth });
  expectStatus(status, 200, 'chunk status');
  assert.equal(status.json.offset, 4000);
  assert.equal(status.json.complete, false);

  const wrongOffset = await request(hub.base, query(3999), {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/octet-stream' },
    body: Buffer.alloc(0),
  });
  expectStatus(wrongOffset, 409, 'wrong offset');
  assert.equal(wrongOffset.json.offset, 4000);

  const rest = await request(hub.base, query(4000), {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/octet-stream' },
    body: bytes.subarray(4000),
  });
  expectStatus(rest, 201, 'final chunk');
  assert.equal(rest.json.complete, true);
  assert.equal(rest.json.file.size, bytes.length);
  assert.equal(rest.json.file.sha256, sha256);

  const files = await request(hub.base, '/api/files', { headers: auth });
  expectStatus(files, 200, 'files list');
  check(files.json.some((file) => file.id === uploadId), 'uploaded file is listed');

  const download = await request(hub.base, `/api/files/${uploadId}`, { headers: auth });
  expectStatus(download, 200, 'download');
  assert.equal(Number(download.headers['content-length']), bytes.length);
  assert.ok(download.raw.equals(bytes), 'download bytes match');

  const range = await request(hub.base, `/api/files/${uploadId}`, {
    headers: { ...auth, Range: 'bytes=100-199' },
  });
  expectStatus(range, 206, 'range download');
  assert.equal(range.headers['content-range'], `bytes 100-199/${bytes.length}`);
  assert.ok(range.raw.equals(bytes.subarray(100, 200)), 'range bytes match');

  const secondId = crypto.randomUUID();
  const secondBytes = Buffer.from('second entry with the same filename');
  const secondUpload = await request(hub.base, `/api/upload/chunk?name=${encodeURIComponent(uploadName)}&id=${secondId}&offset=0&total=${secondBytes.length}`, {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/octet-stream' }, body: secondBytes,
  });
  expectStatus(secondUpload, 201, 'second batch fixture');
  const batchPath = `/api/files/batch?ids=${encodeURIComponent(`${uploadId},${secondId}`)}`;
  expectStatus(await request(hub.base, batchPath), 401, 'batch download requires token');
  expectStatus(await request(hub.base, `/api/files/batch?ids=${uploadId},${uploadId}`, { headers: auth }), 400, 'duplicate batch ID');
  expectStatus(await request(hub.base, `/api/files/batch?ids=..%2Finvalid`, { headers: auth }), 400, 'batch only accepts file IDs');
  expectStatus(await request(hub.base, `/api/files/batch?ids=${uploadId}&ids=${secondId}`, { headers: auth }), 400, 'duplicate ids parameter');
  expectStatus(await request(hub.base, `/api/files/batch?ids=${uploadId},${crypto.randomUUID()}`, { headers: auth }), 404, 'missing file rejects whole batch');

  const queryToken = auth.Authorization.slice('Bearer '.length);
  const archive = await request(hub.base, `${batchPath}&token=${encodeURIComponent(queryToken)}`);
  expectStatus(archive, 200, 'browser batch download');
  assert.equal(archive.headers['content-type'], 'application/zip');
  assert.match(archive.headers['content-disposition'], /^attachment; filename="FileBridge-selected.zip"/);
  const entries = [];
  const zip = await yauzl.fromBufferPromise(archive.raw);
  for await (const entry of zip.eachEntry()) {
    const stream = await zip.openReadStreamPromise(entry);
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    entries.push([entry.fileName, Buffer.concat(chunks)]);
  }
  assert.deepEqual(entries, [[uploadName, bytes], ['contract-测试 (1).bin', secondBytes]]);

  // Corruption of the stored bytes must interrupt the response, not return a
  // valid archive of corrupted data. Change only this disposable test fixture.
  const secondPath = path.join(hub.dataDir, 'files', `${secondId}.bin`);
  await fs.promises.writeFile(secondPath, Buffer.alloc(secondBytes.length));
  await assert.rejects(request(hub.base, batchPath, { headers: auth }), 'SHA mismatch interrupts ZIP');
  await fs.promises.writeFile(secondPath, secondBytes);
  expectStatus(await request(hub.base, `/api/files/${secondId}`, { method: 'DELETE', headers: auth }), 204, 'remove second fixture');

  const removed = await request(hub.base, `/api/files/${uploadId}`, { method: 'DELETE', headers: auth });
  expectStatus(removed, 204, 'delete');
  const empty = await request(hub.base, '/api/files', { headers: auth });
  expectStatus(empty, 200, 'files after delete');
  assert.equal(empty.json.length, 0);

  // --- SSE: upload event and 5s heartbeat. The opening comment is an
  // implementation detail; Node sends `: connected`, Rust does not.
  const sse = await sseClient(hub.base, token);
  const sseBytes = Buffer.from('sse');
  const sseId = crypto.randomUUID();
  const sseUpload = await request(
    hub.base,
    `/api/upload/chunk?name=sse.bin&id=${sseId}&offset=0&total=${sseBytes.length}`,
    {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/octet-stream' },
      body: sseBytes,
    },
  );
  expectStatus(sseUpload, 201, 'SSE upload');
  const eventText = await sse.waitFor('event: upload', 3000);
  check(eventText.includes('event: upload'), 'upload event name');
  const dataLine = eventText
    .split('\n')
    .find((line) => line.startsWith('data: ') && line.includes('"status"'));
  check(Boolean(dataLine), 'upload event JSON payload');
  const heartbeat = await sse.waitFor('event: heartbeat', 7000);
  check(heartbeat.includes('event: heartbeat'), 'heartbeat event');
  sse.close();
}

async function main() {
  execFileSync('cargo', ['build', '--quiet', '--bin', 'hub'], {
    cwd: path.join(ROOT, 'src-tauri'),
    stdio: 'inherit',
  });
  for (const kind of ['node', 'rust']) {
    const hub = await startHub(kind);
    try {
      await runContract(hub);
      console.log(`HUB_CONTRACT_OK ${kind}`);
    } catch (error) {
      console.error(`HUB_CONTRACT_FAIL ${kind}: ${error.message}`);
      if (hub.stderr()) console.error(hub.stderr().slice(0, 2000));
      throw error;
    } finally {
      await stopHub(hub);
    }
  }
  console.log('HUB_CONTRACT_OK both');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
