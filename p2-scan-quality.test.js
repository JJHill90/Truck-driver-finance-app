/**
 * P2 scanner quality: deskew, shared categories, Australian dates,
 * issuer vs bill-to, diesel-only litres, negative credit notes,
 * and compliance when a scan is not safe to call within policy.
 */
const sharp = require("sharp");
const { auLocalIsoDate } = require("./lib/au-local-date");
const { detectSkewDegrees, straightenReceiptPhoto } = require("./lib/receipt-deskew");
const {
  canonicalCategoryId,
  officialCategoryLabel,
} = require("./lib/official-categories");
const { presentExpenseLabel } = require("./lib/report-present");
const { listMenuCategories } = require("./lib/expense-menu");
const { listMenuCategories: suiteMenu } = require("./lib/suite/menus");
const { resolveDocumentDate } = require("./lib/aus-date");
const { buildExpenseSummaryFromText, guessDate } = require("./lib/local-receipt-ocr");
const { parseTaxInvoice, applyTaxInvoiceToOcr, vendorFromIssuer } = require("./lib/income-invoice");
const { assessExpenseCompliance } = require("./lib/document-breakdown");
const { assessSuiteExpenseCompliance } = require("./lib/suite/breakdown");
const { applyScanQualityCompliance } = require("./lib/scan-quality");

const NOW = new Date("2026-12-17T02:00:00Z");

function linedRaw(width, height) {
  const raw = Buffer.alloc(width * height, 255);
  for (let y = 36; y < height - 24; y += 14) {
    for (let x = 28; x < width - 28; x += 1) raw[y * width + x] = 0;
  }
  return raw;
}

async function linedPng(angle) {
  const width = 360;
  const height = 260;
  const base = await sharp(linedRaw(width, height), {
    raw: { width, height, channels: 1 },
  })
    .png()
    .toBuffer();
  if (!angle) return base;
  return sharp(base).rotate(angle, { background: "#ffffff" }).png().toBuffer();
}

describe("P2 deskew before OCR", () => {
  it("leaves an upright receipt untouched", async () => {
    const upright = await linedPng(0);
    const sample = await sharp(upright).greyscale().raw().toBuffer({ resolveWithObject: true });
    expect(detectSkewDegrees(sample.data, sample.info.width, sample.info.height)).toBe(0);
    const out = await straightenReceiptPhoto(upright);
    expect(out.equals(upright)).toBe(true);
  });

  it("straightens a page rotated between 5 and 20 degrees", async () => {
    for (const angle of [8, 15, -12]) {
      const turned = await linedPng(angle);
      const straight = await straightenReceiptPhoto(turned);
      const sample = await sharp(straight).greyscale().raw().toBuffer({ resolveWithObject: true });
      const residual = detectSkewDegrees(sample.data, sample.info.width, sample.info.height);
      expect(Math.abs(residual)).toBeLessThan(2.5);
    }
  });
});

describe("P2 shared categories", () => {
  it("maps Hub parking slugs and the old toll label onto one official name", () => {
    expect(canonicalCategoryId("parking")).toBe("parking_tolls");
    expect(canonicalCategoryId("Tolls & road user charges")).toBe("parking_tolls");
    expect(officialCategoryLabel("parking_tolls", "haulage")).toBe("Parking tolls & road charges");
    expect(presentExpenseLabel("parking_tolls", "haulage")).toBe("Parking tolls & road charges");
    const menu = listMenuCategories().find((row) => row.id === "parking_tolls");
    expect(menu.label).toBe("Parking tolls & road charges");
    const scanned = buildExpenseSummaryFromText("CityPark Brisbane\nParking\nDate: 20/10/2026\nGST 1.50\nTOTAL 16.50");
    expect(scanned.suggestedCategory).toBe("parking_tolls");
  });

  it("uses the Suite label instead of the raw parking or tax_affairs slug", () => {
    expect(officialCategoryLabel("parking", "suite")).toBe("Parking, tolls & road charges (work)");
    expect(officialCategoryLabel("tax_affairs", "suite")).toBe("Cost of managing tax affairs");
    expect(presentExpenseLabel("tax_affairs", "suite")).toBe("Cost of managing tax affairs");
    const menu = suiteMenu("sole_trader").find((row) => row.id === "parking_tolls");
    expect(menu.label).toBe("Parking, tolls & road charges (work)");
    const accountant = buildExpenseSummaryFromText("Accountant tax invoice\nTotal 550.00\nGST 50.00");
    expect(accountant.suggestedCategory).toBe("tax_affairs");
    expect(officialCategoryLabel(accountant.suggestedCategory, "suite")).toBe("Cost of managing tax affairs");
  });
});

