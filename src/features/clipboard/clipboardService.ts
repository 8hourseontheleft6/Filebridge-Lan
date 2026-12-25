/**
 * Clipboard application service.
 *
 * Owns the clipboard sync rules: size checks, hash de-duplication, error
 * mapping (401/403 clears text, 413/429 messages), echo-loop prevention and the
 * desktop/browser clipboard split. It knows nothing about React.
 */
import {
  clearClipboard as apiClearClipboard,
  clearClipboardHistory as apiClearClipboardHistory,
  getClipboard,
  getClipboardHistory,
  setClipboardEnabled,
  setClipboardText,
} from '../../api/clipboardApi';
import type {
  ClipboardHistoryResponse,
  ClipboardSnapshot,
} from '../../api/clipboardApi';
import { ApiError } from '../../api/errors';
import { canReadBrowserText, copyBrowserText } from '../../platform/browserClipboard';
import { isTauriHost } from '../../platform/runtime';
import { tauri } from '../../platform/tauri';
import {
  CLIPBOARD_MAX_BYTES,
  clipboardByteLength,
  clipboardErrorText,
  clipboardStatusDropsText,
  clearClipboardText,
  isClipboardTextTooLarge,
  shouldPushSystemClipboard,
  shouldWriteSystemClipboard,
} from '../../lib/clipboard';
import type {
  ClipboardResult,
  SystemPullResult,
  SystemWriteResult,
} from './types';

export interface ClipboardApiPort {
  get(token: string, signal?: AbortSignal): Promise<ClipboardSnapshot>;
  setText(token: string, text: string): Promise<ClipboardSnapshot>;
  clear(token: string): Promise<ClipboardSnapshot>;
  setEnabled(token: string, enabled: boolean): Promise<ClipboardSnapshot>;
  getHistory?(token: string, signal?: AbortSignal): Promise<ClipboardHistoryResponse>;
  clearHistory?(token: string): Promise<ClipboardHistoryResponse>;
}

export interface ClipboardPlatformPort {
  readSystemText(): Promise<string | null>;
  writeSystemText(text: string): Promise<void>;
}

export const httpClipboardApi: ClipboardApiPort = {
  get: getClipboard,
  setText: setClipboardText,
  clear: apiClearClipboard,
  setEnabled: setClipboardEnabled,
  getHistory: getClipboardHistory,
  clearHistory: apiClearClipboardHistory,
};

export const tauriClipboardPlatform: ClipboardPlatformPort = {
  readSystemText: () => tauri.clipboardReadText(),
  writeSystemText: (text) => tauri.clipboardWriteText(text),
};

/** Map any failure to a user message plus whether stale text must be dropped. */
export function mapClipboardFailure(error: unknown): { message: string; dropsText: boolean } {
  if (error instanceof ApiError) {
    if (error.kind === 'timeout' || error.kind === 'network') {
      return { message: error.kind === 'timeout' ? '主机响应超时' : '暂时无法连接主机', dropsText: false };
    }
    const status = error.status ?? 0;
    return {
      message: clipboardErrorText(status, error.code),
      dropsText: clipboardStatusDropsText(status),
    };
  }
  if (error instanceof Error) {
    return { message: error.message, dropsText: false };
  }
  return { message: '文字同步失败，请稍后再试', dropsText: false };
}

