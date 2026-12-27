/**
 * 28 Dec 2026 audit: shared scanner extraction plus GoTaxation Hub Pro
 * Fuel Tax Credit quarter-close and unified category labels.
 */
const fs = require("fs");
const path = require("path");
const { parseTaxInvoice, applyTaxInvoiceToOcr, lineItemsFromText } = require("./lib/income-invoice");
const { parseInvoicePurchaseLines, normalizeIncomeLineItems } = require("./lib/invoice-line-normalize");
const { extractPdfText } = require("./lib/pdf-text");
const { buildExpenseSummaryFromText } = require("./lib/local-receipt-ocr");
const { enrichOcrFromVendors } = require("./lib/vendor-enrichment");
const {
  applyApproveGate,
  applyNotGstRegistered,
  applyLineItemTotalCheck,
  receiptSaysNotGstRegistered,
} = require("./lib/scan-quality");
const { applyFuelLineItems } = require("./lib/fuel-line-items");
const { normalizeExpenseLineItems } = require("./lib/invoice-line-normalize");
const { repairScanFields } = require("./lib/scan-field-repair");
const { stampSuggestedAtoCategory } = require("./lib/suggested-ato-category");
const { slimOcrResultForList } = require("./lib/scan-ocr-present");

const enhSrc = fs.readFileSync(path.join(__dirname, "public/enhancements.js"), "utf8");

const HUB_INVOICE = `TAX INVOICE
From: Western Rim Transport
ABN 53 004 085 616
Invoice No WRT-3001
Invoice date: 07/11/2026
Due date: 15/11/2026
Bill to: Atlas Freight Solutions Pty Ltd
Linehaul Brisbane to Sydney 1 $2,400.00 $2,640.00
Fuel levy 1 $1,200.00 $1,320.00
Waiting time 4 h $150.00 $660.00
Subtotal 4200.00
GST 420.00
Total 4620.00`;

const SUITE_INVOICE = `TAX INVOICE
From: Harbour Street Consulting
ABN 53 004 085 616
Invoice No HSC-2047
Invoice date: 01/11/2026
Due date: 15/11/2026
Bill to: Northside Consulting
Bookkeeping October 1 $800.00 $880.00
BAS preparation 1 $600.00 $660.00
Payroll processing 1 $800.00 $880.00
Subtotal 2200.00
GST 220.00
Total 2420.00`;

const HANDYMAN = `TAX INVOICE
Mick's Handyman Services
ABN 51 824 753 556
Date: 08/11/2026
Not registered for GST
Repair kitchen cupboard door
Total $220.00
GST $0.00
No GST has been charged`;

const LAKEVIEW = `LAKEVIEW FUELS
UNLEADED 91 40.00L Q 76.80
GST INCLUDED 7.00
TOTAL 77.00`;

function readExpense(text, product = "haulage") {
  const summary = buildExpenseSummaryFromText(text);
  const ocr = enrichOcrFromVendors({ ...summary, rawText: text }, [], "expense", product);
  normalizeExpenseLineItems(ocr);
  repairScanFields(ocr);
  applyNotGstRegistered(ocr);
  applyFuelLineItems(ocr);
  applyLineItemTotalCheck(ocr);
  applyApproveGate(ocr);
  stampSuggestedAtoCategory(ocr, { product, purpose: "expense" });
  return ocr;
}

