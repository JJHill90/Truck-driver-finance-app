# Go Taxation Suite — mobile shell (Capacitor)

Second store listing. Native Android wrapper, and an iOS shell, around the
**hosted** web app. Keep the Play load URL on
`https://go-taxation-suite.onrender.com/suite/` until
`https://gotaxationsuite.com/suite/` is live (Render custom domain + DNS).
Official marketing / Privacy / Terms / Support: `https://gotaxationsuite.com/`
— same Express app, not a second site. See [`docs/custom-domain.md`](../docs/custom-domain.md).

Do **not** reuse GoTaxation Hub’s application id (`com.haulagefinance.app`).
This shell is `com.gotaxation.suite`.

Auth, uploads, OCR and ledgers stay on the Suite Render service. Android
is the Play WebView. The iOS shell is described in [`ios/README.md`](ios/README.md).

## Prerequisites

- Node 20+
- Android Studio (Android SDK + a device or emulator)
- iOS builds run on Codemagic (`codemagic.yaml` at the repo root). There is
  no local Xcode requirement. See [`ios/README.md`](ios/README.md). The shell
  adds a document scanner, Face ID unlock, optional BAS reminders, and an
  offline screen. Stripe upgrade buttons are hidden in that app.

## Quick start (Android)

```bash
cd mobile-suite
npm install
npx cap sync android
npx cap open android
```

Always sync **before** **Build → Generate Signed Bundle**. Play does not
corrupt the AAB. The Android shell appends
`GoTaxationSuiteApp/1.0 DriverHubApp/1.0` to the WebView user agent and
exposes `AndroidExportBridge.downloadFile` for in-app exports.

A navy icon that never becomes the login form is the WebView failing to
reach `https://go-taxation-suite.onrender.com/suite/`. Capacitor’s
`server.url` proxies that HTML through Java `HttpURLConnection`, which
often dies on Cloudflare or a sleeping Render instance. This shell now
loads the hosted page in the WebView itself and drops the splash after
700ms. First open after idle can take up to a minute.

The next Play upload is **versionCode 128** (`4.55`) in
`android/version.properties`. minSdk is 24 and compile/target SDK is 37,
matching the live Play upload. Capacitor 7 plugin modules (Camera, App,
Filesystem) stay on AGP 8.7 / Gradle 8.11 so those plugins keep
compiling; HillsPC’s standalone AGP 9 project does not include them.
For the next upload, from `android/` run
`./gradlew bumpVersion clean bundleRelease` so Play sees a higher
`versionCode`. Copy `android/keystore.properties.example` to
`android/keystore.properties` on the signing machine; never commit the
keystore or passwords.

Set `CORS_ALLOW_CAPACITOR=1` on the Suite Render service (Blueprint default)
so session cookies work (`SameSite=None; Secure`).

## Play Store / TestFlight

See [`docs/store-listing.md`](../docs/store-listing.md). Signing keys and
store consoles are not in this repo. The iOS shell sells Pro and Pro+ through
StoreKit. The Android shell sells them through Google Play Billing. Stripe
stays on the website, and both shells still block stripe.com.

## Store / launcher icon

Navy document mark (sky fold). Masters and a regenerate script:

- `store/icon-play-512.png` — Play high-res
- `store/icon-appstore-1024.png` — App Store (opaque)
- `store/feature-graphic-1024x500.png` — Play feature graphic
- `store/screenshots/` — Play 1080×1920 and App Store 1290×2796 phone shots
- `store/icon.svg` — source
- `python3 store/generate-icons.py` — writes icons, feature graphic, iOS AppIcon

## Honest store copy

Record receipts and prepare Australian tax working papers. Not tax advice
and not an official ATO lodgement.
