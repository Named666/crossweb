package crossweb.plugins.nostr

data class Nip55Response(
    val id: String? = null,
    val result: String? = null,
    val eventJson: String? = null,
    val rejected: Boolean = false,
    val error: String? = null,
)

data class Nip55ActivityResult(
    val resultCode: Int,
    val extras: Map<String, Any>,
) {
    companion object {
        const val RESULT_CANCELED = 0
        const val RESULT_OK = -1
    }
}

object Nip55ActivityResultMapper {
    fun map(
        response: Nip55Response,
        request: Nip55PendingRequest,
        ownPackageName: String,
    ): Nip55ActivityResult {
        if (response.error != null) {
            return Nip55ActivityResult(Nip55ActivityResult.RESULT_CANCELED, emptyMap())
        }
        if (response.rejected) {
            val extras = request.clientId?.let { mapOf("id" to it, "rejected" to true) }
                ?: mapOf("rejected" to true)
            return Nip55ActivityResult(Nip55ActivityResult.RESULT_OK, extras)
        }

        val result = response.result
            ?: return Nip55ActivityResult(Nip55ActivityResult.RESULT_CANCELED, emptyMap())
        if (request.type == "sign_event" && response.eventJson == null) {
            return Nip55ActivityResult(Nip55ActivityResult.RESULT_CANCELED, emptyMap())
        }
        val extras = mutableMapOf<String, Any>("result" to result)
        request.clientId?.let { extras["id"] = it }
        if (request.type == "sign_event" && response.eventJson != null) {
            extras["event"] = response.eventJson
        }
        if (request.type == "get_public_key") extras["package"] = ownPackageName
        return Nip55ActivityResult(Nip55ActivityResult.RESULT_OK, extras)
    }
}
