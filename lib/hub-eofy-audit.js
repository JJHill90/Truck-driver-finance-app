/**
 * GoTaxation Hub Pro — EOFY pre-lodgement receipt audit.
 *
 * Read-only inspection of saved FY expense rows and linked receipt metadata.
 * Never writes, edits, or deletes ledger rows. Suite does not call this.
 */
const { getFinancialYearForDate, getCategoryMeta, SUBSTANTIATION } = require("./ato-standards");
const { withActiveLedger } = require("./ledger-lifecycle");
const { toIsoAusDate } = require("./aus-date");
const { normalizeVendor, vendorsMatch, parseLabeledFilename } = require("./duplicate-receipt");

const CLAIM_RECEIPT_THRESHOLD = SUBSTANTIATION.totalWorkExpensesReceiptThreshold || 300;
const AMOUNT_TOLERANCE = 0.01;
const GST_TOLERANCE = 0.05;

const FLAG_WEIGHT = {
  missing_receipt: 40,
  duplicate: 30,
  mismatch_amount: 25,
  mismatch_date: 20,
  mismatch_gst: 15,
  mismatch_category: 10,
};

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function moneyClose(a, b, tol) {
  const aa = Number(a);
  const bb = Number(b);
  if (!Number.isFinite(aa) || !Number.isFinite(bb)) return false;
  return Math.abs(aa - bb) <= tol;
}

function isoDate(value) {
  if (value == null || value === "") return null;
  return toIsoAusDate(value) || String(value).slice(0, 10) || null;
}

function fyOf(entry, fy) {
  if (!fy) return true;
  return getFinancialYearForDate(entry && entry.date) === fy;
}

function receiptForExpense(records, expense) {
  const receipts = (records && records.receipts) || [];
  const id = expense && expense.receiptId;
  if (id) {
    const found = receipts.find((r) => r && String(r.id) === String(id) && !r.deletedAt);
    if (found) return found;
  }
  if (!expense || !expense.id) return null;
  return (
    receipts.find(
      (r) => r && !r.deletedAt && r.linkedExpenseId && String(r.linkedExpenseId) === String(expense.id)
    ) || null
  );
}

function hasStoredReceiptImage(receipt) {
  return Boolean(receipt && receipt.imagePath);
}

function ocrOf(receipt) {
  return (receipt && receipt.ocrResult && typeof receipt.ocrResult === "object" && receipt.ocrResult) || null;
}

function scanAmount(ocr, receipt) {
  if (ocr && ocr.amount != null && ocr.amount !== "") return round2(ocr.amount);
  const labeled = parseLabeledFilename(receipt && receipt.filename);
  if (labeled) return labeled.amount;
  return null;
}

function scanGst(ocr) {
  if (!ocr) return null;
  if (ocr.gstAmount != null && ocr.gstAmount !== "") return round2(ocr.gstAmount);
  if (ocr.gst != null && ocr.gst !== "") return round2(ocr.gst);
  return null;
}

function scanDate(ocr, receipt) {
  const fromOcr = isoDate(ocr && ocr.date);
  if (fromOcr) return fromOcr;
  const labeled = parseLabeledFilename(receipt && receipt.filename);
  return labeled ? labeled.date : null;
}

function scanCategory(ocr) {
  const id = ocr && ocr.suggestedCategory;
  return id ? String(id) : null;
}

function descriptionsMatch(a, b) {
  const na = normalizeVendor(a);
  const nb = normalizeVendor(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.length >= 4 && nb.length >= 4 && (na.includes(nb) || nb.includes(na))) return true;
  return false;
}

function similarParty(a, b) {
  if (vendorsMatch(a && a.vendor, b && b.vendor)) return true;
  if (descriptionsMatch(a && a.description, b && b.description)) return true;
  if (vendorsMatch(a && a.vendor, b && b.description)) return true;
  if (vendorsMatch(a && a.description, b && b.vendor)) return true;
  return false;
}

function categoryLabel(id) {
  const meta = getCategoryMeta(id);
  return (meta && meta.label) || id || "";
}

function pushFlag(flags, flag) {
  flags.push(flag);
}

function scoreFromFlags(flags) {
  let score = 100;
  for (const flag of flags) {
    score -= FLAG_WEIGHT[flag.code] || 10;
  }
  return Math.max(0, score);
}

function rowStatus(score, flags) {
  if (!flags.length) return { status: "ready", label: "Ready" };
  if (score >= 70) return { status: "review", label: "Review" };
  return { status: "attention", label: "Needs attention" };
}

/**
 * @param {object} records
 * @param {{ financialYear?: string }} [opts]
 */
