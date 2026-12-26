// Capacitor 7 iOS matches allowNavigation against the URL host only.
// Full https://…/path strings never match, and unmatched top-level loads
// open in Safari instead of staying in WKWebView.

/** @type {import('@capacitor/cli').CapacitorConfig} */
const config = {
  appId: "com.gotaxation.godriverhub",
  appName: "GoTaxation Hub",
  webDir: "www",
  server: {
    cleartext: false,
    androidScheme: "https",
    errorPath: "index.html",
    allowNavigation: [
      "gotaxationhub.com",
      "www.gotaxationhub.com",
      "godriverhub.com",
      "www.godriverhub.com",
      "haulage-finance.onrender.com",
    ],
  },
  ios: {
    // CSS env(safe-area-inset-*) owns the notch / status-bar inset.
    contentInset: "never",
    backgroundColor: "#0b1f33",
    preferredContentMode: "mobile",
    appendUserAgent: "GoDriverHubApp",
    deploymentTarget: "15.0",
  },
  plugins: {
    SplashScreen: {
      launchAutoHide: true,
      backgroundColor: "#0b1f33",
    },
    Camera: {
      saveToGallery: false,
    },
  },
};

module.exports = config;
