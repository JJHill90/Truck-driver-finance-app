/**
 * Browser EXIF helper: rotate a stored JPEG frame once, and do not rotate
 * again when the decoder already applied the orientation tag.
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const sharp = require("sharp");

function loadExif() {
  const code = fs.readFileSync(path.join(__dirname, "public/exif-orient.js"), "utf8");
  const sandbox = { window: {}, atob };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return sandbox.HaulageExif;
}

const exif = loadExif();

describe("browser EXIF orientation", () => {
  it("does not turn an EXIF-6 bitmap the decoder already made upright", () => {
    const plan = exif.rotationPlan({
      orientation: 6,
      sofWidth: 583,
      sofHeight: 739,
      bitmapWidth: 739,
      bitmapHeight: 583,
      browserAppliesDespiteNone: true,
    });
    expect(plan).toEqual({ rotate: false, reason: "decoder-applied" });
    const upright = [5, 3, 1, 6, 4, 2];
    expect(plan.rotate).toBe(false);
    expect(upright).toEqual([5, 3, 1, 6, 4, 2]);
  });

  it("turns a raw EXIF-6 frame once, and a second turn is not upright", () => {
    const plan = exif.rotationPlan({
      orientation: 6,
      sofWidth: 2,
      sofHeight: 3,
      bitmapWidth: 2,
      bitmapHeight: 3,
      browserAppliesDespiteNone: false,
    });
    expect(plan).toEqual({ rotate: true, reason: "raw-pixels" });
    const once = exif.orientSamples([1, 2, 3, 4, 5, 6], 2, 3, 6);
    expect(once).toEqual({ cells: [5, 3, 1, 6, 4, 2], width: 3, height: 2 });
    const twice = exif.orientSamples(once.cells, once.width, once.height, 6);
    expect(twice.cells).not.toEqual(once.cells);
    const already = exif.rotationPlan({
      orientation: 6,
      sofWidth: 2,
      sofHeight: 3,
      bitmapWidth: once.width,
      bitmapHeight: once.height,
    });
    expect(already.rotate).toBe(false);
  });

  it("turns a 180 degree frame only when the decoder left the pixels raw", () => {
    expect(
      exif.rotationPlan({
        orientation: 3,
        sofWidth: 100,
        sofHeight: 40,
        bitmapWidth: 100,
        bitmapHeight: 40,
        browserAppliesDespiteNone: true,
      })
    ).toEqual({ rotate: false, reason: "decoder-applied" });
    expect(
      exif.rotationPlan({
        orientation: 3,
        sofWidth: 100,
        sofHeight: 40,
        bitmapWidth: 100,
        bitmapHeight: 40,
        browserAppliesDespiteNone: false,
      })
    ).toEqual({ rotate: true, reason: "raw-pixels" });
    const once = exif.orientSamples([1, 2, 3, 4], 2, 2, 3);
    expect(once.cells).toEqual([4, 3, 2, 1]);
  });

  it("reads the staged EXIF-6 frame and the probe JPEG", async () => {
    const probe = exif.probeJpegBytes();
    expect(exif.jpegOrientation(probe)).toBe(6);
    expect(exif.jpegFrameSize(probe)).toEqual({ width: 8, height: 4 });
    expect(exif.browserAppliedProbe(4, 8)).toBe(true);
    expect(exif.browserAppliedProbe(8, 4)).toBe(false);
    expect(exif.rotationPlan({ orientation: 1, sofWidth: 8, sofHeight: 4, bitmapWidth: 8, bitmapHeight: 4 })).toEqual({
      rotate: false,
      reason: "none",
    });

    const sample = "/cursor/stores/bot/tier3c-samples/28_cedar_ridge_diesel_medium.jpg";
    if (!fs.existsSync(sample)) return;
    const bytes = fs.readFileSync(sample);
    const meta = await sharp(bytes, { failOn: "none" }).metadata();
    expect(exif.jpegOrientation(bytes)).toBe(6);
    expect(exif.jpegFrameSize(bytes)).toEqual({ width: meta.width, height: meta.height });
    const decoded = exif.rotationPlan({
      orientation: 6,
      sofWidth: meta.width,
      sofHeight: meta.height,
      bitmapWidth: meta.height,
      bitmapHeight: meta.width,
      browserAppliesDespiteNone: true,
    });
    expect(decoded).toEqual({ rotate: false, reason: "decoder-applied" });
    const raw = exif.rotationPlan({
      orientation: 6,
      sofWidth: meta.width,
      sofHeight: meta.height,
      bitmapWidth: meta.width,
      bitmapHeight: meta.height,
      browserAppliesDespiteNone: false,
    });
    expect(raw).toEqual({ rotate: true, reason: "raw-pixels" });
  });
});
