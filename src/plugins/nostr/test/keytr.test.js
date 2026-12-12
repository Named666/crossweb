import assert from 'node:assert/strict';
import { createDecipheriv, createHash, hkdfSync } from 'node:crypto';
import test from 'node:test';
import { finalizeEvent, getPublicKey, nip19, verifyEvent } from 'nostr-tools';
import { createIdentityStore } from '../js/identity.js';
import { recoveryRelays } from '../js/relays.js';
import { base64url, hex, parseSecret, selectRecovery, unseal } from '../js/keytr.js';
import { createNostrSigner } from '../js/nostr.js';
import { credentialOptions, nativePasskeys } from '../js/passkeys.js';

const rpId = 'signer.example';
const id = Buffer.from([251, 255, 0, 1]).toString('base64url');
const key = new Uint8Array(32).fill(7);
const pubkey = getPublicKey(key);
const nsec = nip19.nsecEncode(key);
const seed = new Uint8Array(32).fill(0xab);
const marker = createHash('sha256').update('keytr-passseed-v1').digest('base64url');
const signingKey = new Uint8Array(hkdfSync('sha256', seed, 'passseed-v1', 'keytr passseed v1', 32));
const template = { kind: 1, created_at: 42, tags: [], content: 'hello' };

function setup({ registrationPrf = true } = {}) {
  const state = { requests: [], events: [], fetched: [], outputs: [], seed, id };
  const storage = {
    getItem: () => state.saved,
    setItem: (_, value) => { state.saved = value; },
    removeItem: () => { state.saved = null; },
  };
  const provider = {
    rpId,
    async request(options) {
      state.requests.push(options);
      if (options.userHandle) state.handle = options.userHandle;
      if (!options.mode) return { userHandle: state.handle, id };
      const prf = options.userHandle && !registrationPrf ? undefined : state.seed?.slice();
      if (prf) state.outputs.push(prf);
      return { id: state.id, prf, userHandle: state.handle };
    },
  };
  const pool = {
    async ensureRelay(url) {
      assert.equal(url, 'wss://write.example/');
      if (state.offline) throw new Error('offline');
      return {
        async publish(event) {
          if (state.reject) throw new Error('rejected');
          state.events.push(JSON.parse(JSON.stringify(event)));
          return '';
        },
      };
    },
    async querySync(urls, filter) {
      assert.deepEqual(urls, ['wss://read.example/', 'wss://write.example/']);
      state.fetched.push(filter);
      return state.events;
    },
  };
  const relays = recoveryRelays(mode => ['wss://' + mode + '.example'], pool);
  const store = createIdentityStore({ passkeys: async () => provider, relays, storage: () => storage });
  return { state, store, signer: createNostrSigner(store) };
}

test('K2 derives the reference HKDF key, rediscovers it and signs without a relay', async () => {
  const { state, store, signer } = setup({ registrationPrf: false });
  const expected = { publicKeyHex: getPublicKey(signingKey) };
  assert.deepEqual(await store.generate(), expected);
  assert.deepEqual(state.requests, [{ mode: 'k2', userHandle: marker }, { mode: 'k2', id }]);
  assert.deepEqual(Object.keys(JSON.parse(state.saved)).sort(), ['id', 'mode', 'publicKeyHex', 'rpId']);
  store.forget();
  assert.deepEqual(await store.load(), expected);
  assert.deepEqual(state.requests.slice(-2), [{}, { mode: 'k2', id }]);
  assert.equal(await store.withSecret(secret => nip19.nsecEncode(secret)), nip19.nsecEncode(signingKey));
  const signed = await signer.signEvent(template);
  assert.equal(signed.pubkey, expected.publicKeyHex);
  assert.ok(verifyEvent(JSON.parse(JSON.stringify(signed))));
  assert.deepEqual(state.events, []);
  assert.deepEqual(state.fetched, []);
  assert.ok(state.outputs.every(output => output.every(b => !b)));
});

