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
    expect(src).not.toMatch(/ideal: 3840/);
    expect(src).toMatch(/takePhoto/);
    const still = extractFunction(src, "canvasFromHighResStill");
    expect(still).toMatch(/photoBitmap/);
    expect(still).toMatch(/ideal: 2560/);
    expect(still).toMatch(/restorePreviewConstraints/);
    expect(still).toMatch(/fileFromCameraInput/);
    expect(extractFunction(src, "openCameraStream")).not.toMatch(/ideal: 2560/);
    expect(extractFunction(src, "fileCameraInput")).toMatch(/capture", "environment"/);
  });

  it("shows how few pixels a 1080p crop keeps, and how the still scales that crop", () => {
    for (const [name, box] of Object.entries(modes)) {
      const preview = api.coverMappedRect(1920, 1080, box.stage, box.frame);
      const previous = api.coverMappedRect(3840, 2160, box.stage, box.frame);
      const previewLong = Math.max(preview.sw, preview.sh);
      const previousLong = Math.max(previous.sw, previous.sh);
      expect(previewLong).toBeGreaterThan(400);
      expect(previousLong).toBeGreaterThan(previewLong * 1.8);
      const still = api.stillCropFromPreview(1920, 1080, 2560, 1440, preview);
      expect(Math.max(still.sw, still.sh)).toBeGreaterThan(previewLong * 1.3);
      expect(name).toBeTruthy();
    }
  });
});
