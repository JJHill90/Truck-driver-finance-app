const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const root = __dirname;

function read(rel) {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

function exists(rel) {
  return fs.existsSync(path.join(root, rel));
}

const shells = [
  {
    name: "Go Taxation Suite",
    dir: "mobile-suite",
    bundle: "com.gotaxation.suite",
    display: "Go Taxation Suite",
    configFile: "mobile-suite/capacitor.config.json",
  },
  {
    name: "GoTaxation Hub",
    dir: "mobile-driverhub",
    bundle: "com.gotaxation.godriverhub",
    display: "GoTaxation Hub",
    configFile: "mobile-driverhub/capacitor.config.js",
  },
];

describe("iOS scene launch (both store shells)", () => {
  for (const shell of shells) {
    describe(shell.name, () => {
      const iosApp = path.join(shell.dir, "ios/App/App");
      const info = read(`${iosApp}/Info.plist`);
      const appDelegate = read(`${iosApp}/AppDelegate.swift`);
      const sceneDelegate = read(`${iosApp}/SceneDelegate.swift`);
      const pbx = read(`${shell.dir}/ios/App/App.xcodeproj/project.pbxproj`);
      const podfile = read(`${shell.dir}/ios/App/Podfile`);
      const workspace = read(`${shell.dir}/ios/App/App.xcworkspace/contents.xcworkspacedata`);
      const launch = read(`${iosApp}/Base.lproj/LaunchScreen.storyboard`);
      const main = read(`${iosApp}/Base.lproj/Main.storyboard`);

      it("adopts the UIScene lifecycle required by the iOS 27 SDK", () => {
        expect(info).toMatch(/<key>UIApplicationSceneManifest<\/key>/);
        expect(info).toMatch(/UIWindowSceneSessionRoleApplication/);
        expect(info).toMatch(/\$\(PRODUCT_MODULE_NAME\)\.SceneDelegate/);
        expect(info).not.toMatch(/UISceneStoryboardFile/);
        expect(info).not.toMatch(/UIMainStoryboardFile/);
        expect(info).toMatch(/<key>UILaunchStoryboardName<\/key>\s*<string>LaunchScreen<\/string>/);
        expect(info).toMatch(new RegExp(`<string>${shell.display}</string>`));
        expect(appDelegate).toMatch(/configurationForConnecting/);
        expect(appDelegate).toMatch(/delegateClass = SceneDelegate\.self/);
        expect(appDelegate).not.toMatch(/UIWindow\(frame: UIScreen\.main\.bounds\)/);
        expect(sceneDelegate).toMatch(/UIWindow\(windowScene: windowScene\)/);
        expect(sceneDelegate).toMatch(/SuiteBridgeViewController\(\)/);
        expect(sceneDelegate).toMatch(/ApplicationDelegateProxy\.shared/);
        expect(pbx).toMatch(/SceneDelegate\.swift in Sources/);
        expect(pbx).toMatch(/path = SceneDelegate\.swift/);
      });

      it("keeps Capacitor bundle resources, CocoaPods embed, and the workspace", () => {
        expect(pbx).toMatch(/public in Resources/);
        expect(pbx).toMatch(/capacitor\.config\.json in Resources/);
        expect(pbx).toMatch(/LaunchScreen\.storyboard in Resources/);
        expect(pbx).toMatch(/Main\.storyboard in Resources/);
        expect(pbx).toMatch(/Assets\.xcassets in Resources/);
        expect(pbx).toMatch(/\[CP\] Embed Pods Frameworks/);
        expect(pbx).toMatch(/Pods_App\.framework in Frameworks/);
        expect(pbx).toMatch(/ENABLE_USER_SCRIPT_SANDBOXING = NO/);
        expect(pbx).toMatch(new RegExp(`PRODUCT_BUNDLE_IDENTIFIER = ${shell.bundle.replace(/\./g, "\\.")};`));
        expect(podfile).toMatch(/pod 'Capacitor'/);
        expect(podfile).toMatch(/use_frameworks!/);
        expect(podfile).toMatch(/ENABLE_USER_SCRIPT_SANDBOXING/);
        expect(workspace).toMatch(/App\.xcodeproj/);
        expect(workspace).toMatch(/Pods\/Pods\.xcodeproj/);
        expect(launch).toMatch(/image="Splash"/);
        expect(main).toMatch(/customClass="SuiteBridgeViewController"/);
        expect(exists(`${iosApp}/Assets.xcassets/Splash.imageset/splash-2732x2732.png`)).toBe(true);
        expect(exists(`${shell.dir}/www/index.html`)).toBe(true);
        expect(exists(`${shell.dir}/ios/App/Podfile`)).toBe(true);
      });
    });
  }

  it("builds both TestFlight and Ad-Hoc IPAs from the CocoaPods workspace and checks launch files", () => {
    const workflow = read("codemagic.yaml");
    for (const id of [
      "suite-ios-testflight",
      "driverhub-ios-testflight",
      "suite-ios-adhoc",
      "driverhub-ios-adhoc",
    ]) {
      expect(workflow).toMatch(new RegExp(`${id}:`));
    }
    expect(workflow.match(/--workspace "\$XCODE_WORKSPACE"/g)).toHaveLength(4);
    expect(workflow.match(/npx cap sync ios/g)).toHaveLength(4);
    expect(workflow.match(/pod install/g).length).toBeGreaterThanOrEqual(4);
    expect(workflow.match(/Verify Capacitor web assets and workspace/g)).toHaveLength(4);
    expect(workflow.match(/Verify the IPA can launch/g)).toHaveLength(4);
    expect(workflow.match(/ios\/App\/App\/public\/index\.html/g).length).toBeGreaterThanOrEqual(4);
    expect(workflow.match(/Frameworks\/Capacitor\.framework/g)).toHaveLength(4);
    expect(workflow.match(/UIApplicationSceneManifest/g)).toHaveLength(4);
    expect(workflow).toMatch(/distribution_type: ad_hoc/);
    expect(workflow).toMatch(/bundle_identifier: com\.gotaxation\.suite/);
    expect(workflow).toMatch(/bundle_identifier: com\.gotaxation\.godriverhub/);
  });

  it("copies www into the ignored Capacitor public folder on cap sync", () => {
    execFileSync("npx", ["cap", "sync", "ios"], {
      cwd: path.join(root, "mobile-suite"),
      stdio: "pipe",
    });
    execFileSync("npx", ["cap", "sync", "ios"], {
      cwd: path.join(root, "mobile-driverhub"),
      stdio: "pipe",
    });
    expect(exists("mobile-suite/ios/App/App/public/index.html")).toBe(true);
    expect(exists("mobile-suite/ios/App/App/capacitor.config.json")).toBe(true);
    expect(exists("mobile-driverhub/ios/App/App/public/index.html")).toBe(true);
    expect(exists("mobile-driverhub/ios/App/App/capacitor.config.json")).toBe(true);
    const suiteConfig = JSON.parse(read("mobile-suite/ios/App/App/capacitor.config.json"));
    const hubConfig = JSON.parse(read("mobile-driverhub/ios/App/App/capacitor.config.json"));
    expect(suiteConfig.appId).toBe("com.gotaxation.suite");
    expect(hubConfig.appId).toBe("com.gotaxation.godriverhub");
    expect(suiteConfig.server && suiteConfig.server.url).toBeUndefined();
    expect(hubConfig.server && hubConfig.server.url).toBeUndefined();
    expect(read("mobile-suite/ios/App/App/public/index.html")).toMatch(/Go Taxation Suite/);
    expect(read("mobile-driverhub/ios/App/App/public/index.html")).toMatch(/GoTaxation Hub/);
  }, 30000);
});

function isBareHostname(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    !/^https?:/i.test(value) &&
    !value.includes("/") &&
    !value.includes(":") &&
    /^[a-z0-9.*-]+(?:\.[a-z0-9.*-]+)+$/i.test(value)
  );
}