test('K1 imports an nsec and creates an independently decryptable, signed kind 31777 event', async () => {
  const { state, store, signer } = setup();
  assert.deepEqual(await store.import(nsec), { publicKeyHex: pubkey });
  const userHandle = Buffer.from(pubkey, 'hex').toString('base64url');
  assert.deepEqual(state.requests, [{ mode: 'k1', userHandle }]);
  const [event] = state.events;
  assert.ok(verifyEvent(event));
  assert.equal(event.pubkey, pubkey);
  assert.equal(event.kind, 31777);
  assert.deepEqual(event.tags, [['d', id], ['rp', rpId], ['algo', 'aes-256-gcm'], ['kdf', 'hkdf-sha256'], ['v', '1']]);
  const blob = Buffer.from(event.content, 'base64');
  assert.equal(blob.length, 93);
  assert.equal(blob[0], 1);
  const material = hkdfSync('sha256', seed, blob.subarray(13, 45), 'keytr nsec encryption v1', 32);
  const cipher = createDecipheriv('aes-256-gcm', material, blob.subarray(1, 13));
  cipher.setAAD(Buffer.concat([Buffer.from('keytr\x01'), Buffer.from(id, 'base64url')]));
  cipher.setAuthTag(blob.subarray(77));
  assert.equal(Buffer.concat([cipher.update(blob.subarray(45, 77)), cipher.final()]).toString('hex'), hex(key));
  for (const secret of [nsec, hex(key), hex(seed), base64url(seed)]) assert.ok(!state.saved.includes(secret));
  store.forget();
  assert.deepEqual(await store.load(), { publicKeyHex: pubkey });
  assert.deepEqual(state.requests.slice(-2), [{}, { id, mode: 'k1' }]);
  assert.deepEqual(state.fetched, [{ kinds: [31777], authors: [pubkey], '#d': [id] }]);
  state.events.length = 0;
  assert.equal((await signer.signEvent(template)).pubkey, pubkey);
  for (const api of [signer.nip04, signer.nip44]) {
    const encrypted = await api.encrypt(pubkey, 'private');
    assert.equal(await api.decrypt(pubkey, encrypted), 'private');
  }
  assert.equal(state.fetched.length, 1);
  assert.ok(state.outputs.every(output => output.every(b => !b)));
});

test('K1 validates signatures, tags, lengths, version, GCM integrity and credential binding', async () => {
  const { state, store } = setup({ registrationPrf: false });
  await store.import(nsec);
  const [event] = state.events;
  const credential = { id, rpId, publicKeyHex: pubkey };
  const { blob } = selectRecovery([event], credential);
  const sign = changes => finalizeEvent({ ...event, ...changes }, key);
  for (const bad of [
    { ...event, sig: '0'.repeat(128) },
    sign({ tags: [...event.tags, ['d', id]] }),
    sign({ tags: event.tags.filter(tag => tag[0] !== 'v') }),
    sign({ content: event.content.slice(0, -4) }),
    sign({ content: Buffer.from([2, ...blob.slice(1)]).toString('base64') }),
  ]) {
    assert.throws(() => selectRecovery([bad], credential), /recovery/i);
  }
  for (const changes of [{ id: 'AA' }, { rpId: 'different.example' }, { publicKeyHex: 'a'.repeat(64) }]) {
    assert.throws(() => selectRecovery([event], { ...credential, ...changes }), /recovery/i);
  }
  await assert.rejects(unseal(blob, { ...credential, id: 'AA' }, seed.slice()), /decrypt/);
  blob[92] ^= 1;
  await assert.rejects(unseal(blob, credential, seed.slice()), /decrypt/);
  state.seed = new Uint8Array(32);
  await assert.rejects(store.load(), /decrypt/);
  assert.ok(state.outputs.every(output => output.every(b => !b)));
});

test('failed publication, missing PRF and wrong credentials cannot replace or use the active identity', async () => {
  const { store, state, signer } = setup();
  await store.generate();
  const original = state.saved;
  state.offline = true;
  await assert.rejects(store.import(nsec), /No relay accepted/);
  assert.equal(state.saved, original);
  state.offline = false;
  state.reject = true;
  await assert.rejects(store.import(nsec), /No relay accepted/);
  assert.equal(state.saved, original);
  state.handle = marker;
  state.seed = undefined;
  await assert.rejects(store.generate(), /PRF/);
  assert.equal(state.saved, original);
  state.seed = key;
  await assert.rejects(signer.signEvent(template), /does not match/);
  state.id = 'AA';
  await assert.rejects(signer.signEvent(template), /passkey does not match/);
  state.handle = 'AA';
  await assert.rejects(store.load(), /32 bytes/);
  assert.ok(state.outputs.every(output => output.every(b => !b)));
});

test('invalid nsec input never reaches the provider or appears in errors', async () => {
  const { store, state } = setup();
  for (const bad of ['not a key', nsec.slice(0, -2) + '!!', nip19.nsecEncode(new Uint8Array(32)), 'ff'.repeat(32)]) {
    await assert.rejects(store.import(bad), error => !error.message.includes(bad));
  }
  assert.deepEqual(state.requests, []);
  assert.deepEqual(parseSecret(hex(key)), key);
  await assert.rejects(nativePasskeys(), /native Crossweb/);
});

