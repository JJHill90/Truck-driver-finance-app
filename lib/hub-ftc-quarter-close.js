/**
 * GoTaxation Hub Pro — Fuel Tax Credit (BAS 7D) quarter-close check.
 *
 * Read-only. Cross-checks every diesel expense in the selected BAS quarter
 * (or financial year) against the ATO rate table for the purchase date, and
 * against litres × printed unit price versus the recorded receipt total.
 * Suite does not call this.
 */

const { getFinancialYearForDate } = require("./ato-standards");
const { withActiveLedger } = require("./ledger-lifecycle");
const { toIsoAusDate } = require("./aus-date");
const {
  RATE_PERIODS,
  ratesForDate,
  estimateFuelTaxCredit,
  normaliseUse,
} = require("./fuel-tax-credit");

const QUARTERS = [
  { id: "q1", label: "Quarter 1 (1 Jul – 30 Sep)", shortLabel: "Q1 Jul–Sep", months: [7, 8, 9] },
  { id: "q2", label: "Quarter 2 (1 Oct – 31 Dec)", shortLabel: "Q2 Oct–Dec", months: [10, 11, 12] },
  { id: "q3", label: "Quarter 3 (1 Jan – 31 Mar)", shortLabel: "Q3 Jan–Mar", months: [1, 2, 3] },
  { id: "q4", label: "Quarter 4 (1 Apr – 30 Jun)", shortLabel: "Q4 Apr–Jun", months: [4, 5, 6] },
];

const UNIT_PRICE_ABS_TOLERANCE = 0.05;
const UNIT_PRICE_REL_TOLERANCE = 0.01;
const CREDIT_AMOUNT_TOLERANCE = 0.02;
const RATE_CENTS_TOLERANCE = 0.05;

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function isoDate(value) {
  if (value == null || value === "") return null;
  return toIsoAusDate(value) || String(value).slice(0, 10) || null;
}

function findQuarter(id) {
  const key = String(id || "")
    .trim()
    .toLowerCase();
  if (!key || key === "all" || key === "year" || key === "fy") return null;
  return QUARTERS.find((row) => row.id === key) || null;
}

function monthOfIso(dateIso) {
  const m = String(dateIso || "").match(/^\d{4}-(\d{2})/);
  return m ? Number(m[1]) : 0;
}

function inQuarter(dateIso, quarter) {
  if (!quarter) return true;
  return quarter.months.includes(monthOfIso(dateIso));
}

function fyOf(entry, fy) {
  if (!fy) return true;
  return getFinancialYearForDate(entry && entry.date) === fy;
}

/**
 * Pump unit price in dollars per litre.
 * Accepts printed dollars (1.870) or cents (187.0 / 187c).
 */
function dollarsPerLitre(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n >= 1 && n <= 4) return round2(n);
  if (n >= 100 && n <= 400) return round2(n / 100);
  return null;
}

function unitPriceFromText(text) {
  const src = String(text || "");
  if (!src.trim()) return null;
  const patterns = [
    /\b(?:diesel|distillate)[^\n]{0,32}?(\d+(?:\.\d+)?)\s*l(?:itres?)?\s*(?:@\s*)?(\d+(?:\.\d{1,3})?)\s*(c|¢|cents?)?\b/i,
    /\b(\d+(?:\.\d+)?)\s*l(?:itres?)?\s*(?:@\s*)?(\d+(?:\.\d{1,3})?)\s*(c|¢|cents?)?\b/i,
    /@\s*\$?\s*(\d+(?:\.\d{1,3})?)\s*(c|¢|cents?)?\s*(?:\/\s*l|per\s*litre)?/i,
  ];
  for (const re of patterns) {
    const hit = src.match(re);
    if (!hit) continue;
    let priceRaw;
    let centsMark;
    if (re === patterns[2]) {
      priceRaw = hit[1];
      centsMark = hit[2];
    } else {
      priceRaw = hit[2];
      centsMark = hit[3];
    }
    if (centsMark) {
      const cents = Number(priceRaw);
      if (cents >= 100 && cents <= 400) return round2(cents / 100);
    }
    const dollars = dollarsPerLitre(priceRaw);
    if (dollars) return dollars;
  }
  return null;
}

