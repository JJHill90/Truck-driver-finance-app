/**
 * P1 reporting correctness for Driver Hub and Go Taxation Suite.
 * Figures are the fixed recon set (FY 2026-27, Q2): stored line GST,
 * BAS G1/1A/G10/G11/1B/9/7D, credit notes, one deductible figure,
 * and unsaved scan previews left out of the totals.
 */
const fs = require("fs");
const path = require("path");
const { summariseYear } = require("./lib/tax-calculator");
const { applyHistoricalRates } = require("./lib/historical-rates");
const suiteTax = require("./lib/suite/tax");
const { buildBasPack } = require("./lib/suite/bas-pack");
const { alignLedgerSummary } = require("./lib/ledger-figures");
const { updateExpense } = require("./lib/ledger-edit");
const { stampLineGst, gstFromConfirm, includeOpenScanInExpenseTotals, countsTowardLedgerTotals } = require("./lib/line-gst");
const storage = require("./lib/storage");
const { buildWorkSnapshot, sumPeriodDeductible } = require("./lib/suite/work-snapshot");
const { creditFromStoredInputs } = require("./lib/fuel-tax-credit");
const { buildAccountantPack } = require("./lib/accountant-pack");
const { stampReport, entityFromProfile, applyAtoReturnLabels, rollupAtoReturn } = require("./lib/ato-return-labels");

const FY = "2026-27";

function hubRecords() {
  const fuel = creditFromStoredInputs({
    category: "fuel",
    dieselLitres: 400,
    date: "2026-11-01",
    use: "on_road",
  });
  return {
    expenses: [
      {
        id: "diesel",
        date: "2026-11-01",
        category: "fuel",
        amount: 836,
        gstAmount: 76,
        vendor: "Outback Truckstop Roma",
        dieselLitres: 400,
        fuelTaxCredit: fuel,
      },
      {
        id: "handyman",
        date: "2026-11-15",
        category: "other_work",
        amount: 220,
        gstAmount: 0,
        vendor: "Riverbank Handyman",
      },
      {
        id: "toll",
        date: "2026-10-31",
        category: "parking_tolls",
        amount: 86.9,
        gstAmount: 7.9,
        vendor: "Gateway Tolling Pty Ltd",
      },
      {
        id: "meal",
        date: "2026-11-03",
        category: "meals_dinner",
        amount: 38.5,
        gstAmount: 3.5,
        vendor: "Drover's Rest Cafe",
      },
      {
        id: "credit",
        date: "2026-11-21",
        category: "business_supplies",
        amount: -121,
        gstAmount: -11,
        vendor: "Officeworks",
      },
    ],
    income: [
      {
        id: "invoice",
        date: "2026-11-01",
        type: "remittance_owner",
        amount: 6600,
        grossTotal: 7260,
        taxableIncome: 6600,
        gstAmount: 660,
        vendor: "Western Rim Transport",
      },
    ],
  };
}

function suiteRecords() {
  return {
    expenses: [
      {
        id: "tools",
        date: "2026-11-12",
        category: "tools_equipment",
        amount: 467.5,
        gstAmount: 42.5,
        vendor: "Bunnings Warehouse",
        capital: true,
      },
      {
        id: "freshway",
        date: "2026-11-03",
        category: "other_work",
        amount: 31.1,
        gstAmount: 1.6,
        vendor: "Freshway Grocer",
      },
      {
        id: "handyman",
        date: "2026-11-15",
        category: "other_work",
        amount: 220,
        gstAmount: 0,
        vendor: "Riverbank Handyman",
      },
      {
        id: "parking",
        date: "2026-11-01",
        category: "parking_tolls",
        amount: 16.5,
        gstAmount: 1.5,
        vendor: "CityPark Brisbane",
      },
      {
        id: "credit",
        date: "2026-11-21",
        category: "office_admin",
        amount: -121,
        gstAmount: -11,
        vendor: "Officeworks",
      },
    ],
    income: [
      {
        id: "invoice",
        date: "2026-11-01",
        type: "business_income",
        amount: 2200,
        grossTotal: 2420,
        taxableIncome: 2200,
        gstAmount: 220,
        vendor: "Harbour Street Consulting",
      },
    ],
  };
}