describe("28 Dec — income PDF line items and total-not-read flash", () => {
  it("extracts three priced income invoice lines with amounts", () => {
    const hubItems = lineItemsFromText(HUB_INVOICE);
    expect(hubItems).toHaveLength(3);
    expect(hubItems.map((row) => row.description)).toEqual([
      "Linehaul Brisbane to Sydney",
      "Fuel levy",
      "Waiting time",
    ]);
    expect(hubItems.map((row) => row.amount)).toEqual([2640, 1320, 660]);

    const parsed = parseTaxInvoice(SUITE_INVOICE, { product: "suite" });
    expect(parsed.amount).toBe(2420);
    expect(parsed.gstAmount).toBe(220);
    expect(parsed.lineItems).toHaveLength(3);
    expect(parsed.lineItems.every((row) => row && row.description && row.amount > 0)).toBe(true);
    expect(parseInvoicePurchaseLines(SUITE_INVOICE).map((row) => row.amount)).toEqual([880, 660, 880]);
  });

  it("keeps structured line items on Hub and Suite fixture invoice PDFs", async () => {
    for (const file of ["14-hub-invoice.pdf", "13-suite-invoice.pdf"]) {
      const buf = fs.readFileSync(path.join(__dirname, "test", "fixtures", file));
      const text = await extractPdfText(`data:application/pdf;base64,${buf.toString("base64")}`);
      const ocr = applyTaxInvoiceToOcr(
        { rawText: text, documentType: "income" },
        { product: file.includes("suite") ? "suite" : "haulage" }
      );
      normalizeIncomeLineItems(ocr);
      expect(Number(ocr.amount || ocr.grossTotal)).toBeGreaterThan(0);
      expect(Array.isArray(ocr.lineItems) && ocr.lineItems.length).toBeGreaterThan(0);
      expect(ocr.lineItems[0]).toEqual(
        expect.objectContaining({
          description: expect.stringMatching(file.includes("suite") ? /Accounting services/i : /freight/i),
        })
      );
    }
  });

  it("does not flash total-not-read while a PDF scan is still pending", () => {
    expect(enhSrc).toMatch(/pending: Boolean\(data && data\.ocrPending\)/);
    expect(enhSrc).toMatch(/Reading the document…/);
    expect(enhSrc).toMatch(/height: \{ ideal: 1080 \}/);
    expect(enhSrc).not.toMatch(/ideal: 3840/);
  });
});

describe("28 Dec — explicit Not registered for GST", () => {
  it("treats a clear $0 GST handyman invoice as not registered", () => {
    expect(receiptSaysNotGstRegistered(HANDYMAN)).toBe(true);
    const ocr = readExpense(HANDYMAN);
    expect(Number(ocr.amount)).toBe(220);
    expect(Number(ocr.gstAmount ?? ocr.gst)).toBe(0);
    expect(ocr.gstRegistered).toBe(false);
    expect(ocr.gstUnsure).not.toBe(true);
    expect(String(ocr.approveBlockReason || "")).not.toMatch(/GST-registered/i);
    expect(ocr.lowConfidence).not.toBe(true);
  });
});

describe("28 Dec — line-item sum vs receipt total", () => {
  it("flags a $76.80 fuel line against a $77.00 total", () => {
    const ocr = {
      amount: 77,
      gstAmount: 7,
      rawText: LAKEVIEW,
      lineItems: [{ description: "UNLEADED 91 40.00L Q", amount: 76.8 }],
    };
    applyLineItemTotalCheck(ocr);
    expect(ocr.lineItemTotalMismatch).toBe(true);
    expect(ocr.lineItemSum).toBe(76.8);
    expect(ocr.lineItemMismatchWarning).toMatch(/76\.80/);
    expect(ocr.lineItemMismatchWarning).toMatch(/77\.00/);
    applyApproveGate(ocr);
    expect(ocr.approveBlocked).toBe(true);
    expect(ocr.approveBlockReason).toMatch(/line items/i);
    const slim = slimOcrResultForList(ocr);
    expect(slim.lineItemTotalMismatch).toBe(true);
    expect(slim.lineItemMismatchWarning).toMatch(/Line items add to/);
  });

  it("allows a one-cent rounding difference", () => {
    const ocr = {
      amount: 77,
      gstAmount: 7,
      lineItems: [{ description: "UNLEADED 91 40.00L", amount: 76.98 }],
    };
    applyLineItemTotalCheck(ocr);
    expect(ocr.lineItemTotalMismatch).toBe(false);
  });
});

