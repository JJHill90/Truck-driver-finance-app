const { EXPENSE_CATEGORIES, INCOME_TYPES } = require("./ato-standards");
const { parseMoney, uniqueAmounts } = require("./receipt-ocr-money");
const {
  extractTotalsWithTesseract,
  buildExpenseSummaryFromText,
  guessAbn,
  guessPrintedExtras,
  enrichWeakHeader,
} = require("./local-receipt-ocr");
const {
  extractIncomeFromPdf,
} = require("./income-document-ocr");
const { extractPdfText } = require("./pdf-text");
const { isValidAbn, normaliseAbn, formatAbn } = require("./vendor-enrichment");

const CATEGORY_IDS = Object.keys(EXPENSE_CATEGORIES);
const INCOME_TYPE_IDS = Object.keys(INCOME_TYPES);

function parseSignedMoney(value) {
  if (value == null || value === "") return null;
  if (typeof value === "number" && Number.isFinite(value) && value !== 0) {
    return Math.round(value * 100) / 100;
  }
  const cleaned = String(value)
    .replace(/\$/g, "")
    .replace(/\s/g, "")
    .replace(/,/g, "");
  const n = parseFloat(cleaned);
  return Number.isFinite(n) && n !== 0 ? Math.round(n * 100) / 100 : null;
}

function normalizeOcrResult(raw) {
  if (!raw || typeof raw !== "object") return raw;

  const credit = Boolean(raw.creditNote) || Number(raw.amount) < 0 || raw.documentKind === "credit_note";
  const money = credit ? parseSignedMoney : parseMoney;

  const lineItems = (raw.lineItems || [])
    .map((item) => ({
      ...item,
      amount: money(item.amount),
    }))
    .filter((item) => item.amount);

  let amount = money(raw.amount);
  const gst = money(raw.gst) || money(raw.gstAmount);
  const grossTotal = parseMoney(raw.grossTotal);
  const taxableIncome = parseMoney(raw.taxableIncome);
  const gstAmount = money(raw.gstAmount) || gst;
  const netPay = parseMoney(raw.netPay);
  const candidateAmounts = uniqueAmounts([
    ...(Array.isArray(raw.candidateAmounts) ? raw.candidateAmounts : []),
    amount,
    gst,
    grossTotal,
    taxableIncome,
    gstAmount,
    netPay,
    ...lineItems.map((item) => item.amount),
  ])
    .filter((n) => {
      // Drop calendar years that leak in from OCR'd dates.
      if (Number.isInteger(n) && n >= 1900 && n <= 2100) return false;
      return n > 0 && n < 1000000;
    })
    .sort((a, b) => b - a);

  if (!amount && candidateAmounts.length) {
    amount = netPay || grossTotal || candidateAmounts[0];
  } else if (!amount && lineItems.length) {
    amount = Math.max(...lineItems.map((i) => i.amount));
  }

  const isIncome = raw.documentType === "income";
  // Keep missing GST as null for income payslips so the UI does not read out $0.00.
  const resolvedGstAmount = gstAmount || (isIncome ? null : 0);

  return {
    ...raw,
    amount,
    gst: gst || null,
    grossTotal: grossTotal || amount || null,
    taxableIncome: taxableIncome || grossTotal || amount || null,
    gstAmount: resolvedGstAmount,
    netPay: netPay || null,
    entity: raw.entity || raw.vendor || raw.payer || "",
    documentKind: raw.documentKind || null,
    payPeriod: raw.payPeriod || "",
    summaryNotes: raw.summaryNotes || "",
    lineItems,
    candidateAmounts,
    rawText: raw.rawText || raw.rawTextPreview || "",
  };
}

function getDetectedTotals(ocrResult) {
  const ocr = normalizeOcrResult(ocrResult);
  if (!ocr) return [];

  const totals = [];
  const used = new Set();
  const isIncome = ocr.documentType === "income";

  const push = (label, amount, primary = false) => {
    const value = parseMoney(amount);
    if (!value) return;
    const key = `${label}:${value.toFixed(2)}`;
    if (used.has(key) && !primary) return;
    used.add(key);
    totals.push({ label, amount: value, primary: Boolean(primary) });
  };

  if (isIncome) {
    push("Gross total", ocr.grossTotal || ocr.amount, true);
    push("Taxable income", ocr.taxableIncome);
    push("GST", ocr.gstAmount || ocr.gst);
    push("Net pay", ocr.netPay);
  } else {
    push("Grand total", ocr.amount, true);
    push("GST", ocr.gst);
  }

  for (const item of ocr.lineItems || []) {
    push(item.description || "Line item", item.amount);
  }

  for (const amount of ocr.candidateAmounts || []) {
    push(`Detected $${amount.toFixed(2)}`, amount);
  }

  if (totals.length && !totals.some((t) => t.primary)) {
    totals[0].primary = true;
  }

  return totals;
}

function isOverallTotalLabel(label) {
  return /\b(grand\s*total|total\s*due|amount\s*due|balance\s*due|amount\s*payable|card\s*payment|total)\b/i.test(
    String(label || "")
  );
}

/**
 * Merge OCR totals with component breakdown for the scan-confirm UI.
 * Expenses: only one primary — overall/grand total label when present, else largest amount.
 * Income: keep multi-field primaries (gross first).
 */
