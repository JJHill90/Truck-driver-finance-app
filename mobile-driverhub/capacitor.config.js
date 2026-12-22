// Public Render origin for the GoTaxation Hub app. Paths stay on /haulage.
const hostedOrigin = "https://haulage-finance.onrender.com"; // pragma: allowlist secret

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
      hostedOrigin + "/haulage*",
      hostedOrigin + "/api/haulage*",
      "https://godriverhub.com/haulage*",
      "https://godriverhub.com/api/haulage*",
      "https://www.godriverhub.com/haulage*",
      "https://www.godriverhub.com/api/haulage*",
    ],
  },
  ios: {
    contentInset: "automatic",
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
