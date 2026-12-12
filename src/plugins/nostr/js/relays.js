import { SimplePool } from 'nostr-tools';
import { normalizeRelayUrl } from './profile.js';

const DEFAULT_RELAYS = ['wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net'];

const RELAYS_KEY = 'crossweb.nostr.relays';

function validateRelayState(entries) {
  if (!Array.isArray(entries) || entries.some(entry => !entry || typeof entry.url !== 'string' ||
      typeof entry.read !== 'boolean' || typeof entry.write !== 'boolean')) {
    throw new Error('Invalid saved relay settings');
  }
  return entries;
}

export function relayState() {
  const saved = JSON.parse(localStorage.getItem(RELAYS_KEY) || 'null');
  if (saved === null) {
    return DEFAULT_RELAYS.map(url => ({ url: normalizeRelayUrl(url), read: true, write: true }));
  }
  return validateRelayState(saved);
}

export function saveRelayState(entries) {
  localStorage.setItem(RELAYS_KEY, JSON.stringify(validateRelayState(entries)));
}

export function selectedRelays(mode) {
  const selected = relayState().filter(entry => entry[mode]).map(entry => normalizeRelayUrl(entry.url));
  return selected.length ? selected : DEFAULT_RELAYS.map(normalizeRelayUrl);
}

export function recoveryRelays(select, pool = new SimplePool()) {
  const urls = mode => [...new Set(select(mode).map(normalizeRelayUrl))];
  return {
    async publish(event) {
      // SimplePool.publish can resolve to a connection failure string. Only
      // a successful Relay.publish corresponds to a positive OK for this id.
      const results = await Promise.allSettled(urls('write').map(async url => {
        const relay = await pool.ensureRelay(url, { connectionTimeout: 8000 });
        return relay.publish(event);
      }));
      if (!results.some(result => result.status === 'fulfilled')) {
        throw new Error('No relay accepted the encrypted recovery event. Keep your original nsec and try again.');
      }
    },
    async fetch({ publicKeyHex, id }) {
      const filter = { kinds: [31777], authors: [publicKeyHex], '#d': [id] };
      return pool.querySync([...new Set([...urls('read'), ...urls('write')])], filter, { maxWait: 8000 });
    },
  };
}
