import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { PendingConnectRequest } from '../features/connection/types';
import { Icon } from '../components/Icon';

interface ConnectApprovalProps {
  request: PendingConnectRequest;
  busy: boolean;
  onDecision: (approve: boolean, remember?: boolean) => void;
}

function displayIp(value: string): string {
  return value.replace(/^::ffff:/i, '');
}

export function ConnectApproval({ request, busy, onDecision }: ConnectApprovalProps) {
  const [remember, setRemember] = useState(false);
  const [remaining, setRemaining] = useState(() =>
    Math.max(0, Math.ceil((request.expiresAt - Date.now()) / 1000))
  );
  const cardRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const buttons = cardRef.current?.querySelectorAll<HTMLButtonElement>('button');
    buttons?.[0]?.focus();
  }, [request.id]);

  useEffect(() => {
    setRemember(false);
  }, [request.id]);

  useEffect(() => {
    setRemaining(Math.max(0, Math.ceil((request.expiresAt - Date.now()) / 1000)));
    const timer = window.setInterval(() => {
      setRemaining(Math.max(0, Math.ceil((request.expiresAt - Date.now()) / 1000)));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [request.expiresAt]);

  function trapFocus(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Tab') return;
    const focusables = [...(cardRef.current?.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input') || [])]
      .filter((control) => !control.disabled);
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <div className="approval-backdrop" role="presentation">
      <section
        ref={cardRef}
        className="approval-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="approval-title"
        onKeyDown={trapFocus}
      >
        <div className="approval-mark" aria-hidden><Icon name="device" size={20} /></div>
        <h2 id="approval-title">允许设备访问吗？</h2>
        <p className="approval-device">{request.name}</p>
        <p className="approval-meta">
          来源 {displayIp(request.ip)} · {remaining > 0 ? `约 ${remaining} 秒后过期` : '即将过期'}
        </p>
        <p className="approval-hint">允许后，对方会获得 12 小时访问授权，可以查看、上传和下载文件。</p>
        {request.identity && request.canRemember !== false && (
          <label className="approval-remember">
            <input
              type="checkbox"
              checked={remember}
              onChange={(event) => setRemember(event.target.checked)}
              disabled={busy}
            />
            <span>
              <strong>记住此设备</strong>
              <small>
                设备指纹 {request.identity.fingerprint.slice(0, 12).toUpperCase()}
                · 以后自动连接，可在设置里关闭或忘记
              </small>
            </span>
          </label>
        )}
        <div className="approval-actions">
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => onDecision(false, false)}
            disabled={busy}
          >
            拒绝
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => onDecision(true, remember)}
            disabled={busy}
          >
            {busy ? '处理中…' : '允许连接'}
          </button>
        </div>
      </section>
    </div>
  );
}
