const fs = require("fs");
const path = require("path");

const ROOT = __dirname;
const STORE = path.join(ROOT, "mobile", "store");
const ANDROID_RES = path.join(ROOT, "mobile", "android", "app", "src", "main", "res");
const IOS_ICON = path.join(
  ROOT,
  "mobile-driverhub",
  "ios",
  "App",
  "App",
  "Assets.xcassets",
  "AppIcon.appiconset",
  "AppIcon-512@2x.png"
);

function pngInfo(filePath) {
  const buf = fs.readFileSync(filePath);
  expect(buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true);
  expect(buf.toString("ascii", 12, 16)).toBe("IHDR");
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    bitDepth: buf[24],
    colorType: buf[25],
    bytes: buf,
  };
}

describe("GoTaxation Hub store / launcher icon", () => {
  it("keeps the approved 1024 master and outline-truck SVG source", () => {
    const master = pngInfo(path.join(STORE, "app-icon-1024.png"));
    expect(master).toMatchObject({ width: 1024, height: 1024, colorType: 2 });
    const svg = fs.readFileSync(path.join(STORE, "src-login-truck.svg"), "utf8");
    expect(svg).toMatch(/stroke="#f59e0b"/i);
    expect(svg).toMatch(/M10 17h4V5H2v12h3/);
    const gen = fs.readFileSync(path.join(STORE, "generate-icons.py"), "utf8");
    expect(gen).toMatch(/app-icon-1024\.png/);
    expect(gen).toMatch(/src-login-truck\.svg/);
    expect(gen).toMatch(/#0B1F33|#F0A202|NAVY|AMBER/);
  });

  it("ships Play 512, App Store 1024 (no alpha), web 512, and matching iOS AppIcon", () => {
    const play = pngInfo(path.join(STORE, "icon-play-512.png"));
    expect(play).toMatchObject({ width: 512, height: 512, colorType: 6 });

    const appstore = pngInfo(path.join(STORE, "icon-appstore-1024.png"));
    expect(appstore).toMatchObject({ width: 1024, height: 1024, colorType: 2 });

    const web = pngInfo(path.join(ROOT, "public", "icon-512.png"));
    expect(web).toMatchObject({ width: 512, height: 512, colorType: 2 });

    const ios = fs.readFileSync(IOS_ICON);
    const master = fs.readFileSync(path.join(STORE, "icon-appstore-1024.png"));
    expect(Buffer.compare(ios, master)).toBe(0);
    expect(Buffer.compare(master, fs.readFileSync(path.join(STORE, "app-icon-1024.png")))).toBe(0);
  });

  it("writes Android legacy and adaptive-foreground mipmaps at density sizes", () => {
    const legacy = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };
    const foreground = { mdpi: 108, hdpi: 162, xhdpi: 216, xxhdpi: 324, xxxhdpi: 432 };

    for (const [density, size] of Object.entries(legacy)) {
      const folder = path.join(ANDROID_RES, `mipmap-${density}`);
      expect(pngInfo(path.join(folder, "ic_launcher.png"))).toMatchObject({
        width: size,
        height: size,
        colorType: 2,
      });
      const round = pngInfo(path.join(folder, "ic_launcher_round.png"));
      expect(round.width).toBe(size);
      expect(round.height).toBe(size);
      expect(round.colorType).toBe(6);
    }

    for (const [density, size] of Object.entries(foreground)) {
      const info = pngInfo(path.join(ANDROID_RES, `mipmap-${density}`, "ic_launcher_foreground.png"));
      expect(info).toMatchObject({ width: size, height: size, colorType: 6 });
    }
  });

  it("uses a navy adaptive background and the outline truck foreground", () => {
    const launcher = fs.readFileSync(
      path.join(ANDROID_RES, "mipmap-anydpi-v26", "ic_launcher.xml"),
      "utf8"
    );
    const round = fs.readFileSync(
      path.join(ANDROID_RES, "mipmap-anydpi-v26", "ic_launcher_round.xml"),
      "utf8"
    );
    const fg = fs.readFileSync(path.join(ANDROID_RES, "drawable", "ic_launcher_foreground.xml"), "utf8");
    const fgV24 = fs.readFileSync(
      path.join(ANDROID_RES, "drawable-v24", "ic_launcher_foreground.xml"),
      "utf8"
    );
    const bg = fs.readFileSync(path.join(ANDROID_RES, "values", "ic_launcher_background.xml"), "utf8");
    const html = fs.readFileSync(path.join(ROOT, "public", "index.html"), "utf8");

    expect(launcher).toMatch(/@mipmap\/ic_launcher_foreground/);
    expect(round).toMatch(/@mipmap\/ic_launcher_foreground/);
    expect(bg).toMatch(/#0B1F33/i);
    expect(bg).not.toMatch(/#FFFFFF/i);
    expect(fg).toMatch(/#F0A202/);
    expect(fg).toMatch(/M10,17h4V5H2v12h3/);
    expect(fgV24).toMatch(/#F0A202/);
    expect(fgV24).not.toMatch(/#FFFFFF/);
    expect(html).toMatch(/rel="apple-touch-icon"[^>]+href="\.\/icon-512\.png"/);
  });
});