describe("28 Dec — canonical suggested_ato_category", () => {
  const docs = {
    diesel: `OUTBACK TRUCKSTOP\nTAX INVOICE\nDiesel 64.20 L @ 1.346\nGST INCLUDED $7.85\nTOTAL $86.40`,
    unleaded: `LAKEVIEW FUELS\nUNLEADED 91 40.00L @ 1.925\nGST INCLUDED $7.00\nTOTAL $77.00`,
    tools: `TOTAL TOOLS\nTAX INVOICE\nCordless drill kit $349.00\nGST $31.73\nTOTAL $349.00`,
    grocer: `Freshway Grocer\nDate: 12/10/2026\nBread 5.50\nGST-free apples 12.00\nGST 1.60\nTOTAL 31.10`,
    office: `OFFICEWORKS\nTAX INVOICE\nA4 copy paper $12.00\nPens $6.50\nGST $1.68\nTOTAL $18.50`,
  };

  it("maps Hub fuel, tools, grocer and office scans to canonical keys", () => {
    expect(readExpense(docs.diesel, "haulage").suggested_ato_category).toBe("fuel");
    expect(readExpense(docs.unleaded, "haulage").suggested_ato_category).toBe("fuel");
    expect(readExpense(docs.tools, "haulage").suggested_ato_category).toBe("tools_equipment");
    expect(readExpense(docs.grocer, "haulage").suggested_ato_category).toBe("groceries_travel");
    expect(readExpense(docs.office, "haulage").suggested_ato_category).toBe("office_admin");
  });

  it("maps Suite fuel, tools, grocer and office scans to canonical keys", () => {
    expect(readExpense(docs.diesel, "suite").suggested_ato_category).toBe("fuel");
    expect(readExpense(docs.unleaded, "suite").suggested_ato_category).toBe("fuel");
    expect(readExpense(docs.tools, "suite").suggested_ato_category).toBe("tools_equipment");
    expect(readExpense(docs.grocer, "suite").suggested_ato_category).toBe("other_work");
    expect(readExpense(docs.office, "suite").suggested_ato_category).toBe("office_admin");
  });

  it("maps income invoices to each app's income type", () => {
    const hub = parseTaxInvoice(HUB_INVOICE, { product: "haulage" });
    stampSuggestedAtoCategory(hub, { product: "haulage", purpose: "income" });
    expect(hub.suggested_ato_category).toBe("remittance_owner");

    const suite = parseTaxInvoice(SUITE_INVOICE, { product: "suite" });
    stampSuggestedAtoCategory(suite, { product: "suite", purpose: "income" });
    expect(suite.suggested_ato_category).toBe("business_income");

    const slim = slimOcrResultForList(hub);
    expect(slim.suggested_ato_category).toBe("remittance_owner");
  });
});

const {
  ratesForDate,
  estimateFuelTaxCredit,
} = require("./lib/fuel-tax-credit");
const {
  rateLookup,
  litresTimesUnitMismatch,
  unitPriceFromText,
  dollarsPerLitre,
  buildFuelTaxCreditQuarterClose,
} = require("./lib/hub-ftc-quarter-close");
const { buildHubEofyAudit } = require("./lib/hub-eofy-audit");
const {
  applyHubStationeryScanLabel,
  MENU_LABEL,
} = require("./lib/hub-stationery-category");
const { officialCategoryLabel } = require("./lib/official-categories");
const { presentExpenseLabel } = require("./lib/report-present");
const { LABEL_OVERRIDES } = require("./lib/expense-menu");

function sampleRecords(overrides = {}) {
  return {
    profile: { financialYear: "2026-27", name: "Alex Driver" },
    expenses: [],
    income: [],
    receipts: [],
    ...overrides,
  };
}

