import { invokeNative, isNative } from '../../ipc/ipc.js';
import { base64url, decodeId } from './keytr.js';

const utf8 = new TextEncoder();
const salts = { k1: 'keytr-v1', k2: 'keytr-seed-v1' };
const timeout = 120000;

export function credentialOptions({ rpId, challenge, userHandle, id, mode }) {
  const common = { challenge, timeout };
  if (mode) {
    common.extensions = { prf: { eval: { first: base64url(utf8.encode(salts[mode])) } } };
  }
  if (!userHandle) {
    return {
      ...common, rpId, userVerification: 'required',
      allowCredentials: id ? [{ type: 'public-key', id }] : [],
    };
  }
  const name = mode === 'k2' ? 'New Nostr identity' : 'Nostr ' + userHandle.slice(0, 12);
  return {
    ...common,
    rp: { id: rpId, name: 'Nostr signer' },
    user: { id: userHandle, name, displayName: name },
    pubKeyCredParams: [-7, -257].map(alg => ({ type: 'public-key', alg })),
    authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
    attestation: 'none',
  };
}

async function android(request) {
  const operation = request.userHandle ? 'create' : 'get';
  const publicKey = credentialOptions(request);
  const result = await androidMessage({ operation, publicKey, id: request.challenge });
  if (result.error) throw new Error(result.error);
  const credential = result.credential;
  const { response, clientExtensionResults } = credential;
  const client = JSON.parse(new TextDecoder().decode(decodeId(response.clientDataJSON)));
  if (credential.type !== 'public-key' || client.challenge !== request.challenge ||
      client.type !== 'webauthn.' + operation) throw new Error('Unexpected passkey response');
  if (operation === 'get') {
    const data = decodeId(response.authenticatorData);
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(request.rpId)));
    if (data.length < 37 || (data[32] & 5) !== 5 || hash.some((b, i) => b !== data[i])) {
      throw new Error('Passkey verification failed');
    }
  }
  return {
    id: credential.rawId, userHandle: response.userHandle,
    prf: clientExtensionResults?.prf?.results?.first,
  };
}

async function androidMessage(message) {
  const bridge = window.signerPasskeys;
  const id = message.id || crypto.randomUUID();
  let timer;
  const credential = await new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Passkey request timed out')), timeout + 5000);
    bridge.onmessage = event => {
      try {
        const result = JSON.parse(event.data);
        if (result.id !== id) return;
        if (result.error) throw new Error(result.error);
        resolve(result);
      } catch (error) {
        reject(error);
      }
    };
    bridge.postMessage(JSON.stringify({ ...message, id }));
  }).finally(() => {
    clearTimeout(timer);
    bridge.onmessage = null;
  });
  return credential;
}

async function windows({ challenge, userHandle, id, mode }) {
  const action = userHandle ? 'create' : id ? 'get' : 'discover';
  const result = await invokeNative('nostr.' + action,
    [challenge, mode || '', userHandle || id || ''].join(':'), timeout + 5000);
  if (result.error) throw new Error(result.error);
  return result;
}

// Check availability without opening a prompt or exposing the credential bridge.
export async function getPasskeyRpId() {
  return (await nativePasskeys()).rpId;
}

export async function nativePasskeys() {
  if (!isNative() || !globalThis.crypto?.subtle) throw new Error('Passkeys require a secure native Crossweb app');
  const { platform, rpId, error } = await invokeNative('nostr.info', '');
  if (error) throw new Error(error);
  if (!rpId || rpId.length > 253 || !rpId.split('.').every(label => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    throw new Error('Configure the signer relying-party domain');
  }
  if (!['windows', 'android'].includes(platform)) throw new Error('Unsupported passkey platform');
  if (platform === 'android' && rpId.endsWith('.invalid')) {
    throw new Error('Configure a signer domain with Android Digital Asset Links before using passkeys');
  }
  if (platform === 'android' && !window.signerPasskeys) {
    throw new Error('Passkeys require Android 9 or later and an updated Android System WebView');
  }
  const invoke = platform === 'android' ? android : windows;
  return {
    rpId,
    async storeSessionSecret(publicKeyHex, secret) {
      if (platform !== 'android') return;
      const result = await androidMessage({
        operation: 'cache-session',
        publicKeyHex,
        secret: base64url(secret),
      });
      if (result.error) throw new Error(result.error);
    },
    async loadSessionSecret(publicKeyHex) {
      if (platform !== 'android') return null;
      const result = await androidMessage({ operation: 'load-session', publicKeyHex });
      if (result.error) throw new Error(result.error);
      return result.secret ? decodeId(result.secret) : null;
    },
    async clearSessionSecret() {
      if (platform !== 'android') return;
      const result = await androidMessage({ operation: 'clear-session' });
      if (result.error) throw new Error(result.error);
    },
    async protectSessionSecret(publicKeyHex, secret) {
      const result = platform === 'android'
        ? await androidMessage({
          operation: 'protect-session',
          publicKeyHex,
          secret: base64url(secret),
        })
        : await invokeNative('nostr.protect', `${publicKeyHex}:${base64url(secret)}`);
      if (result.error) throw new Error(result.error);
      return result.protectedSecret;
    },
    async unprotectSessionSecret(publicKeyHex, protectedSecret) {
      const result = platform === 'android'
        ? await androidMessage({ operation: 'unprotect-session', publicKeyHex, protectedSecret })
        : await invokeNative('nostr.unprotect', `${publicKeyHex}:${protectedSecret}`);
      if (result.error) throw new Error(result.error);
      return result.secret ? decodeId(result.secret) : null;
    },
    async request(options) {
      const challenge = base64url(crypto.getRandomValues(new Uint8Array(32)));
      const result = await invoke({ ...options, rpId, challenge });
      decodeId(result.id);
      return {
        id: result.id,
        userHandle: result.userHandle || undefined,
        prf: result.prf ? decodeId(result.prf) : undefined,
      };
    },
  };
}
