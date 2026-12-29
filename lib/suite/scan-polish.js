/**
 * Suite-only scan polish: inclusive vs ex-GST lines, unknown GST on unread
 * faded dockets, and credit-note / total rows that are not purchases.
 */

const { keepExGstLineItems } = require("./ex-gst-lines");
const { receiptSaysNotGstRegistered } = require("../scan-quality");

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function scanText(ocr = {}) {
  return `${ocr.rawText || ""}\n${ocr.rawTextPreview || ""}\n${ocr.notes || ""}`;
}

function gstWasRead(ocr = {}) {
  if (ocr.gstPrinted === true) return true;
  const gst = ocr.gstAmount != null && ocr.gstAmount !== "" ? ocr.gstAmount : ocr.gst;
  if (gst != null && gst !== "" && Number.isFinite(Number(gst)) && Math.abs(Number(gst)) > 0.004) return true;
  const text = scanText(ocr);
  return /\bgst\b[^.\n]{0,24}\$?\s*\d/i.test(text) || /\$\s*\d+\.\d{2}\s*gst\b/i.test(text);
}

function scanLooksLowConfidence(ocr = {}) {
  if (!ocr) return false;
  if (ocr.lowConfidence === true || String(ocr.confidence || "").toLowerCase() === "low") return true;
  if (ocr.gstUnsure === true || ocr.amountNeedsCheck === true || ocr.vendorNeedsInput === true) return true;
  const fields = ocr.fieldConfidence || {};
  return fields.gst === "low" || fields.amount === "low" || fields.vendor === "low";
}

/**
 * Faded scans that never printed GST or registration must not assert
 * "not registered" or $0 GST.
 */
function leaveUnknownGstWhenUnread(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  const text = scanText(ocr);
  if (receiptSaysNotGstRegistered(text) || ocr.gstRegistered === false && /not registered for gst|no gst (has been|was) charged/i.test(text)) {
    return ocr;
  }
  if (ocr.abr && (ocr.abr.gstRegistered === true || ocr.abr.gstRegistered === false)) return ocr;
  if (gstWasRead(ocr)) {
    if (ocr.gstRegistered == null && Number(ocr.gstAmount ?? ocr.gst) > 0) ocr.gstRegistered = true;
    return ocr;
  }
  if (!scanLooksLowConfidence(ocr) && ocr.gstRegistered === true) return ocr;
  if (!scanLooksLowConfidence(ocr) && gstWasRead(ocr)) return ocr;

  const unreadRegistration = ocr.gstRegistered !== true && !/\bgst[\s-]*registered\b/i.test(text);
  if (unreadRegistration && (scanLooksLowConfidence(ocr) || ocr.gstRegistered === false)) {
    ocr.gstRegistered = null;
    ocr.gstRegistrationUnknown = true;
  }
  const currentGst = ocr.gstAmount != null && ocr.gstAmount !== "" ? Number(ocr.gstAmount) : Number(ocr.gst);
  if (
    !gstWasRead(ocr) &&
    !(Number.isFinite(currentGst) && Math.abs(currentGst) > 0.004) &&
    (scanLooksLowConfidence(ocr) || ocr.gstUnsure || ocr.gstAmount === 0 || ocr.gst === 0)
  ) {
    if (ocr.gstPrinted !== true) {
      ocr.gstAmount = null;
      ocr.gst = null;
      ocr.gstUnsure = true;
      ocr.gstUnknown = true;
    }
  }
  return ocr;
}

