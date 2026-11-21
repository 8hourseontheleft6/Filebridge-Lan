import { useEffect, useRef, useState } from 'react';

import type { RelayLink, RelayMeta, RelayProgress, RelayResult } from './types';
import {
  defaultRelayBase,
  loadRelayAccessToken,
  saveRelayBase,
  storeRelayAccessToken,
} from './relayApi';
import {
  errorText,
  fetchRelayMeta,
  isLocalRelayBase,
  percentOf,
  receiveRelayFile,
  relayConfigIssue,
  relayFileSource,
  sendRelayFile,
} from './relayService';

type RelayTab = 'send' | 'receive';

/** Owns relay UI state, abort controllers and object-URL cleanup. */
export function useRelayTransfer(initialLink?: RelayLink | null) {
  const [tab, setTab] = useState<RelayTab>(initialLink ? 'receive' : 'send');
  const [relayBase, setRelayBase] = useState(() =>
    initialLink ? window.location.origin : defaultRelayBase(),
  );
  const [relayAccessToken, setRelayAccessToken] = useState(() => loadRelayAccessToken());
  const [baseSaved, setBaseSaved] = useState(false);

  const [file, setFile] = useState<File | null>(null);
  const [sending, setSending] = useState(false);
  const [sendProgress, setSendProgress] = useState<RelayProgress | null>(null);
  const [sendError, setSendError] = useState('');
  const [result, setResult] = useState<RelayResult | null>(null);

  const [receiveCode, setReceiveCode] = useState(initialLink?.code || '');
  const [receiveKey, setReceiveKey] = useState(initialLink?.key || '');
  const [receiveToken, setReceiveToken] = useState(initialLink?.token || '');
  const [receiveHash, setReceiveHash] = useState(initialLink?.hash || '');
  const [meta, setMeta] = useState<RelayMeta | null>(null);
  const [loadingMeta, setLoadingMeta] = useState(false);
  const [receiving, setReceiving] = useState(false);
  const [receiveProgress, setReceiveProgress] = useState<RelayProgress | null>(null);
  const [receiveError, setReceiveError] = useState('');
  const [saved, setSaved] = useState(false);

  const sendAbortRef = useRef<AbortController | null>(null);
  const receiveAbortRef = useRef<AbortController | null>(null);
  const baseSavedTimerRef = useRef<number | null>(null);
  const objectUrlsRef = useRef<Set<string>>(new Set());
  const revokeTimersRef = useRef<Set<number>>(new Set());

  const sendPercent = sendProgress ? percentOf(sendProgress.loaded, sendProgress.total) : 0;
  const sendElapsed = sendProgress
    ? Math.max(0.001, (Date.now() - sendProgress.startedAt) / 1000)
    : 0;
  const sendSpeed = sendProgress && sendElapsed > 0 ? sendProgress.loaded / sendElapsed : 0;
  const sendEta = sendProgress && sendSpeed > 0
    ? Math.max(0, (sendProgress.total - sendProgress.loaded) / sendSpeed)
    : 0;

  const receivePercent = receiveProgress
    ? percentOf(receiveProgress.loaded, receiveProgress.total)
    : 0;
  const receiveElapsed = receiveProgress
    ? Math.max(0.001, (Date.now() - receiveProgress.startedAt) / 1000)
    : 0;
  const receiveSpeed = receiveProgress && receiveElapsed > 0
    ? receiveProgress.loaded / receiveElapsed
    : 0;
  const receiveEta = receiveProgress && receiveSpeed > 0
    ? Math.max(0, (receiveProgress.total - receiveProgress.loaded) / receiveSpeed)
    : 0;

  const configIssue = relayConfigIssue(relayBase, relayAccessToken);
  const relayReady = !configIssue;
  const canUpload = relayReady && Boolean(file) && !sending;
  const showTabs = !initialLink;
  const localRelay = isLocalRelayBase(relayBase);

  function updateRelayAccessToken(value: string) {
    const trimmed = value.trim();
    setRelayAccessToken(trimmed);
    storeRelayAccessToken(trimmed);
  }

  function saveBase() {
    try {
      setRelayBase(saveRelayBase(relayBase));
      setBaseSaved(true);
      if (baseSavedTimerRef.current !== null) window.clearTimeout(baseSavedTimerRef.current);
      baseSavedTimerRef.current = window.setTimeout(() => {
        setBaseSaved(false);
        baseSavedTimerRef.current = null;
      }, 2000);
    } catch (error) {
      setSendError(errorText(error));
    }
  }

  function selectFile(next: File | null) {
    setFile(next);
    setResult(null);
    setSendError('');
  }

  async function loadMeta(code = receiveCode) {
    setLoadingMeta(true);
    setReceiveError('');
    setMeta(null);
    setSaved(false);
    try {
      setMeta(await fetchRelayMeta(relayBase, code, receiveToken));
    } catch (error) {
      setReceiveError(errorText(error));
    } finally {
      setLoadingMeta(false);
    }
  }

  async function startSend() {
    if (!file || sending) return;
    if (!relayReady) {
      setSendError(configIssue || '请先完成 Relay 配置');
      return;
    }
    const controller = new AbortController();
    sendAbortRef.current = controller;
    setSending(true);
    setSendError('');
    setResult(null);
    setSendProgress({ loaded: 0, total: file.size, startedAt: Date.now() });

    try {
      const sent = await sendRelayFile({
        file: relayFileSource(file),
        base: relayBase,
        accessToken: relayAccessToken,
        signal: controller.signal,
        onProgress: setSendProgress,
      });
      setResult(sent);
    } catch (error) {
      setSendError(errorText(error));
    } finally {
      setSending(false);
      sendAbortRef.current = null;
    }
  }

  function cancelSend() {
    sendAbortRef.current?.abort();
  }

  function resetSend() {
    setFile(null);
    setResult(null);
    setSendProgress(null);
    setSendError('');
  }

  async function startReceive() {
    if (!meta || receiving) return;
    if (!receiveKey.trim()) {
      setReceiveError('缺少解密密钥；请使用完整接收链接，或手动粘贴 # 后的 key');
      return;
    }
    if (!receiveToken.trim()) {
      setReceiveError('缺少接收令牌；请使用完整接收链接');
      return;
    }
    if (!receiveHash.trim()) {
      setReceiveError('缺少文件 SHA-256；请使用完整接收链接');
      return;
    }

    const controller = new AbortController();
    receiveAbortRef.current = controller;
    setReceiving(true);
    setReceiveError('');
    setSaved(false);
    setReceiveProgress({ loaded: 0, total: meta.size, startedAt: Date.now() });

    try {
      const blob = await receiveRelayFile({
        meta,
        base: relayBase,
        keyText: receiveKey,
        token: receiveToken,
        expectedHash: receiveHash,
        signal: controller.signal,
        onProgress: setReceiveProgress,
      });
      downloadBlob(blob, meta.name);
      setSaved(true);
    } catch (error) {
      setReceiveError(errorText(error));
    } finally {
      setReceiving(false);
      receiveAbortRef.current = null;
    }
  }

  function downloadBlob(blob: Blob, name: string) {
    const url = URL.createObjectURL(blob);
    objectUrlsRef.current.add(url);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = name;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    const timer = window.setTimeout(() => {
      URL.revokeObjectURL(url);
      objectUrlsRef.current.delete(url);
      revokeTimersRef.current.delete(timer);
    }, 60_000);
    revokeTimersRef.current.add(timer);
  }

  function cancelReceive() {
    receiveAbortRef.current?.abort();
  }

  useEffect(() => {
    if (initialLink?.code) void loadMeta(initialLink.code);
    // The initial link is only consumed once, on first mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => () => {
    sendAbortRef.current?.abort();
    receiveAbortRef.current?.abort();
    if (baseSavedTimerRef.current !== null) window.clearTimeout(baseSavedTimerRef.current);
    for (const timer of revokeTimersRef.current) window.clearTimeout(timer);
    for (const url of objectUrlsRef.current) URL.revokeObjectURL(url);
    revokeTimersRef.current.clear();
    objectUrlsRef.current.clear();
  }, []);

  return {
    tab,
    setTab,
    showTabs,
    relayBase,
    setRelayBase,
    relayAccessToken,
    updateRelayAccessToken,
    baseSaved,
    saveBase,
    configIssue,
    relayReady,
    localRelay,
    file,
    selectFile,
    sending,
    sendProgress,
    sendPercent,
    sendSpeed,
    sendEta,
    sendError,
    result,
    canUpload,
    startSend,
    cancelSend,
    resetSend,
    receiveCode,
    setReceiveCode,
    receiveKey,
    setReceiveKey,
    receiveToken,
    setReceiveToken,
    receiveHash,
    setReceiveHash,
    meta,
    loadingMeta,
    loadMeta,
    receiving,
    receiveProgress,
    receivePercent,
    receiveSpeed,
    receiveEta,
    receiveError,
    saved,
    startReceive,
    cancelReceive,
  };
}

export type RelayTransferController = ReturnType<typeof useRelayTransfer>;
