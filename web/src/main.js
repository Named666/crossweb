import QRCode from 'qrcode';
import { SimplePool, nip19 } from 'nostr-tools';
import { isNative } from '../../src/plugins/ipc/ipc.js';
import {
  createNostrSigner,
  createRelayAuthSigner,
  startRemoteSigner,
  generateNostrIdentity,
  hasStoredNostrIdentity,
  loadNostrIdentity,
  forgetNostrIdentity,
  importNostrIdentity,
  revealNostrSecretKey,
  approveNip55Request,
  deliverNip55Response,
  parseNip55Request,
  buildProfileContent,
  buildRelayTags,
  normalizeRelayUrl,
  getPasskeyRpId,
  relayState,
  saveRelayState,
  selectedRelays,
} from '../../src/plugins/nostr/index.js';

const PROFILE_KEY = 'crossweb.nostr.profile';
const nativeAvailable = isNative();
const signer = createNostrSigner();
const signRelayAuth = createRelayAuthSigner(signer, relayState);
const pool = new SimplePool();
let identityNpub = '';
let scanControls = null;
let backupTimeout = null;
let activeNip55Request = null;

function readStoredJson(key, fallback) {
  let stored;
  try {
    stored = localStorage.getItem(key);
  } catch (error) {
    setNotice(`Local settings are unavailable: ${getErrorMessage(error)}`, 'error');
    return fallback;
  }
  if (stored === null) return fallback;

  try {
    return JSON.parse(stored);
  } catch (error) {
    setNotice(`Saved settings could not be read: ${getErrorMessage(error)}`, 'error');
    return fallback;
  }
}

function writeStoredJson(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

function setNotice(message, type = 'info') {
  const notice = document.querySelector('#notice');
  notice.textContent = message;
  notice.dataset.type = type;
  notice.hidden = !message;
}

function getErrorMessage(error) {
  return error && error.message ? error.message : String(error);
}

function setIdentity(npub) {
  identityNpub = npub;
  document.querySelector('#import-secret').value = '';
  document.querySelector('#npub-value').textContent = npub;
  document.querySelector('#identity-empty').hidden = true;
  document.querySelector('#identity-active').hidden = false;
  document.querySelector('#backup-reminder').hidden = false;
  document.querySelector('#publish-profile').disabled = false;
  document.querySelector('#publish-relays').disabled = false;
  renderQrCode().catch((error) => setNotice(getErrorMessage(error), 'error'));
}

function resetIdentity() {
  identityNpub = '';
  document.querySelector('#identity-empty').hidden = false;
  document.querySelector('#identity-active').hidden = true;
  document.querySelector('#backup-reminder').hidden = true;
  document.querySelector('#publish-profile').disabled = true;
  document.querySelector('#publish-relays').disabled = true;
}

function clearBackup() {
  clearTimeout(backupTimeout);
  backupTimeout = null;
  const output = document.querySelector('#backup-output');
  output.textContent = '';
  output.hidden = true;
  document.querySelector('#backup-hide').hidden = true;
}

async function renderQrCode() {
  const image = document.querySelector('#identity-qr');
  image.src = await QRCode.toDataURL(identityNpub, {
    errorCorrectionLevel: 'Q',
    margin: 2,
    width: 240,
  });
  image.alt = `QR code for ${identityNpub}`;
}

async function copyText(value, label) {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(value);
  } else {
    const temporary = document.createElement('textarea');
    temporary.value = value;
    temporary.setAttribute('readonly', '');
    temporary.className = 'clipboard-buffer';
    document.body.append(temporary);
    temporary.select();
    const copied = document.execCommand('copy');
    temporary.remove();
    if (!copied) throw new Error('Clipboard access is unavailable');
  }
  setNotice(`${label} copied to clipboard.`, 'success');
}