function buildHubEofyAudit(records, opts = {}) {
  const live = withActiveLedger(records || {});
  const fy =
    opts.financialYear ||
    (live.profile && live.profile.financialYear) ||
    null;
  const expenses = (live.expenses || []).filter((row) => row && fyOf(row, fy));
  const duplicateIds = new Map();

  for (let i = 0; i < expenses.length; i += 1) {
    for (let j = i + 1; j < expenses.length; j += 1) {
      const a = expenses[i];
      const b = expenses[j];
      const dateA = isoDate(a.date);
      const dateB = isoDate(b.date);
      if (!dateA || dateA !== dateB) continue;
      if (!moneyClose(a.amount, b.amount, AMOUNT_TOLERANCE)) continue;
      if (!(round2(a.amount) > 0) || !(round2(b.amount) > 0)) continue;
      if (!similarParty(a, b)) continue;
      if (!duplicateIds.has(a.id)) duplicateIds.set(a.id, []);
      if (!duplicateIds.has(b.id)) duplicateIds.set(b.id, []);
      duplicateIds.get(a.id).push(b.id);
      duplicateIds.get(b.id).push(a.id);
    }
  }

  const rows = expenses.map((expense) => {
    const receipt = receiptForExpense(live, expense);
    const ocr = ocrOf(receipt);
    const flags = [];
    const amount = round2(expense.amount);
    const gst = expense.gstAmount != null ? round2(expense.gstAmount) : expense.gst != null ? round2(expense.gst) : null;
    const date = isoDate(expense.date);
    const storedImage = hasStoredReceiptImage(receipt);

    if (amount > CLAIM_RECEIPT_THRESHOLD && !storedImage) {
      pushFlag(flags, {
        code: "missing_receipt",
        severity: "high",
        field: "receipt",
        message: `Claim of $${amount.toFixed(2)} is over $${CLAIM_RECEIPT_THRESHOLD} and has no stored receipt image. ATO written evidence is required.`,
      });
    }

    const ocrAmount = scanAmount(ocr, receipt);
    if (ocrAmount != null && amount > 0 && !moneyClose(amount, ocrAmount, AMOUNT_TOLERANCE)) {
      pushFlag(flags, {
        code: "mismatch_amount",
        severity: "high",
        field: "amount",
        ledger: amount,
        scan: ocrAmount,
        message: `Saved total $${amount.toFixed(2)} does not match the scan/receipt total $${ocrAmount.toFixed(2)}.`,
      });
    }

    const ocrGst = scanGst(ocr);
    if (ocrGst != null && gst != null && !moneyClose(gst, ocrGst, GST_TOLERANCE)) {
      pushFlag(flags, {
        code: "mismatch_gst",
        severity: "medium",
        field: "gst",
        ledger: gst,
        scan: ocrGst,
        message: `Saved GST $${gst.toFixed(2)} does not match the scan GST $${ocrGst.toFixed(2)}.`,
      });
    }

    const ocrDate = scanDate(ocr, receipt);
    if (ocrDate && date && ocrDate !== date) {
      pushFlag(flags, {
        code: "mismatch_date",
        severity: "medium",
        field: "date",
        ledger: date,
        scan: ocrDate,
        message: `Saved date ${date} does not match the scan/receipt date ${ocrDate}.`,
      });
    }

    const ocrCategory = scanCategory(ocr);
    if (ocrCategory && expense.category && String(expense.category) !== ocrCategory) {
      pushFlag(flags, {
        code: "mismatch_category",
        severity: "low",
        field: "category",
        ledger: expense.category,
        scan: ocrCategory,
        message: `Saved category “${categoryLabel(expense.category)}” does not match the scan category “${categoryLabel(ocrCategory)}”.`,
      });
    }

    const dupes = duplicateIds.get(expense.id) || [];
    if (dupes.length) {
      pushFlag(flags, {
        code: "duplicate",
        severity: "high",
        field: "duplicate",
        duplicateOf: dupes.slice(),
        message: `Possible duplicate of ${dupes.length} other expense${dupes.length === 1 ? "" : "s"} with the same date, total and vendor/description.`,
      });
    }

    const score = scoreFromFlags(flags);
    const status = rowStatus(score, flags);
    return {
      id: expense.id,
      date,
      vendor: expense.vendor || "",
      description: expense.description || "",
      amount,
      gstAmount: gst,
      category: expense.category || "",
      categoryLabel: categoryLabel(expense.category),
      receiptId: (receipt && receipt.id) || expense.receiptId || null,
      hasReceiptImage: storedImage,
      reconciled: Boolean(expense.reconciled),
      score,
      status: status.status,
      statusLabel: status.label,
      flags,
      jump: {
        view: "expenses",
        editId: expense.id,
        canEdit: !expense.reconciled,
      },
    };
  });

  const flagged = rows.filter((row) => row.flags.length);
  const missingReceiptOver300 = rows.filter((row) =>
    row.flags.some((flag) => flag.code === "missing_receipt")
  ).length;
  const mismatches = rows.filter((row) => row.flags.some((flag) => String(flag.code).startsWith("mismatch_"))).length;
  const duplicates = rows.filter((row) => row.flags.some((flag) => flag.code === "duplicate")).length;
  const overallScore = rows.length
    ? Math.round(rows.reduce((sum, row) => sum + row.score, 0) / rows.length)
    : 100;
  const ready = flagged.length === 0;

  return {
    product: "haulage",
    readOnly: true,
    financialYear: fy,
    generatedAt: new Date().toISOString(),
    threshold: CLAIM_RECEIPT_THRESHOLD,
    overall: {
      score: overallScore,
      status: ready ? "ready" : "review",
      label: ready ? "Ready for accountant pack" : "Items to review",
      expenseCount: rows.length,
      flaggedCount: flagged.length,
      missingReceiptOver300,
      mismatches,
      duplicates,
    },
    rows,
    flagged,
  };
}

module.exports = {
  CLAIM_RECEIPT_THRESHOLD,
  AMOUNT_TOLERANCE,
  GST_TOLERANCE,
  buildHubEofyAudit,
  receiptForExpense,
  hasStoredReceiptImage,
};
