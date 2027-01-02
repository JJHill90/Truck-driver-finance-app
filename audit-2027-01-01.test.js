/**
 * 1 Jan 2027 GoTaxation Hub audit: Medicare shade-in, FY day count, banners,
 * delete confirm, toll lines, GST line basis, owner-driver labels, credit notes,
 * and the Pro BAS quarter starter.
 */
const fs = require("fs");
const path = require("path");
const { medicareLevyForYear, applyHistoricalRates } = require("./lib/historical-rates");
const { summariseOvernightDays } = require("./lib/overnight-days");
const { daysInFinancialYear } = require("./lib/hub-fy-days");
const { polishHubExpenseScan } = require("./lib/hub-scan-polish");
const { polishHubScanLines } = require("./lib/hub-scan-lines");
const { mapExpenseSchedule, entityFromProfile, stampReport } = require("./lib/ato-return-labels");
const { buildAccountantReport } = require("./lib/tax-calculator");
const { alignLedgerSummary } = require("./lib/ledger-figures");
const { buildHubBasQuarterStarter, previousQuarter, currentQuarterId } = require("./lib/hub-bas-quarter-starter");
const { savedExpenseFromScan } = require("./lib/scan-description");
const { stripCreditTotalWording } = require("./lib/hub-scan-lines");

const enhSrc = fs.readFileSync(path.join(__dirname, "public/enhancements.js"), "utf8");
const hubHtml = fs.readFileSync(path.join(__dirname, "public/index.html"), "utf8");

const TYRES = `Pacific Tyre Co Pty Ltd
TAX INVOICE
PT-8891
ABN 72 418 200 119
11/11/2026
Steer tyre 295/80R22.5 (fitted) 2 $700.00 $1,400.00
SUBTOTAL (ex GST) $1,400.00
GST 10% $140.00
TOTAL due $1,540.00`;

const PARTS = `Roadhouse Parts QLD
TAX INVOICE
Fuel filter kit (primary second) 1 $160.00 $176.00
Air filter 1 $100.00 $110.00
SUBTOTAL (ex GST) $260.00
GST 10% $26.00
TOTAL due $286.00`;

const TOLL_MEDIUM = `Eastern Motorway Tolling
TAX INVOICE
Statement period 01/10/2026 to 31/10/2026
TM-90021
03/10/2026 Eastern west 8.80
07/10/2026 Eastern east 8.80
12/10/2026 Logan 11.00
18/10/2026 Eastern west 12.10
24/10/2026 Airport 14.30
GST $5.00
TOTAL $55.00`;

describe("1 Jan Hub — Medicare levy low-income reduction", () => {
  it("charges no levy on $5,539.60 and shades in between the ATO thresholds", () => {
    expect(medicareLevyForYear(5539.6, "2026-27")).toBe(0);
    expect(medicareLevyForYear(28011, "2026-27")).toBe(0);
    expect(medicareLevyForYear(29000, "2026-27")).toBe(98.9);
    expect(medicareLevyForYear(40000, "2026-27")).toBe(800);
  });

  it("overlays a $0 Medicare levy onto the Hub EOFY tax estimate", () => {
    const summary = {
      financialYear: "2026-27",
      income: { assessableTotal: 6600, grossTotal: 6600, breakdown: [] },
      expenses: { deductibleTotal: 1060.4, grossTotal: 1060.4, breakdown: [] },
      taxEstimate: { taxableIncome: 5539.6, incomeTax: 0, medicareLevy: 110.79, totalTax: 110.79 },
    };
    applyHistoricalRates(
      summary,
      { expenses: [{ date: "2026-11-01", category: "fuel", amount: 1060.4, workUsePercent: 100 }] },
      "2026-27"
    );
    expect(summary.taxEstimate.taxableIncome).toBe(5539.6);
    expect(summary.taxEstimate.medicareLevy).toBe(0);
    expect(summary.taxEstimate.totalTax).toBe(0);
  });
});

