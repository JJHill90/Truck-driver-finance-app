const fs = require("fs");
const path = require("path");

const { buildExpenseSummaryFromText } = require("./lib/local-receipt-ocr");
const { enrichOcrFromVendors } = require("./lib/vendor-enrichment");
const { categorizeExpense } = require("./lib/product-category-rules");
const { resolveDocumentDate } = require("./lib/aus-date");
const { gstAmountsOnLine } = require("./lib/income-invoice");
const { preferInclusiveOverSubtotal } = require("./lib/expense-total");
const { assessExpenseCompliance } = require("./lib/document-breakdown");
const { assessSuiteExpenseCompliance } = require("./lib/suite/breakdown");
const {
  isDieselFuelContext,
  isFuelExpenseContext,
  creditFromStoredInputs,
} = require("./lib/fuel-tax-credit");
const { totalWasRead, applyScanQualityCompliance } = require("./lib/scan-quality");
const { looksLikeDocumentHeading, cleanPartyName } = require("./lib/ocr-keywords");
const { repairAbnDigits } = require("./lib/vendor-enrichment");

function readExpense(text, product = "haulage") {
  const summary = buildExpenseSummaryFromText(text);
  const enriched = enrichOcrFromVendors({ ...summary, rawText: text }, [], "expense", product);
  const date = resolveDocumentDate({
    ocrDate: summary.date,
    rawText: text,
    purpose: "expense",
    now: new Date("2026-12-17T00:00:00Z"),
  });
  return { ...enriched, date, amount: summary.amount, gstAmount: summary.gstAmount, fuelType: summary.fuelType, dieselLitres: summary.dieselLitres, vendorAbn: summary.vendorAbn };
}

describe("Tier 3B — total banner and compliance", () => {
  it("treats a positive total and a credit-note total as read", () => {
    expect(totalWasRead(65.45)).toBe(true);
    expect(totalWasRead(-121)).toBe(true);
    expect(totalWasRead(0)).toBe(false);
    expect(totalWasRead("")).toBe(false);
    expect(totalWasRead(null)).toBe(false);
  });

  it("does not mark a complete fuel scan Needs review when the only note is work-use", () => {
    const compliance = assessExpenseCompliance(
      {
        amount: 65.45,
        gstAmount: 5.95,
        date: "2026-11-06",
        vendor: "City Servo Woolloongabba",
        suggestedCategory: "fuel",
      },
      "2026-27"
    );
    expect(compliance.status).toBe("within_policy");
    expect(compliance.checks.filter((check) => check.status !== "within_policy")).toHaveLength(0);
  });

  it("still needs review when the date and vendor were not read", () => {
    const compliance = assessSuiteExpenseCompliance(
      { amount: 31.1, dateNeedsInput: true, vendorNeedsInput: true, suggestedCategory: "other_work" },
      "2026-27",
      {}
    );
    expect(compliance.status).toBe("review");
    expect(compliance.checks.some((check) => check.name === "Scan quality")).toBe(true);
    const wrapped = applyScanQualityCompliance({
      amount: 4,
      gstAmount: 4,
      totalEqualsGst: true,
      compliance: { status: "within_policy", statusLabel: "Within ATO policy", checks: [] },
    });
    expect(wrapped.compliance.status).toBe("review");
  });

  it("does not decide the banner from a positive-only total check", () => {
    const src = fs.readFileSync(path.join(__dirname, "public/enhancements.js"), "utf8");
    expect(src).not.toMatch(/foundTotal > 0/);
    expect(src).toMatch(/n !== 0/);
  });
});