function storedUnitPrice(expense, receipt, text) {
  const ocr = receipt && receipt.ocrResult && typeof receipt.ocrResult === "object" ? receipt.ocrResult : null;
  const candidates = [
    expense && expense.unitPrice,
    expense && expense.pumpPrice,
    expense && expense.pricePerLitre,
    ocr && ocr.unitPrice,
    ocr && ocr.pumpPrice,
    ocr && ocr.pricePerLitre,
  ];
  for (const raw of candidates) {
    const dollars = dollarsPerLitre(raw);
    if (dollars) return dollars;
  }
  const lineText = Array.isArray(ocr && ocr.lineItems)
    ? ocr.lineItems.map((row) => (row && (row.description || row.label)) || "").join("\n")
    : "";
  return unitPriceFromText(`${text || ""}\n${lineText}`);
}

function litresTimesUnitMismatch(litres, unitPrice, total) {
  const qty = Number(litres);
  const price = Number(unitPrice);
  const recorded = Math.abs(Number(total));
  if (!(qty > 0) || !(price > 0) || !(recorded > 0)) return null;
  const computed = round2(qty * price);
  const delta = Math.abs(computed - recorded);
  const tol = Math.max(UNIT_PRICE_ABS_TOLERANCE, recorded * UNIT_PRICE_REL_TOLERANCE);
  if (delta <= tol) {
    return { mismatch: false, computed, recorded, delta: round2(delta), tolerance: round2(tol) };
  }
  return { mismatch: true, computed, recorded, delta: round2(delta), tolerance: round2(tol) };
}

function rateLookup(dateIso, use) {
  const period = ratesForDate(dateIso);
  const chosen = normaliseUse(use);
  const cents = chosen === "off_road" ? period.offRoadCents : period.onRoadCents;
  return {
    date: dateIso || null,
    acquiredFrom: period.from,
    use: chosen,
    onRoadCents: period.onRoadCents,
    offRoadCents: period.offRoadCents,
    centsPerLitre: cents,
  };
}

function storedCredit(expense) {
  const credit = expense && expense.fuelTaxCredit;
  if (!credit || typeof credit !== "object") return null;
  return credit;
}

/**
 * Extra BAS 7D flags for one diesel row: printed litres × unit price vs total,
 * and stored credit vs the ATO rate table for the purchase date.
 * Missing litres / road-use stay on the existing Pre-Lodgement flags.
 */