function hubProfile(registered) {
  return {
    financialYear: FY,
    gstRegistered: registered,
    driverType: "local",
    annualSalary: 90000,
    name: "Alex Driver",
  };
}

function suiteProfile(registered, entityType) {
  return {
    financialYear: FY,
    gstRegistered: registered,
    entityType,
    annualSalary: 80000,
    name: "Alex Taxpayer",
  };
}

function hubSummary(records, profile) {
  const summary = summariseYear(records, profile);
  applyHistoricalRates(summary, records, profile.financialYear);
  return alignLedgerSummary(summary, records, profile, "haulage");
}

function suiteSummary(records, profile) {
  const summary = suiteTax.summariseYear(records, profile);
  return alignLedgerSummary(summary, records, profile, "suite");
}

function box(pack, id) {
  const row = pack.boxes.find((item) => item.atoBox === id);
  return row ? row.amount : undefined;
}

function cat(summary, id) {
  const row = (summary.expenses.breakdown || []).find((item) => item.category === id);
  return row ? row.deductibleTotal : 0;
}

describe("P1 line GST and credit notes", () => {
  it("stores $0, a partial GST and a negative credit note, then reads them back", () => {
    const records = {
      expenses: [{ id: "fresh", amount: 31.1, gstAmount: 0, category: "other_work", date: "2026-11-03" }],
    };
    stampLineGst(records.expenses[0], { gstAmount: 1.6 });
    expect(records.expenses[0].gstAmount).toBe(1.6);
    expect(records.expenses[0].gst).toBeUndefined();

    const zeroed = updateExpense(records, "fresh", { gstAmount: 0 });
    expect(zeroed.gstAmount).toBe(0);

    const credit = updateExpense(records, "fresh", { amount: -121, gstAmount: -11 });
    expect(credit.amount).toBe(-121);
    expect(credit.gstAmount).toBe(-11);

    const reloaded = updateExpense(records, "fresh", { vendor: "Officeworks" });
    expect(reloaded.amount).toBe(-121);
    expect(reloaded.gstAmount).toBe(-11);
  });

  it("leaves an open expense scan out of ledger totals", () => {
    expect(includeOpenScanInExpenseTotals({ purpose: "expense", id: "scan" })).toBe(false);
    expect(includeOpenScanInExpenseTotals({ purpose: "income", id: "payslip" })).toBe(true);
    expect(includeOpenScanInExpenseTotals(null)).toBe(true);
    expect(countsTowardLedgerTotals({ id: "__draft__", amount: 50, draft: true })).toBe(false);
    expect(countsTowardLedgerTotals({ id: "pending", amount: 50, awaitingConfirm: true })).toBe(false);
    expect(countsTowardLedgerTotals({ id: "saved", amount: 50 })).toBe(true);
    const src = fs.readFileSync(path.join(__dirname, "public/enhancements.js"), "utf8");
    expect(src).toMatch(/function excludeOpenScanFromTotals/);
    expect(src).toMatch(/pending && pending\.purpose !== "income"\) return null/);
    expect(src).toMatch(/function saveNegativeCreditNote/);
    expect(src).toMatch(/takeNumber\("gstAmount", 0\)/);
  });
});

