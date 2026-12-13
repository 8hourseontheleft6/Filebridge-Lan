import { useEffect, useState } from 'react';

import { errorText } from '../../api/errors';
import {
  dismissInboxOffer, listInboxRecipients, pollInbox, sendInboxOffer,
} from '../../api/inboxApi';
import { MAX_BATCH_DOWNLOAD_FILES } from '../../api/filesApi';

const POLL_DELAY_MS = 2_000;
const isForeground = () => document.visibilityState !== 'hidden';

function useForegroundPoll<T>(token: string, read: (token: string, signal: AbortSignal) => Promise<T>) {
  const [snapshot, setSnapshot] = useState<{ token: string; data?: T; error?: string }>();

  useEffect(() => {
    setSnapshot(undefined);
    if (!token) return;
    let active = true;
    let running: AbortController | undefined;
    let timer: number | undefined;

    const poll = async () => {
      if (!active || running || !isForeground()) return;
      const request = new AbortController();
      running = request;
      try {
        const data = await read(token, request.signal);
        if (active && !request.signal.aborted) setSnapshot({ token, data });
      } catch (reason) {
        if (active && !request.signal.aborted) {
          setSnapshot({ token, error: errorText(reason, '暂时无法刷新收件状态') });
        }
      } finally {
        if (running === request) {
          running = undefined;
          if (active && isForeground()) timer = window.setTimeout(poll, POLL_DELAY_MS);
        }
      }
    };

    const cancelPoll = () => {
      window.clearTimeout(timer);
      running?.abort();
      running = undefined;
    };
    const onVisibilityChange = () => {
      cancelPoll();
      if (isForeground()) void poll();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    void poll();
    return () => {
      active = false;
      cancelPoll();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [read, token]);

  return snapshot?.token === token ? snapshot : undefined;
}

export function useInboxSender(token: string) {
  const snapshot = useForegroundPoll(token, listInboxRecipients);
  return {
    recipients: snapshot?.data ?? [],
    loading: !snapshot && Boolean(token),
    error: snapshot?.error,
    limit: MAX_BATCH_DOWNLOAD_FILES,
    send: (recipientId: string, fileIds: string[]) => sendInboxOffer(token, recipientId, fileIds),
  };
}

export function useBrowserInbox(token: string) {
  const snapshot = useForegroundPoll(token, pollInbox);
  return {
    inbox: snapshot?.data,
    dismiss: (id: string) => dismissInboxOffer(token, id),
  };
}