function mergeDetectedTotals(ocrResult, components = [], purpose = "expense") {
  const out = [];
  const seen = new Set();
  const add = (label, amount, primary) => {
    const v = Number(amount);
    if (!(v > 0)) return;
    const key = v.toFixed(2);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ label, amount: v, primary: Boolean(primary) });
  };
  for (const c of components) {
    if (c.detected !== false) add(c.label, c.amount, false);
  }
  const hasBreakdown = components.length > 0;
  for (const t of getDetectedTotals(ocrResult)) {
    if (hasBreakdown && /^Detected \$/.test(t.label)) continue;
    add(t.label, t.amount, t.primary);
  }

  if (purpose === "income") {
    // Prefer an explicit gross/wages total as the primary readout (not PAYG/net/GST).
    const isGrossLabel = (label) =>
      /\b(gross|wages\s*\/\s*gross|ordinary\s*time|remittance\s*total|payment\s*total)\b/i.test(
        String(label || "")
      );
    const grossHits = out.filter((t) => isGrossLabel(t.label));
    const best =
      (grossHits.length
        ? grossHits.reduce((a, b) => (a.amount >= b.amount ? a : b))
        : null) ||
      out.find((t) => t.primary) ||
      (out.length ? out.reduce((a, b) => (a.amount >= b.amount ? a : b)) : null);
    for (const t of out) t.primary = false;
    if (best) {
      best.primary = true;
      out.sort((a, b) => Number(b.primary) - Number(a.primary) || b.amount - a.amount);
    }
    return out;
  }

  // Expense: only the overall total matters for approval — pick grand/total
  // label when present, otherwise the largest detected amount.
  if (!out.length) return out;
  const overall = out.filter((t) => isOverallTotalLabel(t.label));
  const best = (overall.length ? overall : out).reduce((a, b) =>
    a.amount >= b.amount ? a : b
  );
  for (const t of out) t.primary = false;
  best.primary = true;
  if (!isOverallTotalLabel(best.label)) best.label = "Total";
  // Put the approved total first; keep other amounts for reference only.
  out.sort((a, b) => Number(b.primary) - Number(a.primary) || b.amount - a.amount);
  return out;
}

function buildOcrPrompt(purpose = "expense") {
  if (purpose === "income") {
    return `You extract structured data from Australian payslips and remittance advices for truck drivers.
Return ONLY valid JSON with this shape:
{
  "documentType": "income",
  "documentKind": "payslip" | "remittance" | "other",
  "vendor": "employer or payer company name",
  "entity": "same as vendor / company",
  "vendorAbn": "11-digit ABN string or empty if not visible",
  "date": "YYYY-MM-DD or null",
  "payPeriod": "string pay period if shown",
  "amount": number or null,
  "grossTotal": number or null,
  "taxableIncome": number or null,
  "gst": number or null,
  "gstAmount": number or null,
  "netPay": number or null,
  "description": "string",
  "suggestedCategory": "other_work",
  "suggestedIncomeType": "one of: ${INCOME_TYPE_IDS.join(", ")}",
  "lineItems": [{"description":"", "amount": number}],
  "candidateAmounts": [number],
  "confidence": "high" | "medium" | "low",
  "summaryNotes": "one short sentence: entity + key totals",
  "notes": "any ATO-relevant notes"
}
CRITICAL:
- Prefer payslip/remittance fields: grossTotal, taxableIncome, gstAmount, netPay.
- Set amount to netPay when shown, otherwise grossTotal / remittance total.
- Put all distinct dollar amounts into candidateAmounts.
- suggestedIncomeType: salary_wages for payslips, remittance_owner for owner-driver remittances.`;
  }

  return `You extract structured data from Australian truck driver receipts and remittance slips.
Return ONLY valid JSON with this shape:
{
  "documentType": "expense" | "income" | "unknown",
  "documentKind": "payslip" | "remittance" | null,
  "vendor": "string",
  "entity": "employer/payer when income document",
  "vendorAbn": "11 digits only, or empty if not printed",
  "date": "YYYY-MM-DD invoice date, issue date, or receipt date. Never the due date.",
  "dueDate": "YYYY-MM-DD due date, payment due, or pay-by date, or null",
  "rawText": "verbatim header lines with line breaks: business, ABN label and the next two lines, invoice date, due date, total",
  "amount": number or null,
  "grossTotal": number or null,
  "taxableIncome": number or null,
  "gst": number or null,
  "gstAmount": number or null,
  "netPay": number or null,
  "payPeriod": "string",
  "description": "string",
  "suggestedCategory": "one of: ${CATEGORY_IDS.join(", ")}",
  "suggestedIncomeType": "one of: ${INCOME_TYPE_IDS.join(", ")} or null",
  "lineItems": [{"description":"", "amount": number}],
  "candidateAmounts": [number],
  "confidence": "high" | "medium" | "low",
  "summaryNotes": "short entity + totals line for income docs",
  "notes": "any ATO-relevant notes for a line haulage driver"
}
CRITICAL — dollar totals:
- Scan the whole receipt for every AUD money amount (with or without $).
- Put ALL distinct dollar amounts into candidateAmounts (e.g. [12.50, 3.86, 40.55]).
- Set amount to the final GRAND TOTAL / TOTAL / AMOUNT DUE / BALANCE (usually the largest payable total near the bottom).
- Set gst and gstAmount to the GST dollars printed on the slip. On a fully taxable receipt with no GST-free items, GST is one-eleventh of the GST-inclusive total (a $65.45 total is GST $5.95, not $5.85).
- date is the Invoice Date, Issue Date, or Tax Invoice Date (YYYY-MM-DD), or the receipt transaction date when there is no invoice date. NEVER put the Due Date, Payment Due, or Pay By date in date. When both are printed, date is the invoice/issue date and dueDate is the other date. If date and dueDate would be the same, you have read the due date twice — read the line under Invoice date again and put that day in date.
- vendorAbn is the 11-digit Australian Business Number. Look on the same line as ABN or A.B.N. AND on the next one or two lines when the label sits on its own line. Keep every digit. Spaces, dots and line breaks are not part of the number (72.418.200.119 and a following line "68 511 882 244" are both an ABN). Use "" only when no ABN is printed.
- rawText must quote those header lines, with the original line breaks, so the ABN and both dates can be checked.
- suggestedCategory must be one of the ids above. A business insurance premium is insurance_business.
- Never invent a vendor, date, amount or ABN. Use null or "" when it is not printed. If the date is not on the receipt, date is null. Never use today's date.
- The GST line is not the total. GST of $20 with a payable TOTAL of $220 means amount 220 and gst 20. GST of $5 with a TOTAL of $55 means amount 55 and gst 5.
- Read the photo upright. A phone may have stored it on its side.
- If the photo is too blurry, dark or faded to read the vendor, the total and the date, set amount null, date null, vendor "" and confidence "low". Do not guess a dollar amount.
- Include dieselLitres, fuelType, paymentMethod and receiptNumber when printed.
- fieldConfidence is an object of vendor, date, amount, abn, gst each "high", "medium" or "low".
- amount, gst, lineItems[].amount, and candidateAmounts must be plain numbers (e.g. 40.55), not strings.
Prefer truck-driver categories: fuel, meals_*, accommodation, repairs_maintenance, parking_tolls, clothing_protective, training_education.
For remittance/pay documents use income types like salary_wages, remittance_owner, allowance_taxable and fill grossTotal, taxableIncome, gstAmount.`;
}

