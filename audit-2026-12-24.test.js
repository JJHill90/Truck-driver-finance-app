/**
 * 22–23 Dec 2026 audit follow-up: medium-fade mixed GST, heavy-photo
 * garbage-field suppression, and handwritten docket polish.
 */
const fs = require("fs");
const path = require("path");
const {
  isGarbageVendorName,
  isGarbledLineDescription,
  repairOcrKeywords,
} = require("./lib/ocr-keywords");
const { buildExpenseSummaryFromText, guessDate } = require("./lib/local-receipt-ocr");
const { settleUnreadScan, scanNeedsReshoot, RESHOOT_NOTE } = require("./lib/scan-quality");
const { resolveDocumentDate } = require("./lib/aus-date");

const HAND_OCR = `DOCKET - CASH SALE
Micks Mobile Welding
Job crack repair, bullbar bracket
Date: 8 Nov 2026
ABIL 66 920 334 455
Folbovr 2 Pro O $490 $/90.00
My wine / data %70.00
TOTAL $250.00
HIT included %2.2.73
Paid cash
Signed: Mick`;

const HARTLEY_FADE = `Hartley Fresh Market
ABN 36 778 899 001
Date: 02/11/2026 09:14
TAX INVOICE
Receipt 33901
Milk $6.00
Apples (GST-free) $4.50
Yoghurt (GST-free) $5.50
Dish soap $5.50
Bin bags $1.10
GST-FREE $10.00
TAXABLE $12.60
TOTAL $22.60
GST INCLUDED $1.10
EFTPOS ****2281`;

const HARTLEY_GLUED_TOTAL = HARTLEY_FADE.replace("TOTAL $22.60", "TOTAL 422.60");

describe("24 Dec OCR — garbage vendor and date suppression", () => {
  it("rejects Includes, salad names, and GST fragments as vendors", () => {
    expect(isGarbageVendorName("1 Includes")).toBe(true);
    expect(isGarbageVendorName("Includes")).toBe(true);
    expect(isGarbageVendorName("EERE RELY LC pair")).toBe(true);
    expect(isGarbageVendorName("PRES gu ACH")).toBe(true);
    expect(isGarbageVendorName("Hartley Fresh Market")).toBe(false);
    expect(isGarbageVendorName("Lakeview Fuels Capalaba")).toBe(false);
    const lake = settleUnreadScan({
      vendor: "1 Includes",
      amount: null,
      date: null,
      rawText: "JAX INVOICE\n1 INCLUDES\nS nleaded 81 46.00L 1.925",
    });
    expect(lake.vendor).toBe("");
    const hartley = settleUnreadScan({
      vendor: "EERE RELY LC pair",
      amount: null,
      date: "2026-10-01",
      rawText: "EERE RELY LC pair\nSIUTAL Hat\nREL pf",
    });
    expect(hartley.vendor).toBe("");
    expect(hartley.date).toBeNull();
  });

  it("does not classify unclear or unleaded fuel as diesel", () => {
    expect(repairOcrKeywords("S nleaded 81 40.00L 1.925")).toMatch(/UNLEADED/);
    const unleaded = buildExpenseSummaryFromText(
      "Lakeview Fuels Capalaba\nUnleaded 91 40.00L @ 1.925\nTOTAL $77.00\nGST INCLUDED $7.00"
    );
    expect(unleaded.fuelType).toBe("unleaded");
    const unclear = buildExpenseSummaryFromText("Servo docket\nFUEL 40.00L 1.925\nTOTAL $77.00");
    expect(unclear.fuelType).not.toBe("diesel");
    const garbled = buildExpenseSummaryFromText(
      "JAX INVOICE\nRECEIPT 202338\nS nleaded 81 46.00L 1.925\nTAL Er\n1 INCLUDES"
    );
    expect(garbled.fuelType).toBe("unleaded");
    expect(garbled.vendor || "").not.toMatch(/includes/i);
    expect(garbled.amount).toBeNull();
  });

  it("leaves the date blank on a retake or unreadable heavy HEIC toll scan", () => {
    const settled = settleUnreadScan({
      vendor: "PRES gu ACH",
      date: "2026-10-01",
      amount: null,
      rawText: "PRES gu ACH\nBEEN: 01/16/2020\nete: 31/16/2026\nSAX INVOICE",
      notes: "No dollar total detected automatically — enter the total from the document.",
    });
    expect(settled.date).toBeNull();
    expect(settled.vendor).toBe("");
    const reshoot = settleUnreadScan({
      vendor: "Eastern Motorway Tolling",
      date: "2026-10-01",
      amount: 55,
      gst: 5,
      rawText: "too blurry",
      notes: RESHOOT_NOTE,
      reshoot: true,
    });
    expect(reshoot.amount).toBeNull();
    expect(reshoot.date).toBeNull();
    expect(scanNeedsReshoot({ amount: null, rawText: "EERE RELY LC pair SIUTAL Hat REL pf" })).toBe(true);
  });
});

