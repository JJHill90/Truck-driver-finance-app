/**
 * Pro+ Instant Asset Sorter for Go Taxation Suite.
 *
 * Before BAS / EOFY, lists each purchase line as expensed now or
 * depreciated, with the reason (per-item $300 threshold, instant asset
 * write-off, or decline in value). One-tap override. Accuracy first:
 * a line is not treated as capital just because the shop category is tools.
 */

const { withActiveLedger } = require("../ledger-lifecycle");
const {
  SUBSTANTIATION,
  getFinancialYearForDate,
  instantAssetWriteOffForYear,
} = require("./ato");
const { normalizeEntityType } = require("./profile");
const { CAPITAL_CATEGORIES, ITEM_THRESHOLD, capitalSplitForPurchase } = require("./capital-split");
const { calcExpenseDeduction } = require("./tax");

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function fyRows(list, fy) {
  return (Array.isArray(list) ? list : []).filter((row) => {
    if (!row || !row.id || row.deletedAt) return false;
    if (!fy) return true;
    return getFinancialYearForDate(row.date) === fy;
  });
}

function lineKey(row, index) {
  return String((row && (row.description || row.label)) || `line-${index}`);
}

function overrideFor(entry, row, index) {
  const overrides = (entry && (entry.assetLineOverrides || entry.instantAssetOverrides)) || {};
  const hit = overrides[lineKey(row, index)] || overrides[String(index)];
  if (!hit) return "";
  return String(typeof hit === "object" ? hit.treatment || hit.value || "" : hit).toLowerCase();
}

function classifyLine(entry, row, index, profile, fy) {
  const entity = normalizeEntityType((profile && (profile.entityType || profile.driverType)) || "employee");
  const amount = round2(Math.abs(Number(row && row.amount) || 0));
  const cat = String((row && row.category) || (entry && entry.category) || "");
  const assetLike = CAPITAL_CATEGORIES.has(cat) || Boolean(entry && (entry.capital || entry.asset || entry.capitalPurchase));
  const iawo = instantAssetWriteOffForYear(fy);
  const employeeLimit = SUBSTANTIATION.toolsImmediateWriteOff || ITEM_THRESHOLD;
  const override = overrideFor(entry, row, index);

  let treatment = "expense_now";
  let reason = "not_asset";
  let reasonLabel = "Ordinary purchase — expense now. This line is not a depreciating asset.";

  if (assetLike && entity === "employee") {
    if (amount <= employeeLimit) {
      treatment = "expense_now";
      reason = "per_item_threshold";
      reasonLabel = `Per-item threshold: employee tools and equipment of $${employeeLimit} or less are deducted now.`;
    } else {
      treatment = "depreciate";
      reason = "decline_in_value";
      reasonLabel = `Decline in value: this item is over the $${employeeLimit} employee tools threshold.`;
    }
  } else if (assetLike) {
    if (amount <= iawo) {
      treatment = "expense_now";
      reason = "instant_asset_write_off";
      reasonLabel = `Instant asset write-off: eligible small-business assets up to $${iawo.toLocaleString("en-AU")} can be deducted now.`;
    } else {
      treatment = "depreciate";
      reason = "decline_in_value";
      reasonLabel = `Decline in value: this asset is over the $${iawo.toLocaleString("en-AU")} instant asset write-off threshold.`;
    }
  } else if (amount > ITEM_THRESHOLD && (entry.capital || entry.asset || entry.capitalPurchase)) {
    treatment = "depreciate";
    reason = "decline_in_value";
    reasonLabel = "Decline in value: this purchase is marked as a capital asset over $300.";
  }

  if (override === "expense_now" || override === "immediate" || override === "non_capital") {
    treatment = "expense_now";
    reason = "override";
    reasonLabel = "Override: you chose to expense this line now.";
  } else if (override === "depreciate" || override === "capital" || override === "decline_in_value") {
    treatment = "depreciate";
    reason = "override";
    reasonLabel = "Override: you chose to depreciate this line.";
  }

  const lifeYears = Number(entry && entry.effectiveLifeYears) > 0 ? Number(entry.effectiveLifeYears) : 4;
  const startDate = (entry && entry.date) || "";
  const daysHeld = daysHeldInYear(startDate, fy);
  const declineDeduction = round2(amount / lifeYears);
  const writeOffDeduction = amount;
  const thisYearDeduction = treatment === "depreciate" ? declineDeduction : writeOffDeduction;
  return {
    key: lineKey(row, index),
    index,
    description: String((row && (row.description || row.label)) || "Purchase").trim(),
    amount,
    treatment,
    treatmentLabel: treatment === "depreciate" ? "Depreciate" : "Expense now",
    reason,
    reasonLabel,
    overridden: reason === "override",
    capitalForBas: treatment === "depreciate" || (assetLike && amount > ITEM_THRESHOLD && treatment !== "expense_now"),
    method: treatment === "depreciate" ? "prime_cost" : reason === "instant_asset_write_off" ? "instant_asset_write_off" : "immediate",
    methodLabel:
      treatment === "depreciate"
        ? `Prime cost over ${lifeYears} years`
        : reason === "instant_asset_write_off"
          ? "Instant asset write-off"
          : "Immediate deduction",
    effectiveLifeYears: lifeYears,
    startDate,
    daysHeld,
    thisYearDeduction,
    closingValue: treatment === "depreciate" ? round2(Math.max(0, amount - thisYearDeduction)) : 0,
    comparison: {
      instantWriteOff: writeOffDeduction,
      declineInValue: declineDeduction,
    },
  };
}