async function generateIdentity() {
  clearBackup();
  const generated = await generateNostrIdentity();
  setIdentity(nip19.npubEncode(generated.publicKeyHex));
  setNotice('Identity created. Reveal your backup nsec and write it down offline.', 'success');
}

async function importIdentity(secretInput) {
  clearBackup();
  const imported = await importNostrIdentity(secretInput);
  setIdentity(nip19.npubEncode(imported.publicKeyHex));
  setNotice('Identity imported. A relay accepted your encrypted backup. Keep your original nsec offline.', 'success');
}

async function revealBackup() {
  clearBackup();
  const secret = await revealNostrSecretKey();
  if (document.hidden) return;
  const output = document.querySelector('#backup-output');
  output.textContent = secret;
  output.hidden = false;
  document.querySelector('#backup-hide').hidden = false;
  backupTimeout = setTimeout(clearBackup, 30000);
  setNotice('Your recovery key is visible for 30 seconds. Anyone with it can control this identity; write it down and keep it offline.', 'warning');
}

function renderRelays() {
  const container = document.querySelector('#relay-list');
  container.replaceChildren();

  for (const relay of relayState()) {
    const row = document.createElement('div');
    row.className = 'relay-row';

    const address = document.createElement('span');
    address.className = 'relay-address';
    address.textContent = relay.url;
    row.append(address);

    for (const [mode, labelText] of [['read', 'Read'], ['write', 'Write'], ['auth', 'Auth']]) {
      const label = document.createElement('label');
      label.className = 'relay-role';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = relay[mode] === true;
      checkbox.setAttribute('aria-label', `${labelText} on ${relay.url}`);
      checkbox.addEventListener('change', () => {
        const relays = relayState().map((entry) => entry.url === relay.url
          ? { ...entry, [mode]: checkbox.checked }
          : entry);
        try {
          saveRelayState(relays);
          if (mode === 'auth' && !checkbox.checked) pool.close([relay.url]);
        } catch (error) {
          checkbox.checked = !checkbox.checked;
          setNotice(`Unable to save relay settings: ${getErrorMessage(error)}`, 'error');
        }
      });
      label.append(checkbox, document.createTextNode(labelText));
      row.append(label);
    }

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'text-button remove-relay';
    remove.textContent = 'Remove';
    remove.addEventListener('click', () => {
      saveRelayState(relayState().filter((entry) => entry.url !== relay.url));
      if (relay.auth === true) pool.close([relay.url]);
      renderRelays();
    });
    row.append(remove);
    container.append(row);
  }
}

async function publishEvent(template, relays, successLabel) {
  if (!identityNpub) throw new Error('Create or import an identity before publishing.');

  const signedEvent = await signer.signEvent(template);
  const uniqueRelays = [...new Set(relays)];
  const results = await Promise.allSettled(pool.publish(uniqueRelays, signedEvent, { maxWait: 8000, onauth: signRelayAuth }));
  const accepted = results.filter((result) => result.status === 'fulfilled').length;
  if (!accepted) {
    const firstFailure = results.find((result) => result.status === 'rejected');
    throw new Error(firstFailure ? getErrorMessage(firstFailure.reason) : 'No relay accepted the event');
  }
  setNotice(`${successLabel} accepted by ${accepted} of ${uniqueRelays.length} write relays.`, accepted === uniqueRelays.length ? 'success' : 'warning');
}

function loadProfileForm() {
  const saved = readStoredJson(PROFILE_KEY, {});
  const profile = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  if (profile !== saved) {
    setNotice('Saved profile settings are invalid. Start with a new profile draft.', 'error');
  }
  document.querySelector('#profile-name').value = profile.name || '';
  document.querySelector('#profile-about').value = profile.about || '';
  document.querySelector('#profile-picture').value = profile.picture || '';
}

