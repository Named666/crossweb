#include "../../../plug.h"

#include <string.h>

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include "../../../../thirdparty/webview-c/webview.h"

static HWND host_window;

static BOOL activate_host_window(void) {
    if (SetForegroundWindow(host_window)) return TRUE;

    HWND foreground = GetForegroundWindow();
    DWORD foreground_thread = foreground
        ? GetWindowThreadProcessId(foreground, NULL) : 0;
    DWORD current_thread = GetCurrentThreadId();
    if (!foreground_thread || foreground_thread == current_thread ||
        !AttachThreadInput(current_thread, foreground_thread, TRUE)) {
        return FALSE;
    }

    // This runs only for an explicit signer request. Share the active input
    // queue briefly, retry activation, then detach immediately.
    (void)BringWindowToTop(host_window);
    (void)SetActiveWindow(host_window);
    BOOL activated = SetForegroundWindow(host_window);
    (void)AttachThreadInput(current_thread, foreground_thread, FALSE);
    return activated;
}

static void request_attention(void) {
    if (!host_window || !IsWindow(host_window)) return;

    if (IsIconic(host_window)) {
        ShowWindow(host_window, SW_RESTORE);
    } else if (!IsWindowVisible(host_window)) {
        ShowWindow(host_window, SW_SHOW);
    }

    if (activate_host_window()) return;

    // If Windows still blocks activation, keep a taskbar alert active and play
    // the configured system notification sound until the user notices it.
    FLASHWINFO flash = {sizeof(flash), host_window, FLASHW_ALL | FLASHW_TIMERNOFG, 0, 0};
    (void)FlashWindowEx(&flash);
    (void)MessageBeep(MB_ICONEXCLAMATION);
}
#endif

static bool attention_init(PluginContext *ctx) {
#ifdef _WIN32
    struct webview *view = ctx ? (struct webview *)ctx->webview : NULL;
    HWND window = view ? view->priv.hwnd : NULL;
    host_window = window && IsWindow(window) ? GetAncestor(window, GA_ROOT) : NULL;
#else
    (void)ctx;
#endif
    return true;
}

static bool attention_invoke(const char *command, const char *payload, RespondCallback respond) {
    (void)payload;
    if (!command || strcmp(command, "request") != 0) {
        if (respond) respond("{\"error\":\"unknown attention command\"}");
        return false;
    }

#ifdef _WIN32
    request_attention();
#endif
    if (respond) respond("{\"ok\":true}");
    return true;
}

Plugin attention_plugin = {
    .name = "attention",
    .version = 100,
    .init = attention_init,
    .invoke = attention_invoke
};

PLUG_REGISTER(attention_plugin)
