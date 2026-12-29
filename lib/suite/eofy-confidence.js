/**
 * Read-only EOFY Confidence & Substantiation Check for Go Taxation Suite.
 *
 * Audits the saved FY ledger ahead of 30 June. Never writes or rewrites rows.
 * Assistance only — not tax advice and not a lodged return.
 */

const { withActiveLedger } = require("../ledger-lifecycle");
const { getFinancialYearForDate } = require("./ato");
const { storedLineGst } = require("../line-gst");
const { isValidAbn, normaliseAbn } = require("../vendor-enrichment");
const { vendorsMatch, amountsMatch, normalizeDate } = require("../duplicate-receipt");
const {
  lineGstReconciles,
  supplierGstRegisteredFrom,
} = require("./scan-ledger");

const RECEIPT_THRESHOLD = 300;
const GST_TOLERANCE = 0.06;
const TAX_INVOICE_ABN_THRESHOLD = 82.5;

const MIXED_GST_CATEGORIES = new Set([
  "groceries_travel",
  "office_admin",
  "business_supplies",
  "other_work",
]);

const MIXED_GST_VENDOR_RE =
  /\b(woolworths|woolies|coles|aldi|iga|foodworks|costco|spar|foodland|drakes|harris\s*farm|officeworks|office\s*works|staples|supermarket|grocery|grocer)\b/i;

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function money(n) {
  return round2(n).toFixed(2);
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

function hasStoredReceipt(entry, receiptsById) {
  if (!entry) return false;
  if (entry.noReceipt === true) return false;
  const id = entry.receiptId;
  if (!id) return false;
  return receiptsById.has(id);
}

function gstAmountOf(entry) {
  const stored = storedLineGst(entry);
  if (stored != null) return stored;
  return 0;
}

function gstLooksZero(gst) {
  return Math.abs(Number(gst) || 0) < 0.005;
}

function gstLooksFullRate(amount, gst) {
  const total = Math.abs(Number(amount) || 0);
  const g = Math.abs(Number(gst) || 0);
  if (!(total > 0)) return gstLooksZero(g);
  const expected = round2(total / 11);
  return Math.abs(g - expected) <= Math.max(GST_TOLERANCE, total * 0.005);
}

function isMixedGstVendorOrCategory(entry) {
  if (!entry) return false;
  if (MIXED_GST_CATEGORIES.has(String(entry.category || ""))) return true;
  const blob = `${entry.vendor || ""} ${entry.description || ""} ${entry.notes || ""}`;
  return MIXED_GST_VENDOR_RE.test(blob);
}

function vendorAbnOf(entry, receipt) {
  const stored = normaliseAbn((entry && (entry.vendorAbn || entry.supplierAbn || entry.abn)) || "");
  if (stored) return stored;
  const ocr = receipt && receipt.ocrResult;
  return normaliseAbn((ocr && (ocr.vendorAbn || ocr.supplierAbn || ocr.abn)) || "");
}

function receiptFor(entry, receiptsById) {
  if (!entry || !receiptsById) return null;
  if (entry.receiptId && receiptsById.has(entry.receiptId)) return receiptsById.get(entry.receiptId);
  return null;
}

function supplierNotGstRegistered(entry, receipt) {
  if (!entry) return false;
  if (entry.supplierGstRegistered === false) return true;
  const ocr = (receipt && receipt.ocrResult) || {};
  const registered = supplierGstRegisteredFrom(entry, ocr);
  if (registered === false) return true;
  if (entry.gstRegistered === false && gstLooksZero(gstAmountOf(entry))) return true;
  return false;
}

function mixedGstSplitAgrees(entry, receipt) {
  const gst = gstAmountOf(entry);
  if (gstLooksZero(gst)) return false;
  const ocr = (receipt && receipt.ocrResult) || {};
  const text = `${ocr.rawText || ""} ${ocr.rawTextPreview || ""} ${entry.description || ""}`;
  const taxableHit = text.match(/taxable(?:\s+items?)?\s*\$?\s*(\d+\.\d{2})/i);
  const gstFreeHit = text.match(/gst[\s-]*free(?:\s+items?|\s+total)?\s*\$?\s*(\d+\.\d{2})/i);
  if (taxableHit) {
    const taxable = Number(taxableHit[1]);
    if (taxable > 0 && Math.abs(round2(taxable / 11) - gst) <= Math.max(GST_TOLERANCE, taxable * 0.02)) {
      return true;
    }
  }
  if (gstFreeHit) {
    const gstFree = Number(gstFreeHit[1]);
    const taxable = round2(Math.abs(Number(entry.amount) || 0) - gstFree);
    if (taxable > 0 && Math.abs(round2(taxable / 11) - gst) <= Math.max(GST_TOLERANCE, taxable * 0.02)) {
      return true;
    }
  }
  const lines = Array.isArray(entry.lineItems) ? entry.lineItems : [];
  if (lines.length >= 2) {
    const gstFree = lines
      .filter((row) => row && (row.gstFree || /\bgst[\s-]*free\b/i.test(String(row.description || row.label || ""))))
      .reduce((sum, row) => sum + Math.abs(Number(row.amount) || 0), 0);
    if (gstFree > 0) {
      const taxable = round2(Math.abs(Number(entry.amount) || 0) - gstFree);
      if (taxable > 0 && Math.abs(round2(taxable / 11) - gst) <= Math.max(GST_TOLERANCE, taxable * 0.02)) {
        return true;
      }
    }
  }
  return false;
}

function expenseForGstCheck(entry, receipt) {
  if (!entry) return entry;
  const ocr = (receipt && receipt.ocrResult) || {};
  const lineItems =
    Array.isArray(entry.lineItems) && entry.lineItems.length
      ? entry.lineItems
      : Array.isArray(ocr.lineItems)
        ? ocr.lineItems
        : [];
  return { ...entry, lineItems };
}

function actionFor(kind, entry, extra = {}) {
  const ledgerType = kind === "income" ? "income" : "expense";
  return {
    ledgerType,
    entryId: entry && entry.id,
    date: (entry && entry.date) || "",
    vendor: (entry && (entry.vendor || entry.payer || entry.entity)) || "",
    amount: round2(entry && entry.amount),
    action: extra.action || "edit",
    ...extra,
  };
}

function findMissingReceipts(expenses, receiptsById) {
  const findings = [];
  for (const exp of expenses) {
    const amount = round2(exp.amount);
    if (!(amount > RECEIPT_THRESHOLD)) continue;
    if (hasStoredReceipt(exp, receiptsById)) continue;
    findings.push({
      id: `receipt-${exp.id}`,
      kind: "missing_receipt",
      severity: "high",
      title: `Claim over $${RECEIPT_THRESHOLD} has no stored receipt`,
      detail: `${exp.vendor || "Expense"} on ${exp.date || "unknown date"} is $${money(amount)}. ATO written evidence is needed for claims over $${RECEIPT_THRESHOLD}. Attach the receipt or confirm the row before lodging.`,
      ...actionFor("expense", exp, { action: "attach" }),
    });
  }
  return findings;
}

function findMixedGst(expenses, receiptsById) {
  const findings = [];
  for (const exp of expenses) {
    const amount = round2(exp.amount);
    if (!(amount > 0)) continue;
    const receipt = receiptFor(exp, receiptsById);
    const gst = gstAmountOf(exp);
    const checked = expenseForGstCheck(exp, receipt);
    if (gstLooksZero(gst) && supplierNotGstRegistered(exp, receipt)) continue;
    if (lineGstReconciles(checked)) continue;
    if (mixedGstSplitAgrees(checked, receipt)) continue;

    const mixedShop = isMixedGstVendorOrCategory(exp);
    const neitherClean = !gstLooksZero(gst) && !gstLooksFullRate(amount, gst);
    if (!neitherClean && !mixedShop) continue;

    const reason = neitherClean
      ? `GST $${money(gst)} is neither $0.00 nor about 1/11th of $${money(amount)} ($${money(amount / 11)}).`
      : `Supermarket, grocery or office dockets often mix GST-free and taxable lines. Stored GST is $${money(gst)}.`;

    findings.push({
      id: `gst-${exp.id}`,
      kind: "mixed_gst",
      severity: neitherClean ? "high" : "medium",
      title: neitherClean ? "GST split needs a review" : "Mixed-GST shop receipt — review the split",
      detail: `${exp.vendor || "Expense"} on ${exp.date || "unknown date"}: ${reason} Open the row and confirm the GST figure before BAS or EOFY export.`,
      gstAmount: gst,
      expectedGst: round2(amount / 11),
      ...actionFor("expense", exp),
    });
  }
  return findings;
}

function findUnverifiedLowConfidence(expenses) {
  const findings = [];
  for (const exp of expenses) {
    if (exp.lowConfidence !== true && String(exp.scanConfidence || "").toLowerCase() !== "low") continue;
    if (exp.confidenceVerified === true) continue;
    findings.push({
      id: `confidence-${exp.id}`,
      kind: "low_confidence",
      severity: "medium",
      title: "Low-confidence scan was saved without a field check",
      detail: `${exp.vendor || "Expense"} on ${exp.date || "unknown date"} was read with low confidence. Open the row and confirm the total, GST and vendor before lodging.`,
      ...actionFor("expense", exp),
    });
  }
  return findings;
}

function pairKey(row) {
  return `${normalizeDate(row.date) || ""}|${round2(row.amount).toFixed(2)}`;
}

function findDuplicates(expenses, income) {
  const findings = [];
  const scan = (rows, ledgerType) => {
    const groups = new Map();
    for (const row of rows) {
      if (!(round2(row.amount) > 0)) continue;
      const key = pairKey(row);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      for (let i = 0; i < group.length; i += 1) {
        for (let j = i + 1; j < group.length; j += 1) {
          const a = group[i];
          const b = group[j];
          const nameA = a.vendor || a.payer || a.entity || "";
          const nameB = b.vendor || b.payer || b.entity || "";
          const sameVendor = !nameA || !nameB || vendorsMatch(nameA, nameB);
          if (!sameVendor && nameA && nameB) continue;
          if (!amountsMatch(a.amount, b.amount)) continue;
          findings.push({
            id: `dup-${ledgerType}-${a.id}-${b.id}`,
            kind: "duplicate",
            severity: "high",
            title: "Possible duplicate ledger rows",
            detail: `${nameA || nameB || "Row"} on ${a.date || b.date} appears twice at $${money(a.amount)}. Keep one row and remove or edit the other before lodging.`,
            otherEntryId: b.id,
            ...actionFor(ledgerType, a),
          });
        }
      }
    }
  };
  scan(expenses, "expense");
  scan(income, "income");
  return findings;
}

function findAbnAnomalies(expenses, income, profile = {}, receiptsById) {
  const findings = [];
  const gstRegistered = profile.gstRegistered === true || profile.gstRegistered === "true";

  for (const exp of expenses) {
    const amount = round2(exp.amount);
    const gst = gstAmountOf(exp);
    const abn = vendorAbnOf(exp, receiptFor(exp, receiptsById));
    if (abn && !isValidAbn(abn)) {
      findings.push({
        id: `abn-invalid-${exp.id}`,
        kind: "abn_anomaly",
        severity: "medium",
        title: "Supplier ABN fails the checksum",
        detail: `${exp.vendor || "Expense"} on ${exp.date || "unknown date"} has ABN ${abn}, which is not a valid Australian Business Number. Correct it on the row.`,
        ...actionFor("expense", exp),
      });
    }
    if (gst > 0 && !abn && amount >= TAX_INVOICE_ABN_THRESHOLD) {
      findings.push({
        id: `abn-missing-${exp.id}`,
        kind: "abn_anomaly",
        severity: "medium",
        title: "GST claimed without a supplier ABN",
        detail: `${exp.vendor || "Expense"} on ${exp.date || "unknown date"} stores GST $${money(gst)} but no supplier ABN. Tax invoices of $${TAX_INVOICE_ABN_THRESHOLD.toFixed(2)} or more should show the supplier ABN.`,
        ...actionFor("expense", exp),
      });
    }
    if (gstRegistered && gstLooksZero(gst) && amount >= TAX_INVOICE_ABN_THRESHOLD && abn && isValidAbn(abn)) {
      findings.push({
        id: `gst-reg-${exp.id}`,
        kind: "abn_anomaly",
        severity: "low",
        title: "GST-registered profile with $0 GST and a supplier ABN",
        detail: `${exp.vendor || "Expense"} on ${exp.date || "unknown date"} has ABN ${abn} and $0.00 GST. Confirm the supplier is not registered, or enter the GST from the tax invoice.`,
        ...actionFor("expense", exp),
      });
    }
  }

  for (const inc of income) {
    const amount = round2(inc.amount || inc.grossTotal);
    const gst = gstAmountOf(inc);
    const abn = vendorAbnOf(inc, receiptFor(inc, receiptsById));
    if (abn && !isValidAbn(abn)) {
      findings.push({
        id: `abn-invalid-inc-${inc.id}`,
        kind: "abn_anomaly",
        severity: "medium",
        title: "Payer ABN fails the checksum",
        detail: `${inc.payer || inc.entity || "Income"} on ${inc.date || "unknown date"} has ABN ${abn}, which is not valid. Correct it on the row.`,
        ...actionFor("income", inc),
      });
    }
    if (gstRegistered && gst > 0 && !abn && amount >= TAX_INVOICE_ABN_THRESHOLD) {
      findings.push({
        id: `abn-missing-inc-${inc.id}`,
        kind: "abn_anomaly",
        severity: "low",
        title: "GST on income without a payer ABN",
        detail: `${inc.payer || inc.entity || "Income"} on ${inc.date || "unknown date"} stores GST $${money(gst)} but no payer ABN.`,
        ...actionFor("income", inc),
      });
    }
  }

  return findings;
}

function readinessScore({
  expenseCount,
  incomeCount,
  missingReceipts,
  mixedGst,
  duplicates,
  abnAnomalies,
  lowConfidence,
}) {
  const total = (expenseCount || 0) + (incomeCount || 0);
  if (total === 0) {
    return {
      score: 100,
      empty: true,
      label: "No saved FY rows yet",
      summary: "Add income and expenses for this financial year, then run the check again.",
    };
  }
  let deductions = 0;
  deductions += Math.min(40, (missingReceipts || []).length * 10);
  deductions += Math.min(25, (mixedGst || []).length * 5);
  deductions += Math.min(24, (duplicates || []).length * 8);
  deductions += Math.min(20, (abnAnomalies || []).length * 4);
  deductions += Math.min(15, (lowConfidence || []).length * 5);
  const score = Math.max(0, Math.min(100, 100 - deductions));
  let label = "Ready to review with your agent";
  if (score < 50) label = "Needs work before lodging";
  else if (score < 80) label = "Several items to clear";
  else if (score < 100) label = "Almost ready";
  const flagged =
    (missingReceipts || []).length +
    (mixedGst || []).length +
    (duplicates || []).length +
    (abnAnomalies || []).length +
    (lowConfidence || []).length;
  return {
    score,
    empty: false,
    label,
    summary:
      score === 100
        ? "No substantiation, GST-split, duplicate or ABN issues were flagged on this FY ledger."
        : `${flagged} item(s) to review before lodging or exporting.`,
  };
}

/**
 * @param {object} records user records (active or raw)
 * @param {object} profile
 * @param {string} financialYear
 */
function buildEofyConfidenceCheck(records, profile = {}, financialYear) {
  const active = withActiveLedger(records || {});
  const fy = financialYear || (profile && profile.financialYear) || (active.profile && active.profile.financialYear);
  const expenses = fyRows(active.expenses, fy);
  const income = fyRows(active.income, fy);
  const receiptsById = receiptIndex(active.receipts || (records && records.receipts));

  const missingReceipts = findMissingReceipts(expenses, receiptsById);
  const mixedGst = findMixedGst(expenses, receiptsById);
  const duplicates = findDuplicates(expenses, income);
  const abnAnomalies = findAbnAnomalies(expenses, income, profile || active.profile || {}, receiptsById);
  const lowConfidence = findUnverifiedLowConfidence(expenses);
  const readiness = readinessScore({
    expenseCount: expenses.length,
    incomeCount: income.length,
    missingReceipts,
    mixedGst,
    duplicates,
    abnAnomalies,
    lowConfidence,
  });

  const actions = [...missingReceipts, ...mixedGst, ...duplicates, ...abnAnomalies, ...lowConfidence].map((row) => ({
    id: row.id,
    kind: row.kind,
    title: row.title,
    detail: row.detail,
    ledgerType: row.ledgerType,
    entryId: row.entryId,
    action: row.action || "edit",
  }));

  return {
    product: "suite",
    readOnly: true,
    financialYear: fy || null,
    generatedAt: new Date().toISOString(),
    threshold: RECEIPT_THRESHOLD,
    counts: {
      expenses: expenses.length,
      income: income.length,
      missingReceipts: missingReceipts.length,
      mixedGst: mixedGst.length,
      duplicates: duplicates.length,
      abnAnomalies: abnAnomalies.length,
      lowConfidence: lowConfidence.length,
    },
    readiness,
    missingReceipts,
    mixedGst,
    duplicates,
    abnAnomalies,
    lowConfidence,
    actions,
    note: "This check reads your saved Suite ledger. It does not change any row. Confirm figures against your receipts before lodging.",
  };
}

module.exports = {
  RECEIPT_THRESHOLD,
  buildEofyConfidenceCheck,
  gstLooksFullRate,
  gstLooksZero,
  hasStoredReceipt,
  isMixedGstVendorOrCategory,
  lineGstReconciles,
};
