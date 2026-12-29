/**
 * Pro Mixed-GST Shop Splitter for Go Taxation Suite.
 *
 * Splits a mixed grocery / supplies docket into GST-free and taxable
 * portions from the line items. Private lines stay off the claim.
 * Never blocks saving. Not a lodged BAS.
 */

const { withActiveLedger } = require("../ledger-lifecycle");
const { getFinancialYearForDate } = require("./ato");
const { storedLineGst } = require("../line-gst");
const { lineLooksGstFree } = require("./breakdown");
const { isMixedGstVendorOrCategory } = require("./eofy-confidence");

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function moneyClose(a, b, slack = 0.08) {
  return Math.abs(round2(a) - round2(b)) <= slack;
}

function lineItemsOf(entry, ocr = {}) {
  if (Array.isArray(entry && entry.lineItems) && entry.lineItems.length) return entry.lineItems;
  if (Array.isArray(ocr.lineItems) && ocr.lineItems.length) return ocr.lineItems;
  return [];
}

function classifyLine(row, exGst) {
  const amount = round2(Math.abs(Number(row && row.amount) || 0));
  const gstFree = Boolean(row && (row.gstFree || lineLooksGstFree(row)));
  const inclusive = exGst ? round2(amount * 1.1) : amount;
  const gst = gstFree ? 0 : round2(inclusive / 11);
  return {
    description: String((row && (row.description || row.label)) || "Item").trim(),
    amount: inclusive,
    gstFree,
    gstAmount: gst,
    private: Boolean(row && (row.private || row.nonDeductible)),
  };
}

function splitFromLines(lines, { total, gst, exGst } = {}) {
  const classified = (lines || []).map((row) => classifyLine(row, exGst)).filter((row) => row.amount > 0);
  if (classified.length < 2) return null;
  const gstFreeLines = classified.filter((row) => row.gstFree);
  const taxableLines = classified.filter((row) => !row.gstFree);
  if (!gstFreeLines.length || !taxableLines.length) return null;

  let gstFreeAmount = round2(gstFreeLines.reduce((sum, row) => sum + row.amount, 0));
  let taxableAmount = round2(taxableLines.reduce((sum, row) => sum + row.amount, 0));
  const lineSum = round2(gstFreeAmount + taxableAmount);
  const receiptTotal = round2(Math.abs(Number(total) || 0));
  if (receiptTotal > 0 && !moneyClose(lineSum, receiptTotal, 0.12) && moneyClose(lineSum + Math.abs(Number(gst) || 0), receiptTotal, 0.12)) {
    taxableAmount = round2(taxableAmount + Math.abs(Number(gst) || 0));
  }

  const privateAmount = round2(classified.filter((row) => row.private).reduce((sum, row) => sum + row.amount, 0));
  const businessAmount = round2(Math.max(0, (receiptTotal || lineSum) - privateAmount));
  const businessTaxable = round2(
    classified.filter((row) => !row.gstFree && !row.private).reduce((sum, row) => sum + row.amount, 0)
  );
  const storedGst = gst != null && gst !== "" && Number.isFinite(Number(gst)) ? round2(gst) : null;
  const gstCredit = storedGst != null ? storedGst : round2(businessTaxable / 11);

  return {
    mixed: true,
    lines: classified,
    gstFreeAmount,
    taxableAmount,
    gstCredit,
    privateAmount,
    businessAmount,
    receiptTotal: receiptTotal || lineSum,
  };
}

function splitExpense(entry = {}, ocr = {}) {
  const lines = lineItemsOf(entry, ocr);
  const split = splitFromLines(lines, {
    total: entry.amount != null ? entry.amount : ocr.amount,
    gst: storedLineGst(entry) != null ? storedLineGst(entry) : ocr.gstAmount ?? ocr.gst,
    exGst: Boolean(entry.lineItemsExGst || ocr.lineItemsExGst),
  });
  if (!split) return null;
  if (!isMixedGstVendorOrCategory(entry) && !split.lines.some((row) => row.gstFree)) return null;
  return split;
}

function applySplitToEntry(entry, split, privateDescriptions = []) {
  if (!entry || !split) return entry;
  const privateSet = new Set((privateDescriptions || []).map((name) => String(name || "").trim().toLowerCase()));
  const lines = (split.lines || []).map((row) => ({
    ...row,
    private: row.private || privateSet.has(String(row.description || "").trim().toLowerCase()),
  }));
  const next = splitFromLines(lines, {
    total: entry.amount,
    gst: storedLineGst(entry),
    exGst: false,
  });
  if (!next) return entry;
  entry.mixedGstSplit = next;
  entry.lineItems = next.lines.map((row) => ({
    description: row.description,
    amount: row.amount,
    gstFree: row.gstFree || undefined,
    gstAmount: row.gstAmount,
    private: row.private || undefined,
  }));
  if (next.gstCredit != null) entry.gstAmount = next.gstCredit;
  return entry;
}

function inspectScan(ocr = {}) {
  return splitExpense(
    {
      amount: ocr.amount,
      gstAmount: ocr.gstAmount ?? ocr.gst,
      category: ocr.suggestedCategory || ocr.category,
      vendor: ocr.vendor,
      lineItems: ocr.lineItems,
      lineItemsExGst: ocr.lineItemsExGst,
    },
    ocr
  );
}

function fyRows(list, fy) {
  return (Array.isArray(list) ? list : []).filter((row) => {
    if (!row || !row.id || row.deletedAt) return false;
    if (!fy) return true;
    return getFinancialYearForDate(row.date) === fy;
  });
}

function buildMixedGstSplitCheck(records, financialYear) {
  const active = withActiveLedger(records || {});
  const fy =
    financialYear ||
    (active.profile && active.profile.financialYear) ||
    (records && records.profile && records.profile.financialYear);
  const receipts = new Map();
  for (const rec of active.receipts || []) {
    if (rec && rec.id) receipts.set(rec.id, rec);
  }
  const findings = [];
  for (const exp of fyRows(active.expenses, fy)) {
    const receipt = exp.receiptId ? receipts.get(exp.receiptId) : null;
    const split = exp.mixedGstSplit || splitExpense(exp, (receipt && receipt.ocrResult) || {});
    if (!split) continue;
    findings.push({
      id: `split-${exp.id}`,
      entryId: exp.id,
      date: exp.date || "",
      vendor: exp.vendor || "",
      amount: round2(exp.amount),
      split,
      title: "Mixed-GST shop split",
      detail: `${exp.vendor || "Expense"}: GST-free $${split.gstFreeAmount.toFixed(2)}, taxable $${split.taxableAmount.toFixed(2)}, GST credit $${Number(split.gstCredit || 0).toFixed(2)}.`,
    });
  }
  return {
    product: "suite",
    feature: "mixed_gst_splitter",
    financialYear: fy || null,
    generatedAt: new Date().toISOString(),
    counts: { split: findings.length },
    findings,
    note: "Pro splits mixed-GST shop dockets into GST-free and taxable portions. Mark private lines so only the business share is claimed. Saving is never blocked.",
  };
}

module.exports = {
  splitExpense,
  splitFromLines,
  applySplitToEntry,
  inspectScan,
  buildMixedGstSplitCheck,
};
