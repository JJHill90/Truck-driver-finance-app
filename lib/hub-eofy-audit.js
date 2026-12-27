/**
 * GoTaxation Hub Pro — EOFY pre-lodgement receipt audit.
 *
 * Read-only inspection of saved FY expense rows and linked receipt metadata.
 * Never writes, edits, or deletes ledger rows. Suite does not call this.
 */
const { getFinancialYearForDate, SUBSTANTIATION } = require("./ato-standards");
const { withActiveLedger } = require("./ledger-lifecycle");
const { toIsoAusDate } = require("./aus-date");
const { normalizeVendor, vendorsMatch, parseLabeledFilename } = require("./duplicate-receipt");
const { isDieselFuelContext } = require("./fuel-tax-credit");
const { dieselPumpBandCheck } = require("./diesel-pump-band");
const { presentExpenseLabel } = require("./report-present");
const {
  quarterCloseFlagsForRow,
  buildFuelTaxCreditQuarterClose,
} = require("./hub-ftc-quarter-close");

const CLAIM_RECEIPT_THRESHOLD = SUBSTANTIATION.totalWorkExpensesReceiptThreshold || 300;
const AMOUNT_TOLERANCE = 0.01;
const GST_TOLERANCE = 0.05;
const PETROL_TYPE_RE = /\b(unleaded|petrol|\bulp\b|\be10\b|ad[\s-]*blue)\b/i;
const DIESEL_TYPE_RE = /\b(diesel|distillate)\b/i;
const FTC_FLAG_CODES = new Set([
  "ftc_missing_litres",
  "ftc_missing_road_use",
  "ftc_ratio",
  "ftc_unit_price_mismatch",
  "ftc_rate_mismatch",
  "ftc_rate_period",
]);

const FLAG_WEIGHT = {
  missing_receipt: 40,
  ftc_missing_litres: 35,
  duplicate: 30,
  mismatch_amount: 25,
  ftc_missing_road_use: 25,
  mismatch_date: 20,
  ftc_ratio: 20,
  ftc_unit_price_mismatch: 25,
  ftc_rate_mismatch: 25,
  ftc_rate_period: 15,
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
  return presentExpenseLabel(id, "haulage") || id || "";
}

function pushFlag(flags, flag) {
  flags.push(flag);
}

function isBlank(value) {
  return value == null || (typeof value === "string" && value.trim() === "");
}

function expenseText(expense, receipt) {
  const ocr = ocrOf(receipt);
  return [
    expense && expense.vendor,
    expense && expense.description,
    expense && expense.notes,
    expense && expense.fuelType,
    ocr && ocr.vendor,
    ocr && ocr.description,
    ocr && ocr.fuelType,
    ocr && ocr.rawText,
    ocr && ocr.rawTextPreview,
  ]
    .filter(Boolean)
    .join("\n");
}

function storedFuelType(expense, receipt) {
  const ocr = ocrOf(receipt);
  return String((expense && expense.fuelType) || (ocr && ocr.fuelType) || "");
}

/**
 * Diesel / heavy-vehicle fuel rows that feed BAS 7D.
 * Unleaded, petrol, E10 and AdBlue-only dockets are left out.
 */
function isSevenDFuelRow(expense, receipt) {
  if (!expense) return false;
  const fuelType = storedFuelType(expense, receipt);
  const text = expenseText(expense, receipt);
  const category = String(expense.category || "");
  if (PETROL_TYPE_RE.test(fuelType) && !DIESEL_TYPE_RE.test(fuelType)) return false;
  if (PETROL_TYPE_RE.test(text) && !DIESEL_TYPE_RE.test(text) && !DIESEL_TYPE_RE.test(fuelType)) {
    return false;
  }
  if (isDieselFuelContext({ fuelType, category, text })) return true;
  if (category === "adblue_fluids") return false;
  if (category === "fuel") return true;
  const litres = storedLitres(expense);
  if (litres.value > 0 && (DIESEL_TYPE_RE.test(fuelType) || DIESEL_TYPE_RE.test(text))) return true;
  return false;
}

function storedLitres(expense) {
  const credit = expense && expense.fuelTaxCredit;
  const candidates = [
    expense && expense.dieselLitres,
    expense && expense.litres,
    credit && credit.litres,
  ];
  let sawValue = false;
  for (const raw of candidates) {
    if (isBlank(raw)) continue;
    sawValue = true;
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return { missing: false, value: n };
  }
  return { missing: true, value: sawValue ? 0 : null };
}