describe("1 Jan Hub — financial year day count", () => {
  it("counts FY 2026-27 as 365 days and a leap FY as 366", () => {
    expect(daysInFinancialYear("2026-27")).toBe(365);
    expect(daysInFinancialYear("2023-24")).toBe(366);
    expect(daysInFinancialYear("2027-28")).toBe(366);
    const summary = summariseOvernightDays({ income: [], expenses: [] }, { financialYear: "2026-27" }, "2026-27");
    expect(summary.daysInFy).toBe(365);
  });
});

describe("1 Jan Hub — banners, delete confirm, camera", () => {
  it("keeps the unlinked-photo banner visible during scan preview and confirms deletes", () => {
    expect(enhSrc).not.toMatch(/openCard\.querySelector\("\.scan-confirm"\)/);
    expect(enhSrc).toMatch(/Delete this \$\{kind\} entry/);
    expect(enhSrc).toMatch(/haulageRefreshAlerts/);
    expect(enhSrc).toMatch(/height: \{ ideal: 1080 \}/);
    expect(hubHtml).toMatch(/enhancements\.js\?v=311/);
    expect(enhSrc).toMatch(/if \(catSpan\.innerHTML !== next\) catSpan\.innerHTML = next/);
  });
});

describe("1 Jan Hub — scanner lines, GST basis, credit notes", () => {
  it("recovers faded toll trip lines and a vendor-plus-period description", () => {
    const ocr = {
      vendor: "Eastern Motorway Tolling",
      description: "Eastern",
      amount: 55,
      gstAmount: 5,
      suggestedCategory: "parking_tolls",
      documentKind: "tax_invoice",
      rawText: TOLL_MEDIUM,
      lineItems: [],
    };
    polishHubExpenseScan(ocr);
    expect(ocr.lineItems.length).toBeGreaterThanOrEqual(5);
    expect(ocr.lineItems.reduce((sum, row) => sum + Number(row.amount), 0)).toBeCloseTo(55, 2);
    expect(ocr.description).not.toBe("Eastern");
    expect(ocr.description).toMatch(/Eastern west|Eastern Motorway Tolling|statement period/i);
  });

  it("keeps the tyres invoice line at the printed ex-GST amount and labels it", () => {
    const ocr = {
      vendor: "Pacific Tyre Co Pty Ltd",
      amount: 1540,
      gstAmount: 140,
      rawText: TYRES,
      lineItems: [{ description: "Steer tyre 295/80R22.5 (fitted)", amount: 1540 }],
    };
    polishHubScanLines(ocr);
    expect(ocr.lineItems[0].amount).toBe(1400);
    expect(ocr.lineItems[0].gstBasis).toBe("ex");
    expect(ocr.lineItemsBasisLabel).toMatch(/ex-GST/);
    expect(ocr.amount).toBe(1540);
  });

  it("keeps parts invoice lines at the printed GST-inclusive amounts", () => {
    const ocr = {
      vendor: "Roadhouse Parts QLD",
      amount: 286,
      gstAmount: 26,
      rawText: PARTS,
      lineItems: [
        { description: "Fuel filter kit (primary second)", amount: 176 },
        { description: "Air filter", amount: 110 },
      ],
    };
    polishHubScanLines(ocr);
    expect(ocr.lineItems.map((row) => row.amount)).toEqual([176, 110]);
    expect(ocr.lineItems.every((row) => row.gstBasis === "inc")).toBe(true);
  });

  it("drops CREDIT TOTAL from the saved credit-note description", () => {
    expect(stripCreditTotalWording("RETURN A4 paper ink · CREDIT TOTAL")).toBe("RETURN A4 paper ink");
    const saved = savedExpenseFromScan(
      { description: "RETURN A4 paper ink · CREDIT TOTAL $121.00 CR", amount: -121 },
      {
        lineItems: [{ description: "RETURN A4 paper + ink", amount: -121 }],
        rawText: "RETURN A4 paper + ink $121.00 CR\nCREDIT TOTAL $121.00 CR",
      }
    );
    expect(stripCreditTotalWording(saved.description)).not.toMatch(/CREDIT TOTAL/i);
  });
});

