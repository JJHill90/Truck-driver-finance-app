const fs = require("fs");
const path = require("path");

const root = __dirname;
const shell = fs.readFileSync(path.join(root, "public/ios-suite-shell.js"), "utf8");
const enhancements = fs.readFileSync(path.join(root, "public/enhancements.js"), "utf8");
const suiteHtml = fs.readFileSync(path.join(root, "public/suite/index.html"), "utf8");
const hubHtml = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
const plugin = fs.readFileSync(
  path.join(root, "mobile-suite/ios/App/App/SuiteShellPlugin.swift"),
  "utf8"
);
const bridge = fs.readFileSync(
  path.join(root, "mobile-suite/ios/App/App/SuiteBridgeViewController.swift"),
  "utf8"
);
const info = fs.readFileSync(path.join(root, "mobile-suite/ios/App/App/Info.plist"), "utf8");
const privacy = fs.readFileSync(
  path.join(root, "mobile-suite/ios/App/App/PrivacyInfo.xcprivacy"),
  "utf8"
);
const entitlements = fs.readFileSync(
  path.join(root, "mobile-suite/ios/App/App/App.entitlements"),
  "utf8"
);
const workflow = fs.readFileSync(path.join(root, "codemagic.yaml"), "utf8");
const config = fs.readFileSync(path.join(root, "mobile-suite/capacitor.config.json"), "utf8");

