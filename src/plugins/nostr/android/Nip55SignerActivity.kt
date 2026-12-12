package crossweb.plugins.nostr

import __PACKAGE__.MainActivity
import __PACKAGE__.Ipc
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.widget.Toast
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.zip.GZIPOutputStream

class Nip55SignerActivity : MainActivity() {
    private val nostrSignerRequests = Nip55RequestQueue()
    private val nostrSignerCompletionBridge = Nip55CompletionBridge(nostrSignerRequests) { pending, response ->
        handleNostrSignerResponse(pending, response)
    }
    private var webView: WebView? = null

    private var pageReady = false

    override fun createIpc(view: WebView): Ipc {
        webView = view
        queueNostrSignerIntent(intent)
        return SignerIpc(view)
    }

    private inner class SignerIpc(view: WebView) : Ipc(view) {
        @JavascriptInterface
        fun respondNostrSignerRequest(requestId: String, response: String) {
            completeNostrSignerRequest(requestId, response)
        }
    }

    override fun onWebPageFinished() {
        pageReady = true
        dispatchPendingNostrSignerRequest()
    }

    private fun queueNostrSignerIntent(source: Intent?) {
        val uriGrants = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
            Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
        if (source == null || (source.flags and uriGrants) != 0 || source.clipData != null ||
            !Nip55IntentParser.isNip55Intent(source.action, source.data?.toString())) {
            setResult(RESULT_CANCELED)
            finish()
            return
        }

        try {
            val extras = source.extras?.keySet()?.mapNotNull { key ->
                source.extras?.get(key)?.let { value ->
                    if (value is String) key to value else null
                }
            }?.toMap().orEmpty()
            val parsed = Nip55IntentParser.parseIntent(source.action, source.data?.toString(), extras)
            val request = JSONObject()
                .put("requestId", parsed.requestId)
                .put("type", parsed.type)
                .put("payload", parsed.payload)
                .put("isWebRequest", parsed.isWebRequest)
            parsed.fields.forEach { (name, value) -> request.put(name, value) }
            val caller = callingPackage ?: "Unidentified caller"
            android.app.AlertDialog.Builder(this)
                .setTitle("Allow signer request?")
                .setMessage("$caller is requesting ${parsed.type}.")
                .setPositiveButton("Continue") { _, _ ->
                    nostrSignerRequests.enqueue(parsed, request.toString())
                    dispatchPendingNostrSignerRequest()
                }
                .setNegativeButton("Deny") { _, _ -> finish() }
                .setOnCancelListener { finish() }
                .show()
        } catch (error: Exception) {
            Toast.makeText(this, error.message ?: "Invalid NIP-55 request", Toast.LENGTH_LONG).show()
            if (nostrSignerRequests.active() == null) {
                setResult(RESULT_CANCELED)
                finish()
            }
        }
    }

    private fun dispatchPendingNostrSignerRequest() {
        if (!pageReady) return
        val webView = webView ?: return
        val pending = nostrSignerRequests.takeForDispatch() ?: return
        val quotedRequest = JSONObject.quote(pending.requestJson)
        webView.post {
            webView.evaluateJavascript(
                "window.dispatchEvent(new CustomEvent('crossweb-nostr-signer-request',{detail:JSON.parse($quotedRequest)}));",
                null,
            )
        }
    }

    private fun completeNostrSignerRequest(requestId: String, responseJson: String) {
        runOnUiThread {
            nostrSignerCompletionBridge.respond(requestId, responseJson)
        }
    }

    private fun handleNostrSignerResponse(pending: Nip55PendingRequest, responseJson: String) {
        val request = JSONObject(pending.requestJson)
        try {
            val response = JSONObject(responseJson)
            val callbackUrl = response.optString("callbackUrl", request.optString("callbackUrl"))
            if (callbackUrl.isNotEmpty()) {
                val callback = Uri.parse(callbackUrl)
                if (callback.scheme != "https") {
                    throw IllegalArgumentException("NIP-55 callback URLs must use HTTPS")
                }
                val returnValue = nip55ReturnValue(response, request)
                startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("$callbackUrl${Uri.encode(returnValue)}")))
                finish()
                return
            }

            val isWebRequest = request.optBoolean("isWebRequest")
            if (isWebRequest) {
                if (response.has("error") || response.optBoolean("rejected")) {
                    Toast.makeText(this, "NIP-55 request was not completed", Toast.LENGTH_LONG).show()
                    setResult(RESULT_CANCELED)
                    finish()
                    return
                }
                val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                clipboard.setPrimaryClip(ClipData.newPlainText("Nostr signer result", nip55ReturnValue(response, request)))
                Toast.makeText(this, "NIP-55 result copied to clipboard", Toast.LENGTH_LONG).show()
                finish()
                return
            }

            val result = Nip55ActivityResultMapper.map(
                response = Nip55Response(
                    id = response.optString("id").takeIf { it.isNotEmpty() },
                    result = response.optString("result").takeIf { response.has("result") },
                    eventJson = response.optJSONObject("event")?.toString(),
                    rejected = response.optBoolean("rejected"),
                    error = response.optString("error").takeIf { response.has("error") },
                ),
                request = pending,
                ownPackageName = packageName,
            )
            if (result.resultCode != RESULT_OK && response.has("error")) {
                Toast.makeText(this, response.optString("error"), Toast.LENGTH_LONG).show()
            }
            val resultIntent = Intent()
            result.extras.forEach { (name, value) ->
                when (value) {
                    is String -> resultIntent.putExtra(name, value)
                    is Boolean -> resultIntent.putExtra(name, value)
                }
            }
            setResult(result.resultCode, resultIntent)
            if (nostrSignerRequests.active() == null) finish() else dispatchPendingNostrSignerRequest()
        } catch (error: Exception) {
            Toast.makeText(this, error.message ?: "NIP-55 request failed", Toast.LENGTH_LONG).show()
            setResult(RESULT_CANCELED)
            if (nostrSignerRequests.active() == null) finish() else dispatchPendingNostrSignerRequest()
        }
    }

    private fun nip55ReturnValue(response: JSONObject, request: JSONObject?): String {
        if (response.optString("returnType") != "event") return response.getString("result")
        val event = response.optJSONObject("event")
            ?: throw IllegalArgumentException("No signed event is available")
        val eventJson = event.toString()
        return when (request?.optString("compressionType") ?: "none") {
            "none" -> eventJson
            "gzip" -> {
                val output = ByteArrayOutputStream()
                GZIPOutputStream(output).use { it.write(eventJson.toByteArray(Charsets.UTF_8)) }
                "Signer1" + android.util.Base64.encodeToString(output.toByteArray(), android.util.Base64.NO_WRAP)
            }
            else -> throw IllegalArgumentException("Unsupported NIP-55 compression type")
        }
    }

}