function quarterCloseFlagsForRow({ expense, receipt, litres, roadUse, text, sevenD }) {
  const flags = [];
  if (!sevenD || !expense) return flags;
  const date = isoDate(expense.date);
  const amount = round2(expense.amount);
  const label = expense.vendor || expense.description || "Diesel fuel";
  const unitPrice = storedUnitPrice(expense, receipt, text);
  const litresValue = litres && !litres.missing ? Number(litres.value) : null;

  if (litresValue > 0 && unitPrice && amount > 0) {
    const check = litresTimesUnitMismatch(litresValue, unitPrice, amount);
    if (check && check.mismatch) {
      flags.push({
        code: "ftc_unit_price_mismatch",
        severity: "high",
        field: "amount",
        litres: litresValue,
        unitPrice,
        computed: check.computed,
        ledger: amount,
        message: `${label}: ${litresValue} L × $${unitPrice.toFixed(3)}/L = $${check.computed.toFixed(2)}, which does not match the recorded total $${amount.toFixed(2)}. Fix litres, unit price or the total before BAS 7D quarter-close.`,
      });
    }
  }

  if (litresValue > 0 && roadUse && !roadUse.missing && date) {
    const lookup = rateLookup(date, roadUse.value);
    const expected = estimateFuelTaxCredit({ litres: litresValue, date, use: roadUse.value });
    const credit = storedCredit(expense);
    if (credit && expected) {
      const storedCents = Number(credit.centsPerLitre);
      const storedAmount = Number(credit.amount);
      const storedFrom = credit.acquiredFrom ? String(credit.acquiredFrom).slice(0, 10) : "";
      if (Number.isFinite(storedCents) && Math.abs(storedCents - lookup.centsPerLitre) > RATE_CENTS_TOLERANCE) {
        flags.push({
          code: "ftc_rate_mismatch",
          severity: "high",
          field: "fuelTaxCredit",
          expectedCents: lookup.centsPerLitre,
          storedCents,
          acquiredFrom: lookup.acquiredFrom,
          message: `${label}: stored fuel tax credit rate ${storedCents}c/L does not match the ATO ${lookup.use === "off_road" ? "off-road / auxiliary" : "heavy vehicle on-road"} rate ${lookup.centsPerLitre}c/L for fuel acquired from ${lookup.acquiredFrom}.`,
        });
      } else if (storedFrom && storedFrom !== lookup.acquiredFrom) {
        flags.push({
          code: "ftc_rate_period",
          severity: "medium",
          field: "fuelTaxCredit",
          expectedFrom: lookup.acquiredFrom,
          storedFrom,
          message: `${label}: stored rate period ${storedFrom} does not match the ATO table period ${lookup.acquiredFrom} for purchase date ${date}.`,
        });
      }
      if (Number.isFinite(storedAmount) && Math.abs(storedAmount - expected.amount) > CREDIT_AMOUNT_TOLERANCE) {
        if (!flags.some((flag) => flag.code === "ftc_rate_mismatch")) {
          flags.push({
            code: "ftc_rate_mismatch",
            severity: "high",
            field: "fuelTaxCredit",
            expectedAmount: expected.amount,
            storedAmount,
            message: `${label}: stored BAS 7D credit $${storedAmount.toFixed(2)} does not match ${litresValue} L × ${lookup.centsPerLitre}c = $${expected.amount.toFixed(2)} for fuel acquired from ${lookup.acquiredFrom}.`,
          });
        }
      }
    }
  }

  return flags;
}

function drilldownRow(auditRow, extras = {}) {
  return {
    id: auditRow.id,
    date: auditRow.date,
    vendor: auditRow.vendor,
    description: auditRow.description,
    amount: auditRow.amount,
    dieselLitres: auditRow.dieselLitres,
    fuelTaxCreditUse: auditRow.fuelTaxCreditUse,
    unitPrice: extras.unitPrice != null ? extras.unitPrice : null,
    computedTotal: extras.computedTotal != null ? extras.computedTotal : null,
    rate: extras.rate || null,
    expectedCredit: extras.expectedCredit != null ? extras.expectedCredit : null,
    flags: extras.flags || auditRow.flags || [],
    status: (extras.flags || auditRow.flags || []).length ? "review" : "ready",
    jump: auditRow.jump,
  };
}

/**
 * @param {object} records
 * @param {{ financialYear?: string, quarter?: string, auditRows?: object[] }} [opts]
 */