describe("P2 Australian dates", () => {
  it("uses the Brisbane and Sydney calendar day, not the UTC date", () => {
    const morning = new Date("2026-12-16T18:30:00Z");
    expect(morning.toISOString().slice(0, 10)).toBe("2026-12-16");
    expect(auLocalIsoDate(morning, "Australia/Brisbane")).toBe("2026-12-17");
    expect(auLocalIsoDate(morning, "Australia/Sydney")).toBe("2026-12-17");
  });

  it("reads DD/MM/YYYY, DD MMM YYYY and ISO, and keeps the printed October day", () => {
    expect(guessDate("08/10/2026")).toBe("2026-10-08");
    expect(guessDate("12 October 2026")).toBe("2026-10-12");
    expect(guessDate("2026-10-18")).toBe("2026-10-18");
    const docs = [
      ["Bunnings Warehouse\nDate: 08/10/2026\nDue: 12/11/2026\nTOTAL 467.50", "2026-10-08"],
      ["Freshway Grocer\nDate: 12 October 2026\nPrinted 03/11/2026\nTOTAL 31.10", "2026-10-12"],
      ["Riverbank Handyman\nInvoice date: 15/10/2026\nDue date: 15/11/2026\nTOTAL 220.00", "2026-10-15"],
      ["CityPark Brisbane\nEntry: 20/10/2026\nExit: 01/11/2026\nTOTAL 16.50", "2026-10-20"],
      ["Officeworks\nTAX CREDIT NOTE\nDate: 22/10/2026\nAdjustment 21/11/2026\nTOTAL 121.00", "2026-10-22"],
      ["Invoice date: 2026-10-18\nDue date: 15/11/2026\nTOTAL 2420.00", "2026-10-18"],
    ];
    for (const [text, iso] of docs) {
      expect(resolveDocumentDate({ rawText: text, ocrDate: null, now: NOW })).toBe(iso);
    }
  });

  it("flags a missing date or vendor instead of inventing one", () => {
    const blank = buildExpenseSummaryFromText("TOTAL 18.00");
    expect(blank.date).toBeNull();
    expect(blank.dateNeedsInput).toBe(true);
    expect(blank.vendorNeedsInput).toBe(true);
    expect(blank.confidence).toBe("low");
  });
});