describe("Suite iOS shell bridge", () => {
  it("stops before touching the page unless this is the iOS app", () => {
    expect(shell).toMatch(/function isIosSuiteShell/);
    expect(shell.indexOf("if (!isIosSuiteShell()) return;")).toBeLessThan(shell.indexOf("scanReceipt"));
    expect(shell).toMatch(/GoTaxationSuiteApp/);
    expect(shell).toMatch(/GoDriverHubApp/);
    expect(shell).toMatch(/com\.gotaxation\.godriverhub/);
    expect(shell).toMatch(/gotaxationhub\.com/);
    expect(shell).toMatch(/www\.gotaxationhub\.com/);
    expect(shell).toMatch(/godriverhub\.com/);
    expect(shell).toMatch(/getPlatform\(\) === "ios"/);
    expect(shell).not.toMatch(/DriverHubApp\|/);
    expect(shell).not.toMatch(/\|DriverHubApp/);
    expect(suiteHtml).toMatch(/ios-suite-shell\.js/);
    expect(hubHtml).toMatch(/ios-suite-shell\.js/);
    expect(hubHtml).toMatch(/GoDriverHubApp/);
  });

  it("hands the scanned image to the existing upload functions", () => {
    expect(shell).toMatch(/uploadReceiptFile/);
    expect(shell).toMatch(/uploadIncomeFile/);
    expect(shell).toMatch(/#pick-receipt-camera, #pick-income-camera/);
    expect(plugin).toMatch(/VNDocumentCameraViewController/);
    expect(plugin).toMatch(/jpeg1080p/);
  });

  it("keeps the camera at 1080p", () => {
    expect(plugin).toMatch(/maxEdge = 1920/);
    expect(plugin).toMatch(/\.hd1920x1080/);
    expect(plugin).not.toMatch(/hd4K3840x2160/);
    expect(plugin).not.toMatch(/3840/);
    expect(plugin).not.toMatch(/\.photo/);
    expect(plugin).toMatch(/activeFormat\.supportedMaxPhotoDimensions/);
    expect(plugin).not.toMatch(/output\.supportedMaxPhotoDimensions/);
    expect(plugin).toMatch(/isHighResolutionCaptureEnabled = false/);
  });

  it("does not copy the session cookie into the keychain", () => {
    const combined = plugin + bridge;
    expect(combined).toMatch(/haulage_sid/);
    expect(combined).not.toMatch(/kSecValueData as String\] = Data\(.*haulage_sid/);
    expect(plugin).toMatch(/Copying it here could bring a signed-out session back/);
    expect(info).toMatch(/NSFaceIDUsageDescription/);
    expect(info).toMatch(/NSCameraUsageDescription/);
  });
});

describe("iOS purchase UI", () => {
  it("sells through StoreKit in the iOS shell and keeps the Stripe navigation block", () => {
    expect(enhancements).toMatch(/function isIosShell/);
    expect(enhancements).toMatch(/nativeIapReady/);
    expect(enhancements).toMatch(/startNativePurchase/);
    expect(enhancements).toMatch(/\/billing\/apple\/verify/);
    expect(suiteHtml).toMatch(/native-iap\.js/);
    expect(suiteHtml).toMatch(/billing-restore/);
    expect(plugin).toMatch(/isPurchaseURL/);
    expect(plugin).toMatch(/purchaseProduct/);
    expect(plugin).toMatch(/restorePurchases/);
    expect(plugin).toMatch(/manageSubscriptions/);
    expect(plugin).toMatch(/import StoreKit/);
    expect(bridge).toMatch(/isPurchaseURL/);
    const hubPlugin = fs.readFileSync(
      path.join(root, "mobile-driverhub/ios/App/App/SuiteShellPlugin.swift"),
      "utf8"
    );
    expect(hubPlugin).toMatch(/purchaseProduct/);
    expect(hubPlugin).toMatch(/isPurchaseURL/);
  });
});

describe("Suite iOS project and Codemagic", () => {
  it("uses the Suite bundle id and declares privacy data without secrets", () => {
    const parsed = JSON.parse(config);
    expect(parsed.appId).toBe("com.gotaxation.suite");
    expect(parsed.ios.appendUserAgent).toBe("GoTaxationSuiteApp");
    expect(parsed.ios.deploymentTarget).toBe("15.0");
    const pbx = fs.readFileSync(
      path.join(root, "mobile-suite/ios/App/App.xcodeproj/project.pbxproj"),
      "utf8"
    );
    const podfile = fs.readFileSync(path.join(root, "mobile-suite/ios/App/Podfile"), "utf8");
    expect(pbx).not.toMatch(/IPHONEOS_DEPLOYMENT_TARGET = 14\.0/);
    expect(pbx).toMatch(/IPHONEOS_DEPLOYMENT_TARGET = 15\.0/);
    expect(podfile).toMatch(/platform :ios, '15\.0'/);
    expect(podfile).toMatch(/IPHONEOS_DEPLOYMENT_TARGET'\] = '15\.0'/);
    expect(bridge).toMatch(/decisionHandler\(\.grant\)/);
    expect(bridge).not.toMatch(/requestMediaCapturePermissionFor: origin/);
    expect(parsed.server && parsed.server.url).toBeUndefined();
    expect(privacy).toMatch(/NSPrivacyCollectedDataTypeDeviceID/);
    expect(privacy).toMatch(/NSPrivacyTracking/);
    expect(privacy).not.toMatch(/NSPrivacyCollectedDataTypeTracking<\/key>\s*<true\/>/);
    expect(entitlements).toMatch(/aps-environment/);
    expect(workflow).toMatch(/distribution_type:\s*app_store/);
    expect(workflow).toMatch(/bundle_identifier:\s*com\.gotaxation\.suite/);
    expect(workflow).toMatch(/Codemagic iOS/);
    expect(workflow).toMatch(/submit_to_testflight:\s*true/);
    expect(workflow).not.toMatch(/BEGIN PRIVATE KEY/);
    expect(workflow).not.toMatch(/\.p8/);
    expect(workflow).not.toMatch(/ABR/);
  });
});

describe("Go Driver Hub iOS project and Codemagic", () => {
  const hubRoot = path.join(root, "mobile-driverhub");
  const hubPlugin = fs.readFileSync(path.join(hubRoot, "ios/App/App/SuiteShellPlugin.swift"), "utf8");
  const hubBridge = fs.readFileSync(path.join(hubRoot, "ios/App/App/SuiteBridgeViewController.swift"), "utf8");
  const hubInfo = fs.readFileSync(path.join(hubRoot, "ios/App/App/Info.plist"), "utf8");
  const hubPbx = fs.readFileSync(path.join(hubRoot, "ios/App/App.xcodeproj/project.pbxproj"), "utf8");

  it("uses the Driver Hub bundle id, user agent and /haulage hosts", () => {
    const parsed = require(path.join(hubRoot, "capacitor.config.js"));
    expect(parsed.appId).toBe("com.gotaxation.godriverhub");
    expect(parsed.appName).toBe("GoTaxation Hub");
    expect(parsed.ios.appendUserAgent).toBe("GoDriverHubApp");
    expect(parsed.ios.appendUserAgent).not.toBe("DriverHubApp");
    expect(parsed.ios.deploymentTarget).toBe("15.0");
    expect(parsed.server && parsed.server.url).toBeUndefined();
    const allowed = parsed.server.allowNavigation;
    expect(allowed).toEqual(
      expect.arrayContaining([
        "gotaxationhub.com",
        "www.gotaxationhub.com",
        "haulage-finance.onrender.com",
        "godriverhub.com",
        "www.godriverhub.com",
      ])
    );
    expect(allowed.join("\n")).not.toMatch(/https?:\/\//);
    expect(allowed.join("\n")).not.toMatch(/\//);
    expect(allowed.join("\n")).not.toMatch(/suite/);
    expect(hubPbx).toMatch(/PRODUCT_BUNDLE_IDENTIFIER = com\.gotaxation\.godriverhub;/);
    expect(hubPbx.match(/PRODUCT_BUNDLE_IDENTIFIER = com\.gotaxation\.godriverhub;/g)).toHaveLength(2);
    expect(hubPbx).toMatch(/MARKETING_VERSION = 1\.0;/);
    expect(hubPbx).toMatch(/CURRENT_PROJECT_VERSION = 1;/);
    expect(hubPbx).not.toMatch(/IPHONEOS_DEPLOYMENT_TARGET = 14\.0/);
    expect(hubPbx).toMatch(/IPHONEOS_DEPLOYMENT_TARGET = 15\.0/);
    expect(hubPbx).not.toMatch(/com\.gotaxation\.suite/);
    const podfile = fs.readFileSync(path.join(hubRoot, "ios/App/Podfile"), "utf8");
    expect(podfile).toMatch(/platform :ios, '15\.0'/);
  });

  it("keeps the camera at 1080p and names GoTaxation Hub on the lock and offline screens", () => {
    expect(hubPlugin).toMatch(/maxEdge = 1920/);
    expect(hubPlugin).toMatch(/\.hd1920x1080/);
    expect(hubPlugin).not.toMatch(/hd4K3840x2160/);
    expect(hubPlugin).not.toMatch(/3840/);
    expect(hubPlugin).not.toMatch(/\.photo/);
    expect(hubPlugin).toMatch(/activeFormat\.supportedMaxPhotoDimensions/);
    expect(hubPlugin).toMatch(/isHighResolutionCaptureEnabled = false/);
    expect(hubPlugin).toMatch(/com\.gotaxation\.godriverhub\.shell/);
    expect(hubPlugin).toMatch(/gotaxationhub\.com\/haulage\//);
    expect(hubPlugin).toMatch(/gotaxationhub\.com/);
    expect(hubPlugin).toMatch(/www\.gotaxationhub\.com/);
    expect(hubPlugin).toMatch(/hasPrefix\("\/haulage"\)/);
    expect(hubPlugin).not.toMatch(/hasPrefix\("\/suite"\)/);
    expect(hubPlugin).toMatch(/Unlock GoTaxation Hub with Face ID or Touch ID/);
    expect(hubBridge).toMatch(/GoTaxation Hub could not open/);
    expect(hubBridge).toMatch(/GoTaxation Hub needs a connection/);
    expect(hubBridge).toMatch(/title\.text = "GoTaxation Hub"/);
    expect(hubBridge).toMatch(/Unlock GoTaxation Hub"/);
    expect(hubInfo).toMatch(/<string>GoTaxation Hub<\/string>/);
    expect(hubInfo).toMatch(/GoTaxation Hub uses the camera/);
    expect(hubInfo).toMatch(/GoTaxation Hub uses Face ID/);
    expect(hubInfo).toMatch(/GoTaxation Hub uses your photo library/);
    expect(hubInfo).toMatch(/GoTaxation Hub can save a captured receipt photo/);
    expect(hubInfo).toMatch(/<key>ITSAppUsesNonExemptEncryption<\/key>\s*<false\/>/);
    expect(hubPlugin + hubBridge).not.toMatch(/Go Taxation Suite/);
  });

  it("uses the Driver Hub app icon and a separate TestFlight workflow", () => {
    const icon = fs.readFileSync(
      path.join(hubRoot, "ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png")
    );
    const master = fs.readFileSync(path.join(root, "mobile/store/icon-appstore-1024.png"));
    expect(Buffer.compare(icon, master)).toBe(0);
    expect(icon.readUInt32BE(16)).toBe(1024);
    expect(icon.readUInt32BE(20)).toBe(1024);
    expect(icon[25]).toBe(2);
    const workflow = fs.readFileSync(path.join(root, "codemagic.yaml"), "utf8");
    expect(workflow).toMatch(/driverhub-ios-testflight:/);
    expect(workflow).toMatch(/name: GoTaxation Hub iOS TestFlight/);
    expect(workflow).toMatch(/working_directory: mobile-driverhub/);
    expect(workflow).toMatch(/bundle_identifier: com\.gotaxation\.godriverhub/);
    expect(workflow).toMatch(/BUNDLE_ID: com\.gotaxation\.godriverhub/);
    expect(workflow).toMatch(/- mobile-driverhub\/\*\*/);
    expect(workflow).toMatch(/submit_to_testflight:\s*true/);
    expect(workflow).toMatch(/Codemagic iOS/);
    expect(workflow).toMatch(/suite-ios-testflight:/);
    expect(workflow).toMatch(/working_directory: mobile-suite/);
  });
});
