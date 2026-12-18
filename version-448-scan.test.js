/**
 * Version 4.48: the four misses from the live 4.47 check.
 * GST one-digit slip, next-line ABN kept across a blank Vision read,
 * invoice date ahead of a due date, and the Suite insurance label.
 */
const fs = require("fs");
const path = require("path");

const { gstAmountFromText, reconcileFullyTaxableGst } = require("./lib/income-invoice");
const { buildExpenseSummaryFromText, guessAbn } = require("./lib/local-receipt-ocr");
const { mergeOcrResults } = require("./lib/receipt-ocr");
const { applyAbnEntityPairing } = require("./lib/abn-entity");
const { resolveDocumentDate, extractLabeledInvoiceDate } = require("./lib/aus-date");
const { canonicalCategoryId, officialCategoryLabel } = require("./lib/official-categories");
const { categorizeExpense } = require("./lib/product-category-rules");

const NOW = new Date("2026-12-17T00:00:00Z");

describe("Version 4.48 GST reconciliation", () => {
  const fuel = `City Servo Woolloongabba
Date: 06/11/2026
Unleaded 95 35.00L @ 1.870
GST registered
TOTAL $65.45
GST $5.85`;

  it("snaps a one-digit GST miss to total/11 on a fully taxable receipt", () => {
    expect(reconcileFullyTaxableGst({ total: 65.45, gst: 5.85, text: fuel, gstRegistered: true })).toBe(5.95);
    expect(gstAmountFromText(fuel, 65.45)).toBe(5.95);
    const summary = buildExpenseSummaryFromText(fuel);
    expect(summary.amount).toBe(65.45);
    expect(summary.gstAmount).toBe(5.95);
  });

  it("keeps a mixed GST-free receipt on the printed GST", () => {
    const mixed = `Freshway Grocer
Date: 12/10/2026
Bread 5.50
GST-free apples 12.00
GST 1.60
TOTAL 31.10`;
    expect(gstAmountFromText(mixed, 31.1)).toBe(1.6);
    expect(buildExpenseSummaryFromText(mixed).gstAmount).toBe(1.6);
    expect(
      reconcileFullyTaxableGst({ total: 31.1, gst: 1.6, text: mixed, gstRegistered: true })
    ).toBe(1.6);
  });

  it("uses Vision GST only until it is one digit off a clean total/11", () => {
    const merged = mergeOcrResults(
      {
        ocrSource: "openai",
        vendor: "City Servo Woolloongabba",
        amount: 65.45,
        gst: 5.85,
        gstAmount: 5.85,
        date: "2026-11-06",
        rawText: "",
        gstRegistered: true,
      },
      {
        ocrSource: "tesseract",
        amount: 65.45,
        gst: 5.95,
        gstAmount: 5.95,
        rawText: fuel,
        gstRegistered: true,
      }
    );
    expect(merged.gstAmount).toBe(5.95);
    expect(merged.gst).toBe(5.95);
  });
});

describe("Version 4.48 ABN merge", () => {
  const nextLine = `Roadhouse Parts QLD
ABN
68 511 882 244
Invoice date 07/11/2026
Due date 21/11/2026
GST 26.00
Total 286.00`;

  it("reads an ABN printed on the line after the label", () => {
    expect(String(guessAbn("ABN\n68 511 882 244")).replace(/\s/g, "")).toBe("68511882244");
    expect(String(guessAbn("ABN\n68 511\n882 244")).replace(/\s/g, "")).toBe("68511882244");
    const row = buildExpenseSummaryFromText(nextLine);
    expect(String(row.vendorAbn).replace(/\s/g, "")).toBe("68511882244");
  });

  it("keeps a checksummed Tesseract ABN when Vision returns a blank ABN", () => {
    const local = buildExpenseSummaryFromText(nextLine);
    const merged = mergeOcrResults(
      {
        ocrSource: "openai",
        vendor: "Roadhouse Parts QLD",
        vendorAbn: "",
        amount: 286,
        date: "2026-11-21",
        rawText: "Roadhouse Parts QLD\nDue date 21/11/2026",
      },
      { ...local, ocrSource: "tesseract" }
    );
    expect(String(merged.vendorAbn).replace(/\s/g, "")).toBe("68511882244");
    applyAbnEntityPairing(merged, "expense");
    expect(String(merged.vendorAbn).replace(/\s/g, "")).toBe("68511882244");
  });

  it("fills the ABN from the text when both readers leave it blank", () => {
    const merged = mergeOcrResults(
      { ocrSource: "openai", vendorAbn: null, amount: 286, rawText: "" },
      { ocrSource: "tesseract", vendorAbn: "", amount: 286, rawText: nextLine }
    );
    expect(String(merged.vendorAbn).replace(/\s/g, "")).toBe("68511882244");
  });
});