function showNip55Request(request) {
  if (activeNip55Request) {
    window.external.respondNostrSignerRequest(
      request.requestId,
      JSON.stringify({ rejected: true, id: request.id }),
    );
    return;
  }

  activeNip55Request = request;
  const approval = document.querySelector('#nip55-approval');
  const method = document.querySelector('#nip55-method');
  const details = document.querySelector('#nip55-details');
  method.textContent = request.type || 'Unknown request';

  let summary = request.payload || request.plainText || request.encryptedText || '';
  if (request.type === 'sign_event') {
    try {
      const event = JSON.parse(request.payload);
      summary = `Sign kind ${event.kind}\n\n${event.content || ''}\n\n${Array.isArray(event.tags) ? `${event.tags.length} tags` : ''}`;
    } catch {
      summary = request.payload || 'Invalid event JSON';
    }
  }
  if (request.type === 'get_public_key' && request.permissions) {
    try {
      const permissions = JSON.parse(request.permissions);
      if (Array.isArray(permissions)) {
        summary = `Requested permissions:\n${permissions.map((permission) => (
          `- ${permission.type}${Number.isInteger(permission.kind) ? ` (kind ${permission.kind})` : ''}`
        )).join('\n') || 'None'}\n\n${summary}`;
      }
    } catch {
      summary = `Unrecognized permissions request\n\n${summary}`;
    }
  }
  const callback = request.callbackUrl ? `\n\nCallback: ${request.callbackUrl}` : '';
  const appName = request.appName ? `Requested by: ${request.appName}\n\n` : '';
  details.textContent = `${appName}${String(summary).slice(0, 1600)}${callback}`;
  approval.hidden = false;
  setNotice('An external Nostr client is requesting signer access. Review the request and approve only if you trust the client.', 'warning');
}

function respondToNip55Request(response) {
  const request = activeNip55Request;
  if (!request) return;
  activeNip55Request = null;
  document.querySelector('#nip55-approval').hidden = true;
  window.external.respondNostrSignerRequest(
    request.requestId,
    JSON.stringify({
      ...response,
      ...(request.id ? { id: request.id } : {}),
      ...(request.callbackUrl ? { callbackUrl: request.callbackUrl } : {}),
      returnType: request.returnType || 'signature',
      compressionType: request.compressionType || 'none',
    }),
  );
  if (request.transport === 'web' && !response.rejected && !response.error) {
    deliverNip55Response(response, {
      callbackUrl: request.callbackUrl,
      method: request.type,
      returnType: request.returnType || 'signature',
      compressionType: request.compressionType || 'none',
      navigate: (url) => window.location.assign(url),
      clipboardWrite: (value) => copyText(value, 'NIP-55 result'),
    }).catch((error) => setNotice(getErrorMessage(error), 'error'));
  }
}

const secretControls = [
  '#generate-identity',
  '#load-identity',
  '#import-secret',
  '#import-identity',
  '#scan-key',
  '#reveal-backup',
];
function disableIdentityControls(disabled) {
  for (const selector of secretControls) document.querySelector(selector).disabled = disabled;
}

disableIdentityControls(true);
loadProfileForm();
try {
  renderRelays();
} catch (error) {
  setNotice(getErrorMessage(error), 'error');
}
resetIdentity();

async function loadIdentity() {
  const identity = await loadNostrIdentity();
  setIdentity(nip19.npubEncode(identity.publicKeyHex));
  setNotice('Passkey verified. Signing requires a new verification.', 'success');
}

for (const [selector, action] of [
  ['#generate-identity', generateIdentity],
  ['#load-identity', loadIdentity],
  ['#import-identity', () => {
    const field = document.querySelector('#import-secret');
    const value = field.value;
    field.value = '';
    return importIdentity(value);
  }],
  ['#reveal-backup', revealBackup],
]) {
  document.querySelector(selector).addEventListener('click', async () => {
    disableIdentityControls(true);
    document.querySelector('#forget-identity').disabled = true;
    document.querySelector('#stop-scan').click();
    setNotice('Follow the passkey prompts on your device.');
    try {
      await action();
    } catch (error) {
      setNotice(getErrorMessage(error), 'error');
    } finally {
      disableIdentityControls(false);
      document.querySelector('#forget-identity').disabled = false;
    }
  });
}

