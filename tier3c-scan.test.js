/**
 * Tier 3C — sideways photos, HEIC, a missing date, GST mistaken for the
 * total, and a photo that is too faded to trust.
 */
const fs = require("fs");
const path = require("path");
const sharp = require("sharp");

const { buildExpenseSummaryFromText, guessAbn } = require("./lib/local-receipt-ocr");
const { resolveDocumentDate } = require("./lib/aus-date");
const { jpegFromHeic } = require("./lib/heic-image");
const { bakeExifOrientation, jpegOrientationFromBytes } = require("./lib/scan-orient");
const {
  preferTotalNotGst,
  repairLitresAgainstPrice,
  scanNeedsReshoot,
  settleUnreadScan,
  resolveConfirmDate,
  stampMissingDate,
  scanQualityReasons,
  RESHOOT_NOTE,
} = require("./lib/scan-quality");
const { isGarbageVendorName } = require("./lib/ocr-keywords");
const { looksLikeJunkVendor } = require("./lib/vendor-enrichment");
const { auLocalIsoDate } = require("./lib/au-local-date");

const NOW = new Date("2026-12-18T00:00:00Z");
const TODAY = auLocalIsoDate(NOW);

function settledDate(text) {
  const summary = buildExpenseSummaryFromText(text);
  const date = resolveDocumentDate({
    ocrDate: summary.date,
    rawText: text,
    purpose: "expense",
    now: NOW,
  });
  stampMissingDate({ ...summary, date: date || null });
  return { summary, date: date || null };
}

describe("Tier 3C — EXIF orientation", () => {
  it("reads orientation 6 and bakes the pixels upright", async () => {
    const file = "/cursor/stores/bot/tier3c-samples/28_cedar_ridge_diesel_medium.jpg";
    const buf = fs.existsSync(file)
      ? fs.readFileSync(file)
      : await sharp({
          create: { width: 30, height: 80, channels: 3, background: { r: 200, g: 20, b: 20 } },
        })
          .jpeg()
          .withMetadata({ orientation: 6 })
          .toBuffer();
    expect(jpegOrientationFromBytes(buf)).toBe(6);
    const before = await sharp(buf, { failOn: "none" }).metadata();
    const upright = await bakeExifOrientation(buf);
    const after = await sharp(upright, { failOn: "none" }).metadata();
    expect(after.orientation == null || after.orientation === 1).toBe(true);
    expect(after.width).toBe(before.height);
    expect(after.height).toBe(before.width);
    const again = await bakeExifOrientation(upright);
    expect(again).toBe(upright);
  });

  it("leaves an already-upright canvas JPEG unchanged", async () => {
    const canvasJpeg = await sharp({
      create: { width: 20, height: 10, channels: 3, background: { r: 8, g: 40, b: 90 } },
    })
      .jpeg()
      .toBuffer();
    expect(jpegOrientationFromBytes(canvasJpeg)).toBe(1);
    const again = await bakeExifOrientation(canvasJpeg);
    expect(again).toBe(canvasJpeg);
    const meta = await sharp(again, { failOn: "none" }).metadata();
    expect(meta.width).toBe(20);
    expect(meta.height).toBe(10);
  });

  it("turns a sideways JPEG upright in the browser upload path", () => {
    const src = fs.readFileSync(path.join(__dirname, "public/enhancements.js"), "utf8");
    const orient = fs.readFileSync(path.join(__dirname, "public/exif-orient.js"), "utf8");
    expect(src).toMatch(/imageOrientation:\s*"none"/);
    expect(src).toMatch(/rotationPlan/);
    expect(src).toMatch(/decoder-applied|!plan\.rotate/);
    expect(orient).toMatch(/reason: "decoder-applied"/);
    expect(orient).toMatch(/reason: "raw-pixels"/);
    expect(orient).toMatch(/case 6:/);
    expect(orient).toMatch(/case 8:/);
    expect(orient).toMatch(/case 3:/);
    const hub = fs.readFileSync(path.join(__dirname, "public/index.html"), "utf8");
    const suite = fs.readFileSync(path.join(__dirname, "public/suite/index.html"), "utf8");
    expect(hub).toMatch(/exif-orient\.js/);
    expect(suite).toMatch(/exif-orient\.js/);
    expect(hub.indexOf("exif-orient.js")).toBeLessThan(hub.indexOf("enhancements.js"));
    expect(suite.indexOf("exif-orient.js")).toBeLessThan(suite.indexOf("enhancements.js"));
  });
});