describe("iOS WebView stays in-app and clears the status bar", () => {
  const hubConfig = require("./mobile-driverhub/capacitor.config.js");
  const suiteConfig = JSON.parse(read("mobile-suite/capacitor.config.json"));
  const hubBridge = read("mobile-driverhub/ios/App/App/SuiteBridgeViewController.swift");
  const suiteBridge = read("mobile-suite/ios/App/App/SuiteBridgeViewController.swift");
  const hubPlugin = read("mobile-driverhub/ios/App/App/SuiteShellPlugin.swift");
  const suitePlugin = read("mobile-suite/ios/App/App/SuiteShellPlugin.swift");
  const hubHtml = read("public/index.html");
  const suiteHtml = read("public/suite/index.html");
  const styles = read("public/styles.css");
  const suiteCss = read("public/suite.css");

  it("lists Capacitor 7 bare hostnames in allowNavigation, never https:// URL strings", () => {
    expect(hubConfig.server.allowNavigation.every(isBareHostname)).toBe(true);
    expect(suiteConfig.server.allowNavigation.every(isBareHostname)).toBe(true);
    expect(hubConfig.server.allowNavigation).toEqual(
      expect.arrayContaining([
        "gotaxationhub.com",
        "www.gotaxationhub.com",
        "godriverhub.com",
        "www.godriverhub.com",
        "haulage-finance.onrender.com",
      ])
    );
    expect(suiteConfig.server.allowNavigation).toEqual(
      expect.arrayContaining([
        "go-taxation-suite.onrender.com",
        "gotaxationsuite.com",
        "www.gotaxationsuite.com",
      ])
    );
    expect(hubConfig.server.allowNavigation.join("\n")).not.toMatch(/https?:\/\//);
    expect(suiteConfig.server.allowNavigation.join("\n")).not.toMatch(/https?:\/\//);
    expect(hubConfig.server && hubConfig.server.url).toBeUndefined();
    expect(suiteConfig.server && suiteConfig.server.url).toBeUndefined();
  });

  it("keeps hosted Hub and Suite hosts inside WKWebView", () => {
    expect(hubPlugin).toMatch(/static func isAppHost/);
    expect(suitePlugin).toMatch(/static func isAppHost/);
    expect(hubBridge).toMatch(/SuiteNavigation\.isAppHost\(url\)/);
    expect(suiteBridge).toMatch(/SuiteNavigation\.isAppHost\(url\)/);
    expect(hubBridge).toMatch(/decisionHandler\(\.allow\)/);
    expect(suiteBridge).toMatch(/decisionHandler\(\.allow\)/);
    expect(hubBridge).not.toMatch(/SFSafariViewController/);
    expect(suiteBridge).not.toMatch(/SFSafariViewController/);
  });

  it("pads the iPhone header below the status bar without changing desktop env fallbacks", () => {
    expect(hubHtml).toMatch(/viewport-fit=cover/);
    expect(suiteHtml).toMatch(/viewport-fit=cover/);
    expect(styles).toMatch(/env\(safe-area-inset-top/);
    expect(styles).toMatch(/\.sidebar \{[\s\S]*padding: calc\(20px \+ env\(safe-area-inset-top/);
    expect(styles).toMatch(/\.title-screen \{[\s\S]*env\(safe-area-inset-top/);
    expect(styles).toMatch(/padding: max\(6px, env\(safe-area-inset-top, 0px\)\)/);
    expect(suiteCss).toMatch(/env\(safe-area-inset-top/);
    expect(hubConfig.ios.contentInset).toBe("never");
    expect(suiteConfig.ios.contentInset).toBe("never");
    expect(hubBridge).toMatch(/contentInsetAdjustmentBehavior = \.never/);
    expect(suiteBridge).toMatch(/contentInsetAdjustmentBehavior = \.never/);
    expect(read("mobile-driverhub/www/index.html")).toMatch(/viewport-fit=cover/);
    expect(read("mobile-suite/www/index.html")).toMatch(/viewport-fit=cover/);
    expect(read("mobile-driverhub/www/index.html")).toMatch(/env\(safe-area-inset-top/);
    expect(read("mobile-suite/www/index.html")).toMatch(/env\(safe-area-inset-top/);
  });
});
