import { useEffect } from 'react';
import { isTauriHost } from '../platform/runtime';
import { usePresenceList } from '../lib/usePresence';
import { Icon } from '../components/Icon';
import { useNearbyComputers } from '../features/connection/useNearbyComputers';
import { usePeerConnect, type PeerSession } from '../features/connection/usePeerConnect';
import type { NearbyPeer } from '../features/connection/types';

interface NearbyComputersProps {
  onConnect: (peer: NearbyPeer, session: PeerSession) => void;
  activePeerId?: string | null;
  activeState?: 'waiting' | 'connected';
  enabled?: boolean;
  invalidateSession?: { peerId: string; nonce: number } | null;
}

export function NearbyComputers({
  onConnect,
  activePeerId = null,
  activeState = 'waiting',
  enabled = true,
  invalidateSession = null,
}: NearbyComputersProps) {
  const desktop = isTauriHost();
  const controller = useNearbyComputers(desktop);
  const peerConnect = usePeerConnect(desktop && enabled, controller.peers, onConnect);
  const peerRows = usePresenceList(controller.peers, (peer) => peer.id);

  useEffect(() => {
    if (invalidateSession) peerConnect.invalidate(invalidateSession.peerId);
  }, [invalidateSession, peerConnect.invalidate]);

  if (!desktop) return null;

  const serviceError = controller.discovery?.status === 'error'
    ? (controller.discovery.currentError || controller.discovery.lastError || '发现服务启动失败')
    : controller.error
      ? '发现服务不可用'
      : '';
  const currentError = controller.discovery?.currentError;

  return (
    <article className="card nearby-card">
      <div className="card-head">
        <div>
          <h2>附近电脑</h2>
          <p>同网段已启动的 Filebridge 电脑。</p>
        </div>
        <div className="card-actions">
          {controller.peers.length > 0 && <span className="count-badge">{controller.peers.length}</span>}
          <button
            type="button"
            className="btn btn-ghost btn-icon-round"
            aria-label="刷新附近电脑"
            title="刷新"
            onClick={() => { controller.spinRefresh(); void controller.refresh(); }}
          >
            <Icon name="refresh" size={14} className={controller.spinning ? 'is-spinning' : undefined} />
          </button>
        </div>
      </div>

      {controller.scanning ? (
        <div className="nearby-empty">
          <span className="loading-dot" />
          <span>正在查找电脑…</span>
        </div>
      ) : serviceError ? (
        <div className="nearby-empty nearby-error">
          <span>{serviceError}</span>
          <span>可用 IP 或配对码连接。</span>
        </div>
      ) : controller.peers.length === 0 && peerRows.length === 0 ? (
        <div className="nearby-empty">
          <span>暂未发现其他电脑</span>
        </div>
      ) : (
        <div className="nearby-list">
          {peerRows.map(({ key, item: peer, leaving }) => {
            const session = peerConnect.sessions[peer.id];
            const ready = Boolean(session && session.expiresAt > Date.now() + 5_000);
            const displayName = peer.name?.trim() || '未命名电脑';
            return (
              <div className={`reveal${leaving ? ' is-leaving' : ''}`} key={key} aria-hidden={leaving || undefined}>
                <div className="nearby-row">
                  <span className="nearby-icon" aria-hidden><Icon name="device" size={16} /></span>
                  <div className="nearby-main">
                    <strong title={displayName}>{displayName}</strong>
                    <span>{peer.ip}:{peer.port} · v{peer.version}</span>
                  </div>
                  {activePeerId === peer.id ? (
                    <span className={`nearby-state ${activeState}`}>
                      {activeState === 'connected' ? '已连接' : '等待确认…'}
                    </span>
                  ) : peerConnect.pendingPeerId === peer.id ? (
                    <span className="nearby-state waiting">等待确认…</span>
                  ) : (
                    <>
                      {ready && session && (
                        <span className="nearby-auto-badge">
                          {session.automatic ? '已自动连接' : session.remembered ? '已匹配' : '已连接'}
                        </span>
                      )}
                      <button
                        type="button"
                        className="btn btn-primary btn-small"
                        aria-label={`${ready ? '打开' : '连接'} ${displayName}`}
                        onClick={() => {
                          if (ready && session) onConnect(peer, session);
                          else void peerConnect.connect(peer);
                        }}
                        disabled={peerConnect.connectingPeerId === peer.id}
                      >
                        {peerConnect.connectingPeerId === peer.id ? '连接中…' : ready ? '打开' : '连接'}
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {!controller.scanning && !serviceError && currentError && (
        <p className="nearby-warning">发现异常：{currentError}</p>
      )}
      {peerConnect.error && (
        <p className="nearby-warning nearby-connect-error" role="status">
          {peerConnect.error}
        </p>
      )}
    </article>
  );
}
