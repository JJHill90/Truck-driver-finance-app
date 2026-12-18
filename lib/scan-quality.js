/**
 * Shared scan sanity checks: fuel litres, credit-note sign, and the
 * compliance flag when a read is too weak to call "Within ATO policy".
 */

const FUEL_PURCHASE_RE =
  /\b(diesel|distillate|unleaded|leaded|eaded|petrol|\bulp\b|\be10\b|ad[\s-]*blue|bowser|pump\s*#?\s*\d+)\b/i;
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

/** Shown when a photo is too degraded to trust any dollar amount. */
const RESHOOT_NOTE = "Photo is too blurry/faded to read — please retake in good light";

function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100) / 100;
}

function hasGstFreeWording(text) {
  return /\bgst[\s-]*free\b|\bmixed\s+gst\b|\bzero[\s-]*rated\b|\bgst[\s-]*exempt\b/i.test(
    String(text || "")
  );
}

/**
 * A GST figure must not be saved as the payable total.
 * $20 GST with a printed $220, or $5 GST with a printed $55, stays GST.
 * A mixed GST-free docket is left alone.
 */
function preferTotalNotGst({ amount, gst, candidates, text } = {}) {
  const gstAmt = roundMoney(gst);
  const total = roundMoney(amount);
  if (!(gstAmt > 0) || hasGstFreeWording(text)) {
    return { amount: total, gst: gstAmt };
  }
  const eleven = roundMoney(gstAmt * 11);
  const list = (Array.isArray(candidates) ? candidates : [])
    .map((value) => roundMoney(value))
    .filter((value) => value > gstAmt + 0.5);
  const match = list.find((value) => Math.abs(value - eleven) <= 0.06);
  if (match && (!(total > 0) || Math.abs(total - gstAmt) <= 0.02)) {
    return { amount: match, gst: gstAmt };
  }
  return { amount: total, gst: gstAmt };
}

/**
 * When litres × unit price misses the total by one misread digit
 * (339 L × $2.090 vs $689.70), use the litres that fit the total.
 */
function repairLitresAgainstPrice(litres, unitPrice, total) {
  const read = Number(litres);
  const price = Number(unitPrice);
  const payable = Number(total);
  if (!(price > 0.4) || !(payable > 0) || !(read > 0)) return read > 0 ? roundMoney(read) : null;
  if (Math.abs(read * price - payable) <= Math.max(0.08, payable * 0.005)) return roundMoney(read);
  const expected = Math.round((payable / price) * 100) / 100;
  const gap = Math.abs(expected - read);
  if (Math.abs(expected * price - payable) <= 0.08 && gap <= 15 && gap / read < 0.08) return expected;
  return roundMoney(read);
}

function totalLabelMatchesAmount(text, amount) {
  const n = Number(amount);
  if (!(n > 0)) return false;
  const body = n.toFixed(2).replace(".", "\\.");
  const plain = Number.isInteger(n) ? `${n}(?:\\.00)?` : body;
  const re = new RegExp(`\\bTOTAL\\b[^\\n\\d$]{0,24}\\$?\\s*(?:${plain})(?!\\d)`, "i");
  return re.test(String(text || "")) || new RegExp(`\\bTOTAL\\b[^\\n\\d$]{0,24}\\$?\\s*${body}(?!\\d)`, "i").test(String(text || ""));
}

function realWords(text) {
  return String(text || "")
    .split(/\s+/)
    .filter((word) => {
      const letters = word.replace(/[^A-Za-z]/g, "");
      return letters.length >= 3 && /[aeiou]/i.test(letters);
    });
}

/**
 * Nonsense OCR with a stray dollar figure (or almost no words) should ask
 * for a new photo. A blank frame and a receipt that already has a TOTAL stay out.
 */
function scanNeedsReshoot(summary = {}) {
  const text = String(summary.rawText || "");
  const letters = text.replace(/[^A-Za-z]/g, "");
  const words = realWords(text);
  const amount = Number(summary.amount);
  const labeled = /\b(total|amount\s*due|sale\s*total|balance\s*due)\b/i.test(text);
  const solid = words.filter((word) => {
    const token = word.replace(/[^A-Za-z]/g, "");
    const vowels = (token.match(/[aeiou]/gi) || []).length;
    return token.length >= 4 && vowels / token.length >= 0.3;
  });
  if (labeled && amount > 0 && words.length >= 4 && (amount >= 10 || totalLabelMatchesAmount(text, amount))) {
    return false;
  }
  if (labeled && amount > 0 && amount < 10 && !totalLabelMatchesAmount(text, amount)) return true;
  if (letters.length < 12 && !(amount > 0)) return false;
  if (!labeled && amount >= 500) return true;
  if (!labeled && amount > 0 && amount < 10 && !/\$\s*\d+\.\d{2}/.test(text)) return true;
  if (!labeled && amount > 0 && amount < 15 && solid.length < 4) return true;
  if (!labeled && amount > 0 && words.length < 6) return true;
  if (!labeled && !(amount > 0) && words.length < 4 && letters.length >= 12) return true;
  return false;
}

/**
 * Confirm payload date. A scan with no read date stays blank.
 * A scan that did read a date keeps that date when the form omits it.
 * A non-scan save may still default elsewhere.
 */
function resolveConfirmDate(payload, ocr) {
  const sent = String((payload && payload.date) || "").trim();
  if (sent) return { date: sent.slice(0, 10), missing: false };
  if (ocr && ocr.date && ocr.dateNeedsInput !== true) {
    return { date: String(ocr.date).slice(0, 10), missing: false };
  }
  if (ocr) return { date: "", missing: true };
  return { date: "", missing: false };
}

function stampMissingDate(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  if (!ocr.date) {
    ocr.date = null;
    ocr.dateNeedsInput = true;
    ocr.fieldConfidence = { ...(ocr.fieldConfidence || {}), date: "low" };
  } else {
    ocr.dateNeedsInput = false;
  }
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
  RESHOOT_NOTE,
  preferTotalNotGst,
  repairLitresAgainstPrice,
  scanNeedsReshoot,
  resolveConfirmDate,
  stampMissingDate,
  hasGstFreeWording,
};
