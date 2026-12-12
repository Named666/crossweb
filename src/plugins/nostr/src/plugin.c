#include "plugin.h"
#include "config.h"

#include <ctype.h>
#include <stdio.h>
#include <string.h>

#ifdef _WIN32
#include "passkeys_windows.h"
#endif

static bool nostr_init(PluginContext *ctx) {
#ifdef _WIN32
    struct webview *view = ctx->webview;
    parent = view ? view->priv.hwnd : NULL;
#else
    (void)ctx;
#endif
    return true;
}

static bool nostr_invoke(const char *cmd, const char *payload, RespondCallback respond) {
    if (!respond) return false;
#ifdef _WIN32
    if (WebAuthNGetApiVersionNumber() < 6) {
        respond("{\"error\":\"Windows WebAuthn API v6 or later is required for passkey PRF\"}");
        return false;
    }
    if (!strcmp(cmd, "info")) {
        respond("{\"platform\":\"windows\",\"rpId\":\"" SIGNER_RP_ID "\"}");
        return true;
    }
    if (ceremony(cmd, payload, respond)) return true;
    respond("{\"error\":\"Windows passkey request cancelled or verification failed\"}");
#else
    (void)payload;
#ifdef __ANDROID__
    if (!strcmp(cmd, "info")) {
        respond("{\"platform\":\"android\",\"rpId\":\"" SIGNER_RP_ID "\"}");
        return true;
    }
#endif
    respond("{\"error\":\"Passkey operation unavailable on this platform\"}");
#endif
    return false;
}

Plugin nostr_plugin = {
    .name = "nostr",
    .version = 200,
    .init = nostr_init,
    .invoke = nostr_invoke
};

PLUG_REGISTER(nostr_plugin)
