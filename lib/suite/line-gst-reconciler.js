/**
 * Pro Line-Item & GST-Split Reconciler for Go Taxation Suite.
 *
 * Flags mixed-GST or fuel receipts whose extracted lines do not sum to the
 * stored total, or whose GST-free items dropped out of the breakdown.
 * Read-only until the taxpayer confirms the split. Not a lodged BAS.
 */

const { withActiveLedger } = require("../ledger-lifecycle");
const { getFinancialYearForDate } = require("./ato");
const { storedLineGst } = require("../line-gst");
const { isMixedGstVendorOrCategory } = require("./eofy-confidence");
const { normaliseLineItems, lineGstReconciles } = require("./scan-ledger");
const { lineLooksGstFree } = require("./breakdown");
const { supplierGstRegisteredFrom } = require("./scan-ledger");

const SUM_TOLERANCE = 0.05;
const FUEL_VENDOR_RE =
  /\b(bp|shell|ampol|caltex|7-eleven|united|puma|liberty|metro petroleum|fuel|diesel|unleaded|petrol)\b/i;

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function money(n) {
  return round2(n).toFixed(2);
}

function moneyClose(a, b, slack = SUM_TOLERANCE) {
  return Math.abs(round2(a) - round2(b)) <= slack;
}

function fyRows(list, fy) {
  return (Array.isArray(list) ? list : []).filter((row) => {
    if (!row || !row.id) return false;
    if (!fy) return true;
    return getFinancialYearForDate(row.date) === fy;
  });
}

function receiptIndex(receipts) {
  const map = new Map();
  for (const rec of Array.isArray(receipts) ? receipts : []) {
    if (rec && rec.id) map.set(rec.id, rec);
  }
  return map;
}

function receiptFor(entry, receiptsById) {
  if (!entry || !receiptsById) return null;
  if (entry.receiptId && receiptsById.has(entry.receiptId)) return receiptsById.get(entry.receiptId);
  return null;
}

function isFuelReceipt(entry, receipt) {
  if (!entry) return false;
  if (String(entry.category || "") === "fuel") return true;
  const ocr = (receipt && receipt.ocrResult) || {};
  const blob = `${entry.vendor || ""} ${entry.description || ""} ${ocr.vendor || ""} ${ocr.rawTextPreview || ""}`;
  return FUEL_VENDOR_RE.test(blob) || Boolean(ocr.fuelType || ocr.dieselLitres);
}

function lineItemsOf(entry, receipt) {
  const ocr = (receipt && receipt.ocrResult) || {};
  if (Array.isArray(entry && entry.lineItems) && entry.lineItems.length) {
    return normaliseLineItems(entry.lineItems);
  }
  return normaliseLineItems(ocr.lineItems);
}

function breakdownLinesOf(receipt) {
  const ocr = (receipt && receipt.ocrResult) || {};
  const rows = Array.isArray(ocr.componentBreakdown) ? ocr.componentBreakdown : [];
  return rows.filter((row) => row && row.type === "line");
}

function gstFreeItemsOf(lines, receipt) {
  const fromLines = (lines || []).filter((row) => row.gstFree || lineLooksGstFree(row));
  if (fromLines.length) return fromLines;
  const ocr = (receipt && receipt.ocrResult) || {};
  return normaliseLineItems(ocr.lineItems).filter((row) => row.gstFree || lineLooksGstFree(row));
}

function missingGstFreeFromBreakdown(gstFreeItems, breakdownLines) {
  if (!gstFreeItems.length) return [];
  const labels = new Set(
    (breakdownLines || []).map((row) => String(row.label || row.description || "").trim().toLowerCase())
  );
  return gstFreeItems.filter((item) => {
    const label = String(item.description || item.label || "").trim().toLowerCase();
    if (!label) return true;
    if (labels.has(label)) return false;
    return ![...labels].some((seen) => seen.includes(label) || label.includes(seen));
  });
}

function supplierNotGstRegistered(entry, receipt) {
  if (!entry) return false;
  if (entry.supplierGstRegistered === false || entry.gstRegistered === false) return true;
  const ocr = (receipt && receipt.ocrResult) || {};
  if (supplierGstRegisteredFrom(entry, ocr) === false) return true;
  const text = `${ocr.rawText || ""} ${ocr.rawTextPreview || ""} ${entry.description || ""} ${entry.notes || ""}`;
  return /not registered for gst|no gst (has been|was) charged|gst[\s-]*free supplier/i.test(text);
}

