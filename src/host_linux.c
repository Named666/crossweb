#include "safe_open.h"
#include "hotreload.h"
#include "ipc.h"
#include "origin.h"
#include "assets_map.h"
#include "host_config.h"

#include <cairo.h>
#include <gtk/gtk.h>
#include <webkit2/webkit2.h>

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#if !CROSSWEB_HOTRELOAD
#include "plugins/fs/path.h"
#include "plugins/app/plugin.h"
#endif

static WebKitWebView *g_view = NULL;
static char g_assets[SAFE_OPEN_PATH_MAX];
static char g_dev_origin[512];
static int g_smoke = 0;
static int g_frame_test = 0;
static int g_smoke_status = 2;
static int g_smoke_hits = 0;
static int g_bridge_denied = 0;
static guint g_smoke_timeout = 0;
static char g_ext_dir[SAFE_OPEN_PATH_MAX];
static WebKitUserScript *g_bridge_script = NULL;

static char g_pending_id[IPC_MAX_ID_LEN];

static void respond_to_js(const char *response) {
    ipc_response(g_pending_id, response ? response : "{\"ok\":false}");
}

static void drain_ipc(void) {
    IpcMessage msg;
    while (ipc_receive(&msg)) {
        snprintf(g_pending_id, sizeof(g_pending_id), "%s", msg.id);
        plug_invoke(msg.cmd, msg.payload, respond_to_js);
    }
}

static gboolean eval_idle(gpointer data) {
    char *script = data;
    if (g_view != NULL && script != NULL) {
        webkit_web_view_evaluate_javascript(g_view, script, -1, NULL, NULL, NULL, NULL, NULL);
    }
    g_free(script);
    return G_SOURCE_REMOVE;
}

static bool linux_eval(const char *script, void *userdata) {
    (void)userdata;
    if (script == NULL) return false;
    g_idle_add(eval_idle, g_strdup(script));
    return true;
}

static void on_scheme(WebKitURISchemeRequest *request, gpointer user_data) {
    const char *path = webkit_uri_scheme_request_get_path(request);
    unsigned char *data = NULL;
    size_t len = 0;
    const char *mime = NULL;
    const char *err = NULL;
    GBytes *bytes;
    GInputStream *stream;
    (void)user_data;
    if (!assets_read(g_assets, path, &data, &len, &mime, &err)) {
        GError *error = g_error_new(G_FILE_ERROR, G_FILE_ERROR_NOENT, "%s", err ? err : "not found");
        webkit_uri_scheme_request_finish_error(request, error);
        g_error_free(error);
        return;
    }
    bytes = g_bytes_new_take(data, len);
    stream = g_memory_input_stream_new_from_bytes(bytes);
    webkit_uri_scheme_request_finish(request, stream, (gint64)len, mime);
    g_object_unref(stream);
    g_bytes_unref(bytes);
}

static gboolean on_decide_policy(WebKitWebView *view, WebKitPolicyDecision *decision, WebKitPolicyDecisionType type, gpointer user_data) {
    const char *uri = NULL;
    (void)view;
    (void)user_data;
    if (type == WEBKIT_POLICY_DECISION_TYPE_NAVIGATION_ACTION ||
        type == WEBKIT_POLICY_DECISION_TYPE_NEW_WINDOW_ACTION) {
        WebKitNavigationAction *action = webkit_navigation_policy_decision_get_navigation_action(WEBKIT_NAVIGATION_POLICY_DECISION(decision));
        uri = webkit_uri_request_get_uri(webkit_navigation_action_get_request(action));
    } else if (type == WEBKIT_POLICY_DECISION_TYPE_RESPONSE) {
        uri = webkit_uri_request_get_uri(webkit_response_policy_decision_get_request(WEBKIT_RESPONSE_POLICY_DECISION(decision)));
    }
    if (uri != NULL && !origin_is_trusted(uri, CROSSWEB_APP_ORIGIN, g_dev_origin)) {
        webkit_policy_decision_ignore(decision);
        return TRUE;
    }
    return FALSE;
}

