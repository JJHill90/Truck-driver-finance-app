/**
 * One deductible figure for the dashboard, the taxpayer briefing, Expenses
 * and the EOFY report.
 *
 * GST-registered: deduct the ex-GST amount (GST goes through the BAS).
 * Not registered: GST is part of the cost. Credit notes reduce the total.
 * A real decline-in-value difference is labelled, not left as a second silent total.
 */
const { getFinancialYearForDate } = require("./ato-standards");
const { deductionForYear, incomeTaxForYear, medicareLevyForYear, budgetRepairLevy } = require("./historical-rates");
const hubTax = require("./tax-calculator");
const suiteTax = require("./suite/tax");
const {
  round2,
  isGstRegistered,
  storedLineGst,
  countsTowardLedgerTotals,
  inclusiveSales,
  isCapitalPurchase,
} = require("./line-gst");

const HUB_BUSINESS = new Set(["remittance_owner", "business_income", "services_income"]);
const SUITE_BUSINESS = new Set(["business_income", "services_income"]);

function isBusinessIncome(entry, product) {
  const type = String((entry && (entry.type || entry.incomeType)) || "");
  return product === "suite" ? SUITE_BUSINESS.has(type) : HUB_BUSINESS.has(type);
}

function inYear(entry, fy) {
  if (!fy || fy === "all") return true;
  return getFinancialYearForDate(entry && entry.date) === fy;
}

function baseDeductible(entry, profile, product, fy) {
  if (product === "suite") {
    return suiteTax.calcExpenseDeduction(entry, { ...profile, financialYear: fy || profile.financialYear })
      .deductibleAmount;
  }
  return deductionForYear(entry, fy).deductibleAmount;
}

/**
 * Scale a tax-engine deductible (caps, work-use, decline in value) by the
 * ex-GST ratio. A $0 GST row is unchanged. A credit note scales with its sign.
 */
function scaleForGst(entry, base, registered) {
  const deductible = round2(base);
  if (!registered) return deductible;
  const gst = storedLineGst(entry);
  const gross = Number(entry && entry.amount) || 0;
  if (gst == null || gst === 0 || gross === 0) return deductible;
  return round2(deductible * ((gross - gst) / gross));
}

function assessableOf(entry, product) {
  const calc = product === "suite" ? suiteTax.calcIncomeAssessability(entry) : hubTax.calcIncomeAssessability(entry);
  return round2(calc && calc.assessable);
}

function rewriteBusinessIncome(summary, records, profile, product) {
  const fy = summary.financialYear;
  const rows = (records.income || []).filter(
    (row) => countsTowardLedgerTotals(row) && inYear(row, fy) && isBusinessIncome(row, product)
  );
  if (!rows.length || !summary.income) return false;
  const breakdown = summary.income.breakdown || [];
  const inclusiveByType = new Map();
  const assessableByType = new Map();
  for (const row of rows) {
    const inclusive = inclusiveSales(row);
    const type = String(row.type || row.incomeType || "");
    inclusiveByType.set(type, round2((inclusiveByType.get(type) || 0) + inclusive));
    const gst = storedLineGst(row);
    const desired = gst != null ? round2(inclusive - gst) : assessableOf(row, product);
    assessableByType.set(type, round2((assessableByType.get(type) || 0) + desired));
  }
  const beforeAssessable = round2(summary.income.assessableTotal);
  let assessable = beforeAssessable;
  for (const bucket of breakdown) {
    if (!bucket || !inclusiveByType.has(bucket.type)) continue;
    const nextGross = inclusiveByType.get(bucket.type);
    summary.income.grossTotal = round2(
      (Number(summary.income.grossTotal) || 0) - (Number(bucket.grossTotal) || 0) + nextGross
    );
    bucket.grossTotal = nextGross;
    if (!assessableByType.has(bucket.type)) continue;
    const nextAssessable = assessableByType.get(bucket.type);
    assessable = round2(assessable - (Number(bucket.assessableTotal) || 0) + nextAssessable);
    bucket.assessableTotal = nextAssessable;
  }
  summary.income.assessableTotal = assessable;
  summary.income.gstInclusiveTotal = round2(summary.income.grossTotal);
  return assessable !== beforeAssessable;
}

function rewriteExpenseDeductibles(summary, records, profile, product) {
  const fy = summary.financialYear;
  const registered = isGstRegistered(profile);
  const expenses = (records.expenses || []).filter((row) => countsTowardLedgerTotals(row) && inYear(row, fy));
  if (!summary.expenses) summary.expenses = { deductibleTotal: 0, grossTotal: 0, breakdown: [] };
  const byCat = new Map();
  let assetExplained = false;
  for (const entry of expenses) {
    const base = baseDeductible(entry, profile, product, fy);
    const ded = scaleForGst(entry, base, registered);
    const cat = entry.category || "other_work";
    if (!byCat.has(cat)) byCat.set(cat, { ded: 0, scaled: false });
    const slot = byCat.get(cat);
    slot.ded = round2(slot.ded + ded);
    const gst = storedLineGst(entry);
    if (registered && gst != null && gst !== 0) slot.scaled = true;
    const gross = Number(entry.amount) || 0;
    const cost = registered && gst != null ? gross - gst : gross;
    if (
      product === "suite" &&
      isCapitalPurchase(entry) &&
      Math.abs(cost) > 300.01 &&
      Math.abs(Math.abs(cost) - Math.abs(ded)) > 0.05
    ) {
      assetExplained = true;
    }
  }
  let delta = 0;
  for (const bucket of summary.expenses.breakdown || []) {
    const slot = byCat.get(bucket.category);
    if (!slot || !slot.scaled) continue;
    delta = round2(delta + (slot.ded - (Number(bucket.deductibleTotal) || 0)));
    bucket.deductibleTotal = slot.ded;
  }
  if (delta) summary.expenses.deductibleTotal = round2((Number(summary.expenses.deductibleTotal) || 0) + delta);

  summary.expenses.deductionBasisNote = registered
    ? "GST registered: deductions are ex-GST. GST is claimed on the BAS (label 1B), not again as a deduction."
    : "Not GST registered: deductions are GST-inclusive. GST is part of the cost.";
  summary.expenses.assetTreatmentExplained = assetExplained;
  summary.expenses.assetTreatmentNote = assetExplained
    ? "Tools and equipment over $300 use decline in value unless a small-business instant asset write-off applies. Method: prime cost. Default effective life: 4 years. Days held run from the purchase date to 30 June or today, whichever is earlier. Gross spend still shows what was paid. The dashboard, Expenses, the taxpayer briefing and the EOFY report use this year's deduction, not the full receipt total."
    : "";
  return delta !== 0;
}

