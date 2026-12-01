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
  const names = ["coverMappedRect", "stillCropFromPreview"];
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

  it("keeps the live preview at 1080p and raises resolution only for the still", () => {
    expect(src).toMatch(/width: \{ ideal: 1920 \}/);
    expect(src).toMatch(/height: \{ ideal: 1080 \}/);
    const open = extractFunction(src, "openCameraStream");
    expect(open).not.toMatch(/ideal: 3840/);
    expect(open).toMatch(/ideal: 1920/);
    expect(src).toMatch(/takePhoto/);
    expect(src).toMatch(/STILL_PHOTO_LONG_EDGE = 4096/);
    expect(src).toMatch(/CROPPED_LONG_EDGE = 2400/);
    expect(src).toMatch(/image\/jpeg", 0\.9\)/);
    const photo = extractFunction(src, "photoBitmap");
    expect(photo).toMatch(/getPhotoCapabilities/);
    expect(photo).toMatch(/imageWidth/);
    expect(photo).toMatch(/STILL_PHOTO_LONG_EDGE/);
    const still = extractFunction(src, "canvasFromHighResStill");
    expect(still).toMatch(/photoBitmap/);
    expect(still).toMatch(/ideal: 3840/);
    expect(still).toMatch(/ideal: 2160/);
    expect(still).toMatch(/withTimeout/);
    expect(still).toMatch(/finally/);
    expect(still).toMatch(/restorePreviewConstraints/);
    expect(still).toMatch(/fileFromCameraInput/);
    expect(extractFunction(src, "fileCameraInput")).toMatch(/capture", "environment"/);
  });

  function capLongEdge(crop, maxLong) {
    const long = Math.max(crop.sw, crop.sh);
    if (long <= maxLong) return crop;
    const scale = maxLong / long;
    return { sw: Math.round(crop.sw * scale), sh: Math.round(crop.sh * scale) };
  }

  it("gives the receipt frame at least 800px across from a one-shot 4K still", () => {
    const box = modes.receipt;
    const preview = api.coverMappedRect(1920, 1080, box.stage, box.frame);
    const from4k = capLongEdge(api.stillCropFromPreview(1920, 1080, 3840, 2160, preview), 2400);
    const fromMax = capLongEdge(api.stillCropFromPreview(1920, 1080, 4096, 2304, preview), 2400);
    expect(preview.sw).toBeLessThan(500);
    expect(from4k.sw).toBeGreaterThanOrEqual(800);
    expect(fromMax.sw).toBeGreaterThanOrEqual(800);
    expect(Math.max(from4k.sw, from4k.sh)).toBeLessThanOrEqual(2400);
    expect(Math.max(fromMax.sw, fromMax.sh)).toBeLessThanOrEqual(2400);
    for (const [name, frame] of Object.entries(modes)) {
      const live = api.coverMappedRect(1920, 1080, frame.stage, frame.frame);
      const old4k = api.coverMappedRect(3840, 2160, frame.stage, frame.frame);
      const still = capLongEdge(api.stillCropFromPreview(1920, 1080, 3840, 2160, live), 2400);
      expect(Math.max(old4k.sw, old4k.sh)).toBeGreaterThan(Math.max(live.sw, live.sh));
      expect(Math.max(still.sw, still.sh)).toBeGreaterThanOrEqual(Math.max(old4k.sw, old4k.sh) - 2);
      expect(name).toBeTruthy();
    }
  });
});
