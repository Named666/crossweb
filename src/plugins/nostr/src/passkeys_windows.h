#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <wincrypt.h>
#include "webauthn_compat.h"
#include "../../../../thirdparty/webview-c/webview.h"

#define ID_MAX_BYTES 1023
#define ID_MAX_TEXT 1364
#define B64_FLAGS (CRYPT_STRING_BASE64 | CRYPT_STRING_NOCRLF)

static HWND parent;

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
    HRESULT hr = WebAuthNAuthenticatorMakeCredential(parent, &rp, &user, &params, client,
        (PCWEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS)&options, &raw);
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
    HRESULT hr = WebAuthNAuthenticatorGetAssertion(parent, L"" SIGNER_RP_ID, client,
        (PCWEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS)&options, &raw);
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
