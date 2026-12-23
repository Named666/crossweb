const HEX_PUBLIC_KEY = /^[0-9a-f]{64}$/i;
const NIP55_METHODS = new Set([
  'get_public_key',
  'sign_event',
  'nip04_encrypt',
  'nip44_encrypt',
  'nip04_decrypt',
  'nip44_decrypt',
  'decrypt_zap_event',
]);
const REQUEST_FIELDS = [
  'type',
  'id',
  'current_user',
  'pubkey',
  'permissions',
  'callbackUrl',
  'returnType',
  'compressionType',
];
const WEB_QUERY_FIELDS = new Set([...REQUEST_FIELDS, 'pubKey']);

function parseJsonPayload(payload, method) {
  try {
    return JSON.parse(payload);
  } catch {
    throw new Error(`${method} requires a JSON payload`);
  }
}

function validatePublicKey(pubkey) {
  if (!HEX_PUBLIC_KEY.test(pubkey || '')) {
    throw new Error('NIP-55 encryption requests require a 32-byte hexadecimal pubkey');
  }
}

function normalizeFields(source, transport, payload) {
  const request = {};
  for (const field of REQUEST_FIELDS) {
    if (Object.hasOwn(source, field)) request[field] = source[field];
  }
  if (Object.hasOwn(source, 'requestId')) request.requestId = source.requestId;
  if (Object.hasOwn(source, 'appName')) request.appName = source.appName;
  request.transport = transport;

  if (Object.hasOwn(source, 'pubKey')) {
    if (request.pubkey !== undefined && request.pubkey !== source.pubKey) {
      throw new Error('NIP-55 request contains conflicting pubkey and pubKey values');
    }
    if (request.pubkey === undefined) request.pubkey = source.pubKey;
  }

  if (payload !== undefined) request.payload = payload;
  else if (Object.hasOwn(source, 'payload')) request.payload = source.payload;
  else if (request.type === 'nip04_encrypt' || request.type === 'nip44_encrypt') {
    if (Object.hasOwn(source, 'plainText')) request.payload = source.plainText;
  } else if (request.type === 'nip04_decrypt' || request.type === 'nip44_decrypt') {
    if (Object.hasOwn(source, 'encryptedText')) request.payload = source.encryptedText;
  }
  return request;
}

function parseIntentUri(data) {
  if (typeof data !== 'string' || !/^nostrsigner:/i.test(data)) {
    throw new Error('NIP-55 Intent data must use the nostrsigner: scheme');
  }
  return data.slice(data.indexOf(':') + 1);
}

function parseWebUri(uri) {
  if (typeof uri !== 'string' || !/^nostrsigner:/i.test(uri)) {
    throw new Error('NIP-55 Web request must use the nostrsigner: scheme');
  }
  const body = uri.slice(uri.indexOf(':') + 1);
  const queryStart = body.indexOf('?');
  const encodedPayload = queryStart === -1 ? body : body.slice(0, queryStart);
  const query = queryStart === -1 ? '' : body.slice(queryStart + 1);
  let payload;
  try {
    payload = encodedPayload ? decodeURIComponent(encodedPayload) : undefined;
  } catch {
    throw new Error('NIP-55 Web payload has invalid percent encoding');
  }

  const params = new URLSearchParams(query);
  const fields = {};
  for (const field of WEB_QUERY_FIELDS) {
    const values = params.getAll(field);
    if (values.length > 1) {
      throw new Error(`NIP-55 Web request has duplicate ${field} query parameters`);
    }
    if (values.length === 1) fields[field] = values[0];
  }
  return normalizeFields(fields, 'web', payload);
}

export function parseNip55Request(input) {
  if (typeof input === 'string') return parseWebUri(input);
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('NIP-55 request must be an object or nostrsigner: URI');
  }

  if (typeof input.uri === 'string') {
    const request = parseWebUri(input.uri);
    for (const field of ['requestId', 'appName']) {
      if (Object.hasOwn(input, field)) request[field] = input[field];
    }
    if (typeof input.clientPackage === 'string') request.clientPackage = input.clientPackage;
    return request;
  }

  const extras = input.extras && typeof input.extras === 'object'
    ? input.extras
    : input;
  const fields = extras === input
    ? extras
    : {
      ...extras,
      ...(Object.hasOwn(input, 'requestId') ? { requestId: input.requestId } : {}),
      ...(Object.hasOwn(input, 'appName') ? { appName: input.appName } : {}),
    };
  const data = Object.hasOwn(input, 'data') ? input.data : undefined;
  if (data !== undefined && data !== null && data !== '' && !/^nostrsigner:$/i.test(data)) {
    return normalizeFields(fields, 'intent', parseIntentUri(data));
  }
  const transport = extras === input && input.transport === 'web' ? 'web' : 'intent';
  const request = normalizeFields(fields, transport);
  if (typeof input.clientPackage === 'string') request.clientPackage = input.clientPackage;
  return request;
}