describe("Tier 3C — HEIC", () => {
  it("converts a HEIC photo to JPEG and rejects a broken file", async () => {
    const sample = path.join(__dirname, "test", "fixtures", "receipt.heic");
    const jpeg = await jpegFromHeic(fs.readFileSync(sample));
    expect(jpeg[0]).toBe(0xff);
    expect(jpeg[1]).toBe(0xd8);
    const meta = await sharp(jpeg, { failOn: "none" }).metadata();
    expect(meta.orientation == null || meta.orientation === 1).toBe(true);
    await expect(jpegFromHeic(Buffer.from("not-a-photo"))).rejects.toMatchObject({ code: "HEIC_CONVERT" });
  });
});

describe("Tier 3C — missing date is never today", () => {
  it("leaves a date that was not read blank", () => {
    const blank = resolveConfirmDate({}, { date: null, dateNeedsInput: true });
    expect(blank.missing).toBe(true);
    expect(blank.date).toBe("");
    expect(blank.date).not.toBe(TODAY);
    const kept = resolveConfirmDate({}, { date: "2026-11-06", dateNeedsInput: false });
    expect(kept.missing).toBe(false);
    expect(kept.date).toBe("2026-11-06");
    const typed = resolveConfirmDate({ date: "2026-11-08" }, { dateNeedsInput: true });
    expect(typed.date).toBe("2026-11-08");
    expect(resolveConfirmDate({}, null).missing).toBe(false);
  });

  it("flags date for a check and does not warn when the date was read", () => {
    const missing = stampMissingDate({ amount: 65.45, vendor: "City Servo", date: null, fieldConfidence: {} });
    expect(missing.date).toBeNull();
    expect(missing.dateNeedsInput).toBe(true);
    expect(missing.fieldConfidence.date).toBe("low");
    expect(scanQualityReasons(missing)).toContain("date not read");

    const read = buildExpenseSummaryFromText(
      `City Servo Woolloongabba
ABN 66 201 102 013
Date: 06/11/2026 16:55
TAX INVOICE
UNLEADED 95 35.00L @ 1.870
FUEL $65.45
TOTAL $65.45
GST INCLUDED $5.95`
    );
    stampMissingDate(read);
    expect(read.date).toBe("2026-11-06");
    expect(read.dateNeedsInput).toBe(false);
    expect(read.amount).toBeCloseTo(65.45, 2);
    expect(read.gstAmount).toBeCloseTo(5.95, 2);
    expect(scanQualityReasons(read)).toEqual([]);
  });

  it("does not keep a year that cannot be a receipt date", () => {
    const text =
      "DOCKET - CASH SALE o Micks Mobile Welding Bate 7Nlsv-2026 ABT 66 9.20 334 455 TOTAL $250.00 HIT nebuded %.2.2.73";
    const { summary, date } = settledDate(text);
    expect(date == null || date !== TODAY).toBe(true);
    expect(summary.date == null || summary.date !== TODAY).toBe(true);
    if (date) expect(date.startsWith("2073")).toBe(false);
  });
});

