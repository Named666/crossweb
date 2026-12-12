import { getPublicKey } from 'nostr-tools';
import { base64url, decodeId, derive, hex, marker, parseSecret, seal, selectRecovery, unseal } from './keytr.js';
import { nativePasskeys } from './passkeys.js';
import { recoveryRelays, selectedRelays } from './relays.js';

const STORAGE = 'crossweb.nostr.passkey.v1';

async function handleFor(mode, publicKeyHex) {
  if (mode === 'k2') return base64url(await marker());
  if (mode !== 'k1' || !/^[0-9a-f]{64}$/.test(publicKeyHex)) throw new Error('Invalid saved identity');
  return base64url(Uint8Array.from(publicKeyHex.match(/../g), b => parseInt(b, 16)));
}

async function targeted(provider, credential, handle) {
  const { id, mode } = credential;
  const result = await provider.request({ id, mode });
  if (result.id !== id || (result.userHandle && result.userHandle !== handle)) {
    result.prf?.fill(0);
    throw new Error('The selected passkey does not match the requested identity');
  }
  if (result.prf?.length !== 32) {
    result.prf?.fill(0);
    throw new Error('This passkey did not provide a 32-byte PRF result');
  }
  return result.prf;
}

// Only the public credential reference and signed K1 ciphertext persist.
// Each private operation re-asserts the exact credential and verifies the
// resulting public key, including after a reload or a change to local storage.
export function createIdentityStore({
  passkeys = nativePasskeys,
  relays = recoveryRelays(selectedRelays),
  storage = () => globalThis.localStorage,
} = {}) {
  let busy = false;

  async function exclusive(run) {
    if (busy) throw new Error('A passkey request is already in progress');
    busy = true;
    try {
      return await run(await passkeys());
    } finally {
      busy = false;
    }
  }

  function saved() {
    const item = JSON.parse(storage().getItem(STORAGE) || 'null');
    if (item) {
      decodeId(item.id);
      if (!['k1', 'k2'].includes(item.mode) || !/^[a-f0-9]{64}$/.test(item.publicKeyHex)) {
        throw new Error('Invalid saved identity. Load your passkey again.');
      }
    }
    return item;
  }

  function remember(credential) {
    storage().setItem(STORAGE, JSON.stringify(credential));
    return { publicKeyHex: credential.publicKeyHex };
  }

  async function register(provider, mode, input) {
    const secret = mode === 'k1' ? parseSecret(input) : undefined;
    const credential = { mode, rpId: provider.rpId };
    let prf, derived;
    try {
      if (secret) credential.publicKeyHex = getPublicKey(secret);
      const userHandle = await handleFor(mode, credential.publicKeyHex);
      const created = await provider.request({ mode, userHandle });
      credential.id = created.id;
      prf = created.prf ?? await targeted(provider, credential, userHandle);
      if (secret) {
        credential.event = await seal(secret, credential, prf);
      } else {
        derived = await derive(prf);
        credential.publicKeyHex = getPublicKey(derived);
      }
    } finally {
      secret?.fill(0);
      derived?.fill(0);
      prf?.fill(0);
    }
    if (credential.event) await relays.publish(credential.event);
    return remember(credential);
  }

  async function unlock(provider, credential, handle, use) {
    const prf = await targeted(provider, credential, handle);
    let secret;
    try {
      if (credential.mode === 'k2') {
        secret = await derive(prf);
      } else {
        const events = credential.event ? [credential.event] : await relays.fetch(credential);
        const { blob, event } = selectRecovery(events, credential);
        secret = await unseal(blob, credential, prf);
        credential.event = event;
      }
      const actual = getPublicKey(secret);
      if (credential.publicKeyHex && actual !== credential.publicKeyHex) {
        throw new Error('The recovered key does not match this identity');
      }
      return await use(secret, actual);
    } finally {
      secret?.fill(0);
      prf?.fill(0);
    }
  }

  async function discover(provider) {
    // Discover without PRF, then evaluate just the salt for the selected handle.
    const { id, userHandle } = await provider.request({});
    const raw = decodeId(userHandle);
    if (raw.length !== 32) throw new Error('Passkey user handle must contain 32 bytes');
    const passseed = userHandle === base64url(await marker());
    const credential = { id, rpId: provider.rpId, mode: passseed ? 'k2' : 'k1' };
    if (!passseed) credential.publicKeyHex = hex(raw);
    credential.publicKeyHex = await unlock(provider, credential, userHandle, (_, key) => key);
    return remember(credential);
  }

  return {
    generate: () => exclusive(provider => register(provider, 'k2')),
    import: value => exclusive(provider => register(provider, 'k1', value)),
    load: () => exclusive(discover),
    async current() {
      const credential = saved();
      if (credential && credential.rpId === (await passkeys()).rpId) return credential.publicKeyHex;
    },
    forget() {
      if (busy) throw new Error('Wait for the passkey request to finish');
      storage().removeItem(STORAGE);
    },
    withSecret: use => exclusive(async provider => {
      const credential = saved();
      if (!credential || credential.rpId !== provider.rpId) throw new Error('Load a passkey for this domain first');
      const handle = await handleFor(credential.mode, credential.publicKeyHex);
      return unlock(provider, credential, handle, use);
    }),
  };
}
