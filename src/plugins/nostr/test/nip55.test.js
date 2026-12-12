import test from 'node:test';
import assert from 'node:assert/strict';
import {
  approveNip55Request,
  deliverNip55Response,
  handleNip55Request,
  parseNip55Request,
} from '../js/nip55.js';

const publicKey = 'a'.repeat(64);
const otherPublicKey = 'c'.repeat(64);
const zapEvent = {
  id: 'zap-input',
  pubkey: '0'.repeat(64),
  content: 'encrypted-content',
};
const decryptedZapEvent = '{"id":"zap-decrypted","content":"decrypted-content"}';

function createSigner(calls = []) {
  return {
    async getPublicKey() {
      calls.push(['get_public_key']);
      return publicKey;
    },
    async signEvent(event) {
      calls.push(['sign_event', event]);
      return { ...event, pubkey: publicKey, sig: 'b'.repeat(128) };
    },
    async decryptZapEvent(event) {
      calls.push(['decrypt_zap_event', event]);
      return decryptedZapEvent;
    },
    nip04: {
      async encrypt(pubkey, plaintext) {
        calls.push(['nip04_encrypt', pubkey, plaintext]);
        return 'nip04-ciphertext';
      },
      async decrypt(pubkey, ciphertext) {
        calls.push(['nip04_decrypt', pubkey, ciphertext]);
        return ciphertext === zapEvent.content ? decryptedZapEvent : 'nip04-plaintext';
      },
    },
    nip44: {
      async encrypt(pubkey, plaintext) {
        calls.push(['nip44_encrypt', pubkey, plaintext]);
        return 'nip44-ciphertext';
      },
      async decrypt(pubkey, ciphertext) {
        calls.push(['nip44_decrypt', pubkey, ciphertext]);
        return 'nip44-plaintext';
      },
    },
  };
}

test('normalizes raw Intent, Web URI, and extras-only requests without double decoding', () => {
  const rawEvent = '{"kind":1,"content":"100% ready"}';
  assert.deepEqual(parseNip55Request({
    data: `nostrsigner:${rawEvent}`,
    requestId: 'native-request-id',
    appName: 'Client',
    extras: {
      type: 'sign_event',
      id: 'client-id',
      current_user: publicKey,
      permissions: '[{"type":"sign_event","kind":1}]',
      payload: '{"kind":99}',
    },
  }), {
    type: 'sign_event',
    payload: rawEvent,
    id: 'client-id',
    current_user: publicKey,
    permissions: '[{"type":"sign_event","kind":1}]',
    requestId: 'native-request-id',
    appName: 'Client',
    transport: 'intent',
  });

  const onceEncoded = encodeURIComponent(JSON.stringify({
    kind: 1,
    content: 'literal %2F text',
  }));
  const webRequest = parseNip55Request(
    `nostrsigner:${onceEncoded}?type=sign_event&id=web-id&current_user=${publicKey}&pubkey=${otherPublicKey}&permissions=%5B%7B%22type%22%3A%22sign_event%22%7D%5D&returnType=event&compressionType=gzip&callbackUrl=https%3A%2F%2Fclient.example%2Freturn%3Fevent%3D`,
  );
  assert.equal(webRequest.payload, '{"kind":1,"content":"literal %2F text"}');
  assert.equal(webRequest.id, 'web-id');
  assert.equal(webRequest.current_user, publicKey);
  assert.equal(webRequest.pubkey, otherPublicKey);
  assert.equal(webRequest.permissions, '[{"type":"sign_event"}]');
  assert.equal(webRequest.returnType, 'event');
  assert.equal(webRequest.compressionType, 'gzip');
  assert.equal(webRequest.callbackUrl, 'https://client.example/return?event=');
  assert.equal(webRequest.transport, 'web');

  assert.deepEqual(parseNip55Request({
    extras: { type: 'nip44_encrypt', payload: 'canonical', plainText: 'alias' },
  }), {
    type: 'nip44_encrypt',
    payload: 'canonical',
    transport: 'intent',
  });
  assert.equal(parseNip55Request({
    extras: { type: 'nip44_encrypt', plainText: 'alias' },
  }).payload, 'alias');
  assert.equal(parseNip55Request({
    extras: { type: 'nip44_decrypt', encryptedText: 'cipher' },
  }).payload, 'cipher');
  assert.throws(() => parseNip55Request(
    `nostrsigner:${onceEncoded}?type=sign_event&type=nip04_encrypt`,
  ), /duplicate.*type/i);
  assert.throws(() => parseNip55Request({
    extras: { type: 'nip44_encrypt', pubkey: otherPublicKey, pubKey: publicKey },
  }), /conflicting pubkey/i);
});