test('Credential Manager requests resident, verified credentials and unprefixed WebAuthn PRF inputs', () => {
  const challenge = base64url(seed);
  const req = credentialOptions({ rpId, challenge, userHandle: marker, mode: 'k2' });
  assert.equal(req.user.id, marker);
  assert.equal(req.authenticatorSelection.residentKey, 'required');
  assert.equal(req.authenticatorSelection.userVerification, 'required');
  assert.deepEqual(req.pubKeyCredParams.map(param => param.alg), [-7, -257]);
  assert.equal(req.extensions.prf.eval.first, Buffer.from('keytr-seed-v1').toString('base64url'));
  const discover = credentialOptions({ rpId, challenge });
  assert.equal(discover.extensions, undefined);
  assert.deepEqual(discover.allowCredentials, []);
  assert.equal(discover.userVerification, 'required');
  const get = credentialOptions({ rpId, challenge, id, mode: 'k1' });
  assert.deepEqual(get.allowCredentials, [{ type: 'public-key', id }]);
  assert.equal(get.extensions.prf.eval.first, Buffer.from('keytr-v1').toString('base64url'));
});

test('native bridge correlates challenges and checks Android user verification and RP binding', async () => {
  const packets = [];
  let platform = 'android';
  let flags = 5;
  let domain = rpId;
  let cancel = false;
  let stale = false;
  const bridge = {
    postMessage(message) {
      const request = JSON.parse(message);
      const { operation, publicKey } = request;
      packets.push(request);
      const client = { challenge: stale ? 'old' : publicKey.challenge, type: 'webauthn.' + operation };
      const data = Buffer.concat([createHash('sha256').update(domain).digest(), Buffer.from([flags, 0, 0, 0, 1])]);
      const credential = {
        type: 'public-key', rawId: id,
        response: {
          userHandle: marker,
          clientDataJSON: Buffer.from(JSON.stringify(client)).toString('base64url'),
          authenticatorData: data.toString('base64url'),
        },
        clientExtensionResults: { prf: { results: { first: base64url(seed) } } },
      };
      this.onmessage({ data: JSON.stringify({ id: 'unrelated', error: 'wrong reply' }) });
      this.onmessage({ data: JSON.stringify({ id: request.id, credential, error: cancel ? 'cancelled' : undefined }) });
    },
  };
  const external = {
    invoke(message) {
      const request = JSON.parse(message);
      if (request.cmd === 'nostr.info') {
        this.onMessage(request.id, { platform, rpId });
      } else {
        packets.push(request);
        this.onMessage(request.id, { id, userHandle: marker, prf: base64url(seed) });
      }
    },
  };
  globalThis.window = { external, signerPasskeys: bridge };
  try {
    const android = await nativePasskeys();
    const created = await android.request({ userHandle: marker, mode: 'k2' });
    assert.deepEqual(created.prf, seed);
    assert.equal(packets[0].operation, 'create');
    const get = () => android.request({ id, mode: 'k2' });
    assert.deepEqual((await get()).prf, seed);
    assert.equal(packets[1].operation, 'get');
    assert.notEqual(packets[0].publicKey.challenge, packets[1].publicKey.challenge);
    assert.equal(Buffer.from(packets[0].publicKey.challenge, 'base64url').length, 32);
    flags = 1;
    await assert.rejects(get(), /verification failed/);
    flags = 5;
    domain = 'other.example';
    await assert.rejects(get(), /verification failed/);
    stale = true;
    await assert.rejects(get(), /Unexpected/);
    cancel = true;
    await assert.rejects(get(), /cancelled/);
    assert.equal(bridge.onmessage, null);

    platform = 'windows';
    const windows = await nativePasskeys();
    await windows.request({});
    assert.equal(packets.at(-1).cmd, 'nostr.discover');
    assert.match(packets.at(-1).payload, /^[a-zA-Z0-9_-]{43}::$/);
    await windows.request({ id, mode: 'k2' });
    assert.equal(packets.at(-1).cmd, 'nostr.get');
    assert.ok(packets.at(-1).payload.endsWith(':k2:' + id));
    assert.ok(!JSON.stringify(packets).includes(base64url(seed)));
  } finally {
    delete globalThis.window;
  }
});
