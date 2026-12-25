/** Real Chromium render of the production file card with synthetic files. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { checkClipboardUI } from './clipboard-ui.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const edge = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const assets = await build({
  stdin: {
    contents: `
      import { useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import { FileListCard } from './src/components/FileListCard';
      import { SettingsPanel } from './src/components/SettingsPanel';
      import { BrowserInbox } from './src/components/BrowserInbox';
      import { ClipboardPanel } from './src/http/ClipboardPanel';
      import { ConnectApproval } from './src/http/ConnectApproval';
      import { ConnectPanel } from './src/http/ConnectPanel';
      import { RelayTransfer } from './src/features/relay/RelayTransfer';
      import { useDownloadController } from './src/features/downloads/useDownloadController';
      import { useUploadController } from './src/features/uploads/useUploadController';
      import { useFilesController } from './src/features/files/useFilesController';
      import { useFileListPreferences } from './src/features/files/useFileListPreferences';
      import { folderManifest } from './src/features/uploads/folderService';
      import './src/index.css';
      import './src/dashboard.css';
      if (location.pathname === '/clipboard') {
        // Advance just these two pollers explicitly, including during a held read.
        const polls = new Map();
        const interval = window.setInterval.bind(window);
        const clear = window.clearInterval.bind(window);
        window.setInterval = (fn, ms, ...args) => {
          if (![2000, 2500].includes(ms)) return interval(fn, ms, ...args);
          polls.set(-ms, fn);
          return -ms;
        };
        window.clearInterval = id => { if (!polls.delete(id)) clear(id); };
        window.tick = ms => polls.get(-ms)();
        window.pollScheduled = ms => polls.has(-ms);
        window.setHidden = hidden => {
          Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
          document.dispatchEvent(new Event('visibilitychange'));
        };
      }
      const fixtureCreatedAt = [Date.UTC(2026, 11, 13, 6, 32, 8), Date.UTC(2026, 11, 12, 6, 30, 1)];
      const files = ['Poker-Phigros-Full-Deck-long-file-name.zip', '屏幕截图 2026-11-28 134155 very-long-filename.png']
        .map((name, id) => ({ id: '00000000-0000-4000-8000-00000000000' + (id + 1), name, size: 13800, sha256: 'a'.repeat(64), mime: '', createdAt: fixtureCreatedAt[id] }));
      const noop = () => {};
      function Fixture() {
        const [selected, select] = useState(new Set());
        const [online, setOnline] = useState(true);
        const [pending, setPending] = useState([]);
        const folders = useFilesController({ token: 'test-token', sessionReady: true });
        const uploader = useUploadController({ token: 'test-token', onError: message => { window.uploadError = message; },
          onRefreshList: () => folders.refresh(), onUnauthorized: noop });
        const folderDemo = location.pathname === '/folder';
        const visible = folderDemo ? folders.files : files;
        const ids = folderDemo ? folders.selectedIds : selected;
        const desktop = new URLSearchParams(location.search).has('desktop');
        const { saveSelected } = useDownloadController({ desktop, nativePeerBatch: false, token: 'test-token', onToast: noop });
        window.setFixtureOnline = setOnline;
        const [session, setSession] = useState('fixture-a');
        window.changeSession = setSession;
        const { showHashes, setShowHashes } = useFileListPreferences();
        window.setShowHashes = setShowHashes;
        if (location.pathname === '/clipboard') {
          return <main style={{margin: '12px'}}>
            <ClipboardPanel key={session} token={session} desktop={desktop} online={online} publicPaused={false} />
          </main>;
        }
        if (location.pathname === '/settings') {
          return <main style={{maxWidth: 'min(700px, calc(100% - 32px))', margin: '20px auto'}}>
            <SettingsPanel onClose={noop} showHashes={showHashes} onShowHashesChange={setShowHashes} />
          </main>;
        }
        if (location.pathname === '/approval') {
          const request = {
            id: 'req-fixture', name: 'Office PC', ip: '192.168.2.9',
            createdAt: Date.now(), expiresAt: Date.now() + 60_000,
            canRemember: true,
            identity: { version: 1, algorithm: 'ed25519', publicKey: 'fixture', fingerprint: '0123456789abcdef'.repeat(4) },
          };
          return <main style={{maxWidth: '700px', margin: '20px auto'}}>
            <ConnectApproval request={request} busy={false} onDecision={(approve, remember) => { window.lastDecision = [approve, remember]; }} />
          </main>;
        }
        if (location.pathname === '/connect') {
          return <main style={{maxWidth: '620px', margin: '20px auto'}}>
            <article className="card connection-card"><ConnectPanel onConnected={noop} /></article>
          </main>;
        }
        if (location.pathname === '/relay') {
          return <main style={{maxWidth: '760px', margin: '20px auto'}}><RelayTransfer /></main>;
        }
        return <main style={{maxWidth: 'min(700px, calc(100% - 32px))', margin: '20px auto'}}>
          {online && !desktop && <BrowserInbox token="test-token" download={saveSelected} />}
          <FileListCard files={visible} fileRows={visible.map((item) => ({ key: item.id, item, leaving: false }))}
            selectedIds={ids} allSelected={ids.size > 0 && ids.size === visible.length} online={online}
            desktop={desktop} inboxToken="test-token" nativePeerBatch={false} needsPicker={!desktop} pendingFiles={pending} refreshSpinning={false}
            folderEnabled={'webkitdirectory' in HTMLInputElement.prototype} uploading={uploader.upload?.status === 'uploading'}
            onToggleFolder={folders.toggleFolder} onSelectFolder={files => { folderManifest(files); setPending(files); }}
            error='' savingId={null} batchSaving={false} batchDeleting={false} savedPaths={{}} showHashes={showHashes}
            onSelectFiles={noop} onUploadPending={() => { uploader.startUpload(pending); setPending([]); }} onClearPending={() => setPending([])}
            onSaveSelected={() => saveSelected(visible.filter(file => ids.has(file.id)))}
            onDeleteSelected={noop} onToggleAll={() => select(selected.size === files.length ? new Set() : new Set(files.map(file => file.id)))}
            onRefresh={noop} onOpenDownloadDir={noop} onToggleSelected={(id) => select((prev) =>
              prev.has(id) ? new Set([...prev].filter((value) => value !== id)) : new Set([...prev, id]))}
            onSaveFile={noop} onOpenPath={noop} onDeleteFile={noop} downloadUrl={(file) => '/fixture/' + file.id}
            onBrowserDownload={(file) => { window.lastRequestedDownload = file.id; }} />
        </main>;
      }
      createRoot(document.getElementById('root')).render(<Fixture />);`,
    loader: 'tsx', resolveDir: root,
  },
  plugins: [{ name: 'fixture-api-origin', setup(build) {
    build.onResolve({ filter: /platform\/tauri$/ }, () => ({ path: 'tauri', namespace: 'native-fixture' }));
    build.onLoad({ filter: /.*/, namespace: 'native-fixture' }, () => ({ contents: `
      const trusted = [{
        version: 1, fingerprint: '0123456789abcdef'.repeat(4), publicKey: 'fixture-public-key',
        name: 'Office PC', pairedAt: Date.now() - 86_400_000, lastConnectedAt: null,
        autoConnect: true, permissions: ['files'],
      }];
      let autoConnectEnabled = true;
      window.trustUpdates = [];
      window.autoConnectUpdates = [];
      export const tauri = {
      clipboardReadText: async () => window.readNative ? window.readNative() : null,
      clipboardWriteText: async value => { window.nativeText = value; },
      getDownloadDir: async () => 'C:\\\\Users\\\\fixture\\\\Downloads\\\\Filebridge-Lan',
      defaultDownloadDir: async () => 'C:\\\\Users\\\\fixture\\\\Downloads',
      setDownloadDir: async value => value,
      pickDownloadDir: async current => current || null,
      openDownloadDir: async () => {},
      openExternal: async () => {},
      listTrustedDevices: async () => trusted,
      getAutoConnectEnabled: async () => autoConnectEnabled,
      setAutoConnectEnabled: async enabled => {
        autoConnectEnabled = enabled;
        window.autoConnectUpdates.push(enabled);
        return enabled;
      },
      updateTrustedDevice: async (fingerprint, patch) => {
        const item = trusted.find(device => device.fingerprint === fingerprint);
        Object.assign(item, patch);
        window.trustUpdates.push({ fingerprint, ...patch });
        return { ...item };
      },
      forgetTrustedDevice: async fingerprint => {
        const index = trusted.findIndex(device => device.fingerprint === fingerprint);
        if (index >= 0) trusted.splice(index, 1);
        return index >= 0;
      },
    };` }));
    build.onResolve({ filter: /platform\/runtime$/ }, () => ({ path: 'runtime', namespace: 'fixture' }));
    build.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const API_BASE = ""; export const isTauriHost = () => new URLSearchParams(location.search).has("tauri"); export const isIosDevice = () => false;' }));
  }}],
  jsx: 'automatic', bundle: true, outdir: 'out', write: false,
  loader: { '.woff2': 'dataurl', '.svg': 'dataurl', '.png': 'dataurl' },
});
const batchRequests = [];
const singleRequests = [];
const sentOffers = [];
const sentTexts = [];
const sharedText = { enabled: true, text: '来自电脑\n<test>', hash: 'fixture', source: 'desktop', revision: 1, updatedAt: Date.now() };
const clipboardHistory = [
  {
    id: 'history-phone', text: '手机历史内容', hash: 'history-phone-hash', source: 'phone',
    sourceDevice: { id: 'session:浏览器 9F2A', name: '浏览器 9F2A', kind: 'browser' },
    firstSeenAt: Date.now() - 5_000, lastSeenAt: Date.now() - 2_000,
  },
  {
    id: 'history-local', text: '电脑历史内容', hash: 'history-local-hash', source: 'desktop',
    sourceDevice: { id: 'local', name: 'Fixture PC', kind: 'local' },
    firstSeenAt: Date.now() - 20_000, lastSeenAt: Date.now() - 10_000,
  },
];
const toggles = [];
const fixtureIds = [1, 2].map(n => `00000000-0000-4000-8000-00000000000${n}`);
const fixtureFiles = fixtureIds.map((id, i) => ({ id, name: i === 0 ? `${'长文件名'.repeat(28)}.txt` : 'second.txt', size: 20 }));
const firstOffer = { id: 'batch', fileCount: 2, files: fixtureFiles };
const secondOffer = { id: 'single', fileCount: 1, files: [fixtureFiles[1]] };
let offers = [firstOffer, secondOffer];
const uploaded = [];
let folderUploadCount = 0;
const folderUploadBase = Date.UTC(2026, 11, 13, 5, 0, 0);
const server = http.createServer((req, res) => {
  const asset = assets.outputFiles.find((file) => req.url === '/' + path.basename(file.path));
  const json = (body) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(body)); };
  if (asset) {
    res.setHeader('Content-Type', req.url.endsWith('.css') ? 'text/css' : 'text/javascript');
    res.end(asset.contents);
  } else if (req.url === '/api/clipboard/history') {
    if (req.method === 'DELETE') clipboardHistory.length = 0;
    json({ items: clipboardHistory, maxItems: 50, maxTotalBytes: 4 * 1024 * 1024 });
  } else if (req.url === '/api/clipboard' || req.url === '/api/clipboard/enabled') {
    if (req.method === 'POST') {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        const data = JSON.parse(body);
        if (req.url.endsWith('/enabled')) {
          toggles.push(data.enabled);
          sharedText.enabled = data.enabled;
          sharedText.text = null;
          sharedText.hash = null;
          if (!data.enabled) clipboardHistory.length = 0;
        } else {
          sentTexts.push(data);
          sharedText.text = data.text;
          sharedText.hash = createHash('sha256').update(data.text).digest('hex');
          sharedText.source = req.headers.authorization === 'Bearer fixture-c' ? 'desktop' : 'phone';
          const source = sharedText.source;
          const device = source === 'desktop'
            ? { id: 'local', name: 'Fixture PC', kind: 'local' }
            : { id: 'session:浏览器 9F2A', name: '浏览器 9F2A', kind: 'browser' };
          const existingIndex = clipboardHistory.findIndex((item) => item.hash === sharedText.hash);
          if (existingIndex >= 0) clipboardHistory.splice(existingIndex, 1);
          clipboardHistory.unshift({
            id: `history-${sharedText.revision}`, text: data.text, hash: sharedText.hash, source,
            sourceDevice: device, firstSeenAt: Date.now(), lastSeenAt: Date.now(),
          });
        }
        sharedText.revision++;
        json(sharedText);
      });
    } else {
      if (req.method === 'DELETE') {
        sharedText.text = null;
        sharedText.hash = null;
        sharedText.revision++;
      }
      json(sharedText);
    }
  } else if (req.url.startsWith('/api/upload/chunk?')) {
    const params = new URL(req.url, 'http://localhost').searchParams;
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const data = Buffer.concat(chunks);
      const file = { name: params.get('name'), id: params.get('id'), size: data.length,
        sha256: createHash('sha256').update(data).digest('hex'), createdAt: folderUploadBase + folderUploadCount++ * 1000,
        relativePath: params.get('relativePath'), folderId: params.get('folderId'), folderCount: Number(params.get('folderCount')) };
      uploaded.push(file);
      res.statusCode = 201;
      json({ complete: true, offset: file.size, file });
    });
  } else if (req.url === '/api/files') {
    json(uploaded);
  } else if (req.url.startsWith('/api/files/batch?')) {
    batchRequests.push(req.url);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="FileBridge-selected.zip"');
    res.end('fixture archive'); // Real archive extraction is covered by the Hub contract.
  } else if (req.url.startsWith(`/api/files/${fixtureIds[1]}?`)) {
    singleRequests.push(req.url);
    res.setHeader('Content-Disposition', 'attachment; filename="second.txt"');
    res.end('single fixture');
  } else if (req.url === '/api/inbox/poll' && req.method === 'POST') {
    json({ label: '浏览器 ABCD1234', offers });
  } else if (req.url === '/api/inbox/recipients') {
    json([{ id: 'phone', label: '浏览器 ABCD1234' }]);
  } else if (req.url === '/api/inbox/offers' && req.method === 'POST') {
    let text = '';
    req.on('data', (chunk) => { text += chunk; });
    req.on('end', () => { sentOffers.push(JSON.parse(text)); json({ id: 'batch' }); });
  } else if (req.url.startsWith('/api/inbox/offers/') && req.method === 'DELETE') {
    offers = offers.filter(({ id }) => req.url !== `/api/inbox/offers/${id}`);
    json({});
  } else if (req.url.startsWith('/fixture/')) {
    const name = req.url === '/fixture/0' ? 'first.txt' : 'second.txt';
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.end(req.url);
  } else {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/stdin.css"><div id="root"></div><script src="/stdin.js"></script>');
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'filebridge-selection-'));
const browser = spawn(edge, ['--headless=new', '--remote-debugging-port=0', '--no-first-run',
  '--disable-background-networking', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore', windowsHide: true });
const browserExit = new Promise((resolve) => {
  browser.once('exit', resolve);
  browser.once('error', resolve);
});
let ws;
let send;
async function waitFor(read) {
  for (let i = 0; i < 100; i++) {
    try { const result = await read(); if (result) return result; } catch {}
    await sleep(100);
  }
  throw new Error('测试浏览器或页面未就绪');
}
try {
  const port = await waitFor(async () => (await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0].trim());
  const target = await waitFor(async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((item) => item.type === 'page'));
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let sequence = 0;
  const pending = new Map();
  ws.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(new Error(message.error.message));
    else request.resolve(message.result);
  };
  send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const tap = async (selector) => {
    const { x, y } = await evaluate(`(() => {
      const rect = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  for (const width of [320, 390, 844, 900, 1440]) {
    const desktop = width >= 900;
    const saveButton = `.card-actions [aria-label^="${desktop ? '保存' : '下载'}所选"]`;
    await send('Emulation.setDeviceMetricsOverride', { width, height: width === 844 ? 390 : 844, deviceScaleFactor: 1, mobile: width <= 844 });
    await send('Emulation.setTouchEmulationEnabled', { enabled: width <= 844 });
    await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/${desktop ? '?desktop' : ''}` });
    await waitFor(() => evaluate('!!document.querySelector(".files-card [aria-label=全选]")'));
    assert.equal(await evaluate(`document.querySelector('input[webkitdirectory]').webkitdirectory && document.querySelector('[aria-label=上传文件夹]').getBoundingClientRect().right <= document.querySelector('.files-card').getBoundingClientRect().right`), true);
    const metadata = await evaluate(`(() => {
      const times = [...document.querySelectorAll('.file-main time')];
      return {
        iso: times.map(time => time.dateTime),
        visible: times.every(time => time.getClientRects().length > 0 && time.getBoundingClientRect().width > 0),
        hiddenHashes: document.querySelectorAll('.file-hash').length === 0,
        fits: [...document.querySelectorAll('.file-main')].every(main => main.scrollWidth <= main.clientWidth + 1),
      };
    })()`);
    assert.deepEqual(metadata.iso.sort(), ['2026-12-12T06:30:01.000Z', '2026-12-13T06:32:08.000Z']);
    assert.ok(metadata.visible && metadata.hiddenHashes && metadata.fits, `${width}: upload time or compact metadata`);
    if (width === 320 && process.env.FILEBRIDGE_NARROW_SHOT) {
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      await fs.writeFile(process.env.FILEBRIDGE_NARROW_SHOT, Buffer.from(shot.data, 'base64'), { flag: 'wx' });
    }
    if (width === 320 || width === 390 || width === 900 || width === 1440) {
      await evaluate('window.setShowHashes(true)');
      await waitFor(() => evaluate('document.querySelectorAll(".file-hash").length === 2'));
      assert.equal(await evaluate(`document.querySelector('.file-hash').title.startsWith('SHA-256: ') && document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.file-main')].every(main => main.scrollWidth <= main.clientWidth + 1)`), true, `${width}: opt-in hash layout`);
      if (width === 390 && process.env.FILEBRIDGE_HASH_SHOT) {
        await sleep(200);
        const shot = await send('Page.captureScreenshot', { format: 'png' });
        await fs.writeFile(process.env.FILEBRIDGE_HASH_SHOT, Buffer.from(shot.data, 'base64'), { flag: 'wx' });
      }
      if (width === 1440 && process.env.FILEBRIDGE_HASH_DESKTOP_SHOT) {
        await sleep(200);
        const shot = await send('Page.captureScreenshot', { format: 'png' });
        await fs.writeFile(process.env.FILEBRIDGE_HASH_DESKTOP_SHOT, Buffer.from(shot.data, 'base64'), { flag: 'wx' });
      }
      await evaluate('window.setShowHashes(false)');
      await waitFor(() => evaluate('document.querySelectorAll(".file-hash").length === 0'));
      console.log(`FILE_METADATA_OK width=${width} time visible, hashes opt-in`);
    }
    if (width === 1440) {
      const point = await evaluate(`(() => {
        const rect = document.querySelector('.file-main').getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      })()`);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
      await waitFor(() => evaluate('!!document.querySelector(".file-preview-popover")'));
      assert.equal(await evaluate(`document.querySelector('.file-preview-popover').textContent.includes('Poker-Phigros-Full-Deck-long-file-name.zip')`), true);
      assert.equal(await evaluate(`document.querySelector('.file-preview-hash dd').textContent.length === 64`), true);
      assert.equal(await evaluate(`document.querySelector('.file-preview-popover').getBoundingClientRect().right <= innerWidth`), true);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });
      await waitFor(() => evaluate('!document.querySelector(".file-preview-popover")'));
      console.log('FILE_PREVIEW_OK hover metadata and full SHA-256');
    }
    await click('.files-card [aria-label=全选]');
    const result = await evaluate(`(() => {
      const box = (selector) => document.querySelector(selector).getBoundingClientRect();
      const title = document.querySelector('.files-card-title h2');
      return {
        titleHeight: title.getBoundingClientRect().height,
        lineHeight: parseFloat(getComputedStyle(title).lineHeight),
        cardRight: box('.files-card').right,
        toolbarRight: box('.files-card .card-actions').right,
        titleBottom: title.getBoundingClientRect().bottom,
        toolbarTop: box('.files-card .card-actions').top,
        batchRight: box('.card-actions .btn-danger').right,
        batchHeight: box('.card-actions .btn-danger').height,
        upload: !!document.querySelector('.card-actions [aria-label="选择文件上传"]'),
        folder: !!document.querySelector('.card-actions [aria-label="打开下载文件夹"]'),
        overflow: document.documentElement.scrollWidth > innerWidth,
      };
    })()`);
    assert.ok(result.titleHeight <= result.lineHeight + 1, `${width}: wrapped title`);
    assert.ok(!result.overflow && result.toolbarRight <= result.cardRight && result.batchRight <= result.cardRight, `${width}: overflow`);
    assert.ok(result.toolbarTop < result.titleBottom && !result.upload && !result.folder, `${width}: actions did not replace upload/folder in place`);
    if (width <= 844) assert.ok(result.batchHeight >= 44, `${width}: small target`);
    if (!desktop) {
      await waitFor(() => evaluate('!!document.querySelector(".inbox-offer")'));
      assert.equal(await evaluate(`(() => {
        const panel = document.querySelector('.inbox-panel');
        return panel.scrollWidth <= panel.clientWidth && [...panel.querySelectorAll('button')].every(button =>
          button.getBoundingClientRect().height >= 44 && button.getBoundingClientRect().right <= panel.getBoundingClientRect().right);
      })()`), true, `${width}: inbox layout or touch target`);
    }
    if (width === 390 && process.env.FILEBRIDGE_SELECTION_SCREENSHOT) {
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      await fs.writeFile(process.env.FILEBRIDGE_SELECTION_SCREENSHOT, Buffer.from(shot.data, 'base64'), { flag: 'wx' });
    }
    if (width === 390) {
      const downloadPath = path.join(profile, 'test-downloads');
      await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath });
      assert.equal(batchRequests.length + singleRequests.length, 0, 'receiving an offer never starts a download');
      await tap(saveButton);
      assert.equal(await waitFor(() => fs.readFile(path.join(downloadPath, 'FileBridge-selected.zip'), 'utf8')), 'fixture archive');
      assert.equal(batchRequests.length, 1);
      assert.deepEqual(new URL(batchRequests[0], 'http://localhost').searchParams.get('ids').split(','), [1, 2].map(n => `00000000-0000-4000-8000-00000000000${n}`));
      console.log('SELECTION_DOWNLOAD_OK one tap, one download, both IDs');
      await tap('.inbox-offer .btn-primary');
      await waitFor(() => batchRequests.length === 2);
      assert.deepEqual(new URL(batchRequests[1], 'http://localhost').searchParams.get('ids').split(','), fixtureIds);
      await tap('.inbox-offer .btn-ghost');
      await waitFor(() => evaluate('document.querySelector(".inbox-offer .btn-primary")?.textContent.includes("下载文件")'));
      await tap('.inbox-offer .btn-primary');
      assert.equal(await waitFor(() => fs.readFile(path.join(downloadPath, 'second.txt'), 'utf8')), 'single fixture');
      assert.equal(singleRequests.length, 1);
      assert.equal(batchRequests.length, 2);
      offers = [firstOffer, secondOffer];
      console.log('INBOX_DOWNLOAD_OK one tap per offer, ZIP and original file');
    }
    if (width === 1440) {
      await click('.inbox-send-menu > button');
      await waitFor(() => evaluate('document.querySelector(".inbox-send-popover select")?.options.length === 2'));
      assert.equal(await evaluate('document.querySelector(".inbox-send-popover .btn-primary").disabled'), true);
      await evaluate(`(() => {
        const select = document.querySelector('.inbox-send-popover select');
        select.value = 'phone';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await click('.inbox-send-popover .btn-primary');
      await waitFor(() => evaluate('document.querySelector(".inbox-send-popover .inbox-response")?.textContent.includes("已向")'));
      assert.deepEqual(sentOffers, [{ recipientId: 'phone', fileIds: fixtureIds }]);
      console.log('INBOX_SEND_OK explicit recipient and selected files');
    }
    await evaluate('window.setFixtureOnline(false)');
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(saveButton)}).disabled && document.querySelector('.card-actions .btn-danger').disabled`), true);
    await evaluate('window.setFixtureOnline(true)');
    await click('.files-card [aria-label=取消全选]');
    assert.equal(await evaluate(`!!document.querySelector('.card-actions [aria-label="选择文件上传"]')`), true);
    assert.equal(await evaluate(`!!document.querySelector('.card-actions [aria-label="打开下载文件夹"]')`), desktop);
    console.log(`SELECTION_UI_OK width=${width}`);
  }
  const folder = path.join(profile, '项目资料');
  for (const sub of ['图纸', '样本']) {
    await fs.mkdir(path.join(folder, sub), { recursive: true });
    await fs.writeFile(path.join(folder, sub, '说明.txt'), sub);
  }
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/folder?desktop` });
  await waitFor(() => evaluate(`location.pathname === '/folder' && !!document.querySelector('input[webkitdirectory]')`));
  const { root: doc } = await send('DOM.getDocument');
  const { nodeId } = await send('DOM.querySelector', { nodeId: doc.nodeId, selector: 'input[webkitdirectory]' });
  await send('DOM.setFileInputFiles', { nodeId, files: [folder] });
  await waitFor(() => evaluate(`document.querySelector('.folder-summary')?.textContent.includes('项目资料')`));
  assert.equal(uploaded.length, 0, 'picking a folder must not send any data');
  await click('.pending-actions .btn-primary');
  await waitFor(() => evaluate(`document.querySelectorAll('.folder-parent').length === 2`));
  assert.equal(await evaluate(`[...document.querySelectorAll('.folder-member')].every(row => row.hidden)`), true, 'folder files start collapsed');
  assert.equal(await evaluate(`document.querySelector('.folder-group-toggle').getAttribute('aria-expanded')`), 'false');
  await click('.folder-group-toggle');
  await waitFor(() => evaluate(`document.querySelector('.folder-group-toggle').getAttribute('aria-expanded') === 'true'`));
  assert.equal(await evaluate(`[...document.querySelectorAll('.folder-member')].every(row => !row.hidden)`), true, 'folder files expand in place');
  assert.deepEqual(uploaded.map(f => f.relativePath).sort(), ['项目资料/图纸/说明.txt', '项目资料/样本/说明.txt']);
  assert.ok(uploaded[0].folderId && uploaded[0].folderId === uploaded[1].folderId && uploaded[0].folderCount === 2);
  assert.notEqual(uploaded[0].sha256, uploaded[1].sha256);
  const folderIso = new Date(Math.max(...uploaded.map(file => file.createdAt))).toISOString();
  assert.equal(await evaluate(`document.querySelector('.folder-group time')?.dateTime`), folderIso, 'folder group uses latest member upload time');
  assert.equal(await evaluate(`document.querySelectorAll('.folder-member time').length`), 0, 'folder members do not repeat upload time');
  assert.equal(await evaluate(`document.querySelectorAll('.file-hash').length`), 0, 'folder hashes hidden by default');
  for (const width of [320, 390, 900, 1440]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 680, deviceScaleFactor: 1, mobile: width < 900 });
    assert.ok(await evaluate(`document.documentElement.scrollWidth <= innerWidth && document.querySelector('.folder-group').scrollWidth <= document.querySelector('.folder-group').clientWidth`), `${width}: folder overflow`);
    const minFolderControl = width < 900 ? 44 : 32;
    assert.ok(await evaluate(`document.querySelector('.folder-group-toggle').getBoundingClientRect().height >= ${minFolderControl} && document.querySelector('.folder-group-select').getBoundingClientRect().height >= ${minFolderControl}`), `${width}: folder controls too small`);
    const folderMeta = await evaluate(`(() => {
      const group = document.querySelector('.folder-group');
      const toggle = group.querySelector('.folder-group-toggle');
      const time = group.querySelector('time');
      return {
        visible: !!time && time.getClientRects().length > 0 && time.getBoundingClientRect().width > 0,
        fits: !!time && time.getBoundingClientRect().right <= toggle.getBoundingClientRect().right + 1,
      };
    })()`);
    assert.ok(folderMeta.visible && folderMeta.fits, `${width}: top-level folder time`);
    if (process.env.FILEBRIDGE_FOLDER_SHOT && [390, 1440].includes(width)) {
      await sleep(350);
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      await fs.writeFile(`${process.env.FILEBRIDGE_FOLDER_SHOT}-${width}.png`, Buffer.from(shot.data, 'base64'), { flag: 'wx' });
    }
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 680, deviceScaleFactor: 1, mobile: true });
  await evaluate('window.setShowHashes(true)');
  await waitFor(() => evaluate('document.querySelectorAll(".folder-member .file-hash").length === 2'));
  assert.equal(await evaluate(`document.querySelectorAll('.folder-group .file-hash').length === 0 && document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.folder-member .file-main')].every(main => main.scrollWidth <= main.clientWidth + 1)`), true, 'folder hashes opt-in without overflow');
  await evaluate('window.setShowHashes(false)');
  await waitFor(() => evaluate('document.querySelectorAll(".file-hash").length === 0'));
  console.log('FOLDER_METADATA_OK one top-level time, member hashes opt-in');
  await click('.folder-group-select');
  await waitFor(() => evaluate(`document.querySelectorAll('.file-select:checked').length === 2`));
  await click('.folder-group-toggle');
  assert.equal(await evaluate(`[...document.querySelectorAll('.folder-member')].every(row => row.hidden)`), true);
  assert.equal(await evaluate(`document.querySelectorAll('.file-select:checked').length`), 2, 'collapsing must not change selection');
  await click('.folder-group-toggle');
  await click('.folder-group-select');
  await waitFor(() => evaluate(`document.querySelectorAll('.file-select:checked').length === 0`));
  console.log('FOLDER_PICKER_OK directory, confirmation, collapse, expansion, group selection');
  await checkClipboardUI({ send, evaluate, click, waitFor, sentTexts, sharedText, toggles, port: server.address().port });
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/settings` });
  await waitFor(() => evaluate('!!document.querySelector("#show-file-hashes")'));
  assert.equal(await evaluate('document.querySelector("#show-file-hashes").checked'), false, 'hash display is opt-in');
  assert.equal(await evaluate('document.querySelector(".settings-choice").getBoundingClientRect().height >= 44'), true, 'setting touch target');
  await click('#show-file-hashes');
  await waitFor(() => evaluate('document.querySelector("#show-file-hashes").checked && localStorage.getItem("filebridge_show_file_hashes") === "true"'));
  if (process.env.FILEBRIDGE_SETTINGS_SHOT) {
    await sleep(300);
    let shot = await send('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(`${process.env.FILEBRIDGE_SETTINGS_SHOT}-390.png`, Buffer.from(shot.data, 'base64'), { flag: 'wx' });
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  if (process.env.FILEBRIDGE_SETTINGS_SHOT) {
    await sleep(200);
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(`${process.env.FILEBRIDGE_SETTINGS_SHOT}-1440.png`, Buffer.from(shot.data, 'base64'), { flag: 'wx' });
  }
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
  await waitFor(() => evaluate('document.querySelectorAll(".file-hash").length === 2'));
  console.log('FILE_HASH_PREFERENCE_OK hidden by default, persisted opt-in');

  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 780, deviceScaleFactor: 1, mobile: true });
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/approval?tauri` });
  await waitFor(() => evaluate('!!document.querySelector(".approval-remember input")'));
  assert.equal(await evaluate('document.querySelector(".approval-remember input").checked'), false, 'remember device is opt-in');
  assert.ok(await evaluate('document.querySelector(".approval-card").scrollWidth <= document.querySelector(".approval-card").clientWidth'), 'approval modal fits 390px');
  await click('.approval-remember input');
  await click('.approval-actions .btn-primary');
  assert.deepEqual(await evaluate('window.lastDecision'), [true, true], 'approval passes explicit remember choice');
  console.log('APPROVAL_REMEMBER_UI_OK opt-in checkbox and explicit host decision');

  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/settings?tauri` });
  await waitFor(() => evaluate('!!document.querySelector(".trusted-row")'));
  assert.equal(await evaluate('document.querySelector(".trusted-main strong").textContent'), 'Office PC');
  assert.equal(await evaluate('document.querySelector("#auto-connect-enabled").checked'), true);
  await click('#auto-connect-enabled');
  await waitFor(() => evaluate('window.autoConnectUpdates[0] === false'));
  assert.equal(await evaluate('document.querySelector(".trusted-toggle input").checked'), true);
  await click('.trusted-toggle input');
  await waitFor(() => evaluate('window.trustUpdates.some(item => item.autoConnect === false)'));
  for (const width of [390, 1440]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 780, deviceScaleFactor: 1, mobile: width < 900 });
    assert.ok(await evaluate(`(() => {
      const row = document.querySelector('.trusted-row');
      const card = row.closest('.settings-section');
      return document.documentElement.scrollWidth <= innerWidth
        && row.scrollWidth <= row.clientWidth + 1
        && [...row.querySelectorAll('button, input')].every(item => item.getBoundingClientRect().right <= card.getBoundingClientRect().right + 1);
    })()`), `${width}: trusted settings layout`);
  }
  await evaluate(`[...document.querySelectorAll('.trusted-actions button')].find(button => button.textContent.trim() === '重命名').click()`);
  await waitFor(() => evaluate(`!!document.querySelector('.app-dialog input')`));
  assert.equal(await evaluate(`document.querySelector('.app-dialog').textContent.includes('tauri.localhost')`), false);
  await evaluate(`(() => {
    const input = document.querySelector('.app-dialog input');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'Studio PC');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await click('.app-dialog-primary');
  await waitFor(() => evaluate(`window.trustUpdates.some(item => item.name === 'Studio PC')`));
  await evaluate(`[...document.querySelectorAll('.trusted-actions button')].find(button => button.textContent.trim() === '忘记').click()`);
  await waitFor(() => evaluate(`!!document.querySelector('.app-dialog-primary')`));
  assert.equal(await evaluate(`document.querySelector('.app-dialog').textContent.includes('tauri.localhost')`), false);
  await click('.app-dialog-primary');
  await waitFor(() => evaluate(`document.querySelectorAll('.trusted-row').length === 0`));
  console.log('TRUSTED_DEVICES_UI_OK list, auto-connect toggle, responsive layout');

  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/connect` });
  await waitFor(() => evaluate(`!!document.querySelector('.connect-request-panel')`));
  assert.equal(await evaluate(`document.querySelector('.connect-request-copy h3').textContent`), '请求主机允许连接');
  for (const width of [390, 1440]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 780, deviceScaleFactor: 1, mobile: width < 900 });
    assert.ok(await evaluate(`document.documentElement.scrollWidth <= innerWidth && document.querySelector('.connect-request-panel').scrollWidth <= document.querySelector('.connect-request-panel').clientWidth + 1`), `${width}: connect panel layout`);
  }
  console.log('CONNECT_PANEL_UI_OK workbench layout and responsive copy');

  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/relay` });
  await waitFor(() => evaluate(`!!document.querySelector('.relay-panel')`));
  assert.equal(await evaluate(`!!document.querySelector('.relay-warning') || !!document.querySelector('.relay-step-index')`), false, 'relay UI dropped redundant warning cards and step chrome');
  for (const width of [390, 1440]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 780, deviceScaleFactor: 1, mobile: width < 900 });
    assert.ok(await evaluate(`document.documentElement.scrollWidth <= innerWidth && document.querySelector('.relay-panel').scrollWidth <= document.querySelector('.relay-panel').clientWidth + 1`), `${width}: relay layout`);
  }
  console.log('RELAY_UI_OK minimal steps and responsive layout');
} finally {
  if (send) {
    await Promise.race([send('Browser.close').catch(() => {}), sleep(1000)]);
  }
  ws?.close();
  server.closeAllConnections();
  server.close();
  await Promise.race([browserExit, sleep(1500)]);
  // Only remove the unique test profile we created, never the temp root or a user profile.
  const resolved = await fs.realpath(profile);
  const temp = await fs.realpath(os.tmpdir());
  if (path.dirname(resolved) === temp && path.basename(resolved).startsWith('filebridge-selection-')) {
    await fs.rm(resolved, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
  }
}