describe("Tier 3B — fuel fields and BAS 7D", () => {
  it("does not prefill a diesel credit from unleaded or from a fuel-filter part", () => {
    expect(isDieselFuelContext({ fuelType: "unleaded", text: "Unleaded 95 35.00L" })).toBe(false);
    expect(isDieselFuelContext({ fuelType: "petrol" })).toBe(false);
    expect(isDieselFuelContext({ fuelType: "E10" })).toBe(false);
    expect(isDieselFuelContext({ fuelType: "AdBlue" })).toBe(false);
    expect(isDieselFuelContext({ fuelType: "diesel", text: "Diesel 40 L" })).toBe(true);
    expect(isDieselFuelContext({ text: "Fuel filter kit (primary + second)" })).toBe(false);
    expect(
      creditFromStoredInputs({
        category: "fuel",
        dieselLitres: 35,
        date: "2026-11-06",
        fuelType: "unleaded",
      })
    ).toBeNull();
    expect(
      creditFromStoredInputs({ category: "fuel", dieselLitres: 40, date: "2026-11-06", fuelType: "diesel" }).litres
    ).toBe(40);
  });

  it("shows litres only for a fuel expense", () => {
    expect(isFuelExpenseContext({ category: "repairs_maintenance", fuelType: "" })).toBe(false);
    expect(isFuelExpenseContext({ category: "fuel", fuelType: "unleaded" })).toBe(true);
    expect(isFuelExpenseContext({ category: "tyres", fuelType: "diesel" })).toBe(true);
  });
});

