import { useEffect, useState } from 'react';
import { useSettings } from '../features/settings/useSettings';
import { InfoTip } from './InfoTip';
import { Icon } from './Icon';
import { BrandMark } from './BrandMark';
import { useTrustedDevices } from '../features/connection/useTrustedDevices';
import { shortFingerprint, trustedDeviceMeta } from '../features/connection/trustService';

interface SettingsPanelProps {
  onClose: () => void;
  showHashes: boolean;
  onShowHashesChange: (value: boolean) => void;
}

export function SettingsPanel({ onClose, showHashes, onShowHashesChange }: SettingsPanelProps) {
  const settings = useSettings();
  const trusted = useTrustedDevices(settings.desktop);
  const [aboutOpen, setAboutOpen] = useState(false);
  const { desktop, draft, busy, message, error } = settings;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <section className="settings-page" aria-labelledby="settings-title">
      <article className="card settings-section">
        <div className="card-head">
          <div>
            <h2>下载目录</h2>
            <p>选择保存文件时使用的电脑目录。</p>
          </div>
        </div>

        {!desktop ? (
          <p className="hint">
            自定义下载路径只在桌面版可用；当前浏览器会使用浏览器默认下载目录。
          </p>
        ) : (
          <>
            <label className="field-label" htmlFor="download-dir">电脑端下载目录</label>
            <div className="path-row">
              <input
                id="download-dir"
                className="input"
                value={draft}
                onChange={(event) => settings.setDraft(event.target.value)}
                placeholder="例如 C:\Users\你\Downloads"
                spellCheck={false}
              />
              <button type="button" className="btn btn-small" onClick={() => void settings.chooseFolder()} disabled={busy}>
                选择…
              </button>
            </div>
            <p className="hint settings-note">
              保存时复制到指定目录
              <InfoTip text="同名且大小相同的文件不会重复下载。手机打不开时，请确认 Windows 防火墙允许 Filebridge-Lan 访问专用网络；详见项目 README 的“手机打不开”一节。" />
            </p>
            <div className="settings-actions">
              <button type="button" className="btn btn-small" onClick={() => void settings.openFolder()} disabled={busy}>
                打开文件夹
              </button>
              <button type="button" className="btn btn-small" onClick={() => void settings.reset()} disabled={busy}>
                恢复默认
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void settings.save()} disabled={busy || !draft.trim()}>
                {busy ? '处理中…' : '保存'}
              </button>
            </div>
          </>
        )}

        {message && (
          <p className="modal-message success" role="status">
            <Icon name="check" size={14} /> {message}
          </p>
        )}
        {error && (
          <p className="modal-message error" role="alert">
            <Icon name="alert" size={14} /> {error}
          </p>
        )}
      </article>

      <article className="card settings-section">
        <div className="card-head">
          <div>
            <h2>文件列表</h2>
            <p>选择文件条目中显示的附加信息。</p>
          </div>
        </div>
        <label className="settings-choice" htmlFor="show-file-hashes">
          <input
            id="show-file-hashes"
            type="checkbox"
            checked={showHashes}
            onChange={(event) => onShowHashesChange(event.target.checked)}
          />
          <span className="settings-choice-copy">
            <strong>显示 SHA-256 哈希</strong>
            <small>默认隐藏。打开后在文件大小后显示前 10 位摘要，仍保持列表紧凑。</small>
          </span>
        </label>
      </article>

      <article className="card settings-section">
        <div className="card-head">
          <div>
            <h2>已匹配设备</h2>
            <p>主机明确批准并选择记住的电脑；自动连接可逐台关闭或立即忘记。</p>
          </div>
          {settings.desktop && (
            <button
              type="button"
              className="btn btn-ghost btn-icon-round"
              aria-label="刷新已匹配设备"
              title="刷新"
              onClick={() => void trusted.refresh()}
              disabled={trusted.loading}
            >
              <Icon name="refresh" size={14} />
            </button>
          )}
        </div>
        {settings.desktop && (
          <label className="settings-choice trusted-global-choice" htmlFor="auto-connect-enabled">
            <input
              id="auto-connect-enabled"
              type="checkbox"
              checked={trusted.autoConnectEnabled}
              disabled={trusted.busyFingerprint === '*'}
              onChange={(event) => void trusted.setAutoConnectEnabled(event.target.checked)}
            />
            <span className="settings-choice-copy">
              <strong>启用自动连接</strong>
              <small>关闭后，所有已匹配电脑都回到主机显式批准；下方逐台开关仍会保留。</small>
            </span>
          </label>
        )}
        {!settings.desktop ? (
          <p className="hint">已匹配设备使用桌面客户端的本地设备密钥；浏览器页面不保存长期身份。</p>
        ) : trusted.loading && trusted.devices.length === 0 ? (
          <div className="nearby-empty"><span className="loading-dot" /><span>正在读取已匹配设备…</span></div>
        ) : trusted.devices.length === 0 ? (
          <p className="hint">还没有已匹配设备。另一台电脑请求连接时，勾选“记住此设备”后会出现在这里。</p>
        ) : (
          <div className="trusted-list">
            {trusted.devices.map((device) => {
              const busy = trusted.busyFingerprint === device.fingerprint;
              return (
                <div className="trusted-row" key={device.fingerprint}>
                  <span className="trusted-icon" aria-hidden><Icon name="device" size={16} /></span>
                  <div className="trusted-main">
                    <strong>{device.name}</strong>
                    <span>
                      指纹 {shortFingerprint(device.fingerprint)} · {trustedDeviceMeta(device)}
                    </span>
                  </div>
                  <div className="trusted-actions">
                    <label className="trusted-toggle">
                      <input
                        type="checkbox"
                        checked={device.autoConnect}
                        disabled={busy}
                        onChange={(event) => void trusted.setAutoConnect(device.fingerprint, event.target.checked)}
                      />
                      <span>自动连接</span>
                    </label>
                    <button
                      type="button"
                      className="btn btn-small"
                      disabled={busy}
                      onClick={() => {
                        const next = window.prompt('给这台已匹配设备命名', device.name);
                        if (next?.trim()) void trusted.rename(device.fingerprint, next);
                      }}
                    >
                      重命名
                    </button>
                    <button
                      type="button"
                      className="btn btn-small btn-danger-ghost"
                      disabled={busy}
                      onClick={() => {
                        if (!window.confirm(`忘记「${device.name}」？本机发给该设备的短期授权会立即失效。`)) return;
                        void trusted.forget(device.fingerprint);
                      }}
                    >
                      忘记
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {trusted.error && <p className="modal-message error" role="alert"><Icon name="alert" size={14} /> {trusted.error}</p>}
      </article>

      <article className="card about-card settings-about">
        <div className="about-head">
          <BrandMark variant="app" size={38} className="about-mark" />
          <div>
            <strong>Filebridge-Lan</strong>
            <span>版本 1.7.0 Preview 3</span>
          </div>
          <button
            type="button"
            className="btn btn-small"
            aria-expanded={aboutOpen}
            onClick={() => setAboutOpen((value) => !value)}
          >
            {aboutOpen ? '收起' : '详细信息'}
          </button>
        </div>

        {aboutOpen && (
          <div className="about-details">
            <p className="about-intro">
              手机扫码即可在同一 WiFi 下收发文件。所有文件只在本机处理，不经过 FileBridge 云端。
            </p>
            <dl className="about-facts">
              <div>
                <dt>传输</dt>
                <dd>HTTP 直传 · SHA-256 · Range 下载 · SSE 进度</dd>
              </div>
              <div>
                <dt>存储</dt>
                <dd>电脑 Downloads/Filebridge-Lan；保存时复制到下载目录</dd>
              </div>
              <div>
                <dt>安全</dt>
                <dd>局域网为 HTTP + 访问码；跨网络中继为实验性 AES-256-GCM 端到端加密</dd>
              </div>
            </dl>
            <p className="about-note">
              跨网络中继尚未完成真实 WAN 验证，请只在可信网络内使用局域网直传。
            </p>
            <button type="button" className="about-link" onClick={() => void settings.openProject()}>
              GitHub 项目与更新 ↗
            </button>
          </div>
        )}
      </article>
    </section>
  );
}