describe("Tier 3C — GST is not the total, and faded reads", () => {
  it("does not take $20 GST as a $220 total, or $5 GST as a $55 total", () => {
    expect(
      preferTotalNotGst({ amount: 20, gst: 20, candidates: [220, 132, 55, 33, 20], text: "TOTAL $20 GST $20 $220" })
    ).toEqual({ amount: 220, gst: 20 });
    expect(
      preferTotalNotGst({ amount: 5, gst: 5, candidates: [55, 13.2, 8.8, 5], text: "TOTAL $5 GST $5 $55" })
    ).toEqual({ amount: 55, gst: 5 });
    expect(
      preferTotalNotGst({ amount: 65.45, gst: 5.95, candidates: [65.45, 5.95], text: "TOTAL $65.45 GST $5.95" }).amount
    ).toBe(65.45);
    expect(
      preferTotalNotGst({
        amount: 22.6,
        gst: 1.1,
        candidates: [22.6, 1.1],
        text: "TOTAL $22.60 GST $1.10 GST-free yoghurt",
      }).amount
    ).toBe(22.6);
  });

  it("reads the payable total when the TOTAL label was copied from the GST line", () => {
    const row = buildExpenseSummaryFromText(
      `Redgum Hardware
HSS drill bits (set) $33.00
Adjustable wrench $55.00
Safety boots $132.00
$220.00
TOTAL $20.00
GST INCLUDED $20.00`
    );
    expect(row.amount).toBe(220);
    expect(row.gstAmount).toBe(20);
    expect(row.suggestedCategory).toBe("tools_equipment");
  });

  it("repairs one misread litre so the pump price still matches the total", () => {
    expect(repairLitresAgainstPrice(339, 2.09, 689.7)).toBe(330);
    expect(repairLitresAgainstPrice(40.6, 1.925, 77)).toBe(40);
    expect(repairLitresAgainstPrice(35, 1.87, 65.45)).toBe(35);
    const row = buildExpenseSummaryFromText(
      `Cedar Ridge Diesel Gatton
DIESEL 339.00L @ 2.090
TOTAL $689.70
GST INCLUDED $62.70`
    );
    expect(row.amount).toBeCloseTo(689.7, 2);
    expect(row.dieselLitres).toBe(330);
    expect(row.fuelType).toBe("diesel");
  });

  it("reads the handwritten docket total, GST, vendor and repairs category", () => {
    const text = `DOCKET - CASH SALE
o Micks Mobile Welding
Job: crack repair, bullbar bracket
ABT 66 9.20 334 455
TOTAL $250.00
HIT nebuded %.2.2.73
Paid cash`;
    const row = buildExpenseSummaryFromText(text);
    expect(row.vendor).toBe("Mick's Mobile Welding");
    expect(row.amount).toBe(250);
    expect(row.gstAmount).toBeCloseTo(22.73, 2);
    expect(row.suggestedCategory).toBe("repairs_maintenance");
    expect(String(guessAbn(text)).replace(/\D/g, "")).toBe("66920334455");
    expect(row.date == null || row.date !== TODAY).toBe(true);
  });

  it("turns a clipped car-park name into Queen Street Car Park", () => {
    const row = buildExpenseSummaryFromText(
      `teen Street Car Park pt
ABN 57.667.788.900
Date: 2026-11-07
TOTAL $22.00
GST INCLUDED $2.00`
    );
    expect(row.vendor).toBe("Queen Street Car Park");
    expect(row.amount).toBe(22);
    expect(row.date).toBe("2026-11-07");
    expect(row.suggestedCategory).toBe("parking_tolls");
    expect(scanQualityReasons(stampMissingDate(row))).toEqual([]);
  });
});

