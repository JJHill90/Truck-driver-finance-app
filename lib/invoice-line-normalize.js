/**
 * GST-inclusive purchase lines for Hub and Suite scan cards.
 *
 * Tax invoices often print a unit price ex-GST and a line total, then add
 * 10% GST at the subtotal. The card must show the GST-inclusive line
 * amounts (or scale ex-GST lines to the invoice total) and drop junk rows.
 */

const { recoverQtyUnitAmount, cleanPurchaseLineDescription, isGarbledLineDescription } = require("./ocr-keywords");
const { isSummaryLineDescription, dedupePurchaseLines } = require("./expense-total");

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

const MONEY = String.raw`\$?\s*(-?\d{1,4}(?:,\d{3})*(?:\.\d{2})|-?\d+\.\d{2})`;

function parseMoneyToken(raw) {
  const n = Number(String(raw || "").replace(/[$,\s]/g, ""));
  return Number.isFinite(n) ? round2(n) : null;
}

function moneyAmountsIn(line) {
  const found = [];
  const re = new RegExp(MONEY, "g");
  let match;
  while ((match = re.exec(String(line || "")))) {
    const amount = parseMoneyToken(match[1]);
    if (amount != null && amount !== 0) found.push(amount);
  }
  return found;
}

function isJunkLineDescription(desc) {
  const s = String(desc || "").trim();
  if (!s || s.length < 3) return true;
  if (isSummaryLineDescription(s)) return true;
  if (isGarbledLineDescription(s)) return true;
  if (/^gst[\s-]*free\b/i.test(s) && s.split(/\s+/).length <= 3 && !/[A-Za-z]{4,}/.test(s.replace(/gst[\s-]*free/i, ""))) {
    return true;
  }
  if (/^(tax\s*invoice|invoice|receipt|abn\b|bill\s*to|due\s*date|gst\b|subtotal|total\b|page\b)/i.test(s) && !/^gst[\s-]*free\b/i.test(s)) {
    return true;
  }
  if (/\b(?:invoice\s*(?:no|rio|number)|tax\s*invoice)\b/i.test(s)) return true;
  if (/\b(?:qld|nsw|vic|sa|wa|tas|nt|act)\b/i.test(s) && /\d/.test(s)) return true;
  if (/^(?:western rim|harbour street|bill to)/i.test(s)) return true;
  if (/\b(?:p(?:ty)?\.?\s*ltd)\b/i.test(s) && /invoice/i.test(s)) return true;
  const letters = s.replace(/[^A-Za-z]/g, "");
  if (letters.length < 3) return true;
  return false;
}

function preferInclusiveLineAmount(description, amounts) {
  if (!amounts.length) return null;
  const trailing = amounts[amounts.length - 1];
  const recovered = recoverQtyUnitAmount(description, trailing);
  if (amounts.length >= 2) {
    const unit = amounts[amounts.length - 2];
    const inclusive = trailing;
    if (unit > 0 && inclusive > 0) {
      if (Math.abs(inclusive - unit) <= 0.05) return inclusive;
      if (Math.abs(round2(unit * 1.1) - inclusive) <= 0.06) return inclusive;
      if (Math.abs(round2(unit * 1.1) - inclusive) <= 0.15 && inclusive > unit) return inclusive;
    }
  }
  if (recovered != null && trailing != null && Math.abs(round2(recovered * 1.1) - trailing) <= 0.06) {
    return trailing;
  }
  return recovered != null ? recovered : trailing;
}

function parseInvoicePurchaseLines(text) {
  const out = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const trimmed = line.replace(/\s+/g, " ").trim();
    if (!trimmed) continue;
    const amounts = moneyAmountsIn(trimmed);
    if (!amounts.length) continue;
    let desc = trimmed.replace(new RegExp(`(?:\\s+${MONEY})+\\s*$`), "").trim();
    desc = desc.replace(/\s+\d+(?:\.\d+)?\s*(?:h|hrs?|hours?|yr|yrs)?\s*$/i, "").trim();
    desc = cleanPurchaseLineDescription(desc) || desc;
    if (isJunkLineDescription(desc)) continue;
    const amount = preferInclusiveLineAmount(trimmed, amounts);
    if (!(amount > 0)) continue;
    out.push({ description: desc.slice(0, 80), amount: round2(amount), raw: trimmed });
  }
  return dedupePurchaseLines(out).filter((row) => row.amount > 0 && !isJunkLineDescription(row.description));
}

function printedSubtotalExGst(text) {
  const src = String(text || "");
  const hit = src.match(/\bsub\s*total\s*\(?\s*ex\s*gst\)?[^\d$]{0,16}\$?\s*(\d{1,4}(?:,\d{3})*(?:\.\d{2})|\d+\.\d{2})/i);
  return hit ? parseMoneyToken(hit[1]) : null;
}

function lineSum(items) {
  return round2((items || []).reduce((acc, row) => acc + (Number(row.amount) || 0), 0));
}

