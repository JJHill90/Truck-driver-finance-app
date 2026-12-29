/**
 * Suite scan-confirm helpers: persist supplier ABN / GST flags / line items,
 * and gate Pro Approve when core fields were read with low confidence.
 */

const { scanQualityReasons } = require("../scan-quality");
const { normaliseAbn } = require("../vendor-enrichment");
const { storedLineGst } = require("../line-gst");

const GST_TOLERANCE = 0.06;
const CORE_FIELDS = ["amount", "gst", "vendor"];

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function moneyClose(a, b, slack = GST_TOLERANCE) {
  return Math.abs(round2(a) - round2(b)) <= slack;
}

function supplierAbnFrom(payload = {}, ocr = {}) {
  const raw =
    (payload && (payload.supplierAbn || payload.vendorAbn || payload.abn)) ||
    (ocr && (ocr.supplierAbn || ocr.vendorAbn || ocr.abn)) ||
    "";
  return normaliseAbn(raw);
}

function receiptSaysUnregistered(ocr = {}) {
  const text = `${ocr.rawText || ""} ${ocr.rawTextPreview || ""} ${ocr.notes || ""}`;
  return /not registered for gst|no gst (has been|was) charged|gst[\s-]*free supplier/i.test(text);
}

function supplierGstRegisteredFrom(payload = {}, ocr = {}) {
  if (payload && payload.supplierGstRegistered === false) return false;
  if (payload && payload.supplierGstRegistered === true) return true;
  if (ocr && ocr.abr && ocr.abr.gstRegistered === false) return false;
  if (ocr && ocr.abr && ocr.abr.gstRegistered === true) return true;
  if (ocr && ocr.gstSupplierBadge && ocr.gstSupplierBadge.status === "not_registered") return false;
  if (ocr && receiptSaysUnregistered(ocr)) return false;
  if (ocr && ocr.gstRegistrationUnknown) return null;
  if (ocr && ocr.gstRegistered === false) return false;
  if (payload && payload.supplierGstRegistered === false) return false;
  if (ocr && ocr.gstRegistered === true) return true;
  return null;
}

function lineLooksGstFree(row) {
  if (!row) return false;
  if (row.gstFree === true || row.gst_free === true) return true;
  const gst = row.gstAmount != null ? Number(row.gstAmount) : row.gst != null ? Number(row.gst) : null;
  if (gst != null && Number.isFinite(gst) && Math.abs(gst) < 0.005) return true;
  const label = `${row.description || ""} ${row.label || ""}`;
  return /\bgst[\s-]*free\b|\bgst[\s-]*fr[e3]e\b|\*\s*$/i.test(label);
}

function normaliseLineItems(items) {
  return (Array.isArray(items) ? items : [])
    .filter((row) => row && (row.description || row.label) && Number(row.amount))
    .map((row) => {
      const next = {
        description: String(row.description || row.label || "").trim(),
        amount: round2(row.amount),
      };
      const gstRaw = row.gstAmount != null ? row.gstAmount : row.gst;
      if (gstRaw != null && gstRaw !== "" && Number.isFinite(Number(gstRaw))) {
        next.gstAmount = round2(gstRaw);
      }
      if (lineLooksGstFree(row) || next.gstAmount === 0) next.gstFree = true;
      return next;
    });
}

function subsetSumsTo(amounts, target, slack) {
  const list = amounts.filter((n) => n > 0);
  if (!list.length) return false;
  if (list.length > 16) {
    const total = round2(list.reduce((s, n) => s + n, 0));
    return moneyClose(total, target, slack);
  }
  const limit = 1 << list.length;
  for (let mask = 1; mask < limit; mask += 1) {
    let sum = 0;
    for (let i = 0; i < list.length; i += 1) {
      if (mask & (1 << i)) sum += list[i];
    }
    if (moneyClose(sum, target, slack)) return true;
  }
  return false;
}

/**
 * True when taxable + GST-free lines reconcile to the stored GST figure.
 * A valid mixed split is not ~1/11th of the receipt total.
 */
