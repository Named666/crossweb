/* Runs inside the WebKit web process. Each frame gets its own __crosswebPost.
   The function carries that frame, so a subframe cannot reuse the main frame's
   post function after the main document hides it in a closure. */
#include <jsc/jsc.h>
#include <webkit2/webkit-web-extension.h>

static WebKitWebPage *g_page = NULL;
static char *g_script = NULL;

static char *on_post(const char *framed, gpointer user_data) {
    WebKitFrame *frame = user_data;
    gboolean is_main = FALSE;
    const char *uri = "";
    if (framed == NULL) framed = "";
    if (frame != NULL) {
        is_main = webkit_frame_is_main_frame(frame);
        if (webkit_frame_get_uri(frame) != NULL) uri = webkit_frame_get_uri(frame);
    }
    if (g_page != NULL) {
        GVariant *params = g_variant_new("(ssb)", uri, framed, is_main);
        WebKitUserMessage *message = webkit_user_message_new("crossweb.invoke", params);
        webkit_web_page_send_message_to_view(g_page, message, NULL, NULL, NULL);
    }
    if (frame == NULL || !is_main) return g_strdup("denied");
    return g_strdup("ok");
}

static void on_window_cleared(WebKitScriptWorld *world, WebKitWebPage *page, WebKitFrame *frame, gpointer user_data) {
    JSCContext *ctx;
    JSCValue *fn;
    (void)user_data;
    g_page = page;
    if (frame == NULL) return;
    ctx = webkit_frame_get_js_context_for_script_world(frame, world);
    if (ctx == NULL) return;
    fn = jsc_value_new_function(ctx, "__crosswebPost", G_CALLBACK(on_post), g_object_ref(frame), g_object_unref,
                                G_TYPE_STRING, 1, G_TYPE_STRING);
    jsc_context_set_value(ctx, "__crosswebPost", fn);
    g_object_unref(fn);
    if (webkit_frame_is_main_frame(frame) && g_script != NULL && g_script[0] != '\0') {
        JSCValue *result = jsc_context_evaluate(ctx, g_script, -1);
        if (result != NULL) g_object_unref(result);
    }
    g_object_unref(ctx);
}

static void extension_start(WebKitWebExtension *extension) {
    static int started = 0;
    (void)extension;
    if (started) return;
    started = 1;
    g_signal_connect(webkit_script_world_get_default(), "window-object-cleared",
                     G_CALLBACK(on_window_cleared), NULL);
}

G_MODULE_EXPORT void webkit_web_extension_initialize(WebKitWebExtension *extension) {
    extension_start(extension);
}

G_MODULE_EXPORT void webkit_web_extension_initialize_with_user_data(WebKitWebExtension *extension, const GVariant *user_data) {
    if (user_data != NULL && g_variant_is_of_type((GVariant *)user_data, G_VARIANT_TYPE_STRING)) {
        g_free(g_script);
        g_script = g_variant_dup_string((GVariant *)user_data, NULL);
    }
    extension_start(extension);
}
