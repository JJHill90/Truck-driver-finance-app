const fs = require("fs");
const path = require("path");
const vm = require("vm");

function extractFunction(src, name) {
  const marker = `function ${name}`;
  const start = src.indexOf(marker);
  if (start < 0) throw new Error(`missing ${name}`);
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
  const names = ["coverMappedRect", "containMappedRect", "stillCropFromPreview", "videoContainBox"];
  const code = `${names.map((name) => extractFunction(src, name)).join("\n")}\n${names
    .map((name) => `this.${name} = ${name};`)
    .join("\n")}`;
  const sandbox = {};
  vm.runInNewContext(code, sandbox, { filename: "camera-still.js" });
  return { src, api: sandbox };
}

function frameOnPhone(cssWidth, aspect) {
  const stageW = 390;
  const stageH = 700;
  const height = cssWidth * aspect;
  return {
    stage: { left: 0, top: 0, width: stageW, height: stageH },
    frame: {
      left: (stageW - cssWidth) / 2,
      top: stageH * 0.46 - height / 2,
      width: cssWidth,
      height,
    },
  };
}

describe("receipt still quality", () => {
  const { src, api } = load();
  const modes = {
    a4: frameOnPhone(351, 297 / 210),
    receipt: frameOnPhone(265, 2.2),
    long: frameOnPhone(161, 3.5),
  };

  it("keeps preview and shutter at 1080p and never asks for a 4K still", () => {
    expect(src).toMatch(/width: \{ ideal: 1920 \}/);
    expect(src).toMatch(/height: \{ ideal: 1080 \}/);
    expect(src).toMatch(/width: \{ ideal: 1080 \}/);
    expect(src).toMatch(/height: \{ ideal: 1920 \}/);
    const open = extractFunction(src, "openCameraStream");
    expect(open).not.toMatch(/ideal: 3840/);
    expect(open).toMatch(/camera1080pVideo/);
    expect(src).not.toMatch(/takePhoto/);
    expect(src).not.toMatch(/STILL_PHOTO_LONG_EDGE/);
    expect(src).toMatch(/CAMERA_LONG_EDGE = 1920/);
    expect(src).toMatch(/CROPPED_LONG_EDGE = 1920/);
    expect(src).toMatch(/image\/jpeg", 0\.92\)/);
    const still = extractFunction(src, "canvasFromHighResStill");
    expect(still).toMatch(/canvasFromCrop/);
    expect(still).toMatch(/CAMERA_LONG_EDGE/);
    expect(still).not.toMatch(/ideal: 3840/);
    expect(still).not.toMatch(/takePhoto/);
    expect(src).toMatch(/facingMode: \{ ideal: "environment" \}/);
    const css = fs.readFileSync(path.join(__dirname, "public/styles.css"), "utf8");
    const videoCss = css.slice(css.indexOf(".receipt-camera-video"), css.indexOf(".receipt-camera-overlay"));
    expect(videoCss).toMatch(/object-fit:\s*contain/);
    expect(videoCss).not.toMatch(/object-fit:\s*cover/);
  });

  it("gives a portrait 1080p receipt frame more pixels than a landscape 1080p crop", () => {
    const box = modes.receipt;
    const landscape = api.coverMappedRect(1920, 1080, box.stage, box.frame);
    const portrait = api.coverMappedRect(1080, 1920, box.stage, box.frame);
    expect(landscape.sw).toBeLessThan(500);
    expect(portrait.sw).toBeGreaterThan(landscape.sw);
    expect(portrait.sw).toBeGreaterThanOrEqual(650);
    expect(Math.max(portrait.sw, portrait.sh)).toBeLessThanOrEqual(1920);
    for (const [name, frame] of Object.entries(modes)) {
      const live = api.coverMappedRect(1080, 1920, frame.stage, frame.frame);
      expect(Math.max(live.sw, live.sh)).toBeLessThanOrEqual(1920);
      expect(name).toBeTruthy();
    }
  });

  it("maps the amber frame onto the contained 1080p picture, not a cover crop", () => {
    const stage = { left: 0, top: 0, width: 390, height: 844 };
    const box = api.videoContainBox(1080, 1920, stage);
    expect(box.width).toBeCloseTo(390, 0);
    expect(box.height).toBeLessThan(844);
    expect(box.top).toBeGreaterThan(0);
    const frame = {
      left: box.left + (box.width - 240) / 2,
      top: box.top + (box.height - 528) / 2,
      width: 240,
      height: 528,
    };
    const crop = api.containMappedRect(1080, 1920, stage, frame);
    const cover = api.coverMappedRect(1080, 1920, stage, frame);
    expect(crop.sw).toBeGreaterThan(600);
    expect(crop.sh).toBeGreaterThan(crop.sw);
    expect(Math.max(crop.sw, crop.sh)).toBeLessThanOrEqual(1920);
    // Cover fills the tall stage by cropping the 1080p sides, so the same
    // on-screen frame lands on fewer source pixels than the contained picture.
    expect(crop.sw).toBeGreaterThan(cover.sw);
    expect(crop.sx).toBeGreaterThanOrEqual(0);
    expect(crop.sy).toBeGreaterThanOrEqual(0);
    expect(crop.sx + crop.sw).toBeLessThanOrEqual(1080);
    expect(crop.sy + crop.sh).toBeLessThanOrEqual(1920);
  });
});