function resolveImageDataUrl(imageBase64, mimeType = "image/jpeg") {
  if (imageBase64.startsWith("data:")) return imageBase64;
  return `data:${mimeType};base64,${imageBase64}`;
}

function mimeFromDataUrl(dataUrl) {
  const match = String(dataUrl).match(/^data:([^;]+);base64,/);
  return match ? match[1] : null;
}

function combineRawText(primary, local) {
  const localText = String((local && (local.rawText || local.rawTextPreview)) || "").trim();
  const primaryText = String((primary && (primary.rawText || primary.rawTextPreview)) || "").trim();
  if (!localText) return primaryText;
  if (!primaryText || localText.includes(primaryText)) return localText;
  if (primaryText.includes(localText)) return primaryText;
  return `${localText}\n${primaryText}`;
}

function preferVendorAbn(primary, local, rawText) {
  const pick = (value) => (isValidAbn(value) ? formatAbn(normaliseAbn(value)) : "");
  const fromPrimary = pick(primary && primary.vendorAbn);
  const fromLocal = pick(local && local.vendorAbn);
  const fromText = pick(guessAbn(rawText));
  if (fromPrimary && fromLocal && normaliseAbn(fromPrimary) !== normaliseAbn(fromLocal)) {
    if (fromText && normaliseAbn(fromText) === normaliseAbn(fromLocal)) return fromLocal;
    if (fromText && normaliseAbn(fromText) === normaliseAbn(fromPrimary)) return fromPrimary;
  }
  return fromPrimary || fromLocal || fromText || "";
}

function isoField(value) {
  if (!value) return "";
  const { toIsoAusDate } = require("./aus-date");
  return toIsoAusDate(value) || String(value).slice(0, 10);
}

function dueDatesFor(primary, rawText) {
  const { extractLabeledDueDates } = require("./aus-date");
  const found = extractLabeledDueDates(rawText);
  const visionDue = isoField(primary && (primary.dueDate || primary.due_date));
  if (visionDue && !found.includes(visionDue)) found.push(visionDue);
  return found;
}

/**
 * Vision often returns the due date in `date` and no transcript. A labelled
 * invoice day in the combined text wins. A day that is itself a due date does not.
 */
function chooseMergedDate(primary, local, rawText) {
  const { resolveDocumentDate, extractLabeledInvoiceDate } = require("./aus-date");
  const purpose = (primary && primary.documentType) === "income" ? "income" : "expense";
  const invoice = extractLabeledInvoiceDate(rawText);
  const dues = dueDatesFor(primary, rawText);
  const vision = isoField(primary && primary.date);
  const localDate = isoField(local && local.date);
  if (invoice && !dues.includes(invoice)) return invoice;
  if (localDate && vision && dues.includes(vision) && localDate !== vision && !dues.includes(localDate)) {
    return localDate;
  }
  const resolved = resolveDocumentDate({
    ocrDate: (vision && !dues.includes(vision) ? vision : null) || localDate || null,
    rawText,
    purpose,
  });
  if (resolved && !dues.includes(resolved)) return resolved;
  if (localDate && !dues.includes(localDate)) return localDate;
  if (invoice) return invoice;
  return resolved || localDate || vision || null;
}

/**
 * Use the transcript Vision was asked to return. A due date sitting in `date`,
 * or a blank ABN, is replaced when that transcript actually contains the
 * invoice day and a checksummed ABN.
 */
function absorbVisionTranscript(cloud) {
  if (!cloud || typeof cloud !== "object") return cloud;
  if (cloud.due_date && !cloud.dueDate) cloud.dueDate = cloud.due_date;
  cloud.date = isoField(cloud.date) || cloud.date || null;
  cloud.dueDate = isoField(cloud.dueDate) || null;
  const text = String(cloud.rawText || cloud.rawTextPreview || "");
  if (!text.trim()) return cloud;
  const { extractLabeledInvoiceDate } = require("./aus-date");
  const invoice = extractLabeledInvoiceDate(text);
  const dues = dueDatesFor(cloud, text);
  const date = isoField(cloud.date);
  if (invoice && !dues.includes(invoice) && (!date || dues.includes(date))) cloud.date = invoice;
  if (!isValidAbn(cloud.vendorAbn)) {
    const abn = guessAbn(text);
    if (abn) cloud.vendorAbn = abn;
  }
  return cloud;
}