static void finish_smoke(int status) {
    g_smoke_status = status;
    if (g_smoke_timeout != 0) {
        g_source_remove(g_smoke_timeout);
        g_smoke_timeout = 0;
    }
    gtk_main_quit();
}

static void on_snapshot(GObject *source, GAsyncResult *result, gpointer user_data) {
    GError *error = NULL;
    cairo_surface_t *surface = webkit_web_view_get_snapshot_finish(WEBKIT_WEB_VIEW(source), result, &error);
    int status = GPOINTER_TO_INT(user_data);
    if (surface != NULL) {
        cairo_surface_write_to_png(surface, "build/linux-smoke.png");
        cairo_surface_destroy(surface);
    }
    if (error != NULL) g_error_free(error);
    finish_smoke(status);
}

static void on_title(GObject *object, GParamSpec *pspec, gpointer user_data) {
    const char *title = webkit_web_view_get_title(WEBKIT_WEB_VIEW(object));
    (void)pspec;
    (void)user_data;
    if (title == NULL) return;
    if (g_frame_test) {
        if (strcmp(title, "crossweb-frame-ok") != 0 && strcmp(title, "crossweb-frame-fail") != 0) return;
#if !CROSSWEB_HOTRELOAD
        {
            int status = strcmp(title, "crossweb-frame-ok") == 0 ? 0 : 1;
            if (status == 0 && (g_bridge_denied < 1 || app_ping_entered != 1 || fs_commands_entered != 0)) status = 1;
            fprintf(stderr, "frame: title=%s denied=%d ping_entered=%d fs_entered=%d bridge_regs=%d\n",
                    title, g_bridge_denied, app_ping_entered, fs_commands_entered, ipc_bridge_registration_count());
            finish_smoke(status);
        }
#else
        finish_smoke(strcmp(title, "crossweb-frame-ok") == 0 ? 0 : 1);
#endif
        return;
    }
    if (!g_smoke) return;
#if !CROSSWEB_HOTRELOAD
    if (g_smoke_hits == 1 && strcmp(title, "crossweb-reloading") == 0) {
        g_smoke_hits = 2;
        webkit_web_view_reload(WEBKIT_WEB_VIEW(object));
        return;
    }
#endif
    if (strcmp(title, "crossweb-smoke-ok") != 0 && strcmp(title, "crossweb-smoke-fail") != 0) return;
    {
        int status = strcmp(title, "crossweb-smoke-ok") == 0 ? 0 : 1;
#if !CROSSWEB_HOTRELOAD
        if (status == 0 && g_smoke_hits == 0) {
            g_smoke_hits = 1;
            webkit_web_view_evaluate_javascript(WEBKIT_WEB_VIEW(object),
                                                "document.title='crossweb-reloading'",
                                                -1, NULL, NULL, NULL, NULL, NULL);
            return;
        }
        if (status == 0 && g_smoke_hits < 2) return;
        if (status == 0 && (fs_commands_entered != 0 || app_ping_entered != 2 || ipc_bridge_registration_count() != 1)) {
            fprintf(stderr, "smoke: reload check failed fs=%d ping=%d regs=%d\n",
                    fs_commands_entered, app_ping_entered, ipc_bridge_registration_count());
            status = 1;
        }
        fprintf(stderr, "smoke: title=%s fs_entered=%d ping_entered=%d bridge_regs=%d\n",
                title, fs_commands_entered, app_ping_entered, ipc_bridge_registration_count());
#else
        fprintf(stderr, "smoke: title=%s\n", title);
#endif
        webkit_web_view_get_snapshot(WEBKIT_WEB_VIEW(object), WEBKIT_SNAPSHOT_REGION_VISIBLE,
                                     WEBKIT_SNAPSHOT_OPTIONS_NONE, NULL, on_snapshot, GINT_TO_POINTER(status));
    }
}

