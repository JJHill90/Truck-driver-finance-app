# GoTaxation Hub — iOS shell (Capacitor)

App Store / TestFlight shell for **GoTaxation Hub**. Bundle id
`com.gotaxation.godriverhub`. The shell loads
`https://gotaxationhub.com/haulage/` in WKWebView. <!-- pragma: allowlist secret -->
`server.url` is not set.

Android Play stays in [`mobile/`](../mobile/README.md)
(`com.haulagefinance.app`, user-agent `DriverHubApp`). This iOS shell uses
`GoDriverHubApp` so the shared web bridge can tell the two apart.
Go Taxation Suite stays in [`mobile-suite/`](../mobile-suite/README.md).

Official marketing pages are `https://gotaxationhub.com/`. The shell may also
navigate `gotaxationhub.com`, `www.gotaxationhub.com`, `godriverhub.com`,
`www.godriverhub.com`, and the onrender host on `/haulage` paths.
See [`ios/README.md`](ios/README.md) and `codemagic.yaml`
(`driverhub-ios-testflight`).

## Prerequisites

- Node 20+
- iOS builds run on Codemagic. There is no local Xcode requirement.

## On a Mac

```bash
cd mobile-driverhub
npm ci
npx cap sync ios
cd ios/App && pod install
```

Open `ios/App/App.xcworkspace` only if you have Xcode.