describe("Tier 3C — near-illegible re-shoot", () => {
  it("asks for a new photo instead of keeping a nonsense amount", () => {
    expect(
      scanNeedsReshoot({
        amount: 3,
        vendor: "BERant iv",
        rawText: "Sat aad EL BRR eh ye BRE steak dinne 3 Lemonade",
      })
    ).toBe(true);
    expect(
      scanNeedsReshoot({
        amount: 3407,
        vendor: "Night Owl",
        rawText: "Night Owl DIESEL Coomera ABN TA 1760 3407.00",
      })
    ).toBe(true);
    expect(
      scanNeedsReshoot({
        amount: null,
        rawText: "Jad rl SHC ula TY RR",
      })
    ).toBe(true);
    expect(
      scanNeedsReshoot({
        amount: 65.45,
        vendor: "City Servo Woolloongabba",
        rawText: "City Servo Woolloongabba TOTAL $65.45 GST INCLUDED $5.95 UNLEADED 35.00L",
      })
    ).toBe(false);
    expect(scanNeedsReshoot({ amount: null, rawText: "" })).toBe(false);
    expect(isGarbageVendorName("art bananiitl (-t Rees")).toBe(true);
    expect(looksLikeJunkVendor("art bananiitl (-t Rees")).toBe(true);
    expect(looksLikeJunkVendor("Joe's Roadhouse")).toBe(false);
    expect(looksLikeJunkVendor("Redgum Hardware")).toBe(false);
    expect(
      scanNeedsReshoot({
        amount: null,
        vendor: "art bananiitl (-t Rees",
        rawText: "art bananiitl (-t Rees faded smear hardware docket extra words",
      })
    ).toBe(true);
    expect(
      scanNeedsReshoot({
        amount: null,
        vendor: "Redgum Hardware",
        date: "2026-11-07",
        rawText: "Redgum Hardware\nHSS drill bits\nAdjustable wrench\nSafety boots\nDate 07/11/2026",
      })
    ).toBe(false);

    const faded = settleUnreadScan({
      amount: null,
      date: null,
      vendorAbn: "",
      vendor: "art bananiitl (-t Rees",
      entity: "art bananiitl (-t Rees",
      rawText: "art bananiitl (-t Rees faded smear hardware docket",
      notes: "No dollar total detected automatically — enter the total from the document.",
      ocrSource: "tesseract",
    });
    expect(faded.reshoot).toBe(true);
    expect(faded.vendor).toBe("");
    expect(faded.entity).toBe("");
    expect(faded.amount).toBeNull();
    expect(faded.notes).toBe(RESHOOT_NOTE);
    expect(faded.ocrSource).toBe("unreadable");

    const guessed = settleUnreadScan({
      ocrSource: "unreadable",
      notes: "Couldn't read this receipt, try again or enter manually",
      vendor: "Jira",
      entity: "Jira",
      payer: "Jira",
      amount: null,
      date: null,
      vendorAbn: "",
      rawText: "",
    });
    expect(guessed.vendor).toBe("");
    expect(guessed.entity).toBe("");
    expect(guessed.payer).toBe("");
    expect(guessed.notes).toMatch(/Couldn't read this receipt/);

    const kept = settleUnreadScan({
      amount: 65.45,
      vendor: "City Servo Woolloongabba",
      date: "2026-11-06",
      vendorAbn: "66 201 102 013",
      rawText: "City Servo Woolloongabba TOTAL $65.45 GST INCLUDED $5.95",
      notes: "Confirm the total below.",
      ocrSource: "tesseract",
    });
    expect(kept.vendor).toBe("City Servo Woolloongabba");
    expect(kept.reshoot).not.toBe(true);
    expect(kept.amount).toBe(65.45);
    const src = fs.readFileSync(path.join(__dirname, "lib/receipt-ocr.js"), "utf8");
    expect(src).toMatch(/Never use today's date/);
    expect(src).toMatch(/GST line is not the total/);
    expect(src).toMatch(/too blurry, dark or faded/);
    const ui = fs.readFileSync(path.join(__dirname, "public/enhancements.js"), "utf8");
    expect(ui).toMatch(new RegExp(RESHOOT_NOTE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    expect(ui).toMatch(/Photo needs a retake/);
    expect(ui).toMatch(/Date was not read/);
  });
});
