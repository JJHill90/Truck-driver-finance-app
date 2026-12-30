/**
 * Credit-note line items for GoTaxation Hub.
 * Ordinary receipt parsers look for a trailing positive amount. Credit notes
 * often print CR, a trailing minus, parentheses, or a leading minus, so those
 * purchase rows were dropped and the approve card showed zero line items.
 */

const SKIP_LINE_RE =
  /^(tax\s*invoice|credit\s*note|adjustment\s*note|refund\b|abn\b|date\b|gst\b|total\b|subtotal\b|amount\s*due|balance\b|visa|eftpos|mastercard|paid\b|thank\s*you)/i;

const SUMMARY_RE = /\b(total|subtotal|gst|amount\s*due|balance\s*due|rounding|change)\b/i;

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function isCreditNoteOcr(ocr) {
  if (!ocr || typeof ocr !== "object") return false;
  if (ocr.creditNote || ocr.documentKind === "credit_note") return true;
  return Number(ocr.amount) < 0;
}

function parseCreditAmount(raw) {
  const text = String(raw || "").trim();
  const hit = text.match(/(-)?\s*\$?\s*(\d{1,4}(?:,\d{3})*\.\d{2})\s*(?:CR|DR|-)?$/i) ||
    text.match(/\(\s*\$?\s*(\d{1,4}(?:,\d{3})*\.\d{2})\s*\)\s*$/);
  if (!hit) return null;
  const digits = hit[2] || hit[1];
  const amount = Number(String(digits).replace(/,/g, ""));
  if (!Number.isFinite(amount) || amount === 0) return null;
  return round2(amount);
}

function cleanDescription(raw) {
  return String(raw || "")
    .replace(/\s+/g, " ")
    .replace(/[\s.:\-–]+$/g, "")
    .replace(/\$\s*$/g, "")
    .trim()
    .slice(0, 80);
}

/**
 * @returns {{ description: string, amount: number }[]}
 */
function extractCreditNoteLineItems(text) {
  const items = [];
  const seen = new Set();
  for (const line of String(text || "").split(/\r?\n/)) {
    const trimmed = line.replace(/\s+/g, " ").trim();
    if (!trimmed || SKIP_LINE_RE.test(trimmed) || SUMMARY_RE.test(trimmed)) continue;
    if (!/[A-Za-z]{3,}/.test(trimmed)) continue;
    const amount = parseCreditAmount(trimmed);
    if (amount == null) continue;
    const description = cleanDescription(
      trimmed
        .replace(/\(\s*\$?\s*\d{1,4}(?:,\d{3})*\.\d{2}\s*\)\s*$/, "")
        .replace(/(-)?\s*\$?\s*\d{1,4}(?:,\d{3})*\.\d{2}\s*(?:CR|DR|-)?\s*$/i, "")
    );
    if (description.length < 3 || SUMMARY_RE.test(description)) continue;
    const key = `${description.toLowerCase()}:${amount.toFixed(2)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ description, amount: -Math.abs(amount) });
    if (items.length >= 12) break;
  }
  return items;
}

function pricedItems(rows) {
  return (rows || []).filter((row) => row && Number(row.amount));
}

function applyHubCreditNoteLines(ocr) {
  if (!isCreditNoteOcr(ocr)) return ocr;
  const text = `${ocr.rawText || ""}\n${ocr.rawTextPreview || ""}`;
  const extracted = extractCreditNoteLineItems(text);
  const existing = pricedItems(ocr.lineItems).filter((row) => {
    const label = String(row.description || row.label || "");
    return !/\b(credit\s+total|total|subtotal|amount\s+due|balance\s+due)\b/i.test(label);
  });
  if (extracted.length) {
    ocr.lineItems = extracted;
    return ocr;
  }
  if (existing.length) {
    ocr.lineItems = existing.map((row) => ({
      ...row,
      amount: -Math.abs(Number(row.amount)),
    }));
  }
  return ocr;
}

module.exports = {
  extractCreditNoteLineItems,
  applyHubCreditNoteLines,
  isCreditNoteOcr,
};
