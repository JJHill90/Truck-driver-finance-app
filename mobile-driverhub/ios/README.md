# GoTaxation Hub — iOS shell

Capacitor iOS app for **GoTaxation Hub**. Bundle id `com.gotaxation.godriverhub`.
The shell loads `https://gotaxationhub.com/haulage/` in WKWebView. <!-- pragma: allowlist secret -->
`server.url` is not set, same as the Android shell in `mobile/`.

This folder is the GoTaxation Hub iOS project. It was copied from the Suite iOS
shell (`mobile-suite/`) with a different bundle id, hosted URL (`/haulage`
instead of `/suite`), user-agent token (`GoDriverHubApp`, not the Android
`DriverHubApp`), and Codemagic workflow. The native Swift files do not
contain certificates or API keys.

## What the shell adds

- VisionKit document scanner, with a 1080p camera fallback. The JPEG is passed
  to the existing receipt or income upload. The long edge is capped at 1920.
- Optional BAS and tax-deadline push registration. The device token is stored
  by `POST /api/haulage/push/devices` with bundle id `com.gotaxation.godriverhub`.
  Sending pushes needs an APNs key on the server, which is not in this repo.
- Face ID / Touch ID unlock of the app. The session cookie is not copied into
  the Keychain (`com.gotaxation.godriverhub.shell`), and sign-out still goes
  through the existing logout request.
- A native offline screen when the network is down or the page fails to load.
- StoreKit 2 sells Pro monthly and yearly. Restore Purchases and Apple’s
  manage-subscriptions sheet are available. Stripe Checkout stays blocked.

## Build

There is no local Xcode on the usual development machine. Codemagic builds
the IPA from `codemagic.yaml` at the repository root
(`driverhub-ios-testflight`).

On a Mac, after `npm ci` in `mobile-driverhub`:

```bash
npx cap sync ios
cd ios/App && pod install
```

Open `ios/App/App.xcworkspace` only if you have Xcode.

iOS 27 will not launch an app that still uses the AppDelegate window
lifecycle. `SceneDelegate.swift` creates the bridge from the window scene,
and `Info.plist` includes `UIApplicationSceneManifest`. Codemagic also
checks that the IPA contains `public/index.html`, `capacitor.config.json`,
and Capacitor frameworks before the artifact is kept.