test('handles all supported NIP-55 methods and preserves response identifiers', async () => {
  const calls = [];
  const signer = createSigner(calls);
  const permissions = [{ type: 'sign_event', kind: 1 }];
  assert.deepEqual(await handleNip55Request({
    type: 'get_public_key',
    permissions,
    id: 'public-key-id',
  }, signer), {
    result: publicKey,
    id: 'public-key-id',
  });

  const eventJson = JSON.stringify({
    kind: 1,
    created_at: 1,
    tags: [],
    content: 'hello',
  });
  const signed = await handleNip55Request({
    type: 'sign_event',
    payload: eventJson,
    id: 'sign-id',
  }, signer);
  assert.equal(signed.id, 'sign-id');
  assert.equal(signed.result, 'b'.repeat(128));
  assert.equal(signed.event.pubkey, publicKey);

  const methods = [
    ['nip04_encrypt', 'nip04-ciphertext'],
    ['nip44_encrypt', 'nip44-ciphertext'],
    ['nip04_decrypt', 'nip04-plaintext'],
    ['nip44_decrypt', 'nip44-plaintext'],
  ];
  for (const [type, result] of methods) {
    const request = {
      type,
      pubkey: otherPublicKey,
      payload: type.endsWith('encrypt') ? 'plaintext' : 'ciphertext',
      current_user: publicKey,
    };
    assert.deepEqual(await handleNip55Request(request, signer), { result });
  }

  assert.deepEqual(await handleNip55Request({
    type: 'decrypt_zap_event',
    payload: JSON.stringify(zapEvent),
  }, signer), { result: decryptedZapEvent });
  assert.deepEqual(calls.find((call) => call[0] === 'decrypt_zap_event'), [
    'decrypt_zap_event',
    zapEvent,
  ]);
  const intentReturnOptions = await handleNip55Request({
    transport: 'intent',
    type: 'sign_event',
    payload: eventJson,
    returnType: 'event',
    compressionType: 'gzip',
  }, signer);
  assert.equal(intentReturnOptions.result, 'b'.repeat(128));
  assert.equal(intentReturnOptions.event.pubkey, publicKey);
  assert.throws(() => parseNip55Request({
    extras: { type: 'nip04_encrypt', payload: 'x', pubkey: otherPublicKey, pubKey: publicKey },
  }), /conflicting pubkey/i);
});

test('requires approval for every supported method and never calls the signer on rejection', async () => {
  const requests = [
    { type: 'get_public_key' },
    { type: 'sign_event', payload: '{"kind":1,"created_at":1,"tags":[],"content":"x"}' },
    { type: 'nip04_encrypt', pubkey: otherPublicKey, payload: 'x' },
    { type: 'nip44_encrypt', pubkey: otherPublicKey, payload: 'x' },
    { type: 'nip04_decrypt', pubkey: otherPublicKey, payload: 'x' },
    { type: 'nip44_decrypt', pubkey: otherPublicKey, payload: 'x' },
    { type: 'decrypt_zap_event', payload: JSON.stringify(zapEvent) },
  ];
  for (const request of requests) {
    const calls = [];
    let resolveApproval;
    const approval = new Promise((resolve) => {
      resolveApproval = resolve;
    });
    const pending = approveNip55Request(request, createSigner(calls), () => approval);
    await Promise.resolve();
    assert.deepEqual(calls, [], `${request.type} ran before approval`);
    resolveApproval(false);
    assert.deepEqual(await pending, { rejected: true });
    assert.deepEqual(calls, [], `${request.type} ran after rejection`);
  }
});

test('rejects malformed method payloads before invoking a signer', async () => {
  const invalidRequests = [
    { type: 'sign_event', payload: 'not JSON' },
    { type: 'sign_event', payload: '{}' },
    { type: 'nip44_encrypt', pubkey: 'invalid', payload: 'text' },
    { type: 'decrypt_zap_event', payload: '{"content":"missing pubkey"}' },
    { type: 'get_public_key', permissions: '{"type":"sign_event"}' },
  ];
  for (const request of invalidRequests) {
    const calls = [];
    await assert.rejects(handleNip55Request(request, createSigner(calls)));
    assert.deepEqual(calls, [], `${request.type} invoked the signer before validation`);
  }
});

test('rejects unsupported methods before invoking a signer', async () => {
  const calls = [];
  await assert.rejects(
    handleNip55Request({ type: 'sign_message', payload: 'message' }, createSigner(calls)),
    /Unsupported NIP-55 method/i,
  );
  assert.deepEqual(calls, []);
});

test('rejects invalid Web return options instead of silently defaulting them', async () => {
  const event = '{"kind":1,"created_at":1,"tags":[],"content":"x"}';
  const invalidRequests = [
    { type: 'sign_event', payload: event, returnType: '' },
    { type: 'sign_event', payload: event, returnType: 'signature', compressionType: 'gzip' },
    { type: 'sign_event', payload: event, returnType: 'event', compressionType: '' },
    { type: 'get_public_key', returnType: 'event' },
  ];

  for (const request of invalidRequests) {
    const calls = [];
    await assert.rejects(handleNip55Request(request, createSigner(calls)));
    assert.deepEqual(calls, [], `${request.type} invoked the signer before option validation`);
  }

  const invalidDeliveryOptions = [
    { method: 'sign_event', returnType: '', compressionType: 'none' },
    { method: 'sign_event', returnType: 'event', compressionType: '' },
    { method: 'sign_event', returnType: 'signature', compressionType: 'gzip' },
  ];
  for (const options of invalidDeliveryOptions) {
    let delivered = false;
    await assert.rejects(deliverNip55Response(
      { result: 'signature-value', event: { id: 'signed-event' } },
      { ...options, clipboardWrite: async () => { delivered = true; } },
    ));
    assert.equal(delivered, false);
  }
});

