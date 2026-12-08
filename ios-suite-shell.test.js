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
    expect(shell).toMatch(/getPlatform\(\) === "ios"/);
    expect(shell).not.toMatch(/DriverHubApp\|/);
    expect(suiteHtml).toMatch(/ios-suite-shell\.js/);
    expect(hubHtml).not.toMatch(/ios-suite-shell\.js/);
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
  it("hides Stripe controls on iOS and leaves the Android website message in place", () => {
    expect(enhancements).toMatch(/function isIosShell/);
    const upgrade = enhancements.indexOf("function promptUpgrade");
    const iosBranch = enhancements.indexOf("if (isIosShell())", upgrade);
    const androidBranch = enhancements.indexOf("Subscribe on the website (Stripe)", upgrade);
    expect(iosBranch).toBeGreaterThan(upgrade);
    expect(androidBranch).toBeGreaterThan(iosBranch);
    expect(enhancements).toMatch(/if \(isIosShell\(\)\) return;\s*setBillingMessage\("Opening billing portal/);
    expect(suiteHtml).toMatch(/ios-suite-shell/);
    expect(plugin).toMatch(/isPurchaseURL/);
    expect(bridge).toMatch(/isPurchaseURL/);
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