function buildFuelTaxCreditQuarterClose(records, opts = {}) {
  const live = withActiveLedger(records || {});
  const fy =
    opts.financialYear ||
    (live.profile && live.profile.financialYear) ||
    null;
  const quarter = findQuarter(opts.quarter);
  const auditRows = Array.isArray(opts.auditRows) ? opts.auditRows : [];
  const dieselRows = auditRows.filter((row) => row && row.sevenDFuel && inQuarter(row.date, quarter) && fyOf(row, fy));

  const receiptsByExpense = new Map();
  for (const expense of live.expenses || []) {
    if (!expense || expense.deletedAt) continue;
    const receiptId = expense.receiptId;
    const receipt =
      (live.receipts || []).find((r) => r && receiptId && String(r.id) === String(receiptId) && !r.deletedAt) ||
      (live.receipts || []).find(
        (r) => r && !r.deletedAt && r.linkedExpenseId && String(r.linkedExpenseId) === String(expense.id)
      ) ||
      null;
    receiptsByExpense.set(String(expense.id), { expense, receipt });
  }

  let estimatedCredit = 0;
  let estimatedLitres = 0;
  const rows = dieselRows.map((auditRow) => {
    const pair = receiptsByExpense.get(String(auditRow.id)) || {};
    const expense = pair.expense || {};
    const receipt = pair.receipt || null;
    const text = [
      expense.vendor,
      expense.description,
      expense.notes,
      receipt && receipt.ocrResult && receipt.ocrResult.rawText,
      receipt && receipt.ocrResult && receipt.ocrResult.rawTextPreview,
      receipt && receipt.ocrResult && receipt.ocrResult.description,
    ]
      .filter(Boolean)
      .join("\n");
    const unitPrice = storedUnitPrice(expense, receipt, text);
    const litres = Number(auditRow.dieselLitres);
    const computedTotal = litres > 0 && unitPrice ? round2(litres * unitPrice) : null;
    const use = auditRow.fuelTaxCreditUse;
    const rate = auditRow.date && use ? rateLookup(auditRow.date, use) : auditRow.date ? rateLookup(auditRow.date, "on_road") : null;
    const expected =
      litres > 0 && use
        ? estimateFuelTaxCredit({ litres, date: auditRow.date, use })
        : null;
    if (expected && expected.amount > 0) {
      estimatedCredit = round2(estimatedCredit + expected.amount);
      estimatedLitres = round2(estimatedLitres + litres);
    }
    const flags = (auditRow.flags || []).filter((flag) => String(flag.code || "").startsWith("ftc_"));
    return drilldownRow(auditRow, {
      unitPrice,
      computedTotal,
      rate,
      expectedCredit: expected ? expected.amount : null,
      flags,
    });
  });

  const flagged = rows.filter((row) => row.flags.length);
  const missingLitres = rows.filter((row) => row.flags.some((flag) => flag.code === "ftc_missing_litres")).length;
  const missingRoadUse = rows.filter((row) => row.flags.some((flag) => flag.code === "ftc_missing_road_use")).length;
  const unitPriceMismatches = rows.filter((row) =>
    row.flags.some((flag) => flag.code === "ftc_unit_price_mismatch")
  ).length;
  const rateMismatches = rows.filter((row) =>
    row.flags.some((flag) => flag.code === "ftc_rate_mismatch" || flag.code === "ftc_rate_period")
  ).length;
  const ready = flagged.length === 0;
  const periodLabel = quarter ? quarter.label : "Full financial year";

  return {
    product: "haulage",
    readOnly: true,
    basLabel: "7D",
    financialYear: fy,
    quarter: quarter ? quarter.id : "all",
    quarterLabel: periodLabel,
    dieselRowCount: rows.length,
    flaggedCount: flagged.length,
    missingLitres,
    missingRoadUse,
    unitPriceMismatches,
    rateMismatches,
    estimatedCredit,
    estimatedLitres,
    ready,
    rateTable: RATE_PERIODS,
    rows,
    flagged,
    note: ready
      ? rows.length
        ? `${periodLabel}: ${rows.length} diesel receipt${rows.length === 1 ? "" : "s"} match litres, road-use, printed unit price and the ATO rate table. Estimated BAS 7D $${estimatedCredit.toFixed(2)} from ${estimatedLitres} L. Not a lodged claim.`
        : `${periodLabel}: no diesel / heavy-vehicle fuel rows to close for BAS 7D.`
      : `${flagged.length} diesel receipt${flagged.length === 1 ? "" : "s"} need a fix before BAS 7D quarter-close (${missingLitres} missing litres, ${missingRoadUse} missing road-use, ${unitPriceMismatches} litres × unit price mismatch${unitPriceMismatches === 1 ? "" : "es"}, ${rateMismatches} rate-table mismatch${rateMismatches === 1 ? "" : "es"}).`,
  };
}

module.exports = {
  QUARTERS,
  UNIT_PRICE_ABS_TOLERANCE,
  UNIT_PRICE_REL_TOLERANCE,
  findQuarter,
  inQuarter,
  dollarsPerLitre,
  unitPriceFromText,
  storedUnitPrice,
  litresTimesUnitMismatch,
  rateLookup,
  quarterCloseFlagsForRow,
  buildFuelTaxCreditQuarterClose,
};
