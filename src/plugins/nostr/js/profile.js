export function normalizeRelayUrl(value) {
  let relay;
  try {
    relay = new URL(String(value || '').trim());
  } catch {
    throw new Error('Enter a valid relay URL');
  }
  if (relay.protocol !== 'wss:' || !relay.hostname || relay.username || relay.password || relay.hash) {
    throw new Error('Relay URLs must use wss:// and cannot include credentials or fragments');
  }
  return relay.toString();
}

export function buildRelayTags(readRelays, writeRelays) {
  const read = new Set(readRelays.map(normalizeRelayUrl));
  const write = new Set(writeRelays.map(normalizeRelayUrl));
  const urls = [...new Set([...read, ...write])].sort();

  return urls.map((url) => {
    if (read.has(url) && write.has(url)) return ['r', url];
    return ['r', url, read.has(url) ? 'read' : 'write'];
  });
}

export function buildProfileContent(profile) {
  const metadata = {};
  const name = String(profile.name || '').trim();
  const about = String(profile.about || '').trim();
  const picture = String(profile.picture || '').trim();

  if (name) metadata.name = name;
  if (about) metadata.about = about;
  if (picture) {
    let pictureUrl;
    try {
      pictureUrl = new URL(picture);
    } catch {
      throw new Error('Picture URL must be a valid http:// or https:// URL');
    }
    if (!['http:', 'https:'].includes(pictureUrl.protocol)) {
      throw new Error('Picture URL must be a valid http:// or https:// URL');
    }
    metadata.picture = pictureUrl.toString();
  }

  if (Object.keys(metadata).length === 0) {
    throw new Error('Add at least one profile field before publishing');
  }

  return JSON.stringify(metadata);
}
