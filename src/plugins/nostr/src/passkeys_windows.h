#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <wincrypt.h>
#include "webauthn_compat.h"
#include "../../../../thirdparty/webview-c/webview.h"

#define ID_MAX_BYTES 1023
#define ID_MAX_TEXT 1364
#define B64_FLAGS (CRYPT_STRING_BASE64 | CRYPT_STRING_NOCRLF)

static HWND parent;

typedef struct {
    HANDLE stop;
    HANDLE thread;
} HelloDialogForegrounder;

// WebAuthn's modal UI is owned by the supplied HWND, but Windows Hello may
// show its separate credential dialog behind the app. First use the normal
// foreground API; if Windows rejects activation, temporarily share input
// queues with the foreground and dialog threads before retrying.
static void foreground_hello_dialog(HWND dialog) {
    DWORD dialog_process = 0;
    DWORD dialog_thread = GetWindowThreadProcessId(dialog, &dialog_process);
    if (!dialog_thread) return;

    // Respect the foreground lock: only activate the credential UI while the
    // app (or that UI already) owns the foreground. This avoids stealing focus
    // if the user switches to another application during a long ceremony.
    HWND foreground = GetForegroundWindow();
    HWND foreground_root = foreground ? GetAncestor(foreground, GA_ROOTOWNER) : NULL;
    if (foreground == dialog || foreground_root == dialog) return;
    if (!parent || foreground_root != parent) return;

    // Let the Windows credential broker activate its own UI if it needs to.
    if (dialog_process) (void)AllowSetForegroundWindow(dialog_process);
    if (SetForegroundWindow(dialog)) return;

    DWORD current_thread = GetCurrentThreadId();
    DWORD foreground_thread = GetWindowThreadProcessId(foreground, NULL);
    // AttachThreadInput requires both threads to have a USER message queue.
    // This worker does not run a message loop, so create its queue explicitly.
    MSG message;
    (void)PeekMessageW(&message, NULL, 0, 0, PM_NOREMOVE);
    BOOL attached_foreground = foreground_thread && foreground_thread != current_thread &&
        AttachThreadInput(current_thread, foreground_thread, TRUE);
    BOOL attached_dialog = dialog_thread != current_thread &&
        dialog_thread != foreground_thread &&
        AttachThreadInput(current_thread, dialog_thread, TRUE);

    (void)BringWindowToTop(dialog);
    (void)SetForegroundWindow(dialog);
    if (attached_foreground || attached_dialog || dialog_thread == current_thread)
        (void)SetFocus(dialog);

    if (attached_dialog) AttachThreadInput(current_thread, dialog_thread, FALSE);
    if (attached_foreground) AttachThreadInput(current_thread, foreground_thread, FALSE);
}

// The WebAuthn call can take several seconds to create its UI (especially on
// first use), so keep polling until the operation completes rather than
// giving up after a short startup window.
static DWORD WINAPI foreground_hello_dialog_until_stopped(LPVOID context) {
    HelloDialogForegrounder *foregrounder = (HelloDialogForegrounder *)context;
    const WCHAR class_name[] = L"Credential Dialog Xaml Host";
    DWORD attempt = 0;
    BOOL found = FALSE;

    for (;;) {
        DWORD interval = found || attempt >= 40 ? 500 : attempt ? 100 : 0;
        if (WaitForSingleObject(foregrounder->stop, interval) != WAIT_TIMEOUT) break;
        HWND dialog = FindWindowW(class_name, NULL);
        if (dialog) {
            found = TRUE;
            foreground_hello_dialog(dialog);
        }
        if (attempt < 40) attempt++;
    }
    return 0;
}

static void foregrounder_start(HelloDialogForegrounder *foregrounder) {
    foregrounder->stop = CreateEventW(NULL, TRUE, FALSE, NULL);
    foregrounder->thread = NULL;
    if (!foregrounder->stop) return;
    foregrounder->thread = CreateThread(NULL, 0, foreground_hello_dialog_until_stopped,
                                        foregrounder, 0, NULL);
    if (!foregrounder->thread) {
        CloseHandle(foregrounder->stop);
        foregrounder->stop = NULL;
    }
}

static void foregrounder_stop(HelloDialogForegrounder *foregrounder) {
    if (!foregrounder->thread) return;
    SetEvent(foregrounder->stop);
    WaitForSingleObject(foregrounder->thread, INFINITE);
    CloseHandle(foregrounder->thread);
    CloseHandle(foregrounder->stop);
    foregrounder->thread = NULL;
    foregrounder->stop = NULL;
}

static void prepare_webauthn_owner(void) {
    if (!parent || !IsWindow(parent)) return;
    if (IsIconic(parent)) ShowWindow(parent, SW_RESTORE);
    (void)SetForegroundWindow(parent);
}

