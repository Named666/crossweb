# Passkey signer

The [web app](../../../web/) owns the screens, styles and user interactions. It imports the [plugin API](index.js) for identity management, signing, relay access and protocol handling.

**Back up the nsec offline before changing domains, replacing a passkey or uninstalling an older signer.** The signer leaves any previous generic keystore data untouched. To keep that identity, reveal the nsec in the previous version and import it here. The new signer never silently falls back to DPAPI or Android Keystore.

## Configure the relying party

1. Set `SIGNER_RP_ID` in [src/config.h](src/config.h) to a stable domain you control, such as `signer.example.com`. Use the bare DNS name in lowercase without a port, path or URL scheme. Rebuild both platforms with the same value. The reserved default is for local Windows testing. Android disables setup until you configure a real domain.
2. For Android, serve `https://<your-domain>/.well-known/assetlinks.json` directly over HTTPS with HTTP 200 and the `application/json` content type. Substitute the installed app's application ID and SHA-256 signing certificate fingerprint below. Use the Play app signing certificate for Play distribution. Keep debug certificates on a separate test domain. See [Android Digital Asset Links](https://developer.android.com/identity/credential-manager/prerequisites).
3. Use a credential provider that supports discoverable credentials, user verification and WebAuthn PRF. Windows uses the [Win32 WebAuthn API](https://learn.microsoft.com/en-us/windows/win32/webauthn/-webauthn-portal) version 6 or later. Android uses [Credential Manager](https://developer.android.com/identity/passkeys/create-passkeys) on Android 9 or later and a WebView that supports scoped web messages. A provider can create a credential yet lack PRF support. In that case setup fails even if the provider has saved a passkey.

```json
[{
  "relation": ["delegate_permission/common.get_login_creds"],
  "target": {
    "namespace": "android_app",
    "package_name": "YOUR_APPLICATION_ID",
    "sha256_cert_fingerprints": ["YOUR_SIGNING_CERTIFICATE_SHA256"]
  }
}]
```

## Identity lifecycle

- **Generate new identity** registers a passkey using the fixed [NIP-K2](https://github.com/SovereignTechnology/keytr/blob/main/nip/nip-k2.md) marker. HKDF-SHA256 derives the private key from the credential's PRF output. The app skips the optional marker event. Losing this credential and all backups permanently loses the identity. Registering another passkey creates a different identity and some providers replace the previous credential for the same account.
- **Import with passkey** validates a NIP-19 nsec or a 32-byte hex scalar. The raw public key is the passkey user handle. [NIP-K1](https://github.com/SovereignTechnology/keytr/blob/main/nip/nip-k1.md) encrypts the secret into a 93-byte authenticated blob and signs a kind 31777 event. At least one configured write relay must acknowledge it before the new identity becomes active. The public key, credential ID, domain and ciphertext are public. Use relays that accept these events and permit recovery reads without prior authentication. Keep your nsec even if publication succeeds.
- **Load with passkey** opens the picker, then targets that credential for PRF evaluation using the salt for its handle. K1 recovery queries read and write relays and checks the signature, author, credential, domain, algorithm, version and recovered public key. K2 recovery works without relays. For another device, use the same synced credential and domain. Configure the original recovery relays for K1.
- **Switch identity** forgets this WebView's selected credential and cached encrypted event. The provider and relays keep their copies. Profile drafts and relay preferences are device settings.
- Signing, messaging and backup reveal require a verified assertion while the session is locked. You can explicitly unlock signing until manual lock or process exit. Trust & Allow verifies the passkey once and saves an OS-protected copy of the signing key (Windows DPAPI or Android Keystore) for unattended signing. Trusted requests skip both approval and passkey prompts, including after restart. Lock now clears the protected session; a later trusted request may reverify the passkey, but does not ask for Allow again. Removing all trusted kinds also clears the protected session.
- The app stores client permissions and recent activity locally, scoped to the active Nostr identity. Native NIP-55 clients use the Android caller package; browser NIP-55 requests include the callback site origin. NIP-46 permissions use the client public key and, when explicitly trusted, the URL the client reports. That URL is self-reported metadata, not cryptographic proof of a site's origin, and is shown before trusting. Recent activity can include note content observed on selected write relays.
- Mutable key buffers are cleared after use. JavaScript strings and platform response copies cannot be reliably erased.

## Clients and recent activity

The Connections tab can keep several NIP-46 sessions active at once. Each untrusted signing kind offers Allow once or Trust & Allow. Allow once signs only that request; the next request asks again. Trust & Allow creates a persistent background grant and stores the signer key protected by the OS. NIP-46 grants apply to the client key and to future keys reporting the same site URL. Entries reporting the same NIP-46 site URL are grouped in the list; bulk permission changes apply to the linked keys shown. NIP-55 signing requests use the same choice. Grants are stored locally and can be changed or removed from the client list.

The Activity tab records signer requests, signed events, relay authentication requests, and successful publications. It also watches selected write relays for the active identity's kind 1 notes from the previous 24 hours. Note entries are deduplicated by event id and the history is capped at 100 items.

## Verification

From the Crossweb directory, run `npm --prefix web test` for the protocol and simulated bridge tests. On Windows with MinGW, run the native adapter tests without creating a passkey.

```powershell
gcc -DWEBVIEW_WINAPI=1 -Wall -Wextra -Werror -x c src/plugins/nostr/test/windows.test.h -o build/test-passkeys.exe -lcrypt32
.\build\test-passkeys.exe
```

Run `gradle -p android :app:testDebugUnitTest :app:assembleDebug` after the normal Android source sync. The debug build uses the development server. For a device test use a test RP and disposable keys. Generate, record the npub, sign, switch and reload, then compare the npub. Repeat with a disposable imported nsec on test relays. Check cancellation, an unavailable relay and a provider without PRF. Never use a production identity with a development server.