/** Blank ABN, or a date that is the due date, still needs the other reader. */
function invoiceReadUncertain(result) {
  if (!result) return true;
  const text = `${result.rawText || ""}\n${result.description || ""}\n${result.notes || ""}`;
  const date = isoField(result.date);
  const dues = dueDatesFor(result, text);
  const invoice = require("./aus-date").extractLabeledInvoiceDate(text);
  if (!isValidAbn(result.vendorAbn)) return true;
  if (date && dues.includes(date)) return true;
  if (/\b(?:due\s*date|payment\s*due|pay\s*by|total\s*due)\b/i.test(text) && !invoice) return true;
  return false;
}

function gstGap(amount, gst) {
  const total = Number(amount);
  const tax = Number(gst);
  if (!(total > 0) || !(tax > 0)) return Infinity;
  return Math.abs(total / 11 - tax);
}

function gstAgrees(amount, gst) {
  return gstGap(amount, gst) <= 0.03;
}

function vendorIsUsable(value) {
  const name = String(value || "").trim();
  if (!name) return false;
  try {
    const { isGarbageVendorName, isWeakVendor } = require("./ocr-keywords");
    if (isGarbageVendorName(name) || isWeakVendor(name)) return false;
  } catch {
    /* keep a non-empty name */
  }
  return true;
}

/** Vision's shop name wins when it read one. A blank Vision name keeps the local one. */
function chooseMergedVendor(primary, local) {
  if (vendorIsUsable(primary && primary.vendor)) return String(primary.vendor).trim();
  if (vendorIsUsable(local && local.vendor)) return String(local.vendor).trim();
  return "";
}

/**
 * A local total that matches the GST beats a Vision total that does not.
 * $22.60 against GST $2.00 loses to $22.00.
 */
function chooseMergedAmount(primary, local, gstRead) {
  const cloud = parseMoney(primary && primary.amount);
  const localAmt = parseMoney(local && local.amount);
  const gst = parseMoney(gstRead) || parseMoney(local && (local.gst || local.gstAmount));
  const localGap = gstGap(localAmt, gst);
  const cloudGap = gstGap(cloud, gst);
  if (localGap <= 0.03 && cloudGap > 0.03) return localAmt;
  if (cloudGap <= 0.03 && localGap > 0.03) return cloud;
  if (localAmt && localGap + 0.02 < cloudGap) return localAmt;
  return cloud || localAmt;
}

function abnFragmentToken(token, abnDigits) {
  const digits = String(token || "").replace(/\D/g, "");
  const abn = String(abnDigits || "").replace(/\D/g, "");
  return Boolean(abn) && digits.length >= 3 && digits.length < 11 && abn.includes(digits);
}

/** Never keep a receipt number that is just a slice of the ABN (667 from 57 667 788 900). */
function chooseReceiptNumber(primary, local, rawText) {
  const abn = String(
    (primary && primary.vendorAbn) || (local && local.vendorAbn) || guessAbn(rawText) || ""
  ).replace(/\D/g, "");
  const printed = guessPrintedExtras(rawText || "");
  const candidates = [primary && primary.receiptNumber, local && local.receiptNumber, printed && printed.receiptNumber];
  for (const value of candidates) {
    const token = String(value || "").trim();
    if (!token || abnFragmentToken(token, abn)) continue;
    return /[A-Za-z]/.test(token) ? token.toUpperCase() : token;
  }
  return "";
}

/**
 * Local OCR left a gap Vision can fill: missing shop, date or total, a total
 * that disagrees with the GST, or a low-confidence read that still has a total.
 * A near-illegible frame with no total stays a retake and is not sent to Vision.
 */
function needsVisionFallback(local) {
  if (!local) return true;
  if (local.reshoot && !(Number(local.amount) > 0)) return false;
  if (!(Number(local.amount) > 0) || local.amountNeedsCheck) return true;
  if (!local.vendor || local.vendorNeedsInput) return true;
  if (!local.date || local.dateNeedsInput) return true;
  const gst = Number(local.gst || local.gstAmount);
  if (gst > 0 && !gstAgrees(local.amount, gst)) return true;
  if (local.lowConfidence === true || String(local.confidence || "").toLowerCase() === "low") return true;
  return false;
}

function readNeedsAnotherLook(local) {
  if (!local) return true;
  if (local.reshoot) return true;
  if (!(Number(local.amount) > 0) || local.amountNeedsCheck) return true;
  if (!local.vendor || local.vendorNeedsInput) return true;
  if (!local.date || local.dateNeedsInput) return true;
  const gst = Number(local.gst || local.gstAmount);
  if (gst > 0 && Number(local.amount) > 0 && !gstAgrees(local.amount, gst)) return true;
  return false;
}