function inspectExpense(entry, receipt) {
  if (!entry) return null;
  const lines = lineItemsOf(entry, receipt);
  const mixed = isMixedGstVendorOrCategory(entry);
  const fuel = isFuelReceipt(entry, receipt);
  if (!mixed && !fuel && lines.length < 2) return null;

  const total = round2(entry.amount);
  const gst = storedLineGst(entry);
  const lineSum = round2(lines.reduce((sum, row) => sum + Math.abs(Number(row.amount) || 0), 0));
  const gstFreeItems = gstFreeItemsOf(lines, receipt);
  const missingGstFree = missingGstFreeFromBreakdown(gstFreeItems, breakdownLinesOf(receipt));
  const flags = [];

  if (lines.length >= 2 && total > 0 && !moneyClose(lineSum, total) && !moneyClose(lineSum + Math.abs(Number(gst) || 0), total)) {
    flags.push({
      kind: "line_sum_mismatch",
      lineSum,
      total,
      detail: `Line items sum to $${money(lineSum)} but the receipt total is $${money(total)}.`,
    });
  }

  if (missingGstFree.length) {
    flags.push({
      kind: "gst_free_missing",
      missing: missingGstFree.map((row) => row.description || row.label),
      detail: `${missingGstFree.length} GST-free item(s) are missing from the Breakdown-by-type table.`,
    });
  }

  const split = entry.mixedGstSplit;
  const splitAgrees =
    split &&
    split.gstCredit != null &&
    gst != null &&
    moneyClose(split.gstCredit, gst, Math.max(0.06, Math.abs(gst) * 0.05));

  if (
    (mixed || gstFreeItems.length) &&
    lines.length >= 2 &&
    gst != null &&
    !supplierNotGstRegistered(entry, receipt) &&
    !splitAgrees &&
    !lineGstReconciles({ ...entry, lineItems: lines })
  ) {
    flags.push({
      kind: "gst_split_mismatch",
      gstAmount: gst,
      detail: `Stored GST $${money(gst || 0)} does not match the taxable / GST-free line split.`,
    });
  }

  if (!flags.length) return null;
  if (entry.lineGstReconciled === true) {
    return {
      id: `reconcile-${entry.id}`,
      entryId: entry.id,
      reconciled: true,
      flags,
      lineSum,
      total,
      gstAmount: gst,
    };
  }

  return {
    id: `reconcile-${entry.id}`,
    kind: "line_gst_reconcile",
    severity: flags.some((flag) => flag.kind === "line_sum_mismatch") ? "high" : "medium",
    entryId: entry.id,
    receiptId: entry.receiptId || (receipt && receipt.id) || null,
    date: entry.date || "",
    vendor: entry.vendor || "",
    amount: total,
    total,
    gstAmount: gst,
    lineSum,
    mixedGst: mixed,
    fuel,
    flags,
    title: fuel && !mixed ? "Fuel receipt lines need a check" : "Line items and GST split need a check",
    detail: `${entry.vendor || "Expense"} on ${entry.date || "unknown date"}: ${flags.map((flag) => flag.detail).join(" ")} Confirm the split before EOFY export.`,
    ledgerType: "expense",
    action: "reconcile",
    reconciled: false,
  };
}

function inspectScan(ocr = {}, amount) {
  const fakeEntry = {
    id: "scan",
    amount: amount != null ? amount : ocr.amount,
    gstAmount: ocr.gstAmount ?? ocr.gst,
    category: ocr.suggestedCategory || ocr.category,
    vendor: ocr.vendor,
    lineItems: ocr.lineItems,
    date: ocr.date,
  };
  return inspectExpense(fakeEntry, { ocrResult: ocr });
}

function buildLineGstReconcileCheck(records, financialYear) {
  const active = withActiveLedger(records || {});
  const fy =
    financialYear ||
    (active.profile && active.profile.financialYear) ||
    (records && records.profile && records.profile.financialYear);
  const expenses = fyRows(active.expenses, fy);
  const receiptsById = receiptIndex(active.receipts || (records && records.receipts));
  const findings = [];
  const reconciled = [];
  for (const exp of expenses) {
    const result = inspectExpense(exp, receiptFor(exp, receiptsById));
    if (!result) continue;
    if (result.reconciled) reconciled.push(result);
    else findings.push(result);
  }
  return {
    product: "suite",
    feature: "line_gst_reconciler",
    financialYear: fy || null,
    generatedAt: new Date().toISOString(),
    counts: {
      flagged: findings.length,
      reconciled: reconciled.length,
    },
    findings,
    reconciled,
    note: "Pro checks mixed-GST shop dockets and phone or internet bills before EOFY export. Confirm each flagged split against the receipt. This is not a lodged activity statement.",
  };
}

function confirmLineGstReconcile(records, entryId, username) {
  const entry = ((records && records.expenses) || []).find((row) => row && row.id === entryId && !row.deletedAt);
  if (!entry) return null;
  entry.lineGstReconciled = true;
  entry.lineGstReconciledAt = new Date().toISOString();
  entry.lineGstReconciledBy = username || null;
  return entry;
}

module.exports = {
  SUM_TOLERANCE,
  inspectExpense,
  inspectScan,
  buildLineGstReconcileCheck,
  confirmLineGstReconcile,
  isFuelReceipt,
  supplierNotGstRegistered,
};
