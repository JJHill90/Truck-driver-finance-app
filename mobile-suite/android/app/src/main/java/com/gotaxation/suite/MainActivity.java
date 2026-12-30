package com.gotaxation.suite;

import android.app.DownloadManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.core.content.FileProvider;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;
import java.io.File;
import java.io.FileOutputStream;

public class MainActivity extends BridgeActivity {
    static final String SUITE_URL = "https://go-taxation-suite.onrender.com/suite/";
    static final String NATIVE_UA_SUFFIX = "GoTaxationSuiteApp/1.0 DriverHubApp/1.0";
    private boolean liveCacheCleared;
    private boolean nativeWebViewReady;
    private PlayBillingManager playBilling;

    public static class ExportDownloadBridge {
        private final Context context;

        public ExportDownloadBridge(Context context) {
            this.context = context;
        }

        @JavascriptInterface
        public void downloadFile(String base64Data, String filename, String mimeType) {
            try {
                byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
                File exportsDir = new File(context.getCacheDir(), "exports");
                if (!exportsDir.exists()) {
                    exportsDir.mkdirs();
                }
                File file = new File(exportsDir, filename);
                FileOutputStream fos = new FileOutputStream(file);
                fos.write(bytes);
                fos.close();

                Uri uri = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", file);
                Intent intent = new Intent(Intent.ACTION_VIEW);
                intent.setDataAndType(uri, mimeType);
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);

                Intent chooser = Intent.createChooser(intent, "Open file");
                chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(chooser);
            } catch (Exception e) {
                // Keep the WebView alive if a share/open fails.
            }
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        SplashScreen splash = SplashScreen.installSplashScreen(this);
        final boolean[] keepSplash = {true};
        splash.setKeepOnScreenCondition(() -> keepSplash[0]);
        registerPlugin(SuiteNavigationPlugin.class);
        super.onCreate(savedInstanceState);
        playBilling = new PlayBillingManager(this, this::webView);
        playBilling.start();

        Handler handler = new Handler(Looper.getMainLooper());
        handler.postDelayed(() -> keepSplash[0] = false, 700);
        handler.postDelayed(this::openHostedSuite, 350);
        handler.postDelayed(this::openHostedSuiteIfStillLocal, 4000);
    }

    private void openHostedSuite() {
        WebView webView = webView();
        if (webView == null) {
            new Handler(Looper.getMainLooper()).postDelayed(this::openHostedSuite, 250);
            return;
        }
        webView.post(() -> {
            prepareNativeWebView(webView);
            webView.loadUrl(SUITE_URL);
        });
    }

    private void openHostedSuiteIfStillLocal() {
        WebView webView = webView();
        if (webView == null) {
            return;
        }
        String url = String.valueOf(webView.getUrl());
        if (!SuiteNavigationPlugin.isHostedUrl(url)) {
            webView.post(() -> {
                prepareNativeWebView(webView);
                webView.loadUrl(SUITE_URL);
            });
        }
    }

    /** Play WebView setup: export bridge, native UA, then GitHub cache-bust. */
    private void prepareNativeWebView(WebView webView) {
        WebSettings settings = webView.getSettings();
        settings.setLoadWithOverviewMode(false);
        settings.setUseWideViewPort(false);
        settings.setSupportZoom(true);
        settings.setBuiltInZoomControls(true);
        settings.setDisplayZoomControls(false);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);

        String ua = settings.getUserAgentString();
        if (ua != null && !ua.contains("GoTaxationSuiteApp")) {
            settings.setUserAgentString(ua + " " + NATIVE_UA_SUFFIX);
        }

        if (!nativeWebViewReady) {
            webView.addJavascriptInterface(new ExportDownloadBridge(this), "AndroidExportBridge");
            if (playBilling != null) {
                webView.addJavascriptInterface(playBilling.new JsBridge(), "GoTaxPlayBillingNative");
            }
            webView.setDownloadListener((url, userAgent, contentDisposition, mimetype, contentLength) -> {
                try {
                    DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
                    request.setMimeType(mimetype);
                    String cookies = CookieManager.getInstance().getCookie(url);
                    if (cookies != null) {
                        request.addRequestHeader("Cookie", cookies);
                    }
                    request.allowScanningByMediaScanner();
                    request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                    request.setDestinationInExternalPublicDir(
                        Environment.DIRECTORY_DOWNLOADS,
                        URLUtil.guessFileName(url, contentDisposition, mimetype)
                    );
                    DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
                    if (dm != null) {
                        dm.enqueue(request);
                    }
                } catch (Exception e) {
                    // Keep the WebView alive if DownloadManager rejects the URL.
                }
            });
            nativeWebViewReady = true;
        }

        useLiveServer(webView);
    }

    /** Drop a cached shell so receipt extraction matches the live Render app. */
    private void useLiveServer(WebView webView) {
        webView.getSettings().setCacheMode(WebSettings.LOAD_NO_CACHE);
        if (!liveCacheCleared) {
            webView.clearCache(true);
            liveCacheCleared = true;
        }
    }

    private WebView webView() {
        if (getBridge() == null) {
            return null;
        }
        return getBridge().getWebView();
    }
}