describe("P2 issuer, payer, litres, credit notes and GST", () => {
  it("takes the vendor from the issuer, not Bill to", () => {
    const text = `TAX INVOICE
From: Bunnings Warehouse
Bill to: Alex Driver
Date: 08/10/2026
Drill
GST 42.50
TOTAL 467.50`;
    expect(vendorFromIssuer(text)).toMatch(/Bunnings/);
    const summary = buildExpenseSummaryFromText(text);
    expect(summary.vendor).toMatch(/Bunnings/);
    expect(summary.vendor).not.toMatch(/Alex Driver/);
  });

  it("puts the business on an income invoice, not the priced line", () => {
    const text = `TAX INVOICE
Bookkeeping and BAS prep Oct 2026 40 h $55.00 $2,200.00
Invoice date: 18 October 2026
Due date: 15 November 2026
Bill to
Northside Consulting
Harbour Street Consulting
ABN 53 004 085 616
GST 220.00
Total 2420.00`;
    const parsed = parseTaxInvoice(text, { product: "suite", entityType: "sole_trader" });
    expect(parsed.issuer).toBe("Harbour Street Consulting");
    expect(parsed.payer).toBe("Harbour Street Consulting");
    expect(parsed.entity).toBe("Harbour Street Consulting");
    expect(parsed.issuer).not.toMatch(/Bookkeeping/);
    expect(parsed.date).toBe("2026-10-18");
    expect(parsed.dueDate).toBe("2026-11-15");
    const ocr = applyTaxInvoiceToOcr({ rawText: text, payer: parsed.lineItems[0], entity: parsed.lineItems[0] }, {
      product: "suite",
    });
    expect(ocr.entity).toBe("Harbour Street Consulting");
    expect(ocr.payer).not.toMatch(/\$55/);
  });

  it("reads diesel litres only on a fuel purchase", () => {
    const diesel = buildExpenseSummaryFromText("Outback Diesel\nDIESEL 400.00 L\nTOTAL 836.00\nGST 76.00");
    expect(diesel.dieselLitres).toBe(400);
    for (const text of [
      "Bunnings Warehouse\nPaint 2 L\nTOTAL 40.00",
      "Freshway Grocer\nMilk 2 L\nTOTAL 31.10",
      "CityPark Brisbane\nParking 2 hours\nTOTAL 16.50",
      "Riverbank Handyman\nLabour\nTOTAL 220.00",
      "Gateway Tolling\nToll\nTOTAL 18.40",
      "Officeworks\nA4 paper\nTOTAL 48.00",
    ]) {
      expect(buildExpenseSummaryFromText(text).dieselLitres).toBeNull();
    }
  });

  it("prefills a credit note total and GST as negative", () => {
    const credit = buildExpenseSummaryFromText(
      "Officeworks\nTAX CREDIT NOTE\nDate: 22/10/2026\nGST 11.00\nTOTAL 121.00"
    );
    expect(credit.creditNote).toBe(true);
    expect(credit.amount).toBe(-121);
    expect(credit.gstAmount).toBe(-11);
  });

  it("keeps the printed mixed GST and does not treat total equal to GST as valid", () => {
    const fresh = buildExpenseSummaryFromText(
      "Freshway Grocer\nDate: 12/10/2026\nBread 5.50\nGST-free apples 12.00\nGST 1.60\nTOTAL 31.10"
    );
    expect(fresh.amount).toBe(31.1);
    expect(fresh.gstAmount).toBe(1.6);
    expect(fresh.gstRegistered).toBe(true);
    const river = buildExpenseSummaryFromText(
      "Riverbank Handyman\nNot GST registered\nInvoice date: 15/10/2026\nGST 0.00\nTOTAL 220.00"
    );
    expect(river.gstAmount).toBe(0);
    expect(river.gstRegistered).toBe(false);
    const impossible = buildExpenseSummaryFromText("Cafe\nDate: 01/10/2026\nGST 4.00\nTOTAL 4.00");
    expect(impossible.totalEqualsGst).toBe(true);
    expect(impossible.amountNeedsCheck).toBe(true);
  });
});

describe("P2 compliance does not say within policy when the scan is weak", () => {
  it("flags low confidence, a missing date and total equal to GST", () => {
    const low = assessExpenseCompliance(
      { amount: 40, suggestedCategory: "other_work", confidence: "low", date: "2026-10-12", vendor: "Freshway" },
      "2026-27"
    );
    expect(low.status).not.toBe("within_policy");
    expect(low.statusLabel).not.toMatch(/Within ATO policy/);
    expect(low.checks.some((row) => row.name === "Scan quality")).toBe(true);

    const missing = assessSuiteExpenseCompliance(
      { amount: 31.1, gstAmount: 1.6, dateNeedsInput: true, vendorNeedsInput: true, suggestedCategory: "other_work" },
      "2026-27",
      {}
    );
    expect(missing.status).toBe("review");
    expect(missing.statusLabel).toBe("Needs review");

    const wrapped = applyScanQualityCompliance({
      amount: 4,
      gstAmount: 4,
      totalEqualsGst: true,
      compliance: { status: "within_policy", statusLabel: "Within ATO policy", summary: "Expense: Within ATO policy.", checks: [] },
    });
    expect(wrapped.compliance.status).toBe("review");
    expect(wrapped.compliance.summary).not.toMatch(/Within ATO policy/);
  });
});
