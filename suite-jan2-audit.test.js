/**
 * 2 Jan 2027 Suite audit: approve-card retry, Instant Asset Sorter figures,
 * Edit details date/vendor sync, and credit-note breakdown duplicates.
 */
const fs = require("fs");
const path = require("path");
const { polishSuiteExpenseScan, dedupeSuiteCreditBreakdown } = require("./lib/suite/scan-polish");
const { mergeCleanLineItems, filterSuiteBreakdown } = require("./lib/suite/breakdown");
const { inspectExpense, buildInstantAssetSort } = require("./lib/suite/instant-asset-sorter");
const { calcExpenseDeduction } = require("./lib/suite/tax");
const suite = require("./lib/suite");

const suiteJs = fs.readFileSync(path.join(__dirname, "public/suite.js"), "utf8");
const suiteHtml = fs.readFileSync(path.join(__dirname, "public/suite/index.html"), "utf8");
const enhSrc = fs.readFileSync(path.join(__dirname, "public/enhancements.js"), "utf8");

const CREDIT = `OFFICEWORKS
ABN 36 004 763 526
TAX CREDIT NOTE / ADJUSTMENT NOTE
Credit note: CN-2261 21/11/2026
RETURN A4 paper + ink $121.00 CR
CREDIT TOTAL $121.00 CR
GST $11.00 CR`;

describe("2 Jan Suite — approve retry and Edit details sync", () => {
  it("does not treat the next scanned card as a failed save of the previous receipt", () => {
    expect(suiteJs).toMatch(/String\(still\.receiptId\) !== String\(before\.receiptId\)/);
    expect(suiteJs).toMatch(/String\(leftover\.receiptId\) === String\(before\.receiptId\)/);
    expect(enhSrc).toMatch(/sameReceipt/);
    expect(suiteHtml).toMatch(/suite\.js\?v=312/);
    expect(enhSrc).toMatch(/height: \{ ideal: 1080 \}/);
  });

  it("copies the corrected approve-card date and vendor into Edit details", () => {
    expect(suiteJs).toMatch(/dateField\.value = dateNow/);
    expect(suiteJs).toMatch(/vendorField\.value = vendorNow/);
  });
});

describe("2 Jan Suite — Instant Asset Sorter matches EOFY", () => {
  it("uses the same $116.88 employee deduction as BAS/EOFY for the Bunnings tools buy", () => {
    const entry = {
      id: "bunnings",
      date: "2026-11-12",
      vendor: "Bunnings",
      amount: 467.5,
      gstAmount: 42.5,
      category: "tools_equipment",
      workUsePercent: 100,
      lineItems: [
        { description: "Drop saw", amount: 429 },
        { description: "Saw blades", amount: 38.5 },
      ],
    };
    const profile = { entityType: "employee", financialYear: "2026-27" };
    const tax = calcExpenseDeduction(entry, profile);
    const found = inspectExpense(entry, profile, "2026-27");
    expect(tax.deductibleAmount).toBe(116.88);
    expect(found.thisYearDeduction).toBe(116.88);
    const lineSum = found.lines.reduce((sum, line) => sum + Number(line.thisYearDeduction), 0);
    expect(Math.round(lineSum * 100) / 100).toBe(116.88);
    expect(found.lines[0].daysHeld).toBeGreaterThan(0);
  });

  it("excludes credit notes from Instant Asset Sorter", () => {
    const credit = {
      id: "credit",
      date: "2026-11-21",
      vendor: "Officeworks",
      amount: -121,
      category: "office_admin",
      creditNote: true,
      lineItems: [{ description: "RETURN A4 paper + ink", amount: -121 }],
    };
    expect(inspectExpense(credit, { entityType: "employee", financialYear: "2026-27" }, "2026-27")).toBeNull();
    const sorted = buildInstantAssetSort(
      { expenses: [credit], income: [], receipts: [] },
      { entityType: "employee", financialYear: "2026-27" },
      "2026-27"
    );
    expect(sorted.findings).toHaveLength(0);
  });
});

describe("2 Jan Suite — credit note breakdown and description", () => {
  it("lists the return once, drops the credit-total line, and does not repeat OFFICEWORKS", () => {
    const ocr = polishSuiteExpenseScan({
      vendor: "OFFICEWORKS",
      amount: -121,
      gstAmount: -11,
      gstRegistered: true,
      creditNote: true,
      documentKind: "credit_note",
      rawText: CREDIT,
      description: "OFFICEWORKS · OFFICEWORKS RETURN A4 paper + ink",
      lineItems: [
        { description: "RETURN A4 paper + ink $121.00 CR", amount: 121 },
        { description: "CREDIT TOTAL $121.00 CR", amount: 121 },
      ],
      componentBreakdown: [
        { type: "line", label: "RETURN A4 paper + ink $121.00 CR", amount: 121 },
        { type: "line", label: "RETURN A4 paper ink", amount: 121 },
        { type: "line", label: "CREDIT TOTAL $121.00 CR", amount: 121 },
        { type: "gst", label: "GST", amount: 11 },
        { type: "total", label: "Grand total", amount: 121 },
      ],
    });
    ocr.componentBreakdown = mergeCleanLineItems(filterSuiteBreakdown(ocr.componentBreakdown), ocr);
    suite.syncSuiteBreakdownLines(ocr);
    dedupeSuiteCreditBreakdown(ocr);
    const lines = (ocr.componentBreakdown || []).filter((row) => row && row.type === "line");
    expect(lines).toHaveLength(1);
    expect(lines[0].amount).toBe(-121);
    expect(lines.map((row) => row.label).join(" ")).not.toMatch(/credit total/i);
    expect(ocr.description).not.toMatch(/OFFICEWORKS\s*[·|;,]\s*OFFICEWORKS/i);
  });
});
