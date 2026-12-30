# GoTaxation Hub — native Android (`com.gotaxation.godriverhub`)

This folder is the published native Kotlin/Compose Play app
(`com.gotaxation.godriverhub`). It is separate from the Capacitor shell in
`mobile/` (`com.haulagefinance.app`). Open **this** directory in Android Studio.

The next Play upload is **versionName 5.17 / versionCode 24**
(`version.properties`) — one above the interim billing-library builds at
23. The WebView loads `https://gotaxationhub.com/haulage/` and sells Pro
through Google Play Billing. Stripe checkout stays blocked.

## Play release from HillsPC

Sign and upload only on the machine that holds the existing
`com.gotaxation.godriverhub` upload keystore. Keep `keystore.properties` and
the `.jks` / `.keystore` file out of git.

1. Copy `keystore.properties.example` to `keystore.properties` and fill in the
   real store path, alias, and passwords.
2. Confirm Play Console’s highest uploaded `versionCode`. The next upload must
   be **strictly greater** than that value (this IAP release is **24**).
3. From this folder, bump then build the signed bundle:

```bat
gradlew bumpVersion clean bundleRelease
```

`bumpVersion` increments `VERSION_CODE` by 1 and the last number of
`VERSION_NAME`. Do not run it for debug builds or Android Studio sync. After
the bump, `versionCode` must still be above the highest Play Console upload.

The signed AAB is written under `app/build/outputs/bundle/release/`. Upload
that file to Play Console. Do not commit `.aab`, `.apk`, `mapping.txt`,
`local.properties`, or `app/release/`.