function isSummaryPurchaseLabel(label) {
  const words = String(label || "")
    .replace(/[^A-Za-z\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!words) return false;
  return /^(?:taxable(?:\s+total)?|gst[\s-]*free(?:\s+total)?|sub\s*total|subtotal|total(?:\s+due|\s+credit|\s+amount)?|credit(?:\s+total|\s+amount)?|amount\s+due|balance(?:\s+due)?|gst(?:\s+included)?)$/i.test(
    words
  );
}

function stripSummaryLineItems(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  const total = Math.abs(Number(ocr.amount) || 0);
  const credit = ocr.creditNote === true || ocr.documentKind === "credit_note" || Number(ocr.amount) < 0;
  const items = Array.isArray(ocr.lineItems) ? ocr.lineItems : [];
  ocr.lineItems = items.filter((row) => {
    if (!row) return false;
    const label = String(row.description || row.label || "").trim();
    if (isSummaryPurchaseLabel(label)) return false;
    const amount = Math.abs(Number(row.amount) || 0);
    if (credit && total > 0 && Math.abs(amount - total) <= 0.02 && /total|credit|amount due|balance/i.test(label)) {
      return false;
    }
    return true;
  });
  if (Array.isArray(ocr.componentBreakdown)) {
    ocr.componentBreakdown = ocr.componentBreakdown.filter((row) => {
      if (!row || row.type !== "line") return true;
      return !isSummaryPurchaseLabel(row.label || row.description);
    });
  }
  return ocr;
}

function documentPrintsGstInclusive(ocr = {}) {
  const text = scanText(ocr);
  if (/\bgst[\s-]*included\b|\bincl(?:uding)?[\s-]*gst\b|\btotal includes gst\b/i.test(text)) return true;
  if (/\bex(?:cl(?:uding)?)?[\s-]*gst\b|\bgst[\s-]*exclusive\b|\bsubtotal ex gst\b/i.test(text)) return false;
  return null;
}

function restoreInclusiveLineItems(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  const inclusive = documentPrintsGstInclusive(ocr);
  if (inclusive === false) return ocr;
  if (ocr.lineItemsExGst && inclusive !== true && /\bex(?:cl(?:uding)?)?[\s-]*gst\b/i.test(scanText(ocr))) {
    return ocr;
  }
  if (!ocr.lineItemsExGst) return ocr;
  const total = Number(ocr.amount);
  const gst = Number(ocr.gstAmount != null ? ocr.gstAmount : ocr.gst);
  if (!(total > 0) || !(gst > 0)) return ocr;
  const items = Array.isArray(ocr.lineItems) ? ocr.lineItems : [];
  const sum = round2(items.reduce((acc, row) => acc + (Number(row && row.amount) || 0), 0));
  const exGst = round2(total - gst);
  if (Math.abs(sum - exGst) <= 0.08 && Math.abs(sum - total) > 0.08) {
    const factor = total / sum;
    ocr.lineItems = items.map((row) => ({ ...row, amount: round2((Number(row.amount) || 0) * factor) }));
    const drift = round2(total - ocr.lineItems.reduce((acc, row) => acc + (Number(row.amount) || 0), 0));
    if (ocr.lineItems.length && Math.abs(drift) >= 0.01 && Math.abs(drift) <= 0.05) {
      ocr.lineItems[ocr.lineItems.length - 1].amount = round2(ocr.lineItems[ocr.lineItems.length - 1].amount + drift);
    }
  }
  delete ocr.lineItemsExGst;
  return ocr;
}

function polishSuiteExpenseScan(ocr, options = {}) {
  if (!ocr || typeof ocr !== "object") return ocr;
  keepExGstLineItems(ocr);
  restoreInclusiveLineItems(ocr);
  stripSummaryLineItems(ocr);
  if (options.unknownGst !== false) leaveUnknownGstWhenUnread(ocr);
  return ocr;
}

function preserveUnknownGstForClient(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  if (ocr.gstRegistrationUnknown || ocr.gstRegistered == null) {
    ocr.gstRegistered = null;
    ocr.gstRegistrationUnknown = true;
  }
  if (ocr.gstUnknown) {
    ocr.gstAmount = null;
    ocr.gst = null;
  }
  return ocr;
}

module.exports = {
  polishSuiteExpenseScan,
  leaveUnknownGstWhenUnread,
  stripSummaryLineItems,
  restoreInclusiveLineItems,
  preserveUnknownGstForClient,
  isSummaryPurchaseLabel,
  gstWasRead,
};
