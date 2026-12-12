package {{PACKAGE_NAME}}

import android.os.Bundle
import android.webkit.*
import androidx.appcompat.app.AppCompatActivity
import androidx.webkit.WebViewAssetLoader
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.provider.Settings
import androidx.appcompat.app.AlertDialog

interface WebViewPlugin {
    fun install(activity: AppCompatActivity, view: WebView)
}

open class MainActivity : AppCompatActivity() {

    protected open fun createIpc(view: WebView): Ipc = Ipc(view)

    protected open fun onWebPageFinished() {}

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        // Check if device has secure lock screen
        val keyguardManager = getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
        if (!keyguardManager.isDeviceSecure) {
            AlertDialog.Builder(this)
                .setTitle("Secure Lock Screen Required")
                .setMessage("This app requires a secure lock screen (PIN, pattern, or password) to protect your data. Please set one up.")
                .setPositiveButton("Go to Settings") { _, _ ->
                    startActivity(Intent(Settings.ACTION_SECURITY_SETTINGS))
                }
                .setNegativeButton("Cancel") { _, _ ->
                    finish()
                }
                .setCancelable(false)
                .show()
            return
        }

        val webView: WebView = findViewById(R.id.webview)

        // Important: enables JavaScript (if your HTML needs it)
        webView.settings.javaScriptEnabled = true
        webView.settings.safeBrowsingEnabled = false

        // Disable the HTTP cache while allowing local app settings
        webView.settings.cacheMode = WebSettings.LOAD_NO_CACHE
        webView.settings.databaseEnabled = false
        webView.settings.domStorageEnabled = true
        webView.clearCache(true)
        webView.clearHistory()

        // Set up asset loader for local assets
        val assetLoader = WebViewAssetLoader.Builder()
            .setDomain("appassets.androidplatform.net")
            .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        // Maeckes sure links open inside the WebView instead of external browser
        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                return assetLoader.shouldInterceptRequest(request.url)
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                view?.evaluateJavascript("""
                    var meta = document.createElement('meta');
                    meta.httpEquiv = 'Content-Security-Policy';
                    meta.content = "default-src 'self'; connect-src 'self' wss:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline';";
                    document.head.appendChild(meta);
                """, null)
                onWebPageFinished()
            }
        }

        // Handle JS dialogs
        webView.webChromeClient = object : WebChromeClient() {
            override fun onJsAlert(view: WebView?, url: String?, message: String?, result: JsResult?): Boolean {
                android.app.AlertDialog.Builder(this@MainActivity)
                    .setTitle("Alert")
                    .setMessage(message)
                    .setPositiveButton("OK") { _, _ -> result?.confirm() }
                    .setCancelable(false)
                    .show()
                return true
            }
        }

        // Load native library
        System.loadLibrary("crossweb")

        // Install origin-scoped plugin message handlers before the first navigation.
        val metadata = packageManager.getApplicationInfo(packageName, android.content.pm.PackageManager.GET_META_DATA).metaData
        metadata?.keySet()?.filter { metadata.get(it) == "crossweb.WebViewPlugin" }?.forEach { name ->
            val plugin = Class.forName(name).getDeclaredConstructor().newInstance() as WebViewPlugin
            plugin.install(this, webView)
        }

        // Add JS interface
        val ipc = createIpc(webView)
        ipc.setActivity(this)
        webView.addJavascriptInterface(ipc, "external")

        // Inject JS bridge for events
        webView.evaluateJavascript("""
            window.external.listen = function(callback) {
                window.external.onEvent = callback;
            };
        """, null)

        // Development builds replace this URL with the local Vite server.
        webView.loadUrl("https://appassets.androidplatform.net/index.html")
    }

    // Optional: handle back button to navigate web history
    override fun onBackPressed() {
        val webView: WebView = findViewById(R.id.webview)
        if (webView.canGoBack()) {
            webView.goBack()
        } else {
            super.onBackPressed()
        }
    }
}