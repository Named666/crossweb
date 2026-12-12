import assert from 'node:assert/strict';
import test from 'node:test';
import { generateSecretKey, getPublicKey, nip44, finalizeEvent, verifyEvent } from 'nostr-tools';
import { startRemoteSigner } from '../index.js';

for (const flow of ['bunker', 'nostrconnect']) {
  test(flow + ' handshake, approval, replay and logout', async () => {
    const key = generateSecretKey();
    const client = getPublicKey(key);
    const events = [];
    const prompts = [];
    const signed = [];
    let receive, target, stopped = false;
    const pool = {
      subscribe(relays, filter, callbacks) {
        receive = callbacks.onevent;
        [target] = filter['#p'];
        return { close() { stopped = true; } };
      },
      publish(relays, event) { events.push(event); return [Promise.resolve()]; },
    };
    const session = startRemoteSigner({
      pool, signer: {
        getPublicKey: () => client,
        signEvent: event => { signed.push(event); return event; },
      },
      permissions: flow === 'nostrconnect' ? 'get_public_key,sign_event:1' : undefined,
      relays: ['wss://relay.example'],
      invitation: flow === 'bunker' ? '' : 'nostrconnect://' + client + '?relay=wss://relay.example&secret=challenge&perms=sign_event,nip44_decrypt',
      approve: async (_, method) => {
        prompts.push(method);
        return flow === 'nostrconnect' || method === 'connect';
      }, onError: assert.fail,
    });
    await session.ready;
    const shared = nip44.getConversationKey(key, target);
    const response = () => {
      const event = events.at(-1);
      assert.ok(verifyEvent(event));
      assert.deepEqual(event.tags, [['p', client]]);
      return JSON.parse(nip44.decrypt(event.content, shared));
    };
    async function send(method, params = [], id = crypto.randomUUID()) {
      await receive(finalizeEvent({
        kind: 24133, created_at: Math.floor(Date.now()/1000), tags: [['p', target]],
        content: nip44.encrypt(JSON.stringify({ id, method, params }), shared),
      }, key));
    }
    if (flow === 'bunker') {
      await send('connect', [target, 'wrong']);
      assert.equal(events.length, 0);
      await send('connect', [target, new URL(session.bunker).searchParams.get('secret')]);
      assert.equal(response().result, 'ack');
    } else assert.equal(response().result, 'challenge');
    await send('get_public_key');
    assert.equal(response().result, client);
    await send('sign_event', ['{}'], 'sign');
    assert.equal(response().error, flow === 'bunker' ? 'Request declined' : 'Permission denied for this client');
    const count = events.length;
    await send('sign_event', ['{}'], 'sign');
    assert.equal(events.length, count);
    if (flow === 'nostrconnect') {
      for (const kind of [2, '1']) {
        await send('sign_event', [JSON.stringify({ kind })]);
        assert.equal(response().error, 'Permission denied for this client');
      }
      await send('nip44_decrypt', [client, 'ciphertext']);
      assert.equal(response().error, 'Permission denied for this client');
      assert.deepEqual(prompts, []);
      assert.deepEqual(signed, []);
      await send('sign_event', ['{"kind":1}']);
      assert.deepEqual(JSON.parse(response().result), { kind: 1 });
      assert.deepEqual(prompts, ['sign_event']);
      assert.deepEqual(signed, [{ kind: 1 }]);
    }
    await send('logout');
    assert.equal(response().result, 'ack');
    assert.ok(stopped);
  });
}

test('rejects invalid permission lists before opening a session', () => {
  for (const permissions of ['sign_event:65536', 'sign_event:*', 'unknown', 'get_public_key,']) {
    assert.throws(() => startRemoteSigner({ permissions }), /Invalid remote signer permission/);
  }
});