describe("24 Dec OCR — mixed GST fade and handwritten docket", () => {
  it("reads Hartley mixed-GST total, GST, registration and line items", () => {
    const row = buildExpenseSummaryFromText(HARTLEY_FADE);
    expect(row.vendor).toMatch(/Hartley Fresh/);
    expect(row.date).toBe("2026-11-02");
    expect(row.amount).toBeCloseTo(22.6, 2);
    expect(row.gstAmount).toBeCloseTo(1.1, 2);
    expect(row.gstRegistered).toBe(true);
    expect((row.lineItems || []).some((item) => /milk/i.test(item.description || ""))).toBe(true);
    expect((row.lineItems || []).some((item) => /apples/i.test(item.description || ""))).toBe(true);
    const glued = buildExpenseSummaryFromText(HARTLEY_GLUED_TOTAL);
    expect(glued.amount).toBeCloseTo(22.6, 2);
    expect(glued.gstAmount).toBeCloseTo(1.1, 2);
  });

  it("reads the handwritten 8 Nov date and drops garbled line descriptions", () => {
    expect(guessDate("Date: 8 Nov 2026")).toBe("2026-11-08");
    expect(guessDate("Date: 7Nov-2026")).toBe("2026-11-07");
    expect(resolveDocumentDate({ ocrDate: null, rawText: "Date: 8 Nov 2026", purpose: "expense" })).toBe(
      "2026-11-08"
    );
    expect(isGarbledLineDescription("Folbovr 2 Pro O $490 $/")).toBe(true);
    expect(isGarbledLineDescription("wine / data %")).toBe(true);
    expect(isGarbledLineDescription("Labour 2 hrs")).toBe(false);
    const row = buildExpenseSummaryFromText(HAND_OCR);
    expect(row.vendor).toBe("Mick's Mobile Welding");
    expect(row.amount).toBe(250);
    expect(row.gstAmount).toBeCloseTo(22.73, 2);
    expect(row.date).toBe("2026-11-08");
    const descriptions = (row.lineItems || []).map((item) => item.description).join(" | ");
    expect(descriptions).not.toMatch(/Folbovr|wine \/ data|HIT included|E TOTAL/i);
    expect(descriptions).toMatch(/Labour|Mig wire/i);
  });
});

const samples = "/cursor/stores/bot/tier3c-samples";
const hasSamples = fs.existsSync(path.join(samples, "22_handwritten_docket.png"));

(hasSamples ? describe : describe.skip)("24 Dec OCR — staged degraded photos", () => {
  async function scanSample(file) {
    const { bakeExifOrientation } = require("./lib/scan-orient");
    const { extractReceiptData } = require("./lib/receipt-ocr");
    const { jpegFromHeic } = require("./lib/heic-image");
    let buf = fs.readFileSync(path.join(samples, file));
    let mime = file.endsWith(".png") ? "image/png" : "image/jpeg";
    if (file.endsWith(".heic")) {
      buf = await jpegFromHeic(buf);
      mime = "image/jpeg";
    }
    const upright = await bakeExifOrientation(buf);
    const ocr = settleUnreadScan(
      await extractReceiptData(null, `data:${mime};base64,${upright.toString("base64")}`, mime, file, {
        purpose: "expense",
        visionMode: "off",
      })
    );
    return ocr;
  }

  it("reads the handwritten docket date and keeps purchase lines readable", async () => {
    const row = await scanSample("22_handwritten_docket.png");
    expect(row.vendor).toMatch(/Mick's Mobile Welding/);
    expect(row.amount).toBe(250);
    expect(Number(row.gstAmount ?? row.gst)).toBeCloseTo(22.73, 2);
    expect(row.date).toBe("2026-11-08");
    const descriptions = (row.lineItems || []).map((item) => item.description).join(" | ");
    expect(descriptions).not.toMatch(/Folbovr|wine \/ data|HIT included/i);
  }, 60000);

  it("does not surface garbage vendors or a diesel default on heavy unleaded", async () => {
    const lake = await scanSample("33_lakeview_unleaded_heavy.jpg");
    expect(lake.vendor || "").not.toMatch(/includes/i);
    expect(lake.fuelType || "").not.toBe("diesel");
    if (!(Number(lake.amount) > 0)) {
      expect(lake.amount == null || lake.amountNeedsCheck || lake.reshoot).toBeTruthy();
    } else {
      expect(Number(lake.amount)).toBeCloseTo(77, 1);
      expect(lake.fuelType).toMatch(/unleaded/);
    }
    const hartley = await scanSample("54_hartley_fresh_mixed_gst_near_illegible.jpg");
    expect(hartley.vendor || "").not.toMatch(/EERE RELY/i);
    expect(hartley.vendor || "").toBe("");
    const toll = await scanSample("45_eastern_motorway_tolls_heavy.heic");
    if (toll.reshoot || !(Number(toll.amount) > 0)) {
      expect(toll.date).toBeFalsy();
    }
    const cedar = await scanSample("29_cedar_ridge_diesel_heavy.jpg");
    if (!(Number(cedar.amount) > 0)) {
      expect(cedar.amount == null || cedar.reshoot).toBeTruthy();
    }
    expect(cedar.vendor || "").not.toMatch(/AVOUALE|BBall/i);
  }, 120000);

  it("recovers Hartley medium-fade totals when a staged medium photo is present", async () => {
    const medium = path.join(samples, "52_hartley_fresh_mixed_gst_medium.jpg");
    if (!fs.existsSync(medium)) return;
    const row = await scanSample("52_hartley_fresh_mixed_gst_medium.jpg");
    expect(row.vendor).toMatch(/Hartley Fresh/);
    expect(row.date).toBe("2026-11-02");
    expect(Number(row.amount)).toBeCloseTo(22.6, 2);
    expect(Number(row.gstAmount ?? row.gst)).toBeCloseTo(1.1, 2);
    expect(row.gstRegistered).toBe(true);
    expect((row.lineItems || []).length).toBeGreaterThan(0);
  }, 60000);
});
