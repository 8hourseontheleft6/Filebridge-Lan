import { formatBytes, formatDuration } from '../../lib/format';
import type { RelayMeta, RelayProgress } from './types';

export interface RelayReceivePanelProps {
  autoOpen: boolean;
  receiveCode: string;
  receiveKey: string;
  receiveToken: string;
  receiveHash: string;
  meta: RelayMeta | null;
  loadingMeta: boolean;
  receiving: boolean;
  progress: RelayProgress | null;
  percent: number;
  speed: number;
  eta: number;
  receiveError: string;
  saved: boolean;
  onCodeChange: (value: string) => void;
  onKeyChange: (value: string) => void;
  onTokenChange: (value: string) => void;
  onHashChange: (value: string) => void;
  onLoadMeta: () => void;
  onStart: () => void;
  onCancel: () => void;
}

/** Receive tab: link details, metadata lookup, download + decrypt. */
export function RelayReceivePanel({
  autoOpen,
  receiveCode,
  receiveKey,
  receiveToken,
  receiveHash,
  meta,
  loadingMeta,
  receiving,
  progress,
  percent,
  speed,
  eta,
  receiveError,
  saved,
  onCodeChange,
  onKeyChange,
  onTokenChange,
  onHashChange,
  onLoadMeta,
  onStart,
  onCancel,
}: RelayReceivePanelProps) {
  return (
    <div className="relay-receive">
      <p className="hint">
        收到完整链接时，传输码、解密 key 和 downloadToken 会自动填入；也可以手动粘贴。
      </p>
      <details className="relay-details relay-manual" open={autoOpen || undefined}>
        <summary>手动连接 / 查看链接详情</summary>
        <div className="relay-manual-body">
          <label className="field-label" htmlFor="relay-code">传输码</label>
          <input
            id="relay-code"
            className="input"
            value={receiveCode}
            onChange={(event) => onCodeChange(event.target.value.toUpperCase())}
            maxLength={8}
            placeholder="8 位传输码"
            spellCheck={false}
            autoComplete="off"
          />
          <label className="field-label" htmlFor="relay-key">解密 key（链接 # 后）</label>
          <input
            id="relay-key"
            className="input relay-key"
            value={receiveKey}
            onChange={(event) => onKeyChange(event.target.value.trim())}
            placeholder="完整链接会自动填入"
            spellCheck={false}
            autoComplete="off"
          />
          <label className="field-label" htmlFor="relay-token">downloadToken（链接 # 后）</label>
          <input
            id="relay-token"
            className="input relay-key"
            value={receiveToken}
            onChange={(event) => onTokenChange(event.target.value.trim())}
            placeholder="完整链接会自动填入"
            spellCheck={false}
            autoComplete="off"
          />
          <label className="field-label" htmlFor="relay-hash">文件 SHA-256（链接 # 后）</label>
          <input
            id="relay-hash"
            className="input relay-key"
            value={receiveHash}
            onChange={(event) => onHashChange(event.target.value.trim())}
            placeholder="完整链接会自动填入"
            spellCheck={false}
            autoComplete="off"
          />
          <button
            type="button"
            className="btn btn-secondary"
            onClick={onLoadMeta}
            disabled={loadingMeta || !receiveCode.trim() || !receiveToken.trim()}
          >
            {loadingMeta ? '查询中…' : '查询文件'}
          </button>
        </div>
      </details>

      {receiveError && <p className="text-error relay-error">{receiveError}</p>}

      {meta && (
        <div className="relay-meta">
          <p><strong>{meta.name}</strong> · {formatBytes(meta.size)}</p>
          <p className="hint">分片 {meta.chunks} 个 · 有效至 {new Date(meta.expiresAt).toLocaleString()}</p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={onStart}
            disabled={receiving}
          >
            {receiving ? '下载解密中…' : '下载并解密'}
          </button>
        </div>
      )}

      {receiving && progress && (
        <div className="upload-card">
          <div className="upload-head">
            <span className="file-name">🔓 下载解密 {meta?.name}</span>
            <strong className="upload-percent">{percent}%</strong>
          </div>
          <div className="progress-bar" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
            <div className="progress-fill" style={{ width: `${percent}%` }} />
          </div>
          <div className="progress-meta">
            <span>{formatBytes(progress.loaded)} / {formatBytes(progress.total)}</span>
            {speed > 0 && <span>{formatBytes(speed)}/s</span>}
            {eta > 0 && <span>剩余 {formatDuration(eta)}</span>}
            <button type="button" className="btn btn-small" onClick={onCancel}>取消</button>
          </div>
        </div>
      )}

      {saved && <p className="hint relay-saved">已触发浏览器下载，请查看下载列表。</p>}
    </div>
  );
}
