/**
 * Shared scan sanity checks: fuel litres, credit-note sign, and the
 * compliance flag when a read is too weak to call "Within ATO policy".
 */

const FUEL_PURCHASE_RE =
  /\b(diesel|distillate|unleaded|petrol|\bulp\b|\be10\b|ad[\s-]*blue|bowser|pump\s*#?\s*\d+)\b/i;
const FUEL_PART_RE = /\bfuel\s+(?:filters?|pumps?|lines?|tanks?|caps?|hoses?|injectors?|senders?)\b/gi;

const CREDIT_RE = /\b(?:tax\s+credit\s+note|credit\s+note|adjustment\s+note)\b/i;
const REFUND_HEADING_RE = /^\s*refund\b/im;

const STATUS_RANK = { within_policy: 0, review: 1, exceeds: 2, breach: 3, unreadable: 4 };
const STATUS_LABEL = {
  within_policy: "Within ATO policy",
  review: "Needs review",
  exceeds: "Exceeds ATO limit",
  breach: "Possible compliance breach",
  unreadable: "Couldn't read this receipt",
};

function isFuelPurchaseText(text) {
  return FUEL_PURCHASE_RE.test(String(text || "").replace(FUEL_PART_RE, " "));
}

/** A saved total, including a negative credit note. Zero and blank are not totals. */
function totalWasRead(value) {
  const n = Number(value);
  return Number.isFinite(n) && n !== 0;
}

function isCreditDocument(text) {
  const src = String(text || "");
  if (CREDIT_RE.test(src.slice(0, 500))) return true;
  return REFUND_HEADING_RE.test(src.slice(0, 240));
}

function negateMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n === 0) return n;
  return -Math.abs(n);
}

function scanQualityReasons(ocr = {}) {
  const reasons = [];
  if (ocr.lowConfidence === true || String(ocr.confidence || "").toLowerCase() === "low") {
    reasons.push("low confidence");
  }
  const ocrConfidence = Number(ocr.ocrConfidence);
  if (ocrConfidence > 0 && ocrConfidence < 50) reasons.push("low confidence");
  if (ocr.dateNeedsInput === true) reasons.push("date not read");
  if (ocr.vendorNeedsInput === true) reasons.push("vendor not read");
  if (ocr.amountNeedsCheck === true) reasons.push("total needs a check");
  if (ocr.totalEqualsGst === true) reasons.push("total equals the GST line");
  if (ocr.gstUnsure === true) reasons.push("GST needs a check");
  const amount = Number(ocr.amount);
  const gst = Number(ocr.gstAmount != null ? ocr.gstAmount : ocr.gst);
  if (Number.isFinite(amount) && Number.isFinite(gst) && amount !== 0 && Math.abs(Math.abs(amount) - Math.abs(gst)) < 0.01) {
    reasons.push("total equals the GST line");
  }
  return [...new Set(reasons)];
}

function worstStatus(checks, fallback = "within_policy") {
  let worst = fallback;
  for (const check of checks || []) {
    if ((STATUS_RANK[check.status] || 0) > (STATUS_RANK[worst] || 0)) worst = check.status;
  }
  return worst;
}

/**
 * Replace any previous scan-quality row and keep a stronger ATO status.
 * A clean scan with no reasons is left on its existing checks.
 */
function applyScanQualityCompliance(ocr) {
  if (!ocr || !ocr.compliance || ocr.compliance.status === "unreadable") return ocr;
  const compliance = ocr.compliance;
  const checks = (compliance.checks || []).filter((check) => check.name !== "Scan quality");
  const reasons = scanQualityReasons(ocr);
  if (reasons.length) {
    checks.push({
      name: "Scan quality",
      status: "review",
      message: `Check this scan before saving (${reasons.join(", ")}).`,
    });
  }
  const status = checks.length ? worstStatus(checks) : "within_policy";
  compliance.checks = checks;
  compliance.status = status;
  compliance.statusLabel = STATUS_LABEL[status] || status;
  if (reasons.length) {
    compliance.summary = `Needs review — ${reasons.join(", ")}.`;
  }
  ocr.compliance = compliance;
  return ocr;
}

module.exports = {
  isFuelPurchaseText,
  totalWasRead,
  isCreditDocument,
  negateMoney,
  scanQualityReasons,
  applyScanQualityCompliance,
  worstStatus,
};
