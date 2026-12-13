import { http } from './httpClient';
import type { HubFile } from './filesApi';

export interface InboxRecipient {
  id: string;
  label: string;
}

export interface InboxOffer {
  id: string;
  fileCount: number;
  files: HubFile[] | null;
}

export interface BrowserInbox {
  label: string;
  offers: InboxOffer[];
}

const options = (token: string, signal?: AbortSignal) => ({ token, signal, timeoutMs: 2_500 });

export function pollInbox(token: string, signal: AbortSignal): Promise<BrowserInbox> {
  return http.post('/api/inbox/poll', undefined, options(token, signal));
}

export function listInboxRecipients(token: string, signal: AbortSignal): Promise<InboxRecipient[]> {
  return http.get('/api/inbox/recipients', options(token, signal));
}

export function sendInboxOffer(token: string, recipientId: string, fileIds: string[]): Promise<{ id: string }> {
  return http.post('/api/inbox/offers', { recipientId, fileIds }, options(token));
}

export function dismissInboxOffer(token: string, id: string): Promise<void> {
  return http.requestVoid(`/api/inbox/offers/${encodeURIComponent(id)}`, {
    method: 'DELETE', ...options(token),
  });
}