static bool encode(const BYTE *data, DWORD size, char *text, DWORD capacity) {
    if (!data || !size || !CryptBinaryToStringA(data, size, B64_FLAGS, text, &capacity)) return false;
    for (char *c = text; *c; c++) {
        if (*c == '+') *c = '-';
        if (*c == '/') *c = '_';
        if (*c == '=') *c = 0;
    }
    return true;
}

static bool decode(const char *text, BYTE *data, DWORD *size) {
    char buf[ID_MAX_TEXT + 1];
    size_t n = strlen(text);
    if (!n || n > ID_MAX_TEXT || n % 4 == 1) return false;
    for (size_t i = 0; i < n; i++) {
        char c = text[i];
        if (c == '-') c = '+';
        else if (c == '_') c = '/';
        else if (!isalnum((unsigned char)c)) return false;
        buf[i] = c;
    }
    while (n % 4) buf[n++] = '=';
    return CryptStringToBinaryA(buf, (DWORD)n, CRYPT_STRING_BASE64, data, size, NULL, NULL);
}

static bool verified(const BYTE *data, DWORD size) {
    // The first 32 bytes are the RP ID hash. Require both UP and UV flags.
    BYTE digest[32];
    DWORD length = sizeof(digest);
    return data && size >= 37 && (data[32] & 5) == 5 &&
        CryptHashCertificate(0, CALG_SHA_256, 0, (const BYTE *)SIGNER_RP_ID,
                             sizeof(SIGNER_RP_ID) - 1, digest, &length) &&
        !memcmp(data, digest, 32);
}

static bool send_credential(RespondCallback respond, BYTE *id, DWORD length, BYTE *user,
                            DWORD user_length, WEBAUTHN_HMAC_SECRET_SALT *output) {
    char credential[ID_MAX_TEXT + 1], handle[45] = "", prf[45] = "", json[ID_MAX_TEXT + 160];
    if (length > ID_MAX_BYTES || !encode(id, length, credential, sizeof(credential))) return false;
    if (user_length && (user_length != 32 || !encode(user, 32, handle, sizeof(handle)))) return false;
    if (output && output->cbFirst && (output->cbFirst != 32 || !encode(output->pbFirst, 32, prf, sizeof(prf)))) return false;
    snprintf(json, sizeof(json), "{\"id\":\"%s\",\"userHandle\":\"%s\",\"prf\":\"%s\"}", credential, handle, prf);
    respond(json);
    SecureZeroMemory(json, sizeof(json));
    SecureZeroMemory(prf, sizeof(prf));
    return true;
}

static void clear_output(WEBAUTHN_HMAC_SECRET_SALT *output) {
    if (output && output->pbFirst) SecureZeroMemory(output->pbFirst, output->cbFirst);
}

static bool make_credential(WEBAUTHN_CLIENT_DATA *client, BYTE *handle, WEBAUTHN_HMAC_SECRET_SALT *salt,
                            RespondCallback respond) {
    WCHAR name[64];
    swprintf(name, 64, L"Nostr %02x%02x%02x%02x", handle[0], handle[1], handle[2], handle[3]);
    WEBAUTHN_RP_ENTITY_INFORMATION rp = {1, L"" SIGNER_RP_ID, L"Nostr signer", NULL};
    WEBAUTHN_USER_ENTITY_INFORMATION user = {1, 32, handle, name, NULL, name};
    WEBAUTHN_COSE_CREDENTIAL_PARAMETER algorithms[] = {
        {1, WEBAUTHN_CREDENTIAL_TYPE_PUBLIC_KEY, -7},
        {1, WEBAUTHN_CREDENTIAL_TYPE_PUBLIC_KEY, -257}
    };
    WEBAUTHN_COSE_CREDENTIAL_PARAMETERS params = {2, algorithms};
    MakeOptions options = {0};
    options.dwVersion = WebAuthNGetApiVersionNumber() >= 8 ? 8 : 6;
    options.dwTimeoutMilliseconds = 120000;
    options.bRequireResidentKey = TRUE;
    options.dwUserVerificationRequirement = WEBAUTHN_USER_VERIFICATION_REQUIREMENT_REQUIRED;
    options.dwAttestationConveyancePreference = WEBAUTHN_ATTESTATION_CONVEYANCE_PREFERENCE_NONE;
    options.bEnablePrf = TRUE;
    if (options.dwVersion >= 8) options.pPRFGlobalEval = salt;

    PWEBAUTHN_CREDENTIAL_ATTESTATION raw = NULL;
    HelloDialogForegrounder foregrounder = {0};
    prepare_webauthn_owner();
    foregrounder_start(&foregrounder);
    HRESULT hr = WebAuthNAuthenticatorMakeCredential(parent, &rp, &user, &params, client,
        (PCWEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS)&options, &raw);
    foregrounder_stop(&foregrounder);
    if (FAILED(hr) || !raw) return false;
    Attestation *result = (Attestation *)raw;
    WEBAUTHN_HMAC_SECRET_SALT *output = result->dwVersion >= 7 ? result->pHmacSecret : NULL;
    bool ok = verified(result->pbAuthenticatorData, result->cbAuthenticatorData) &&
        send_credential(respond, result->pbCredentialId, result->cbCredentialId, NULL, 0, output);
    clear_output(output);
    WebAuthNFreeCredentialAttestation(raw);
    return ok;
}

