const fs = require("fs");
const path = require("path");
const vm = require("vm");

function extractFunction(src, name) {
  const marker = `function ${name}`;
  let start = src.indexOf(marker);
  if (start < 0) throw new Error(`missing ${name}`);
  if (src.slice(Math.max(0, start - 6), start) === "async ") start -= 6;
  let i = src.indexOf("{", start);
  let depth = 0;
  let quote = null;
  let escaped = false;
  for (let j = i; j < src.length; j += 1) {
    const ch = src[j];
    if (quote) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return src.slice(start, j + 1);
    }
  }
  throw new Error(`unterminated ${name}`);
}

function load() {
  const src = fs.readFileSync(path.join(__dirname, "public/enhancements.js"), "utf8");
  const names = [
    "cameraZoomRange",
    "clampCameraZoom",
    "defaultCameraZoom",
    "cameraZoomConstraints",
    "formatCameraZoom",
    "containMappedRect",
    "videoContainBox",
    "cameraFrameSize",
    "cameraSafeView",
  ];
  const code = `${names.map((name) => extractFunction(src, name)).join("\n")}\n${names
    .map((name) => `this.${name} = ${name};`)
    .join("\n")}`;
  const sandbox = {};
  vm.runInNewContext(code, sandbox, { filename: "camera-zoom.js" });
  return { src, api: sandbox };
}

describe("receipt camera zoom and framing", () => {
  const { src, api } = load();
  const css = fs.readFileSync(path.join(__dirname, "public/styles.css"), "utf8");

  it("resets zoom to 1.0× clamped to the device range", () => {
    expect(api.defaultCameraZoom({ min: 0.6, max: 8, step: 0.1 })).toBe(1);
    expect(api.defaultCameraZoom({ min: 1.2, max: 4, step: 0.1 })).toBe(1.2);
    expect(api.defaultCameraZoom({ min: 0.5, max: 0.8, step: 0.1 })).toBe(0.8);
    expect(api.clampCameraZoom(9, { min: 1, max: 2, step: 0.1 })).toBe(2);
    expect(api.clampCameraZoom(0.2, { min: 1, max: 3, step: 0.1 })).toBe(1);
    expect(api.cameraZoomRange({})).toBe(null);
    expect(api.cameraZoomRange({ zoom: { min: 1, max: 4, step: 0.1 } })).toEqual({
      min: 1,
      max: 4,
      step: 0.1,
    });
    expect(api.cameraZoomConstraints(1.5)).toEqual({ advanced: [{ zoom: 1.5 }] });
    expect(api.formatCameraZoom(1)).toBe("1.0×");
  });

  it("opens the stream at 1080p, then applies zoom without a 4K restart", () => {
    expect(src).toMatch(/resetCameraZoom/);
    expect(src).toMatch(/applyConstraints\(attempt\)/);
    expect(src).toMatch(/advanced: \[\{ zoom: Number\(zoom\) \}\]/);
    const reset = extractFunction(src, "resetCameraZoom");
    expect(reset).toMatch(/defaultCameraZoom/);
    expect(reset).not.toMatch(/3840/);
    expect(reset).not.toMatch(/takePhoto/);
    const apply = extractFunction(src, "applyCameraZoom");
    expect(apply).not.toMatch(/width:/);
    expect(apply).not.toMatch(/height:/);
    expect(apply).not.toMatch(/focusMode/);
    const attach = extractFunction(src, "attachCameraStream");
    expect(attach).toMatch(/resetCameraZoom/);
    expect(attach.indexOf("resetCameraZoom")).toBeLessThan(attach.indexOf('focusCamera("continuous")'));
    expect(src).toMatch(/id="receipt-camera-zoom"/);
    expect(src).toMatch(/data-camera-zoom="1"/);
    expect(src).toMatch(/data-camera-zoom="1.5"/);
    expect(src).toMatch(/data-camera-zoom="2"/);
    expect(css).toMatch(/\.receipt-camera-zoom\[hidden\]/);
    const open = extractFunction(src, "openCameraStream");
    expect(open).toMatch(/camera1080pVideo/);
    expect(open).not.toMatch(/ideal: 3840/);
  });

  it("sizes Receipt, Long receipt and A4 frames inside the visible 1080p picture", () => {
    const view = { width: 390, height: 693 };
    const a4 = api.cameraFrameSize("a4", view);
    const receipt = api.cameraFrameSize("receipt", view);
    const long = api.cameraFrameSize("long", view);
    expect(a4.width / a4.height).toBeCloseTo(210 / 297, 2);
    expect(receipt.height / receipt.width).toBeCloseTo(2.2, 2);
    expect(long.height / long.width).toBeCloseTo(3.5, 2);
    expect(a4.width).toBeLessThanOrEqual(view.width);
    expect(receipt.width).toBeLessThan(a4.width);
    expect(long.width).toBeLessThan(receipt.width);
    expect(long.height).toBeLessThanOrEqual(view.height);
    const safe = api.cameraSafeView({ width: 390, height: 844 }, { left: 0, top: 40, width: 390, height: 693 });
    expect(safe.top).toBeGreaterThanOrEqual(156);
    expect(safe.top + safe.height).toBeLessThanOrEqual(844 - 214);
    const fitted = api.cameraFrameSize("long", safe);
    expect(fitted.height).toBeLessThanOrEqual(safe.height);
    expect(src).toMatch(/receiptType/);
    expect(src).toMatch(/__haulagePendingReceiptType/);
  });
});