function recomputeTax(summary, product, fy) {
  const assessable = round2(summary.income && summary.income.assessableTotal);
  const deductible = round2(summary.expenses && summary.expenses.deductibleTotal);
  const taxable = round2(Math.max(0, assessable - deductible));
  const estimate = summary.taxEstimate || {};
  if (product === "suite") {
    const { calcLito, calcMedicareLevyShaded, budgetRepairLevy: suiteLevy, incomeTaxForYear: suiteTaxForYear } =
      require("./suite/ato");
    const incomeTaxRaw = suiteTaxForYear(taxable, fy);
    const lito = calcLito(taxable);
    const incomeTax = round2(Math.max(0, incomeTaxRaw - lito));
    const medicare = calcMedicareLevyShaded(taxable, fy);
    const levy = suiteLevy(taxable, fy);
    const totalTax = round2(incomeTax + medicare + levy);
    const payg = round2(summary.income && summary.income.paygWithheld);
    summary.taxEstimate = {
      ...estimate,
      taxableIncome: taxable,
      incomeTax: incomeTaxRaw,
      lito,
      incomeTaxAfterOffsets: incomeTax,
      medicareLevy: medicare,
      budgetRepairLevy: levy,
      totalTax,
      estimatedTax: totalTax,
      taxPayable: round2(totalTax - payg),
      refundOrPayable: round2(totalTax - payg),
      effectiveRate: assessable > 0 ? round2((totalTax / assessable) * 100) : 0,
    };
    return;
  }
  const incomeTax = incomeTaxForYear(taxable, fy);
  const medicare = medicareLevyForYear(taxable, fy);
  const levy = budgetRepairLevy(taxable, fy);
  const totalTax = round2(incomeTax + medicare + levy);
  summary.taxEstimate = {
    ...estimate,
    taxableIncome: taxable,
    incomeTax,
    medicareLevy: medicare,
    budgetRepairLevy: levy,
    totalTax,
    effectiveRate: assessable > 0 ? round2((totalTax / assessable) * 100) : 0,
    ratesFinancialYear: fy,
  };
}

function storedGstTotal(rows) {
  let sum = 0;
  for (const row of rows || []) {
    const gst = storedLineGst(row);
    if (gst == null) continue;
    sum = round2(sum + gst);
  }
  return sum;
}

/**
 * Align a year summary that summariseYear (and, for Hub, applyHistoricalRates)
 * already built. Safe to call when nothing is GST-registered: figures stay put
 * and the basis note is still attached.
 */
function alignLedgerSummary(summary, records, profile = {}, product = "haulage") {
  if (!summary || typeof summary !== "object") return summary;
  const prod = product === "suite" ? "suite" : "haulage";
  const fy = summary.financialYear || (profile && profile.financialYear) || "";
  const incomeChanged = rewriteBusinessIncome(summary, records || {}, profile, prod);
  const expenseChanged = rewriteExpenseDeductibles(summary, records || {}, profile, prod);
  if (incomeChanged || expenseChanged) recomputeTax(summary, prod, fy);

  const incomeRows = ((records && records.income) || []).filter(
    (row) => countsTowardLedgerTotals(row) && inYear(row, fy) && isBusinessIncome(row, prod)
  );
  const expenseRows = ((records && records.expenses) || []).filter(
    (row) => countsTowardLedgerTotals(row) && inYear(row, fy)
  );
  if (summary.income) {
    if (summary.income.gstOnSales == null || incomeChanged) {
      const named = storedGstTotal(incomeRows);
      if (incomeRows.some((row) => storedLineGst(row) != null)) summary.income.gstOnSales = named;
    }
    if (summary.income.gstInclusiveTotal == null) {
      summary.income.gstInclusiveTotal = round2(summary.income.grossTotal);
    }
  }
  if (summary.expenses && expenseRows.some((row) => storedLineGst(row) != null)) {
    summary.expenses.gstOnPurchases = storedGstTotal(expenseRows);
  }
  const { presentExpenseBreakdownLabels } = require("./report-present");
  presentExpenseBreakdownLabels(summary, prod);
  if (summary.bas && isGstRegistered(profile)) {
    const gstOnSales = summary.income && summary.income.gstOnSales != null ? summary.income.gstOnSales : summary.bas.gstOnSales;
    const gstOnPurchases =
      summary.expenses && summary.expenses.gstOnPurchases != null
        ? summary.expenses.gstOnPurchases
        : summary.bas.gstOnPurchases;
    summary.bas = {
      ...summary.bas,
      gstOnSales: round2(gstOnSales),
      gstOnPurchases: round2(gstOnPurchases),
      netGst: round2(round2(gstOnSales) - round2(gstOnPurchases)),
    };
  }
  return summary;
}

module.exports = {
  alignLedgerSummary,
  scaleForGst,
  baseDeductible,
};
