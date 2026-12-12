package crossweb.plugins.nostr

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class Nip55ActivityResultTest {
    @Test
    fun returnsIdentifierAndSignerPackageForGetPublicKey() {
        val request = Nip55PendingRequest(
            token = "native-token",
            clientId = "client-id",
            type = "get_public_key",
            requestJson = "{}",
        )

        val result = Nip55ActivityResultMapper.map(
            Nip55Response(id = "wrong-id", result = "public-key"),
            request,
            "com.example.crossweb",
        )

        assertEquals(Nip55ActivityResult.RESULT_OK, result.resultCode)
        assertEquals("client-id", result.extras["id"])
        assertEquals("public-key", result.extras["result"])
        assertEquals("com.example.crossweb", result.extras["package"])
        assertFalse(result.extras.containsKey("rejected"))
    }

    @Test
    fun returnsNip55RejectionAndFailureForms() {
        val request = Nip55PendingRequest("native-token", "client-id", "sign_event", "{}")
        val rejected = Nip55ActivityResultMapper.map(
            Nip55Response(id = "client-id", rejected = true),
            request,
            "com.example.crossweb",
        )
        assertEquals(Nip55ActivityResult.RESULT_OK, rejected.resultCode)
        assertEquals(true, rejected.extras["rejected"])
        assertFalse(rejected.extras.containsKey("result"))
        assertFalse(rejected.extras.containsKey("event"))

        val failed = Nip55ActivityResultMapper.map(
            Nip55Response(id = "client-id", result = "partial", error = "authentication failed"),
            request,
            "com.example.crossweb",
        )
        assertEquals(Nip55ActivityResult.RESULT_CANCELED, failed.resultCode)
        assertFalse(failed.extras.containsKey("result"))
        assertFalse(failed.extras.containsKey("event"))
    }

    @Test
    fun signerManifestDeclaresExportedPackageTargetedEntryPoint() {
        val manifest = java.io.File("../../src/plugins/nostr/android/AndroidManifest.xml").readText()
        assertTrue(manifest.contains("""android:exported="true""""))
        assertFalse(manifest.contains("""android:launchMode="singleTop""""))
        assertTrue(manifest.contains("""<action android:name="android.intent.action.VIEW""""))
        assertTrue(manifest.contains("""<data android:scheme="nostrsigner""""))
    }
}
