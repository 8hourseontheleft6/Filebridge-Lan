/** Foreground browser notifications tied to paired sessions. No file copies. */
import { randomUUID } from 'node:crypto';
import { isLoopback, readJson, sendJson } from './http.mjs';
import { isTokenActive, requireToken } from './security.mjs';
import { state } from './state.mjs';

const ONLINE_MS = 15_000;
const OFFER_TTL_MS = 15 * 60_000;
const MAX_INBOXES = 256;
const MAX_OFFERS = 8;
const FILE_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

function prune(now) {
  for (const [key, box] of state.inboxes) {
    box.offers = box.offers.filter((offer) => offer.expiresAt > now);
    if (!isTokenActive(key, now) || (box.onlineUntil <= now && box.offers.length === 0)) {
      state.inboxes.delete(key);
    }
  }
}

export async function handleInbox(req, res, url) {
  const { pathname } = url;
  const hostOnly = pathname === '/api/inbox/recipients' || pathname === '/api/inbox/offers';
  if (hostOnly && !isLoopback(req)) return sendJson(res, 403, { error: '只允许主机发送收件提醒' });
  const bearer = /^Bearer (\S+)$/.exec(String(req.headers.authorization || ''));
  if (!bearer) return sendJson(res, 401, { error: '未授权' });
  if (!requireToken(req, res, url)) return;
  const key = bearer[1];

  let body;
  if (pathname === '/api/inbox/offers' && req.method === 'POST') {
    try { body = await readJson(req, 8192); }
    catch { return sendJson(res, 400, { error: '无效的发送请求' }); }
    // The pairing code may have rotated while we were reading the body.
    if (!requireToken(req, res, url)) return;
    const ids = body?.fileIds;
    if (typeof body?.recipientId !== 'string' || !FILE_ID.test(body.recipientId)
      || !Array.isArray(ids) || !ids.length || ids.length > 100
      || ids.some((id) => typeof id !== 'string' || !FILE_ID.test(id))
      || new Set(ids).size !== ids.length) {
      return sendJson(res, 400, { error: '请选择在线浏览器和 1–100 个不同的有效文件' });
    }
  }

  const now = Date.now();
  prune(now);
  if (pathname === '/api/inbox/poll' && req.method === 'POST') {
    let box = state.inboxes.get(key);
    if (!box) {
      if (state.inboxes.size >= MAX_INBOXES) return sendJson(res, 429, { error: '收件会话过多' });
      const id = randomUUID();
      box = { id, label: `浏览器 ${id.slice(0, 8).toUpperCase()}`, offers: [] };
      state.inboxes.set(key, box);
    }
    box.onlineUntil = now + ONLINE_MS;
    const offers = box.offers.map(({ id, fileIds }) => {
      const files = fileIds.map((id) => state.metaMap.get(id));
      return { id, fileCount: fileIds.length, files: files.every(Boolean) ? files : null };
    });
    return sendJson(res, 200, { label: box.label, offers });
  }

  if (pathname === '/api/inbox/recipients' && req.method === 'GET') {
    const recipients = [...state.inboxes.values()]
      .filter((box) => box.onlineUntil > now)
      .map(({ id, label }) => ({ id, label }));
    return sendJson(res, 200, recipients);
  }

  if (pathname === '/api/inbox/offers' && req.method === 'POST') {
    const box = [...state.inboxes.values()].find((item) => item.id === body.recipientId && item.onlineUntil > now);
    if (!box) return sendJson(res, 404, { error: '收件浏览器已离线，请保持页面打开后重试' });
    if (body.fileIds.some((id) => !state.metaMap.has(id))) {
      return sendJson(res, 404, { error: '所选文件已被移除，请刷新文件列表' });
    }
    if (box.offers.length >= MAX_OFFERS) return sendJson(res, 429, { error: '对方有太多未处理的收件提醒' });
    const id = randomUUID();
    box.offers.push({ id, fileIds: body.fileIds, expiresAt: now + OFFER_TTL_MS });
    return sendJson(res, 201, { id });
  }

  const id = pathname.slice('/api/inbox/offers/'.length);
  if (pathname.startsWith('/api/inbox/offers/') && FILE_ID.test(id) && req.method === 'DELETE') {
    const box = state.inboxes.get(key);
    if (box) box.offers = box.offers.filter((offer) => offer.id !== id);
    return sendJson(res, 200, {});
  }
  return sendJson(res, 404, { error: '接口不存在' });
}
