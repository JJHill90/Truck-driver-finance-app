package com.gotaxation.suite;

import android.net.Uri;
import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Keep Suite's hosted origin inside the WebView. Without this, Capacitor
 * treats an off-localhost host as an external intent and either opens Chrome
 * or (when listed in allowNavigation) proxies HTML through HttpURLConnection,
 * which fails against Cloudflare / a sleeping Render instance and leaves a
 * navy splash on screen.
 */
@CapacitorPlugin(name = "SuiteNavigation")
public class SuiteNavigationPlugin extends Plugin {
    static final String HOSTED_HOST = "go-taxation-suite.onrender.com";
    static final String OFFICIAL_HOST = "gotaxationsuite.com";
    static final String OFFICIAL_WWW_HOST = "www.gotaxationsuite.com";

    static boolean isHostedHost(String host) {
        if (host == null || host.isEmpty()) {
            return false;
        }
        return HOSTED_HOST.equalsIgnoreCase(host)
            || OFFICIAL_HOST.equalsIgnoreCase(host)
            || OFFICIAL_WWW_HOST.equalsIgnoreCase(host);
    }

    static boolean isStripeHost(String host) {
        if (host == null || host.isEmpty()) {
            return false;
        }
        String h = host.toLowerCase();
        return "stripe.com".equals(h)
            || h.endsWith(".stripe.com")
            || "stripe.network".equals(h)
            || h.endsWith(".stripe.network");
    }

    static boolean isHostedUrl(String url) {
        if (url == null || url.isEmpty() || "null".equals(url)) {
            return false;
        }
        try {
            return isHostedHost(Uri.parse(url).getHost());
        } catch (Exception ignored) {
            return false;
        }
    }

    @Override
    public Boolean shouldOverrideLoad(Uri url) {
        if (url == null || url.getHost() == null) {
            return null;
        }
        if (isStripeHost(url.getHost())) {
            return true;
        }
        if (isHostedHost(url.getHost())) {
            return false;
        }
        return null;
    }
}
