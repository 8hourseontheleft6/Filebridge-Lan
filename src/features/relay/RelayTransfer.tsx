import { RelayReceivePanel } from './RelayReceivePanel';
import { RelaySendPanel } from './RelaySendPanel';
import type { RelayLink } from './types';
import { useRelayTransfer } from './useRelayTransfer';

interface RelayTransferProps {
  initialLink?: RelayLink | null;
  standalone?: boolean;
}

/** Experimental cross-network relay page; all transfer work lives in the controller. */
export function RelayTransfer({ initialLink, standalone = false }: RelayTransferProps) {
  const relay = useRelayTransfer(initialLink);
  return (
    <section className={`panel relay-panel${standalone ? ' relay-panel-standalone' : ''}`}>
      <div className="panel-head">
        <h2>{initialLink ? '跨网络中继 · 接收' : '跨网络中继'}</h2>
        <span className="chip chip-warn">实验性</span>
      </div>

      {standalone && (
        <p className="relay-disclaimer" role="note">实验性 · 自建 HTTPS Relay · 尚未完成真实跨网络验证</p>
      )}

      {relay.showTabs && (
        <div className="relay-tabs" role="tablist" aria-label="跨网络传输方式">
          <button
            type="button"
            className={`btn btn-small${relay.tab === 'send' ? ' btn-primary' : ''}`}
            onClick={() => relay.setTab('send')}
            role="tab"
            aria-selected={relay.tab === 'send'}
          >
            发送
          </button>
          <button
            type="button"
            className={`btn btn-small${relay.tab === 'receive' ? ' btn-primary' : ''}`}
            onClick={() => relay.setTab('receive')}
            role="tab"
            aria-selected={relay.tab === 'receive'}
          >
            接收
          </button>
        </div>
      )}

      {relay.tab === 'send' && !initialLink && (
        <RelaySendPanel
          relayBase={relay.relayBase}
          relayAccessToken={relay.relayAccessToken}
          baseSaved={relay.baseSaved}
          configIssue={relay.configIssue}
          relayReady={relay.relayReady}
          localRelay={relay.localRelay}
          file={relay.file}
          sending={relay.sending}
          progress={relay.sendProgress}
          percent={relay.sendPercent}
          speed={relay.sendSpeed}
          eta={relay.sendEta}
          sendError={relay.sendError}
          result={relay.result}
          canUpload={relay.canUpload}
          onRelayBaseChange={relay.setRelayBase}
          onRelayAccessTokenChange={relay.updateRelayAccessToken}
          onSaveBase={relay.saveBase}
          onSelectFile={relay.selectFile}
          onStart={() => void relay.startSend()}
          onCancel={relay.cancelSend}
          onReset={relay.resetSend}
        />
      )}

      {relay.tab === 'receive' && (
        <RelayReceivePanel
          autoOpen={!initialLink}
          receiveCode={relay.receiveCode}
          receiveKey={relay.receiveKey}
          receiveToken={relay.receiveToken}
          receiveHash={relay.receiveHash}
          meta={relay.meta}
          loadingMeta={relay.loadingMeta}
          receiving={relay.receiving}
          progress={relay.receiveProgress}
          percent={relay.receivePercent}
          speed={relay.receiveSpeed}
          eta={relay.receiveEta}
          receiveError={relay.receiveError}
          saved={relay.saved}
          onCodeChange={relay.setReceiveCode}
          onKeyChange={relay.setReceiveKey}
          onTokenChange={relay.setReceiveToken}
          onHashChange={relay.setReceiveHash}
          onLoadMeta={() => void relay.loadMeta()}
          onStart={() => void relay.startReceive()}
          onCancel={relay.cancelReceive}
        />
      )}
    </section>
  );
}
