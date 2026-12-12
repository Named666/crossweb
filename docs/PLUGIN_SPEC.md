# Crossweb Plugin System Specification

## Summary

Crossweb plugins are optional native extensions that let the web UI call privileged functionality through the core runtime. A plugin can include JavaScript bindings, C implementation, Kotlin or Java code for Android, and Swift support is planned for future iOS work. The design is intentionally minimal at the core: the host process provides windowing, webview hosting, IPC, and event routing, while plugins add the functionality that applications actually need.

## Current Implementation Status

The project already has the foundations for this model, but the runtime is still in an early stage.

### What the code currently does

- A C-based plugin registry and lifecycle API exist in `src/plug.h` and `src/plug.c`.
- Plugins are registered automatically through `PLUG_REGISTER()` and exposed through `plug_init()`, `plug_invoke()`, `plug_emit()`, and `plug_cleanup()`.
- IPC between the webview and the native core is implemented in `src/ipc.c` and routed through the core runtime.
- Desktop builds use a native WebView host, while Android support connects the WebView to C via JNI and can package plugin sources into the mobile build.
- The current build flow already understands plugin directories under `src/plugins/` and can copy plugin assets into Android builds.
- The CLI discovers installed npm plugins, scaffolds native plugins, and manages package installation and updates. See the [CLI reference](CLI.md).
- Example plugins such as `fs` and `keystore` demonstrate the basic registration and command-dispatch pattern.

### What is partially implemented

- Plugin lifecycle hooks: `init`, `invoke`, `event`, `cleanup`
- Command dispatch using the `plugin.command` convention
- JSON-based payloads and responses
- Desktop/WebView bridge via the host process
- Android JNI bridge and plugin packaging

### What is planned next

- Capability-based permission enforcement
- Dynamic plugin loading and runtime plugin discovery
- iOS/Swift bridge and packaging
- A fully scripted CLI workflow for plugin creation and mobile add-ons
- Hot-reloading of plugins during development, including live updates while the app is running

## Architectural Model

Crossweb follows a Tauri-style architecture with a privileged core process and UI processes that render web content in system WebViews. The core owns the OS-facing responsibilities such as windows, tray menus, notifications, and IPC policy. Plugins live inside that runtime and are invoked by commands coming from JavaScript through the WebView bridge.

This keeps the trusted computing base small and ensures that sensitive operations are executed in one place rather than directly from the webview.

## Plugin Contract

A plugin is composed of one or more of the following pieces:

- JavaScript API bindings for the guest app
- C code for the core runtime and privileged operations
- Kotlin or Java code for Android-specific implementation
- Swift or Objective-C code for future iOS support
- Optional permission declarations and metadata

### Lifecycle hooks

Each plugin exposes a stable interface:

- `init(...)`: called when the host runtime starts
- `invoke(command, payload, respond)`: handles commands such as `fs.read` or `dialog.open`
- `event(event, data)`: emits or forwards application events back to the UI layer
- `cleanup()`: runs during shutdown or teardown

### Command model

Plugin commands should be routed through the core as structured requests:

- Command format: `plugin.command`
- Payload: JSON object
- Response: JSON object with either a result or an error

The current runtime already uses this pattern in its IPC flow and dispatch layer.

## Plugin Layout

For local app development, plugins should live under the application tree. A concrete layout example is available in [docs/examples/plugin-layout.txt](examples/plugin-layout.txt).

This is the default authoring layout because it keeps the plugin source close to the app and makes debugging straightforward.

For packaged/distributed plugins, Crossweb should also support discovery from npm-style packages using names such as:

- `crossweb-plugin-<name>`
- `@scope-name/crossweb-plugin-<name>`

This should be treated as an installation/distribution mechanism rather than the default development workflow.

## Native Implementation Details

### C runtime

The C implementation runs in the core runtime and can:

- access privileged APIs
- create or manage OS resources
- expose a narrow command interface to the web layer
- emit events back to the UI

### Mobile code

Plugins may also include mobile-specific implementation:

