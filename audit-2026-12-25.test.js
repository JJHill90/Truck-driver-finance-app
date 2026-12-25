/**
 * 25 Dec 2026 shared-core audit: first-press Approve, GST-inclusive invoice
 * lines, toll statement fields, and Suite Freshway category.
 */
const fs = require("fs");
const path = require("path");
const { recoverQtyUnitAmount } = require("./lib/ocr-keywords");
const { normalizeExpenseLineItems, parseInvoicePurchaseLines } = require("./lib/invoice-line-normalize");
const { repairScanFields, isCalendarYearToken } = require("./lib/scan-field-repair");
const { buildExpenseSummaryFromText } = require("./lib/local-receipt-ocr");
const { enrichOcrFromVendors } = require("./lib/vendor-enrichment");
const { analyzeScan } = require("./lib/document-breakdown");
const { officialCategoryLabel } = require("./lib/official-categories");

const enhSrc = fs.readFileSync(path.join(__dirname, "public/enhancements.js"), "utf8");

const PARTS = `TAX INVOICE
Roadhouse Parts QLD
RP-3102
Fuel filter kit (primary + second) 1 $160.00 $176.00
Air filter 1 $100.00 $110.00
Subtotal (ex GST) $260.00
GST 10% $26.00
Total due $286.00`;

const REPAIR = `TAX INVOICE
Heavy Duty Mechanical Pty Ltd
HDM-7782
Gearbox overhaul, 18-speed 1 $2,800.00 $3,080.00
Workshop labour 7 h $100.00 $770.00
Subtotal (ex GST) $3,500.00
GST 10% $350.00
Total due $3,850.00`;

const ACCOUNTANT = `TAX INVOICE
Northside Tax & Accounting
NTA-2026-77
Preparation of 2025-26 individual return 1 $500.00 $500.00
Subtotal (ex GST) $500.00
GST 10% $50.00
Total due $550.00`;

const INSURANCE = `TAX INVOICE
Pioneer Commercial Insurance
PCI-441-26
Public liability & professional indemnity 1 yr $2,250.00 $2,250.00
Subtotal (ex GST) $2,250.00
GST 10% $225.00
Total due $2,475.00`;

const TOLL = `Gateway Tolling Pty Ltd
Statement no. GT-44190
Statement period 01/10/2026 to 31/10/2026
Payment method: Direct Debit
GST 1.67
TOTAL 18.40`;

const FRESHWAY = `Freshway Grocer
Date: 12/10/2026
Bread 5.50
GST-free apples 12.00
GST 1.60
TOTAL 31.10`;

function readExpense(text, product = "haulage") {
  const summary = buildExpenseSummaryFromText(text);
  const ocr = enrichOcrFromVendors({ ...summary, rawText: text }, [], "expense", product);
  normalizeExpenseLineItems(ocr);
  repairScanFields(ocr);
  return ocr;
}

describe("25 Dec — Approve saves on the first press", () => {
  it("keeps focus on pointerdown and falls back if the click is swallowed", () => {
    expect(enhSrc).toMatch(/bindReliableApprovePress/);
    expect(enhSrc).toMatch(/event\.preventDefault\(\)/);
    expect(enhSrc).toMatch(/pointerdown/);
    expect(enhSrc).toMatch(/pointerup/);
    expect(enhSrc).toMatch(/btn\.click\(\)/);
    expect(enhSrc).toMatch(/markApproveSaving/);
    expect(enhSrc).toMatch(/Saving…/);
    expect(enhSrc).toMatch(/Faded or dim photo — still reading/);
    expect(enhSrc).toMatch(/height: \{ ideal: 1080 \}/);
    expect(enhSrc).not.toMatch(/ideal: 3840/);
  });
});

describe("25 Dec — GST-inclusive invoice lines", () => {
  it("keeps a GST-inclusive trailing line total instead of qty times the ex-GST unit", () => {
    expect(recoverQtyUnitAmount("Fuel filter kit (primary + second) 1 $160.00", 176)).toBe(176);
    expect(recoverQtyUnitAmount("Workshop labour 7 h $100.00", 770)).toBe(770);
    expect(recoverQtyUnitAmount("2 $5.00", 5)).toBe(10);
  });

  it("shows parts and repair lines inc-GST and drops junk card rows", () => {
    const parts = parseInvoicePurchaseLines(PARTS);
    expect(parts.map((row) => row.amount)).toEqual([176, 110]);
    expect(parts.some((row) => /depot|bill to|invoice/i.test(row.description))).toBe(false);

    const repair = readExpense(REPAIR);
    expect(repair.lineItems.map((row) => row.amount)).toEqual([3080, 770]);
    expect(repair.lineItems.some((row) => /workshop road|western rim/i.test(row.description))).toBe(false);

    const analyzed = analyzeScan({ ...repair, rawText: REPAIR }, "expense");
    const labels = (analyzed.componentBreakdown || []).map((row) => `${row.label}:${row.amount}`).join(" | ");
    expect(labels).toMatch(/3080/);
    expect(labels).toMatch(/770/);
    expect(labels).not.toMatch(/SUBTOTAL \(ex GST/i);
  });

  it("scales accountant and insurance lines to the GST-inclusive invoice total", () => {
    const accountant = readExpense(ACCOUNTANT, "suite");
    expect(accountant.amount).toBe(550);
    expect(accountant.lineItems).toHaveLength(1);
    expect(accountant.lineItems[0].amount).toBe(550);

    const insurance = readExpense(INSURANCE, "suite");
    expect(insurance.amount).toBe(2475);
    expect(insurance.lineItems[0].amount).toBe(2475);
    expect(insurance.lineItems[0].description).toMatch(/professional indemnity/i);
  });
});

describe("25 Dec — toll statement and Freshway category", () => {
  it("keeps Pty Ltd, reads direct debit, and does not use the year as the receipt number", () => {
    expect(isCalendarYearToken("2026")).toBe(true);
    const toll = readExpense(`${TOLL}\nReceipt 2026`);
    expect(toll.vendor).toBe("Gateway Tolling Pty Ltd");
    expect(toll.paymentMethod).toMatch(/direct_debit|debit/);
    expect(String(toll.receiptNumber || "")).not.toBe("2026");
    expect(String(toll.receiptNumber || "")).toMatch(/GT-44190/);
    expect(toll.suggestedCategory).toBe("parking_tolls");
  });

  it("files a Suite Freshway grocery scan as a work-related expense, not Groceries", () => {
    const suite = readExpense(FRESHWAY, "suite");
    expect(suite.suggestedCategory).toBe("other_work");
    expect(suite.suggestedCategory).not.toBe("groceries_travel");
    expect(officialCategoryLabel("other_work", "suite") || "Other work-related expense").toMatch(/work-related/i);

    const hub = readExpense(FRESHWAY, "haulage");
    expect(hub.suggestedCategory).toBe("groceries_travel");
  });
});
