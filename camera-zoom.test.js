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
    "abbreviateCameraLabel",
    "formatCameraDiagnostics",
    "cameraDeviceLabel",
    "isVideoInputDevice",
    "isFrontCameraLabel",
    "isBackCameraLabel",
    "isAuxiliaryBackCameraLabel",
    "camera2Index",
    "backCameraScore",
    "pickMainBackCamera",
    "camera1080pVideo",
    "cameraBareVideo",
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
    expect(open).toMatch(/switchToMainBackCamera/);
    expect(open).not.toMatch(/ideal: 3840/);
  });

  it("picks the main wide back camera and leaves telephoto or ultrawide unused", () => {
    const devices = [
      { kind: "videoinput", deviceId: "front", label: "camera2 1, facing front" },
      { kind: "videoinput", deviceId: "tele", label: "camera2 3, facing back telephoto" },
      { kind: "videoinput", deviceId: "ultra", label: "camera2 2, facing back ultrawide" },
      { kind: "videoinput", deviceId: "main", label: "camera2 0, facing back" },
    ];
    expect(api.pickMainBackCamera(devices)).toBe("main");
    expect(api.pickMainBackCamera([{ kind: "videoinput", deviceId: "only", label: "" }])).toBe("");
    expect(
      api.pickMainBackCamera([
        { kind: "videoinput", deviceId: "wide", label: "Back Wide Camera" },
        { kind: "videoinput", deviceId: "uw", label: "Back Ultra Wide Camera" },
      ])
    ).toBe("wide");
    expect(api.isAuxiliaryBackCameraLabel("camera2 3, facing back telephoto")).toBe(true);
    expect(api.isAuxiliaryBackCameraLabel("camera2 0, facing back")).toBe(false);
    const sw = extractFunction(src, "switchToMainBackCamera");
    expect(sw).toMatch(/enumerateDevices/);
    expect(sw).toMatch(/pickMainBackCamera/);
    expect(sw).toMatch(/camera1080pVideo/);
    expect(sw).not.toMatch(/3840/);
  });

  it("does not rotate the preview or the captured still", () => {
    expect(src).not.toMatch(/rotate\(90deg\)/);
    expect(src).not.toMatch(/rotateCanvasClockwise/);
    expect(src).not.toMatch(/cameraNeedsPortraitRotate/);
    const layout = extractFunction(src, "layoutCameraViewfinder");
    expect(layout).toMatch(/videoContainBox\(video\.videoWidth, video\.videoHeight/);
    expect(layout).not.toMatch(/rotate/);
    const capture = extractFunction(src, "captureAndUpload");
    expect(capture).not.toMatch(/rotate/);
    const box = api.videoContainBox(1920, 1080, { width: 390, height: 844 });
    expect(box.width).toBeCloseTo(390, 0);
    expect(box.height).toBeLessThan(300);
  });

  it("formats a tiny scan-screen diagnostic line", () => {
    expect(api.abbreviateCameraLabel("camera2 0, facing back")).toBe("c0, back");
    expect(
      api.formatCameraDiagnostics({
        chosenLabel: "camera2 0, facing back",
        backLabels: ["camera2 0, facing back", "camera2 2, facing back ultrawide"],
        width: 1920,
        height: 1080,
        zoom: 1,
        zoomMin: 1,
        zoomMax: 8,
        facingMode: "environment",
        labelsAvailable: true,
        orientation: "portrait",
      })
    ).toBe("cam c0, back | backs 2:c0, back,c2, back uw | 1920x1080 | z 1.0 (1-8) | environment | labels yes | portrait");
    expect(src).toMatch(/id="receipt-camera-diag"/);
    expect(css).toMatch(/\.receipt-camera-diag/);
  });

  it("asks for 1080p in the current screen orientation", () => {
    expect(api.camera1080pVideo(true)).toEqual({
      width: { ideal: 1080 },
      height: { ideal: 1920 },
      facingMode: { ideal: "environment" },
    });
    expect(api.camera1080pVideo(false)).toEqual({
      width: { ideal: 1920 },
      height: { ideal: 1080 },
      facingMode: { ideal: "environment" },
    });
    expect(api.camera1080pVideo(true, "main-cam")).toEqual({
      width: { ideal: 1080 },
      height: { ideal: 1920 },
      deviceId: { exact: "main-cam" },
      facingMode: { ideal: "environment" },
    });
    expect(api.cameraBareVideo("main-cam")).toEqual({
      facingMode: { ideal: "environment" },
      deviceId: { exact: "main-cam" },
    });
    const open = extractFunction(src, "openCameraStream");
    expect(open).toMatch(/cameraPrefersPortrait/);
    expect(open).toMatch(/relaxPortraitLandscapeStream/);
    expect(open).not.toMatch(/ideal: 3840/);
    const relax = extractFunction(src, "relaxPortraitLandscapeStream");
    expect(relax).toMatch(/cameraBareVideo/);
    expect(relax).toMatch(/trackIsLandscape/);
    expect(src).toMatch(/reacquireCameraForOrientation/);
    expect(src).toMatch(/Use phone camera/);
    expect(src).toMatch(/capture="environment"/);
    expect(src).toMatch(/CAMERA_LONG_EDGE/);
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
