package cn.onepersonlab.opl.link

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.ViewGroup
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import java.io.ByteArrayInputStream
import java.io.File
import java.util.Locale

class MainActivity : ComponentActivity(), NativeBridgeHostActions {
    private lateinit var webView: WebView
    private lateinit var bridge: NativeBridge
    private lateinit var assetLoader: WebViewAssetLoader
    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null
    private var customTabOpened = false

    private val filePickerLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val callback = fileChooserCallback
        fileChooserCallback = null
        if (callback == null) return@registerForActivityResult
        val uris = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
            ?: result.data?.clipData?.let { clip ->
                Array(clip.itemCount) { idx -> clip.getItemAt(idx).uri }
            }
        callback.onReceiveValue(uris)
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT),
        )

        val vault = LinkVault(this)
        LegacyStorageMigrator.migrateVaultAndPreferences(this, vault)
        Thread {
            LegacyStorageMigrator.sweepLegacyDiskCaches(cacheDir, BuildConfig.VERSION_NAME)
        }.start()
        val authClient = GatewayAuthClient(vault)
        val appUpdater = AppUpdater(this, BuildConfig.VERSION_NAME)
        bridge = NativeBridge(authClient, appUpdater, this)

        assetLoader = WebViewAssetLoader.Builder()
            .setDomain(APP_ASSET_HOST)
            .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.allowFileAccess = false
            settings.allowContentAccess = true
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            overScrollMode = WebView.OVER_SCROLL_NEVER
            setBackgroundColor(Color.TRANSPARENT)

            addJavascriptInterface(bridge, "__OplAndroidHost")
            webViewClient = createWebViewClient()
            webChromeClient = createWebChromeClient()
        }

        val rootContainer = FrameLayout(this).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
            addView(
                webView,
                FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT,
                ),
            )
        }
        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            val bottomInset = maxOf(bars.bottom, ime.bottom)
            view.setPadding(bars.left, bars.top, bars.right, bottomInset)
            WindowInsetsCompat.CONSUMED
        }

        bridge.attach(webView)
        setContentView(rootContainer)
        ViewCompat.requestApplyInsets(rootContainer)

        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    val callback = this
                    webView.evaluateJavascript(
                        "window.__OPL_LINK_HANDLE_BACK__ ? String(Boolean(window.__OPL_LINK_HANDLE_BACK__())) : 'false'",
                    ) { result ->
                        if (result == "\"true\"" || result == "true") return@evaluateJavascript
                        if (webView.canGoBack()) {
                            webView.goBack()
                        } else {
                            callback.isEnabled = false
                            onBackPressedDispatcher.onBackPressed()
                        }
                    }
                }
            },
        )

        intent?.dataString?.takeIf(::isOidcCallback)?.let {
            bridge.onOidcCallback(it)
            intent?.data = null
        }

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState)
        } else {
            webView.loadUrl("https://$APP_ASSET_HOST/")
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val data = intent.dataString
        if (isOidcCallback(data) && data != null) {
            customTabOpened = false
            bridge.onOidcCallback(data)
            intent.data = null
        }
    }

    override fun onResume() {
        super.onResume()
        if (customTabOpened) {
            customTabOpened = false
            bridge.cancelPendingOidcIfUnresolved()
        }
        bridge.emitEvent("app:foreground")
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }

    override fun onDestroy() {
        bridge.destroy()
        webView.destroy()
        super.onDestroy()
    }

    override fun launchOidcCustomTab(authorizeUrl: String) {
        customTabOpened = true
        val tabs = CustomTabsIntent.Builder().setShowTitle(true).build()
        tabs.launchUrl(this, Uri.parse(authorizeUrl))
    }

    override fun openExternalBrowser(url: String) {
        runCatching {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
        }
    }

    override fun shareFile(filename: String, mimeType: String, bytes: ByteArray) {
        val rawBase = filename.substringAfterLast('/').substringAfterLast('\\').trim()
        val safeName = if (rawBase.isBlank() || rawBase == "." || rawBase == "..") "download" else rawBase.take(120)
        val dir = File(cacheDir, "shared-workspace").apply { mkdirs() }
        dir.listFiles()?.forEach { old ->
            if (old.isFile && System.currentTimeMillis() - old.lastModified() > 3_600_000L) {
                old.delete()
            }
        }
        val outFile = File(dir, "${System.currentTimeMillis()}-$safeName")
        outFile.writeBytes(bytes)
        val uri = FileProvider.getUriForFile(this, "$packageName.files", outFile)
        val resolvedMime = mimeType.ifBlank { "*/*" }
        val shareIntent = Intent(Intent.ACTION_SEND).apply {
            type = resolvedMime
            putExtra(Intent.EXTRA_STREAM, uri)
            putExtra(Intent.EXTRA_SUBJECT, safeName)
            clipData = ClipData.newRawUri(safeName, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        startActivity(Intent.createChooser(shareIntent, safeName))
    }

    private fun createWebViewClient(): WebViewClient = object : WebViewClient() {
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            val url = request.url
            if (!url.host.equals(APP_ASSET_HOST, ignoreCase = true)) return null
            val path = url.encodedPath ?: "/"
            if (path == BRIDGE_SCRIPT_PATH || path == "/web$BRIDGE_SCRIPT_PATH") {
                return WebResourceResponse(
                    "application/javascript",
                    "utf-8",
                    ByteArrayInputStream(NativeBridge.bootstrapScript().toByteArray(Charsets.UTF_8)),
                )
            }
            val mappedPath = when {
                path == "/" || path == "/index.html" -> "/web/index.html"
                path.startsWith("/web/") -> path
                else -> "/web$path"
            }
            val mappedUri = url.buildUpon().encodedPath(mappedPath).build()
            val response = assetLoader.shouldInterceptRequest(mappedUri) ?: return null
            val forcedMime = normalizedMimeType(mappedPath)
            if (mappedPath == "/web/index.html") {
                val html = response.data.readBytes().toString(Charsets.UTF_8)
                val injected = html.replaceFirst(
                    "<head>",
                    "<head>\n    <script src=\"$BRIDGE_SCRIPT_PATH\"></script>",
                )
                return WebResourceResponse(
                    "text/html",
                    "utf-8",
                    ByteArrayInputStream(injected.toByteArray(Charsets.UTF_8)),
                )
            }
            if (forcedMime != null && !forcedMime.equals(response.mimeType, ignoreCase = true)) {
                return WebResourceResponse(forcedMime, response.encoding ?: "utf-8", response.data)
            }
            return response
        }

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val url = request.url
            if (url.host.equals(APP_ASSET_HOST, ignoreCase = true)) return false
            val scheme = url.scheme?.lowercase()
            if (scheme == "https" || scheme == "http") {
                openExternalBrowser(url.toString())
                return true
            }
            if (scheme == "rustdesk") {
                runCatching {
                    startActivity(Intent(Intent.ACTION_VIEW, url))
                }
                return true
            }
            return true
        }
    }

    private fun createWebChromeClient(): WebChromeClient = object : WebChromeClient() {
        override fun onShowFileChooser(
            webView: WebView,
            filePathCallback: ValueCallback<Array<Uri>>,
            fileChooserParams: FileChooserParams,
        ): Boolean {
            fileChooserCallback?.onReceiveValue(null)
            fileChooserCallback = filePathCallback
            return runCatching {
                filePickerLauncher.launch(fileChooserParams.createIntent())
                true
            }.getOrElse {
                fileChooserCallback = null
                false
            }
        }
    }

    private fun isOidcCallback(value: String?): Boolean =
        value?.startsWith("opllink://oauth/callback", ignoreCase = true) == true ||
            value?.startsWith("cn.onepersonlab.opl.link://oauth/callback", ignoreCase = true) == true

    private fun normalizedMimeType(path: String): String? {
        val ext = path.substringAfterLast('.', "").lowercase(Locale.ROOT)
        return when (ext) {
            "js", "mjs" -> "application/javascript"
            "css" -> "text/css"
            "html", "htm" -> "text/html"
            "json" -> "application/json"
            "webmanifest" -> "application/manifest+json"
            "svg" -> "image/svg+xml"
            "webp" -> "image/webp"
            "png" -> "image/png"
            "woff2" -> "font/woff2"
            else -> null
        }
    }

    private companion object {
        const val APP_ASSET_HOST = "appassets.androidplatform.net"
        const val BRIDGE_SCRIPT_PATH = "/__opl_native_bridge.js"
    }
}
