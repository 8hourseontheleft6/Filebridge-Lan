import { useConnectRequest } from '../features/connection/useConnectRequest';
import { Icon } from '../components/Icon';

interface ConnectPanelProps {
  onConnected: (token: string, expiresAt: number) => void;
  autoConnect?: boolean;
}

export function ConnectPanel({ onConnected, autoConnect = false }: ConnectPanelProps) {
  const controller = useConnectRequest(onConnected, autoConnect);
  const { phase, error, remaining, deviceName, waiting, failed } = controller;
  const remainingPercent = Math.max(0, Math.min(100, Math.round((remaining / 60) * 100)));

  return (
    <div className={`connect-request-panel${waiting ? ' waiting' : ''}${failed ? ' failed' : ''}`}>
      <div className="connect-request-head">
        <span className="connect-request-icon" aria-hidden><Icon name="device" size={18} /></span>
        <div className="connect-request-copy">
          <span className="connect-request-kicker">
            {phase === 'waiting' ? '等待确认' : failed ? '未获批准' : '浏览器连接'}
          </span>
          <h3>{phase === 'waiting' ? '等待主机允许' : failed ? '连接请求未通过' : '请求主机允许连接'}</h3>
          {phase === 'waiting' ? (
            <p>正在等待主机确认 <strong>{deviceName}</strong>，约 {remaining} 秒后过期。</p>
          ) : failed ? (
            <p>可以重新发起请求，主机仍需确认。</p>
          ) : (
            <p>主机在 Filebridge 窗口中确认后才会建立连接。</p>
          )}
        </div>
      </div>
      {phase === 'waiting' && (
        <div
          className="connect-wait-progress"
          role="progressbar"
          aria-label="剩余确认时间"
          aria-valuemin={0}
          aria-valuemax={60}
          aria-valuenow={remaining}
        >
          <span style={{ width: `${remainingPercent}%` }} />
        </div>
      )}
      {error && <p className="connect-error" role="alert">{error}</p>}
      <div className="connect-request-actions">
        <span className="connect-device-tag">{deviceName}</span>
        <button
          type="button"
          className="btn btn-primary btn-small connect-action"
          onClick={() => void controller.start()}
          disabled={waiting}
        >
          {phase === 'creating' ? '发送中…' : waiting ? '等待确认…' : failed ? '重新请求' : '请求主机允许'}
        </button>
      </div>
    </div>
  );
}
