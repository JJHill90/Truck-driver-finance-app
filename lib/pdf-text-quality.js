/**
 * Decide when a PDF text layer is encoding noise rather than a real invoice.
 * A digital tax invoice always contains a few ordinary words. A broken
 * ToUnicode map, or Tesseract run at a very low resolution, does not.
 */

const COMMON_WORD =
  /\b(?:the|and|for|tax|invoice|total|date|gst|abn|pty|ltd|amount|due|bill|from|pay|net|gross|receipt|transport|consulting|services|freight|registered|number|account|subtotal)\b/gi;

function commonWordCount(text) {
  return (String(text || "").match(COMMON_WORD) || []).length;
}

function textLayerLooksGarbled(text) {
  const compact = String(text || "").replace(/\s+/g, " ").trim();
  if (compact.length < 24) return false;
  const words = compact.match(/[A-Za-z]{2,}/g) || [];
  if (words.length < 4) return false;
  const common = commonWordCount(compact);
  if (common >= 2) return false;
  const vowels = words.filter((word) => /[aeiou]/i.test(word)).length;
  const weird = words.filter((word) => /[a-z][A-Z]|[A-Z]{3,}[a-z]/.test(word)).length;
  if (weird >= 2) return true;
  if (words.length >= 6 && vowels / words.length < 0.45) return true;
  return common === 0 && words.length >= 8;
}

/**
 * $15 taken from "15/11/2026" when the page never actually says total or GST.
 */
function amountLooksLikeDateFragment(amount, text) {
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0 || n >= 32 || !Number.isInteger(n)) return false;
  if (commonWordCount(text) >= 2) return false;
  const src = String(text || "");
  const day = String(n);
  return new RegExp(
    `\\b${day}(?:[\\s./-]+\\d{1,2}|\\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))`,
    "i"
  ).test(src);
}

module.exports = {
  textLayerLooksGarbled,
  amountLooksLikeDateFragment,
  commonWordCount,
};