describe("P1 Hub BAS, dashboard and EOFY", () => {
  const records = hubRecords();

  it("keeps the fuel tax credit at 400 L × 21.3c", () => {
    expect(records.expenses[0].fuelTaxCredit.amount).toBe(85.2);
    expect(records.expenses[0].fuelTaxCredit.litres).toBe(400);
  });

  function expectBas(pack) {
    expect(box(pack, "G1")).toBe(7260);
    expect(box(pack, "1A")).toBe(660);
    expect(box(pack, "G11")).toBe(1060.4);
    expect(box(pack, "1B")).toBe(76.4);
    expect(box(pack, "9")).toBe(583.6);
    expect(box(pack, "7D")).toBe(85.2);
    expect(box(pack, "G10")).toBeUndefined();
  }

  it("sums stored line GST for Q2 and the full year, with no phantom credit on $0 GST", () => {
    const profile = hubProfile(false);
    expectBas(buildBasPack(records, profile, { financialYear: FY, quarter: "q2", product: "haulage" }));
    const year = buildBasPack(records, profile, { financialYear: FY, product: "haulage" });
    expectBas(year);
    expect(year.quarterly.find((row) => row.id === "q1").sales).toBe(0);
    expect(year.quarterly.find((row) => row.id === "q1").gstOnPurchases).toBe(0);
    expect(year.quarterly.find((row) => row.id === "q2").sales).toBe(7260);
    const withPreview = {
      ...records,
      expenses: records.expenses.concat([
        { id: "preview", date: "2026-11-02", category: "fuel", amount: 999, gstAmount: 90, awaitingConfirm: true },
      ]),
    };
    const previewPack = buildBasPack(withPreview, profile, { financialYear: FY, quarter: "q2", product: "haulage" });
    expect(box(previewPack, "1B")).toBe(76.4);
    expect(box(previewPack, "G11")).toBe(1060.4);
  });

  it("uses GST-inclusive deductions when not registered and ex-GST when registered", () => {
    const plain = hubSummary(records, hubProfile(false));
    expect(plain.income.assessableTotal).toBe(6600);
    expect(plain.income.gstInclusiveTotal).toBe(7260);
    expect(plain.expenses.grossTotal).toBe(1060.4);
    expect(plain.expenses.deductibleTotal).toBe(1060.4);
    expect(plain.taxEstimate.taxableIncome).toBe(5539.6);
    expect(cat(plain, "fuel")).toBe(836);
    expect(cat(plain, "parking_tolls")).toBe(86.9);
    expect(cat(plain, "meals_dinner")).toBe(38.5);
    expect(cat(plain, "other_work")).toBe(220);
    expect(cat(plain, "business_supplies")).toBe(-121);
    expect(plain.expenses.deductionBasisNote).toMatch(/Not GST registered/);

    const registered = hubSummary(records, hubProfile(true));
    expect(registered.income.assessableTotal).toBe(6600);
    expect(registered.expenses.grossTotal).toBe(1060.4);
    expect(registered.expenses.deductibleTotal).toBe(984);
    expect(registered.taxEstimate.taxableIncome).toBe(5616);
    expect(cat(registered, "fuel")).toBe(760);
    expect(cat(registered, "parking_tolls")).toBe(79);
    expect(cat(registered, "meals_dinner")).toBe(35);
    expect(cat(registered, "other_work")).toBe(220);
    expect(cat(registered, "business_supplies")).toBe(-110);
    expect(registered.expenses.deductionBasisNote).toMatch(/ex-GST/);
  });

  it("gives Forecast and the EOFY report the same deduction labels", () => {
    const profile = hubProfile(false);
    const eofy = hubSummary(records, profile);
    const forecastSummary = hubSummary(records, profile);
    const report = { summary: eofy };
    stampReport(report, profile, "haulage");
    const forecast = rollupAtoReturn(
      applyAtoReturnLabels(forecastSummary, {
        product: "haulage",
        entity: entityFromProfile(profile, "haulage", forecastSummary),
      })
    );
    expect(forecast.deductions.map((row) => row.label).sort()).toEqual(
      report.atoReturn.deductions.map((row) => row.label).sort()
    );
    expect(report.atoReturn.deductions.some((row) => /business schedule/i.test(row.label))).toBe(true);
    const pack = buildAccountantPack(records, profile, { product: "haulage", financialYear: FY, summary: eofy });
    expect(pack.totals.deductibleExpenses).toBe(eofy.expenses.deductibleTotal);
    expect(pack.deductions.deductibleTotal).toBe(eofy.expenses.deductibleTotal);
  });
});