describe("Tier 3B — invoice parsing", () => {
  it("reads the supplier, invoice date, GST-inclusive total and unspaced ABN", () => {
    const row = readExpense(
      `TAX NWNOCE
Northside Tax & Accounting Invoice rio
Level 2, 88 Gympie Road, Kedron QLD 4031
ABN 16402001007
GST registered 20/11/2026
Due date
Bill to
Harbour Street Consulting
Preparation of 2025-26 individual return 1 $500.00 $500.00
Subtotal (ex GST) $500.00
GST 10% $50.00
Total due $550.00`,
      "suite"
    );
    expect(looksLikeDocumentHeading("TAX NWNOCE")).toBe(true);
    expect(row.vendor).toBe("Northside Tax & Accounting");
    expect(row.date).toBe("2026-11-20");
    expect(row.amount).toBe(550);
    expect(row.gstAmount).toBe(50);
    expect(String(row.vendorAbn).replace(/\s/g, "")).toBe("16402001007");
    expect(row.suggestedCategory).toBe("tax_affairs");
  });

  it("keeps a dotted ABN and does not use the due date when the invoice day collapsed", () => {
    const row = readExpense(
      `Pacific Tyre Co Pty Ltd Invoice no
290 Ipswich Road, Woolloongabba QLD 4102
ABN 72.418.200.119 Invoice date
GST registered 11/2026
Due date
Bill to 25/11/2026
Western Rim Transport
Steer tyre 295/80R22.5 (fitted) 2 $700.00 $1,400.00
Subtotal (ex GST) $1,400.00
GST 10% $140.00
Total due $1,540.00`
    );
    expect(row.vendor).toBe("Pacific Tyre Co Pty Ltd");
    expect(row.vendor).not.toMatch(/Western Rim/);
    expect(row.date).toBe("2026-11-11");
    expect(row.amount).toBe(1540);
    expect(row.gstAmount).toBe(140);
    expect(row.suggestedCategory).toBe("tyres");
  });

  it("reads an ABN on the next line and a slashless invoice date, not the bill-to name", () => {
    const row = readExpense(
      `Roadhouse Parts QLD Invoice rio
9 Depot Road, Dinmore QLD 4303
ABN Invoice date
68 511 882244 07112026
GST registered Due date
21/11/2026
Bill to
Western Rim Transport
Fuel filter kit (primary + second) 1 $160.00 $176.00
Air filter 1 $100.00 $110.00
Subtotal (ex GST) $260.00
GST 10% $26.00
Total due $286.00`
    );
    expect(row.vendor).toBe("Roadhouse Parts QLD");
    expect(row.date).toBe("2026-11-07");
    expect(row.amount).toBe(286);
    expect(row.gstAmount).toBe(26);
    expect(String(row.vendorAbn).replace(/\s/g, "")).toBe("68511882244");
    expect(row.suggestedCategory).toBe("repairs_maintenance");
    expect(row.fuelType || "").toBe("");
    expect(row.dieselLitres).toBeNull();
  });

  it("keeps the workshop name when a column header is glued on", () => {
    const row = readExpense(
      `Heavy Duty Mechanical Pty Ltd Invoice no.
vy Duty wv HDM-7782
61 Workshop Road, Archerfield QLD 4108
ABN 29 800 111 222 14/11/2026
Bill to Due date
Western Rim Transport 28/11/2026
Gearbox overhaul, 18-speed 1 $2,800.00 $3,080.00
Workshop labour 7 h $100.00 $770.00
Subtotal (ex GST) $3,500.00
GST 10% $350.00
Total due $3,850.00`
    );
    expect(row.vendor).toBe("Heavy Duty Mechanical Pty Ltd");
    expect(row.date).toBe("2026-11-14");
    expect(row.amount).toBe(3850);
    expect(row.gstAmount).toBe(350);
  });

  it("reads a named-month invoice date and files business insurance", () => {
    const row = readExpense(
      `Pioneer Commercial Insurance Invoice no.
1 Queen Street, Brisbane QLD 4000
ABN 59 941 556 677 01 Nov 2026
Bill to
Harbour Street Consulting
Public liability & professional indemnity 1 yr $2,250.00 $2,250.00
Subtotal (ex GST) $2,250.00
GST 10% $225.00
Total due $2,475.00`,
      "suite"
    );
    expect(row.vendor).toBe("Pioneer Commercial Insurance");
    expect(row.date).toBe("2026-11-01");
    expect(row.amount).toBe(2475);
    expect(row.gstAmount).toBe(225);
    expect(row.suggestedCategory).toBe("insurance_business");
  });

  it("files timber and screws as supplies and keeps unleaded litres off the diesel credit", () => {
    const yard = readExpense(
      `Sawmill Warehouse
Caboolture QLD
ABN 88 889 900 112
13/11/2026 11:36
Treated pine 90x45 2.4m x4 $88.00
Bugle screws 75mm $22.00
TOTAL $110.00
GST INCLUDED $10.00`
    );
    expect(yard.vendor).toBe("Sawmill Warehouse");
    expect(yard.date).toBe("2026-11-13");
    expect(yard.amount).toBe(110);
    expect(yard.gstAmount).toBe(10);
    expect(yard.suggestedCategory).toBe("business_supplies");
    expect(
      categorizeExpense({
        product: "haulage",
        vendor: "Sawmill Warehouse",
        text: "Treated pine 90x45\nBugle screws 75mm",
        suggested: "tools_equipment",
      }).category
    ).toBe("business_supplies");

    const fuel = readExpense(
      `City Servo Woolloongabba
Date: 06/11/2026
Unleaded 95 35.00L @ 1.870
TOTAL $65.45
GST INCLUDED $5.95`
    );
    expect(fuel.vendor).toMatch(/City Servo/);
    expect(fuel.date).toBe("2026-11-06");
    expect(fuel.amount).toBeCloseTo(65.45, 2);
    expect(fuel.fuelType).toMatch(/unleaded/);
    expect(Number(fuel.dieselLitres)).toBeCloseTo(35, 1);
    expect(isDieselFuelContext({ fuelType: fuel.fuelType, text: "Unleaded 95 35.00L" })).toBe(false);
  });

  it("does not treat a GST rate, an ex-GST subtotal, or a thousands comma as the GST amount", () => {
    expect(gstAmountsOnLine("GST 10%                                                    $50.00").amounts).toEqual([50]);
    expect(gstAmountsOnLine("Subtotal (ex GST)                                          $1,400.00").amounts).toEqual([]);
    expect(gstAmountsOnLine("Bread 5.50 GST 1.60").amounts).toEqual([1.6]);
    expect(gstAmountsOnLine("GST 0.00").zero).toBe(true);
    expect(gstAmountsOnLine("GST INCLUDED $10.00").amounts).toEqual([10]);
    expect(
      preferInclusiveOverSubtotal("Subtotal (ex GST) $500.00\nGST 10% $50.00\nTotal due $550.00", 500, 50)
    ).toBe(550);
    const saw = buildExpenseSummaryFromText(
      `Sawmill Warehouse
Treated pine 90x45 2.4m x4 $88.00
Bugle screws 75mm $22.00
TOTAL $116.00
GST INCLUDED $10.00
MASTERCARD ***%*3302`
    );
    expect(saw.amount).toBe(110);
    expect(saw.gstAmount).toBe(10);
    expect(cleanPartyName("Northside Tax Accounting")).toBe("Northside Tax & Accounting");
    expect(repairAbnDigits("88889960112")).toBe("88889900112");
    expect(repairAbnDigits("88889900112")).toBe("88889900112");
  });
});
