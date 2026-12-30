/**
 * Suite BAS capital split.
 *
 * G10 is a capital purchase only when the item is genuinely capital:
 * a user/capital flag, or a depreciating asset whose cost is over the
 * per-item $300 threshold. A hardware docket whose every line is $300
 * or less stays in G11, even when the shop category is tools.
 */

const CAPITAL_CATEGORIES = new Set(["tools_equipment", "computer_software", "navigation_comms"]);
const ITEM_THRESHOLD = 300;

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function purchaseAmount(entry) {
  const split = entry && entry.mixedGstSplit;
  if (split && split.businessAmount != null && Number.isFinite(Number(split.businessAmount))) {
    return round2(split.businessAmount);
  }
  return round2(entry && entry.amount);
}

function lineAmount(row) {
  return round2(Math.abs(Number(row && row.amount) || 0));
}

function flaggedCapital(entry) {
  return Boolean(entry && (entry.capital === true || entry.asset === true || entry.capitalPurchase === true));
}

function lineOverride(entry, row, index) {
  const overrides = (entry && (entry.assetLineOverrides || entry.instantAssetOverrides)) || {};
  const key = String((row && (row.description || row.label)) || index);
  const hit = overrides[key] || overrides[String(index)];
  return hit && typeof hit === "object" ? hit.treatment || hit : hit;
}

function lineLooksCapital(entry, row, index) {
  const override = String(lineOverride(entry, row, index) || "").toLowerCase();
  if (override === "depreciate" || override === "capital" || override === "decline_in_value") return true;
  if (override === "expense_now" || override === "immediate" || override === "non_capital") return false;
  if (row && (row.capital === true || row.asset === true)) return true;
  const amount = lineAmount(row);
  if (!(amount > ITEM_THRESHOLD)) return false;
  const cat = String((row && row.category) || (entry && entry.category) || "");
  return CAPITAL_CATEGORIES.has(cat) || flaggedCapital(entry);
}

function capitalSplitForPurchase(entry) {
  const total = purchaseAmount(entry);
  const absTotal = Math.abs(total);
  const sign = total < 0 ? -1 : 1;
  if (!entry || absTotal === 0) return { capital: 0, nonCapital: 0 };

  const lines = Array.isArray(entry.lineItems) ? entry.lineItems.filter((row) => row && lineAmount(row) > 0) : [];
  if (flaggedCapital(entry) && !lines.length) {
    return { capital: total, nonCapital: 0 };
  }

  if (lines.length) {
    let capitalAbs = 0;
    lines.forEach((row, index) => {
      if (lineLooksCapital(entry, row, index)) capitalAbs = round2(capitalAbs + lineAmount(row));
    });
    if (capitalAbs > absTotal + 0.05) capitalAbs = absTotal;
    const capital = round2(sign * capitalAbs);
    return { capital, nonCapital: round2(total - capital) };
  }

  const cat = String(entry.category || "");
  const overThreshold = absTotal > ITEM_THRESHOLD;
  if (flaggedCapital(entry) || (CAPITAL_CATEGORIES.has(cat) && overThreshold)) {
    return { capital: total, nonCapital: 0 };
  }
  return { capital: 0, nonCapital: total };
}

function isSuiteCapitalPurchase(entry) {
  return Math.abs(capitalSplitForPurchase(entry).capital) > 0.004;
}

module.exports = {
  CAPITAL_CATEGORIES,
  ITEM_THRESHOLD,
  capitalSplitForPurchase,
  isSuiteCapitalPurchase,
};
