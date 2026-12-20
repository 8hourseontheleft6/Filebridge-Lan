import { useCallback, useEffect, useRef, useState } from 'react';

import { tauri } from '../../platform/tauri';
import type { NearbyPeer } from './types';

export const PEER_CONNECT_POLL_MS = 1200;

export interface PeerSession {
  token: string;
  expiresAt: number;
  automatic: boolean;
  remembered: boolean;
}

interface PendingPeer {
  peerId: string;
  expiresAt: number;
}

export interface PeerConnectController {
  sessions: Record<string, PeerSession>;
  pendingPeerId: string | null;
  pendingExpiresAt: number | null;
  connectingPeerId: string | null;
  error: string;
  connect(peer: NearbyPeer): Promise<void>;
  invalidate(peerId: string): void;
  clearError(): void;
}

function peerSignature(peer: NearbyPeer): string {
  return `${peer.ip}:${peer.port}:${peer.version}`;
}

function expiryOf(result: { expiresAt?: number }): number {
  return result.expiresAt && result.expiresAt > Date.now() ? result.expiresAt : Date.now() + 60_000;
}

export function usePeerConnect(
  enabled: boolean,
  peers: NearbyPeer[],
  onConnected: (peer: NearbyPeer, session: PeerSession) => void,
): PeerConnectController {
  const [sessions, setSessions] = useState<Record<string, PeerSession>>({});
  const [pending, setPending] = useState<PendingPeer | null>(null);
  const [connectingPeerId, setConnectingPeerId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const sessionsRef = useRef<Record<string, PeerSession>>({});
  const pendingRef = useRef<PendingPeer | null>(null);
  const connectingRef = useRef<string | null>(null);
  const attemptedRef = useRef(new Map<string, string>());
  const onConnectedRef = useRef(onConnected);
  onConnectedRef.current = onConnected;
  sessionsRef.current = sessions;
  pendingRef.current = pending;
  connectingRef.current = connectingPeerId;

  const saveSession = useCallback((peerId: string, session: PeerSession) => {
    const next = { ...sessionsRef.current, [peerId]: session };
    sessionsRef.current = next;
    setSessions(next);
  }, []);

  useEffect(() => {
    if (enabled) return;
    sessionsRef.current = {};
    pendingRef.current = null;
    connectingRef.current = null;
    attemptedRef.current.clear();
    setSessions({});
    setPending(null);
    setConnectingPeerId(null);
    setError('');
  }, [enabled]);

  // Background handshake only succeeds when both sides already know each other.
  // Unknown peers return quickly and stay on the ordinary approval path.
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const peerIds = new Set(peers.map((peer) => peer.id));
    const nextSessions: Record<string, PeerSession> = {};
    for (const [peerId, session] of Object.entries(sessionsRef.current)) {
      if (peerIds.has(peerId) && session.expiresAt > Date.now() + 5_000) {
        nextSessions[peerId] = session;
      } else {
        attemptedRef.current.delete(peerId);
      }
    }
    if (Object.keys(nextSessions).length !== Object.keys(sessionsRef.current).length) {
      sessionsRef.current = nextSessions;
      setSessions(nextSessions);
    }

    for (const peer of peers) {
      if (sessionsRef.current[peer.id]
        || pendingRef.current?.peerId === peer.id
        || connectingRef.current === peer.id) {
        continue;
      }
      const signature = peerSignature(peer);
      if (attemptedRef.current.get(peer.id) === signature) continue;
      attemptedRef.current.set(peer.id, signature);
      void tauri.peerAutoConnect(peer.id).then((result) => {
        if (!alive || result.status !== 'connected' || !result.token) return;
        const session: PeerSession = {
          token: result.token,
          expiresAt: expiryOf(result),
          automatic: true,
          remembered: result.remembered,
        };
        saveSession(peer.id, session);
      }).catch(() => {
        // A peer may advertise before its HTTP task is accepting connections;
        // allow the next 2 s discovery poll to retry instead of giving up.
        if (attemptedRef.current.get(peer.id) === signature) {
          attemptedRef.current.delete(peer.id);
        }
      });
    }
    return () => {
      alive = false;
    };
  }, [enabled, peers, saveSession]);

  const connect = useCallback(async (peer: NearbyPeer) => {
    setError('');
    const existing = sessionsRef.current[peer.id];
    if (existing && existing.expiresAt > Date.now() + 5_000) {
      onConnectedRef.current(peer, existing);
      return;
    }
    if (pendingRef.current || connectingRef.current) return;
    attemptedRef.current.delete(peer.id);
    connectingRef.current = peer.id;
    setConnectingPeerId(peer.id);
    try {
      const result = await tauri.peerConnectStart(peer.id);
      if (result.status === 'connected' && result.token) {
        const session: PeerSession = {
          token: result.token,
          expiresAt: expiryOf(result),
          automatic: result.automatic,
          remembered: result.remembered,
        };
        saveSession(peer.id, session);
        onConnectedRef.current(result.peer, session);
        return;
      }
      if (result.status === 'pending') {
        const next = {
          peerId: peer.id,
          expiresAt: result.requestExpiresAt || Date.now() + 60_000,
        };
        pendingRef.current = next;
        setPending(next);
        return;
      }
      if (result.status === 'identity_changed') {
        setError('对方设备密钥已变化，请重新请求主机确认。');
      } else if (result.status === 'disabled') {
        setError('自动连接已关闭，请在主机上重新批准。');
      } else {
        setError('未能建立连接，请重新请求主机确认。');
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      connectingRef.current = null;
      setConnectingPeerId(null);
    }
  }, [saveSession]);

  useEffect(() => {
    if (!enabled || !pending) return;
    let alive = true;
    let inFlight = false;
    const check = async () => {
      if (!alive || inFlight) return;
      inFlight = true;
      try {
        const result = await tauri.peerConnectPoll(pending.peerId);
        if (!alive) return;
        if (result.status === 'connected' && result.token) {
          const session: PeerSession = {
            token: result.token,
            expiresAt: expiryOf(result),
            automatic: result.automatic,
            remembered: result.remembered,
          };
          saveSession(result.peer.id, session);
          pendingRef.current = null;
          setPending(null);
          setError('');
          onConnectedRef.current(result.peer, session);
        } else if (result.status === 'denied') {
          pendingRef.current = null;
          setPending(null);
          attemptedRef.current.delete(pending.peerId);
          setError('主机拒绝了这次连接请求。');
        } else if (result.status === 'expired') {
          pendingRef.current = null;
          setPending(null);
          attemptedRef.current.delete(pending.peerId);
          setError('主机未确认或请求已过期。');
        } else if (result.status === 'pending'
          && result.requestExpiresAt
          && result.requestExpiresAt !== pending.expiresAt) {
          const next = { ...pending, expiresAt: result.requestExpiresAt };
          pendingRef.current = next;
          setPending(next);
        }
      } catch (reason) {
        if (!alive) return;
        pendingRef.current = null;
        setPending(null);
        attemptedRef.current.delete(pending.peerId);
        setError(reason instanceof Error ? reason.message : String(reason));
      } finally {
        inFlight = false;
      }
    };
    void check();
    const timer = window.setInterval(() => { void check(); }, PEER_CONNECT_POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [enabled, pending, saveSession]);

  const clearError = useCallback(() => setError(''), []);
  const invalidate = useCallback((peerId: string) => {
    if (!sessionsRef.current[peerId]) return;
    const next = { ...sessionsRef.current };
    delete next[peerId];
    sessionsRef.current = next;
    setSessions(next);
    attemptedRef.current.delete(peerId);
    if (pendingRef.current?.peerId === peerId) {
      pendingRef.current = null;
      setPending(null);
    }
  }, []);

  return {
    sessions,
    pendingPeerId: pending?.peerId ?? null,
    pendingExpiresAt: pending?.expiresAt ?? null,
    connectingPeerId,
    error,
    connect,
    invalidate,
    clearError,
  };
}