test('runs an approved operation only after the approval decision resolves', async () => {
  const calls = [];
  let resolveApproval;
  const approval = new Promise((resolve) => {
    resolveApproval = resolve;
  });
  const pending = approveNip55Request(
    { type: 'get_public_key', id: 'approved-id' },
    createSigner(calls),
    () => approval,
  );
  await Promise.resolve();
  assert.deepEqual(calls, []);
  resolveApproval(true);
  assert.deepEqual(await pending, { result: publicKey, id: 'approved-id' });
  assert.deepEqual(calls, [['get_public_key']]);
});

test('delivers successful Web results to HTTPS callbacks or clipboard, including gzip events', async () => {
  const callbacks = [];
  await deliverNip55Response(
    { result: 'signature-value' },
    {
      callbackUrl: 'https://client.example/return?result=',
      returnType: 'signature',
      navigate: (url) => callbacks.push(url),
    },
  );
  assert.deepEqual(callbacks, ['https://client.example/return?result=signature-value']);

  for (const result of ['cipher+text&part#fragment', 'decrypted+text&part#fragment']) {
    await deliverNip55Response(
      { result },
      {
        callbackUrl: 'https://client.example/return?result=',
        navigate: (url) => callbacks.push(url),
      },
    );
    const callbackUrl = callbacks.at(-1);
    const encodedValue = callbackUrl.slice('https://client.example/return?result='.length);
    assert.equal(encodedValue, encodeURIComponent(result));
    const callback = new URL(callbackUrl);
    assert.equal(callback.searchParams.get('result'), result);
    assert.equal(decodeURIComponent(encodedValue), result);
  }

  const copied = [];
  await deliverNip55Response(
    { result: 'signature-value' },
    { clipboardWrite: async (value) => copied.push(value) },
  );
  assert.deepEqual(copied, ['signature-value']);

  const eventJson = '{"id":"signed-event","content":"hello"}';
  await deliverNip55Response(
    { result: 'signature-value', event: JSON.parse(eventJson) },
    {
      method: 'sign_event',
      returnType: 'event',
      compressionType: 'none',
      clipboardWrite: async (value) => copied.push(value),
    },
  );
  assert.equal(copied[1], eventJson);

  const reservedEventJson = JSON.stringify({ content: 'cipher+text&part#fragment' });
  await deliverNip55Response(
    { result: 'signature-value', event: JSON.parse(reservedEventJson) },
    {
      callbackUrl: 'https://client.example/return?event=',
      method: 'sign_event',
      returnType: 'event',
      navigate: (url) => callbacks.push(url),
    },
  );
  const eventCallbackValue = callbacks.at(-1).slice('https://client.example/return?event='.length);
  assert.equal(eventCallbackValue, encodeURIComponent(reservedEventJson));
  assert.equal(decodeURIComponent(eventCallbackValue), reservedEventJson);

  await deliverNip55Response(
    { result: 'signature-value', event: JSON.parse(eventJson) },
    {
      callbackUrl: 'https://client.example/return?event=',
      method: 'sign_event',
      returnType: 'event',
      compressionType: 'gzip',
      navigate: (url) => callbacks.push(url),
    },
  );
  const encoded = decodeURIComponent(
    callbacks.at(-1).slice('https://client.example/return?event='.length),
  );
  assert.ok(encoded.startsWith('Signer1'));
  const compressed = Uint8Array.from(atob(encoded.slice('Signer1'.length)), (char) => char.charCodeAt(0));
  const decompressed = await new Response(
    new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip')),
  ).text();
  assert.equal(decompressed, eventJson);

  let delivered = false;
  await assert.rejects(deliverNip55Response(
    { result: 'misleading-success', rejected: true },
    { clipboardWrite: async () => { delivered = true; } },
  ), /rejected/i);
  assert.equal(delivered, false);
  await assert.rejects(deliverNip55Response(
    { error: 'signing failed' },
    { clipboardWrite: async () => { delivered = true; } },
  ), /failed/i);
  await assert.rejects(deliverNip55Response(
    { result: 'signature-value' },
    {
      callbackUrl: 'http://client.example/return?result=',
      navigate: async () => { delivered = true; },
    },
  ), /HTTPS/i);
  await assert.rejects(deliverNip55Response(
    { result: 'signature-value' },
    {
      callbackUrl: 'not a URL',
      navigate: async () => { delivered = true; },
    },
  ), /valid HTTPS/i);
  assert.equal(delivered, false);
});