describe("Version 4.48 invoice date over due date", () => {
  const tyres = `Pacific Tyre Co Pty Ltd
Invoice date Due date
11/11/2026 25/11/2026
Total due $1,540.00`;
  const parts = `Roadhouse Parts QLD
Invoice date: 07/11/2026
Payment due: 21/11/2026
Total 286.00`;

  it("labels the first date after an Invoice date / Due date header as the invoice date", () => {
    expect(extractLabeledInvoiceDate(tyres, NOW)).toBe("2026-11-11");
    expect(extractLabeledInvoiceDate(parts, NOW)).toBe("2026-11-07");
    expect(resolveDocumentDate({ ocrDate: "2026-11-25", rawText: tyres, now: NOW })).toBe("2026-11-11");
    expect(resolveDocumentDate({ ocrDate: "2026-11-21", rawText: parts, now: NOW })).toBe("2026-11-07");
  });

  it("does not let a Vision due date replace a labelled invoice date", () => {
    const tyresMerged = mergeOcrResults(
      { ocrSource: "openai", date: "2026-11-25", amount: 1540, rawText: "Due date 25/11/2026" },
      { ocrSource: "tesseract", date: "2026-11-11", amount: 1540, rawText: tyres }
    );
    expect(tyresMerged.date).toBe("2026-11-11");
    const partsMerged = mergeOcrResults(
      { ocrSource: "openai", date: "2026-11-21", amount: 286, vendorAbn: "" },
      { ocrSource: "tesseract", date: "2026-11-07", amount: 286, rawText: parts }
    );
    expect(partsMerged.date).toBe("2026-11-07");
  });
});

describe("Version 4.48 Suite insurance category", () => {
  it("maps insurance phrases to the Suite business-insurance label", () => {
    for (const raw of ["insurance business", "insurance_business", "Business insurance", "business_insurance"]) {
      expect(canonicalCategoryId(raw)).toBe("insurance_business");
      expect(officialCategoryLabel(raw, "suite")).toBe("Business insurance");
    }
    expect(canonicalCategoryId("parking")).toBe("parking_tolls");
    expect(officialCategoryLabel("Cost of managing tax affairs", "suite")).toBe("Cost of managing tax affairs");
  });

  it("files a business insurance invoice as insurance_business for Suite", () => {
    const text = `Pioneer Commercial Insurance
Public liability & professional indemnity
Total $2,475.00
GST $225.00`;
    expect(
      categorizeExpense({ product: "suite", vendor: "Pioneer Commercial Insurance", text, suggested: "insurance business" })
        .category
    ).toBe("insurance_business");
    const merged = mergeOcrResults(
      { ocrSource: "openai", suggestedCategory: "insurance business", amount: 2475, gst: 225 },
      { ocrSource: "tesseract", suggestedCategory: "other_work", amount: 2475, rawText: text }
    );
    expect(merged.suggestedCategory).toBe("insurance_business");
    expect(officialCategoryLabel(merged.suggestedCategory, "suite")).toBe("Business insurance");
  });

  it("renders the Suite option with the Business insurance label, not the raw slug", () => {
    const src = fs.readFileSync(path.join(__dirname, "public/enhancements.js"), "utf8");
    expect(src).toMatch(/insurance business/);
    expect(src).toMatch(/Business insurance/);
    expect(src).toMatch(/haulageOfficialCategoryLabel/);
    expect(src).not.toMatch(/<option value="\$\{esc\(id\)\}" selected>\$\{esc\(id\)\}<\/option>/);
  });
});
