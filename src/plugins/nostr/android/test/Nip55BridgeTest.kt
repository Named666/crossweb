package crossweb.plugins.nostr

import java.util.concurrent.CompletableFuture
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class Nip55BridgeTest {
    @Test
    fun routesDeferredPostAuthenticationResponseThroughCompletionBridge() {
        val requests = Nip55RequestQueue()
        val request = requests.enqueue(parsed("first", "client-one"))
        var completedRequest: Nip55PendingRequest? = null
        var completedResponse: String? = null
        val bridge = Nip55CompletionBridge(requests) { pending, response ->
            completedRequest = pending
            completedResponse = response
        }
        val deferredAuthentication = CompletableFuture<String>()
        val completion = deferredAuthentication.thenApply {
            bridge.respond(request.token, """{"result":"authenticated operation result"}""")
        }

        assertEquals(request, requests.active())
        assertFalse(completion.getNow(false))
        assertEquals(1, requests.pendingCount())

        deferredAuthentication.complete("authenticated operation result")
        assertTrue(completion.getNow(false))
        assertEquals(request, completedRequest)
        assertEquals("""{"result":"authenticated operation result"}""", completedResponse)
        assertNull(requests.active())
        assertFalse(bridge.respond(request.token, """{"result":"duplicate"}"""))
    }

    @Test
    fun correlatesCompletionAndSerializesConcurrentRequests() {
        val requests = Nip55RequestQueue()
        val first = requests.enqueue(parsed("first", "same-client-id"))
        val second = requests.enqueue(parsed("second", "same-client-id"))

        assertEquals(first, requests.active())
        assertNotEquals(first.clientId, first.token)
        assertEquals(2, requests.pendingCount())
        assertNull(requests.takeCompletion("unknown-token"))
        assertEquals(first, requests.takeCompletion(first.token))
        assertEquals(second, requests.active())
        assertNull(requests.takeCompletion(first.token))
        assertEquals(second, requests.takeCompletion(second.token))
        assertNull(requests.active())
    }

    @Test
    fun givesEachStandardActivityLaunchItsOwnResultContext() {
        val firstActivityRequests = Nip55RequestQueue()
        val secondActivityRequests = Nip55RequestQueue()
        val first = firstActivityRequests.enqueue(parsed("first-token", "caller-one"))
        val second = secondActivityRequests.enqueue(parsed("second-token", "caller-two"))
        val firstResult = Nip55ActivityResultMapper.map(
            Nip55Response(result = "result-one", eventJson = """{"id":"result-one"}"""),
            firstActivityRequests.takeCompletion(first.token)!!,
            "com.example.crossweb",
        )
        val secondResult = Nip55ActivityResultMapper.map(
            Nip55Response(result = "result-two", eventJson = """{"id":"result-two"}"""),
            secondActivityRequests.takeCompletion(second.token)!!,
            "com.example.crossweb",
        )

        assertEquals("caller-one", firstResult.extras["id"])
        assertEquals("result-one", firstResult.extras["result"])
        assertEquals("caller-two", secondResult.extras["id"])
        assertEquals("result-two", secondResult.extras["result"])
    }

    private fun parsed(requestId: String, clientId: String) = Nip55ParsedRequest(
        requestId = requestId,
        clientId = clientId,
        type = "sign_event",
        payload = """{"id":"event"}""",
        fields = emptyMap(),
        isWebRequest = false,
    )
}
