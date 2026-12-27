import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../components/Icon';
import { ClipboardHistory } from '../components/ClipboardHistory';
import { ConfirmDialog } from '../components/AppDialog';
import { useClipboardController } from '../features/clipboard/useClipboardController';
import { useClipboardPanelPreferences } from '../features/clipboard/useClipboardPanelPreferences';
import { insertClipboardText } from '../features/clipboard/clipboardService';
import { clipboardByteLength } from '../lib/clipboard';
import { canReadBrowserText, requestBrowserPaste } from '../platform/browserClipboard';

interface ClipboardPanelProps {
  token: string;
  desktop: boolean;
  online: boolean | null;
  publicPaused: boolean;
}

function formatTime(value: number | null) {
  if (!value) return '尚未同步';
  return new Date(value).toLocaleTimeString();
}

export function ClipboardPanel({ token, desktop, online, publicPaused }: ClipboardPanelProps) {
  const [draft, setDraft] = useState('');
  const [draftHint, setDraftHint] = useState('');
  const [historyConfirmOpen, setHistoryConfirmOpen] = useState(false);
  const { collapsed, setCollapsed } = useClipboardPanelPreferences();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const receivedRef = useRef<HTMLPreElement>(null);
  const draftRevision = useRef(0);
  const nextCaret = useRef<number | null>(null);
  const directRead = desktop || canReadBrowserText();
  const bytes = useMemo(() => clipboardByteLength(draft), [draft]);
  const controller = useClipboardController({
    token,
    desktop,
    online,
    publicPaused,
    hostname: window.location.hostname,
  });
  const {
    enabled,
    text,
    stale,
    refreshFailed,
    paused,
    canToggle,
    busy,
    action,
    copied,
    copiedHistoryId,
    history,
    historyBusy,
    historyLoading,
    notice,
    error,
    resetKey,
  } = controller;

  const tooLarge = bytes > controller.maxBytes;
  const canSend = enabled && !busy && !stale && !!draft && !tooLarge;

  // Shared text and a local, unsent draft have separate clear actions.
  useEffect(() => {
    draftRevision.current++;
    setDraft('');
    setDraftHint('');
  }, [resetKey, enabled]);

  useLayoutEffect(() => {
    if (nextCaret.current === null) return;
    inputRef.current?.setSelectionRange(nextCaret.current, nextCaret.current);
    nextCaret.current = null;
  });

  const status = paused ? '已暂停' : refreshFailed ? '读取失败' : !controller.snapshot ? '读取中' : stale ? '刷新中'
    : enabled ? '同步中' : '同步关闭';

  const editDraft = (value: string) => {
    draftRevision.current++;
    controller.dismissNotice();
    setDraft(value);
    setDraftHint('');
  };

  const send = async () => {
    if (!canSend) return;
    draftRevision.current++;
    setDraftHint('');
    await controller.send(draft);
  };

  const readClipboard = async () => {
    const field = inputRef.current;
    if (!field || field.disabled) return;
    const revision = ++draftRevision.current;
    controller.dismissNotice();
    if (!directRead) {
      setDraftHint('请选择系统“粘贴”。没有弹出菜单时，长按输入框或按 Ctrl+V。');
      requestBrowserPaste(field);
      return;
    }
    const start = field.selectionStart;
    const end = field.selectionEnd;
    const result = await controller.readClipboard();
    // Permission prompts may finish after edits, disconnection or re-pairing.
    if (!result || revision !== draftRevision.current || inputRef.current !== field || field.disabled) return;
    if (!result.ok) {
      setDraftHint(result.message);
      if (!desktop) field.focus();
      return;
    }
    const inserted = insertClipboardText(draft, start, end, result.value);
    if (!inserted) {
      setDraftHint('合并后超过 256 KiB，已保留原草稿。');
      return;
    }
    nextCaret.current = inserted.caret;
    setDraft(inserted.text);
    setDraftHint('已插入草稿，点击“发送”后才会共享。');
  };

  const copyLatest = async () => {
    const received = receivedRef.current;
    if (await controller.copyLatest()) return;
    if (!received || receivedRef.current !== received || received.textContent !== text) return;
    received.focus();
    window.getSelection()?.selectAllChildren(received);
  };

  return (
    <article className={`card clipboard-card${collapsed ? ' is-collapsed' : ''}`}>
      <div className="card-head clipboard-card-head">
        <div>
          <h2>文字同步</h2>
          {!collapsed && (
            <p>
              {paused ? '连接已暂停，恢复后会重新读取共享文字。'
                : desktop ? '默认同步电脑剪贴板。已连接的设备都能看到最新文字。'
                : '已连接的设备都能看到最新文字。草稿仅在发送后共享。'}
            </p>
          )}
        </div>
        <div className="clipboard-head-status">
          <span role="status" className={`status-pill ${enabled && !stale ? 'ok' : 'warn'}`}>{status}</span>
          <button
            type="button"
            className="btn btn-small btn-ghost clipboard-collapse-toggle"
            aria-expanded={!collapsed}
            aria-controls="clipboard-panel-body"
            title={collapsed ? '展开文字同步面板（同步继续运行）' : '收起文字同步面板（同步继续运行）'}
            onClick={() => setCollapsed(!collapsed)}
          >
            {collapsed ? '展开' : '收起'}
            <Icon name="chevron-down" size={14} className="clipboard-collapse-chevron" />
          </button>
        </div>
      </div>

      <div id="clipboard-panel-body" className="clipboard-panel-body" hidden={collapsed}>
        {!controller.snapshot && !paused ? null : !enabled && !paused ? (
          <div className="clipboard-off">
            {canToggle ? (
              <button type="button" className="btn btn-primary btn-small" disabled={busy || stale} onClick={() => void controller.toggle()}>
                {busy ? '处理中…' : '开启文字同步'}
              </button>
            ) : (
              <p className="hint">等待电脑端开启文字同步。</p>
            )}
          </div>
        ) : (
          <>
            <div className="clipboard-latest">
              <div className="clipboard-meta">
                <strong>共享文字</strong>
                {!stale && text && <span>{controller.snapshot?.sourceDevice?.name || (controller.snapshot?.source === 'desktop' ? '主机' : '连接设备')} · {formatTime(controller.snapshot?.updatedAt || null)}</span>}
              </div>
              <pre className="clipboard-text" dir="auto" ref={receivedRef} tabIndex={0}>
                {refreshFailed ? '暂时无法获取最新文字' : stale ? '正在刷新…' : text || '暂无共享文字'}
              </pre>
              <div className="clipboard-actions">
                <button type="button" className="btn btn-small btn-primary" aria-live="polite" disabled={paused || stale || !text || action === 'clear'} onClick={() => void copyLatest()}>
                  <Icon name={copied ? 'check' : 'copy'} size={14} /> {copied ? '已复制' : '复制到剪贴板'}
                </button>
                <button type="button" className="btn btn-small btn-ghost" disabled={busy || paused || stale || !text} onClick={() => void controller.clear()}>
                  {action === 'clear' ? '清空中…' : '清空共享'}
                </button>
              </div>
            </div>
            <div className="clipboard-compose">
              <div className="clipboard-compose-head">
                <label className="field-label" htmlFor="clipboard-draft">本机草稿</label>
                <button type="button" className="btn btn-small btn-ghost" disabled={busy || paused} onClick={() => void readClipboard()}>
                  {directRead ? '从剪贴板读取' : '粘贴到草稿'}
                </button>
              </div>
              <textarea
                id="clipboard-draft"
                ref={inputRef}
                dir="auto"
                disabled={paused}
                aria-invalid={tooLarge}
                aria-describedby="clipboard-draft-hint"
                className="clipboard-input"
                value={draft}
                onChange={(event) => editDraft(event.target.value)}
                onKeyDown={event => {
                  if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  if (!event.repeat) void send();
                }}
                placeholder="输入或粘贴要发送的文字"
                rows={3}
              />
              <span id="clipboard-draft-hint" className="hint" role="status">
                {tooLarge ? '文字超过 256 KiB，请缩短后再发送。' : draftHint}
              </span>
              <div className="clipboard-compose-actions">
                <span className="hint clipboard-size" title={`${bytes} / ${controller.maxBytes} 字节`}>
                  {bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KiB`} / 256 KiB
                </span>
                <button type="button" className="btn btn-small btn-ghost" disabled={paused || !draft} onClick={() => {
                  editDraft('');
                  inputRef.current?.focus();
                }}>清空草稿</button>
                <button type="button" className="btn btn-primary btn-small" aria-keyshortcuts="Control+Enter Meta+Enter" title="发送 (Ctrl / ⌘ + Enter)" disabled={!canSend} onClick={() => void send()}>
                  {action === 'send' ? '发送中…' : '发送'}
                </button>
              </div>
            </div>
            <ClipboardHistory
              entries={history}
              loading={historyLoading}
              busy={historyBusy}
              copiedId={copiedHistoryId}
              disabled={paused || stale || refreshFailed}
              onCopy={(entry) => void controller.copyHistory(entry)}
              onClear={() => setHistoryConfirmOpen(true)}
            />
            {canToggle && !paused && (
              <div className="clipboard-quiet-actions">
                <span className="hint">关闭后会清空共享文字和各端草稿。</span>
                <button type="button" className="btn btn-small btn-ghost" disabled={busy} onClick={() => void controller.toggle()}>
                  {action === 'toggle' ? '关闭中…' : '关闭同步'}
                </button>
              </div>
            )}
          </>
        )}

        {notice && !stale && <p className="clipboard-notice" role="status">{notice}</p>}
        {error && (
          <div className="clipboard-off clipboard-error">
            <span className="text-error" role="alert">{error}</span>
            {refreshFailed && <button type="button" className="btn btn-ghost btn-small" onClick={controller.retry}>
              <Icon name="refresh" size={14} /> 重新读取
            </button>}
          </div>
        )}
      </div>
      <ConfirmDialog
        open={historyConfirmOpen}
        title="清空共享历史？"
        message={`将移除本机保存的 ${history.length} 条共享文字历史，当前共享文字不受影响。`}
        confirmLabel="清空历史"
        danger
        busy={historyBusy}
        onCancel={() => setHistoryConfirmOpen(false)}
        onConfirm={() => {
          setHistoryConfirmOpen(false);
          void controller.clearHistory();
        }}
      />
    </article>
  );
}
