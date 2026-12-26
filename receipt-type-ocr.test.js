const fs = require("fs");
const path = require("path");
const sharp = require("sharp");
const { normalizeReceiptType, runWithReceiptType, currentReceiptType } = require("./lib/scan-receipt-type");
const { normalizeScanUpload } = require("./lib/scan-upload");
const {
  prepReceiptImages,
  limitScanBuffer,
  LONG_RECEIPT_MIN_WIDTH,
} = require("./lib/receipt-image-prep");

async function tallNarrowSlip() {
  const svg = `<?xml version="1.0"?>
  <svg width="360" height="1600" xmlns="http://www.w3.org/2000/svg">
    <rect width="100%" height="100%" fill="#f4efe4"/>
    <text x="24" y="80" font-family="DejaVu Sans Mono, monospace" font-size="28" fill="#222">LONG DOCKET</text>
    <text x="24" y="140" font-family="DejaVu Sans Mono, monospace" font-size="22" fill="#222">ITEM 01  $12.00</text>
    <text x="24" y="1480" font-family="DejaVu Sans Mono, monospace" font-size="26" fill="#222">TOTAL $44.00</text>
  </svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 88 }).toBuffer();
}

async function a4Invoice() {
  const svg = `<?xml version="1.0"?>
  <svg width="1240" height="1754" xmlns="http://www.w3.org/2000/svg">
    <rect width="100%" height="100%" fill="#ffffff"/>
    <text x="80" y="120" font-family="DejaVu Sans, sans-serif" font-size="42" fill="#111">TAX INVOICE</text>
    <text x="80" y="200" font-family="DejaVu Sans, sans-serif" font-size="28" fill="#111">Qty  Description  Amount</text>
    <text x="80" y="250" font-family="DejaVu Sans, sans-serif" font-size="28" fill="#111">2    Widget       $20.00</text>
    <text x="80" y="1600" font-family="DejaVu Sans, sans-serif" font-size="32" fill="#111">TOTAL $22.00</text>
  </svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 90 }).toBuffer();
}

describe("receipt type OCR hints", () => {
  it("normalises camera frame names and leaves file uploads blank", () => {
    expect(normalizeReceiptType("receipt")).toBe("receipt");
    expect(normalizeReceiptType("Long receipt")).toBe("long");
    expect(normalizeReceiptType("A4")).toBe("a4");
    expect(normalizeReceiptType("")).toBe("");
    expect(normalizeReceiptType("poster")).toBe("");
    const omitted = normalizeScanUpload({
      body: { imageBase64: "data:image/jpeg;base64,abc", purpose: "expense" },
    });
    expect(omitted.receiptType).toBe("");
    const hinted = normalizeScanUpload({
      body: { imageBase64: "data:image/jpeg;base64,abc", receiptType: "long" },
    });
    expect(hinted.receiptType).toBe("long");
  });

  it("keeps long-receipt width readable instead of shrinking the tall edge", async () => {
    const slip = await tallNarrowSlip();
    const crushed = await limitScanBuffer(
      await sharp(slip).resize({ width: 360, height: 3200 }).jpeg().toBuffer()
    );
    const kept = await limitScanBuffer(
      await sharp(slip).resize({ width: 360, height: 3200 }).jpeg().toBuffer(),
      { receiptType: "long" }
    );
    const crushedMeta = await sharp(crushed).metadata();
    const keptMeta = await sharp(kept).metadata();
    expect(crushedMeta.width).toBeLessThan(LONG_RECEIPT_MIN_WIDTH);
    expect(keptMeta.width).toBeGreaterThanOrEqual(LONG_RECEIPT_MIN_WIDTH);
    expect(keptMeta.height).toBeGreaterThan(keptMeta.width * 2);
  });

  it("preps A4 pages without the thermal threshold copies used on till slips", async () => {
    const page = await a4Invoice();
    const a4 = await prepReceiptImages(page, { limit: 3, receiptType: "a4" });
    const receipt = await prepReceiptImages(page, { limit: 3, receiptType: "receipt" });
    expect(a4).toHaveLength(3);
    expect(receipt).toHaveLength(3);
    const a4Meta = await sharp(a4[0]).metadata();
    expect(a4Meta.width).toBeGreaterThan(900);
    const src = fs.readFileSync(path.join(__dirname, "lib/receipt-image-prep.js"), "utf8");
    expect(src).toMatch(/receiptType === "a4"/);
    expect(src).toMatch(/receiptType === "long"/);
    const server = fs.readFileSync(path.join(__dirname, "server.js"), "utf8");
    expect(server).toMatch(/runWithReceiptType\(upload\.receiptType/);
    expect(server).toMatch(/limitScanBuffer\(buf, \{ receiptType: upload\.receiptType \}\)/);
  });

  it("exposes the receipt type to image prep through async local storage", async () => {
    const seen = await runWithReceiptType("a4", async () => currentReceiptType());
    expect(seen).toBe("a4");
    expect(currentReceiptType()).toBe("");
  });
});