function lineGstReconciles(entry = {}) {
  const gst = storedLineGst(entry);
  if (gst == null) return false;
  const lines = normaliseLineItems(entry.lineItems);
  if (lines.length < 2) return false;

  const flagged = lines.filter((row) => row.gstFree === true || row.gstAmount != null);
  if (flagged.length) {
    let expected = 0;
    let usedFlags = false;
    for (const row of lines) {
      if (row.gstAmount != null) {
        expected += row.gstAmount;
        usedFlags = true;
      } else if (row.gstFree) {
        usedFlags = true;
      } else {
        expected += round2(row.amount / 11);
        usedFlags = true;
      }
    }
    if (usedFlags && moneyClose(expected, gst, Math.max(GST_TOLERANCE, Math.abs(gst) * 0.05))) {
      return true;
    }
  }

  const amounts = lines.map((row) => Math.abs(row.amount));
  const impliedTaxable = round2(Math.abs(gst) * 11);
  if (!(impliedTaxable > 0)) return false;
  return subsetSumsTo(amounts, impliedTaxable, Math.max(0.08, impliedTaxable * 0.02));
}

function scanConfidenceLevel(ocr = {}) {
  if (!ocr) return "high";
  if (ocr.lowConfidence === true || String(ocr.confidence || "").toLowerCase() === "low") return "low";
  const reasons = scanQualityReasons(ocr);
  if (reasons.some((reason) => /low confidence|total needs a check|GST needs a check|GST does not match|vendor not read/i.test(reason))) {
    return "low";
  }
  if (String(ocr.confidence || "").toLowerCase() === "medium") return "medium";
  return "high";
}

function flaggedConfidenceFields(ocr = {}) {
  const fields = [];
  const level = scanConfidenceLevel(ocr);
  const fieldConfidence = (ocr && ocr.fieldConfidence) || {};
  if (level === "low" || ocr.amountNeedsCheck === true || fieldConfidence.amount === "low" || fieldConfidence.total === "low") {
    fields.push("amount");
  }
  if (
    level === "low" ||
    ocr.gstUnsure === true ||
    ocr.gstTotalMismatch === true ||
    fieldConfidence.gst === "low" ||
    fieldConfidence.gstAmount === "low"
  ) {
    fields.push("gst");
  }
  if (level === "low" || ocr.vendorNeedsInput === true || fieldConfidence.vendor === "low") {
    fields.push("vendor");
  }
  return [...new Set(fields.filter((name) => CORE_FIELDS.includes(name)))];
}

function scanNeedsConfidenceReview(ocr = {}) {
  return flaggedConfidenceFields(ocr).length > 0 && scanConfidenceLevel(ocr) === "low";
}

function payloadEditedField(payload, ocr, field) {
  if (!payload || !ocr) return false;
  if (field === "amount") {
    const next = Number(payload.amount);
    if (!Number.isFinite(next)) return false;
    if (ocr.amount == null || ocr.amount === "") return true;
    const prev = Number(ocr.amount);
    return Number.isFinite(prev) && !moneyClose(next, prev, 0.001);
  }
  if (field === "gst") {
    const next = storedLineGst(payload);
    const prev = storedLineGst(ocr);
    if (next == null) return false;
    if (prev == null) return true;
    return !moneyClose(next, prev, 0.001);
  }
  if (field === "vendor") {
    const next = String(payload.vendor || "").trim().toLowerCase();
    const prev = String(ocr.vendor || ocr.entity || "").trim().toLowerCase();
    if (!next) return false;
    if (!prev) return true;
    return next !== prev;
  }
  return false;
}

function confidenceReviewSatisfied(payload = {}, ocr = {}) {
  if (!scanNeedsConfidenceReview(ocr)) return true;
  if (payload.confidenceVerified === true || payload.confidenceVerified === "true") return true;
  const flagged = flaggedConfidenceFields(ocr);
  const confirmed = Array.isArray(payload.confidenceVerifiedFields)
    ? payload.confidenceVerifiedFields.map((name) => String(name))
    : [];
  if (flagged.length && flagged.every((field) => confirmed.includes(field) || payloadEditedField(payload, ocr, field))) {
    return true;
  }
  return flagged.length > 0 && flagged.every((field) => payloadEditedField(payload, ocr, field));
}

