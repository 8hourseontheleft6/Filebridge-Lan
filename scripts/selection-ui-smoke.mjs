/** Real Chromium render of the production file card with synthetic files. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));
const edge = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const assets = await build({
  stdin: {
    contents: `
      import { useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import { FileListCard } from './src/components/FileListCard';
      import { useDownloadController } from './src/features/downloads/useDownloadController';
      import './src/index.css';
      import './src/dashboard.css';
      const files = ['Poker-Phigros-Full-Deck-long-file-name.zip', '屏幕截图 2026-11-28 134155 very-long-filename.png']
        .map((name, id) => ({ id: '00000000-0000-4000-8000-00000000000' + (id + 1), name, size: 13800, sha256: 'a'.repeat(64), mime: '', createdAt: 0 }));
      const noop = () => {};
      function Fixture() {
        const [selected, select] = useState(new Set());
        const [online, setOnline] = useState(true);
        const desktop = new URLSearchParams(location.search).has('desktop');
        const { saveSelected } = useDownloadController({ desktop, nativePeerBatch: false, token: 'test-token', onToast: noop });
        window.setFixtureOnline = setOnline;
        return <main style={{maxWidth: 'min(700px, calc(100% - 32px))', margin: '20px auto'}}>
          <FileListCard files={files} fileRows={files.map((item) => ({ key: item.id, item, leaving: false }))}
            selectedIds={selected} allSelected={selected.size === files.length} online={online}
            desktop={desktop} nativePeerBatch={false} needsPicker={!desktop} pendingFiles={[]} refreshSpinning={false}
            error='' savingId={null} batchSaving={false} batchDeleting={false} savedPaths={{}}
            onSelectFiles={noop} onUploadPending={noop} onClearPending={noop}
            onSaveSelected={() => saveSelected(files.filter(file => selected.has(file.id)))}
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
    build.onResolve({ filter: /platform\/runtime$/ }, () => ({ path: 'runtime', namespace: 'fixture' }));
    build.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const API_BASE = "";' }));
  }}],
  jsx: 'automatic', bundle: true, outdir: 'out', write: false, loader: { '.woff2': 'dataurl' },
});
const batchRequests = [];
const server = http.createServer((req, res) => {
  const asset = assets.outputFiles.find((file) => req.url === '/' + path.basename(file.path));
  if (asset) {
    res.setHeader('Content-Type', req.url.endsWith('.css') ? 'text/css' : 'text/javascript');
    res.end(asset.contents);
  } else if (req.url.startsWith('/api/files/batch?')) {
    batchRequests.push(req.url);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="FileBridge-selected.zip"');
    res.end('fixture archive'); // Real archive extraction is covered by the Hub contract.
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
  for (const width of [320, 390, 844, 900, 1440]) {
    const desktop = width >= 900;
    const saveButton = `.card-actions [aria-label^="${desktop ? '保存' : '下载'}所选"]`;
    await send('Emulation.setDeviceMetricsOverride', { width, height: width === 844 ? 390 : 844, deviceScaleFactor: 1, mobile: width <= 844 });
    await send('Emulation.setTouchEmulationEnabled', { enabled: width <= 844 });
    await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/${desktop ? '?desktop' : ''}` });
    await waitFor(() => evaluate('!!document.querySelector(".files-card [aria-label=全选]")'));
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
    if (width === 390 && process.env.FILEBRIDGE_SELECTION_SCREENSHOT) {
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      await fs.writeFile(process.env.FILEBRIDGE_SELECTION_SCREENSHOT, Buffer.from(shot.data, 'base64'), { flag: 'wx' });
    }
    if (width === 390) {
      const downloadPath = path.join(profile, 'test-downloads');
      await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath });
      const { x, y } = await evaluate(`(() => {
        const rect = document.querySelector(${JSON.stringify(saveButton)}).getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      })()`);
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      assert.equal(await waitFor(() => fs.readFile(path.join(downloadPath, 'FileBridge-selected.zip'), 'utf8')), 'fixture archive');
      assert.equal(batchRequests.length, 1);
      assert.deepEqual(new URL(batchRequests[0], 'http://localhost').searchParams.get('ids').split(','), [1, 2].map(n => `00000000-0000-4000-8000-00000000000${n}`));
      console.log('SELECTION_DOWNLOAD_OK one tap, one download, both IDs');
    }
    await evaluate('window.setFixtureOnline(false)');
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(saveButton)}).disabled && document.querySelector('.card-actions .btn-danger').disabled`), true);
    await evaluate('window.setFixtureOnline(true)');
    await click('.files-card [aria-label=取消全选]');
    assert.equal(await evaluate(`!!document.querySelector('.card-actions [aria-label="选择文件上传"]')`), true);
    assert.equal(await evaluate(`!!document.querySelector('.card-actions [aria-label="打开下载文件夹"]')`), desktop);
    console.log(`SELECTION_UI_OK width=${width}`);
  }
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
