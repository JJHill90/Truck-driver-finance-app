/**
 * 2 Jan 2027 GoTaxation Hub audit: credit-note breakdown, BAS Q3 starter,
 * income refresh after save, and GST labels for unregistered suppliers.
 */
const fs = require("fs");
const path = require("path");
const { analyzeScan } = require("./lib/document-breakdown");
const { polishBreakdown } = require("./lib/fuel-line-items");
const { applyHubCreditNoteLines } = require("./lib/hub-credit-note-lines");
const { polishHubExpenseScan } = require("./lib/hub-scan-polish");
const { polishHubScanLines } = require("./lib/hub-scan-lines");
const { applyLineItemTotalCheck, applyApproveGate, applyScanQualityCompliance, applyNotGstRegistered } = require("./lib/scan-quality");
const { buildHubBasQuarterStarter } = require("./lib/hub-bas-quarter-starter");

const enhSrc = fs.readFileSync(path.join(__dirname, "public/enhancements.js"), "utf8");
const hubHtml = fs.readFileSync(path.join(__dirname, "public/index.html"), "utf8");

const CREDIT_OCR = `OFFICEWORKS
ABN 36 004 763 526
TAX CREDIT NOTE / ADJUSTMENT NOTE
Credit note: CN-2261 21/11/2026
RETURN A4 paper + ink $121.00 CR
CREDIT TOTAL $121.00 CR
GST $11.00 CR`;

const HANDYMAN_OCR = `Riverbank Handyman
ABN 94 314 159 265
Date: 15/11/2026
INVOICE RH-118
Labour - shelf install $180.00
Materials $40.00
TOTAL $220.00
Not registered for GST
No GST has been charged
Paid: cash`;

describe("2 Jan Hub — credit note breakdown and review flag", () => {
  it("lists the -$121.00 return once and does not flag a correct saved total", () => {
    const ocr = {
      vendor: "OFFICEWORKS",
      amount: 121,
      gstAmount: 11,
      gstRegistered: true,
      creditNote: true,
      documentKind: "credit_note",
      rawText: CREDIT_OCR,
      suggestedCategory: "office_admin",
      lineItems: [
        { description: "RETURN A4 paper + ink $121.00 CR", amount: 121 },
        { description: "CREDIT TOTAL $121.00 CR", amount: 121 },
      ],
    };
    const analyzed = analyzeScan(ocr, "expense", {});
    ocr.componentBreakdown = analyzed.componentBreakdown;
    ocr.compliance = analyzed.compliance;
    applyLineItemTotalCheck(ocr);
    applyHubCreditNoteLines(ocr);
    polishHubExpenseScan(ocr);
    polishBreakdown(ocr.componentBreakdown, ocr);
    ocr.amount = -121;
    ocr.gstAmount = -11;
    polishHubExpenseScan(ocr);
    applyApproveGate(ocr);
    polishHubExpenseScan(ocr);
    applyScanQualityCompliance(ocr);

    const lines = (ocr.componentBreakdown || []).filter((row) => row && row.type === "line");
    expect(lines).toHaveLength(1);
    expect(lines[0].amount).toBe(-121);
    expect(lines.map((row) => row.label).join(" ")).not.toMatch(/CREDIT TOTAL/i);
    expect(ocr.lineItems).toHaveLength(1);
    expect(ocr.lineItemTotalMismatch).toBe(false);
    expect(ocr.amountNeedsCheck).toBe(false);
    expect(ocr.compliance.summary || "").not.toMatch(/total needs a check/i);
  });
});

describe("2 Jan Hub — BAS Q3 starter", () => {
  it("labels Q2 figures as last quarter and does not tell the user to copy them into Q3", () => {
    const starter = buildHubBasQuarterStarter(
      {
        profile: { financialYear: "2026-27", gstRegistered: true, driverType: "owner_driver" },
        income: [{ id: "i1", date: "2026-11-01", type: "remittance_owner", amount: 7260, gstAmount: 660 }],
        expenses: [{ id: "e1", date: "2026-11-01", category: "fuel", amount: 836, gstAmount: 76 }],
        receipts: [],
      },
      { financialYear: "2026-27", gstRegistered: true, driverType: "owner_driver" },
      { financialYear: "2026-27", quarter: "q3", now: "2027-01-02T00:00:00.000Z" }
    );
    expect(starter.quarter).toBe("q3");
    expect(starter.previous.quarter).toBe("q2");
    expect(starter.checklist.join(" ")).toMatch(/last quarter/i);
    expect(starter.checklist.join(" ")).toMatch(/do not copy/i);
    expect(starter.checklist.join(" ")).not.toMatch(/copy G1, 1A, G11, 1B and 9/);
    expect(enhSrc).toMatch(/Do not copy them into the/);
    expect(enhSrc).toMatch(/These figures are last quarter/);
  });
});

describe("2 Jan Hub — income refresh and GST line labels", () => {
  it("refreshes Income and Dashboard after an income save", () => {
    expect(enhSrc).toMatch(/window\.__haulageForceLiveRefresh = true/);
    expect(enhSrc).toMatch(/renderIncomeList/);
    expect(enhSrc).toMatch(/haulageRefreshAlerts/);
    expect(hubHtml).toMatch(/enhancements\.js\?v=313/);
    expect(enhSrc).toMatch(/height: \{ ideal: 1080 \}/);
  });

  it("does not label unregistered supplier lines as inc-GST", () => {
    const ocr = {
      vendor: "Riverbank Handyman",
      amount: 220,
      gstAmount: 0,
      gstRegistered: false,
      rawText: HANDYMAN_OCR,
      lineItems: [
        { description: "Labour - shelf install", amount: 180 },
        { description: "Materials", amount: 40 },
      ],
    };
    applyNotGstRegistered(ocr);
    polishHubScanLines(ocr);
    polishHubExpenseScan(ocr);
    expect(ocr.gstRegistered).toBe(false);
    expect(ocr.lineItems.every((row) => row.gstBasis !== "inc")).toBe(true);
    expect(ocr.lineItemsBasisLabel).not.toMatch(/GST-inclusive/i);
    expect(ocr.lineItemsBasisLabel).toMatch(/not registered for GST/i);
  });
});