function assessConfidenceGate({ ocr = {}, payload = {}, paid = false } = {}) {
  const fields = flaggedConfidenceFields(ocr);
  const required = Boolean(paid) && scanNeedsConfidenceReview(ocr);
  const satisfied = !required || confidenceReviewSatisfied(payload, ocr);
  return {
    required,
    satisfied,
    fields,
    confidence: scanConfidenceLevel(ocr),
  };
}

function stampSuiteExpenseFromScan(entry, payload = {}, ocr = {}) {
  if (!entry) return entry;
  const abn = supplierAbnFrom(payload, ocr) || supplierAbnFrom(entry, {});
  if (abn) {
    entry.vendorAbn = abn;
    entry.supplierAbn = abn;
  }
  const registered = supplierGstRegisteredFrom(payload, ocr);
  if (registered === false) {
    entry.supplierGstRegistered = false;
    entry.gstRegistered = false;
  } else if (registered === true) {
    entry.supplierGstRegistered = true;
  }
  const lines = normaliseLineItems(
    (payload && payload.lineItems && payload.lineItems.length && payload.lineItems) || (ocr && ocr.lineItems) || entry.lineItems
  );
  if (lines.length) entry.lineItems = lines;
  if (ocr && ocr.lineItemsExGst) entry.lineItemsExGst = true;

  const confidence = scanConfidenceLevel(ocr);
  entry.scanConfidence = confidence;
  if (confidence === "low" || scanNeedsConfidenceReview(ocr)) {
    entry.lowConfidence = true;
    const verified = confidenceReviewSatisfied(payload, ocr);
    entry.confidenceVerified = verified;
    if (verified) {
      entry.confidenceVerifiedAt = new Date().toISOString();
      entry.confidenceVerifiedFields = flaggedConfidenceFields(ocr);
    }
  } else {
    entry.lowConfidence = false;
    entry.confidenceVerified = true;
  }
  return entry;
}

function applySuiteConfirmAbn(payload = {}, ocr = {}) {
  const abn = supplierAbnFrom(payload, ocr);
  if (abn) {
    payload.vendorAbn = abn;
    payload.supplierAbn = abn;
    payload.abn = payload.abn || abn;
  }
  return payload;
}

/** Persist payer/supplier ABN on a Suite income row (storage.addIncome omits it). */
function stampSuiteIncomeFromScan(entry, payload = {}, ocr = {}) {
  if (!entry) return entry;
  const abn = supplierAbnFrom(payload, ocr) || supplierAbnFrom(entry, {});
  if (abn) {
    entry.vendorAbn = abn;
    entry.supplierAbn = abn;
    entry.abn = abn;
  }
  return entry;
}

function backfillSuiteIncomeAbn(records) {
  if (!records) return { updated: 0 };
  const receipts = new Map();
  for (const rec of records.receipts || []) {
    if (rec && rec.id) receipts.set(rec.id, rec);
  }
  let updated = 0;
  for (const entry of records.income || []) {
    if (!entry || entry.deletedAt) continue;
    if (supplierAbnFrom(entry, {})) continue;
    const receipt = entry.receiptId ? receipts.get(entry.receiptId) : null;
    const stamped = stampSuiteIncomeFromScan(entry, {}, (receipt && receipt.ocrResult) || {});
    if (stamped && stamped.vendorAbn) updated += 1;
  }
  return { updated };
}

module.exports = {
  GST_TOLERANCE,
  supplierAbnFrom,
  supplierGstRegisteredFrom,
  normaliseLineItems,
  lineGstReconciles,
  scanConfidenceLevel,
  flaggedConfidenceFields,
  scanNeedsConfidenceReview,
  confidenceReviewSatisfied,
  assessConfidenceGate,
  stampSuiteExpenseFromScan,
  applySuiteConfirmAbn,
  stampSuiteIncomeFromScan,
  backfillSuiteIncomeAbn,
};