function requestContent(request, method) {
  const content = request.payload;
  if (typeof content !== 'string' || !content) {
    throw new Error(`${method} requires a non-empty text payload`);
  }
  return content;
}

function validateWebOptions(request) {
  if (request.transport === 'intent') {
    return { returnType: 'signature', compressionType: 'none' };
  }
  const returnType = request.returnType === undefined ? 'signature' : request.returnType;
  const compressionType = request.compressionType === undefined ? 'none' : request.compressionType;
  if (!['signature', 'event'].includes(returnType)) {
    throw new Error('NIP-55 returnType must be signature or event');
  }
  if (!['none', 'gzip'].includes(compressionType)) {
    throw new Error('Unsupported NIP-55 compression type');
  }
  if (returnType === 'event' && request.type !== 'sign_event') {
    throw new Error('NIP-55 event return type is only valid for sign_event');
  }
  if (compressionType === 'gzip' && (request.type !== 'sign_event' || returnType !== 'event')) {
    throw new Error('NIP-55 gzip compression requires event return type on sign_event');
  }
  if (request.callbackUrl !== undefined) {
    let callback;
    try {
      callback = new URL(request.callbackUrl);
    } catch {
      throw new Error('NIP-55 callbackUrl must be a valid HTTPS URL');
    }
    if (callback.protocol !== 'https:') {
      throw new Error('NIP-55 callbackUrl must use HTTPS');
    }
  }
  return { returnType, compressionType };
}

function withRequestId(response, request) {
  if (Object.hasOwn(request, 'id')) response.id = request.id;
  return response;
}

function validatePermissions(permissions) {
  if (permissions === undefined) return;
  let value = permissions;
  if (typeof value === 'string') {
    value = parseJsonPayload(value, 'get_public_key permissions');
  }
  if (!Array.isArray(value) || value.some((permission) => (
    !permission
    || typeof permission !== 'object'
    || Array.isArray(permission)
    || typeof permission.type !== 'string'
    || !NIP55_METHODS.has(permission.type)
    || (permission.kind !== undefined && !Number.isInteger(permission.kind))
    || (permission.kind !== undefined && permission.type !== 'sign_event')
  ))) {
    throw new Error('get_public_key permissions must be a list of supported method objects');
  }
}

function validateEventObject(event, method) {
  if (
    !event
    || typeof event !== 'object'
    || Array.isArray(event)
    || !Number.isInteger(event.created_at)
    || !Number.isInteger(event.kind)
    || !Array.isArray(event.tags)
    || !event.tags.every((tag) => Array.isArray(tag))
    || typeof event.content !== 'string'
  ) {
    throw new Error(`${method} requires a valid event JSON object`);
  }
}

function prepareRequest(request) {
  switch (request.type) {
    case 'get_public_key':
      validatePermissions(request.permissions);
      return {};
    case 'sign_event': {
      const event = parseJsonPayload(request.payload, request.type);
      validateEventObject(event, request.type);
      return { event };
    }
    case 'nip04_encrypt':
    case 'nip44_encrypt':
    case 'nip04_decrypt':
    case 'nip44_decrypt':
      validatePublicKey(request.pubkey);
      return { content: requestContent(request, request.type) };
    case 'decrypt_zap_event': {
      const event = parseJsonPayload(request.payload, request.type);
      if (!event || typeof event !== 'object' || Array.isArray(event)) {
        throw new Error('decrypt_zap_event requires an event JSON object');
      }
      validatePublicKey(event.pubkey);
      if (typeof event.content !== 'string' || !event.content) {
        throw new Error('Zap event content is required');
      }
      return { event };
    }
    default:
      throw new Error(`Unsupported NIP-55 method: ${request.type}`);
  }
}

