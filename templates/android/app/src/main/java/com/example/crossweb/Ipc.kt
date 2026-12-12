package {{PACKAGE_NAME}}

import android.webkit.*
import android.util.Log
import kotlin.jvm.JvmStatic
import org.json.JSONObject
import androidx.annotation.Keep

import androidx.appcompat.app.AppCompatActivity

open class Ipc(val webView: WebView) {
    private var activity: AppCompatActivity? = null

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

    @JavascriptInterface
    fun postMessage(message: String?) {
        message?.let { m ->
            val url = webView.url ?: "unknown"
            if (BuildConfig.DEBUG) Log.d("CrosswebIPC", "postMessage")
            this.ipc(url, m)
        }
    }

    // Called from JS with JSON string: {id, cmd, payload}
    @JavascriptInterface
    fun invoke(message: String) {
        try {
            val json = JSONObject(message)
            val id = json.getString("id")
            val cmd = json.getString("cmd")
            val payload = if (json.isNull("payload")) "" else json.optString("payload", json.optJSONObject("payload")?.toString() ?: "")
            
            if (BuildConfig.DEBUG) Log.d("CrosswebIPC", "invoke id=$id cmd=$cmd")
            nativeInvoke(id, cmd, payload)
        } catch (e: Exception) {
            Log.e("CrosswebIPC", "Invoke failed (${e.javaClass.simpleName})")
        }
    }

    @Keep
    fun resolveInvoke(id: String, result: String) {
        if (BuildConfig.DEBUG) {
            val response = runCatching { JSONObject(result) }.getOrNull()
            if (response?.has("error") == true || response?.opt("ok") == false) {
                Log.w("CrosswebIPC", "resolve id=$id failed")
            } else {
                Log.d("CrosswebIPC", "resolve id=$id")
            }
        }
        // Escape for JS string embedding
        val safeId = org.json.JSONObject.quote(id)
        val safeResult = org.json.JSONObject.quote(result)
        webView.post {
            webView.evaluateJavascript(
                "if(window.external&&window.external.onMessage){window.external.onMessage($safeId,JSON.parse($safeResult));}",
                null
            )
        }
    }

    @Keep
    fun emit(event: String, data: String) {
        if (BuildConfig.DEBUG) Log.d("CrosswebIPC", "emit event=$event")
        val safeEvent = event.replace("\\", "\\\\").replace("\"", "\\\"")
        val safeData = data.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n").replace("\r", "\\r")
        webView.post {
            webView.evaluateJavascript(
                "if(window.external&&window.external.onEvent){window.external.onEvent(\"$safeEvent\",JSON.parse(\"$safeData\"));}",
                null
            )
        }
    }

    public companion object {
        private var staticActivity: AppCompatActivity? = null

        @JvmStatic
        public fun getStaticActivity(): AppCompatActivity? = staticActivity
    }

    @Keep
    private external fun ipc(url: String, message: String)
    @Keep
    private external fun nativeInvoke(id: String, cmd: String, payload: String)
}