function preferClearerRead(current, extra) {
  if (!extra) return current;
  if (!current) return extra;
  if (current.reshoot && Number(extra.amount) > 0 && !extra.reshoot) return extra;
  const out = { ...current };
  if ((!out.vendor || out.vendorNeedsInput) && extra.vendor && !extra.vendorNeedsInput) {
    out.vendor = extra.vendor;
    out.vendorNeedsInput = false;
    out.entity = extra.entity || extra.vendor;
  }
  if ((!out.date || out.dateNeedsInput) && extra.date) {
    out.date = extra.date;
    out.dateNeedsInput = false;
  }
  if (!(Number(out.amount) > 0) && Number(extra.amount) > 0) {
    out.amount = extra.amount;
    out.gst = extra.gst;
    out.gstAmount = extra.gstAmount;
    out.candidateAmounts = extra.candidateAmounts;
    out.lineItems = extra.lineItems;
    out.reshoot = false;
    out.confidence = extra.confidence || out.confidence;
    out.lowConfidence = extra.lowConfidence;
    out.notes = extra.notes;
    out.ocrSource = extra.ocrSource || out.ocrSource;
  } else if (gstAgrees(extra.amount, extra.gst || extra.gstAmount) && !gstAgrees(out.amount, out.gst || out.gstAmount)) {
    out.amount = extra.amount;
    out.gst = extra.gst;
    out.gstAmount = extra.gstAmount;
  }
  if (!out.vendorAbn && extra.vendorAbn) out.vendorAbn = extra.vendorAbn;
  if (!out.receiptNumber && extra.receiptNumber) out.receiptNumber = extra.receiptNumber;
  if (!out.dieselLitres && extra.dieselLitres) out.dieselLitres = extra.dieselLitres;
  if (!out.fuelType && extra.fuelType) out.fuelType = extra.fuelType;
  if (extra.rawText && !String(out.rawText || "").includes(String(extra.rawText).slice(0, 40))) {
    out.rawText = `${out.rawText || ""}\n${extra.rawText}`.slice(0, 12000);
  }
  return out;
}

function mergeOcrResults(primary, local) {
  if (!local) return normalizeOcrResult(primary);
  if (!primary) return normalizeOcrResult(local);

  const rawText = combineRawText(primary, local);
  const { reconcileFullyTaxableGst } = require("./income-invoice");
  const { canonicalCategoryId } = require("./official-categories");
  const gstRead = parseMoney(primary.gst) || parseMoney(primary.gstAmount) || parseMoney(local.gst) || parseMoney(local.gstAmount);
  const amount = chooseMergedAmount(primary, local, gstRead);
  const gstText = `${rawText}\n${primary.description || ""}\n${local.description || ""}`;
  const gst = reconcileFullyTaxableGst({
    total: amount,
    gst: gstRead,
    text: gstText,
    gstRegistered:
      primary.gstRegistered === true ||
      local.gstRegistered === true ||
      undefined,
  });
  const primaryCategory = canonicalCategoryId(primary.suggestedCategory);
  const localCategory = canonicalCategoryId(local.suggestedCategory);

  const merged = {
    ...primary,
    rawText,
    vendor: chooseMergedVendor(primary, local),
    receiptNumber: chooseReceiptNumber(primary, local, rawText),
    entity: primary.entity || local.entity || primary.vendor || local.vendor || "",
    vendorAbn: preferVendorAbn(primary, local, rawText),
    date: chooseMergedDate(primary, local, rawText),
    dueDate: primary.dueDate || local.dueDate || null,
    amount: chooseMergedAmount(primary, local, gstRead),
    gst: gst == null ? parseMoney(primary.gst) || parseMoney(local.gst) : gst,
    grossTotal: parseMoney(primary.grossTotal) || parseMoney(local.grossTotal),
    taxableIncome: parseMoney(primary.taxableIncome) || parseMoney(local.taxableIncome),
    gstAmount: gst == null ? parseMoney(primary.gstAmount) || parseMoney(local.gstAmount) : gst,
    netPay: parseMoney(primary.netPay) || parseMoney(local.netPay),
    payPeriod: primary.payPeriod || local.payPeriod || "",
    documentKind: primary.documentKind || local.documentKind || null,
    documentType: primary.documentType || local.documentType,
    summaryNotes: primary.summaryNotes || local.summaryNotes || "",
    description: primary.description || local.description || "",
    suggestedCategory:
      (primaryCategory && primaryCategory !== "other_work" ? primaryCategory : null) ||
      localCategory ||
      primaryCategory ||
      "other_work",
    suggestedIncomeType: primary.suggestedIncomeType || local.suggestedIncomeType || null,
    lineItems: [...(primary.lineItems || []), ...(local.lineItems || [])],
    candidateAmounts: uniqueAmounts([
      ...(primary.candidateAmounts || []),
      ...(local.candidateAmounts || []),
      primary.amount,
      local.amount,
      primary.grossTotal,
      local.grossTotal,
    ]),
    confidence: primary.amount ? primary.confidence : local.confidence || primary.confidence,
    ocrSource:
      (primary.ocrSource === "openai" || primary.ocrSource === "openai+tesseract") &&
      local.ocrSource === "tesseract"
        ? "openai+tesseract"
        : local.ocrSource || primary.ocrSource,
    notes: primary.amount
      ? primary.notes
      : local.notes || primary.notes,
    ocrError: primary.amount ? primary.ocrError : primary.ocrError || local.ocrError,
  };

  return normalizeOcrResult(merged);
}

async function runLocalTotals(imageBase64, mimeType, purpose = "expense", signal, extra = {}) {
  try {
    return await extractTotalsWithTesseract(imageBase64, mimeType, {
      purpose,
      signal,
      fast: Boolean(extra && extra.fast),
    });
  } catch (err) {
    if (err && err.name === "AbortError") throw err;
    console.error("Local receipt OCR error:", err.message);
    return { ocrSource: "tesseract", ocrError: err.message || "Tesseract failed", amount: null, rawText: "" };
  }
}

/**
 * One fast pass over the top of the original upload. The browser's contrast
 * JPEG is a different picture and can drop the invoice date or the ABN line.
 */
