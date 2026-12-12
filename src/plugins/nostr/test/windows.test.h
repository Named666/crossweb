// Compile as a standalone translation unit. Crossweb links every plugin .c
// into the app, so this test uses .h to keep fake authenticators out of it.
#include "../src/plugin.c"

#define CHECK(condition) do { if (!(condition)) { fprintf(stderr, "Failed on line %d: %s\n", __LINE__, #condition); exit(1); } } while (0)
static BYTE auth_data[37], handle[32], prf[32], id[] = {251, 255, 0, 1};
static WEBAUTHN_HMAC_SECRET_SALT output = { .cbFirst = 32, .pbFirst = prf };
static DWORD version = 8;
static char response[1024];
static int calls;

void plug_register(Plugin *plugin) { (void)plugin; }
DWORD WINAPI WebAuthNGetApiVersionNumber(void) { return version; }
static void capture(const char *data) { snprintf(response, sizeof(response), "%s", data); }

HRESULT WINAPI WebAuthNAuthenticatorMakeCredential(HWND hwnd, PCWEBAUTHN_RP_ENTITY_INFORMATION rp,
    PCWEBAUTHN_USER_ENTITY_INFORMATION user, PCWEBAUTHN_COSE_CREDENTIAL_PARAMETERS algorithms,
    PCWEBAUTHN_CLIENT_DATA client, PCWEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS raw,
    PWEBAUTHN_CREDENTIAL_ATTESTATION *out) {
    const MakeOptions *options = (const MakeOptions *)raw;
    CHECK(hwnd == parent && !wcscmp(rp->pwszId, L"" SIGNER_RP_ID));
    CHECK(user->cbId == 32 && !memcmp(user->pbId, handle, 32));
    CHECK(algorithms->cCredentialParameters == 2);
    CHECK(strstr((char *)client->pbClientDataJSON, "webauthn.create"));
    CHECK(options->bRequireResidentKey && options->bEnablePrf);
    CHECK(options->dwUserVerificationRequirement == WEBAUTHN_USER_VERIFICATION_REQUIREMENT_REQUIRED);
    CHECK(options->dwVersion == version);
    if (version == 8) {
        CHECK(options->pPRFGlobalEval->cbFirst == 13);
        CHECK(!memcmp(options->pPRFGlobalEval->pbFirst, "keytr-seed-v1", 13));
    }
    static Attestation result = { .cbAuthenticatorData = 37, .pbAuthenticatorData = auth_data,
        .cbCredentialId = sizeof(id), .pbCredentialId = id };
    result.dwVersion = version == 8 ? 7 : 5;
    result.pHmacSecret = version == 8 ? &output : NULL;
    *out = (PWEBAUTHN_CREDENTIAL_ATTESTATION)&result;
    calls++;
    return S_OK;
}

HRESULT WINAPI WebAuthNAuthenticatorGetAssertion(HWND hwnd, LPCWSTR rp, PCWEBAUTHN_CLIENT_DATA client,
    PCWEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS raw, PWEBAUTHN_ASSERTION *out) {
    const GetOptions *options = (const GetOptions *)raw;
    CHECK(hwnd == parent && !wcscmp(rp, L"" SIGNER_RP_ID));
    CHECK(strstr((char *)client->pbClientDataJSON, "webauthn.get"));
    CHECK(options->dwUserVerificationRequirement == WEBAUTHN_USER_VERIFICATION_REQUIREMENT_REQUIRED);
    CHECK(options->dwVersion == 6 && !options->dwFlags);
    static Assertion result = { .dwVersion = 3, .cbAuthenticatorData = 37, .pbAuthenticatorData = auth_data,
        .Credential = { .cbId = sizeof(id), .pbId = id }, .cbUserId = 32, .pbUserId = handle };
    if (options->CredentialList.cCredentials) {
        WEBAUTHN_CREDENTIAL *allowed = options->CredentialList.pCredentials;
        CHECK(allowed->cbId == sizeof(id) && !memcmp(allowed->pbId, id, sizeof(id)));
        WEBAUTHN_HMAC_SECRET_SALT *salt = options->pHmacSecretSaltValues->pGlobalHmacSalt;
        CHECK(salt->cbFirst == 8 && !memcmp(salt->pbFirst, "keytr-v1", 8));
        result.pHmacSecret = &output;
    } else {
        CHECK(!options->pHmacSecretSaltValues);
        result.pHmacSecret = NULL;
    }
    *out = (PWEBAUTHN_ASSERTION)&result;
    calls++;
    return S_OK;
}

void WINAPI WebAuthNFreeCredentialAttestation(PWEBAUTHN_CREDENTIAL_ATTESTATION result) { CHECK(result && !prf[0]); }
void WINAPI WebAuthNFreeAssertion(PWEBAUTHN_ASSERTION result) { CHECK(result && !prf[0]); }

#define CHALLENGE "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
int main(void) {
    parent = (HWND)1;
    DWORD size = 32;
    CHECK(CryptHashCertificate(0, CALG_SHA_256, 0, (BYTE *)SIGNER_RP_ID, sizeof(SIGNER_RP_ID) - 1, auth_data, &size));
    auth_data[32] = 5;
    prf[0] = 255;
    CHECK(nostr_invoke("create", CHALLENGE ":k2:" CHALLENGE, capture));
    CHECK(strstr(response, "\"id\":\"-_8AAQ\"") && strstr(response, "\"prf\":\"_w"));
    version = 6;
    CHECK(nostr_invoke("create", CHALLENGE ":k1:" CHALLENGE, capture));
    CHECK(strstr(response, "\"prf\":\"\""));
    CHECK(nostr_invoke("discover", CHALLENGE "::", capture));
    CHECK(strstr(response, "\"userHandle\":\"" CHALLENGE "\""));
    prf[0] = 255;
    CHECK(nostr_invoke("get", CHALLENGE ":k1:-_8AAQ", capture));
    CHECK(strstr(response, "\"prf\":\"_w"));
    auth_data[32] = 1;
    CHECK(!nostr_invoke("discover", CHALLENGE "::", capture));
    auth_data[32] = 5;
    auth_data[0] ^= 1;
    CHECK(!nostr_invoke("discover", CHALLENGE "::", capture));
    CHECK(!nostr_invoke("get", CHALLENGE ":k1:", capture));
    CHECK(!nostr_invoke("create", CHALLENGE ":k1:AA", capture));
    CHECK(calls == 6);
    puts("Windows passkey adapter checks passed");
}
