import { finalizeEvent, getPublicKey, nip19, verifyEvent } from 'nostr-tools';

const utf8 = new TextEncoder();
const bytes = text => utf8.encode(text);
export const hex = data => Array.from(data, b => b.toString(16).padStart(2, '0')).join('');
const base64 = data => btoa(String.fromCharCode(...data));
export const base64url = data => base64(data).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');

export function decodeId(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,1364}$/.test(value)) {
    throw new Error('Invalid passkey identifier');
  }
  const data = Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
  if (base64url(data) !== value) throw new Error('Invalid passkey encoding');
  return data;
}

export function parseSecret(value) {
  const input = String(value || '').trim();
  let key;
  try {
    if (/^nsec1[0-9a-z]{58}$/.test(input)) {
      const decoded = nip19.decode(input);
      if (decoded.type === 'nsec') key = decoded.data;
    } else if (/^[a-f0-9]{64}$/i.test(input)) {
      key = Uint8Array.from(input.match(/../g), b => parseInt(b, 16));
    }
    if (key?.length !== 32) throw new Error();
    getPublicKey(key);
    return key;
  } catch {
    key?.fill(0);
    // Decoder errors can include the entire input.
    throw new Error('Enter a valid nsec or 64-character hexadecimal private key');
  }
}

export async function marker() {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes('keytr-passseed-v1')));
}

// The authenticator output is consumed exactly once. Only non-extractable
// Web Crypto keys or a short-lived signing scalar leave this function.
export async function derive(prf, salt) {
  try {
    if (!(prf instanceof Uint8Array) || prf.length !== 32) {
      throw new Error('This passkey did not provide a 32-byte PRF result');
    }
    const root = await crypto.subtle.importKey('raw', prf, 'HKDF', false, ['deriveBits', 'deriveKey']);
    const params = {
      name: 'HKDF', hash: 'SHA-256',
      salt: salt ?? bytes('passseed-v1'),
      info: bytes(salt ? 'keytr nsec encryption v1' : 'keytr passseed v1'),
    };
    if (!salt) return new Uint8Array(await crypto.subtle.deriveBits(params, root, 256));
    return crypto.subtle.deriveKey(params, root, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  } finally {
    prf?.fill(0);
  }
}

function cipherParams(blob, id) {
  return {
    name: 'AES-GCM', iv: blob.subarray(1, 13), tagLength: 128,
    additionalData: new Uint8Array([...bytes('keytr'), blob[0], ...decodeId(id)]),
  };
}

function recoveryTags({ id, rpId }) {
  return [['d', id], ['rp', rpId], ['algo', 'aes-256-gcm'], ['kdf', 'hkdf-sha256'], ['v', '1']];
}

export async function seal(secret, credential, prf) {
  const blob = new Uint8Array(93);
  blob[0] = 1;
  crypto.getRandomValues(blob.subarray(1, 45));
  const key = await derive(prf, blob.subarray(13, 45));
  const encrypted = await crypto.subtle.encrypt(cipherParams(blob, credential.id), key, secret);
  blob.set(new Uint8Array(encrypted), 45);
  return finalizeEvent({
    kind: 31777, created_at: Math.floor(Date.now() / 1000),
    tags: recoveryTags(credential), content: base64(blob),
  }, secret);
}

function matches(event, credential) {
  if (event?.kind !== 31777 || event.pubkey !== credential.publicKeyHex ||
      !Number.isSafeInteger(event.created_at) || event.created_at < 0 ||
      typeof event.content !== 'string' || !/^[A-Za-z0-9+/]{124}$/.test(event.content) ||
      !Array.isArray(event.tags) || !event.tags.every(Array.isArray)) return false;
  for (const [name, value] of recoveryTags(credential)) {
    const tags = event.tags.filter(tag => tag[0] === name);
    if (tags.length !== 1 || tags[0][1] !== value) return false;
  }
  // Do not trust a cached verification flag on objects supplied by the pool.
  const { kind, pubkey, created_at, tags, content, id, sig } = event;
  return verifyEvent({ kind, pubkey, created_at, tags, content, id, sig });
}

export function selectRecovery(events, credential) {
  const [event] = events.filter(e => matches(e, credential))
    .sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id));
  if (!event) throw new Error('No valid recovery event for this passkey was found. Check your relays.');
  const blob = Uint8Array.from(atob(event.content), c => c.charCodeAt(0));
  if (blob.length !== 93 || blob[0] !== 1) throw new Error('Unsupported Keytr recovery data');
  return { event, blob };
}

export async function unseal(blob, credential, prf) {
  const key = await derive(prf, blob.subarray(13, 45));
  try {
    return new Uint8Array(await crypto.subtle.decrypt(cipherParams(blob, credential.id), key, blob.subarray(45)));
  } catch {
    throw new Error('The passkey could not decrypt the recovery event');
  }
}