function daysHeldInYear(startDate, fy) {
  const start = Date.parse(`${startDate}T00:00:00Z`);
  if (!Number.isFinite(start)) return 365;
  const yearStart = Number(String(fy || "").slice(0, 4));
  const end = Number.isFinite(yearStart) ? Date.parse(`${yearStart + 1}-06-30T00:00:00Z`) : Date.now();
  const asOf = Math.min(Date.now(), end);
  const from = Math.max(start, Number.isFinite(yearStart) ? Date.parse(`${yearStart}-07-01T00:00:00Z`) : start);
  return Math.max(1, Math.round((asOf - from) / 86400000) + 1);
}

function linesForEntry(entry) {
  const items = Array.isArray(entry && entry.lineItems) ? entry.lineItems.filter((row) => row && Number(row.amount)) : [];
  if (items.length) return items;
  return [
    {
      description: entry.vendor || entry.description || "Purchase",
      amount: entry.amount,
      category: entry.category,
    },
  ];
}

function isCreditPurchase(entry) {
  if (!entry) return false;
  if (entry.creditNote === true || entry.documentKind === "credit_note") return true;
  return Number(entry.amount) < 0;
}

function alignLineDeductionsToTaxEngine(entry, lines, profile, fy) {
  const calc = calcExpenseDeduction(entry, { ...profile, financialYear: fy });
  const entryDeduction = round2(calc && calc.deductibleAmount);
  const gross = round2(Math.abs(Number(entry && entry.amount) || 0));
  const lineAbs = round2(lines.reduce((sum, line) => sum + Math.abs(Number(line.amount) || 0), 0)) || gross;
  if (!(gross > 0) || !(lineAbs > 0)) {
    return { lines, thisYearDeduction: entryDeduction };
  }
  if (Math.abs(Math.abs(entryDeduction) - gross) <= 0.05) {
    return { lines, thisYearDeduction: entryDeduction };
  }
  let allocated = 0;
  const next = lines.map((line, index) => {
    const share =
      index === lines.length - 1
        ? round2(entryDeduction - allocated)
        : round2(entryDeduction * (Math.abs(Number(line.amount) || 0) / lineAbs));
    allocated = round2(allocated + share);
    return {
      ...line,
      treatment: "depreciate",
      treatmentLabel: "Depreciate",
      thisYearDeduction: share,
      closingValue: round2(Math.max(0, Math.abs(Number(line.amount) || 0) - Math.abs(share))),
      method: "prime_cost",
      methodLabel: `Prime cost over ${line.effectiveLifeYears || 4} years`,
    };
  });
  return { lines: next, thisYearDeduction: entryDeduction };
}

function inspectExpense(entry, profile = {}, fy) {
  if (!entry) return null;
  if (isCreditPurchase(entry)) return null;
  const year = fy || getFinancialYearForDate(entry.date) || (profile && profile.financialYear) || "";
  const classified = linesForEntry(entry).map((row, index) => classifyLine(entry, row, index, profile, year));
  const aligned = alignLineDeductionsToTaxEngine(entry, classified, profile, year);
  const split = capitalSplitForPurchase(entry);
  return {
    id: entry.id,
    date: entry.date,
    vendor: entry.vendor || "",
    category: entry.category || "",
    amount: round2(entry.amount),
    lines: aligned.lines,
    thisYearDeduction: aligned.thisYearDeduction,
    capitalAmount: split.capital,
    nonCapitalAmount: split.nonCapital,
  };
}

function buildInstantAssetSort(records, profile = {}, fy) {
  const active = withActiveLedger(records || {});
  const year = fy || (profile && profile.financialYear) || "";
  const findings = fyRows(active.expenses, year)
    .map((entry) => inspectExpense(entry, profile, year))
    .filter(Boolean);
  return {
    financialYear: year || null,
    itemThreshold: ITEM_THRESHOLD,
    instantAssetWriteOff: instantAssetWriteOffForYear(year),
    entityType: normalizeEntityType((profile && (profile.entityType || profile.driverType)) || "employee"),
    findings,
    note: "Working paper for BAS and EOFY. Expense-now lines stay in G11 unless you override a genuine capital item. Not a lodged return.",
  };
}

function applyLineOverride(entry, { key, index, treatment } = {}) {
  if (!entry) return null;
  const next = String(treatment || "").toLowerCase();
  if (next !== "expense_now" && next !== "depreciate") {
    const err = new Error("Choose expense now or depreciate.");
    err.status = 400;
    throw err;
  }
  const lines = linesForEntry(entry);
  const idx = Number.isInteger(Number(index)) ? Number(index) : lines.findIndex((row, i) => lineKey(row, i) === key);
  const row = lines[idx] || { description: key };
  const id = key || lineKey(row, idx);
  entry.assetLineOverrides = { ...(entry.assetLineOverrides || {}), [id]: next };
  return entry;
}

module.exports = {
  classifyLine,
  inspectExpense,
  buildInstantAssetSort,
  applyLineOverride,
  isCreditPurchase,
};
