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
import * as deviceCrypto from '../server/hub/identity.mjs';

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
    FILEBRIDGE_LAN_HUB_HOST: '127.0.0.1',
    FILEBRIDGE_LAN_HUB_DATA: dataDir,
    FILEBRIDGE_CONNECT_TTL_MS: String(CONNECT_TTL_MS),
  };
  let child;
  if (kind === 'node') {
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
      const endWaiters = [];
      let ended = false;
      res.on('end', () => {
        ended = true;
        for (const resolveEnd of endWaiters.splice(0)) resolveEnd();
      });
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
        waitForEnd(timeoutMs) {
          if (ended) return Promise.resolve();
          return new Promise((resolveEnd, rejectEnd) => {
            const timer = setTimeout(() => {
              rejectEnd(new Error('SSE stream did not end after token revocation'));
            }, timeoutMs);
            endWaiters.push(() => {
              clearTimeout(timer);
              resolveEnd();
            });
          });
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
  assert.equal(info.json.folderTransfer, true);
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
  assert.equal(created.json.ttlMs, CONNECT_TTL_MS);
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
  await checkDeviceAutoConnect(hub);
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
  assert.equal(write.json.sourceDevice.kind, 'local');
  assert.equal(typeof write.json.sourceDevice.name, 'string');
  assert.match(write.json.hash, /^[0-9a-f]{64}$/);

  const historyOne = await request(hub.base, '/api/clipboard/history', { headers: auth });
  expectStatus(historyOne, 200, 'clipboard history initial');
  assert.equal(historyOne.json.items.length, 1);
  assert.equal(historyOne.json.items[0].text, 'contract text');
  assert.equal(historyOne.json.items[0].sourceDevice.kind, 'local');
  assert.equal(historyOne.json.maxItems, 50);
  assert.ok(historyOne.json.maxTotalBytes >= 4 * 1024 * 1024);

  const duplicateWrite = await jsonRequest(hub.base, '/api/clipboard', {
    headers: auth,
    body: { text: 'contract text' },
  });
  expectStatus(duplicateWrite, 200, 'clipboard duplicate');
  assert.equal(duplicateWrite.json.revision, write.json.revision);
  const historyDeduped = await request(hub.base, '/api/clipboard/history', { headers: auth });
  expectStatus(historyDeduped, 200, 'clipboard history dedupe');
  assert.equal(historyDeduped.json.items.length, 1, 'same text must not duplicate history');

  const secondWrite = await jsonRequest(hub.base, '/api/clipboard', {
    headers: auth,
    body: { text: 'contract text 2' },
  });
  expectStatus(secondWrite, 200, 'clipboard second write');
  const historyTwo = await request(hub.base, '/api/clipboard/history', { headers: auth });
  expectStatus(historyTwo, 200, 'clipboard history two');
  assert.deepEqual(historyTwo.json.items.map((item) => item.text), ['contract text 2', 'contract text']);
  expectStatus(await request(hub.base, '/api/clipboard', { method: 'DELETE', headers: auth }), 200, 'clear current clipboard');
  const historyAfterCurrentClear = await request(hub.base, '/api/clipboard/history', { headers: auth });
  assert.equal(historyAfterCurrentClear.json.items.length, 2, 'clearing latest text keeps history');
  const historyCleared = await request(hub.base, '/api/clipboard/history', { method: 'DELETE', headers: auth });
  expectStatus(historyCleared, 200, 'clear clipboard history');
  assert.deepEqual(historyCleared.json.items, []);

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
  await checkFolders(hub, auth);

  // The target is a paired browser session, not a broadcast or a new file ACL.
  const phoneToken = await pair(hub);
  const phone = { Authorization: `Bearer ${phoneToken}` };
  const other = { Authorization: `Bearer ${await pair(hub)}` };
  const poll = (headers) => request(hub.base, '/api/inbox/poll', { method: 'POST', headers });
  expectStatus(await poll({}), 401, 'inbox requires authorization');
  expectStatus(await request(hub.base, `/api/inbox/poll?token=${phoneToken}`, { method: 'POST' }), 401, 'inbox rejects query token');
  const phoneInbox = await poll(phone);
  expectStatus(phoneInbox, 200, 'register phone inbox');
  assert.equal(phoneInbox.headers['cache-control'], 'no-store');
  const otherInbox = await poll(other);
  expectStatus(otherInbox, 200, 'register another browser inbox');
  assert.notEqual(phoneInbox.json.label, otherInbox.json.label);
  const recipients = await request(hub.base, '/api/inbox/recipients', { headers: auth });
  expectStatus(recipients, 200, 'list browsers on host');
  assert.equal(recipients.json.length, 2);
  assert.ok(recipients.json.every((item) => Object.keys(item).sort().join(',') === 'id,label'));
  const { id: recipientId } = recipients.json.find((item) => item.label === phoneInbox.json.label);
  const offer = (fileIds, recipient = recipientId) => jsonRequest(hub.base, '/api/inbox/offers', {
    headers: auth, body: { recipientId: recipient, fileIds },
  });
  expectStatus(await offer([uploadId, uploadId]), 400, 'duplicate offer IDs');
  expectStatus(await offer(['../invalid']), 400, 'offer accepts only file IDs');
  expectStatus(await offer([crypto.randomUUID()]), 404, 'missing offer file');
  expectStatus(await offer([uploadId], crypto.randomUUID()), 404, 'unknown recipient');
  const sent = await offer([uploadId, secondId]);
  expectStatus(sent, 201, 'send batch offer');
  assert.deepEqual((await poll(other)).json.offers, [], 'other session does not get the offer');
  const dismiss = (headers) => request(hub.base, `/api/inbox/offers/${sent.json.id}`, { method: 'DELETE', headers });
  expectStatus(await dismiss(other), 200, 'dismiss is opaque across sessions');
  const received = (await poll(phone)).json.offers[0];
  assert.equal(received.id, sent.json.id);
  assert.equal(received.fileCount, 2);
  assert.deepEqual(received.files.map(({ id }) => id), [uploadId, secondId]);
  const phoneDownload = await request(hub.base, `${batchPath}&token=${encodeURIComponent(phoneToken)}`);
  expectStatus(phoneDownload, 200, 'target can request the ordinary ZIP');
  const single = await offer([uploadId]);
  expectStatus(single, 201, 'send single-file offer');
  assert.deepEqual((await poll(phone)).json.offers[1].files.map(({ id }) => id), [uploadId]);
  for (let n = 2; n < 8; n++) expectStatus(await offer([uploadId]), 201, 'enqueue bounded offer');
  expectStatus(await offer([uploadId]), 429, 'offer queue limit');

  // Corruption of the stored bytes must interrupt the response, not return a
  // valid archive of corrupted data. Change only this disposable test fixture.
  const secondPath = path.join(hub.dataDir, 'files', `${secondId}.bin`);
  await fs.promises.writeFile(secondPath, Buffer.alloc(secondBytes.length));
  await assert.rejects(request(hub.base, batchPath, { headers: auth }), 'SHA mismatch interrupts ZIP');
  await fs.promises.writeFile(secondPath, secondBytes);
  expectStatus(await request(hub.base, `/api/files/${secondId}`, { method: 'DELETE', headers: auth }), 204, 'remove second fixture');
  const unavailable = (await poll(phone)).json.offers[0];
  assert.equal(unavailable.fileCount, 2);
  assert.equal(unavailable.files, null, 'removed file invalidates whole offer, not just one of its files');
  expectStatus(await dismiss(phone), 200, 'target can dismiss offer');
  assert.ok((await poll(phone)).json.offers.every(({ id }) => id !== sent.json.id));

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

  expectStatus(await jsonRequest(hub.base, '/api/session/rotate', { body: {} }), 200, 'rotate pairing code');
  expectStatus(await poll(phone), 401, 'rotation revokes inbox token');
  const newPhone = { Authorization: `Bearer ${await pair(hub)}` };
  assert.deepEqual((await poll(newPhone)).json.offers, [], 'new pairing does not reuse old inbox');
}

function makeContractDevice(privateKey) {
  const key = privateKey || crypto.generateKeyPairSync('ed25519').privateKey;
  const publicKey = crypto.createPublicKey(key);
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const raw = spki.subarray(spki.length - 32);
  const identity = {
    version: 1,
    algorithm: 'ed25519',
    publicKey: deviceCrypto.b64(raw),
    fingerprint: deviceCrypto.fingerprintBytes(raw),
  };
  return {
    identity,
    sign: (message) => crypto.sign(null, Buffer.from(message, 'utf8'), key).toString('base64url'),
  };
}

async function makeChallenge(hub, client) {
  const clientNonce = deviceCrypto.b64(crypto.randomBytes(32));
  const clientEphemeral = deviceCrypto.generateX25519();
  const response = await jsonRequest(hub.base, '/api/identity/challenge', {
    body: {
      protocol: 1,
      clientIdentity: client.identity,
      clientNonce,
      clientEphemeralPublicKey: clientEphemeral.publicKeyB64,
    },
  });
  expectStatus(response, 201, 'identity challenge');
  const hostIdentity = response.json.hostIdentity;
  const hostNonce = response.json.hostNonce;
  const hostEphemeral = response.json.hostEphemeralPublicKey;
  const hello = deviceCrypto.helloTranscript(
    hostIdentity,
    client.identity,
    clientNonce,
    hostNonce,
    clientEphemeral.publicKeyB64,
    hostEphemeral,
  );
  assert.equal(deviceCrypto.verifySignature(hostIdentity, hello, response.json.hostSignature), true);
  const proof = deviceCrypto.clientProofTranscript(
    hostIdentity,
    client.identity,
    clientNonce,
    hostNonce,
    clientEphemeral.publicKeyB64,
    hostEphemeral,
  );
  return {
    challengeId: response.json.challengeId,
    hostIdentity,
    clientNonce,
    hostNonce,
    clientEphemeral,
    hostEphemeral,
    proof,
  };
}

async function checkDeviceAutoConnect(hub) {
  const label = hub.kind;
  const check = (condition, message) => assert.ok(condition, `${label}: ${message}`);
  const client = makeContractDevice();
  const hostIdentity = await request(hub.base, '/api/identity');
  expectStatus(hostIdentity, 200, 'host identity');
  deviceCrypto.validatePublicIdentity(hostIdentity.json);

  const untrustedChallenge = await makeChallenge(hub, client);
  const untrustedProof = client.sign(untrustedChallenge.proof);
  const untrustedAuto = await jsonRequest(hub.base, '/api/connect/auto', {
    body: {
      protocol: 1,
      challengeId: untrustedChallenge.challengeId,
      clientSignature: untrustedProof,
    },
  });
  expectStatus(untrustedAuto, 403, 'auto connect before trust');
  assert.equal(untrustedAuto.json.code, 'not_trusted');
  const replayUntrusted = await jsonRequest(hub.base, '/api/connect/auto', {
    body: {
      protocol: 1,
      challengeId: untrustedChallenge.challengeId,
      clientSignature: untrustedProof,
    },
  });
  expectStatus(replayUntrusted, 404, 'auto connect challenge replay');

  const invalidChallenge = await makeChallenge(hub, client);
  const invalidAuto = await jsonRequest(hub.base, '/api/connect/auto', {
    body: {
      protocol: 1,
      challengeId: invalidChallenge.challengeId,
      clientSignature: client.sign('wrong transcript'),
    },
  });
  expectStatus(invalidAuto, 401, 'auto connect invalid signature');

  const manualChallenge = await makeChallenge(hub, client);
  const manualTranscript = deviceCrypto.connectRequestTranscript(
    manualChallenge.hostIdentity,
    client.identity,
    manualChallenge.clientNonce,
    manualChallenge.hostNonce,
    manualChallenge.clientEphemeral.publicKeyB64,
    manualChallenge.hostEphemeral,
    'contract-desktop',
  );
  const created = await jsonRequest(hub.base, '/api/connect/requests', {
    body: {
      name: 'contract-desktop',
      challengeId: manualChallenge.challengeId,
      clientSignature: client.sign(manualTranscript),
    },
  });
  expectStatus(created, 201, 'identity-bound connect request');
  const pending = await request(hub.base, '/api/connect/requests');
  expectStatus(pending, 200, 'identity pending list');
  const entry = pending.json.requests.find((item) => item.id === created.json.requestId);
  check(Boolean(entry), 'identity request appears in pending list');
  assert.equal(entry.identity.fingerprint, client.identity.fingerprint);
  assert.equal(entry.canRemember, true);
  check(!pending.text.includes(created.json.requestSecret), 'pending list hides secret');

  const approved = await jsonRequest(
    hub.base,
    `/api/connect/requests/${created.json.requestId}/decision`,
    { body: { approve: true, remember: true } },
  );
  expectStatus(approved, 200, 'approve and remember device');
  const status = await request(hub.base, `/api/connect/requests/${created.json.requestId}`, {
    headers: { 'X-Connect-Secret': created.json.requestSecret },
  });
  expectStatus(status, 200, 'identity approved status');
  assert.equal(status.json.status, 'approved');
  assert.equal(status.json.remembered, true);
  assert.equal(status.json.hostIdentity.fingerprint, hostIdentity.json.fingerprint);
  assert.equal(deviceCrypto.verifySignature(
    hostIdentity.json,
    deviceCrypto.approvedTranscript(
      hostIdentity.json,
      client.identity,
      created.json.requestId,
      true,
      deviceCrypto.tokenHash(status.json.token),
      status.json.expiresAt,
    ),
    status.json.hostSignature,
  ), true, 'approved host signature');

  const trusted = await request(hub.base, '/api/trust/devices');
  expectStatus(trusted, 200, 'trusted device list');
  const record = trusted.json.find((item) => item.fingerprint === client.identity.fingerprint);
  check(Boolean(record), 'remembered device is stored');
  assert.equal(record.autoConnect, true);

  const disabledUpdate = await jsonRequest(
    hub.base,
    `/api/trust/devices/${client.identity.fingerprint}`,
    { body: { autoConnect: false } },
  );
  expectStatus(disabledUpdate, 200, 'disable auto connect');
  assert.equal(disabledUpdate.json.autoConnect, false);
  const disabledChallenge = await makeChallenge(hub, client);
  const disabledAuto = await jsonRequest(hub.base, '/api/connect/auto', {
    body: {
      protocol: 1,
      challengeId: disabledChallenge.challengeId,
      clientSignature: client.sign(disabledChallenge.proof),
    },
  });
  expectStatus(disabledAuto, 403, 'auto connect while disabled');
  assert.equal(disabledAuto.json.code, 'auto_connect_disabled');

  const enabledUpdate = await jsonRequest(
    hub.base,
    `/api/trust/devices/${client.identity.fingerprint}`,
    { body: { name: 'Contract PC', autoConnect: true } },
  );
  expectStatus(enabledUpdate, 200, 'enable auto connect');
  assert.equal(enabledUpdate.json.name, 'Contract PC');

  const settingsBefore = await request(hub.base, '/api/trust/settings');
  expectStatus(settingsBefore, 200, 'trust settings get');
  assert.equal(settingsBefore.json.autoConnectEnabled, true);
  const disabledGlobal = await jsonRequest(hub.base, '/api/trust/settings', {
    body: { enabled: false },
  });
  expectStatus(disabledGlobal, 200, 'disable global auto connect');
  assert.equal(disabledGlobal.json.autoConnectEnabled, false);
  const globalChallenge = await makeChallenge(hub, client);
  const globalDisabledAuto = await jsonRequest(hub.base, '/api/connect/auto', {
    body: {
      protocol: 1,
      challengeId: globalChallenge.challengeId,
      clientSignature: client.sign(globalChallenge.proof),
    },
  });
  expectStatus(globalDisabledAuto, 403, 'auto connect while globally disabled');
  assert.equal(globalDisabledAuto.json.code, 'auto_connect_disabled');
  const enabledGlobal = await jsonRequest(hub.base, '/api/trust/settings', {
    body: { enabled: true },
  });
  expectStatus(enabledGlobal, 200, 'enable global auto connect');
  assert.equal(enabledGlobal.json.autoConnectEnabled, true);

  const autoChallenge = await makeChallenge(hub, client);
  const autoResponse = await jsonRequest(hub.base, '/api/connect/auto', {
    body: {
      protocol: 1,
      challengeId: autoChallenge.challengeId,
      clientSignature: client.sign(autoChallenge.proof),
    },
  });
  expectStatus(autoResponse, 200, 'auto connect trusted device');
  assert.equal(autoResponse.json.protocol, 1);
  const resultTranscript = deviceCrypto.autoResultTranscript(
    hostIdentity.json,
    client.identity,
    autoChallenge.clientNonce,
    autoChallenge.hostNonce,
    autoChallenge.clientEphemeral.publicKeyB64,
    autoChallenge.hostEphemeral,
    autoResponse.json.nonce,
    autoResponse.json.ciphertext,
  );
  assert.equal(deviceCrypto.verifySignature(
    hostIdentity.json,
    resultTranscript,
    autoResponse.json.hostSignature,
  ), true, 'auto result host signature');
  const hostEphemeralRaw = deviceCrypto.decodeB64Exact(autoChallenge.hostEphemeral, 32);
  const shared = crypto.diffieHellman({
    privateKey: autoChallenge.clientEphemeral.privateKey,
    publicKey: deviceCrypto.x25519PublicKey(hostEphemeralRaw),
  });
  const key = deviceCrypto.deriveSessionKey(
    shared,
    hostIdentity.json,
    client.identity,
    autoChallenge.clientNonce,
    autoChallenge.hostNonce,
    autoChallenge.clientEphemeral.publicKeyB64,
    autoChallenge.hostEphemeral,
  );
  const decrypted = deviceCrypto.decryptSessionToken(
    key,
    autoChallenge.proof,
    autoResponse.json.ciphertext,
    autoResponse.json.nonce,
  );
  check(decrypted.expiresAt > Date.now(), 'auto token has future expiry');
  expectStatus(await request(hub.base, '/api/files', {
    headers: { Authorization: `Bearer ${decrypted.token}` },
  }), 200, 'auto token authorizes files');
  expectStatus(await jsonRequest(hub.base, '/api/connect/auto', {
    body: {
      protocol: 1,
      challengeId: autoChallenge.challengeId,
      clientSignature: client.sign(autoChallenge.proof),
    },
  }), 404, 'auto connect replay after success');

  const revokedSse = await sseClient(hub.base, decrypted.token);
  const forgotten = await request(
    hub.base,
    `/api/trust/devices/${client.identity.fingerprint}`,
    { method: 'DELETE' },
  );
  expectStatus(forgotten, 204, 'forget trusted device');
  expectStatus(await request(hub.base, '/api/files', {
    headers: { Authorization: `Bearer ${decrypted.token}` },
  }), 401, 'forget revokes device token');
  await revokedSse.waitForEnd(7000);
  revokedSse.close();
  const revokedChallenge = await makeChallenge(hub, client);
  const revokedAuto = await jsonRequest(hub.base, '/api/connect/auto', {
    body: {
      protocol: 1,
      challengeId: revokedChallenge.challengeId,
      clientSignature: client.sign(revokedChallenge.proof),
    },
  });
  expectStatus(revokedAuto, 403, 'forgotten device auto connect');
  assert.equal(revokedAuto.json.code, 'not_trusted');
  console.log(`DEVICE_AUTH_CONTRACT_OK ${label}`);
}

async function checkFolders(hub, headers) {
  const folderId = crypto.randomUUID();
  const name = '笔记 #1.txt';
  const pathA = `作业/语文/${name}`;
  const pathB = `作业/英语/${name}`;
  const query = (relativePath, more = {}) => new URLSearchParams({ name, relativePath, folderId, folderCount: '2', ...more });
  const post = (url, body = Buffer.alloc(0)) => request(hub.base, url, { method: 'POST', headers, body });
  for (const path of ['', name, `/${name}`, `../${name}`, `a//${name}`, `a/./${name}`, `a/../${name}`,
    `C:/${name}`, `\\\\server\\share/${name}`, `a\\b/${name}`, `a./${name}`, `aux.txt/${name}`, `COM¹/${name}`,
    `a:b/${name}`, `a\u202e/${name}`, `a\0b/${name}`, `${'a/'.repeat(17)}${name}`, `${'a'.repeat(201)}/${name}`, '作业/other']) {
    expectStatus(await post(`/api/upload?${query(path)}`), 400, 'invalid relative path');
  }
  for (const fields of [{folderId: 'bad'}, {folderCount: '2001'}, {folderCount: '0'}, {folderCount: '01'}]) {
    expectStatus(await post(`/api/upload?${query(pathA, fields)}`), 400, 'invalid folder metadata');
  }
  const id = crypto.randomUUID();
  const chunk = (offset, path = pathA) => `/api/upload/chunk?${query(path, { id, total: 6, offset })}`;
  expectStatus(await post(chunk(0), Buffer.from('abc')), 200, 'folder partial');
  expectStatus(await post(chunk(3, `../${name}`), Buffer.from('def')), 400, 'invalid resume');
  expectStatus(await post(chunk(3, pathB), Buffer.from('def')), 400, 'changed path on resume');
  expectStatus(await post(`/api/upload/chunk?name=${encodeURIComponent(name)}&id=${id}&total=6&offset=3`, Buffer.from('def')), 400, 'missing folder on resume');
  const rest = await post(chunk(3), Buffer.from('def'));
  expectStatus(rest, 201, 'folder resume');
  assert.equal(rest.json.file.relativePath, pathA);
  assert.equal(rest.json.file.folderCount, 2);
  expectStatus(await post(`/api/upload?${query(pathA)}`), 400, 'same path in one folder');
  expectStatus(await post(`/api/upload?${query(`其他/${name}`)}`), 400, 'different root in one folder');
  const next = await post(`/api/upload?${query(pathB)}`);
  expectStatus(next, 201, 'empty file in sibling directory');
  expectStatus(await post(`/api/upload?${query(`作业/其他/${name}`)}`), 400, 'folder count exceeded');
  const repeat = await post(`/api/upload?${query(pathA, {folderId: crypto.randomUUID(), folderCount: 1})}`, Buffer.from('xyz'));
  expectStatus(repeat, 201, 'same path in new folder');
  const collisionFolderId = crypto.randomUUID();
  const collisionQuery = (relativePath) => new URLSearchParams({
    name: relativePath.split('/').at(-1), relativePath, folderId: collisionFolderId, folderCount: '2',
  });
  const parentFile = await post(`/api/upload?${collisionQuery('结构/说明')}`, Buffer.from('parent'));
  expectStatus(parentFile, 201, 'file whose path is a future directory');
  const child = await post(`/api/upload?${collisionQuery('结构/说明/正文.txt')}`, Buffer.from('child'));
  expectStatus(child, 400, 'file and directory path collision');
  const reverseFolderId = crypto.randomUUID();
  const reverseQuery = (relativePath) => new URLSearchParams({
    name: relativePath.split('/').at(-1), relativePath, folderId: reverseFolderId, folderCount: '2',
  });
  const nested = await post(`/api/upload?${reverseQuery('结构/说明/正文.txt')}`, Buffer.from('child'));
  expectStatus(nested, 201, 'nested file');
  const parent = await post(`/api/upload?${reverseQuery('结构/说明')}`, Buffer.from('parent'));
  expectStatus(parent, 400, 'directory path collides with existing file');
  const ids = [id, next.json.id, repeat.json.id, parentFile.json.id, nested.json.id];
  const list = (await request(hub.base, '/api/files', { headers })).json;
  assert.equal(list.filter(file => file.folderId === folderId).length, 2);
  const folderArchive = await request(hub.base, `/api/files/batch?ids=${id},${next.json.id}`, { headers });
  expectStatus(folderArchive, 200, 'named folder ZIP');
  const encodedFolderName = /filename\*=UTF-8''([^;]+)/.exec(folderArchive.headers['content-disposition'])?.[1];
  assert.equal(decodeURIComponent(encodedFolderName || ''), '作业.zip', 'single-folder ZIP uses the folder name');
  const response = await request(hub.base, `/api/files/batch?ids=${ids.join(',')}`, { headers });
  expectStatus(response, 200, 'folder ZIP');
  assert.match(response.headers['content-disposition'], /filename="FileBridge-selected\.zip"/);
  const zip = await yauzl.fromBufferPromise(response.raw);
  const entries = [];
  for await (const entry of zip.eachEntry()) {
    const stream = await zip.openReadStreamPromise(entry);
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    entries.push([entry.fileName, Buffer.concat(chunks).toString()]);
  }
  assert.deepEqual(entries, [
    [pathA, 'abcdef'],
    [pathB, ''],
    ['作业/语文/笔记 #1 (1).txt', 'xyz'],
    ['结构/说明 (1)', 'parent'],
    ['结构/说明/正文.txt', 'child'],
  ]);
  for (const fileId of ids) expectStatus(await request(hub.base, `/api/files/${fileId}`, { method: 'DELETE', headers }), 204, 'remove folder fixture');
  console.log(`FOLDER_CONTRACT_OK ${hub.kind}`);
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
