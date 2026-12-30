package com.gotaxation.godriverhub

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Bundle
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.gotaxation.godriverhub.ui.theme.GoDriverHubTheme

class MainActivity : ComponentActivity() {
    private var billing: PlayBillingManager? = null
    private var webViewRef: WebView? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        billing = PlayBillingManager(this) { webViewRef }
        billing?.start()
        enableEdgeToEdge()
        setContent {
            GoDriverHubTheme {
                DriverHubApp(
                    billing = billing,
                    onWebView = { webViewRef = it }
                )
            }
        }
    }
}

internal fun isStripePurchaseUrl(url: String?): Boolean {
    if (url.isNullOrBlank()) return false
    val host = Uri.parse(url).host?.lowercase() ?: return false
    return host == "stripe.com" || host.endsWith(".stripe.com") ||
        host == "stripe.network" || host.endsWith(".stripe.network")
}

internal fun isPlaySubscriptionsUrl(url: String?): Boolean {
    if (url.isNullOrBlank()) return false
    val uri = Uri.parse(url)
    val host = uri.host?.lowercase() ?: return false
    return host == "play.google.com" && (uri.path ?: "").startsWith("/store/account/subscriptions")
}

@Composable
fun DriverHubApp(
    billing: PlayBillingManager? = null,
    onWebView: (WebView) -> Unit = {},
) {
    var isLoading by remember { mutableStateOf(true) }
    var loadError by remember { mutableStateOf<String?>(null) }
    var webViewInstance by remember { mutableStateOf<WebView?>(null) }

    Box(modifier = Modifier.fillMaxSize()) {
        DriverHubWebView(
            url = "https://gotaxationhub.com/haulage/",
            billing = billing,
            modifier = Modifier.fillMaxSize(),
            onCreated = {
                webViewInstance = it
                onWebView(it)
            },
            onPageStarted = { isLoading = true; loadError = null },
            onPageFinished = { isLoading = false },
            onError = { err -> loadError = err; isLoading = false }
        )

        if (isLoading) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(MaterialTheme.colorScheme.background.copy(alpha = 0.95f)),
                contentAlignment = Alignment.Center
            ) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    modifier = Modifier.padding(24.dp)
                ) {
                    CircularProgressIndicator(color = MaterialTheme.colorScheme.primary)
                    Spacer(modifier = Modifier.padding(12.dp))
                    Text(
                        text = "Connecting to GoTaxation Hub...\n(Waking up secure server)",
                        color = MaterialTheme.colorScheme.onBackground,
                        style = MaterialTheme.typography.bodyMedium,
                        textAlign = TextAlign.Center
                    )
                }
            }
        }

        loadError?.let { error ->
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(MaterialTheme.colorScheme.background),
                contentAlignment = Alignment.Center
            ) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    modifier = Modifier.padding(24.dp)
                ) {
                    Text(
                        text = "Connection Notice",
                        style = MaterialTheme.typography.titleLarge,
                        color = MaterialTheme.colorScheme.error
                    )
                    Spacer(modifier = Modifier.padding(8.dp))
                    Text(
                        text = "Unable to connect to server ($error).\nPlease check your internet connection and tap retry.",
                        style = MaterialTheme.typography.bodyMedium,
                        textAlign = TextAlign.Center
                    )
                    Spacer(modifier = Modifier.padding(16.dp))
                    Button(onClick = {
                        loadError = null
                        isLoading = true
                        webViewInstance?.reload()
                    }) {
                        Text("Retry")
                    }
                }
            }
        }
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun DriverHubWebView(
    url: String,
    billing: PlayBillingManager?,
    modifier: Modifier = Modifier,
    onCreated: (WebView) -> Unit = {},
    onPageStarted: () -> Unit = {},
    onPageFinished: () -> Unit = {},
    onError: (String) -> Unit = {}
) {
    AndroidView(
        modifier = modifier,
        factory = { context ->
            WebView(context).apply {
                onCreated(this)
                webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                        val target = request?.url?.toString()
                        if (isStripePurchaseUrl(target)) return true
                        if (isPlaySubscriptionsUrl(target)) {
                            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(target)))
                            return true
                        }
                        return false
                    }

                    override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                        super.onPageStarted(view, url, favicon)
                        onPageStarted()
                    }

                    override fun onPageFinished(view: WebView?, url: String?) {
                        super.onPageFinished(view, url)
                        onPageFinished()
                    }

                    override fun onReceivedError(
                        view: WebView?,
                        request: WebResourceRequest?,
                        error: WebResourceError?
                    ) {
                        super.onReceivedError(view, request, error)
                        if (request?.isForMainFrame == true) {
                            onError(error?.description?.toString() ?: "Network error")
                        }
                    }
                }
                settings.apply {
                    javaScriptEnabled = true
                    domStorageEnabled = true
                    setSupportZoom(true)
                    builtInZoomControls = true
                    displayZoomControls = false
                    useWideViewPort = true
                    loadWithOverviewMode = true
                    cacheMode = WebSettings.LOAD_DEFAULT
                    val ua = userAgentString ?: ""
                    if (!ua.contains("DriverHubApp")) {
                        userAgentString = "$ua DriverHubApp"
                    }
                }
                if (billing != null) {
                    addJavascriptInterface(billing.JsBridge(), "GoTaxPlayBillingNative")
                }
                loadUrl(url)
            }
        },
        update = { webView ->
            onCreated(webView)
        }
    )
}

@Preview(showBackground = true)
@Composable
fun DriverHubAppPreview() {
    GoDriverHubTheme {
        DriverHubApp()
    }
}