static bool get_credential(WEBAUTHN_CLIENT_DATA *client, BYTE *id, DWORD length,
                           WEBAUTHN_HMAC_SECRET_SALT *salt, RespondCallback respond) {
    WEBAUTHN_CREDENTIAL credential = {1, length, id, WEBAUTHN_CREDENTIAL_TYPE_PUBLIC_KEY};
    WEBAUTHN_HMAC_SECRET_SALT_VALUES values = { .pGlobalHmacSalt = salt };
    GetOptions options = {0};
    options.dwVersion = 6;
    options.dwTimeoutMilliseconds = 120000;
    options.dwUserVerificationRequirement = WEBAUTHN_USER_VERIFICATION_REQUIREMENT_REQUIRED;
    if (length) {
        options.CredentialList = (WEBAUTHN_CREDENTIALS){1, &credential};
        // Leave the raw HMAC flag clear. Windows applies the WebAuthn PRF prefix and hash.
        options.pHmacSecretSaltValues = &values;
    }
    PWEBAUTHN_ASSERTION raw = NULL;
    HelloDialogForegrounder foregrounder = {0};
    prepare_webauthn_owner();
    foregrounder_start(&foregrounder);
    HRESULT hr = WebAuthNAuthenticatorGetAssertion(parent, L"" SIGNER_RP_ID, client,
        (PCWEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS)&options, &raw);
    foregrounder_stop(&foregrounder);
    if (FAILED(hr) || !raw) return false;
    Assertion *result = (Assertion *)raw;
    WEBAUTHN_HMAC_SECRET_SALT *output = result->dwVersion >= 3 ? result->pHmacSecret : NULL;
    bool ok = verified(result->pbAuthenticatorData, result->cbAuthenticatorData) &&
        send_credential(respond, result->Credential.pbId, result->Credential.cbId,
                        result->pbUserId, result->cbUserId, length ? output : NULL);
    clear_output(output);
    WebAuthNFreeAssertion(raw);
    return ok;
}

// Wire format is challenge:mode:identifier. Only public data goes through
// the command queue. Discovery has empty mode and identifier.
static bool ceremony(const char *cmd, const char *payload, RespondCallback respond) {
    BYTE identifier[ID_MAX_BYTES], challenge[32];
    DWORD length = sizeof(identifier), challenge_length = sizeof(challenge);
    if (!parent || !payload || strlen(payload) < 45 || payload[43] != ':') return false;
    char token[44] = {0};
    memcpy(token, payload, 43);
    if (!decode(token, challenge, &challenge_length) || challenge_length != 32) return false;
    const char *args = payload + 44;
    bool create = !strcmp(cmd, "create");
    bool discover = !strcmp(cmd, "discover");
    WEBAUTHN_HMAC_SECRET_SALT salt = {0};
    if (discover) {
        if (strcmp(args, ":")) return false;
        length = 0;
    } else {
        if (!create && strcmp(cmd, "get")) return false;
        if (!strncmp(args, "k1:", 3)) salt.pbFirst = (PBYTE)"keytr-v1";
        else if (!strncmp(args, "k2:", 3)) salt.pbFirst = (PBYTE)"keytr-seed-v1";
        else return false;
        salt.cbFirst = (DWORD)strlen((char *)salt.pbFirst);
        if (!decode(args + 3, identifier, &length) || (create && length != 32)) return false;
    }
    char json[512];
    int n = snprintf(json, sizeof(json),
        "{\"type\":\"webauthn.%s\",\"challenge\":\"%s\",\"origin\":\"https://" SIGNER_RP_ID "\"}",
        create ? "create" : "get", token);
    if (n < 0 || n >= (int)sizeof(json)) return false;
    WEBAUTHN_CLIENT_DATA client = {1, (DWORD)n, (PBYTE)json, WEBAUTHN_HASH_ALGORITHM_SHA_256};
    return create ? make_credential(&client, identifier, &salt, respond)
                  : get_credential(&client, identifier, length, &salt, respond);
}

