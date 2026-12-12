import { finalizeEvent, generateSecretKey, getPublicKey, nip44, verifyEvent } from 'nostr-tools';

const pubkeyPattern = /^[0-9a-f]{64}$/;
const now = () => Math.floor(Date.now() / 1000);

function parsePermissions(value) {
  if (value === undefined) return null;
  const grants = new Set();
  for (const entry of value.split(',')) {
    const grant = entry.trim();
    const kind = /^sign_event:(0|[1-9][0-9]{0,4})$/.exec(grant);
    if (!(kind && Number(kind[1]) <= 65535) &&
        !/^(get_public_key|sign_event|nip(04|44)_(encrypt|decrypt))$/.test(grant)) {
      throw new Error(`Invalid remote signer permission: ${grant || '(empty)'}`);
    }
    grants.add(grant);
  }
  return grants;
}

export function startRemoteSigner({ pool, signer, relays, invitation, permissions, onauth, approve, onError, onStop }) {
  const grants = parsePermissions(permissions);
  let peer;
  let secret = crypto.randomUUID();
  if (invitation) {
    const uri = new URL(invitation);
    peer = uri.hostname;
    secret = uri.searchParams.get('secret');
    if (uri.protocol !== 'nostrconnect:' || !pubkeyPattern.test(peer) || !secret) {
      throw new Error('Enter a nostrconnect invitation with a client key and secret.');
    }
    relays = uri.searchParams.getAll('relay');
  }
  if (!relays.length || relays.length > 16 || relays.some(value => new URL(value).protocol !== 'wss:')) {
    throw new Error('Remote signing requires secure WebSocket relays.');
  }

  const key = generateSecretKey();
  const pubkey = getPublicKey(key);
  const bunker = new URL('bunker://' + pubkey);
  relays.forEach(url => bunker.searchParams.append('relay', url));
  bunker.searchParams.set('secret', secret);
  const seen = new Set();
  let closed = false;
  let busy = false;

  async function reply(client, response) {
    if (closed) return;
    const content = nip44.encrypt(JSON.stringify(response), nip44.getConversationKey(key, client));
    const event = finalizeEvent({ kind: 24133, created_at: now(), tags: [['p', client]], content }, key);
    await Promise.any(pool.publish(relays, event, { onauth }));
  }

  async function execute(method, params) {
    if (method === 'ping') return 'pong';
    if (method === 'switch_relays') return null;
    if (method === 'logout') return 'ack';
    const event = method === 'sign_event' ? JSON.parse(params[0]) : null;
    if (grants && !grants.has(method) &&
        !(method === 'sign_event' && Number.isInteger(event?.kind) && grants.has(`sign_event:${event.kind}`))) {
      throw new Error('Permission denied for this client');
    }
    if (method === 'get_public_key') return signer.getPublicKey();
    const operation = /^(nip04|nip44)_(encrypt|decrypt)$/.exec(method);
    if (!operation && method !== 'sign_event') throw new Error('Unsupported method');
    if (operation && (params.length !== 2 || !pubkeyPattern.test(params[0]))) throw new Error('Invalid encryption parameters');
    if (method === 'sign_event' && params.length !== 1) throw new Error('Expected an event');
    if (!await approve(peer, method, params) || closed) throw new Error('Request declined');
    if (operation) return signer[operation[1]][operation[2]](...params);
    return JSON.stringify(await signer.signEvent(event));
  }

  async function receive(event) {
    if (closed || event.kind !== 24133 || (peer && event.pubkey !== peer) ||
        Math.abs(now() - event.created_at) > 300 || event.content.length > 100000 ||
        !event.tags.some(tag => tag[0] === 'p' && tag[1] === pubkey) || !verifyEvent(event)) return;
    let request;
    try {
      request = JSON.parse(nip44.decrypt(event.content, nip44.getConversationKey(key, event.pubkey)));
    } catch { return; }
    if (!request || typeof request.id !== 'string' || typeof request.method !== 'string' ||
        !Array.isArray(request.params) || !request.params.every(p => typeof p === 'string')) return;
    const { id, method, params } = request;
    if (!peer && (method !== 'connect' || params[0] !== pubkey || params[1] !== secret)) return;
    if (seen.has(id)) return;
    if (seen.size >= 4096) {
      stop();
      throw new Error('Session request limit reached. Start a new connection.');
    }
    seen.add(id);
    if (busy) return reply(event.pubkey, { id, error: 'Signer busy' });
    busy = true;
    try {
      let result;
      try {
        if (method === 'connect') {
          if (peer || !await approve(event.pubkey, method, []) || closed) throw new Error('Connection declined');
          peer = event.pubkey;
          secret = null;
          result = 'ack';
        } else {
          result = await execute(method, params);
        }
      } catch (error) {
        await reply(event.pubkey, { id, error: error.message });
        return;
      }
      try { await reply(event.pubkey, { id, result }); }
      finally { if (method === 'logout') stop(); }
    } finally { busy = false; }
  }

  const subscription = pool.subscribe(relays, { kinds: [24133], '#p': [pubkey], since: now() - 60 }, {
    onauth,
    onevent: event => receive(event).catch(onError),
  });
  function stop() {
    if (closed) return;
    closed = true;
    subscription.close();
    key.fill(0);
    onStop?.();
  }
  const ready = invitation ? reply(peer, { id: crypto.randomUUID(), result: secret }) : Promise.resolve();
  return { bunker: bunker.href, stop, ready, get closed() { return closed; } };
}
