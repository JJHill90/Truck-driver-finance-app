/**
 * 28 Dec 2026 GoTaxation Hub audit: Pro Fuel Tax Credit quarter-close
 * and unified preview / ledger / EOFY category labels.
 */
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
