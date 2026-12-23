import {
  finalizeEvent,
  getPublicKey as getNostrPublicKey,
  nip19,
  nip04,
  nip44,
} from 'nostr-tools';
import { createIdentityStore } from './identity.js';
import { hex, parseSecret } from './keytr.js';

const identities = createIdentityStore();

export function normalizeNostrPrivateKey(value) {
  const key = parseSecret(value);
  try {
    return { privateKeyHex: hex(key), publicKeyHex: getNostrPublicKey(key) };
  } finally {
    key.fill(0);
  }
}

export const generateNostrIdentity = identities.generate;
export const importNostrIdentity = identities.import;
export const loadNostrIdentity = identities.load;
export const forgetNostrIdentity = identities.forget;
export async function hasStoredNostrIdentity() {
  return Boolean(await identities.current());
}

export function revealNostrSecretKey() {
  return identities.withSecret(key => nip19.nsecEncode(key));
}

function normalizeUnsignedEvent(event) {
  if (!event || typeof event !== 'object') {
    throw new Error('event must be an object');
  }
  if (!Number.isInteger(event.created_at)) {
    throw new Error('event.created_at must be an integer unix timestamp');
  }
  if (!Number.isInteger(event.kind)) {
    throw new Error('event.kind must be an integer');
  }
  if (!Array.isArray(event.tags) || !event.tags.every((tag) => Array.isArray(tag))) {
    throw new Error('event.tags must be an array of arrays');
  }
  if (typeof event.content !== 'string') {
    throw new Error('event.content must be a string');
  }

  return {
    created_at: event.created_at,
    kind: event.kind,
    tags: event.tags.map((tag) => tag.map((value) => String(value))),
    content: event.content,
  };
}

export function createNostrSigner(store = identities) {
  function withConversation(pubkey, use) {
    return store.withSecret(key => {
      const conversation = nip44.getConversationKey(key, pubkey);
      try {
        return use(conversation);
      } finally {
        conversation.fill(0);
      }
    });
  }

  return {
    async getPublicKey() {
      const pubkey = await store.current();
      if (!pubkey) throw new Error('Load a passkey before signing');
      return pubkey;
    },

    unlockSession: store.unlockSession,
    persistTrustedSession: store.persistTrustedSession,
    restoreSession: store.restoreSession,
    lockSession: store.lockSession,
    sessionStatus: store.sessionStatus,

    async signEvent(event) {
      const template = normalizeUnsignedEvent(event);
      return store.withSecret(key => finalizeEvent(template, key));
    },

    nip04: {
      encrypt: (pubkey, plaintext) => store.withSecret(key => nip04.encrypt(key, pubkey, plaintext)),
      decrypt: (pubkey, ciphertext) => store.withSecret(key => nip04.decrypt(key, pubkey, ciphertext)),
    },

    nip44: {
      encrypt: (pubkey, plaintext) => withConversation(pubkey, key => nip44.encrypt(plaintext, key)),
      decrypt: (pubkey, ciphertext) => withConversation(pubkey, key => nip44.decrypt(ciphertext, key)),
    },

    async decryptZapEvent(event) {
      const decrypted = await store.withSecret(key => nip04.decrypt(key, event.pubkey, event.content));
      let decryptedEvent;
      try {
        decryptedEvent = JSON.parse(decrypted);
      } catch {
        throw new Error('decrypt_zap_event returned invalid event JSON');
      }
      if (!decryptedEvent || typeof decryptedEvent !== 'object' || Array.isArray(decryptedEvent)) {
        throw new Error('decrypt_zap_event must return decrypted event JSON');
      }
      return decrypted;
    },
  };
}

export function installWindowNostr(target = globalThis) {
  const signer = createNostrSigner();

  if (target && typeof target === 'object') {
    Object.defineProperty(target, 'nostr', {
      configurable: true,
      enumerable: true,
      value: signer,
      writable: false,
    });
  }

  return signer;
}

export const nostr = installWindowNostr(
  typeof window !== 'undefined' ? window : globalThis,
);

export default nostr;