static gboolean on_user_message(WebKitWebView *view, WebKitUserMessage *message, gpointer user_data) {
    GVariant *params;
    const char *uri = NULL;
    const char *framed = NULL;
    gboolean is_main = FALSE;
    (void)view;
    (void)user_data;
    if (g_strcmp0(webkit_user_message_get_name(message), "crossweb.invoke") != 0) return FALSE;
    params = webkit_user_message_get_parameters(message);
    if (params == NULL || !g_variant_is_of_type(params, G_VARIANT_TYPE("(ssb)"))) {
        g_bridge_denied++;
        return TRUE;
    }
    g_variant_get(params, "(&s&sb)", &uri, &framed, &is_main);
    if (!bridge_caller_allowed(uri, is_main ? 1 : 0, CROSSWEB_APP_ORIGIN, g_dev_origin)) {
        g_bridge_denied++;
        fprintf(stderr, "bridge: denied sender uri=%s main=%d\n", uri ? uri : "", is_main ? 1 : 0);
        return TRUE;
    }
    if (!ipc_handle_js_message(framed)) {
        fprintf(stderr, "IPC: dropped malformed message\n");
        return TRUE;
    }
    drain_ipc();
    return TRUE;
}

static bool linux_install_bridge(const char *script, void *userdata) {
    WebKitUserContentManager *manager = userdata;
    if (manager == NULL || script == NULL || g_bridge_script != NULL) return false;
    g_bridge_script = webkit_user_script_new(script,
                                            WEBKIT_USER_CONTENT_INJECT_TOP_FRAME,
                                            WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_START,
                                            NULL, NULL);
    webkit_user_content_manager_add_script(manager, g_bridge_script);
    return true;
}

static int find_extension_dir(const char *argv0, char *out, size_t cap) {
    char exe[SAFE_OPEN_PATH_MAX];
    char candidate[SAFE_OPEN_PATH_MAX];
    const char *env = getenv("CROSSWEB_WEBEXT");
    if (env != NULL && env[0] != '\0') {
        snprintf(candidate, sizeof(candidate), "%s/libcrosswebwebext.so", env);
        if (access(candidate, R_OK) == 0 && snprintf(out, cap, "%s", env) < (int)cap) return 1;
    }
    if (access("build/webext/libcrosswebwebext.so", R_OK) == 0) {
        char *real = realpath("build/webext", NULL);
        int ok = real != NULL && snprintf(out, cap, "%s", real) < (int)cap;
        free(real);
        if (ok) return 1;
    }
    exe[0] = '\0';
    if (argv0 != NULL) {
        char *real = realpath(argv0, NULL);
        if (real != NULL) {
            snprintf(exe, sizeof(exe), "%s", real);
            free(real);
        }
    }
    if (exe[0] != '\0') {
        char *slash = strrchr(exe, '/');
        if (slash != NULL) {
            *slash = '\0';
            snprintf(candidate, sizeof(candidate), "%s/webext/libcrosswebwebext.so", exe);
            if (access(candidate, R_OK) == 0 && snprintf(out, cap, "%s/webext", exe) < (int)cap) return 1;
        }
    }
    return 0;
}

static gboolean on_smoke_timeout(gpointer user_data) {
    (void)user_data;
    fprintf(stderr, "smoke: timed out before the page reported a result\n");
    finish_smoke(1);
    return G_SOURCE_REMOVE;
}

static int debug_enabled(void) {
    const char *env = getenv("CROSSWEB_WEBVIEW_DEBUG");
    if (env != NULL && strcmp(env, "1") == 0) return 1;
#if CROSSWEB_WEBVIEW_DEBUG
    return 1;
#else
    return 0;
#endif
}

