/**
 * Dashboard / Forecast replacement when the taxpayer does not claim overnight
 * work-travel allowances: YTD work-related claims plus occupation-specific
 * ATO toolkit hints (home office, uniforms, self-education, etc.).
 */

const { getFinancialYearForDate, homeOfficeRateForYear } = require("./ato");
const { getCategoryMeta } = require("./ato");
const { findOccupation } = require("./occupations");
const { countsTowardLedgerTotals, isGstRegistered, storedLineGst } = require("../line-gst");

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function entryInFy(row, fy) {
  if (!row || !row.date) return false;
  try {
    return getFinancialYearForDate(row.date) === fy;
  } catch {
    return false;
  }
}

function paygFromEntry(row) {
  const n = Number(row.taxWithheld ?? row.payg ?? row.paygWithheld ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Deductible claim for one expense, including employee decline in value.
 * GST-registered profiles use the ex-GST share, matching the dashboard tile.
 */
function claimForRow(row, profile, fy) {
  const grossFallback = round2(row && row.amount);
  try {
    const { calcExpenseDeduction } = require("./tax");
    const result = calcExpenseDeduction(row, {
      ...profile,
      financialYear: fy || (profile && profile.financialYear) || "",
    });
    const unknown =
      result &&
      Array.isArray(result.warnings) &&
      result.warnings.some((w) => /unknown expense category/i.test(String(w)));
    if (unknown) {
      const fallback = Number(row && (row.deductibleAmount ?? row.amount)) || 0;
      return { deductible: round2(fallback), decline: false };
    }
    let deductible = round2(result && result.deductibleAmount);
    const lineGross = round2(result && result.grossAmount != null ? result.grossAmount : grossFallback);
    if (isGstRegistered(profile)) {
      const gst = storedLineGst(row);
      if (gst != null && gst !== 0 && lineGross !== 0) {
        deductible = round2(deductible * ((lineGross - gst) / lineGross));
      }
    }
    const decline =
      result &&
      Array.isArray(result.warnings) &&
      result.warnings.some((w) => /by decline in value/i.test(String(w)));
    return { deductible, decline: Boolean(decline) };
  } catch {
    const fallback = Number(row && (row.deductibleAmount ?? row.amount)) || 0;
    return { deductible: round2(fallback), decline: false };
  }
}

/**
 * Est. deductible for the Expenses period. Line items already carry the
 * decline-in-value amount. A period with rows outside the range sums only
 * the rows inside it.
 */
function sumPeriodDeductible(summary, range) {
  const expenses = summary && summary.expenses;
  if (!expenses) return null;
  const buckets = Array.isArray(expenses.breakdown) ? expenses.breakdown : [];
  let sum = 0;
  let saw = false;
  let anyItem = false;
  for (const bucket of buckets) {
    const items = bucket && Array.isArray(bucket.items) ? bucket.items : [];
    for (const item of items) {
      if (!item) continue;
      anyItem = true;
      if (range && item.date && (item.date < range.start || item.date > range.end)) continue;
      const n = Number(item.deductibleAmount);
      if (!Number.isFinite(n)) continue;
      sum = round2(sum + n);
      saw = true;
    }
  }
  if (saw) return sum;
  if (anyItem) return 0;
  if (expenses.deductibleTotal != null && expenses.deductibleTotal !== "") return round2(expenses.deductibleTotal);
  return null;
}

function buildWorkSnapshot(records = {}, profile = {}, financialYear) {
  const fy = financialYear || profile.financialYear || "";
  const occ = findOccupation(profile.occupationId || profile.occupation);
  const expenses = Array.isArray(records.expenses) ? records.expenses : [];
  const income = Array.isArray(records.income) ? records.income : [];

  const byCat = {};
  let deductibleTotal = 0;
  let homeOfficeHours = 0;
  let homeOfficeClaim = 0;
  let anyDecline = false;

  for (const row of expenses) {
    if (fy && !entryInFy(row, fy)) continue;
    if (!countsTowardLedgerTotals(row)) continue;
    const claim = claimForRow(row, profile, fy);
    const amount = claim.deductible;
    const cat = row.category || "other_work";
    if (!byCat[cat]) {
      const meta = getCategoryMeta(cat) || {};
      byCat[cat] = { id: cat, label: meta.label || cat, deductibleTotal: 0, count: 0, decline: false };
    }
    byCat[cat].deductibleTotal = round2(byCat[cat].deductibleTotal + amount);
    byCat[cat].count += 1;
    if (claim.decline) {
      byCat[cat].decline = true;
      anyDecline = true;
    }
    deductibleTotal = round2(deductibleTotal + amount);
    if (cat === "home_office_hours") {
      homeOfficeHours += Number(row.hours || row.homeOfficeHours || 0) || 0;
      homeOfficeClaim = round2(homeOfficeClaim + amount);
    }
  }

  let paygWithheld = 0;
  let incomeTotal = 0;
  for (const row of income) {
    if (fy && !entryInFy(row, fy)) continue;
    if (row.deletedAt) continue;
    paygWithheld = round2(paygWithheld + paygFromEntry(row));
    incomeTotal = round2(incomeTotal + (Number(row.amount) || 0));
  }

  const topCategories = Object.values(byCat)
    .sort((a, b) => b.deductibleTotal - a.deductibleTotal)
    .slice(0, 5)
    .map((row) => ({
      id: row.id,
      label: row.decline ? `${row.label} (decline in value)` : row.label,
      deductibleTotal: row.deductibleTotal,
      count: row.count,
    }));

  const rate = homeOfficeRateForYear(fy);
  const hints = (occ && occ.deductionHints) || [
    "Claim only expenses with a sufficient connection to your current job.",
    "Keep receipts. Work-related claims over $300 generally need written evidence.",
    "Home-to-work commuting is usually private.",
  ];

  const occLabel = occ ? (occ.parent ? `${occ.parent} · ${occ.name}` : occ.name) : profile.occupation || "your occupation";
  const declineNote = anyDecline
    ? " Amounts here are the deductible claim. Tools over $300 use this year's decline in value, not the receipt total."
    : "";

  return {
    enabled: false,
    title: "Work-related claims",
    occupation: occ
      ? {
          id: occ.id,
          name: occ.name,
          parent: occ.parent,
          group: occ.group,
          label: occLabel,
          typicalOvernight: occ.typicalOvernight,
          travelKind: occ.travelKind,
          travelLabel: occ.travelLabel,
        }
      : profile.occupation
        ? { name: profile.occupation, label: profile.occupation }
        : null,
    financialYear: fy,
    deductibleTotal,
    incomeTotal,
    paygWithheld,
    topCategories,
    homeOfficeHours: round2(homeOfficeHours),
    homeOfficeClaim,
    homeOfficeRate: rate,
    deductionHints: hints,
    emptyHint:
      "Add receipts on Expenses to see YTD work-related claims here. Overnight travel cards stay hidden until you tick travel + overnight allowance on Profile.",
    note:
      `Occupation snapshot for ${occLabel}. ATO occupation toolkits list typical claims ` +
      `(home office, uniforms, self-education, union fees). This is not an overnight travel ` +
      `allowance card — tick Profile → travel for work and overnight allowance if you sleep ` +
      `away from home for work and are paid a travel allowance.` +
      declineNote,
  };
}

module.exports = {
  buildWorkSnapshot,
  sumPeriodDeductible,
  claimForRow,
};
