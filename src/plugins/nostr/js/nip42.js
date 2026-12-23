import { utils } from 'nostr-tools';
import { normalizeRelayUrl } from './profile.js';

// nostr-tools constructs this template from the connected socket and its latest challenge.
export function createRelayAuthSigner(signer, readRelays, onrequest) {
  function allowed(url) {
    return readRelays().some(relay => relay.auth === true &&
      utils.normalizeURL(normalizeRelayUrl(relay.url)) === url);
  }

  return async function signRelayAuth(event) {
    const [relay, challenge] = event.tags || [];
    if (event.kind !== 22242 || event.content !== '' || event.tags?.length !== 2 ||
        relay?.[0] !== 'relay' || challenge?.[0] !== 'challenge' ||
        typeof challenge[1] !== 'string' || !challenge[1]) {
      throw new Error('Invalid relay authentication challenge');
    }
    const url = normalizeRelayUrl(relay[1]);
    if (!allowed(url)) throw new Error('Relay authentication is disabled for ' + url);
    onrequest?.(url, 'nip42_auth');
    const signed = await signer.signEvent({
      kind: 22242, created_at: Math.floor(Date.now() / 1000), content: '',
      tags: [['relay', url], ['challenge', challenge[1]]],
    });
    if (!allowed(url)) throw new Error('Relay authentication permission was removed');
    return signed;
  };
}