int main(int argc, char **argv) {
    const char *dev_url;
    const char *err = NULL;
    int i;
    int kept = 1;
    WebKitWebContext *context;
    WebKitUserContentManager *manager;
    WebKitSettings *settings;
    GtkWidget *window;
    const char *start_uri;

    for (i = 1; i < argc; ++i) {
        if (strcmp(argv[i], "--smoke") == 0) g_smoke = 1;
        else if (strcmp(argv[i], "--frame-test") == 0) g_frame_test = 1;
        else argv[kept++] = argv[i];
    }
    argc = kept;
    argv[argc] = NULL;

    if (!gtk_init_check(&argc, &argv)) {
        fprintf(stderr, "crossweb: GTK could not open a display\n");
        return 1;
    }
    dev_url = getenv("CROSSWEB_DEV_URL");
    if (host_prepare("crossweb.permissions", dev_url, g_dev_origin, sizeof(g_dev_origin), &err) != 0) {
        fprintf(stderr, "crossweb: %s\n", err ? err : "configuration rejected");
        return 1;
    }
    if (!assets_find_root(argc > 0 ? argv[0] : NULL, g_assets, sizeof(g_assets))) {
        fprintf(stderr, "crossweb: bundled assets were not found; refusing to fall back to a dev server\n");
        return 1;
    }
    if (!reload_libplug()) return 1;
    ipc_init(NULL);
    ipc_set_eval(linux_eval, NULL);
    plug_init(NULL);

    context = webkit_web_context_new();
    webkit_web_context_set_sandbox_enabled(context, TRUE);
    webkit_web_context_register_uri_scheme(context, "crossweb", on_scheme, NULL, NULL);
    {
        WebKitSecurityManager *security = webkit_web_context_get_security_manager(context);
        webkit_security_manager_register_uri_scheme_as_secure(security, "crossweb");
        webkit_security_manager_register_uri_scheme_as_cors_enabled(security, "crossweb");
    }

    if (!find_extension_dir(argc > 0 ? argv[0] : NULL, g_ext_dir, sizeof(g_ext_dir))) {
        fprintf(stderr, "crossweb: WebKit web-process extension is missing; refusing an unattributed bridge\n");
        return 1;
    }
    webkit_web_context_set_web_extensions_directory(context, g_ext_dir);
    webkit_web_context_set_web_extensions_initialization_user_data(context, g_variant_new_string(ipc_bridge_script()));
    webkit_web_context_add_path_to_sandbox(context, g_ext_dir, TRUE);

    manager = webkit_user_content_manager_new();
    ipc_set_bridge_installer(linux_install_bridge, manager);
    ipc_inject_bridge();
    if (ipc_bridge_registration_count() != 1) {
        fprintf(stderr, "crossweb: ipc_inject_bridge did not register the primary document script\n");
        return 1;
    }

    g_view = WEBKIT_WEB_VIEW(g_object_new(WEBKIT_TYPE_WEB_VIEW,
                                          "web-context", context,
                                          "user-content-manager", manager,
                                          NULL));
    settings = webkit_web_view_get_settings(g_view);
    webkit_settings_set_enable_developer_extras(settings, debug_enabled());
    webkit_settings_set_enable_write_console_messages_to_stdout(settings, TRUE);
    webkit_settings_set_javascript_can_open_windows_automatically(settings, FALSE);
    webkit_settings_set_allow_file_access_from_file_urls(settings, FALSE);
    webkit_settings_set_allow_universal_access_from_file_urls(settings, FALSE);
    g_signal_connect(g_view, "decide-policy", G_CALLBACK(on_decide_policy), NULL);
    g_signal_connect(g_view, "notify::title", G_CALLBACK(on_title), NULL);
    g_signal_connect(g_view, "user-message-received", G_CALLBACK(on_user_message), NULL);

    window = gtk_window_new(GTK_WINDOW_TOPLEVEL);
    gtk_window_set_default_size(GTK_WINDOW(window), 900, 640);
    gtk_window_set_title(GTK_WINDOW(window), "Crossweb");
    g_signal_connect(window, "destroy", G_CALLBACK(gtk_main_quit), NULL);
    gtk_container_add(GTK_CONTAINER(window), GTK_WIDGET(g_view));
    gtk_widget_show_all(window);

    if (g_frame_test) start_uri = "crossweb://app/frame-test.html";
    else start_uri = (g_dev_origin[0] != '\0' && dev_url != NULL) ? dev_url : CROSSWEB_APP_PAGE;
    webkit_web_view_load_uri(g_view, start_uri);
    if (g_smoke || g_frame_test) g_smoke_timeout = g_timeout_add(15000, on_smoke_timeout, NULL);
    gtk_main();
    ipc_set_eval(NULL, NULL);
    ipc_deinit();
    return (g_smoke || g_frame_test) ? g_smoke_status : 0;
}
