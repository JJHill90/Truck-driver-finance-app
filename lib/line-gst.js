/**
 * Stored line GST for Hub and Suite ledgers.
 *
 * The figure printed on the document is the figure we keep, including $0.00
 * for a supplier that is not GST-registered and a negative figure on a
 * credit note. BAS 1A and 1B sum that stored figure. They use 1/11 of the
 * gross only when the row has no GST field at all (older rows).
 */

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function isGstRegistered(profile = {}) {
  const flag = profile && profile.gstRegistered;
  return flag === true || flag === "true" || flag === 1 || flag === "1";
}

/**
 * GST printed on the row. null when the row never stored one.
 * 0 and negatives are real values, not "missing".
 */
function storedLineGst(entry) {
  if (!entry) return null;
  const raw = entry.gstAmount != null && entry.gstAmount !== "" ? entry.gstAmount : entry.gst;
  if (raw == null || raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return round2(n);
}

/**
 * Copy a supplied GST figure onto the ledger row. storage.addExpense drops
 * gstAmount, so callers stamp it after insert. Only gstAmount is written —
 * suite tax adds gstAmount and gst together, so a second copy would double-count.
 */
function stampLineGst(entry, payload = {}) {
  if (!entry || !payload) return entry;
  const raw =
    payload.gstAmount != null && payload.gstAmount !== ""
      ? payload.gstAmount
      : payload.gst != null && payload.gst !== ""
        ? payload.gst
        : null;
  if (raw == null) return entry;
  const n = Number(raw);
  if (!Number.isFinite(n)) return entry;
  entry.gstAmount = round2(n);
  return entry;
}

/**
 * GST to store when a scan is approved.
 * A typed or scanned $0.00 wins. OCR fills the gap when the client omitted
 * the field (the gallery dialog used to do that). null means the row never
 * had a GST figure, so older BAS rows can still use 1/11.
 */
function gstFromConfirm(payload, ocr) {
  const fromPayload = storedLineGst(payload);
  if (fromPayload != null) return fromPayload;
  return storedLineGst(ocr);
}

/** Open scan cards and other previews are not ledger rows. */
function countsTowardLedgerTotals(entry) {
  if (!entry || entry.deletedAt) return false;
  if (entry.draft || entry.id === "__draft__") return false;
  if (entry.awaitingConfirm || entry.awaitingApproval) return false;
  return true;
}

/**
 * An expense scan card that is still open must not move dashboard, ledger,
 * BAS or EOFY totals. Income scans do not feed the expense draft total.
 */
function includeOpenScanInExpenseTotals(pending) {
  if (pending && pending.purpose !== "income") return false;
  return true;
}

const CAPITAL_CATEGORIES = new Set(["tools_equipment", "computer_software", "navigation_comms"]);

function isCapitalPurchase(entry) {
  if (!entry) return false;
  if (entry.capital === true || entry.asset === true || entry.capitalPurchase === true) return true;
  const cat = String(entry.category || "");
  return CAPITAL_CATEGORIES.has(cat);
}

/**
 * GST-inclusive sales. grossTotal wins when it is the invoice total
 * (same size or larger than the net amount stored in `amount`).
 * Rows that only have `amount` keep that figure — older BAS tests treat it
 * as the inclusive total.
 */
function inclusiveSales(entry) {
  const amount = round2(entry && entry.amount);
  if (!entry) return amount;
  const raw = entry.grossTotal;
  if (raw != null && raw !== "") {
    const gross = Number(raw);
    if (Number.isFinite(gross) && Math.abs(gross) + 0.001 >= Math.abs(amount)) return round2(gross);
  }
  return amount;
}

/** Ex-GST cost of a purchase. Not registered: GST stays in the cost. */
function deductibleCost(entry, profile) {
  const gross = round2(entry && entry.amount);
  if (!isGstRegistered(profile)) return gross;
  const gst = storedLineGst(entry);
  if (gst == null) return gross;
  return round2(gross - gst);
}

module.exports = {
  round2,
  isGstRegistered,
  storedLineGst,
  stampLineGst,
  gstFromConfirm,
  countsTowardLedgerTotals,
  includeOpenScanInExpenseTotals,
  isCapitalPurchase,
  inclusiveSales,
  deductibleCost,
  CAPITAL_CATEGORIES,
};
