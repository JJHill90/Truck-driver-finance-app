/**
 * Suite tax invoices often list line amounts exclusive of GST, then add GST
 * at the subtotal. Keep those ex-GST line amounts on the Suite scan card and
 * ledger. Hub continues to store GST-inclusive purchase lines.
 */

const { parseInvoicePurchaseLines } = require("../invoice-line-normalize");

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function lineSum(items) {
  return round2((items || []).reduce((acc, row) => acc + (Number(row && row.amount) || 0), 0));
}

function moneyClose(a, b, slack = 0.08) {
  return Math.abs(round2(a) - round2(b)) <= slack;
}

function fullyTaxable(ocr, gst, total) {
  const text = `${ocr.rawText || ""} ${ocr.rawTextPreview || ""}`;
  if (/\bgst[\s-]*free\b/i.test(text)) return false;
  if (!(gst > 0) || !(total > 0)) return false;
  return moneyClose(total / 11, gst, 0.08) || moneyClose((total - gst) * 0.1, gst, 0.08);
}

function textListsExGst(ocr) {
  const text = `${ocr.rawText || ""} ${ocr.rawTextPreview || ""}`;
  if (/\bgst[\s-]*included\b|\bincl(?:uding)?[\s-]*gst\b|\btotal includes gst\b/i.test(text)) return false;
  return /\bex(?:cl(?:uding)?)?[\s-]*gst\b|\bgst[\s-]*exclusive\b|\bsubtotal ex gst\b/i.test(text);
}

function keepExGstLineItems(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  const total = Number(ocr.amount);
  const gst = Number(ocr.gstAmount != null ? ocr.gstAmount : ocr.gst);
  if (!fullyTaxable(ocr, gst, total)) return ocr;
  const exGstTotal = round2(total - gst);
  if (!(exGstTotal > 0)) return ocr;
  if (!textListsExGst(ocr) && !(ocr.lineItems || []).some((row) => row && row.exGst === true)) {
    const currentSum = lineSum(ocr.lineItems);
    if (ocr.lineItems && ocr.lineItems.length && moneyClose(currentSum, total)) return ocr;
  }

  const text = String(ocr.rawText || ocr.rawTextPreview || "");
  const parsed = parseInvoicePurchaseLines(text)
    .map((row) => ({
      description: String(row.description || "").trim(),
      amount: round2(row.amount),
    }))
    .filter((row) => row.description && row.amount > 0);

  const current = (ocr.lineItems || [])
    .map((row) => ({
      description: String((row && (row.description || row.label)) || "").trim(),
      amount: round2(row && row.amount),
      gstAmount: row && row.gstAmount,
      gstFree: row && row.gstFree,
    }))
    .filter((row) => row.description && row.amount > 0);

  const parsedSum = lineSum(parsed);
  const currentSum = lineSum(current);
  const parsedLooksExGst = parsed.length && moneyClose(parsedSum, exGstTotal);
  const currentLooksExGst = current.length && moneyClose(currentSum, exGstTotal);
  const currentLooksInclusive = current.length && moneyClose(currentSum, total);

  if (parsedLooksExGst) {
    ocr.lineItems = parsed.slice(0, 8);
    ocr.lineItemsExGst = true;
    return ocr;
  }
  if (currentLooksExGst) {
    ocr.lineItemsExGst = true;
    return ocr;
  }
  if (currentLooksInclusive && (textListsExGst(ocr) || parsedLooksExGst)) {
    const factor = exGstTotal / currentSum;
    ocr.lineItems = current.map((row) => ({ ...row, amount: round2(row.amount * factor) }));
    const drift = round2(exGstTotal - lineSum(ocr.lineItems));
    if (ocr.lineItems.length && Math.abs(drift) >= 0.01 && Math.abs(drift) <= 0.05) {
      ocr.lineItems[ocr.lineItems.length - 1].amount = round2(
        ocr.lineItems[ocr.lineItems.length - 1].amount + drift
      );
    }
    ocr.lineItemsExGst = true;
  }
  return ocr;
}

module.exports = {
  keepExGstLineItems,
};
