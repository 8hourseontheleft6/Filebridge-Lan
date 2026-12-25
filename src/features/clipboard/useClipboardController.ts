/**
 * Clipboard controller.
 *
 * Owns the polling lifecycles (2 s Hub poll, 2.5 s system-clipboard pull), the
 * token-change reset and all action wiring. The panel
 * only renders state and owns the text draft.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import type {
  ClipboardHistoryEntry,
  ClipboardHistoryResponse,
  ClipboardResult,
  ClipboardSnapshot,
} from './types';
import {
  createClipboardService,
  hashClipboardText,
  canToggleFromThisDevice,
  validateOutgoingText,
  type ClipboardService,
} from './clipboardService';

const HUB_POLL_MS = 2000;
const SYSTEM_POLL_MS = 2500;
const COPIED_RESET_MS = 1800;
type Action = 'send' | 'clear' | 'toggle';

export interface ClipboardControllerOptions {
  token: string;
  desktop: boolean;
  online: boolean | null;
  publicPaused: boolean;
  hostname: string;
  service?: ClipboardService;
}

export interface ClipboardController {
  snapshot: ClipboardSnapshot | null;
  enabled: boolean;
  text: string;
  stale: boolean;
  refreshFailed: boolean;
  /** True when sync must not run (public gate, offline or unknown connection). */
  paused: boolean;
  canToggle: boolean;
  busy: boolean;
  action: Action | null;
  copied: boolean;
  copiedHistoryId: string;
  history: ClipboardHistoryEntry[];
  historyLimits: Pick<ClipboardHistoryResponse, 'maxItems' | 'maxTotalBytes'>;
  historyLoading: boolean;
  historyBusy: boolean;
  notice: string;
  error: string;
  dismissNotice(): void;
  /** Increments whenever the panel must drop its draft (session/text reset). */
  resetKey: number;
  /** Hard text limit for the UI counter. */
  maxBytes: number;
  toggle(): Promise<boolean>;
  send(text: string): Promise<boolean>;
  clear(): Promise<boolean>;
  copyLatest(): Promise<boolean>;
  copyHistory(entry: ClipboardHistoryEntry): Promise<boolean>;
  clearHistory(): Promise<boolean>;
  refreshHistory(): Promise<void>;
  /** Reads the clipboard (desktop command or browser API) into the draft. */
  readClipboard(): Promise<ClipboardResult<string> | null>;
  retry(): void;
}

