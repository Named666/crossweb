import assert from 'node:assert/strict';
import test from 'node:test';
import { createRelayAuthSigner } from '../index.js';

test('relay authentication requires explicit permission for the connected endpoint', async () => {
  const entry = { url: 'wss://relay.example/private', read: true, write: true };
  const calls = [];
  const sign = createRelayAuthSigner({ signEvent(event) { calls.push(event); return event; } }, () => [entry]);
  const template = { kind: 22242, content: '', tags: [['relay', entry.url], ['challenge', 'nonce']] };
  await assert.rejects(sign(template), /disabled/);
  entry.auth = true;
  await assert.rejects(sign({ ...template, tags: [['relay', entry.url + '2'], ['challenge', 'nonce']] }), /disabled/);
  await assert.rejects(sign({ ...template, kind: 1 }), /Invalid/);
  assert.equal(calls.length, 0);
  const result = await sign(template);
  assert.deepEqual(result.tags, template.tags);
  assert.equal(result.kind, 22242);
  assert.equal(result.content, '');
  assert.ok(Math.abs(result.created_at - Date.now() / 1000) < 2);
  const pending = sign(template);
  entry.auth = false;
  await assert.rejects(pending, /removed/);
});