document.querySelector('#forget-identity').addEventListener('click', () => {
  try {
    forgetNostrIdentity();
  } catch (error) {
    setNotice(getErrorMessage(error), 'error');
    return;
  }
  disconnectRemote();
  clearBackup();
  resetIdentity();
  setNotice('Passkey and relay backups are unchanged. Load a passkey to sign again.');
});

document.querySelector('#backup-hide').addEventListener('click', clearBackup);
document.querySelector('#copy-npub').addEventListener('click', async () => {
  try {
    await copyText(identityNpub, 'npub');
  } catch (error) {
    setNotice(getErrorMessage(error), 'error');
  }
});

document.querySelector('#profile-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const profile = {
    name: document.querySelector('#profile-name').value,
    about: document.querySelector('#profile-about').value,
    picture: document.querySelector('#profile-picture').value,
  };
  try {
    const content = buildProfileContent(profile);
    writeStoredJson(PROFILE_KEY, profile);
    await publishEvent({
      kind: 0,
      created_at: Math.floor(Date.now() / 1000),
      tags: [],
      content,
    }, selectedRelays('write'), 'Profile');
  } catch (error) {
    setNotice(getErrorMessage(error), 'error');
  }
});

document.querySelector('#add-relay-form').addEventListener('submit', (event) => {
  event.preventDefault();
  try {
    const url = normalizeRelayUrl(document.querySelector('#new-relay').value);
    const relays = relayState();
    if (relays.some((relay) => relay.url === url)) {
      throw new Error('That relay is already in your list');
    }
    if (!document.querySelector('#new-relay-read').checked && !document.querySelector('#new-relay-write').checked) {
      throw new Error('Select at least one relay role');
    }
    relays.push({
      url,
      read: document.querySelector('#new-relay-read').checked,
      write: document.querySelector('#new-relay-write').checked,
    });
    saveRelayState(relays);
    document.querySelector('#new-relay').value = '';
    renderRelays();
    setNotice('Relay added to this device.', 'success');
  } catch (error) {
    setNotice(getErrorMessage(error), 'error');
  }
});

document.querySelector('#publish-relays').addEventListener('click', async () => {
  const relays = relayState();
  const readRelays = relays.filter((relay) => relay.read).map((relay) => relay.url);
  const writeRelays = relays.filter((relay) => relay.write).map((relay) => relay.url);
  try {
    const tags = buildRelayTags(readRelays, writeRelays);
    if (tags.length === 0) throw new Error('Select at least one read or write relay first');
    await publishEvent({
      kind: 10002,
      created_at: Math.floor(Date.now() / 1000),
      tags,
      content: '',
    }, selectedRelays('write'), 'Relay list');
  } catch (error) {
    setNotice(getErrorMessage(error), 'error');
  }
});

document.querySelector('#scan-key').addEventListener('click', async () => {
  const scanner = document.querySelector('#scanner');
  const video = document.querySelector('#scan-video');
  let scanned = false;
  try {
    scanner.hidden = false;
    const { BrowserQRCodeReader } = await import('@zxing/browser');
    const reader = new BrowserQRCodeReader();
    const controls = await reader.decodeFromVideoDevice(undefined, video, (result) => {
      if (!result || scanned) return;
      scanned = true;
      document.querySelector('#import-secret').value = result.getText();
      scanControls?.stop();
      scanner.hidden = true;
      setNotice('QR code scanned. Confirm the key text before importing it.', 'warning');
    });
    scanControls = controls;
    if (scanned) {
      controls.stop();
      scanControls = null;
    }
  } catch (error) {
    scanner.hidden = true;
    setNotice(`Camera scanning failed: ${getErrorMessage(error)}`, 'error');
  }
});

