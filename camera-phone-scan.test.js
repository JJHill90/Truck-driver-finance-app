/**
 * Phone camera captures vs uploaded fixtures.
 * File uploads never take the shutter path. A real camera still must stay
 * at 1080p, lift a dim indoor slip, and finish OCR without a retry loop.
 */
const fs = require("fs");
const path = require("path");
const sharp = require("sharp");
const { prepReceiptImages, limitScanBuffer } = require("./lib/receipt-image-prep");
const { extractReceiptData } = require("./lib/receipt-ocr");

async function dimPhoneReceipt() {
  const svg = `<?xml version="1.0"?>
  <svg width="720" height="1280" xmlns="http://www.w3.org/2000/svg">
    <rect width="100%" height="100%" fill="#3a342c"/>
    <rect x="150" y="40" width="420" height="1180" fill="#cfc6b4"/>
    <text x="190" y="110" font-family="DejaVu Sans Mono, monospace" font-size="28" fill="#2a2a2a">BP ARCHERFIELD</text>
    <text x="190" y="150" font-family="DejaVu Sans Mono, monospace" font-size="18" fill="#2a2a2a">TAX INVOICE</text>
    <text x="190" y="190" font-family="DejaVu Sans Mono, monospace" font-size="18" fill="#2a2a2a">ABN 29 006 639 087</text>
    <text x="190" y="230" font-family="DejaVu Sans Mono, monospace" font-size="18" fill="#2a2a2a">24/12/2026 20:01</text>
    <text x="190" y="400" font-family="DejaVu Sans Mono, monospace" font-size="22" fill="#2a2a2a">TOTAL $44.00</text>
    <text x="190" y="440" font-family="DejaVu Sans Mono, monospace" font-size="18" fill="#2a2a2a">GST $4.00</text>
  </svg>`;
  let buf = await sharp(Buffer.from(svg)).jpeg({ quality: 88 }).blur(1.4).modulate({ brightness: 0.62 }).toBuffer();
  const meta = await sharp(buf).metadata();
  const w = meta.width;
  const h = meta.height;
  const overlay = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4;
      const t = Math.max(0, (x - w * 0.5) / (w * 0.5));
      overlay[i + 3] = Math.round(150 * t);
    }
  }
  return sharp(buf)
    .composite([{ input: overlay, raw: { width: w, height: h, channels: 4 }, blend: "over" }])
    .jpeg({ quality: 82 })
    .toBuffer();
}

describe("phone camera scan path", () => {
  const enhancements = fs.readFileSync(path.join(__dirname, "public/enhancements.js"), "utf8");
  const ocr = fs.readFileSync(path.join(__dirname, "lib/receipt-ocr.js"), "utf8");
  const app = fs.readFileSync(path.join(__dirname, "public/app.js"), "utf8");

  it("does not send a camera still through the old 4K page-size bump", () => {
    expect(enhancements).not.toMatch(/ideal: 3840/);
    expect(enhancements).not.toMatch(/ideal: 2160/);
    expect(enhancements).not.toMatch(/takePhoto/);
    expect(enhancements).toMatch(/camera1080pVideo/);
    expect(enhancements).toMatch(/CAMERA_LONG_EDGE = 1920/);
    const capture = enhancements.slice(
      enhancements.indexOf("async function captureAndUpload"),
      enhancements.indexOf("function cameraScanPermissionDecision")
    );
    expect(capture).toMatch(/canvasFromHighResStill/);
    expect(capture).not.toMatch(/3840/);
  });

  it("lifts a dim phone photo instead of skipping contrast when p10 is under 60", () => {
    expect(app).toMatch(/p10 >= 60/);
    expect(app).toMatch(/p95 - p5 >= 24/);
  });

  it("does not OCR the original upload twice after a weak contrast copy", () => {
    expect(ocr).toMatch(/rereadOriginal/);
    expect(ocr).toMatch(/!settled\.rereadOriginal && readNeedsAnotherLook/);
    expect(ocr).toMatch(/fast: true/);
  });

  it("builds a CLAHE copy early for a dim indoor receipt and caps leftovers at 1080p", async () => {
    const photo = await dimPhoneReceipt();
    const copies = await prepReceiptImages(photo, { limit: 3 });
    expect(copies.length).toBe(3);
    const wide = await sharp({
      create: { width: 2400, height: 1600, channels: 3, background: "#888888" },
    })
      .jpeg()
      .toBuffer();
    const capped = await limitScanBuffer(wide);
    const meta = await sharp(capped).metadata();
    expect(Math.max(meta.width, meta.height)).toBeLessThanOrEqual(1920);
  });

  it("reads a dim shadowed phone receipt well under the 60s client timeout", async () => {
    const photo = await dimPhoneReceipt();
    const dataUrl = `data:image/jpeg;base64,${photo.toString("base64")}`;
    const started = Date.now();
    const result = await extractReceiptData(null, dataUrl, "image/jpeg", "receipt-scan.jpg", {
      purpose: "expense",
      tesseractImage: dataUrl,
      tesseractMime: "image/jpeg",
      visionMode: "off",
    });
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(20000);
    expect(Number(result.amount)).toBeCloseTo(44, 0);
    expect(String(result.vendor || "")).toMatch(/BP/i);
  }, 30000);
});