describe("28 Dec Hub — Fuel Tax Credit quarter-close", () => {
  it("looks up heavy-vehicle on-road and off-road rates by effective date", () => {
    expect(ratesForDate("2026-07-15").onRoadCents).toBe(20.2);
    expect(ratesForDate("2026-07-15").offRoadCents).toBe(36.6);
    expect(ratesForDate("2026-08-03").onRoadCents).toBe(21.3);
    expect(ratesForDate("2026-08-03").offRoadCents).toBe(53.7);
    expect(ratesForDate("2026-11-01").from).toBe("2026-08-03");
    const q1 = rateLookup("2026-07-20", "on_road");
    expect(q1.centsPerLitre).toBe(20.2);
    expect(q1.acquiredFrom).toBe("2026-07-01");
    const q2Off = rateLookup("2026-11-06", "off_road");
    expect(q2Off.centsPerLitre).toBe(53.7);
    expect(q2Off.use).toBe("off_road");
    const credit = estimateFuelTaxCredit({ litres: 400, date: "2026-11-01", use: "on_road" });
    expect(credit.amount).toBeCloseTo(85.2, 2);
  });

  it("reads printed dollars or cents per litre from diesel receipt text", () => {
    expect(unitPriceFromText("Diesel 400.00L @ 1.870")).toBe(1.87);
    expect(dollarsPerLitre(187)).toBe(1.87);
    expect(unitPriceFromText("Diesel 64.20 L @ 187.0c")).toBe(1.87);
    const ok = litresTimesUnitMismatch(400, 1.87, 748);
    expect(ok.mismatch).toBe(false);
    const bad = litresTimesUnitMismatch(400, 1.87, 700);
    expect(bad.mismatch).toBe(true);
    expect(bad.computed).toBe(748);
  });

  it("flags missing litres, missing road-use, and litres × unit price mismatch", () => {
    const records = sampleRecords({
      expenses: [
        {
          id: "diesel-ok",
          date: "2026-11-01",
          vendor: "Outback Truckstop Roma",
          description: "Diesel 400.00L @ 1.870",
          amount: 748,
          category: "fuel",
          fuelType: "diesel",
          dieselLitres: 400,
          fuelTaxCreditUse: "on_road",
          fuelTaxCredit: {
            litres: 400,
            use: "on_road",
            centsPerLitre: 21.3,
            amount: 85.2,
            acquiredFrom: "2026-08-03",
          },
          receiptId: "r-ok",
        },
        {
          id: "diesel-no-litres",
          date: "2026-11-02",
          vendor: "BP Archerfield",
          description: "Diesel",
          amount: 210,
          category: "fuel",
          fuelType: "diesel",
          dieselLitres: 0,
          fuelTaxCreditUse: "on_road",
          receiptId: "r-nl",
        },
        {
          id: "diesel-price-mismatch",
          date: "2026-11-08",
          vendor: "United Crestmead",
          description: "Diesel 200.00L @ 1.870",
          amount: 210,
          category: "fuel",
          fuelType: "diesel",
          dieselLitres: 200,
          fuelTaxCreditUse: "on_road",
          receiptId: "r-mm",
        },
        {
          id: "diesel-wrong-rate",
          date: "2026-11-10",
          vendor: "Ampol",
          description: "Diesel 100.00L @ 2.090",
          amount: 209,
          category: "fuel",
          fuelType: "diesel",
          dieselLitres: 100,
          fuelTaxCreditUse: "on_road",
          fuelTaxCredit: {
            litres: 100,
            use: "on_road",
            centsPerLitre: 20.2,
            amount: 20.2,
            acquiredFrom: "2026-07-01",
          },
          receiptId: "r-rate",
        },
        {
          id: "diesel-q1",
          date: "2026-08-12",
          vendor: "Q1 Diesel",
          description: "Diesel 50.00L @ 2.000",
          amount: 100,
          category: "fuel",
          fuelType: "diesel",
          dieselLitres: 50,
          fuelTaxCreditUse: "on_road",
          receiptId: "r-q1",
        },
      ],
      receipts: [
        {
          id: "r-ok",
          imagePath: "receipts/ok.jpg",
          linkedExpenseId: "diesel-ok",
          ocrResult: {
            amount: 748,
            date: "2026-11-01",
            suggestedCategory: "fuel",
            fuelType: "diesel",
            dieselLitres: 400,
            rawText: "Diesel 400.00L @ 1.870\nTOTAL 748.00",
          },
        },
        { id: "r-nl", imagePath: "receipts/nl.jpg", linkedExpenseId: "diesel-no-litres" },
        {
          id: "r-mm",
          imagePath: "receipts/mm.jpg",
          linkedExpenseId: "diesel-price-mismatch",
          ocrResult: {
            amount: 210,
            rawText: "Diesel 200.00L @ 1.870\nTOTAL 210.00",
            fuelType: "diesel",
            dieselLitres: 200,
          },
        },
        {
          id: "r-rate",
          imagePath: "receipts/rate.jpg",
          linkedExpenseId: "diesel-wrong-rate",
          ocrResult: { amount: 209, rawText: "Diesel 100.00L @ 2.090", fuelType: "diesel" },
        },
        {
          id: "r-q1",
          imagePath: "receipts/q1.jpg",
          linkedExpenseId: "diesel-q1",
          ocrResult: { amount: 100, rawText: "Diesel 50.00L @ 2.000", fuelType: "diesel" },
        },
      ],
    });

    const fyAudit = buildHubEofyAudit(records, { financialYear: "2026-27" });
    const noLitres = fyAudit.rows.find((row) => row.id === "diesel-no-litres");
    const mismatch = fyAudit.rows.find((row) => row.id === "diesel-price-mismatch");
    const wrongRate = fyAudit.rows.find((row) => row.id === "diesel-wrong-rate");
    const ok = fyAudit.rows.find((row) => row.id === "diesel-ok");
    expect(ok.flags.filter((flag) => String(flag.code).startsWith("ftc_"))).toEqual([]);
    expect(noLitres.flags.some((flag) => flag.code === "ftc_missing_litres")).toBe(true);
    expect(mismatch.flags.some((flag) => flag.code === "ftc_unit_price_mismatch")).toBe(true);
    expect(mismatch.flags.find((flag) => flag.code === "ftc_unit_price_mismatch").message).toMatch(
      /200 L × \$1\.870\/L = \$374\.00/
    );
    expect(wrongRate.flags.some((flag) => flag.code === "ftc_rate_mismatch" || flag.code === "ftc_rate_period")).toBe(
      true
    );

    const q2 = buildFuelTaxCreditQuarterClose(records, {
      financialYear: "2026-27",
      quarter: "q2",
      auditRows: fyAudit.rows,
    });
    expect(q2.readOnly).toBe(true);
    expect(q2.quarter).toBe("q2");
    expect(q2.rows.map((row) => row.id).sort()).toEqual([
      "diesel-no-litres",
      "diesel-ok",
      "diesel-price-mismatch",
      "diesel-wrong-rate",
    ]);
    expect(q2.rows.some((row) => row.id === "diesel-q1")).toBe(false);
    expect(q2.ready).toBe(false);
    expect(q2.missingLitres).toBe(1);
    expect(q2.unitPriceMismatches).toBe(1);
    expect(q2.rateMismatches).toBeGreaterThanOrEqual(1);
    expect(q2.flagged.some((row) => row.id === "diesel-ok")).toBe(false);
    const okDrill = q2.rows.find((row) => row.id === "diesel-ok");
    expect(okDrill.unitPrice).toBe(1.87);
    expect(okDrill.computedTotal).toBe(748);
    expect(okDrill.expectedCredit).toBeCloseTo(85.2, 2);
    expect(okDrill.rate.centsPerLitre).toBe(21.3);
    expect(q2.note).toMatch(/quarter-close|BAS 7D/i);

    const q1 = buildHubEofyAudit(records, { financialYear: "2026-27", quarter: "q1" });
    expect(q1.fuelTaxCreditQuarterClose.quarter).toBe("q1");
    expect(q1.fuelTaxCreditQuarterClose.rows.map((row) => row.id)).toEqual(["diesel-q1"]);
    expect(q1.fuelTaxCreditQuarterClose.ready).toBe(true);
  });
});

describe("28 Dec Hub — preview, ledger and EOFY category labels", () => {
  it("uses the same office_admin label on the approval preview, ledger and EOFY report", () => {
    const ocr = {
      vendor: "Officeworks",
      description: "A4 Copy Paper",
      rawText: "Officeworks\nCREDIT NOTE\nA4 Copy Paper 12.00 CR\nTOTAL 44.50 CR",
      suggestedCategory: "office_admin",
    };
    applyHubStationeryScanLabel(ocr);
    const ledger = LABEL_OVERRIDES.office_admin;
    const eofy = presentExpenseLabel("office_admin", "haulage");
    const official = officialCategoryLabel("office_admin", "haulage");
    expect(MENU_LABEL).toBe("Stationery, logbook & work diary");
    expect(ocr.suggestedCategoryLabel).toBe(MENU_LABEL);
    expect(ocr.suggestedCategoryLabel).toBe(ledger);
    expect(ocr.suggestedCategoryLabel).toBe(eofy);
    expect(ocr.suggestedCategoryLabel).toBe(official);
    expect(ocr.suggestedCategoryLabel).not.toBe("Stationery, printing & office supplies");
  });
});