async function readCleanHeader(imageBase64, mimeType, purpose, signal) {
  let image = imageBase64;
  let mime = mimeType || "image/jpeg";
  try {
    const sharp = require("sharp");
    const { dataUrlToBuffer } = require("./local-receipt-ocr");
    const buffer = dataUrlToBuffer(imageBase64);
    if (buffer && buffer.length >= 200) {
      const base = sharp(buffer, { failOn: "none" }).rotate();
      const meta = await base.clone().metadata();
      const width = meta.width || 0;
      const height = meta.height || 0;
      if (width > 80 && height > 220) {
        const cropped = await base
          .clone()
          .extract({
            left: 0,
            top: 0,
            width,
            height: Math.max(140, Math.round(height * 0.48)),
          })
          .greyscale()
          .normalise()
          .png()
          .toBuffer();
        image = `data:image/png;base64,${cropped.toString("base64")}`;
        mime = "image/png";
      }
    }
  } catch {
    /* read the full frame */
  }
  return runLocalTotals(image, mime, purpose, signal, { fast: true });
}

const UNREADABLE = "Couldn't read this receipt, try again or enter manually";

function localIsUseful(local) {
  if (!local) return false;
  if (local.ocrError && !String(local.rawText || "").trim()) return false;
  return Boolean(
    local.amount ||
      (local.candidateAmounts && local.candidateAmounts.length) ||
      local.vendor ||
      local.date ||
      local.vendorAbn ||
      (local.rawText && String(local.rawText).replace(/\s/g, "").length > 8)
  );
}

function unreadableResult(purpose, detail) {
  return normalizeOcrResult({
    documentType: purpose === "income" ? "income" : "expense",
    vendor: "",
    date: null,
    amount: null,
    gst: null,
    description: "",
    suggestedCategory: "other_work",
    suggestedIncomeType: null,
    documentKind: null,
    lineItems: [],
    candidateAmounts: [],
    confidence: "low",
    fieldConfidence: { vendor: "low", date: "low", amount: "low", abn: "low", gst: "low" },
    ocrSource: "unreadable",
    notes: UNREADABLE,
    ocrError: detail || UNREADABLE,
  });
}

function inferDocumentKind(result, purpose) {
  const text = `${result.rawText || ""} ${result.description || ""} ${result.notes || ""}`;
  if (/credit\s*note/i.test(text) || Number(result.amount) < 0) return "credit_note";
  if (/tax\s*invoice|\binvoice\b/i.test(text) && !/\bpayslip\b/i.test(text)) {
    try {
      const { supplierCannotIssueTaxInvoice } = require("./income-invoice");
      if (purpose !== "income" && supplierCannotIssueTaxInvoice(text, result.gstRegistered)) {
        return "invoice";
      }
    } catch {
      /* keep the tax-invoice label when the GST check cannot load */
    }
    const gst = Number(result.gstAmount ?? result.gst);
    const taxInvoiceWording = /\btax\s*invoice\b/i.test(text);
    const gstCharged = gst > 0 || result.gstRegistered === true || /\bgst\s*registered\b/i.test(text);
    if (purpose !== "income" && !taxInvoiceWording && !gstCharged) return "invoice";
    return "tax_invoice";
  }
  if (purpose === "income") {
    if (/remittance/i.test(text)) return "remittance";
    if (/payslip|pay\s*advice/i.test(text)) return "payslip";
    return result.documentKind || null;
  }
  return result.documentKind && result.documentKind !== "payslip" ? result.documentKind : "expense_receipt";
}

function incomeTypeForDocument(result, product) {
  const kind = result.documentKind;
  const text = `${result.rawText || ""} ${result.description || ""}`;
  const invoice =
    kind === "tax_invoice" ||
    kind === "invoice" ||
    (/(\btax\s*invoice\b|\binvoice\b)/i.test(text) && !/\b(diesel|unleaded|payslip)\b/i.test(text));
  if (result.suggestedIncomeType && result.suggestedIncomeType !== "salary_wages") {
    return result.suggestedIncomeType;
  }
  if (invoice || kind === "remittance") {
    return product === "suite" ? "business_income" : "remittance_owner";
  }
  if (kind === "payslip" || /payslip|pay\s*slip|payment\s*advice|gross\s*pay|\bpayg\b/i.test(text)) {
    return "salary_wages";
  }
  if (kind == null) {
    return product === "suite" ? "business_income" : "remittance_owner";
  }
  return result.suggestedIncomeType || (product === "suite" ? "business_income" : "remittance_owner");
}

function keepLabeledAbn(result) {
  const digits = String((result && result.vendorAbn) || "").replace(/\D/g, "");
  if (digits.length !== 11) return false;
  const text = `${result.rawText || ""} ${result.description || ""}`.replace(
    /A\s*\.\s*B\s*\.\s*N/gi,
    "ABN"
  );
  const flex = digits.split("").join("[\\s.\\-]*");
  return new RegExp(`\\bABN\\b[^\\d]{0,24}${flex}`, "i").test(text);
}

