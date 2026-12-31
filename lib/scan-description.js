/**
 * Fill a blank description from receipt / invoice line items.
 * Skips headers (TAX INVOICE, ABN, Date, Total, GST, card tenders).
 */

const { isWeakVendor } = require("./ocr-keywords");

const SKIP_RE =
  /^(tax\s*invoice|invoice\b|from\s*:|to\s*:|abn\b|date\s*:|due\s*:|gst\b|total\b|pay\s*to|bsb\b|acc(?:ount)?\b|paid\b|fleetcard|visa\b|mastercard|eftpos|subtotal|change\b|thank)/i;

function cleanLine(line) {
  return String(line || "")
    .replace(/\s+/g, " ")
    .replace(/\s*\$[\d,.]*\s*$/g, "")
    .replace(/\s+\$[\d,.]+.*$/, "")
    .replace(/\$+\s*$/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function clipLine(line) {
  const cleaned = cleanLine(line).replace(/\$+$/g, "").trim();
  if (cleaned.length <= 90) return cleaned;
  const cut = cleaned.slice(0, 90);
  const space = cut.lastIndexOf(" ");
  return (space > 40 ? cut.slice(0, space) : cut).trim();
}

function linesFrom(text, lineItems) {
  const fromItems = Array.isArray(lineItems) ? lineItems.map((row) => {
    if (row && typeof row === "object") return row.description || row.label || row.name || "";
    return row;
  }) : [];
  const fromText = String(text || "").split(/\r?\n/);
  return [...fromItems, ...fromText];
}

function sameParty(a, b) {
  const left = String(a || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  const right = String(b || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  return Boolean(left) && left === right;
}

function dedupeVendorSegments(description, vendor) {
  const who = String(vendor || "").trim();
  const parts = String(description || "")
    .split(/\s*[·|;]\s*/)
    .map((part) => part.trim())
    .filter(Boolean);
  const kept = [];
  for (const part of parts) {
    if (who && sameParty(part, who) && kept.some((row) => sameParty(row, who))) continue;
    if (kept.some((row) => sameParty(row, part))) continue;
    kept.push(part);
  }
  if (who && kept.length === 1 && sameParty(kept[0], who)) return kept[0];
  return kept.join(" · ");
}

function isSummaryLine(line) {
  return /^(taxable|gst[\s-]*free(?:\s+total)?|sub\s*total|subtotal|total|gst|amount\s*due|credit\s*total)\b/i.test(
    String(line || "").trim()
  );
}

function descriptionFromDocument({ text = "", lineItems = [], vendor = "", kind = "" } = {}) {
  const priced = (Array.isArray(lineItems) ? lineItems : [])
    .filter((row) => row && Number(row.amount) > 0 && row.description)
    .map((row) => clipLine(row.description))
    .filter((line) => line && !isSummaryLine(line) && !sameParty(line, vendor))
    .slice(0, 8);
  if (priced.length) return priced.join("; ");
  const picked = [];
  for (const raw of linesFrom(text, lineItems)) {
    const line = cleanLine(raw);
    if (!line || line.length < 3) continue;
    if (/^(tax\s*;?\s*)+$/i.test(line)) continue;
    if (/^tax\b/i.test(line) && /\binvoice\b/i.test(line) && line.length < 48) continue;
    if (/\b(?:eipt|sceipt|receipt)\s*\d+/i.test(line) && line.length < 40) continue;
    if (/^(?:receipt|eipt|sceipt|docket)\b/i.test(line) && /\d{3,}/.test(line) && line.length < 40) continue;
    if (SKIP_RE.test(line) || isSummaryLine(line)) continue;
    if (!/[A-Za-z]{3,}/.test(line)) continue;
    if (!/\d+\.\d{2}/.test(line) && !/\b(unleaded|diesel|coffee|steak|slice)\b/i.test(line) && isWeakVendor(line)) {
      continue;
    }
    if (/\b(hwy|highway)\b/i.test(line) && !/\d+\.\d{2}/.test(line)) continue;
    const letters = line.replace(/[^A-Za-z]/g, "");
    const vowels = (letters.match(/[aeiou]/gi) || []).length;
    if (letters.length >= 6 && vowels / letters.length < 0.15) continue;
    if (/^\d{1,2}[./-]\d{1,2}[./-]/.test(line)) continue;
    picked.push(clipLine(line));
    if (picked.length >= 2) break;
  }
  if (picked.length) return picked.join("; ");
  const who = cleanLine(vendor);
  if (who && !SKIP_RE.test(who)) {
    return kind === "tax_invoice" ? `Tax invoice — ${who}` : who;
  }
  return "";
}

function purchaseLineLabels(lineItems, vendor) {
  return (Array.isArray(lineItems) ? lineItems : [])
    .filter((row) => row && Number(row.amount) > 0 && (row.description || row.label))
    .map((row) => clipLine(row.description || row.label))
    .filter((line) => line && !isSummaryLine(line) && !sameParty(line, vendor));
}

function descriptionOmitsPurchaseLines(description, lineItems, vendor) {
  const lines = purchaseLineLabels(lineItems, vendor);
  if (lines.length < 2) return false;
  const desc = String(description || "").toLowerCase();
  const present = lines.filter((line) => desc.includes(line.toLowerCase()));
  return present.length > 0 && present.length < lines.length;
}

function savedExpenseFromScan(payload = {}, ocr = {}) {
  const next = { ...(payload || {}) };
  const lineItems = Array.isArray(next.lineItems) && next.lineItems.length
    ? next.lineItems
    : Array.isArray(ocr && ocr.lineItems)
      ? ocr.lineItems
      : [];
  if (lineItems.length) next.lineItems = lineItems;
  const vendor = next.vendor || (ocr && ocr.vendor) || "";
  if (
    lineItems.length &&
    (!next.description || descriptionOmitsPurchaseLines(next.description, lineItems, vendor))
  ) {
    const rebuilt = descriptionFromDocument({
      text: (ocr && (ocr.rawText || ocr.rawTextPreview)) || "",
      lineItems,
      vendor,
    });
    if (rebuilt) next.description = rebuilt;
  }
  if (!next.paymentMethod && ocr && ocr.paymentMethod) next.paymentMethod = ocr.paymentMethod;
  if (!next.receiptNumber && ocr && ocr.receiptNumber) next.receiptNumber = ocr.receiptNumber;
  return next;
}

function applyDescription(target, extras = {}) {
  if (!target || typeof target !== "object") return target;
  const current = String(target.description || "").trim();
  const vendorNow = extras.vendor || target.vendor || target.entity || "";
  const items = extras.lineItems || target.lineItems;
  if (
    current &&
    !/^(payslip|remittance|tax\s*invoice|receipt)$/i.test(current) &&
    !sameParty(current, vendorNow) &&
    !descriptionOmitsPurchaseLines(current, items, vendorNow)
  ) {
    target.description = dedupeVendorSegments(current, vendorNow);
    return target;
  }
  const next = descriptionFromDocument({
    text: extras.text || target.rawText || target.rawTextPreview || "",
    lineItems: extras.lineItems || target.lineItems,
    vendor: extras.vendor || target.vendor || target.entity || "",
    kind: extras.kind || target.documentKind || "",
  });
  if (next) target.description = repairCutDescription(next, extras.text || target.rawText || "");
  const vendor = extras.vendor || target.vendor || target.entity || "";
  if (target.description) target.description = dedupeVendorSegments(target.description, vendor);
  if (vendor && sameParty(target.description, vendor)) {
    const retry = descriptionFromDocument({
      text: extras.text || target.rawText || target.rawTextPreview || "",
      lineItems: extras.lineItems || target.lineItems,
      vendor,
      kind: extras.kind || target.documentKind || "",
    });
    if (retry && !sameParty(retry, vendor)) target.description = retry;
  }
  return target;
}

function repairCutDescription(description, text) {
  const cleaned = String(description || "").replace(/\s*\$+\s*$/g, "").trim();
  const frag = cleaned.match(/^([a-z]{1,4}-[A-Za-z]+)/);
  if (!frag || !text) return cleaned;
  const re = new RegExp(`[A-Za-z]{2,}${frag[1].replace(/-/g, "\\-")}`, "i");
  const hit = String(text).match(re);
  return hit ? cleaned.replace(frag[1], hit[0]) : cleaned;
}

module.exports = {
  descriptionFromDocument,
  applyDescription,
  dedupeVendorSegments,
  descriptionOmitsPurchaseLines,
  purchaseLineLabels,
  savedExpenseFromScan,
};