describe("1 Jan Hub — EOFY labels for owner-drivers and ABN holders", () => {
  it("puts truck repairs, tyres and tolls on the business schedule for owner-drivers and ABN holders", () => {
    expect(entityFromProfile({ driverType: "owner_driver" }, "haulage")).toBe("sole_trader");
    expect(entityFromProfile({ driverType: "long_haul", abn: "51824753556" }, "haulage")).toBe("sole_trader");
    expect(entityFromProfile({ driverType: "long_haul" }, "haulage")).toBe("employee");
    expect(
      mapExpenseSchedule("tyres", "D2", { product: "haulage", entity: "sole_trader" }).label
    ).toBe("Business schedule — motor vehicle expenses");
    expect(mapExpenseSchedule("tyres", "D2", { product: "haulage", entity: "employee" }).code).toBe("D2");
    expect(mapExpenseSchedule("repairs_maintenance", "D2", { product: "haulage" }).code).toBe("D2");

    const records = {
      profile: { financialYear: "2026-27", driverType: "owner_driver", abn: "51824753556", name: "Alex Driver" },
      expenses: [
        { id: "e1", date: "2026-11-11", category: "tyres", amount: 1540, description: "Tyres" },
        { id: "e2", date: "2026-11-14", category: "repairs_maintenance", amount: 3850, description: "Repair" },
        { id: "e3", date: "2026-10-31", category: "parking_tolls", amount: 55, description: "Tolls" },
      ],
      income: [{ id: "i1", date: "2026-11-01", type: "remittance_owner", amount: 6600 }],
      receipts: [],
    };
    const report = buildAccountantReport(records, records.profile);
    alignLedgerSummary(report.summary, records, records.profile, "haulage");
    stampReport(report, records.profile, "haulage");
    const labels = report.summary.expenses.breakdown.map((row) => row.atoSchedule);
    expect(labels.every((label) => /Business schedule/.test(label))).toBe(true);
    expect(labels.join(" ")).not.toMatch(/D2/);
  });
});

describe("1 Jan Hub — Pro BAS quarter starter", () => {
  it("rolls Q3 back to Q2 and keeps the 1 Mar 2027 lodge-by date", () => {
    expect(previousQuarter("q3", "2026-27")).toEqual({ quarter: "q2", financialYear: "2026-27" });
    expect(currentQuarterId("2026-12-31T22:00:00.000Z")).toBe("q3");
    const starter = buildHubBasQuarterStarter(
      {
        profile: { financialYear: "2026-27", gstRegistered: true, driverType: "owner_driver" },
        income: [{ id: "i1", date: "2026-11-01", type: "remittance_owner", amount: 7260, gstAmount: 660 }],
        expenses: [{ id: "e1", date: "2026-11-01", category: "fuel", amount: 836, gstAmount: 76 }],
        receipts: [
          { id: "r1", awaitingConfirm: true, hasImage: true, purpose: "expense", filename: "pending.jpg" },
          { id: "r2", missingLinkedLedger: true, hasImage: true, purpose: "expense", filename: "orphan.jpg" },
        ],
      },
      { financialYear: "2026-27", gstRegistered: true, driverType: "owner_driver" },
      { financialYear: "2026-27", quarter: "q3", now: "2027-01-01T00:00:00.000Z" }
    );
    expect(starter.quarter).toBe("q3");
    expect(starter.previous.quarter).toBe("q2");
    expect(starter.previous.lodgeBy).toBe("2027-03-01");
    expect(starter.previous.lodgeByLabel).toBe("01/03/2027");
    expect(starter.unresolved.pendingCount).toBeGreaterThanOrEqual(1);
    expect(starter.unresolved.unlinkedCount).toBeGreaterThanOrEqual(1);
    expect(starter.checklist.length).toBeGreaterThanOrEqual(4);
    expect(starter.reminder && starter.reminder.message).toMatch(/BAS/);
  });
});
