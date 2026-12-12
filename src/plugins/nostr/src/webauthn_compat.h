#pragma once
#include <webauthn.h>

// w64devkit ships the API v3 header. Use the Windows SDK layout up through
// make v8 / get v6 for this toolchain only. The v4 make structure has tail
// padding on x64, so embedding it would put bEnablePrf at the wrong offset.
// https://github.com/microsoft/webauthn/blob/main/webauthn.h
#ifndef WEBAUTHN_API_VERSION_8
#ifndef WEBAUTHN_API_VERSION_4
typedef struct {
    DWORD cbFirst;
    PBYTE pbFirst;
    DWORD cbSecond;
    PBYTE pbSecond;
} WEBAUTHN_HMAC_SECRET_SALT;
typedef struct {
    WEBAUTHN_HMAC_SECRET_SALT *pGlobalHmacSalt;
    DWORD count;
    void *entries;
} WEBAUTHN_HMAC_SECRET_SALT_VALUES;
#endif

typedef struct {
    DWORD dwVersion, dwTimeoutMilliseconds;
    WEBAUTHN_CREDENTIALS CredentialList;
    WEBAUTHN_EXTENSIONS Extensions;
    DWORD dwAuthenticatorAttachment;
    BOOL bRequireResidentKey;
    DWORD dwUserVerificationRequirement, dwAttestationConveyancePreference, dwFlags;
    GUID *pCancellationId;
    PWEBAUTHN_CREDENTIAL_LIST pExcludeCredentialList;
    DWORD dwEnterpriseAttestation, dwLargeBlobSupport;
    BOOL bPreferResidentKey, bBrowserInPrivateMode, bEnablePrf;
    void *pLinkedDevice;
    DWORD cbJsonExt;
    PBYTE pbJsonExt;
    WEBAUTHN_HMAC_SECRET_SALT *pPRFGlobalEval;
    DWORD cCredentialHints;
    LPCWSTR *ppwszCredentialHints;
    BOOL bThirdPartyPayment;
} MakeOptions;

typedef struct {
    DWORD dwVersion, dwTimeoutMilliseconds;
    WEBAUTHN_CREDENTIALS CredentialList;
    WEBAUTHN_EXTENSIONS Extensions;
    DWORD dwAuthenticatorAttachment, dwUserVerificationRequirement, dwFlags;
    PCWSTR pwszU2fAppId;
    BOOL *pbU2fAppId;
    GUID *pCancellationId;
    PWEBAUTHN_CREDENTIAL_LIST pAllowCredentialList;
    DWORD dwCredLargeBlobOperation, cbCredLargeBlob;
    PBYTE pbCredLargeBlob;
    WEBAUTHN_HMAC_SECRET_SALT_VALUES *pHmacSecretSaltValues;
    BOOL bBrowserInPrivateMode;
} GetOptions;

typedef struct {
    DWORD dwVersion;
    PCWSTR pwszFormatType;
    DWORD cbAuthenticatorData;
    PBYTE pbAuthenticatorData;
    DWORD cbAttestation;
    PBYTE pbAttestation;
    DWORD dwAttestationDecodeType;
    void *pvAttestationDecode;
    DWORD cbAttestationObject;
    PBYTE pbAttestationObject;
    DWORD cbCredentialId;
    PBYTE pbCredentialId;
    WEBAUTHN_EXTENSIONS Extensions;
    DWORD dwUsedTransport;
    BOOL bEpAtt, bLargeBlobSupported, bResidentKey, bPrfEnabled;
    DWORD cbUnsignedExtensionOutputs;
    PBYTE pbUnsignedExtensionOutputs;
    WEBAUTHN_HMAC_SECRET_SALT *pHmacSecret;
} Attestation;

typedef struct {
    DWORD dwVersion, cbAuthenticatorData;
    PBYTE pbAuthenticatorData;
    DWORD cbSignature;
    PBYTE pbSignature;
    WEBAUTHN_CREDENTIAL Credential;
    DWORD cbUserId;
    PBYTE pbUserId;
    WEBAUTHN_EXTENSIONS Extensions;
    DWORD cbCredLargeBlob;
    PBYTE pbCredLargeBlob;
    DWORD dwCredLargeBlobStatus;
    WEBAUTHN_HMAC_SECRET_SALT *pHmacSecret;
} Assertion;

#ifdef _WIN64
_Static_assert(offsetof(MakeOptions, bEnablePrf) == 96, "make v6 ABI");
_Static_assert(offsetof(MakeOptions, pPRFGlobalEval) == 128, "make v8 ABI");
_Static_assert(offsetof(GetOptions, pHmacSecretSaltValues) == 104, "get v6 ABI");
_Static_assert(offsetof(Attestation, pHmacSecret) == 144, "attestation v7 ABI");
_Static_assert(offsetof(Assertion, pHmacSecret) == 112, "assertion v3 ABI");
#endif
#else
typedef WEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS MakeOptions;
typedef WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS GetOptions;
typedef WEBAUTHN_CREDENTIAL_ATTESTATION Attestation;
typedef WEBAUTHN_ASSERTION Assertion;
#endif
