/**
 * Filebridge-Lan - Node Hub router.
 *
 * Only the route table and dispatch live here. Handlers by responsibility:
 * security.mjs, connect.mjs, clipboard.mjs, uploads.mjs, files.mjs, events.mjs.
 */

import { PORT, VERSION, state } from './state.mjs';
import { sendJson } from './http.mjs';
import { primaryIps } from './network.mjs';
import {
  handlePair,
  handleSession,
  handleSessionRotate,
  requireToken,
  securityGuard,
} from './security.mjs';
import {
  handleConnectDecision,
  handleConnectStatus,
  handleCreateConnectRequest,
  handleListConnectRequests,
} from './connect.mjs';
import {
  handleAutoConnect,
  handleCreateChallenge,
  handleForgetTrustedDevice,
  handleGetIdentity,
  handleListTrustedDevices,
  handleGetTrustSettings,
  handleUpdateTrustSettings,
  handleUpdateTrustedDevice,
} from './device-auth.mjs';
import {
  handleClipboardDelete,
  handleClipboardEnabled,
  handleClipboardGet,
  handleClipboardHistoryClear,
  handleClipboardHistoryGet,
  handleClipboardWrite,
} from './clipboard.mjs';
import { handleEvents } from './events.mjs';
import { handleInbox } from './inbox.mjs';
import { handleBatchDownload } from './file-batch.mjs';
import {
  handleDelete,
  handleDownload,
  handleListFiles,
  serveStatic,
} from './files.mjs';
import {
  handleChunkCancel,
  handleChunkStatus,
  handleUpload,
  handleUploadChunk,
} from './uploads.mjs';

export async function route(req, res) {
  if (!securityGuard(req, res)) return;

  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  if (pathname === '/api/info' && req.method === 'GET') {
    sendJson(res, 200, {
      name: 'Filebridge-Lan Hub',
      version: VERSION,
      folderTransfer: true,
      port: PORT,
      ips: primaryIps(),
      files: state.metaMap.size,
    });
    return;
  }

  if (pathname === '/api/identity' && req.method === 'GET') {
    handleGetIdentity(req, res);
    return;
  }

  if (pathname === '/api/identity/challenge' && req.method === 'POST') {
    await handleCreateChallenge(req, res);
    return;
  }

  if (pathname === '/api/connect/requests' && req.method === 'POST') {
    await handleCreateConnectRequest(req, res);
    return;
  }

  if (pathname === '/api/connect/requests' && req.method === 'GET') {
    handleListConnectRequests(req, res);
    return;
  }

  const connectMatch = /^\/api\/connect\/requests\/([0-9a-f-]+)$/i.exec(pathname);
  if (connectMatch && req.method === 'GET') {
    handleConnectStatus(req, res, connectMatch[1]);
    return;
  }

  const decisionMatch = /^\/api\/connect\/requests\/([0-9a-f-]+)\/decision$/i.exec(pathname);
  if (decisionMatch && req.method === 'POST') {
    await handleConnectDecision(req, res, decisionMatch[1]);
    return;
  }

  if (pathname === '/api/connect/auto' && req.method === 'POST') {
    await handleAutoConnect(req, res);
    return;
  }

  if (pathname === '/api/trust/devices' && req.method === 'GET') {
    handleListTrustedDevices(req, res);
    return;
  }

  if (pathname === '/api/trust/settings' && req.method === 'GET') {
    handleGetTrustSettings(req, res);
    return;
  }

  if (pathname === '/api/trust/settings' && req.method === 'POST') {
    await handleUpdateTrustSettings(req, res);
    return;
  }

  const trustMatch = /^\/api\/trust\/devices\/([a-f0-9]{64})$/i.exec(pathname);
  if (trustMatch) {
    if (req.method === 'POST') {
      await handleUpdateTrustedDevice(req, res, trustMatch[1]);
      return;
    }
    if (req.method === 'DELETE') {
      handleForgetTrustedDevice(req, res, trustMatch[1]);
      return;
    }
  }

  if (pathname === '/api/session' && req.method === 'GET') {
    handleSession(req, res);
    return;
  }

  if (pathname === '/api/session/rotate' && req.method === 'POST') {
    handleSessionRotate(req, res);
    return;
  }

  if (pathname === '/api/pair' && req.method === 'POST') {
    await handlePair(req, res);
    return;
  }

  if (pathname === '/api/events' && req.method === 'GET') {
    handleEvents(req, res, url);
    return;
  }

  if (pathname.startsWith('/api/inbox/')) {
    await handleInbox(req, res, url);
    return;
  }

  if (pathname === '/api/clipboard/enabled' && req.method === 'POST') {
    if (!requireToken(req, res, url)) return;
    await handleClipboardEnabled(req, res);
    return;
  }

  if (pathname === '/api/clipboard' && req.method === 'GET') {
    if (!requireToken(req, res, url)) return;
    handleClipboardGet(res);
    return;
  }

  if (pathname === '/api/clipboard/history' && req.method === 'GET') {
    if (!requireToken(req, res, url)) return;
    handleClipboardHistoryGet(res);
    return;
  }

  if (pathname === '/api/clipboard/history' && req.method === 'DELETE') {
    if (!requireToken(req, res, url)) return;
    await handleClipboardHistoryClear(req, res);
    return;
  }

  if (pathname === '/api/clipboard' && req.method === 'POST') {
    if (!requireToken(req, res, url)) return;
    await handleClipboardWrite(req, res);
    return;
  }

  if (pathname === '/api/clipboard' && req.method === 'DELETE') {
    if (!requireToken(req, res, url)) return;
    await handleClipboardDelete(req, res);
    return;
  }

  if (pathname === '/api/files' && req.method === 'GET') {
    if (!requireToken(req, res, url)) return;
    handleListFiles(res);
    return;
  }

  if (pathname === '/api/files/batch') {
    if (!requireToken(req, res, url)) return;
    if (req.method !== 'GET') return sendJson(res, 405, { error: '方法不允许' });
    await handleBatchDownload(res, url.searchParams.getAll('ids'));
    return;
  }

  if (pathname === '/api/upload/chunk' && req.method === 'POST') {
    if (!requireToken(req, res, url)) return;
    await handleUploadChunk(req, res, url);
    return;
  }

  const chunkMatch = /^\/api\/upload\/chunk\/([0-9a-f-]+)$/i.exec(pathname);
  if (chunkMatch) {
    if (!requireToken(req, res, url)) return;
    if (req.method === 'GET') {
      await handleChunkStatus(res, chunkMatch[1]);
      return;
    }
    if (req.method === 'DELETE') {
      await handleChunkCancel(res, chunkMatch[1]);
      return;
    }
    sendJson(res, 405, { error: 'Method Not Allowed' });
    return;
  }

  if (pathname === '/api/upload' && req.method === 'POST') {
    if (!requireToken(req, res, url)) return;
    await handleUpload(req, res, url);
    return;
  }

  const fileMatch = /^\/api\/files\/([0-9a-f-]+)$/i.exec(pathname);
  if (fileMatch) {
    if (!requireToken(req, res, url)) return;
    if (req.method === 'GET' || req.method === 'HEAD') {
      await handleDownload(req, res, fileMatch[1]);
      return;
    }
    if (req.method === 'DELETE') {
      await handleDelete(res, fileMatch[1]);
      return;
    }
  }

  if (pathname.startsWith('/api/')) {
    sendJson(res, 404, { error: '接口不存在' });
    return;
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    await serveStatic(req, res, pathname);
    return;
  }

  sendJson(res, 405, { error: '方法不允许' });
}