describe("P1 Suite BAS, G10 and deductible labels", () => {
  const records = suiteRecords();

  function expectBas(pack) {
    expect(box(pack, "G1")).toBe(2420);
    expect(box(pack, "1A")).toBe(220);
    expect(box(pack, "G10")).toBe(467.5);
    expect(box(pack, "G11")).toBe(146.6);
    expect(box(pack, "1B")).toBe(34.6);
    expect(box(pack, "9")).toBe(185.4);
    expect(box(pack, "7D")).toBeUndefined();
  }

  it("splits capital purchases into G10 and sums stored GST, including the mixed and $0 rows", () => {
    const profile = suiteProfile(false, "sole_trader");
    expectBas(buildBasPack(records, profile, { financialYear: FY, quarter: "q2", product: "suite" }));
    const year = buildBasPack(records, profile, { financialYear: FY, product: "suite" });
    expectBas(year);
    expect(year.quarterly.find((row) => row.id === "q3").sales).toBe(0);
    expect(year.quarterly.find((row) => row.id === "q2").capitalPurchases).toBe(467.5);
  });

  it("uses one immediate deductible for a sole trader, and labels decline in value for an employee", () => {
    const plain = suiteSummary(records, suiteProfile(false, "sole_trader"));
    expect(plain.income.assessableTotal).toBe(2200);
    expect(plain.income.gstInclusiveTotal).toBe(2420);
    expect(plain.expenses.grossTotal).toBe(614.1);
    expect(plain.expenses.deductibleTotal).toBe(614.1);
    expect(plain.taxEstimate.taxableIncome).toBe(1585.9);
    expect(cat(plain, "tools_equipment")).toBe(467.5);
    expect(cat(plain, "other_work")).toBe(251.1);
    expect(cat(plain, "parking_tolls")).toBe(16.5);
    expect(cat(plain, "office_admin")).toBe(-121);
    expect(plain.expenses.assetTreatmentExplained).toBe(false);

    const registered = suiteSummary(records, suiteProfile(true, "sole_trader"));
    expect(registered.expenses.grossTotal).toBe(614.1);
    expect(registered.expenses.deductibleTotal).toBe(579.5);
    expect(registered.taxEstimate.taxableIncome).toBe(1620.5);
    expect(cat(registered, "tools_equipment")).toBe(425);
    expect(cat(registered, "other_work")).toBe(249.5);
    expect(cat(registered, "parking_tolls")).toBe(15);
    expect(cat(registered, "office_admin")).toBe(-110);

    const employee = suiteSummary(records, suiteProfile(false, "employee"));
    expect(employee.expenses.assetTreatmentExplained).toBe(true);
    expect(employee.expenses.assetTreatmentNote).toMatch(/decline in value/i);
    expect(employee.expenses.assetTreatmentNote).toMatch(/prime cost/i);
    expect(employee.expenses.assetTreatmentNote).toMatch(/4 years/);
    expect(employee.expenses.assetTreatmentNote).toMatch(/days held/i);
    expect(employee.expenses.deductibleTotal).toBe(263.48);
    expect(cat(employee, "tools_equipment")).toBe(116.88);
    const pack = buildAccountantPack(records, suiteProfile(false, "employee"), {
      product: "suite",
      financialYear: FY,
      summary: employee,
    });
    expect(pack.totals.deductibleExpenses).toBe(263.48);
    expect(pack.deductions.deductibleTotal).toBe(263.48);
    const d5 = pack.deductions.schedules.find((row) => row.id === "D5");
    expect(d5.deductibleTotal).toBe(246.98);
    expect(pack.deductions.basisNote).toMatch(/decline in value/i);
  });

  it("keeps gallery Approve & save GST of $0.00 so BAS 1B stays $34.60", () => {
    const src = fs.readFileSync(path.join(__dirname, "public/enhancements.js"), "utf8");
    expect(src).toMatch(/function readAwaitingGst/);
    expect(src).toMatch(/enh-await-category[\s\S]{0,500}id="enh-await-gst"/);
    expect(src).toMatch(/gstAmount: readAwaitingGst\(o\)/);
    expect(src).toMatch(/raw === "" \|\| raw == null \? 0 : Number\(raw\)/);

    const base = suiteRecords();
    const records = { expenses: [], income: base.income, receipts: [], vendors: [], profile: {} };
    for (const row of base.expenses) {
      const omitted = row.id === "handyman";
      const payload = omitted
        ? { date: row.date, category: row.category, amount: row.amount, vendor: row.vendor }
        : { ...row };
      const resolved = gstFromConfirm(payload, { gstAmount: row.gstAmount, vendor: row.vendor });
      expect(resolved).toBe(row.gstAmount);
      const entry = storage.addExpense(records, { ...payload, gstAmount: resolved });
      stampLineGst(entry, { gstAmount: resolved });
      expect(entry.gstAmount).toBe(row.gstAmount);
      expect(entry.gst).toBeUndefined();
    }
    const handyman = records.expenses.find((row) => row.vendor === "Riverbank Handyman");
    expect(handyman.gstAmount).toBe(0);

    const profile = suiteProfile(false, "sole_trader");
    const q2 = buildBasPack(records, profile, { financialYear: FY, quarter: "q2", product: "suite" });
    expect(box(q2, "1B")).toBe(34.6);
    expect(box(q2, "9")).toBe(185.4);
    const year = buildBasPack(records, profile, { financialYear: FY, product: "suite" });
    expect(box(year, "1B")).toBe(34.6);
    expect(box(year, "9")).toBe(185.4);

    const dropped = records.expenses.map((row) => {
      if (row.vendor !== "Riverbank Handyman") return row;
      const copy = { ...row };
      delete copy.gstAmount;
      delete copy.gst;
      return copy;
    });
    const phantom = buildBasPack({ ...records, expenses: dropped }, profile, {
      financialYear: FY,
      quarter: "q2",
      product: "suite",
    });
    expect(box(phantom, "1B")).toBe(54.6);
    expect(box(phantom, "9")).toBe(165.4);
  });

  it("shows $263.48 on Expenses Est. deductible and Work-related claims for an employee", () => {
    const records = suiteRecords();
    const profile = suiteProfile(false, "employee");
    const summary = suiteSummary(records, profile);
    expect(summary.expenses.grossTotal).toBe(614.1);
    expect(summary.expenses.deductibleTotal).toBe(263.48);
    expect(sumPeriodDeductible(summary, { start: "2026-07-01", end: "2026-12-17" })).toBe(263.48);
    expect(sumPeriodDeductible(summary, { start: "2026-12-01", end: "2026-12-17" })).toBe(0);

    const snap = buildWorkSnapshot(records, profile, FY);
    expect(snap.title).toBe("Work-related claims");
    expect(snap.deductibleTotal).toBe(263.48);
    const tools = snap.topCategories.find((row) => row.id === "tools_equipment");
    expect(tools.deductibleTotal).toBe(116.88);
    expect(tools.label).toMatch(/decline in value/i);
    const other = snap.topCategories.find((row) => row.id === "other_work");
    expect(other.deductibleTotal).toBe(251.1);
    expect(other.label).not.toMatch(/decline in value/);
    expect(snap.topCategories.reduce((sum, row) => Math.round((sum + row.deductibleTotal) * 100) / 100, 0)).toBe(263.48);

    const src = fs.readFileSync(path.join(__dirname, "public/enhancements.js"), "utf8");
    expect(src).toMatch(/function suitePeriodDeductible/);
    expect(src).toMatch(/function paintSuiteDeductible/);
    expect(src).toMatch(/item\.deductibleAmount/);
    expect(src).toMatch(/\$\{money\(snap\.deductibleTotal\)\} <span>deductible YTD<\/span>/);
  });
});
