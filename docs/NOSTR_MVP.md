# Nostr identity utility MVP

The web app is a focused identity utility, not a feed or messaging client. It supports:

- Generating a passkey-derived identity (NIP-K2), importing an nsec or hexadecimal key with a relay-backed encrypted recovery event (NIP-K1), and loading either identity with the passkey picker.
- Revealing the backup nsec after a new verified passkey assertion. The display clears after 30 seconds or when backgrounded.
- Editing and publishing public kind-0 profile metadata.
- Editing read/write relay roles and publishing them as a NIP-65 kind-10002 event.
- Sharing the public `npub` as a locally generated QR code, and scanning a QR code into the masked import field.

The default relay set is `wss://relay.damus.io`, `wss://nos.lol`, and `wss://relay.primal.net`. Publishing uses selected write relays, falling back to this set if none are selected. Profile and relay-list data are public Nostr events; relay configuration and profile drafts are stored locally on the device.

## Platform security

- See the [signer setup guide](../src/plugins/nostr/README.md) for the relying-party domain, Android Digital Asset Links and migration from legacy keystore data.
- Windows uses WebAuthn PRF. Android uses Credential Manager. The signer caches public metadata and signed K1 ciphertext. It never persists a plaintext secret or PRF output.
- iOS Keychain support is not present in this repository yet. The app must not be described as iOS-secure or packaged for iOS until a native Keychain implementation is added.
- Running the reference UI in an ordinary browser disables identity/key actions. The old reversible `localStorage` keystore fallback has been removed. Profile drafts and relay settings remain available in the browser preview but are not a secure key store.
- The Android application is the signer in NIP-55: it accepts the `nostrsigner:` Intent/web URI flow, asks for approval for each request, returns Android Intent results, and supports HTTPS callbacks or clipboard delivery for web clients. Content Resolver background signing and remembered permissions are not implemented.

## NIP-55 request behavior

The Nostr signer supports `get_public_key`, `sign_event`, `nip04_encrypt`,
`nip44_encrypt`, `nip04_decrypt`, `nip44_decrypt`, and `decrypt_zap_event`.
The latter accepts event JSON and returns the decrypted event as a JSON string.
Each external request, including `get_public_key`, requires an explicit,
one-time user approval; rejecting a request does not call the signer.
Optional client `id` values are echoed unchanged in successful responses.

Intent payload data is kept raw, while a Web `nostrsigner:` URI payload is
percent-decoded once; Web request options are read from its query. The Web
return options (`returnType=signature|event` and
`compressionType=none|gzip`) apply only to `sign_event`. Gzip event delivery is
`Signer1` followed by Base64 of gzip-compressed event JSON. HTTPS callbacks
receive the result appended as one percent-encoded query value; clients decode
that value once. This applies to scalar results, event JSON, and gzip event
results. Safe scalar values retain their existing URL spelling. Requests
without a callback copy the unencoded result to the clipboard.

Crossweb's extras-only `payload`, `plainText`/`encryptedText`, and `pubKey`
forms are compatibility extensions; they do not replace canonical fields.
The app also rejects non-HTTPS callbacks as a stricter security policy.
Rejected or failed requests are shown through the existing Web UI notice/error
handling and are not delivered or copied as successful results. NIP-55 does
not define a Web rejection/error envelope, so no error callback value is sent.

QR scanning requests camera permission only for the app's local Android WebView origin (and the configured local development host). A user can always paste a key instead.