function storedRoadUse(expense) {
  if (!expense) return { missing: true, value: null };
  if (expense.onRoad === true || expense.onRoad === "true" || expense.onRoad === 1) {
    return { missing: false, value: "on_road" };
  }
  if (expense.onRoad === false || expense.onRoad === "false" || expense.onRoad === 0) {
    return { missing: false, value: "off_road" };
  }
  const raw =
    expense.fuelTaxCreditUse ||
    expense.roadUse ||
    (typeof expense.onRoad === "string" ? expense.onRoad : "") ||
    (expense.fuelTaxCredit && expense.fuelTaxCredit.use) ||
    "";
  if (isBlank(raw)) return { missing: true, value: null };
  const key = String(raw)
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (key === "off_road" || key === "offroad" || key === "auxiliary") {
    return { missing: false, value: "off_road" };
  }
  if (key === "on_road" || key === "onroad" || key === "road" || key === "public_roads") {
    return { missing: false, value: "on_road" };
  }
  return { missing: true, value: String(raw) };
}

function fuelTaxCreditFlags(expense, receipt) {
  const flags = [];
  if (!isSevenDFuelRow(expense, receipt)) return flags;
  const litres = storedLitres(expense);
  const roadUse = storedRoadUse(expense);
  const amount = round2(expense.amount);
  const label = expense.vendor || expense.description || "Diesel fuel";

  if (litres.missing) {
    pushFlag(flags, {
      code: "ftc_missing_litres",
      severity: "high",
      field: "dieselLitres",
      message: `${label}: diesel litres are missing (blank, 0 or empty). BAS Box 7D would drop toward $0.00 for this heavy-vehicle fuel row. Edit the row and add litres before the accountant pack.`,
    });
  }

  if (roadUse.missing) {
    pushFlag(flags, {
      code: "ftc_missing_road_use",
      severity: "high",
      field: "fuelTaxCreditUse",
      message: `${label}: on-road / road-use classification is missing. BAS 7D needs on_road or off_road before lodgement. Edit the row and set the road-use flag.`,
    });
  }

  if (!litres.missing && amount > 0) {
    const band = dieselPumpBandCheck({
      total: amount,
      litres: litres.value,
      fuelType: storedFuelType(expense, receipt) || "diesel",
      category: expense.category || "fuel",
      text: expenseText(expense, receipt) || "diesel",
    });
    if (band && band.outside) {
      pushFlag(flags, {
        code: "ftc_ratio",
        severity: "medium",
        field: "dieselLitres",
        litres: litres.value,
        unitPrice: band.unitPrice,
        message: `${label}: litres-to-total looks inconsistent ($${amount.toFixed(2)} ÷ ${litres.value} L = $${band.unitPrice.toFixed(2)}/L). Check litres so BAS 7D is not distorted.`,
      });
    }
  }

  for (const flag of quarterCloseFlagsForRow({
    expense,
    receipt,
    litres,
    roadUse,
    text: expenseText(expense, receipt),
    sevenD: true,
  })) {
    pushFlag(flags, flag);
  }

  return flags;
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
 * @param {{ financialYear?: string, quarter?: string }} [opts]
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

    for (const flag of fuelTaxCreditFlags(expense, receipt)) {
      pushFlag(flags, flag);
    }

    const litres = storedLitres(expense);
    const roadUse = storedRoadUse(expense);
    const sevenD = isSevenDFuelRow(expense, receipt);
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
      fuelType: storedFuelType(expense, receipt),
      dieselLitres: litres.value,
      fuelTaxCreditUse: roadUse.value,
      sevenDFuel: sevenD,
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
  const fuelTaxCreditRows = rows.filter((row) => row.flags.some((flag) => FTC_FLAG_CODES.has(flag.code)));
  const fuelTaxCreditFlagsCount = fuelTaxCreditRows.length;
  const sevenDFuelCount = rows.filter((row) => row.sevenDFuel).length;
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
      fuelTaxCreditFlags: fuelTaxCreditFlagsCount,
      sevenDFuelCount,
    },
    fuelTaxCreditCheck: {
      basLabel: "7D",
      dieselRowCount: sevenDFuelCount,
      flaggedCount: fuelTaxCreditFlagsCount,
      flagged: fuelTaxCreditRows,
      ready: fuelTaxCreditFlagsCount === 0,
      note:
        fuelTaxCreditFlagsCount > 0
          ? `${fuelTaxCreditFlagsCount} diesel / heavy-vehicle fuel row${fuelTaxCreditFlagsCount === 1 ? "" : "s"} would put BAS Box 7D at risk. Add litres and on-road / off-road use before export.`
          : sevenDFuelCount > 0
            ? "Diesel rows have litres and road-use for BAS 7D."
            : "No diesel / heavy-vehicle fuel rows in this financial year.",
    },
    fuelTaxCreditQuarterClose: buildFuelTaxCreditQuarterClose(live, {
      financialYear: fy,
      quarter: opts.quarter,
      auditRows: rows,
    }),
    rows,
    flagged,
  };
}

module.exports = {
  CLAIM_RECEIPT_THRESHOLD,
  AMOUNT_TOLERANCE,
  GST_TOLERANCE,
  FTC_FLAG_CODES,
  buildHubEofyAudit,
  receiptForExpense,
  hasStoredReceiptImage,
  isSevenDFuelRow,
  storedLitres,
  storedRoadUse,
  fuelTaxCreditFlags,
};