function withFieldConfidence(result) {
  if (!result) return result;
  const level = (value, high) => {
    if (value == null || value === "") return "low";
    return high ? "high" : "medium";
  };
  const abnOk = isValidAbn(result.vendorAbn || "");
  const labeledAbn = keepLabeledAbn(result);
  result.fieldConfidence = {
    vendor: level(result.vendor, result.ocrSource === "openai" || result.ocrSource === "openai+tesseract"),
    date: level(result.date, true),
    amount: level(result.amount, result.confidence === "high"),
    abn: abnOk ? "high" : result.vendorAbn ? "low" : "low",
    gst: result.gstFree ? "high" : level(result.gstAmount ?? result.gst, true),
  };
  if (result.vendorAbn && !abnOk && !labeledAbn) result.vendorAbn = "";
  else if (abnOk) result.vendorAbn = formatAbn(normaliseAbn(result.vendorAbn));
  result.documentKind = inferDocumentKind(result, result.documentType === "income" ? "income" : "expense");
  const text = `${result.rawText || ""} ${result.description || ""}`;
  const blob = `${result.rawText || ""} ${result.description || ""}`;
  const supplierExpense =
    /\b(parts?|insurance|diesel|unleaded|meal|tyre|rego|premium|workshop)\b/i.test(blob);
  const customerInvoice =
    !supplierExpense &&
    (/\b(bill\s*to|sold\s*to)\b/i.test(blob) && /\bfrom\s*:/i.test(blob));
  if (result.documentType !== "income" && result.documentKind === "tax_invoice" && customerInvoice) {
    result.offerAsIncome = true;
    result.notes = `${result.notes || ""} This looks like an invoice. Save it as income instead of an expense.`.trim();
  } else if (result.documentType !== "income") {
    result.offerAsIncome = false;
    result.notes = String(result.notes || "")
      .replace(/This looks like an invoice\..*$/i, "")
      .trim();
  }
  if (/credit\s*note/i.test(text)) result.documentKind = "credit_note";
  if (result.documentType !== "income") {
    try {
      const { supplierCannotIssueTaxInvoice } = require("./income-invoice");
      if (
        result.documentKind === "tax_invoice" &&
        supplierCannotIssueTaxInvoice(text, result.gstRegistered)
      ) {
        result.documentKind = "invoice";
      }
    } catch {
      /* keep the inferred kind */
    }
  }
  return result;
}

function forceIncomeResult(result, purpose, product) {
  if (purpose !== "income" || !result) return withFieldConfidence(normalizeOcrResult(result));
  const kind = inferDocumentKind(result, "income") || result.documentKind || null;
  const normalized = normalizeOcrResult({
    ...result,
    documentType: "income",
    documentKind: kind,
    entity: result.issuer || result.entity || result.vendor || "",
    payer:
      (kind === "tax_invoice" || kind === "invoice") && result.billTo
        ? result.billTo
        : result.payer || result.issuer || result.entity || result.vendor || "",
    vendor: result.issuer || result.vendor || result.entity || "",
    suggestedIncomeType: incomeTypeForDocument({ ...result, documentKind: kind }, product),
  });
  if (!normalized.summaryNotes) {
    normalized.summaryNotes = [
      normalized.entity ? `Entity: ${normalized.entity}` : null,
      normalized.grossTotal != null ? `Gross: $${Number(normalized.grossTotal).toFixed(2)}` : null,
      normalized.taxableIncome != null
        ? `Taxable: $${Number(normalized.taxableIncome).toFixed(2)}`
        : null,
      normalized.gstAmount ? `GST: $${Number(normalized.gstAmount).toFixed(2)}` : null,
    ]
      .filter(Boolean)
      .join(" · ");
  }
  return withFieldConfidence(normalized);
}

