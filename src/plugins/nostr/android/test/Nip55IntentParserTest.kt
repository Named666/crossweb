package crossweb.plugins.nostr

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class Nip55IntentParserTest {
    @Test
    fun normalizesUriAndIntentExtraRequests() {
        val rawPayload = """{"content":"literal%2Fvalue"}"""
        val intentRequest = Nip55IntentParser.parseIntent(
            action = "android.intent.action.VIEW",
            dataUri = "nostrsigner:$rawPayload?type=ignored",
            extras = mapOf(
                "type" to "sign_event",
                "id" to "intent-id",
                "payload" to "extra-payload",
                "permissions" to """[{"type":"sign_event","kind":1}]""",
            ),
        )
        assertEquals("intent-id", intentRequest.clientId)
        assertEquals("sign_event", intentRequest.type)
        assertEquals(rawPayload, intentRequest.payload)
        assertEquals("""[{"type":"sign_event","kind":1}]""", intentRequest.fields["permissions"])
        assertFalse(intentRequest.isWebRequest)

        val encodedWebRequest = Nip55IntentParser.parseWebUri(
            dataUri = "nostrsigner:%7B%22content%22%3A%22literal%252Fvalue%22%7D" +
                "?type=sign_event&id=web-id&current_user=abc&returnType=event",
        )
        assertEquals("""{"content":"literal%2Fvalue"}""", encodedWebRequest.payload)
        assertEquals("web-id", encodedWebRequest.clientId)
        assertEquals("abc", encodedWebRequest.fields["current_user"])
        assertEquals("event", encodedWebRequest.fields["returnType"])
        assertTrue(encodedWebRequest.isWebRequest)

        val extrasOnly = Nip55IntentParser.parseIntent(
            action = "android.intent.action.VIEW",
            dataUri = "nostrsigner:",
            extras = mapOf(
                "type" to "nip04_encrypt",
                "id" to "extra-id",
                "payload" to "preferred",
                "plainText" to "alias",
            ),
        )
        assertEquals("preferred", extrasOnly.payload)
        assertEquals("extra-id", extrasOnly.clientId)

        val textAlias = Nip55IntentParser.parseIntent(
            action = "android.intent.action.VIEW",
            dataUri = null,
            extras = mapOf("type" to "nip44_decrypt", "encryptedText" to "ciphertext"),
        )
        assertEquals("ciphertext", textAlias.payload)
    }

    @Test
    fun routesExtrasOnlyIntentAndDoesNotInterpretIntentQueryAsWebFields() {
        assertTrue(Nip55IntentParser.isNip55Intent("android.intent.action.VIEW", null))
        val extrasOnly = Nip55IntentParser.parseIntent(
            action = "android.intent.action.VIEW",
            dataUri = null,
            extras = mapOf("type" to "get_public_key", "id" to "extras-only"),
        )
        assertEquals("get_public_key", extrasOnly.type)
        assertEquals("extras-only", extrasOnly.clientId)
        assertFalse(extrasOnly.isWebRequest)

        assertTrue(runCatching {
            Nip55IntentParser.parseIntent(
                action = "android.intent.action.VIEW",
                dataUri = "nostrsigner:%7B%7D?type=sign_event&id=from-query",
                extras = emptyMap(),
            )
        }.isFailure)
    }

    @Test
    fun rejectsMissingTypeUnsupportedFieldsAndMalformedRequestsBeforeSignerInvocation() {
        var signerInvocations = 0
        val invalidRequests = listOf(
            mapOf("payload" to """{"id":"event"}"""),
            mapOf("type" to "unsupported_method"),
            mapOf("type" to "sign_event", "unknownField" to "unsupported"),
            mapOf("type" to "sign_event", "payload" to """{"id":"""),
        )
        invalidRequests.forEach { extras ->
            val parsed = runCatching {
                Nip55IntentParser.parseIntent(
                    action = "android.intent.action.VIEW",
                    dataUri = null,
                    extras = extras,
                )
            }
            if (parsed.isSuccess) signerInvocations++
            assertTrue("Expected invalid request to be rejected: $extras", parsed.isFailure)
        }
        assertEquals(0, signerInvocations)
    }

    @Test
    fun rejectsDuplicateAndConflictingWebFields() {
        assertTrue(runCatching {
            Nip55IntentParser.parseWebUri(
                dataUri = "nostrsigner:payload?type=sign_event&type=get_public_key",
            )
        }.isFailure)

        assertTrue(runCatching {
            Nip55IntentParser.parseWebUri(
                dataUri = "nostrsigner:payload?type=nip04_encrypt&pubkey=one&pubKey=two",
            )
        }.isFailure)
    }
}