- Android: Kotlin or Java code, invoked through JNI from the C bridge
- iOS: Swift or Objective-C, planned for a future bridge layer

The plugin template should make it easy to write a command in C that triggers a Kotlin or Swift implementation when the target platform needs it.

## Security Model

Plugins should not expose privileged operations directly to the WebView. Instead, they should be routed through the core process and checked against an allowlist of capabilities before execution. The long-term goal is a central permission model that associates each plugin command with the minimum required privilege.

### Keystore command requirements

The keystore is a generic secure-storage plugin, not a Nostr identity manager. It encrypts/decrypts opaque byte payloads (hex transport) and saves/loads encrypted values. It does not generate keys, validate Nostr keys, or sign events. Nostr-specific key generation, `nsec`/hex import validation, public-key derivation, export, and signing belong to the `nostr` plugin.

The keystore JavaScript API must fail closed when no native bridge is present. It must not store private keys in browser storage, encode them as reversible text, or log them.

The native implementations protect encrypted values with platform facilities:

- Android encrypts with an Android Keystore AES-GCM key requiring biometric or device-credential authentication, and stores only the encrypted value in DataStore.
- Windows prompts for Windows Hello and uses DPAPI to protect the encrypted value saved for the current user.
- iOS/Keychain support is not implemented; Swift packaging and bridging remain future work.

`keystore.decrypt` is an authenticated operation. Its response necessarily returns the decrypted payload to the trusted app WebView so a signer plugin can use it. UI code must only request it for a signing operation or after the user explicitly chooses to reveal a backup, and must never render or persist the secret by default.

### Nostr signer and NIP-55

The `nostr` plugin owns Nostr key generation/import, imported-key validation,
public-key derivation, NIP-55 parsing and validation, identity selection,
method execution, approval semantics, and response shaping. It uses WebAuthn PRF for
[NIP-K1 and NIP-K2 passkey identities](../src/plugins/nostr/README.md).
The Android app acts as the NIP-55 signer. Its exported `nostrsigner:` entrypoint
accepts requests and presents explicit one-time approval for every method,
including `get_public_key`. Supported methods are `get_public_key`,
`sign_event`, NIP-04/NIP-44 encrypt/decrypt, and `decrypt_zap_event`. The
signer returns Intent results to Android clients or HTTPS callback/clipboard
results to Web clients, and does not persist NIP-55 permissions or answer
Content Resolver requests in the background. Web callbacks use the protocol's
documented return options and append the result as one percent-encoded query
value, including event JSON and gzip event results. The Web client decodes the
query value once. Rejected or failed requests remain in the existing UI
notice/error handling; because NIP-55 defines no Web error envelope, no error
callback or clipboard success value is produced.

The keystore has no Nostr key-format, import-validation, public-key-derivation,
NIP-55 request-policy, or response-shaping responsibilities. Crossweb-only
request aliases and extras-only payload forms remain Nostr-plugin
compatibility behavior and cannot override conflicting canonical values.

Planned policy features:

- explicit capability declarations per plugin
- command-level allowlists
- per-process permission boundaries
- runtime enforcement in the core before plugin dispatch

## Build and Packaging Integration

The build system should:

- discover local plugins from `src/plugins/`
- include their C sources in the app build
- package mobile-specific source files for Android and later for iOS
- expose plugin JavaScript bindings to the frontend build
- optionally discover installed plugin packages from `node_modules`

## Future Development Goals

1. Implement a capability-based permission model
2. Add plugin discovery for npm-style packages
3. Add CLI scaffolding for plugin creation and mobile add-ons
4. Add a Swift bridge and iOS packaging path
5. Enable plugin hot-reloading during development and runtime so plugins can be updated on the fly
6. Improve developer ergonomics with templates, examples, tests, and live-update workflows

## Example Plugin Flow

A step-by-step flow example is available in [docs/examples/plugin-flow.txt](examples/plugin-flow.txt), and a sample command/response payload is shown in [docs/examples/plugin-command-model.json](examples/plugin-command-model.json).

This model keeps the plugin API simple while preserving a clear boundary between the web UI and the privileged native layer.