export function useClipboardController({
  token,
  desktop,
  online,
  publicPaused,
  hostname,
  service,
}: ClipboardControllerOptions): ClipboardController {
  const [clipboard] = useState(() => service ?? createClipboardService());
  const [snapshot, setSnapshot] = useState<ClipboardSnapshot | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [action, setAction] = useState<Action | null>(null);
  const [loadError, setLoadError] = useState('');
  const [resuming, setResuming] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copiedHistoryId, setCopiedHistoryId] = useState('');
  const [history, setHistory] = useState<ClipboardHistoryEntry[]>([]);
  const [historyLimits, setHistoryLimits] = useState({ maxItems: 50, maxTotalBytes: 4 * 1024 * 1024 });
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [resetKey, setResetKey] = useState(0);
  const snapshotRef = useRef<ClipboardSnapshot | null>(null);
  const lastSystemHashRef = useRef('');
  const activePull = useRef<ReturnType<ClipboardService['pullSystemText']> | null>(null);
  const writingSystem = useRef(false);
  const draftChanged = useRef(false);
  const pendingAction = useRef<Action | null>(null);
  const sessionRevision = useRef(0);
  const activeLoad = useRef<AbortController | null>(null);
  const refreshAfterAction = useRef(false);
  const loadRevision = useRef(0);
  const copiedTimerRef = useRef<number | null>(null);
  const historyTimerRef = useRef<number | null>(null);
  const historyRequestRef = useRef<AbortController | null>(null);
  const historyLoadedRef = useRef(false);
  const historyRevisionRef = useRef(0);

  const paused = !token || publicPaused || online !== true;
  const enabled = !paused && Boolean(snapshot?.enabled);
  const stale = resuming || !!loadError;
  const text = enabled ? snapshot?.text || '' : '';
  const canToggle = desktop || canToggleFromThisDevice(hostname);

  const applySnapshot = useCallback((next: ClipboardSnapshot) => {
    setLoadError('');
    const prev = snapshotRef.current;
    // Unchanged polls must not invalidate a slow native clipboard read.
    if (prev?.revision === next.revision && prev.enabled === next.enabled && prev.hash === next.hash) return;
    loadRevision.current++;
    snapshotRef.current = next;
    setSnapshot(next);
    setNotice('');
    if (!next.enabled) {
      setError('');
    }
  }, []);

  const dropText = useCallback((message: string) => {
    setAction(null);
    setResuming(false);
    loadRevision.current++;
    snapshotRef.current = null;
    setSnapshot(null);
    setNotice('');
    setError('');
    setLoadError(message);
    setResetKey((value) => value + 1);
    historyRequestRef.current?.abort();
    historyRequestRef.current = null;
    historyLoadedRef.current = false;
    historyRevisionRef.current++;
    setHistory([]);
    setCopiedHistoryId('');
  }, []);

  const cancelLoad = useCallback(() => {
    activeLoad.current?.abort();
    activeLoad.current = null;
  }, []);

  const loadHistory = useCallback(async () => {
    if (paused || !token) return;
    historyRequestRef.current?.abort();
    const request = new AbortController();
    historyRequestRef.current = request;
    const revision = ++historyRevisionRef.current;
    const session = sessionRevision.current;
    setHistoryLoading(true);
    const result = await clipboard.loadHistory(token, request.signal);
    if (historyRequestRef.current !== request) return;
    historyRequestRef.current = null;
    if (revision !== historyRevisionRef.current || session !== sessionRevision.current) return;
    setHistoryLoading(false);
    if (result.ok) {
      historyLoadedRef.current = true;
      setHistory(result.value.items);
      setHistoryLimits({
        maxItems: result.value.maxItems,
        maxTotalBytes: result.value.maxTotalBytes,
      });
      return;
    }
    if (result.dropsText) {
      setHistory([]);
      historyLoadedRef.current = false;
    } else {
      setError(result.message);
    }
  }, [clipboard, paused, token]);

  const load = useCallback(async () => {
    if (paused || activeLoad.current || pendingAction.current || (!desktop && document.hidden)) return;
    const request = new AbortController();
    activeLoad.current = request;
    const revision = loadRevision.current;
    const result = await clipboard.load(token, request.signal);
    if (activeLoad.current !== request) return;
    activeLoad.current = null;
    if (revision !== loadRevision.current) return;
    setResuming(false);
    if (result.ok) {
      const previous = snapshotRef.current;
      const changed = !previous
        || previous.revision !== result.value.revision
        || previous.enabled !== result.value.enabled
        || previous.hash !== result.value.hash;
      applySnapshot(result.value);
      if (changed || !historyLoadedRef.current) void loadHistory();
      return;
    }
    if (result.dropsText) {
      dropText(result.message);
      return;
    }
    setLoadError(result.message);
  }, [applySnapshot, clipboard, desktop, dropText, loadHistory, paused, token]);

  // A new connection must never inherit the previous one's text.
  useEffect(() => {
    dropText('');
    lastSystemHashRef.current = '';
  }, [dropText, token]);

  // Hub polling: only while the session is online and not paused.
  useEffect(() => {
    if (paused) {
      dropText('');
      return;
    }
    let timer: number | undefined;
    const schedule = () => {
      window.clearInterval(timer);
      cancelLoad();
      if (!desktop && document.hidden) {
        setResuming(true);
        setNotice('');
        setCopied(false);
        return;
      }
      if (pendingAction.current) refreshAfterAction.current = true;
      else void load();
      timer = window.setInterval(() => { void load(); }, HUB_POLL_MS);
    };
    if (!desktop) document.addEventListener('visibilitychange', schedule);
    schedule();
    return () => {
      sessionRevision.current++;
      cancelLoad();
      refreshAfterAction.current = false;
      activePull.current = null;
      pendingAction.current = null;
      loadRevision.current++;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [cancelLoad, desktop, dropText, load, paused]);

  // Desktop -> Hub: read the system clipboard only when it can be synced.
  useEffect(() => {
    if (!desktop || !enabled || paused || stale) return;
    let active = true;
    const pullSystem = async () => {
      if (!active || pendingAction.current || activePull.current || writingSystem.current || !document.hasFocus()) return;
      const revision = loadRevision.current;
      const isCurrent = () => active && !pendingAction.current && !writingSystem.current && revision === loadRevision.current;
      const pull = clipboard.pullSystemText({
        token,
        hubHash: snapshotRef.current?.hash || '',
        lastSystemHash: lastSystemHashRef.current,
        isCurrent: () => isCurrent() && document.hasFocus(),
      });
      activePull.current = pull;
      try {
        const result = await pull;
        if (!isCurrent()) return;
        if (result.kind === 'failed') {
          if (result.dropsText) dropText(result.message);
          else setError(result.message);
        } else {
          if (result.systemHash !== undefined) lastSystemHashRef.current = result.systemHash;
          if (result.kind === 'pushed') applySnapshot(result.snapshot);
        }
      } finally {
        if (activePull.current === pull) activePull.current = null;
      }
    };
    // On reconnect, apply a pending phone update before sampling Windows.
    if (!snapshotRef.current?.text || snapshotRef.current.source === 'desktop') void pullSystem();
    const timer = window.setInterval(() => { void pullSystem(); }, SYSTEM_POLL_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [applySnapshot, clipboard, desktop, dropText, enabled, paused, stale, token]);

  // Hub -> system clipboard: only text that came from another device.
  useEffect(() => {
    if (!desktop || !enabled || !snapshot?.text || snapshot.source === 'desktop') return;
    let active = true;
    writingSystem.current = true;
    void (async () => {
      const result = await clipboard.writeHubText({
        desktop,
        paused,
        snapshot,
        lastSystemHash: lastSystemHashRef.current,
      });
      if (!active) return;
      writingSystem.current = false;
      if (result.kind === 'written') lastSystemHashRef.current = result.systemHash;
      else if (result.kind === 'failed') setError(result.message);
    })();
    return () => {
      active = false;
      writingSystem.current = false;
    };
  }, [clipboard, desktop, enabled, paused, snapshot]);

  // The Hub already starts enabled. A disabled snapshot is the host's decision,
  // including when navigating back to the panel or reconnecting to the same Hub.
  const runAction = useCallback(async (kind: Action, value = ''): Promise<boolean> => {
    if (paused || !snapshot || pendingAction.current || (stale && !(kind === 'toggle' && enabled))) return false;
    if (kind === 'toggle' ? !canToggle : !enabled) return false;
    if (kind === 'send') {
      const validation = validateOutgoingText(value);
      if (!validation.ok) {
        setError(validation.message);
        return false;
      }
    }
    const session = sessionRevision.current;
    cancelLoad();
    loadRevision.current++;
    pendingAction.current = kind;
    draftChanged.current = false;
    setAction(kind);
    setError('');
    setNotice('');
    try {
      // Let an already submitted automatic write finish first. A read that
      // hasn't posted yet is cancelled by the revision check above.
      if (activePull.current) await activePull.current;
      if (session !== sessionRevision.current) return false;
      const baseline = desktop && kind !== 'toggle' && document.hasFocus()
        ? clipboard.systemTextHash() : null;
      const result = await (kind === 'send' ? clipboard.sendText(token, value)
        : kind === 'clear' ? clipboard.clear(token) : clipboard.setEnabled(token, !enabled));
      const systemHash = await baseline;
      if (session !== sessionRevision.current) return false;
      if (!result.ok) {
        if (result.dropsText) dropText(result.message);
        else if (result.needsRefresh) {
          // The Hub might have committed the change before losing the reply.
          // Re-read, never replay the mutation or an old Windows clipboard.
          if (systemHash !== null) lastSystemHashRef.current = systemHash;
          refreshAfterAction.current = true;
          setResuming(true);
          setError(`${result.message}，操作结果待确认，请核对共享状态。`);
        } else setError(result.message);
        return false;
      }
      if (systemHash !== null) lastSystemHashRef.current = systemHash;
      applySnapshot(result.value);
      void loadHistory();
      if (kind === 'toggle') return result.value.enabled;
      if (!draftChanged.current) setNotice(kind === 'clear' ? '已清空共享文字' : '已发送到当前连接');
      return true;
    } finally {
      if (session === sessionRevision.current) {
        pendingAction.current = null;
        setAction(null);
        if (refreshAfterAction.current) {
          refreshAfterAction.current = false;
          void load();
        }
      }
    }
  }, [applySnapshot, canToggle, cancelLoad, clipboard, desktop, dropText, enabled, load, loadHistory, paused, snapshot, stale, token]);

  const copyLatest = useCallback(async () => {
    if (!text || !enabled || paused || stale) return false;
    const hash = snapshotRef.current?.hash;
    const session = sessionRevision.current;
    setCopied(false);
    setError('');
    setNotice('');
    const result = await clipboard.copyText(desktop, text);
    if (session !== sessionRevision.current || hash !== snapshotRef.current?.hash) return false;
    if (!result.ok) {
      setError(result.message);
      return false;
    }
    if (desktop && hash) lastSystemHashRef.current = hash;
    setCopied(true);
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = window.setTimeout(() => setCopied(false), COPIED_RESET_MS);
    return true;
  }, [clipboard, desktop, enabled, paused, stale, text]);

  const copyHistory = useCallback(async (entry: ClipboardHistoryEntry) => {
    if (!enabled || paused || stale) return false;
    setCopiedHistoryId('');
    setError('');
    setNotice('');
    const result = await clipboard.copyText(desktop, entry.text);
    if (!result.ok) {
      setError(result.message);
      return false;
    }
    if (desktop && entry.hash) lastSystemHashRef.current = entry.hash;
    setCopiedHistoryId(entry.id);
    if (historyTimerRef.current !== null) window.clearTimeout(historyTimerRef.current);
    historyTimerRef.current = window.setTimeout(() => setCopiedHistoryId(''), COPIED_RESET_MS);
    return true;
  }, [clipboard, desktop, enabled, paused, stale]);

  const clearHistory = useCallback(async () => {
    if (paused || historyBusy) return false;
    setHistoryBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await clipboard.clearHistory(token);
      if (!result.ok) {
        setError(result.message);
        return false;
      }
      setHistory(result.value.items);
      setHistoryLimits({
        maxItems: result.value.maxItems,
        maxTotalBytes: result.value.maxTotalBytes,
      });
      setCopiedHistoryId('');
      setNotice('已清空共享历史');
      return true;
    } finally {
      setHistoryBusy(false);
    }
  }, [clipboard, historyBusy, paused, token]);

  useEffect(() => {
    setCopied(false);
    setCopiedHistoryId('');
    return () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      if (historyTimerRef.current !== null) window.clearTimeout(historyTimerRef.current);
    };
  }, [text, resetKey]);

  const readClipboard = useCallback(async () => {
    if (paused || !enabled) return null;
    setError('');
    setNotice('');
    return clipboard.readClipboardText(desktop);
  }, [clipboard, desktop, enabled, paused]);

  const retry = useCallback(() => {
    setError('');
    setNotice('');
    void load();
  }, [load]);

  return {
    snapshot,
    enabled,
    text,
    stale,
    refreshFailed: !!loadError,
    paused,
    canToggle,
    busy: action !== null,
    action,
    copied,
    copiedHistoryId,
    history,
    historyLimits,
    historyLoading,
    historyBusy,
    notice,
    error: loadError || error,
    dismissNotice: () => {
      draftChanged.current = true;
      setNotice('');
    },
    resetKey,
    maxBytes: clipboard.maxBytes,
    toggle: () => runAction('toggle'),
    send: value => runAction('send', value),
    clear: () => runAction('clear'),
    copyLatest,
    copyHistory,
    clearHistory,
    refreshHistory: loadHistory,
    readClipboard,
    retry,
  };
}

export { hashClipboardText };
