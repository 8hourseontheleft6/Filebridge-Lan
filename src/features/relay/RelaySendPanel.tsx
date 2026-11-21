import { useRef } from 'react';

import { CopyButton } from '../../components/CopyButton';
import { JoinQr } from '../../components/JoinQr';
import { formatBytes, formatDuration } from '../../lib/format';
import type { RelayProgress, RelayResult } from './types';

export interface RelaySendPanelProps {
  relayBase: string;
  relayAccessToken: string;
  baseSaved: boolean;
  configIssue: string;
  relayReady: boolean;
  localRelay: boolean;
  file: File | null;
  sending: boolean;
  progress: RelayProgress | null;
  percent: number;
  speed: number;
  eta: number;
  sendError: string;
  result: RelayResult | null;
  canUpload: boolean;
  onRelayBaseChange: (value: string) => void;
  onRelayAccessTokenChange: (value: string) => void;
  onSaveBase: () => void;
  onSelectFile: (file: File | null) => void;
  onStart: () => void;
  onCancel: () => void;
  onReset: () => void;
}

/** Send tab: relay configuration, encrypted upload, shareable link. */
export function RelaySendPanel({
  relayBase,
  relayAccessToken,
  baseSaved,
  configIssue,
  relayReady,
  localRelay,
  file,
  sending,
  progress,
  percent,
  speed,
  eta,
  sendError,
  result,
  canUpload,
  onRelayBaseChange,
  onRelayAccessTokenChange,
  onSaveBase,
  onSelectFile,
  onStart,
  onCancel,
  onReset,
}: RelaySendPanelProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);

  return (
    <ol className="relay-steps">
      <li className={`relay-step${relayReady ? ' done' : ' active'}`}>
        <div className="relay-step-head">
          <span className="relay-step-index">1</span>
          <strong>配置 Relay</strong>
          <span className={`pairing-state${relayReady ? ' ok' : ''}`}>
            {relayReady ? '配置完整' : '未配置'}
          </span>
        </div>
        <div className="relay-step-body">
          <label className="field-label" htmlFor="relay-base">Relay 地址</label>
          <div className="path-row">
            <input
              id="relay-base"
              className="input"
              value={relayBase}
              onChange={(event) => onRelayBaseChange(event.target.value)}
              placeholder="https://relay.example.com"
              spellCheck={false}
            />
            <button type="button" className="btn btn-small" onClick={onSaveBase}>
              {baseSaved ? '已保存' : '保存'}
            </button>
          </div>
          <label className="field-label" htmlFor="relay-access">Access token（公网 Relay 必填）</label>
          <input
            id="relay-access"
            className="input relay-key"
            value={relayAccessToken}
            onChange={(event) => onRelayAccessTokenChange(event.target.value)}
            placeholder="本地 127.0.0.1 Relay 可留空"
            spellCheck={false}
            autoComplete="off"
          />
          <p className={`hint${configIssue ? ' relay-error' : ''}`}>
            {configIssue || (localRelay
              ? '本地 Relay 已配置；公网使用仍需 HTTPS 和 access token。'
              : '公网 Relay 已配置；接收方会打开完整链接。')}
          </p>
        </div>
      </li>

      <li className={`relay-step${result ? ' done' : relayReady ? ' active' : ''}`}>
        <div className="relay-step-head">
          <span className="relay-step-index">2</span>
          <strong>选择并加密上传</strong>
          <span className="pairing-state">{file ? (sending ? '上传中' : '已选择') : '未选择'}</span>
        </div>
        <div className="relay-step-body">
          <input
            ref={fileInputRef}
            type="file"
            className="relay-file-input"
            onChange={(event) => onSelectFile(event.target.files?.[0] || null)}
          />
          <div className="connect-form">
            <button type="button" className="btn btn-secondary" onClick={() => fileInputRef.current?.click()}>
              选择文件
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={onStart}
              disabled={!canUpload}
            >
              {sending ? '加密上传中…' : '加密并上传'}
            </button>
          </div>
          {!relayReady && (
            <p className="hint relay-error">上传已禁用：{configIssue}</p>
          )}
          {file && (
            <p className="hint">
              {file.name} · {formatBytes(file.size)}
            </p>
          )}
          <p className="relay-meta-warning">
            中继能看到文件名、大小、时间、IP 等元数据。上传完成后请发送完整链接，不要只发送 8 位传输码。
          </p>

          {sending && progress && (
            <div className="upload-card">
              <div className="upload-head">
                <span className="file-name">🔐 加密上传 {file?.name}</span>
                <strong className="upload-percent">{percent}%</strong>
              </div>
              <div className="progress-bar" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
                <div className="progress-fill" style={{ width: `${percent}%` }} />
              </div>
              <div className="progress-meta">
                <span>{file ? formatBytes(file.size) : ''}</span>
                <span>{formatBytes(progress.loaded)} / {formatBytes(progress.total)}</span>
                {speed > 0 && <span>{formatBytes(speed)}/s</span>}
                {eta > 0 && <span>剩余 {formatDuration(eta)}</span>}
                <button type="button" className="btn btn-small" onClick={onCancel}>取消</button>
              </div>
            </div>
          )}
          {sendError && <p className="text-error relay-error">{sendError}</p>}
        </div>
      </li>

      <li className={`relay-step${result ? ' active done' : ''}`}>
        <div className="relay-step-head">
          <span className="relay-step-index">3</span>
          <strong>生成完整接收链接</strong>
          <span className="pairing-state">{result ? '已生成' : '等待上传'}</span>
        </div>
        <div className="relay-step-body">
          {result ? (
            <div className="relay-result-highlight">
              <div className="relay-link-primary">
                <span>完整接收链接</span>
                <CopyButton text={result.link} label="复制完整链接" />
              </div>
              <JoinQr
                url={result.link}
                displayUrl={result.link.replace(/([?&#](?:key|token|hash)=)[^&]+/g, '$1••••')}
                title="手机扫码接收（跨网络）"
                subtitle="接收方必须打开完整链接；不要只发送传输码"
              />
              <p className="relay-meta-warning">
                中继可见文件名、大小、时间、IP 等元数据；完整链接包含解密 key 和 downloadToken，请通过可信渠道发送。
              </p>
              <details className="relay-details">
                <summary>查看链接详情</summary>
                <p>传输码：<code>{result.code}</code></p>
                <p>文件名：{result.name}</p>
                <p>大小：{formatBytes(result.size)} · 分片 {result.chunks} 个</p>
                <p>有效至：{new Date(result.expiresAt).toLocaleString()}</p>
                <p className="relay-key-wrap">SHA-256：{result.hash}</p>
                <p className="relay-key-wrap">{result.link}</p>
              </details>
              <button type="button" className="btn btn-small" onClick={onReset}>再传一个</button>
            </div>
          ) : (
            <p className="hint">完成第 2 步后，这里会出现二维码、完整链接和有效期。</p>
          )}
        </div>
      </li>
    </ol>
  );
}
