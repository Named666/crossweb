package crossweb.plugins.nostr

import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import java.util.UUID
import org.json.JSONObject

data class Nip55ParsedRequest(
    val requestId: String,
    val clientId: String?,
    val type: String,
    val payload: String,
    val fields: Map<String, String>,
    val isWebRequest: Boolean,
)

object Nip55IntentParser {
    private val requestFields = setOf(
        "id",
        "current_user",
        "pubkey",
        "permissions",
        "callbackUrl",
        "returnType",
        "compressionType",
        "plainText",
        "encryptedText",
        "appName",
        "kind",
    )
    private val methods = setOf(
        "get_public_key",
        "sign_event",
        "nip04_encrypt",
        "nip04_decrypt",
        "nip44_encrypt",
        "nip44_decrypt",
        "decrypt_zap_event",
    )
    private val intentFields = requestFields + setOf("type", "payload", "pubKey")

    fun isNip55Intent(action: String?, dataUri: String?): Boolean {
        if (action != "android.intent.action.VIEW") return false
        if (dataUri.isNullOrBlank()) return true
        return dataUri.substringBefore(':').equals("nostrsigner", ignoreCase = true)
    }

    fun parseIntent(
        action: String?,
        dataUri: String?,
        extras: Map<String, String>,
    ): Nip55ParsedRequest {
        require(action == "android.intent.action.VIEW") { "NIP-55 requests require ACTION_VIEW" }
        val uri = dataUri?.takeIf { it.isNotBlank() }
        if (uri != null) {
            require(uri.substringBefore(':').equals("nostrsigner", ignoreCase = true)) {
                "NIP-55 Intent data must use the nostrsigner: scheme"
            }
        }
        val unsupportedFields = extras.keys - intentFields
        require(unsupportedFields.isEmpty()) {
            "NIP-55 Intent contains unsupported fields: ${unsupportedFields.joinToString()}"
        }

        val type = extras["type"].orEmpty()
        val fields = extras.filterKeys { it in requestFields }.toMutableMap()
        val aliasPubKey = extras["pubKey"]
        val canonicalPubKey = fields["pubkey"]
        require(aliasPubKey == null || canonicalPubKey == null || aliasPubKey == canonicalPubKey) {
            "NIP-55 request contains conflicting pubkey and pubKey values"
        }
        if (canonicalPubKey == null && aliasPubKey != null) fields["pubkey"] = aliasPubKey

        val rawPayload = uri?.substringAfter(':')?.substringBefore('?')?.substringBefore('#').orEmpty()
        val payload = when {
            rawPayload.isNotEmpty() -> rawPayload
            extras["payload"] != null -> extras.getValue("payload")
            type == "nip04_encrypt" || type == "nip44_encrypt" -> extras["plainText"].orEmpty()
            type == "nip04_decrypt" || type == "nip44_decrypt" -> extras["encryptedText"].orEmpty()
            else -> ""
        }
        validate(type, payload)

        return Nip55ParsedRequest(
            requestId = UUID.randomUUID().toString(),
            clientId = fields["id"],
            type = type,
            payload = payload,
            fields = fields.toMap(),
            isWebRequest = false,
        )
    }

    fun parseWebUri(dataUri: String): Nip55ParsedRequest {
        require(dataUri.substringBefore(':').equals("nostrsigner", ignoreCase = true)) {
            "NIP-55 Web requests require the nostrsigner: scheme"
        }
        val body = dataUri.substringAfter(':')
        val queryStart = body.indexOf('?')
        val encodedPayload = if (queryStart < 0) body else body.substring(0, queryStart)
        val query = if (queryStart < 0) "" else body.substring(queryStart + 1).substringBefore('#')
        val fields = parseWebFields(query)
        val type = fields.remove("type").orEmpty()
        val aliasPubKey = fields.remove("pubKey")
        val canonicalPubKey = fields["pubkey"]
        require(aliasPubKey == null || canonicalPubKey == null || aliasPubKey == canonicalPubKey) {
            "NIP-55 request contains conflicting pubkey and pubKey values"
        }
        if (canonicalPubKey == null && aliasPubKey != null) fields["pubkey"] = aliasPubKey
        val payload = if (encodedPayload.isEmpty()) "" else decodeUriComponent(encodedPayload)
        validate(type, payload)

        return Nip55ParsedRequest(
            requestId = UUID.randomUUID().toString(),
            clientId = fields["id"],
            type = type,
            payload = payload,
            fields = fields.toMap(),
            isWebRequest = true,
        )
    }

    private fun validate(type: String, payload: String) {
        require(type in methods) { "Unsupported or missing NIP-55 request type" }
        when (type) {
            "get_public_key" -> require(payload.isEmpty()) {
                "get_public_key does not accept a payload"
            }
            "sign_event", "decrypt_zap_event" -> {
                require(payload.isNotBlank()) { "$type requires a JSON event payload" }
                require(runCatching { JSONObject(payload) }.isSuccess) {
                    "$type requires a valid JSON object payload"
                }
            }
            else -> require(payload.isNotEmpty()) { "$type requires a text payload" }
        }
    }

    private fun parseWebFields(query: String): MutableMap<String, String> {
        val values = mutableMapOf<String, String>()
        if (query.isEmpty()) return values
        for (pair in query.split('&')) {
            if (pair.isEmpty()) continue
            val separator = pair.indexOf('=')
            val name = decodeQueryComponent(if (separator < 0) pair else pair.substring(0, separator))
            val rawValue = if (separator < 0) "" else pair.substring(separator + 1)
            val value = decodeQueryComponent(rawValue)
            require(name == "type" || name in requestFields || name == "pubKey") {
                "NIP-55 Web request contains unsupported field: $name"
            }
            require(!values.containsKey(name)) {
                "NIP-55 Web request has duplicate $name query parameters"
            }
            values[name] = value
        }
        return values
    }

    private fun decodeQueryComponent(value: String): String =
        URLDecoder.decode(value, StandardCharsets.UTF_8.name())

    private fun decodeUriComponent(value: String): String =
        URLDecoder.decode(value.replace("+", "%2B"), StandardCharsets.UTF_8.name())
}
