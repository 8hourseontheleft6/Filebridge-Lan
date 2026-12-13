import { useRef, useState } from 'react';

import { useBrowserInbox, useInboxSender } from '../features/inbox/useInboxController';
import type { HubFile } from '../features/files/types';
import { formatBytes } from '../lib/format';
import { Icon } from './Icon';

export function InboxSender({ token, fileIds }: { token: string; fileIds: string[] }) {
  const { recipients, loading, error, limit, send } = useInboxSender(token);
  const [target, setTarget] = useState('');
  const [sending, setSending] = useState(false);
  const busy = useRef(false);
  const [result, setResult] = useState<{ text: string; error: boolean }>();
  const recipient = recipients.find((item) => item.id === target);
  const overLimit = fileIds.length > limit;

  const sendSelected = async () => {
    if (busy.current || !recipient || !fileIds.length || overLimit) return;
    busy.current = true;
    setSending(true);
    setResult(undefined);
    try {
      await send(recipient.id, fileIds);
      setResult({ text: `已向 ${recipient.label} 发送 ${fileIds.length} 个文件的收件提醒`, error: false });
    } catch (reason) {
      setResult({ text: reason instanceof Error ? reason.message : '发送失败，请重试', error: true });
    } finally {
      busy.current = false;
      setSending(false);
    }
  };

  return (
    <section className="inbox-panel" aria-labelledby="inbox-send-title">
      <div className="inbox-panel-head">
        <div className="inbox-copy">
          <h2 id="inbox-send-title">发给手机</h2>
          <p>已选 {fileIds.length} 个文件。按手机页面显示的收件编号选择浏览器。</p>
        </div>
        <div className="inbox-actions">
          <select aria-label="收件浏览器" value={recipient?.id ?? ''} disabled={sending || !recipients.length}
            onChange={(event) => { setTarget(event.target.value); setResult(undefined); }}>
            <option value="">选择收件浏览器</option>
            {recipients.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
          <button type="button" className="btn btn-primary" disabled={!recipient || sending || overLimit}
            onClick={() => void sendSelected()}>{sending ? '发送中…' : '发送所选'}</button>
        </div>
      </div>
      {overLimit && <p className="inbox-response" role="status">一次最多发送 {limit} 个文件。</p>}
      {!overLimit && !recipients.length && !result && (
        <p className="inbox-response" role="status">{loading ? '正在查找收件浏览器…'
          : error ? '暂时无法读取收件浏览器，正在重试。' : '暂无在线收件浏览器，请在手机扫码连接并保持页面打开。'}</p>
      )}
      {result && <p className="inbox-response" role={result.error ? 'alert' : 'status'}>{result.text}</p>}
    </section>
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
