import { getPublicKey } from 'nostr-tools';
import { base64url, decodeId, derive, hex, marker, parseSecret, seal, selectRecovery, unseal } from './keytr.js';
import { nativePasskeys } from './passkeys.js';
import { recoveryRelays, selectedRelays } from './relays.js';

const STORAGE = 'crossweb.nostr.passkey.v1';
const TRUSTED_SESSION_STORAGE = 'crossweb.nostr.trusted-session.v1';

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

// Only the public credential reference, signed K1 ciphertext and explicitly
// trusted OS-protected session ciphertext persist. The raw key stays in memory.
export function createIdentityStore({
  passkeys = nativePasskeys,
  relays = recoveryRelays(selectedRelays),
  storage = () => globalThis.localStorage,
} = {}) {
  let busy = false;
  let sessionSecret = null;
  let sessionPublicKey = '';
  let sessionExpiresAt = 0;
  let sessionTimer = null;
  let sessionProvider = null;
  let lastProvider = null;
  let persistTask = null;

  async function exclusive(run) {
    if (busy) throw new Error('A passkey request is already in progress');
    busy = true;
    try {
      const provider = await passkeys();
      lastProvider = provider;
      return await run(provider);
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

  function trustedSession(credential) {
    let item;
    try {
      item = JSON.parse(storage().getItem(TRUSTED_SESSION_STORAGE) || 'null');
    } catch {
      clearTrustedSession();
      return null;
    }
    if (!item) return null;
    if (item.publicKeyHex !== credential?.publicKeyHex || item.rpId !== credential?.rpId ||
        typeof item.protectedSecret !== 'string' || !item.protectedSecret) {
      clearTrustedSession();
      return null;
    }
    return item;
  }

  function clearTrustedSession() {
    try { storage().removeItem(TRUSTED_SESSION_STORAGE); } catch { /* best effort when storage is unavailable */ }
  }

  function remember(credential) {
    lockSession();
    storage().setItem(STORAGE, JSON.stringify(credential));
    return { publicKeyHex: credential.publicKeyHex };
  }

  function lockSession({ preserveNative = false } = {}) {
    const provider = sessionProvider || lastProvider;
    clearTimeout(sessionTimer);
    sessionTimer = null;
    sessionSecret?.fill(0);
    sessionSecret = null;
    sessionPublicKey = '';
    sessionExpiresAt = 0;
    sessionProvider = null;
    if (!preserveNative) {
      clearTrustedSession();
      const clearing = provider?.clearSessionSecret?.();
      clearing?.catch(() => {});
    }
  }

  async function cacheSession(secret, publicKeyHex, durationMs, provider) {
    const previousProvider = sessionProvider;
    lockSession({ preserveNative: true });
    await previousProvider?.clearSessionSecret?.();
    sessionSecret = new Uint8Array(secret);
    sessionPublicKey = publicKeyHex;
    sessionExpiresAt = durationMs === null ? 0 : Date.now() + durationMs;
    sessionProvider = provider;
    if (durationMs !== null) sessionTimer = setTimeout(lockSession, durationMs);
    try {
      await provider.storeSessionSecret?.(publicKeyHex, secret);
    } catch (error) {
      lockSession();
      throw error;
    }
  }

  function sessionStatus() {
    if (sessionSecret && sessionExpiresAt && Date.now() >= sessionExpiresAt) lockSession();
    return { unlocked: Boolean(sessionSecret), expiresAt: sessionExpiresAt };
  }

  async function restoreSessionWith(provider, credential) {
    if (!credential || credential.rpId !== provider.rpId) return false;
    if (sessionStatus().unlocked && sessionPublicKey === credential.publicKeyHex) return true;
    let restored = await provider.loadSessionSecret?.(credential.publicKeyHex);
    if (!restored) {
      const cached = trustedSession(credential);
      if (cached) {
        try {
          restored = await provider.unprotectSessionSecret?.(credential.publicKeyHex, cached.protectedSecret);
        } catch {
          clearTrustedSession();
          return false;
        }
      }
    }
    if (!restored) return false;
    try {
      if (restored.length !== 32 || getPublicKey(restored) !== credential.publicKeyHex) {
        await provider.clearSessionSecret?.();
        return false;
      }
      lockSession({ preserveNative: true });
      sessionSecret = new Uint8Array(restored);
      sessionPublicKey = credential.publicKeyHex;
      sessionExpiresAt = 0;
      sessionProvider = provider;
      try { await provider.storeSessionSecret?.(credential.publicKeyHex, restored); } catch { /* JS session remains usable */ }
      return true;
    } finally {
      restored.fill(0);
    }
  }

  async function restoreSession() {
    return exclusive(async provider => {
      const credential = saved();
      await restoreSessionWith(provider, credential);
      return sessionStatus();
    });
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

  async function unlockSession(durationMs = null) {
    if (durationMs !== null && (!Number.isInteger(durationMs) || durationMs < 60_000 || durationMs > 60 * 60 * 1000)) {
      throw new Error('Signing session duration must be between 1 and 60 minutes, or until locked');
    }
    if (sessionStatus().unlocked) return sessionStatus();
    return exclusive(async provider => {
      const credential = saved();
      if (!credential || credential.rpId !== provider.rpId) {
        throw new Error('Load a passkey before unlocking the signing session');
      }
      const handle = await handleFor(credential.mode, credential.publicKeyHex);
      await unlock(provider, credential, handle, async (secret, publicKeyHex) => {
        await cacheSession(secret, publicKeyHex, durationMs, provider);
        return true;
      });
      return sessionStatus();
    });
  }

  async function persistTrustedSession() {
    if (persistTask) return persistTask;
    persistTask = (async () => {
      const credential = saved();
      if (!credential || !sessionStatus().unlocked ||
          sessionPublicKey !== credential.publicKeyHex) {
        throw new Error('Unlock the current identity before trusting a signing kind');
      }
      const provider = sessionProvider || await passkeys();
      if (credential.rpId !== provider.rpId) throw new Error('Load a passkey for this domain first');
      if (typeof provider.protectSessionSecret !== 'function') {
        throw new Error('This platform cannot store an unattended trusted signing session');
      }
      if (typeof provider.unprotectSessionSecret === 'function' && trustedSession(credential)) return;
      const publicKeyHex = sessionPublicKey;
      const secret = new Uint8Array(sessionSecret);
      try {
        const protectedSecret = await provider.protectSessionSecret(publicKeyHex, secret);
        if (!sessionStatus().unlocked || sessionPublicKey !== publicKeyHex) {
          throw new Error('The signing session was locked before it could be trusted');
        }
        if (typeof protectedSecret !== 'string' || !protectedSecret) {
          throw new Error('Unable to protect the trusted signing session');
        }
        storage().setItem(TRUSTED_SESSION_STORAGE, JSON.stringify({
          publicKeyHex: credential.publicKeyHex,
          rpId: credential.rpId,
          protectedSecret,
        }));
      } finally {
        secret.fill(0);
      }
    })().finally(() => { persistTask = null; });
    return persistTask;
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
      lockSession();
      storage().removeItem(STORAGE);
    },
    unlockSession,
    persistTrustedSession,
    restoreSession,
    lockSession,
    sessionStatus,
    withSecret: use => exclusive(async provider => {
      const credential = saved();
      if (sessionStatus().unlocked && credential?.publicKeyHex === sessionPublicKey && credential.rpId === provider.rpId) {
        const secret = new Uint8Array(sessionSecret);
        try {
          return await use(secret, sessionPublicKey);
        } finally {
          secret.fill(0);
        }
      }
      if (await restoreSessionWith(provider, credential)) {
        const secret = new Uint8Array(sessionSecret);
        try {
          return await use(secret, sessionPublicKey);
        } finally {
          secret.fill(0);
        }
      }
      lockSession();
      if (!credential || credential.rpId !== provider.rpId) throw new Error('Load a passkey for this domain first');
      const handle = await handleFor(credential.mode, credential.publicKeyHex);
      return unlock(provider, credential, handle, use);
    }),
  };
}
