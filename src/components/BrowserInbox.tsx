import { useRef, useState } from 'react';

import { useBrowserInbox, useInboxSender } from '../features/inbox/useInboxController';
import type { HubFile } from '../features/files/types';
import { formatBytes } from '../lib/format';
import { Icon } from './Icon';

/** Compact action-strip sender: opens in place instead of adding a new page row. */
export function InboxSendMenu({ token, fileIds, disabled = false }: {
  token: string;
  fileIds: string[];
  disabled?: boolean;
}) {
  const { recipients, loading, error, limit, send } = useInboxSender(token);
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState('');
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<{ text: string; error: boolean }>();
  const busy = useRef(false);
  const recipient = recipients.find((item) => item.id === target);
  const overLimit = fileIds.length > limit;

  const sendSelected = async () => {
    if (busy.current || !recipient || !fileIds.length || overLimit) return;
    busy.current = true;
    setSending(true);
    setResult(undefined);
    try {
      await send(recipient.id, fileIds);
      setResult({ text: `已向 ${recipient.label} 发送 ${fileIds.length} 个文件`, error: false });
    } catch (reason) {
      setResult({ text: reason instanceof Error ? reason.message : '发送失败，请重试', error: true });
    } finally {
      busy.current = false;
      setSending(false);
    }
  };

  return (
    <div className="inbox-send-menu">
      <button
        type="button"
        className={`btn btn-ghost btn-icon-round${open ? ' is-active' : ''}`}
        aria-label="发给手机"
        title="发给手机"
        aria-expanded={open}
        aria-haspopup="dialog"
        disabled={disabled || overLimit}
        onClick={() => {
          setOpen((value) => !value);
          setResult(undefined);
        }}
      >
        <Icon name="device" size={16} />
      </button>
      {open && (
        <div className="inbox-send-popover" role="dialog" aria-label="发给手机">
          <div className="inbox-send-head">
            <strong>发给手机</strong>
            <button type="button" className="btn btn-icon-round" aria-label="关闭发给手机" onClick={() => setOpen(false)}>
              <Icon name="close" size={13} />
            </button>
          </div>
          <p className="hint">已选 {fileIds.length} 个文件，选择手机页面上的收件编号。</p>
          <select
            className="input"
            aria-label="收件浏览器"
            value={recipient?.id ?? ''}
            disabled={sending || !recipients.length}
            onChange={(event) => { setTarget(event.target.value); setResult(undefined); }}
          >
            <option value="">{loading ? '正在查找手机…' : '选择收件浏览器'}</option>
            {recipients.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
          <button
            type="button"
            className="btn btn-primary btn-small"
            disabled={!recipient || sending || overLimit}
            onClick={() => void sendSelected()}
          >
            {sending ? '发送中…' : '发送'}
          </button>
          {overLimit && <p className="inbox-response">一次最多发送 {limit} 个文件。</p>}
          {!overLimit && !recipients.length && !result && (
            <p className="inbox-response" role="status">
              {loading ? '正在查找…' : error ? '暂时无法读取手机，正在重试。' : '暂无在线手机，请保持手机页面打开。'}
            </p>
          )}
          {result && <p className="inbox-response" role={result.error ? 'alert' : 'status'}>{result.text}</p>}
        </div>
      )}
    </div>
  );
}

export function BrowserInbox({ token, download }: {
  token: string;
  download: (files: HubFile[]) => void;
}) {
  const { inbox, dismiss } = useBrowserInbox(token);
  const [dismissed, setDismissed] = useState<string>();
  const [requested, setRequested] = useState<{ id: string; message: string }>();
  const [hiding, setHiding] = useState(false);
  const busy = useRef(false);
  const offers = inbox?.offers.filter((offer) => offer.id !== dismissed) ?? [];
  const next = offers[0];

  const hide = async (id: string) => {
    if (busy.current) return;
    busy.current = true;
    setHiding(true);
    try {
      await dismiss(id);
      setDismissed(id);
    } catch {
      setRequested({ id, message: '暂时无法关闭提醒，请重试。' });
    } finally {
      busy.current = false;
      setHiding(false);
    }
  };

  if (!inbox) return null;
  const files = next?.files;
  const zip = Boolean(files && (files.length > 1 || files[0]?.relativePath));
  return (
    <section className="inbox-panel" aria-labelledby="inbox-receive-title">
      <div className="inbox-panel-head">
        <div className="inbox-copy">
          <h2 id="inbox-receive-title">手机收件</h2>
          <p>收件编号：<strong>{inbox.label}</strong></p>
        </div>
        {!next && <p className="inbox-response" role="status">保持此页打开，即可接收电脑发来的提醒。</p>}
      </div>
      {next && (
        <div className="inbox-offer" key={next.id}>
          <div className="inbox-copy" role="status">
            <strong>收到 {next.fileCount} 个文件{offers.length > 1 ? ` · 另有 ${offers.length - 1} 条提醒` : ''}</strong>
            {files?.length ? (
              <>
                <p className="inbox-file-name" title={files[0].relativePath || files[0].name}>{files[0].relativePath || files[0].name}</p>
                <p>{zip ? 'ZIP · ' : ''}{formatBytes(files.reduce((sum, file) => sum + file.size, 0))}</p>
              </>
            ) : <p>有文件已从主机移除，请让发送方重新发送。</p>}
          </div>
          <div className="inbox-actions">
            <button type="button" className="btn btn-primary" disabled={!files?.length || hiding}
              onClick={() => {
                if (!files?.length) return;
                download(files);
                setRequested({ id: next.id, message: '已请求下载，请查看浏览器的下载列表。' });
              }}>
              <Icon name="download" size={15} />{zip ? '下载 ZIP' : '下载文件'}
            </button>
            <button type="button" className="btn btn-ghost" disabled={hiding}
              onClick={() => void hide(next.id)}>{hiding ? '正在关闭…' : '关闭提醒'}</button>
          </div>
          {requested?.id === next.id && <p className="inbox-response" role="status">{requested.message}</p>}
        </div>
      )}
    </section>
  );
}
