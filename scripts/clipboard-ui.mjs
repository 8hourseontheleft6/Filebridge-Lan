import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

/** Run in the selection smoke test's isolated Edge profile with both clipboard paths mocked. */
export async function checkClipboardUI({ send, evaluate, click, waitFor, sentTexts, sharedText, toggles, port }) {
  const ready = (condition) => waitFor(() => evaluate(condition));
  const read = '.clipboard-compose-head button';
  const write = '.clipboard-actions button';
  const submit = '.clipboard-compose-actions .btn-primary';
  const draft = `document.querySelector('#clipboard-draft')`;
  const hint = `document.querySelector('#clipboard-draft-hint').textContent`;
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 800, deviceScaleFactor: 1, mobile: true });
  await send('Page.navigate', { url: `http://127.0.0.1:${port}/clipboard` });
  await ready(`!!${draft}`);
  await evaluate(`(() => {
    window.commands = [];
    window.writes = [];
    window.direct = {
      readText: async () => '手机草稿',
      writeText: async value => writes.push(value),
    };
    Object.defineProperty(navigator, 'clipboard', { value: direct, configurable: true });
    document.execCommand = command => {
      const field = document.activeElement;
      commands.push([command, field.id, field.value.slice(field.selectionStart, field.selectionEnd)]);
      if (window.commandThrows) throw Error('blocked');
      return command === 'copy';
    };
  })()`);
  await ready(`document.querySelectorAll('.clipboard-device-lane').length === 2`);
  assert.deepEqual(
    await evaluate(`[...document.querySelectorAll('.clipboard-device-name strong')].map(item => item.textContent)`),
    ['浏览器 9F2A', 'Fixture PC'],
  );
  for (const width of [1440, 900, 844, 390, 320]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: width === 844 ? 390 : 850, deviceScaleFactor: 1, mobile: width < 900 });
    const layout = await evaluate(`(() => {
      const card = document.querySelector('.clipboard-card');
      const buttons = [...card.querySelectorAll('button')];
      return {
        overflow: document.documentElement.scrollWidth > innerWidth || card.scrollWidth > card.clientWidth,
        minHeight: Math.min(...buttons.map(el => el.getBoundingClientRect().height)),
        inputSize: parseFloat(getComputedStyle(${draft}).fontSize),
        sideBySide: (() => {
          const latest = document.querySelector('.clipboard-latest').getBoundingClientRect();
          const compose = document.querySelector('.clipboard-compose').getBoundingClientRect();
          return compose.left >= latest.right - 1 && compose.top < latest.bottom;
        })(),
        historyUsesWidth: (() => {
          const latest = document.querySelector('.clipboard-latest').getBoundingClientRect();
          const history = document.querySelector('.clipboard-history').getBoundingClientRect();
          return history.right > latest.right + 160;
        })(),
        controlsOverlap: (() => {
          const shared = document.querySelector('.clipboard-text').getBoundingClientRect();
          const readButton = document.querySelector('.clipboard-compose-head button').getBoundingClientRect();
          return !(readButton.right <= shared.left || readButton.left >= shared.right
            || readButton.bottom <= shared.top || readButton.top >= shared.bottom);
        })(),
      };
    })()`);
    if (process.env.FILEBRIDGE_CLIPBOARD_CAPTURE) {
      const image = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      await writeFile(`${process.env.FILEBRIDGE_CLIPBOARD_CAPTURE}-${width}.png`, Buffer.from(image.data, 'base64'), { flag: 'wx' });
    }
    assert.equal(layout.overflow, false, `clipboard overflow at ${width}`);
    if (width >= 900) {
      assert.equal(layout.sideBySide, true, `shared text and draft sit side by side at ${width}`);
      assert.equal(layout.historyUsesWidth, true, `history uses the full card width at ${width}`);
    }
    assert.equal(layout.controlsOverlap, false, `clipboard read control does not overlap shared text at ${width}`);
    if (width < 900) assert.ok(layout.minHeight >= 44 && layout.inputSize >= 16, `clipboard touch sizing at ${width}`);
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  assert.equal(await evaluate(`document.querySelector('.clipboard-history-toggle').getAttribute('aria-expanded')`), 'true');
  await click('.clipboard-history-toggle');
  await ready(`document.querySelector('#clipboard-history-body').inert && document.querySelector('#clipboard-history-body').offsetHeight === 0 && document.querySelector('.clipboard-history-toggle').getAttribute('aria-expanded') === 'false'`);
  assert.equal(await evaluate(`(() => {
    const copy = document.querySelector('.clipboard-history-item-actions button');
    copy.focus();
    return document.activeElement === copy;
  })()`), false, 'collapsed history cannot receive keyboard focus');
  assert.equal(await evaluate(`localStorage.getItem('filebridge_clipboard_history_collapsed')`), 'true');
  assert.equal(await evaluate(`document.querySelector('.clipboard-head-status .status-pill').textContent`), '同步中');
  assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth && !document.querySelector('#clipboard-panel-body').hidden && !!document.querySelector('.clipboard-latest') && !!${draft}`), true);
  await click('.clipboard-history-toggle');
  await ready(`!document.querySelector('#clipboard-history-body').inert && document.querySelector('.clipboard-history-toggle').getAttribute('aria-expanded') === 'true'`);
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await click('.clipboard-history-toggle');
  await ready(`document.querySelector('#clipboard-history-body').inert`);
  assert.equal(await evaluate(`document.querySelector('#clipboard-history-body').offsetHeight`), 0);
  await click('.clipboard-history-toggle');
  await ready(`document.querySelector('#clipboard-history-body').offsetHeight > 0`);
  assert.equal(await evaluate(`document.querySelector('.clipboard-history').getAnimations({subtree:true}).length`), 0);
  await send('Emulation.setEmulatedMedia', { features: [] });
  await click('.clipboard-history-toggle');
  await ready(`document.querySelector('#clipboard-history-body').inert`);
  const reversal = await send('Runtime.evaluate', { awaitPromise: true, expression: `(async () => {
    const toggle = document.querySelector('.clipboard-history-toggle');
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    await frame();
    await frame();
    toggle.click();
  })()` });
  assert.equal(reversal.exceptionDetails, undefined);
  await ready(`document.querySelector('.clipboard-history-toggle').getAttribute('aria-expanded') === 'true'
    && document.querySelector('#clipboard-history-body').offsetHeight > 0
    && !document.querySelector('.clipboard-history').getAnimations({subtree:true}).length`);
  assert.equal(await evaluate(`localStorage.getItem('filebridge_clipboard_history_collapsed')`), 'false');
  assert.equal(await evaluate(`document.querySelectorAll('.clipboard-device-lane').length`), 2);
  await click(read);
  await ready(`${draft}.value === '手机草稿'`);
  assert.deepEqual(sentTexts, []);
  assert.deepEqual(await evaluate('writes'), []);
  await click(write);
  await ready(`document.querySelector('${write}').textContent.includes('已复制')`);
  assert.deepEqual(await evaluate('writes'), ['来自电脑\n<test>']);
  await click('.clipboard-device-lane .clipboard-history-item-actions button:last-child');
  await ready('writes.length === 2');
  assert.equal((await evaluate('writes'))[1], '手机历史内容');
  assert.equal(await evaluate(`document.querySelector('.clipboard-device-lane .clipboard-history-item-actions button:last-child').textContent.includes('已复制')`), true);
  assert.deepEqual(await evaluate('commands'), []);
  // Simulated tab backgrounding: cancel the old GET, hold the foreground GET,
  // then fail it. The retry should load the Hub without publishing the draft.
  await evaluate(`(() => {
    window.realFetch = window.fetch;
    window.gets = [];
    window.fetch = (url, init) => {
      if (url !== '/api/clipboard' || init.method !== 'GET') return realFetch(url, init);
      return new Promise((resolve, reject) => {
        gets.push({ resolve, reject, signal: init.signal });
      });
    };
    tick(2000);
    setHidden(true);
  })()`);
  await ready(`gets.length === 1 && gets[0].signal.aborted && !pollScheduled(2000)`);
  await evaluate('setHidden(false)');
  await ready(`gets.length === 2 && document.querySelector('.clipboard-text').textContent === '正在刷新…'`);
  assert.equal(await evaluate(`document.querySelector('${write}').disabled && document.querySelector('${submit}').disabled && document.querySelector('.clipboard-actions .btn-ghost').disabled`), true);
  await evaluate(`gets[1].reject(new TypeError('connection lost'))`);
  await ready(`!!document.querySelector('.clipboard-error button')`);
  assert.equal(await evaluate(`${draft}.value`), '手机草稿');
  assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
  if (process.env.FILEBRIDGE_CLIPBOARD_CAPTURE) {
    const image = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    await writeFile(process.env.FILEBRIDGE_CLIPBOARD_CAPTURE + '-retry.png', Buffer.from(image.data, 'base64'), { flag: 'wx' });
  }
  await click('.clipboard-error button');
  await ready('gets.length === 3');
  await evaluate(`gets[2].resolve(Response.json({enabled:true, text:'回到前台', hash:'fresh', source:'desktop', revision:2})); window.fetch = realFetch`);
  await ready(`document.querySelector('.clipboard-text').textContent === '回到前台' && !document.querySelector('${submit}').disabled`);
  await evaluate(`gets[0].resolve(Response.json({enabled:true, text:'过期内容', hash:'old', revision:1}))`);
  assert.equal(await evaluate(`${draft}.value`), '手机草稿');
  assert.equal(await evaluate(`document.querySelector('.clipboard-text').textContent`), '回到前台');
  assert.deepEqual(sentTexts, []);
  await evaluate(`${draft}.setSelectionRange(2, 2); direct.readText = async () => '🚀'`);
  await click(read);
  await ready(`${draft}.value === '手机🚀草稿' && ${draft}.selectionStart === 4`);
  await evaluate(`${draft}.focus(); ${draft}.setSelectionRange(2, 4)`);
  await send('Input.insertText', { text: '新' });
  await ready(`${draft}.value === '手机新草稿'`);
  await click(submit);
  await ready(`document.querySelector('.clipboard-notice')?.textContent.includes('已发送')`);
  assert.deepEqual(sentTexts, [{ text: '手机新草稿' }]);
  await evaluate(`direct.readText = async () => { throw Error('denied'); }`);
  await click(read);
  await ready(`${hint}.includes('未能读取')`);
  assert.equal(await evaluate(`${draft}.value`), '手机新草稿');

  // A late permission response cannot overwrite edits, offline state or another session.
  await evaluate('direct.readText = () => new Promise(resolve => { window.finishRead = resolve; })');
  await click(read);
  await evaluate(`${draft}.select()`);
  await send('Input.insertText', { text: '新草稿' });
  await evaluate(`finishRead('旧草稿')`);
  assert.equal(await evaluate(`${draft}.value`), '新草稿');
  await click(read);
  await evaluate('setFixtureOnline(false)');
  await ready(`${draft}.disabled && !${draft}.value`);
  await evaluate(`finishRead('断线前')`);
  await evaluate('setFixtureOnline(true)');
  await ready(`!${draft}.disabled && !document.querySelector('${write}').disabled`);
  assert.equal(await evaluate(`${draft}.value`), '');
  await click(read);
  await evaluate(`window.previousDraft = ${draft}; changeSession('fixture-b')`);
  await ready(`!!${draft} && previousDraft !== ${draft}`);
  await evaluate(`finishRead('旧连接')`);
  assert.equal(await evaluate(`${draft}.value`), '');

  await evaluate(`Object.defineProperty(navigator, 'clipboard', { value: undefined }); setFixtureOnline(false)`);
  await ready(`${draft}.disabled`);
  await evaluate('setFixtureOnline(true)');
  await ready(`!document.querySelector('${write}').disabled`);
  await click(read);
  await ready(`document.activeElement === ${draft} && ${hint}.includes('长按')`);
  assert.deepEqual(await evaluate('commands'), [['paste', 'clipboard-draft', '']]);
  await send('Input.insertText', { text: '手动粘贴' });
  await ready(`${draft}.value === '手动粘贴' && !${hint}`);
  await click(write);
  await ready(`document.querySelector('${write}').textContent.includes('已复制')`);
  assert.deepEqual(await evaluate('commands.at(-1)'), ['copy', '', '手机新草稿']);
  await evaluate('window.commandThrows = true');
  await click(write);
  await ready(`document.querySelector('.clipboard-error')?.textContent.includes('手动复制')`);
  assert.equal(await evaluate('getSelection().toString()'), '手机新草稿');
  assert.equal(await evaluate('document.querySelectorAll("textarea").length'), 1);
  assert.equal(await evaluate(`document.querySelector('${write}').textContent.includes('已复制')`), false);
  assert.equal(await evaluate(`${draft}.value`), '手动粘贴');
  assert.deepEqual(sentTexts, [{ text: '手机新草稿' }]);
  await click('.clipboard-actions .btn-ghost');
  await ready(`document.querySelector('${write}').disabled`);
  assert.equal(await evaluate(`${draft}.value`), '手动粘贴', 'clearing shared text retains the draft');
  await evaluate(`${draft}.focus()`);
  const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 };
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...enter });
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', autoRepeat: true, ...enter });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...enter });
  await ready(`document.querySelector('.clipboard-text').textContent === '手动粘贴'`);
  await click('.clipboard-compose-actions .btn-ghost');
  await ready(`!${draft}.value && document.activeElement === ${draft}`);
  assert.equal(await evaluate(`document.querySelector('.clipboard-text').textContent`), '手动粘贴');
  assert.deepEqual(sentTexts, [{ text: '手机新草稿' }, { text: '手动粘贴' }]);

  // Returning during a POST must recheck the Hub once without repeating the POST.
  await evaluate(`(() => {
    window.count = {get:0, post:0};
    window.fetch = (url, init) => {
      if (url === '/api/clipboard' && init.method === 'GET') { count.get++; return realFetch(url, init); }
      if (url !== '/api/clipboard' || init.method !== 'POST') return realFetch(url, init);
      count.post++;
      return new Promise(resolve => {
        window.complete = () => resolve(Response.json({enabled:true, revision:10, text:'暂时结果', hash:'holding'}));
      });
    };
  })()`);
  await send('Input.insertText', { text: '切换应用' });
  await click(submit);
  await ready('count.post === 1');
  await evaluate('setHidden(true); setHidden(false); complete()');
  await ready(`count.get === 1 && !document.querySelector('${submit}').disabled && document.querySelector('.clipboard-text').textContent === '手动粘贴'`);
  assert.equal(await evaluate('count.post'), 1);
  assert.equal(await evaluate(`${draft}.value`), '切换应用');
  await evaluate(`(() => {
    window.count = {get:0, post:0};
    window.fetch = async (url, init) => {
      if (url === '/api/clipboard' && init.method === 'GET') {
        count.get++;
        return Response.json({enabled:true, revision:12, text:'切换应用', hash:'accepted', source:'phone'});
      }
      if (url !== '/api/clipboard' || init.method !== 'POST') return realFetch(url, init);
      count.post++;
      throw new TypeError('reply lost');
    };
  })()`);
  await click(submit);
  await ready(`count.get === 1 && !document.querySelector('${submit}').disabled && document.querySelector('.clipboard-text').textContent === '切换应用'`);
  assert.equal(await evaluate('count.post'), 1);
  assert.equal(await evaluate(`${draft}.value`), '切换应用');
  assert.equal(await evaluate(`!!document.querySelector('.clipboard-notice')`), false);
  await evaluate('window.fetch = realFetch');
  await click('.clipboard-compose-actions .btn-ghost');
  await ready(`!${draft}.value`);
  console.log('CLIPBOARD_FOREGROUND_OK cancel stale poll, retry, preserve draft, no duplicate submit');

  // Hold just one response. Going offline must retire the action even when
  // the old HTTP request later returns success after reconnecting.
  await evaluate(`(() => {
    const original = window.fetch;
    window.slowSends = 0;
    window.fetch = (url, options) => {
      if (url !== '/api/clipboard' || options.method !== 'POST') return original(url, options);
      window.slowSends++;
      return new Promise(resolve => {
        window.finishSend = () => resolve(Response.json({enabled:true, revision:30, text:'过期回包', hash:'late'}));
      });
    };
  })()`);
  await send('Input.insertText', { text: '未完成的发送' });
  await click(submit);
  await ready(`window.slowSends === 1 && document.querySelector('${submit}').disabled`);
  await click(submit);
  assert.equal(await evaluate('window.slowSends'), 1);
  await evaluate('setFixtureOnline(false)');
  await ready(`${draft}.disabled && !${draft}.value`);
  await evaluate('setFixtureOnline(true)');
  await ready(`document.querySelector('.clipboard-text').textContent === '手动粘贴'`);
  await evaluate('finishSend()');
  await evaluate(`${draft}.focus()`);
  await send('Input.insertText', { text: '新连接的草稿' });
  await ready(`!document.querySelector('${submit}').disabled`);
  assert.equal(await evaluate(`document.querySelector('.clipboard-text').textContent`), '手动粘贴');
  assert.equal(await evaluate(`!!document.querySelector('.clipboard-notice')`), false);
  await send('Input.insertText', { text: '中'.repeat(87400) });
  await ready(`${draft}.getAttribute('aria-invalid') === 'true' && document.querySelector('${submit}').disabled`);
  assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
  assert.equal(await evaluate('window.slowSends'), 1);

  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await send('Page.navigate', { url: `http://127.0.0.1:${port}/clipboard?desktop` });
  await ready(`location.search === '?desktop' && !!document.querySelector('.clipboard-quiet-actions button')`);
  await click('.clipboard-quiet-actions button');
  await ready(`!!document.querySelector('.clipboard-off .btn-primary')`);
  await evaluate(`changeSession('fixture-c')`);
  await ready(`!!document.querySelector('.clipboard-off .btn-primary')`);
  await evaluate('setFixtureOnline(false)');
  await ready(`${draft}.disabled`);
  await evaluate('setFixtureOnline(true)');
  await ready(`!!document.querySelector('.clipboard-off .btn-primary')`);
  assert.deepEqual(toggles, [false], 'sync must stay off across remount and reconnect');
  await click('.clipboard-off .btn-primary');
  await ready(`!!${draft} && !${draft}.disabled`);
  assert.deepEqual(toggles, [false, true]);
  // Simulate a slow native read across a full, unchanged Hub poll.
  await evaluate(`(() => {
    const original = window.fetch;
    window.polls = 0;
    window.fetch = async (...args) => {
      const response = await original(...args);
      if (args[0] === '/api/clipboard' && args[1]?.method === 'GET') {
        const text = await response.text();
        setTimeout(() => window.polls++, 0);
        return new Response(text, {headers: response.headers});
      }
      return response;
    };
    window.readNative = () => new Promise(resolve => { window.finishNative = resolve; });
    tick(2500);
  })()`);
  await ready('!!window.finishNative');
  await evaluate('tick(2000)');
  await ready('window.polls === 1');
  await evaluate(`window.nativeText = '慢读取'; window.readNative = () => nativeText; finishNative(nativeText)`);
  await ready(`document.querySelector('.clipboard-text').textContent === '慢读取'`);
  assert.deepEqual(sentTexts.slice(2), [{ text: '慢读取' }]);

  // A clipboard change just before a manual action must not undo that action.
  await evaluate(`window.nativeText = '未轮询的旧内容'; ${draft}.focus()`);
  await send('Input.insertText', { text: '手动发送' });
  await click(submit);
  await ready(`document.querySelector('.clipboard-text').textContent === '手动发送'`);
  await evaluate(`tick(2500); tick(2000)`);
  await ready('window.polls === 2');
  assert.equal(sharedText.text, '手动发送');
  await evaluate(`window.nativeText = '清空前的旧内容'`);
  await click('.clipboard-actions .btn-ghost');
  await ready(`document.querySelector('${write}').disabled`);
  await evaluate(`tick(2500); tick(2000)`);
  await ready('window.polls === 3');
  assert.equal(sharedText.text, null);
  assert.equal(await evaluate(`${draft}.value`), '手动发送');

  // A changed Hub snapshot, unlike an identical poll, supersedes the read.
  await evaluate(`window.finishNative = null; window.readNative = () => new Promise(r => { window.finishNative = r; }); tick(2500)`);
  await ready('!!window.finishNative');
  const phoneText = '新手机文字';
  Object.assign(sharedText, { text: phoneText, hash: createHash('sha256').update(phoneText).digest('hex'),
    source: 'phone', revision: sharedText.revision + 1 });
  await evaluate('tick(2000)');
  await ready(`window.nativeText === '新手机文字'`);
  await evaluate(`window.readNative = () => nativeText; finishNative('过时的本机文字')`);
  await click('.clipboard-actions .btn-ghost');
  await ready(`document.querySelector('${write}').disabled`);
  await evaluate(`window.nativeText = '下一次复制'; tick(2500)`);
  await ready(`document.querySelector('.clipboard-text').textContent === '下一次复制'`);
  assert.deepEqual(sentTexts.slice(2), [{ text: '慢读取' }, { text: '手动发送' }, { text: '下一次复制' }]);
  await ready(`document.querySelectorAll('.clipboard-device-lane').length > 0`);
  await click('.clipboard-history-clear');
  await ready(`!!document.querySelector('.app-dialog')`);
  assert.equal(await evaluate(`document.querySelector('.app-dialog').textContent.includes('tauri.localhost')`), false);
  assert.ok(await evaluate(`document.querySelector('.app-dialog').scrollWidth <= document.querySelector('.app-dialog').clientWidth`), 'history confirm fits viewport');
  await click('.app-dialog-primary');
  await ready(`document.querySelectorAll('.clipboard-device-lane').length === 0 && document.querySelector('.clipboard-history-empty')?.textContent.includes('发送或接收')`);
  console.log('CLIPBOARD_HISTORY_UI_OK device lanes, copy, confirm clear without native dialog');
  console.log('CLIPBOARD_DESKTOP_OK slow read, manual send, clear, remote update, next copy');
  console.log('CLIPBOARD_UI_OK direct, manual, fallback, insertion, separate clears, shortcut, size limit, late response, offline, session reset, manual disable');

  // Collapsing history survives a reload while current text, draft and sync stay active.
  await evaluate(`document.querySelector('.clipboard-history-toggle').click()`);
  await ready(`localStorage.getItem('filebridge_clipboard_history_collapsed') === 'true'`);
  await send('Page.navigate', { url: `http://127.0.0.1:${port}/clipboard` });
  await ready(`document.querySelector('#clipboard-history-body')?.inert === true && document.querySelector('.clipboard-history-toggle')?.getAttribute('aria-expanded') === 'false' && !!${draft} && !!document.querySelector('.clipboard-latest')`);
  assert.equal(await evaluate(`document.querySelector('.clipboard-head-status .status-pill').textContent`), '同步中');
  await click('.clipboard-history-toggle');
  await ready(`!document.querySelector('#clipboard-history-body').inert`);
  assert.equal(await evaluate(`localStorage.getItem('filebridge_clipboard_history_collapsed')`), 'false');
  console.log('CLIPBOARD_HISTORY_COLLAPSE_UI_OK toggle, keep sync controls, status, persistence');
}
