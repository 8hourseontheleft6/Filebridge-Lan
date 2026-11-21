/**
 * Filebridge-Lan - Node Hub network address discovery.
 *
 * LAN address selection lives in server/lan-ips.mjs so the smoke tests can
 * import the exact function the Hub uses. It mirrors
 * src-tauri/src/network_profile.rs: only real adapters are advertised and the
 * default-route adapter comes first.
 */

import dgram from 'node:dgram';
import os from 'node:os';

import { selectLanIps } from '../lan-ips.mjs';

export function outboundIp() {
  try {
    const socket = dgram.createSocket('udp4');
    try {
      socket.connect(80, '8.8.8.8');
      return socket.address()?.address || '';
    } finally {
      socket.close();
    }
  } catch {
    return '';
  }
}

export function runtimeAdapters() {
  const defaultIp = outboundIp();
  const adapters = [];
  for (const [name, addresses] of Object.entries(os.networkInterfaces())) {
    for (const addr of addresses || []) {
      if (addr.family !== 'IPv4') continue;
      adapters.push({
        name,
        description: '',
        mac: addr.mac || '',
        ip: addr.address,
        internal: Boolean(addr.internal),
        up: true,
        isDefaultRoute: Boolean(defaultIp) && addr.address === defaultIp,
        // Node has no InterfaceMetric; the default-route rank carries the
        // decision and the address keeps the order deterministic.
        metric: 0,
      });
    }
  }
  return adapters;
}

export function lanIps() {
  return selectLanIps(runtimeAdapters());
}

export function primaryIps() {
  return lanIps().map((entry) => entry.ip);
}
