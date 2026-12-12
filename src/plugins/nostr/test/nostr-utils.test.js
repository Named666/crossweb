import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildProfileContent,
  buildRelayTags,
  normalizeRelayUrl,
} from '../js/profile.js';
import {
  keystoreEncrypt,
  keystoreLoad,
  keystoreSave,
} from '../../keystore/index.js';
import { handleNip55Request } from '../js/nip55.js';

const privateKeyHex = '0'.repeat(63) + '1';

test('normalizes relay URLs and rejects insecure or invalid relays', () => {
  assert.equal(normalizeRelayUrl(' wss://relay.example/ '), 'wss://relay.example/');
  assert.throws(() => normalizeRelayUrl('ws://relay.example'), /wss/i);
  assert.throws(() => normalizeRelayUrl('not a url'), /relay URL/i);
});

test('builds NIP-65 tags with read/write markers', () => {
  assert.deepEqual(buildRelayTags(
    ['wss://relay.example', 'wss://read.example'],
    ['wss://relay.example', 'wss://write.example'],
  ), [
    ['r', 'wss://read.example/', 'read'],
    ['r', 'wss://relay.example/'],
    ['r', 'wss://write.example/', 'write'],
  ]);
});

test('builds kind-0 metadata without publishing empty fields', () => {
  assert.deepEqual(JSON.parse(buildProfileContent({
    name: '  Ada  ',
    about: '',
    picture: 'https://images.example/ada.png',
  })), {
    name: 'Ada',
    picture: 'https://images.example/ada.png',
  });
  assert.throws(() => buildProfileContent({
    name: '',
    about: '',
    picture: '',
  }), /at least one/i);
  assert.throws(() => buildProfileContent({
    name: 'Ada',
    about: '',
    picture: 'javascript:alert(1)',
  }), /picture URL/i);
});

test('fails closed for key operations without a native secure-storage bridge', async () => {
  await assert.rejects(keystoreEncrypt(privateKeyHex), /native Crossweb app/i);
  await assert.rejects(keystoreSave('encrypted'), /native Crossweb app/i);
  await assert.rejects(keystoreLoad(), /native Crossweb app/i);
});

test('handles NIP-55 public-key and signing requests after caller approval', async () => {
  const signer = {
    async getPublicKey() {
      return 'a'.repeat(64);
    },
    async signEvent(event) {
      return { ...event, pubkey: 'a'.repeat(64), sig: 'b'.repeat(128) };
    },
  };
  const publicKey = await handleNip55Request({
    type: 'get_public_key',
  }, signer);
  const signed = await handleNip55Request({
    type: 'sign_event',
    payload: JSON.stringify({
      kind: 1,
      created_at: 1,
      tags: [],
      content: 'hello',
    }),
  }, signer);

  assert.deepEqual(publicKey, { result: 'a'.repeat(64) });
  assert.equal(signed.result, 'b'.repeat(128));
  assert.equal(signed.event.pubkey, 'a'.repeat(64));
});

test('rejects NIP-55 requests targeting a different identity or invalid key', async () => {
  const signer = {
    async getPublicKey() {
      return 'a'.repeat(64);
    },
    nip44: {
      async encrypt() {
        return 'ciphertext';
      },
    },
  };
  await assert.rejects(handleNip55Request({
    type: 'get_public_key',
    current_user: 'c'.repeat(64),
  }, signer), /different Nostr identity/i);
  await assert.rejects(handleNip55Request({
    type: 'nip44_encrypt',
    pubkey: 'not-a-key',
    plainText: 'secret',
  }, signer), /hexadecimal pubkey/i);
  await assert.rejects(handleNip55Request({
    type: 'sign_event',
    payload: '{}',
    returnType: 'event',
    compressionType: 'gzip',
    callbackUrl: 'http://example.test/return',
  }, signer), /callbackUrl must use HTTPS/i);
  await assert.rejects(handleNip55Request({
    type: 'unknown_method',
  }, signer), /unsupported NIP-55 method/i);
});
