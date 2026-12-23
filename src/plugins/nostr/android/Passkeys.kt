package crossweb.plugins.nostr

import __PACKAGE__.BuildConfig
import __PACKAGE__.WebViewPlugin
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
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
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

// Trusted sessions are encrypted at rest with an app-only Android Keystore key.
// The key does not require biometric authentication; Trust & Allow is the user's
// explicit authorization for later background signing.
object TrustedSessionProtector {
    private const val KEY_ALIAS = "crossweb.nostr.trusted-session.v1"

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)
                .setUserAuthenticationRequired(false)
                .build(),
        )
        return generator.generateKey()
    }

    @Synchronized
    fun protect(publicKey: String, secret: ByteArray): ByteArray {
        require(publicKey.matches(Regex("^[0-9a-f]{64}$")) && secret.size == 32) {
            "Invalid trusted session data"
        }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        cipher.updateAAD("crossweb.nostr.trusted-session.v1:$publicKey".toByteArray(Charsets.UTF_8))
        return cipher.iv + cipher.doFinal(secret)
    }

    @Synchronized
    fun unprotect(publicKey: String, protected: ByteArray): ByteArray {
        require(publicKey.matches(Regex("^[0-9a-f]{64}$")) && protected.size == 60) {
            "Invalid protected signing session"
        }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, protected, 0, 12))
        cipher.updateAAD("crossweb.nostr.trusted-session.v1:$publicKey".toByteArray(Charsets.UTF_8))
        return cipher.doFinal(protected, 12, protected.size - 12)
    }
}

// Shared by signer activities in this app process. The secret stays only in
// mutable memory and is returned solely to an allowed, main-frame WebView.
object SignerSessionCache {
    private var publicKeyHex: String = ""
    private var privateKey: ByteArray? = null

    @Synchronized
    fun store(publicKey: String, secret: ByteArray) {
        require(publicKey.matches(Regex("^[0-9a-f]{64}$"))) { "Invalid session identity" }
        require(secret.size == 32) { "Invalid session key" }
        clear()
        publicKeyHex = publicKey
        privateKey = secret.copyOf()
    }

    @Synchronized
    fun load(publicKey: String): ByteArray? {
        if (publicKey != publicKeyHex) return null
        return privateKey?.copyOf()
    }

    @Synchronized
    fun clear() {
        privateKey?.fill(0)
        privateKey = null
        publicKeyHex = ""
    }
}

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
            when (request.optString("operation")) {
                "cache-session" -> {
                    try {
                        val secret = Base64.decode(
                            request.getString("secret"),
                            Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP,
                        )
                        try {
                            SignerSessionCache.store(request.getString("publicKeyHex"), secret)
                        } finally {
                            secret.fill(0)
                        }
                    } catch (error: Exception) {
                        result.put("error", error.message ?: "Unable to cache the signing session")
                    }
                    reply.postMessage(result.toString())
                    return@addWebMessageListener
                }
                "load-session" -> {
                    val secret = SignerSessionCache.load(request.optString("publicKeyHex"))
                    if (secret != null) {
                        result.put("secret", Base64.encodeToString(
                            secret,
                            Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP,
                        ))
                        secret.fill(0)
                    }
                    reply.postMessage(result.toString())
                    return@addWebMessageListener
                }
                "clear-session" -> {
                    SignerSessionCache.clear()
                    reply.postMessage(result.toString())
                    return@addWebMessageListener
                }
                "protect-session" -> {
                    try {
                        val secret = Base64.decode(
                            request.getString("secret"),
                            Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP,
                        )
                        try {
                            val protected = TrustedSessionProtector.protect(request.getString("publicKeyHex"), secret)
                            try {
                                result.put("protectedSecret", Base64.encodeToString(
                                    protected,
                                    Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP,
                                ))
                            } finally {
                                protected.fill(0)
                            }
                        } finally {
                            secret.fill(0)
                        }
                    } catch (error: Exception) {
                        result.put("error", error.message ?: "Unable to protect the trusted signing session")
                    }
                    reply.postMessage(result.toString())
                    return@addWebMessageListener
                }
                "unprotect-session" -> {
                    try {
                        val protected = Base64.decode(
                            request.getString("protectedSecret"),
                            Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP,
                        )
                        try {
                            val secret = TrustedSessionProtector.unprotect(request.getString("publicKeyHex"), protected)
                            try {
                                result.put("secret", Base64.encodeToString(
                                    secret,
                                    Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP,
                                ))
                            } finally {
                                secret.fill(0)
                            }
                        } finally {
                            protected.fill(0)
                        }
                    } catch (error: Exception) {
                        result.put("error", error.message ?: "Unable to restore the trusted signing session")
                    }
                    reply.postMessage(result.toString())
                    return@addWebMessageListener
                }
            }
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
