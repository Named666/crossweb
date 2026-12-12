export {
  createNostrSigner,
  generateNostrIdentity,
  hasStoredNostrIdentity,
  loadNostrIdentity,
  forgetNostrIdentity,
  importNostrIdentity,
  installWindowNostr,
  normalizeNostrPrivateKey,
  nostr,
  revealNostrSecretKey,
} from './js/nostr.js';

export { createRelayAuthSigner } from './js/nip42.js';
export { startRemoteSigner } from './js/nip46.js';
export { getPasskeyRpId } from './js/passkeys.js';
export { relayState, saveRelayState, selectedRelays } from './js/relays.js';

export { buildProfileContent, buildRelayTags, normalizeRelayUrl } from './js/profile.js';

export { approveNip55Request, deliverNip55Response, handleNip55Request, parseNip55Request } from './js/nip55.js';

export { nostr as default } from './js/nostr.js';