function scaleLinesToInclusive(items, total) {
  const sum = lineSum(items);
  if (!(sum > 0) || !(total > 0)) return items;
  const factor = total / sum;
  const scaled = items.map((row) => ({ ...row, amount: round2(row.amount * factor) }));
  const drift = round2(total - lineSum(scaled));
  if (scaled.length && Math.abs(drift) >= 0.01 && Math.abs(drift) <= 0.05) {
    scaled[scaled.length - 1].amount = round2(scaled[scaled.length - 1].amount + drift);
  }
  return scaled;
}

function fullyTaxableInvoice(text, gst, total) {
  const src = String(text || "");
  if (/\bgst[\s-]*free\b/i.test(src)) return false;
  const g = Number(gst);
  const t = Number(total);
  if (!(g > 0) || !(t > 0)) return false;
  return Math.abs(t / 11 - g) <= 0.08 || Math.abs(round2((t - g) * 0.1) - g) <= 0.08;
}

/**
 * Rewrite ocr.lineItems so the approve card lists GST-inclusive purchase
 * rows that agree with the invoice total.
 */
function normalizeExpenseLineItems(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  const text = String(ocr.rawText || ocr.rawTextPreview || "");
  const parsed = parseInvoicePurchaseLines(text);
  const existing = (ocr.lineItems || [])
    .map((row) => ({
      description: String((row && (row.description || row.label)) || "").trim(),
      amount: Number(row && row.amount),
    }))
    .filter((row) => row.description && row.amount > 0 && !isJunkLineDescription(row.description));

  let items = parsed.length ? parsed : existing;
  items = items.filter((row) => row.amount > 0 && !isJunkLineDescription(row.description));

  const total = Number(ocr.amount);
  const gst = Number(ocr.gstAmount != null ? ocr.gstAmount : ocr.gst);
  const subtotal = printedSubtotalExGst(text);
  const sum = lineSum(items);

  if (items.length && total > 0 && fullyTaxableInvoice(text, gst, total)) {
    const matchesTotal = Math.abs(sum - total) <= 0.08;
    const matchesSubtotal =
      (subtotal != null && Math.abs(sum - subtotal) <= 0.08) ||
      (gst > 0 && Math.abs(sum + gst - total) <= 0.08) ||
      Math.abs(round2(sum * 1.1) - total) <= 0.12;
    if (!matchesTotal && matchesSubtotal) {
      items = scaleLinesToInclusive(items, total);
    }
  }

  ocr.lineItems = items.slice(0, 8);
  return ocr;
}

function lineItemDescription(row) {
  if (row && typeof row === "object") return String(row.description || row.label || "").trim();
  return String(row || "").trim();
}

/**
 * Income invoices keep every priced table row, including GST-inclusive
 * amounts. Unpriced service lines stay on the card so a 3-line remittance
 * is not collapsed to the header total alone.
 */
function normalizeIncomeLineItems(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  const text = String(ocr.rawText || ocr.rawTextPreview || "");
  const parsed = parseInvoicePurchaseLines(text);
  const existing = (ocr.lineItems || [])
    .map((row) => {
      const description = lineItemDescription(row);
      const amount = Number(row && typeof row === "object" ? row.amount : NaN);
      return {
        description,
        amount: Number.isFinite(amount) && amount > 0 ? round2(amount) : null,
      };
    })
    .filter((row) => row.description && !isJunkLineDescription(row.description));

  let items = parsed.length ? parsed.map((row) => ({ description: row.description, amount: row.amount })) : existing;
  if (parsed.length && existing.length) {
    items = items.map((row, index) => {
      const prior = existing[index];
      const weak = /^(?:\d+(?:\.\d+)?\s*(?:hrs?|hours?|h)\b)/i.test(row.description) || /@$/.test(row.description);
      if (weak && prior && prior.description && !/^(?:\d+(?:\.\d+)?\s*(?:hrs?|hours?|h)\b)/i.test(prior.description)) {
        return { ...row, description: prior.description };
      }
      return row;
    });
  }
  items = items.filter((row) => row.description && !isJunkLineDescription(row.description));

  const total = Number(ocr.grossTotal != null ? ocr.grossTotal : ocr.amount);
  const gst = Number(ocr.gstAmount != null ? ocr.gstAmount : ocr.gst);
  const subtotal = printedSubtotalExGst(text);
  const priced = items.filter((row) => Number(row.amount) > 0);
  const sum = lineSum(priced);

  if (priced.length && total > 0 && fullyTaxableInvoice(text, gst, total)) {
    const matchesTotal = Math.abs(sum - total) <= 0.08;
    const matchesSubtotal =
      (subtotal != null && Math.abs(sum - subtotal) <= 0.08) ||
      (gst > 0 && Math.abs(sum + gst - total) <= 0.08) ||
      Math.abs(round2(sum * 1.1) - total) <= 0.12;
    if (!matchesTotal && matchesSubtotal) {
      items = scaleLinesToInclusive(priced, total);
    }
  }

  if (items.length === 1 && !(Number(items[0].amount) > 0) && total > 0) {
    items[0] = { ...items[0], amount: round2(total) };
  }

  ocr.lineItems = items.slice(0, 8);
  return ocr;
}

module.exports = {
  round2,
  parseInvoicePurchaseLines,
  normalizeExpenseLineItems,
  normalizeIncomeLineItems,
  lineItemDescription,
  isJunkLineDescription,
  preferInclusiveLineAmount,
};