export async function handleNip55Request(request, signer) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new Error('NIP-55 request must be an object');
  }
  if (!NIP55_METHODS.has(request.type)) {
    throw new Error(`Unsupported NIP-55 method: ${request.type || '(missing)'}`);
  }
  validateWebOptions(request);
  const prepared = prepareRequest(request);
  if (request.current_user !== undefined && !HEX_PUBLIC_KEY.test(request.current_user || '')) {
    throw new Error('NIP-55 current_user must be a 32-byte hexadecimal public key');
  }

  const publicKey = await signer.getPublicKey();
  if (request.current_user && request.current_user.toLowerCase() !== publicKey.toLowerCase()) {
    throw new Error('This request targets a different Nostr identity');
  }

  switch (request.type) {
    case 'get_public_key':
      return withRequestId({ result: publicKey }, request);

    case 'sign_event': {
      const signedEvent = await signer.signEvent(prepared.event);
      const response = {
        result: signedEvent.sig,
        event: signedEvent,
      };
      return withRequestId(response, request);
    }

    case 'nip04_encrypt':
    case 'nip44_encrypt': {
      validatePublicKey(request.pubkey);
      const result = request.type === 'nip04_encrypt'
        ? await signer.nip04.encrypt(request.pubkey, prepared.content)
        : await signer.nip44.encrypt(request.pubkey, prepared.content);
      return withRequestId({ result }, request);
    }

    case 'nip04_decrypt':
    case 'nip44_decrypt': {
      validatePublicKey(request.pubkey);
      const result = request.type === 'nip04_decrypt'
        ? await signer.nip04.decrypt(request.pubkey, prepared.content)
        : await signer.nip44.decrypt(request.pubkey, prepared.content);
      return withRequestId({ result }, request);
    }

    case 'decrypt_zap_event': {
      const decrypted = typeof signer.decryptZapEvent === 'function'
        ? await signer.decryptZapEvent(prepared.event)
        : await signer.nip04.decrypt(prepared.event.pubkey, prepared.event.content);
      const decryptedEvent = parseJsonPayload(decrypted, request.type);
      if (!decryptedEvent || typeof decryptedEvent !== 'object' || Array.isArray(decryptedEvent)) {
        throw new Error('decrypt_zap_event must return decrypted event JSON');
      }
      return withRequestId({ result: decrypted }, request);
    }

    default:
      throw new Error(`Unsupported NIP-55 method: ${request.type}`);
  }
}

export async function approveNip55Request(request, signer, requestApproval) {
  if (typeof requestApproval !== 'function') {
    throw new Error('NIP-55 requests require explicit approval');
  }
  if (!await requestApproval(request)) {
    return withRequestId({ rejected: true }, request);
  }
  return handleNip55Request(request, signer);
}

async function gzipBase64(value) {
  if (typeof CompressionStream !== 'function') {
    throw new Error('Gzip compression is unavailable in this WebView');
  }
  const compressedStream = new Blob([value])
    .stream()
    .pipeThrough(new CompressionStream('gzip'));
  const compressed = new Uint8Array(await new Response(compressedStream).arrayBuffer());
  let binary = '';
  for (const byte of compressed) binary += String.fromCharCode(byte);
  return `Signer1${btoa(binary)}`;
}

async function responseValue(response, returnType, compressionType) {
  if (returnType === 'event') {
    if (!response.event || typeof response.event !== 'object') {
      throw new Error('NIP-55 event return requires a signed event');
    }
    const eventJson = JSON.stringify(response.event);
    return compressionType === 'gzip' ? gzipBase64(eventJson) : eventJson;
  }
  if (compressionType !== 'none') {
    throw new Error('NIP-55 gzip compression requires event return type');
  }
  if (typeof response.result !== 'string') {
    throw new Error('NIP-55 signature return requires a string result');
  }
  return response.result;
}

export async function deliverNip55Response(response, options = {}) {
  if (!response || typeof response !== 'object') {
    throw new Error('NIP-55 response must be an object');
  }
  if (response.rejected) throw new Error('NIP-55 request was rejected');
  if (response.error) throw new Error(`NIP-55 request failed: ${response.error}`);

  const returnType = options.returnType === undefined ? 'signature' : options.returnType;
  const compressionType = options.compressionType === undefined ? 'none' : options.compressionType;
  if (!['signature', 'event'].includes(returnType)) {
    throw new Error('NIP-55 returnType must be signature or event');
  }
  if (!['none', 'gzip'].includes(compressionType)) {
    throw new Error('Unsupported NIP-55 compression type');
  }
  if (returnType === 'event' && options.method !== 'sign_event') {
    throw new Error('NIP-55 event return type is only valid for sign_event');
  }
  if (compressionType === 'gzip' && returnType !== 'event') {
    throw new Error('NIP-55 gzip compression requires event return type');
  }
  const value = await responseValue(response, returnType, compressionType);
  if (options.callbackUrl !== undefined) {
    let callback;
    try {
      callback = new URL(options.callbackUrl);
    } catch {
      throw new Error('NIP-55 callbackUrl must be a valid HTTPS URL');
    }
    if (callback.protocol !== 'https:') {
      throw new Error('NIP-55 callbackUrl must use HTTPS');
    }
    const navigate = options.navigate || ((url) => globalThis.location.assign(url));
    await navigate(`${options.callbackUrl}${encodeURIComponent(value)}`);
    return { delivery: 'callback', value };
  }

  const clipboardWrite = options.clipboardWrite || ((text) => globalThis.navigator.clipboard.writeText(text));
  await clipboardWrite(value);
  return { delivery: 'clipboard', value };
}
