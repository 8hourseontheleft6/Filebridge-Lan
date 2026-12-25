import type { ClipboardHistoryEntry, ClipboardSourceDevice } from './types';

export interface ClipboardDeviceGroup {
  id: string;
  name: string;
  kind: string;
  latest: ClipboardHistoryEntry;
  items: ClipboardHistoryEntry[];
}

export function sourceDeviceOf(entry: ClipboardHistoryEntry): ClipboardSourceDevice {
  if (entry.sourceDevice?.name?.trim()) return entry.sourceDevice;
  return {
    id: entry.sourceDevice?.id || 'remote',
    name: entry.sourceDevice?.kind === 'desktop' ? '已匹配电脑' : '连接设备',
    kind: entry.sourceDevice?.kind || (entry.source === 'desktop' ? 'local' : 'browser'),
  };
}

/** Group newest-first history into stable device lanes. */
export function groupClipboardHistoryByDevice(items: ClipboardHistoryEntry[]): ClipboardDeviceGroup[] {
  const groups = new Map<string, ClipboardDeviceGroup>();
  for (const entry of items) {
    const device = sourceDeviceOf(entry);
    const id = device.id || device.name;
    const group = groups.get(id);
    if (group) {
      group.items.push(entry);
      if (entry.lastSeenAt > group.latest.lastSeenAt) {
        group.latest = entry;
        group.name = device.name;
      }
    } else {
      groups.set(id, {
        id,
        name: device.name,
        kind: device.kind,
        latest: entry,
        items: [entry],
      });
    }
  }
  return [...groups.values()].sort((a, b) => b.latest.lastSeenAt - a.latest.lastSeenAt);
}

export function clipboardHistoryPreview(text: string, maxChars = 280): string {
  const compact = text.replace(/\r\n?/g, '\n');
  return compact.length > maxChars ? `${compact.slice(0, maxChars)}…` : compact;
}
