package crossweb.plugins.nostr

import __PACKAGE__.BuildConfig
import __PACKAGE__.WebViewPlugin
import android.os.Build
import android.webkit.WebView
import androidx.annotation.Keep
import androidx.appcompat.app.AppCompatActivity
import androidx.credentials.CreatePublicKeyCredentialRequest
import androidx.credentials.CreatePublicKeyCredentialResponse
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PublicKeyCredential
import androidx.credentials.exceptions.CreateCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.NoCredentialException
import androidx.lifecycle.lifecycleScope
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import org.json.JSONObject

// The provider validates the RP against the APK's signing certificate. Never
// override the caller origin or expose the PRF to a cross-origin frame.
@Keep
class Passkeys : WebViewPlugin {
    override fun install(activity: AppCompatActivity, view: WebView) {
        if (Build.VERSION.SDK_INT < 28 ||
            !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return

        val origins = mutableSetOf("https://appassets.androidplatform.net")
        if (BuildConfig.DEBUG) origins.add("http://localhost:5173")
        val manager = CredentialManager.create(activity)
        var busy = false
        WebViewCompat.addWebMessageListener(view, "signerPasskeys", origins) { _, message, _, mainFrame, reply ->
            if (!mainFrame) return@addWebMessageListener
            val request = runCatching { JSONObject(message.data ?: "") }.getOrNull()
                ?: return@addWebMessageListener
            val result = JSONObject().put("id", request.optString("id"))
            if (busy) {
                reply.postMessage(result.put("error", "A passkey request is in progress").toString())
                return@addWebMessageListener
            }
            busy = true
            activity.lifecycleScope.launch {
                try {
                    val options = request.getJSONObject("publicKey").toString()
                    val response = when (request.getString("operation")) {
                        "create" -> {
                            val registration = manager.createCredential(activity, CreatePublicKeyCredentialRequest(options))
                            (registration as CreatePublicKeyCredentialResponse).registrationResponseJson
                        }
                        "get" -> {
                            val query = GetCredentialRequest(listOf(GetPublicKeyCredentialOption(options)))
                            val credential = manager.getCredential(activity, query).credential
                            (credential as PublicKeyCredential).authenticationResponseJson
                        }
                        else -> error("Invalid ceremony")
                    }
                    result.put("credential", JSONObject(response))
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Exception) {
                    result.put("error", when (error) {
                        is CreateCredentialCancellationException, is GetCredentialCancellationException ->
                            "Passkey request cancelled"
                        is NoCredentialException -> "No matching passkey was found"
                        else -> "Credential Manager failed. Check passkey support and Digital Asset Links for this app."
                    })
                } finally {
                    busy = false
                }
                if (!activity.isFinishing && !activity.isDestroyed) reply.postMessage(result.toString())
            }
        }
    }
}