static bool valid_public_key(const char *public_key) {
    if (!public_key) return false;
    for (size_t i = 0; i < 64; i++) {
        if (!public_key[i] || !((public_key[i] >= '0' && public_key[i] <= '9') ||
              (public_key[i] >= 'a' && public_key[i] <= 'f'))) return false;
    }
    return true;
}

static void session_entropy(const char *public_key, BYTE *bytes, DWORD *length) {
    static const char prefix[] = "Crossweb Nostr trusted session v1:" SIGNER_RP_ID ":";
    memcpy(bytes, prefix, sizeof(prefix) - 1);
    memcpy(bytes + sizeof(prefix) - 1, public_key, 64);
    *length = (DWORD)(sizeof(prefix) - 1 + 64);
}

// DPAPI protects trusted signing sessions for the current Windows user. The
// encrypted blob may be stored in WebView storage; only this user can restore it.
static bool protect_session(const char *payload, RespondCallback respond) {
    BYTE secret[ID_MAX_BYTES], entropy_bytes[sizeof("Crossweb Nostr trusted session v1:" SIGNER_RP_ID ":") + 64];
    DWORD secret_length = sizeof(secret), entropy_length = 0;
    if (!payload || strlen(payload) < 64 + 1 + 43 || payload[64] != ':' || !valid_public_key(payload)) {
        respond("{\"error\":\"Invalid trusted signing session data\"}");
        return true;
    }
    if (!decode(payload + 65, secret, &secret_length) || secret_length != 32) {
        SecureZeroMemory(secret, sizeof(secret));
        respond("{\"error\":\"Invalid trusted signing session key\"}");
        return true;
    }

    session_entropy(payload, entropy_bytes, &entropy_length);
    DATA_BLOB input = {secret_length, secret};
    DATA_BLOB entropy = {entropy_length, entropy_bytes};
    DATA_BLOB protected = {0};
    bool ok = CryptProtectData(&input, L"Crossweb Nostr trusted session", &entropy,
                               NULL, NULL, CRYPTPROTECT_UI_FORBIDDEN, &protected);
    char encoded[ID_MAX_TEXT + 1], json[ID_MAX_TEXT + 80];
    if (ok && encode(protected.pbData, protected.cbData, encoded, sizeof(encoded))) {
        snprintf(json, sizeof(json), "{\"protectedSecret\":\"%s\"}", encoded);
        respond(json);
        SecureZeroMemory(encoded, sizeof(encoded));
        SecureZeroMemory(json, sizeof(json));
    } else {
        respond("{\"error\":\"Unable to protect the trusted signing session\"}");
    }
    if (protected.pbData) {
        SecureZeroMemory(protected.pbData, protected.cbData);
        LocalFree(protected.pbData);
    }
    SecureZeroMemory(secret, sizeof(secret));
    SecureZeroMemory(entropy_bytes, sizeof(entropy_bytes));
    return true;
}

static bool unprotect_session(const char *payload, RespondCallback respond) {
    BYTE ciphertext[ID_MAX_BYTES], entropy_bytes[sizeof("Crossweb Nostr trusted session v1:" SIGNER_RP_ID ":") + 64];
    DWORD ciphertext_length = sizeof(ciphertext), entropy_length = 0;
    if (!payload || strlen(payload) < 64 + 1 + 1 || payload[64] != ':' || !valid_public_key(payload)) {
        respond("{\"error\":\"Invalid trusted signing session data\"}");
        return true;
    }
    if (!decode(payload + 65, ciphertext, &ciphertext_length)) {
        SecureZeroMemory(ciphertext, sizeof(ciphertext));
        respond("{\"error\":\"Invalid protected signing session\"}");
        return true;
    }

    session_entropy(payload, entropy_bytes, &entropy_length);
    DATA_BLOB input = {ciphertext_length, ciphertext};
    DATA_BLOB entropy = {entropy_length, entropy_bytes};
    DATA_BLOB secret = {0};
    bool ok = CryptUnprotectData(&input, NULL, &entropy, NULL, NULL,
                                 CRYPTPROTECT_UI_FORBIDDEN, &secret) && secret.cbData == 32;
    char encoded[45] = "", json[96];
    if (ok && encode(secret.pbData, secret.cbData, encoded, sizeof(encoded))) {
        snprintf(json, sizeof(json), "{\"secret\":\"%s\"}", encoded);
        respond(json);
        SecureZeroMemory(encoded, sizeof(encoded));
        SecureZeroMemory(json, sizeof(json));
    } else {
        respond("{\"error\":\"Unable to restore the trusted signing session\"}");
    }
    if (secret.pbData) {
        SecureZeroMemory(secret.pbData, secret.cbData);
        LocalFree(secret.pbData);
    }
    SecureZeroMemory(ciphertext, sizeof(ciphertext));
    SecureZeroMemory(entropy_bytes, sizeof(entropy_bytes));
    return true;
}
