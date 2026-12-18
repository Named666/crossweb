package {{PACKAGE_NAME}}

import android.webkit.WebView
import android.util.Log
import androidx.appcompat.app.AppCompatActivity
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlin.jvm.JvmStatic

class Ipc(val webView: WebView) {
        private var activity: AppCompatActivity? = null
        private var allowedOrigins: Set<String> = emptySet()

        fun setActivity(act: AppCompatActivity) {
            activity = act
            staticActivity = act
        }

        fun getContext(): android.content.Context {
            return activity!!
        }

        fun getActivity(): AppCompatActivity {
            return activity!!
        }

    private fun identifierOk(value: String): Boolean {
        return value.matches(Regex("^[A-Za-z0-9._:-]+$"))
    }

    /* Called by the web-process listener. sourceOrigin and isMainFrame come
       from WebViewCompat, not from the main-frame URL. */
    fun handleMessage(sourceOrigin: String, isMainFrame: Boolean, data: String): String {
        val reply = nativeHandleMessage(sourceOrigin, isMainFrame, data)
        return reply ?: "{\"ok\":false,\"error\":\"permission denied\"}"
    }

    fun installDocumentStartBridge(script: String): Boolean {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return false
        if (allowedOrigins.isEmpty() || script.isEmpty()) return false
        return try {
            WebViewCompat.addDocumentStartJavaScript(webView, script, allowedOrigins)
            true
        } catch (e: RuntimeException) {
            Log.e("{{APP_NAME}}", "document-start bridge rejected")
            false
        }
    }

    fun prepareBridge(origins: Set<String>, devOrigin: String?) {
        allowedOrigins = origins
        nativeSetDevOrigin(devOrigin ?: "")
        nativeResetBridge()
        nativeAttachBridge()
        nativeInjectBridge()
    }

    fun resolveInvoke(id: String, result: String) {
        if (!identifierOk(id)) {
            Log.e("{{APP_NAME}}", "rejected resolveInvoke with an unsafe id")
            return
        }
        val encoded = android.util.Base64.encodeToString(
            result.toByteArray(Charsets.UTF_8),
            android.util.Base64.NO_WRAP
        )
        webView.post {
            webView.evaluateJavascript(
                "if(window.external&&window.external.onMessage){window.external.onMessage('$id',JSON.parse(atob('$encoded')));}",
                null
            )
        }
    }

    fun emit(event: String, data: String) {
        if (!identifierOk(event)) {
            Log.e("{{APP_NAME}}", "rejected emit with an unsafe event name")
            return
        }
        val encoded = android.util.Base64.encodeToString(
            data.toByteArray(Charsets.UTF_8),
            android.util.Base64.NO_WRAP
        )
        webView.post {
            webView.evaluateJavascript(
                "if(window.external&&window.external.onEvent){window.external.onEvent('$event',JSON.parse(atob('$encoded')));}",
                null
            )
        }
    }

    public companion object {
        private var staticActivity: AppCompatActivity? = null

        @JvmStatic
        public fun getStaticActivity(): AppCompatActivity? = staticActivity
    }

    fun setAppDataRoot(path: String) {
        nativeSetAppDataRoot(path)
    }

    private external fun nativeSetAppDataRoot(path: String)
    private external fun nativeSetDevOrigin(origin: String)
    private external fun nativeResetBridge()
    private external fun nativeAttachBridge()
    private external fun nativeInjectBridge()
    private external fun nativeHandleMessage(sourceOrigin: String, isMainFrame: Boolean, data: String): String?
}
