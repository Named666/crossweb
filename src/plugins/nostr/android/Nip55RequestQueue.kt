package crossweb.plugins.nostr

import java.util.ArrayDeque

data class Nip55PendingRequest(
    val token: String,
    val clientId: String?,
    val type: String,
    val requestJson: String,
    internal var dispatched: Boolean = false,
)

class Nip55RequestQueue {
    private val queued = ArrayDeque<Nip55PendingRequest>()
    private var activeRequest: Nip55PendingRequest? = null

    fun enqueue(request: Nip55ParsedRequest, requestJson: String = ""): Nip55PendingRequest {
        val pending = Nip55PendingRequest(
            token = request.requestId,
            clientId = request.clientId,
            type = request.type,
            requestJson = requestJson,
        )
        if (activeRequest == null) activeRequest = pending else queued.addLast(pending)
        return pending
    }

    fun active(): Nip55PendingRequest? = activeRequest

    fun takeForDispatch(): Nip55PendingRequest? {
        val request = activeRequest ?: return null
        if (request.dispatched) return null
        request.dispatched = true
        return request
    }

    fun takeCompletion(token: String): Nip55PendingRequest? {
        val request = activeRequest ?: return null
        if (request.token != token) return null
        activeRequest = queued.pollFirst()
        return request
    }

    fun pendingCount(): Int = queued.size + if (activeRequest == null) 0 else 1
}

class Nip55CompletionBridge(
    private val requests: Nip55RequestQueue,
    private val complete: (Nip55PendingRequest, String) -> Unit,
) {
    fun respond(token: String, responseJson: String): Boolean {
        val request = requests.takeCompletion(token) ?: return false
        complete(request, responseJson)
        return true
    }
}
