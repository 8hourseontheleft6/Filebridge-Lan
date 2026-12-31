import { useState } from 'react';
import { Icon } from './Icon';
import {
  clipboardHistoryPreview,
  groupClipboardHistoryByDevice,
} from '../features/clipboard/clipboardHistory';
import { useClipboardPanelPreferences } from '../features/clipboard/useClipboardPanelPreferences';
import { formatUploadTime } from '../lib/format';
import type { ClipboardHistoryEntry } from '../features/clipboard/types';

interface ClipboardHistoryProps {
  entries: ClipboardHistoryEntry[];
  loading: boolean;
  busy: boolean;
  copiedId: string;
  disabled: boolean;
  onCopy: (entry: ClipboardHistoryEntry) => void;
  onClear: () => void;
}

function kindLabel(kind: string): string {
  if (kind === 'local') return '本机';
  if (kind === 'desktop') return '已匹配电脑';
  if (kind === 'browser') return '浏览器';
  return '设备';
}

function HistoryItem({
  entry,
  copied,
  disabled,
  onCopy,
}: {
  entry: ClipboardHistoryEntry;
  copied: boolean;
  disabled: boolean;
  onCopy: (entry: ClipboardHistoryEntry) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const long = entry.text.length > 280;
  const body = expanded ? entry.text : clipboardHistoryPreview(entry.text);
  const time = formatUploadTime(entry.lastSeenAt) || new Date(entry.lastSeenAt).toLocaleTimeString();

  return (
    <div className="clipboard-history-item">
      <div className="clipboard-history-item-head">
        <time dateTime={new Date(entry.lastSeenAt).toISOString()}>{time}</time>
        <div className="clipboard-history-item-actions">
          {long && (
            <button type="button" className="btn btn-small btn-ghost" onClick={() => setExpanded((value) => !value)}>
              {expanded ? '收起' : '查看'}
            </button>
          )}
          <button
            type="button"
            className="btn btn-small btn-ghost"
            disabled={disabled}
            aria-label={`复制 ${time} 的共享文字`}
            onClick={() => onCopy(entry)}
          >
            <Icon name={copied ? 'check' : 'copy'} size={13} /> {copied ? '已复制' : '复制'}
          </button>
        </div>
      </div>
      <pre className="clipboard-history-text" dir="auto">{body}</pre>
    </div>
  );
}

export function ClipboardHistory({
  entries,
  loading,
  busy,
  copiedId,
  disabled,
  onCopy,
  onClear,
}: ClipboardHistoryProps) {
  const groups = groupClipboardHistoryByDevice(entries);
  const { collapsed, setCollapsed } = useClipboardPanelPreferences();

  return (
    <section className="clipboard-history" aria-labelledby="clipboard-history-title">
      <div className="clipboard-history-head">
        <div>
          <h3 id="clipboard-history-title">共享历史</h3>
          <span className="hint">
            {entries.length > 0 ? `${entries.length} 条记录 · 按来源设备分组` : '按来源设备保留最近文字'}
          </span>
        </div>
        <div className="clipboard-history-head-actions">
          <button
            type="button"
            className="btn btn-small btn-ghost clipboard-history-clear"
            style={{ visibility: collapsed ? 'hidden' : undefined }}
            disabled={collapsed || disabled || busy || entries.length === 0}
            onClick={onClear}
          >
            {busy ? '清空中…' : '清空历史'}
          </button>
          <button
            type="button"
            className="btn btn-small btn-ghost clipboard-history-toggle"
            aria-expanded={!collapsed}
            aria-controls="clipboard-history-body"
            title={collapsed ? '展开共享历史' : '收起共享历史'}
            onClick={() => setCollapsed(!collapsed)}
          >
            {collapsed ? '展开' : '收起'}
            <Icon name="chevron-down" size={14} className="clipboard-history-chevron" />
          </button>
        </div>
      </div>

      <div
        id="clipboard-history-body"
        className={`clipboard-history-body disclosure${collapsed ? '' : ' is-open'}`}
        inert={collapsed}
      >
        <div className="disclosure-inner">
          {loading && entries.length === 0 ? (
            <div className="clipboard-history-empty"><span className="loading-dot" /> 正在读取共享历史…</div>
          ) : entries.length === 0 ? (
            <p className="clipboard-history-empty">发送或接收文字后，会在这里按设备保留最近记录。</p>
          ) : (
            <div className={`clipboard-device-lanes${groups.length === 1 ? ' single' : ''}`}>
              {groups.map((group) => (
                <section className="clipboard-device-lane" key={group.id} aria-label={`${group.name} 的共享历史`}>
                  <div className="clipboard-device-head">
                    <span className="clipboard-device-icon" aria-hidden><Icon name="device" size={15} /></span>
                    <div className="clipboard-device-name">
                      <strong title={group.name}>{group.name}</strong>
                      <span>
                        {kindLabel(group.kind)} · {group.items.length} 条 · 最近
                        {' '}{formatUploadTime(group.latest.lastSeenAt) || new Date(group.latest.lastSeenAt).toLocaleTimeString()}
                      </span>
                    </div>
                  </div>
                  <div className="clipboard-history-list">
                    {group.items.map((entry) => (
                      <HistoryItem
                        key={entry.id}
                        entry={entry}
                        copied={copiedId === entry.id}
                        disabled={disabled || busy}
                        onCopy={onCopy}
                      />
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