async function extractReceiptData(
  openai,
  imageBase64,
  mimeType = "image/jpeg",
  filename = "",
  options = {}
) {
  const purpose = options.purpose === "income" ? "income" : "expense";
  const isPdf =
    mimeType === "application/pdf" || /\.pdf$/i.test(filename || "");

  if (isPdf) {
    if (purpose === "income") {
      const pdfResult = await extractIncomeFromPdf(imageBase64, options);
      return forceIncomeResult(pdfResult, purpose, options.product);
    }
    // Expense / tax-invoice PDFs: pull totals from the text layer when present.
    try {
      const text = await extractPdfText(imageBase64);
      if (text && text.trim()) {
        const summary = buildExpenseSummaryFromText(text);
        return withFieldConfidence(normalizeOcrResult({
          ...summary,
          rawText: text.slice(0, 12000),
          ocrSource: "pdf-text",
          notes: summary.amount
            ? `PDF invoice/receipt scanned. ${summary.notes}`
            : "PDF saved but no dollar total found in text. Enter the total, then confirm.",
        }));
      }
    } catch (err) {
      console.warn("Expense PDF text extract failed:", err.message);
    }
    return normalizeOcrResult({
      documentType: "expense",
      vendor: "",
      date: null,
      amount: null,
      description: "",
      suggestedCategory: "other_work",
      confidence: "low",
      ocrSource: "pdf",
      notes: "PDF saved but no readable text. Enter the dollar total from the document, then confirm.",
    });
  }

  // Always run local OCR for PNG/JPG so dollar totals still appear if cloud OCR fails.
  const localPromise = runLocalTotals(
    options.tesseractImage || imageBase64,
    options.tesseractMime || mimeType,
    purpose,
    options.signal
  );

  async function settleLocal() {
    let local = await localPromise;
    let rereadOriginal = false;
    if (!localIsUseful(local) && options.tesseractImage && imageBase64 !== options.tesseractImage) {
      rereadOriginal = true;
      try {
        const again = await runLocalTotals(imageBase64, mimeType, purpose, options.signal);
        if (localIsUseful(again) || (again && again.ocrError && !(local && local.ocrError))) local = again;
      } catch (err) {
        if (err && err.name === "AbortError") throw err;
      }
    }
    return { local, rereadOriginal };
  }

  async function preparedLocal() {
    const settled = await settleLocal();
    let local = settled.local;
    const original = imageBase64;
    const sawOther = Boolean(options.tesseractImage && original && options.tesseractImage !== original);
    // A blurry phone photo used to OCR the contrast copy, then the original,
    // then the original again. One original pass is enough; a second full
    // grind is what pushed a dim capture into the client timeout.
    const { scanNeedsReshoot } = require("./scan-quality");
    const hopeless = Boolean(local && (local.reshoot || scanNeedsReshoot(local)));
    // A heavy-fade photo that is already nonsense should not pay for another
    // original pass or a header crop. Readable receipts still get the extra look.
    if (!hopeless && sawOther && !settled.rereadOriginal && readNeedsAnotherLook(local)) {
      try {
        const again = await runLocalTotals(original, mimeType, purpose, options.signal, { fast: true });
        local = preferClearerRead(local, again);
      } catch (err) {
        if (err && err.name === "AbortError") throw err;
      }
    }
    if (!hopeless && readNeedsAnotherLook(local)) {
      try {
        local = await enrichWeakHeader(local, original);
      } catch (err) {
        if (err && err.name === "AbortError") throw err;
      }
    }
    return local;
  }

  const dataUrl = resolveImageDataUrl(imageBase64, mimeType);
  const visionMode = options.visionMode || (openai ? "primary" : "off");

  async function requestVision() {
    let cloudTimer = null;
    try {
      const cloudAbort = new AbortController();
      cloudTimer = setTimeout(() => cloudAbort.abort(), 18000);
      if (options.signal) {
        if (options.signal.aborted) cloudAbort.abort();
        else options.signal.addEventListener("abort", () => cloudAbort.abort(), { once: true });
      }
      const response = await openai.chat.completions.create(
        {
          model: "gpt-4o-mini",
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: buildOcrPrompt(purpose) },
                {
                  type: "image_url",
                  image_url: { url: dataUrl, detail: "high" },
                },
              ],
            },
          ],
          max_tokens: 1200,
          temperature: 0.1,
          response_format: { type: "json_object" },
        },
        { signal: cloudAbort.signal }
      );
      const text = response.choices[0]?.message?.content?.trim() || "{}";
      const jsonMatch = text.match(/\{[\s\S]*\}/);
      if (!jsonMatch) {
        throw new Error("Could not parse receipt data from OCR response.");
      }
      clearTimeout(cloudTimer);
      return {
        cloudResult: absorbVisionTranscript(
          normalizeOcrResult({ ...JSON.parse(jsonMatch[0]), ocrSource: "openai" })
        ),
        cloudError: null,
      };
    } catch (err) {
      clearTimeout(cloudTimer);
      if (options.signal && options.signal.aborted) throw err;
      const cloudError =
        err.status === 429 || /quota/i.test(String(err.message || ""))
          ? "OpenAI quota exceeded"
          : /timeout|aborted|abort/i.test(String(err.message || err.name || ""))
            ? "OCR timed out"
            : err.message || "OCR service unavailable";
      console.warn("Cloud receipt OCR failed:", cloudError);
      return { cloudResult: null, cloudError };
    }
  }

  // Pro+ starts Vision with the local read. Everyone else with a key waits
  // until the local read is missing a shop, a date, a total, or disagrees
  // with the GST. A photo that is already a retake is not sent.
  const visionPromise = openai && visionMode === "primary" ? requestVision() : null;
  const local = await preparedLocal();
  const vision =
    visionPromise || (openai && visionMode === "fallback" && needsVisionFallback(local) ? requestVision() : null);

  if (!vision) {
    if (localIsUseful(local)) return forceIncomeResult(local, purpose, options.product);
    return unreadableResult(purpose, (local && local.ocrError) || "No totals detected");
  }

  const { cloudResult, cloudError } = await vision;

  if (cloudResult) {
    let merged = mergeOcrResults(cloudResult, local);
    const sawDifferentLocalImage = Boolean(
      options.tesseractImage && imageBase64 && options.tesseractImage !== imageBase64
    );
    const localText = String((local && (local.rawText || local.rawTextPreview)) || "").trim();
    if (invoiceReadUncertain(merged) && (sawDifferentLocalImage || !localText)) {
      try {
        const again = await readCleanHeader(imageBase64, mimeType, purpose, options.signal);
        if (again && (again.rawText || again.date || again.vendorAbn)) {
          merged = mergeOcrResults(cloudResult, again);
        }
      } catch (err) {
        if (err && err.name === "AbortError") throw err;
      }
    }
    if (!merged.amount && local?.amount) {
      merged.amount = local.amount;
      merged.candidateAmounts = uniqueAmounts([
        ...(merged.candidateAmounts || []),
        ...(local.candidateAmounts || []),
      ]);
      merged.notes = local.notes;
      merged.ocrSource = "openai+tesseract";
    }
    return forceIncomeResult(merged, purpose, options.product);
  }

  if (localIsUseful(local)) {
    return forceIncomeResult(
      {
        ...local,
        ocrError: cloudError || undefined,
        notes: cloudError
          ? `Cloud scan unavailable (${cloudError}). ${local.notes || "Confirm the local total below."}`
          : local.notes,
      },
      purpose,
      options.product
    );
  }

  return unreadableResult(purpose, (local && local.ocrError) || cloudError || "No totals detected");
}

function mockOcrResult() {
  return {
    documentType: "expense",
    vendor: "Sample Roadhouse",
    date: require("./au-local-date").auLocalIsoDate(),
    amount: 42.5,
    gst: 3.86,
    description: "Driver meal – dinner",
    suggestedCategory: "meals_dinner",
    suggestedIncomeType: null,
    lineItems: [{ description: "Meal", amount: 42.5 }],
    candidateAmounts: [42.5, 3.86],
    confidence: "low",
    notes: "Demo OCR — configure OPENAI_API_KEY for live receipt scanning.",
  };
}

module.exports = {
  extractReceiptData,
  mockOcrResult,
  getDetectedTotals,
  mergeDetectedTotals,
  mergeOcrResults,
  isOverallTotalLabel,
  parseMoney,
  normalizeOcrResult,
  incomeTypeForDocument,
  forceIncomeResult,
  needsVisionFallback,
};
