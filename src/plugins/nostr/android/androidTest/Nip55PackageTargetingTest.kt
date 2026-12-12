package crossweb.plugins.nostr

import android.content.Intent
import android.net.Uri
import android.content.pm.PackageManager
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class Nip55PackageTargetingTest {
    @Test
    fun packageTargetedFollowUpResolvesAndReachesSignerActivity() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val returnedPackage = context.packageName
        val requestIntent = Intent(Intent.ACTION_VIEW, Uri.parse("nostrsigner:"))
            .setPackage(returnedPackage)
            .putExtra("type", "get_public_key")
            .putExtra("id", "package-follow-up")

        val resolved = context.packageManager.queryIntentActivities(
            requestIntent,
            PackageManager.MATCH_DEFAULT_ONLY,
        )
        val signer = resolved.firstOrNull {
            it.activityInfo.packageName == returnedPackage &&
                it.activityInfo.name == Nip55SignerActivity::class.java.name &&
                it.activityInfo.exported
        }
        assertNotNull("Intent.setPackage must resolve the exported signer", signer)

        requestIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val activity = instrumentation.startActivitySync(requestIntent)
        assertTrue("The targeted request must launch Nip55SignerActivity", activity is Nip55SignerActivity)
        activity.finish()
    }
}