document.querySelector('#stop-scan').addEventListener('click', () => {
  scanControls?.stop();
  scanControls = null;
  document.querySelector('#scanner').hidden = true;
});

window.addEventListener('crossweb-nostr-signer-request', (event) => {
  try {
    showNip55Request(parseNip55Request(event.detail));
  } catch (error) {
    setNotice(`Invalid NIP-55 request: ${getErrorMessage(error)}`, 'error');
  }
});

document.querySelector('#nip55-reject').addEventListener('click', () => {
  respondToNip55Request({ rejected: true });
});

document.querySelector('#nip55-approve').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  const request = activeNip55Request;
  if (!request) return;
  button.disabled = true;
  try {
    const response = await approveNip55Request(request, signer, async () => true);
    respondToNip55Request(response);
  } catch (error) {
    respondToNip55Request({ error: getErrorMessage(error) });
  } finally {
    button.disabled = false;
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    clearBackup();
    document.querySelector('#import-secret').value = '';
  }
});

if (nativeAvailable) {
  getPasskeyRpId().then(async rpId => {
    document.querySelector('.security-pill').textContent = 'Passkeys on ' + rpId;
    disableIdentityControls(false);
    if (await hasStoredNostrIdentity()) setIdentity(nip19.npubEncode(await signer.getPublicKey()));
  }).catch(error => setNotice(getErrorMessage(error), 'error'));
} else {
  document.querySelector('#native-warning').hidden = false;
}

let remoteSession;
const remoteDialog = document.querySelector('#remote-approval');
const remotePermissions = document.querySelector('#remote-permissions');
const remoteLink = document.querySelector('#remote-link');
function disconnectRemote() {
  remoteSession?.stop();
  remoteSession = null;
  if (remoteDialog.open) remoteDialog.close('deny');
  remotePermissions.disabled = false;
  remoteLink.value = '';
  remoteLink.hidden = true;
  document.querySelector('#remote-stop').hidden = true;
  document.querySelector('#remote-start').disabled = false;
}

function approveRemote(client, method, params) {
  document.querySelector('#remote-details').textContent = [client, method, ...params].join('\n\n');
  remoteDialog.returnValue = 'deny';
  remoteDialog.showModal();
  return new Promise(resolve => remoteDialog.addEventListener('close', () => {
    document.querySelector('#remote-details').textContent = '';
    resolve(remoteDialog.returnValue === 'allow');
  }, { once: true }));
}

document.querySelector('#remote-start').addEventListener('click', async () => {
  const invitation = document.querySelector('#remote-invite').value.trim();
  let session;
  try {
    if (!nativeAvailable || !identityNpub) throw new Error('A native signer identity is required.');
    session = startRemoteSigner({
      pool, signer, relays: selectedRelays('write'), invitation, approve: approveRemote,
      onauth: signRelayAuth,
      permissions: remotePermissions.value.trim() || undefined,
      onError: error => setNotice(getErrorMessage(error), 'error'),
      onStop: disconnectRemote,
    });
    remoteSession = session;
    remotePermissions.disabled = true;
    document.querySelector('#remote-start').disabled = true;
    document.querySelector('#remote-stop').hidden = false;
    await session.ready;
    if (session !== remoteSession) return;
    document.querySelector('#remote-invite').value = '';
    if (!invitation) {
      remoteLink.value = session.bunker;
      remoteLink.hidden = false;
    }
    setNotice(invitation ? 'Client connected. Keep this app open.' : 'Share the one-time bunker link with your client and keep this app open.');
  } catch (error) {
    if (session && remoteSession !== session) return;
    disconnectRemote();
    setNotice(getErrorMessage(error), 'error');
  }
});
document.querySelector('#remote-stop').addEventListener('click', disconnectRemote);
window.addEventListener('pagehide', disconnectRemote);