/** SHA-256 hex of the UTF-8 text; empty when WebCrypto is unavailable. */
export async function hashClipboardText(text: string): Promise<string> {
  if (!globalThis.crypto?.subtle) return '';
  const bytes = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Local validation before a send; keeps 256 KiB text out of the Hub entirely. */
export function validateOutgoingText(text: string): { ok: true } | { ok: false; message: string } {
  if (!text) return { ok: false, message: '文本不能为空' };
  if (isClipboardTextTooLarge(text)) {
    return {
      ok: false,
      message: `文本 ${clipboardByteLength(text)} 字节，超过 256 KiB 限制`,
    };
  }
  return { ok: true };
}

/** Match native textarea paste: only replace the selected range, not the full draft. */
export function insertClipboardText(draft: string, start: number, end: number, incoming: string) {
  const pasted = incoming.replace(/\r\n?/g, '\n');
  const text = draft.slice(0, start) + pasted + draft.slice(end);
  if (isClipboardTextTooLarge(text)) return null;
  return { text, caret: start + pasted.length };
}

export function canToggleFromThisDevice(hostname: string): boolean {
  if (isTauriHost()) return true;
  return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(hostname);
}

export interface ClipboardService {
  load(token: string, signal?: AbortSignal): Promise<ClipboardResult<ClipboardSnapshot>>;
  sendText(token: string, text: string): Promise<ClipboardResult<ClipboardSnapshot>>;
  setEnabled(token: string, enabled: boolean): Promise<ClipboardResult<ClipboardSnapshot>>;
  clear(token: string): Promise<ClipboardResult<ClipboardSnapshot>>;
  loadHistory(token: string, signal?: AbortSignal): Promise<ClipboardResult<ClipboardHistoryResponse>>;
  clearHistory(token: string): Promise<ClipboardResult<ClipboardHistoryResponse>>;
  systemTextHash(): Promise<string | null>;
  pullSystemText(options: {
    token: string;
    hubHash: string;
    lastSystemHash: string;
    isCurrent?: () => boolean;
  }): Promise<SystemPullResult>;
  writeHubText(options: {
    desktop: boolean;
    paused: boolean;
    snapshot: ClipboardSnapshot | null;
    lastSystemHash: string;
  }): Promise<SystemWriteResult>;
  readClipboardText(desktop: boolean): Promise<ClipboardResult<string>>;
  copyText(desktop: boolean, text: string): Promise<ClipboardResult<true>>;
  hash(text: string): Promise<string>;
  maxBytes: number;
}

export function createClipboardService(
  api: ClipboardApiPort = httpClipboardApi,
  platform: ClipboardPlatformPort = tauriClipboardPlatform,
): ClipboardService {
  async function guard(run: () => Promise<ClipboardSnapshot>): Promise<ClipboardResult<ClipboardSnapshot>> {
    try {
      const value = await run();
      if (typeof value?.enabled !== 'boolean' || !Number.isSafeInteger(value.revision)
        || (value.text !== null && typeof value.text !== 'string')
        || (value.hash !== null && typeof value.hash !== 'string')) {
        throw ApiError.invalidJson();
      }
      return { ok: true, value };
    } catch (error) {
      const failure = mapClipboardFailure(error);
      const needsRefresh = error instanceof ApiError && ['timeout', 'network', 'invalid-json'].includes(error.kind);
      return { ok: false, ...failure, needsRefresh };
    }
  }

  async function guardHistory(
    run: () => Promise<ClipboardHistoryResponse>,
  ): Promise<ClipboardResult<ClipboardHistoryResponse>> {
    try {
      const value = await run();
      if (!value || !Array.isArray(value.items)) throw ApiError.invalidJson();
      return { ok: true, value };
    } catch (error) {
      const failure = mapClipboardFailure(error);
      const needsRefresh = error instanceof ApiError && ['timeout', 'network', 'invalid-json'].includes(error.kind);
      return { ok: false, ...failure, needsRefresh };
    }
  }

  const emptyHistory = (): ClipboardHistoryResponse => ({
    items: [],
    maxItems: 50,
    maxTotalBytes: 4 * 1024 * 1024,
  });

  return {
    maxBytes: CLIPBOARD_MAX_BYTES,

    load: (token, signal) => guard(() => api.get(token, signal)),

    sendText: (token, text) => {
      const validation = validateOutgoingText(text);
      if (!validation.ok) {
        return Promise.resolve({ ok: false, message: validation.message, dropsText: false });
      }
      return guard(() => api.setText(token, text));
    },

    setEnabled: (token, enabled) => guard(() => api.setEnabled(token, enabled)),

    clear: (token) => guard(() => api.clear(token)),

    loadHistory: (token, signal) => api.getHistory
      ? guardHistory(() => api.getHistory!(token, signal))
      : Promise.resolve({ ok: true, value: emptyHistory() }),

    clearHistory: (token) => api.clearHistory
      ? guardHistory(() => api.clearHistory!(token))
      : Promise.resolve({ ok: true, value: emptyHistory() }),

    async systemTextHash() {
      try {
        const value = await platform.readSystemText();
        return value && !isClipboardTextTooLarge(value) ? await hashClipboardText(value) : '';
      } catch {
        // A busy clipboard must not prevent an explicit send or clear.
        return null;
      }
    },

    async pullSystemText({ token, hubHash, lastSystemHash, isCurrent }): Promise<SystemPullResult> {
      let value: string | null;
      try {
        value = await platform.readSystemText();
      } catch (error) {
        return { kind: 'failed', message: `读取系统剪贴板失败：${String(error)}`, dropsText: false };
      }
      if (!value) return { kind: 'skipped', systemHash: '' };
      if (isClipboardTextTooLarge(value)) {
        return {
          kind: 'failed',
          message: `系统剪贴板文本 ${clipboardByteLength(value)} 字节，超过 256 KiB，未同步`,
          dropsText: false,
        };
      }
      const hash = await hashClipboardText(value);
      if (isCurrent && !isCurrent()) return { kind: 'skipped' };
      if (!shouldPushSystemClipboard({
        bytes: clipboardByteLength(value),
        hash,
        hubHash,
        lastSystemHash,
      })) {
        return { kind: 'skipped', systemHash: hash };
      }
      const result = await guard(() => api.setText(token, value as string));
      if (!result.ok) {
        return { kind: 'failed', message: result.message, dropsText: result.dropsText };
      }
      return { kind: 'pushed', snapshot: result.value, systemHash: hash };
    },

    async writeHubText({ desktop, paused, snapshot, lastSystemHash }): Promise<SystemWriteResult> {
      const text = snapshot?.text || '';
      if (!shouldWriteSystemClipboard({
        desktop,
        enabled: Boolean(snapshot?.enabled),
        paused,
        text,
        hubHash: snapshot?.hash ?? null,
        source: snapshot?.source ?? null,
        lastSystemHash,
      })) {
        return { kind: 'skipped' };
      }
      try {
        await platform.writeSystemText(text);
      } catch (error) {
        return { kind: 'failed', message: `写入系统剪贴板失败：${String(error)}` };
      }
      return { kind: 'written', systemHash: snapshot?.hash || '' };
    },

    async readClipboardText(desktop): Promise<ClipboardResult<string>> {
      let value: string | null;
      try {
        if (desktop) value = await platform.readSystemText();
        else if (canReadBrowserText()) value = await navigator.clipboard.readText();
        else return { ok: false, message: '请在输入框内粘贴文字', dropsText: false };
      } catch {
        return { ok: false, message: desktop ? '无法读取系统剪贴板' : '未能读取剪贴板，请在输入框内粘贴文字', dropsText: false };
      }
      if (!value) return { ok: false, message: '剪贴板中没有可用的文字', dropsText: false };
      const validation = validateOutgoingText(value);
      if (!validation.ok) return { ok: false, message: validation.message, dropsText: false };
      return { ok: true, value };
    },

    async copyText(desktop, text): Promise<ClipboardResult<true>> {
      try {
        if (desktop) await platform.writeSystemText(text);
        else if (!(await copyBrowserText(text))) {
          return { ok: false, message: '请长按收到的文字或按 Ctrl+C 手动复制', dropsText: false };
        }
        return { ok: true, value: true };
      } catch {
        return {
          ok: false,
          message: '写入剪贴板失败，请手动复制',
          dropsText: false,
        };
      }
    },

    hash: hashClipboardText,
  };
}

export { clearClipboardText };
