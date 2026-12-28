/**
 * Repair printed extras the local reader still drops: legal-entity suffixes,
 * toll payment methods, and a calendar year mistaken for a receipt number.
 */

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function restorePrintedLegalSuffix(vendor, text) {
  const name = String(vendor || "").trim();
  if (!name) return name;
  if (/\bpty\.?\s*ltd\.?\b/i.test(name)) return name;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const hit = String(text || "").match(new RegExp(`${escaped}\\s+Pty\\.?\\s*Ltd\\.?`, "i"));
  if (hit) return `${name} Pty Ltd`;
  return name;
}

function isCalendarYearToken(token) {
  const raw = String(token || "").trim();
  if (!/^\d{4}$/.test(raw)) return false;
  const year = Number(raw);
  return year >= 1990 && year <= 2100;
}

function printedReceiptNumber(text) {
  const src = String(text || "");
  const labeled = src.match(
    /\b(?:statement|tax\s*invoice|invoice|receipt|docket|reference|ref)\s*(?:no\.?|number|#)?\s*[:#-]?\s*([A-Z]{1,6}-?\d{2,}|\d{4,}(?:-\d{1,4})?)/i
  );
  if (labeled && !isCalendarYearToken(labeled[1])) return labeled[1].toUpperCase();
  const code = src.match(/\b([A-Z]{2,6}-\d{2,}(?:-\d{1,4})?)\b/);
  if (code && !isCalendarYearToken(code[1])) return code[1].toUpperCase();
  return "";
}

/** Drop a bare calendar year; keep a labelled statement / receipt code when printed. */
function sanitizeReceiptNumber(token, text) {
  const raw = String(token || "").trim();
  if (!raw) return "";
  if (!isCalendarYearToken(raw)) return raw;
  return printedReceiptNumber(text) || "";
}

function printedPaymentMethod(text) {
  const src = String(text || "");
  if (/\bdirect\s*debit\b/i.test(src)) return "direct_debit";
  if (/\bauto[\s-]*pay\b/i.test(src)) return "autopay";
  if (/\bbpay\b/i.test(src)) return "bpay";
  if (/\b(?:credit\s*card|mastercard|master\s*card)\b/i.test(src)) return "mastercard";
  if (/\bvisa\b/i.test(src)) return "visa";
  if (/\beftpos\b/i.test(src)) return "eftpos";
  if (/\bfleet\s*card\b/i.test(src)) return "fleetcard";
  if (/\bcash\b/i.test(src)) return "cash";
  if (/\b(?:account\s+payment|paid\s+by\s+account)\b/i.test(src)) return "account";
  return "";
}

function repairScanFields(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  const text = String(ocr.rawText || ocr.rawTextPreview || "");
  if (ocr.vendor) ocr.vendor = restorePrintedLegalSuffix(ocr.vendor, text);
  if (ocr.entity) ocr.entity = restorePrintedLegalSuffix(ocr.entity, text);

  if (!ocr.paymentMethod) {
    const pay = printedPaymentMethod(text);
    if (pay) ocr.paymentMethod = pay;
  }

  if (isCalendarYearToken(ocr.receiptNumber) || !ocr.receiptNumber) {
    const found = printedReceiptNumber(text);
    if (found) ocr.receiptNumber = found;
    else if (isCalendarYearToken(ocr.receiptNumber)) ocr.receiptNumber = "";
  } else {
    ocr.receiptNumber = sanitizeReceiptNumber(ocr.receiptNumber, text);
  }
  if (isCalendarYearToken(ocr.invoiceNumber)) {
    ocr.invoiceNumber = ocr.receiptNumber || "";
  }
  return ocr;
}

module.exports = {
  round2,
  restorePrintedLegalSuffix,
  isCalendarYearToken,
  printedReceiptNumber,
  printedPaymentMethod,
  sanitizeReceiptNumber,
  repairScanFields,
};
