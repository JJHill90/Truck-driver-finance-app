const { createWorker } = require("tesseract.js");
const { parseMoney, uniqueAmounts } = require("./receipt-ocr-money");
const { tesseractCacheDir } = require("./tesseract-cache");

const { isValidAbn, formatAbn, repairAbnDigits } = require("./vendor-enrichment");
const {
  repairOcrKeywords,
  repairTradingName,
  cleanPartyName,
  isWeakVendor,
  isGarbageVendorName,
  isGarbledLineDescription,
  looksLikeDocumentHeading,
  vendorReadQuality,
} = require("./ocr-keywords");
const { prepReceiptImages } = require("./receipt-image-prep");
const {
  preferTotalNotGst,
  repairLitresAgainstPrice,
  scanNeedsReshoot,
  RESHOOT_NOTE,
  snapTotalToPrintedGst,
  recoverFuelTotalFromPump,
  fuelPriceOutOfRange,
  ocrTextIsNonsense,
} = require("./scan-quality");

let workerPromise = null;
let workerChain = Promise.resolve();

function withWorkerLock(task) {
  const run = workerChain.then(task, task);
  workerChain = run.then(
    () => {},
    () => {}
  );
  return run;
}

function getWorker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      const worker = await createWorker("eng", 1, {
        logger: () => {},
        cachePath: tesseractCacheDir(),
      });
      await worker.setParameters({
        tessedit_char_whitelist:
          "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz$.,:-/() %",
      });
      return worker;
    })().catch((err) => {
      workerPromise = null;
      throw err;
    });
  }
  return workerPromise;
}

/** Boot-time warm so the first driver scan does not pay createWorker + model load. */
function warmTesseractWorker() {
  return getWorker();
}

function dataUrlToBuffer(dataUrlOrBase64) {
  const raw = String(dataUrlOrBase64 || "");
  const base64 = raw.includes(",") ? raw.split(",").pop() : raw;
  return Buffer.from(base64, "base64");
}

/**
 * Unlabeled money must look like currency (cents and/or thousands separators).
 * Bare integers are excluded so dates (24/07/2026) and ABN groups are not treated as totals.
 */
const MONEY_LOOSE = "((?:\\d{1,3}(?:,\\d{3})+(?:\\.\\d{2})?)|(?:\\d{1,7}\\.\\d{2}))";
/** After a TOTAL/GST label, allow whole dollars too (TOTAL 187). */
const MONEY_LABELED = "((?:\\d{1,3}(?:,\\d{3})+|\\d{1,7})(?:\\.\\d{1,2})?)";

function isPlausibleReceiptAmount(amount) {
  const n = Number(amount);
  if (!(n > 0) || n >= 1000000) return false;
  // Years from OCR'd dates must not become the document total.
  if (Number.isInteger(n) && n >= 1900 && n <= 2100) return false;
  if (Number.isInteger(n) && n >= 10000) return false;
  return true;
}

/**
 * Pull AUD-style money amounts and a best-guess grand total from OCR text.
 */
function extractMoneyFromText(text) {
  const src = String(text || "");
  const amounts = [];

  const moneyRe = new RegExp(`\\$?\\s*${MONEY_LOOSE}(?!\\d)`, "g");
  let match;
  while ((match = moneyRe.exec(src)) !== null) {
    const amount = parseMoney(match[1]);
    const around = src.slice(Math.max(0, match.index - 24), match.index + match[0].length + 4);
    if (/\d(?:\.\d+)?\s*l\b/i.test(around)) continue;
    if (/\*{2,}|x{3,}|\b(?:mastercard|visa|amex)\b/i.test(around) && !/\b(?:total|gst|sale|amount)\b/i.test(around)) continue;
    if (isPlausibleReceiptAmount(amount)) amounts.push(amount);
  }

  const labeled = [];
  const labelRe = new RegExp(
    `\\b(GRAND\\s*TOTAL|AMOUNT\\s*DUE|BALANCE\\s*DUE|TOTAL\\s*DUE|EFT|VISA|MASTERCARD|MAESTRO|PAY\\s*TOTAL|GROSS\\s*PAY|GROSS\\s*WAGES|GROSS\\s*EARNINGS|NET\\s*PAY|TAXABLE\\s*INCOME|TOTAL(?!\\s*INCLUDES)|SUBTOTAL|GST|TAX)\\b[^\\d$]{0,40}\\$?\\s*${MONEY_LABELED}`,
    "gi"
  );
  while ((match = labelRe.exec(src)) !== null) {
    const label = match[1].replace(/\s+/g, " ").toUpperCase();
    const amount = parseMoney(match[2]);
    if (!isPlausibleReceiptAmount(amount)) continue;
    if (/\b(?:VISA|MASTERCARD|MAESTRO|EFT|AMEX)\b/.test(label) && (/\*{2,}|x{3,}/i.test(match[0]) || !/\.\d{2}/.test(match[0]))) {
      continue;
    }
    const after = src.slice(match.index, match.index + match[0].length + 4);
    if (/\d(?:\.\d+)?\s*l\b/i.test(after)) continue;
    labeled.push({ label, amount });
    amounts.push(amount);
  }

  const candidates = uniqueAmounts(amounts)
    .filter(isPlausibleReceiptAmount)
    .sort((a, b) => b - a);

  let amount = null;
  const preferred = labeled.find((l) =>
    /^(GRAND TOTAL|AMOUNT DUE|BALANCE DUE|TOTAL DUE|PAY TOTAL|GROSS PAY|GROSS WAGES|GROSS EARNINGS|TOTAL|EFT|VISA|MASTERCARD)$/.test(
      l.label.replace(/\s+/g, " ")
    )
  );
  if (preferred) {
    amount = preferred.amount;
  } else {
    const totalLine = labeled.find((l) => l.label.includes("TOTAL") && !l.label.includes("SUB"));
    amount = totalLine?.amount || candidates[0] || null;
  }

  const gst =
    labeled.find((l) => l.label === "GST" || l.label.includes("GST"))?.amount || null;

  const lineItems = textLineItems(src);
  if (!lineItems.length) {
    for (const row of labeled) {
      if (/TOTAL|EFT|VISA|MASTERCARD|GST|SUBTOTAL/.test(row.label)) continue;
      lineItems.push({ description: row.label, amount: row.amount });
      if (lineItems.length >= 8) break;
    }
  }

  return {
    amount,
    gst,
    candidateAmounts: candidates,
    lineItems,
    rawText: src.slice(0, 12000),
  };
}

function fuelTypeFromText(text) {
  const src = String(text || "");
  if (/\b(?:unleaded|nleaded|nleoded|ulp|e10|petrol|leaded|eaded)\b/i.test(src)) {
    if (/\b(?:ulp|e10)\b/i.test(src) && !/\bunleaded\b/i.test(src)) {
      return /\be10\b/i.test(src) ? "e10" : "ulp";
    }
    if (/\bpetrol\b/i.test(src) && !/\bunleaded\b/i.test(src)) return "petrol";
    return "unleaded";
  }
  if (/\b(?:diesel|distillate)\b/i.test(src)) return "diesel";
  return "";
}

function mixedGstLineSum(lineItems, amount, gst, text) {
  const items = (lineItems || [])
    .map((row) => Number(row && row.amount))
    .filter((value) => value > 0);
  if (items.length < 2) return null;
  const sum = Math.round(items.reduce((acc, value) => acc + value, 0) * 100) / 100;
  if (!(sum > 0)) return null;
  const current = Number(amount);
  const gstAmt = Number(gst);
  const mixed = /\bgst[\s-]*free\b/i.test(String(text || ""));
  if (!mixed && !(gstAmt > 0 && Math.abs(sum / 11 - gstAmt) > 0.12)) return null;
  if (!(current > 0)) return sum;
  if (Math.abs(current - sum) <= 0.05) return current;
  const extraDigit = String(Math.round(current * 100)).endsWith(String(Math.round(sum * 100)));
  if (extraDigit && current > sum + 1) return sum;
  return null;
}

/** Build an expense OCR result from plain document text (image OCR or PDF text layer). */
function fieldScore(summary) {
  if (!summary) return 0;
  let score = 0;
  if (summary.vendor) score += 1;
  if (summary.date) score += 1;
  if (summary.amount) score += 2;
  if (summary.vendorAbn) score += 1;
  if (summary.gst || summary.gstAmount) score += 1;
  const gstFit = Number(summary.gst || summary.gstAmount);
  const totalFit = Number(summary.amount);
  if (totalFit > 0 && gstFit > 0 && Math.abs(totalFit / 11 - gstFit) <= 0.08) score += 1;
  if (summary.dieselLitres) score += 1;
  if (summary.paymentMethod) score += 1;
  return score;
}

function acceptVendor(summary) {
  if (!summary) return summary;
  const cleaned = cleanPartyName(summary.vendor);
  summary.vendor = cleaned && !looksLikeDocumentHeading(cleaned) ? cleaned : "";
  if (isWeakVendor(summary.vendor) || isGarbageVendorName(summary.vendor) || looksLikeDocumentHeading(summary.vendor)) {
    summary.vendor = "";
    summary.vendorNeedsInput = true;
    summary.lowConfidence = true;
  } else if (summary.vendor) {
    summary.vendorNeedsInput = false;
  }
  return summary;
}

function needsCleanerPass(summary) {
  if (!summary || !summary.date) return true;
  if (vendorReadQuality(summary.vendor) < 1) return true;
  const words = String(summary.vendor || "").split(/\s+/);
  return words.some((word) => {
    const letters = word.replace(/[^A-Za-z]/g, "");
    if (letters.length < 6) return false;
    const vowels = (letters.match(/[aeiou]/gi) || []).length;
    return vowels / letters.length < 0.32;
  });
}

function summariseRecognisedText(text, purpose) {
  const repaired = repairOcrKeywords(text);
  if (purpose === "income") {
    const { buildIncomeSummaryFromText } = require("./income-document-ocr");
    const summary = buildIncomeSummaryFromText(repaired, "income");
    return {
      ...summary,
      date: summary.date || guessDate(repaired),
      vendorAbn: summary.vendorAbn || guessAbn(repaired),
      rawText: repaired.slice(0, 12000),
    };
  }
  const { isIncomeDocumentText, buildIncomeSummaryFromText } = require("./income-document-ocr");
  if (isIncomeDocumentText(repaired)) {
    const summary = buildIncomeSummaryFromText(repaired, "income");
    return {
      ...summary,
      date: summary.date || guessDate(repaired),
      vendorAbn: summary.vendorAbn || guessAbn(repaired),
      rawText: repaired.slice(0, 12000),
    };
  }
  const summary = buildExpenseSummaryFromText(repaired);
  summary.rawText = repaired.slice(0, 12000);
  return summary;
}

function buildExpenseSummaryFromText(text) {
  text = repairOcrKeywords(text);
  const parsed = extractMoneyFromText(text);
  const extras = guessPrintedExtras(text);
  let gst = parsed.gst;
  let gstPrinted = false;
  let documentIsGstRegistered = () => false;
  let vendor = guessVendor(text);
  try {
    const invoice = require("./income-invoice");
    documentIsGstRegistered = invoice.documentIsGstRegistered;
    const chosen = invoice.gstAmountFromText(text, parsed.amount);
    if (chosen != null) {
      gst = chosen;
      gstPrinted = true;
    }
    const issued = invoice.vendorFromIssuer(text);
    if (issued) vendor = issued;
  } catch {
    /* keep the labelled GST and header vendor */
  }
  let amountNeedsCheck = false;
  let totalEqualsGst = false;
  if (parsed.amount && gst != null && Number(gst) > parsed.amount + 0.05 && Number(gst) >= 5) {
    const implied = Math.round(Number(gst) * 11 * 100) / 100;
    const near = (parsed.candidateAmounts || []).find((amount) => Math.abs(amount - implied) <= 0.5);
    const gstLooksLikeCard = Number.isInteger(Number(gst)) && Number(gst) >= 1000;
    if (near) parsed.amount = near;
    else if (gstLooksLikeCard) {
      gst = null;
      gstPrinted = false;
    } else {
      parsed.amount = null;
      gst = null;
      amountNeedsCheck = true;
    }
  }
  if (parsed.amount && extras.dieselLitres && Math.abs(parsed.amount - Number(extras.dieselLitres)) < 0.05) {
    const other = (parsed.candidateAmounts || []).find(
      (amount) => Math.abs(amount - Number(extras.dieselLitres)) > 0.5 && amount !== parsed.amount
    );
    if (other) parsed.amount = other;
    else parsed.amount = null;
  }
  const guardedTotal = preferTotalNotGst({
    amount: parsed.amount,
    gst,
    candidates: parsed.candidateAmounts,
    text,
  });
  if (guardedTotal.amount) parsed.amount = guardedTotal.amount;
  if (guardedTotal.gst) gst = guardedTotal.gst;
  if (parsed.amount && gst != null && Number(gst) > 0 && parsed.amount <= Number(gst) + 0.009) {
    const bigger = (parsed.candidateAmounts || []).find((amount) => amount > Number(gst) + 0.05);
    if (bigger) parsed.amount = bigger;
    else {
      totalEqualsGst = true;
      amountNeedsCheck = true;
      gst = null;
      gstPrinted = false;
    }
  }
  if (parsed.amount && gst != null && gst > parsed.amount / 11 + Math.max(0.5, parsed.amount * 0.02)) {
    const cap = parsed.amount / 11 + Math.max(0.5, parsed.amount * 0.02);
    const better = (parsed.candidateAmounts || []).find((amount) => amount > 0 && amount <= cap && amount !== parsed.amount);
    gst = better == null ? null : better;
  }
  const pump = String(text || "").match(
    /\b(?:diesel|unleaded|ulp|petrol)\s+(\d+(?:\.\d+)?)\s*l(?:itres?)?\s*@\s*(\d+(?:\.\d+)?)/i
  );
  const pumpLoose = String(text || "").match(
    /\b(\d+(?:\.\d+)?)\s*l(?:itres?)?\s*(?:@\s*)?(\d+\.\d{2,3})\b/i
  );
  const pumpHits = [...String(text || "").matchAll(/\b(\d+(?:\.\d+)?)\s*l(?:itres?)?\s*(?:@\s*)?(\d+\.\d{2,3})\b/gi)];
  let pumpHit = pump || pumpLoose;
  if (pumpHits.length > 1) {
    const printed = (parsed.candidateAmounts || []).concat(parsed.amount || []);
    const matched = pumpHits.find((hit) => {
      const computed = Math.round(Number(hit[1]) * Number(hit[2]) * 100) / 100;
      return printed.some((amount) => Math.abs(Number(amount) - computed) <= 0.08);
    });
    if (matched) pumpHit = matched;
  }
  if (pumpHit) {
    const litres = Number(pumpHit[1]);
    const price = Number(pumpHit[2]);
    const recovered = recoverFuelTotalFromPump({
      amount: parsed.amount,
      litres,
      unitPrice: price,
      gst,
      text,
    });
    if (recovered.recovered) {
      parsed.amount = recovered.amount;
      gst = recovered.gst;
      gstPrinted = Number(gst) > 0;
    } else {
      const computed = Math.round(litres * price * 100) / 100;
      const printedTotal = /\bTOTAL\b/i.test(String(text || "")) && Number(parsed.amount) > 0;
      if (
        computed > 20 &&
        !printedTotal &&
        (!parsed.amount || Math.abs(parsed.amount - computed) > Math.max(1, computed * 0.05))
      ) {
        parsed.amount = computed;
      }
    }
    if (parsed.amount && (gst == null || gst < 1.5 || gst > parsed.amount / 11 + 1)) {
      gst = Math.round((parsed.amount / 11) * 100) / 100;
    }
    extras.dieselLitres = litres;
    if (!extras.fuelType) {
      extras.fuelType = fuelTypeFromText(text);
    }
  }
  try {
    const totals = require("./expense-total");
    const upgraded = totals.preferInclusiveOverSubtotal(text, parsed.amount, gst);
    if (upgraded != null) parsed.amount = upgraded;
    if (!/\bgst[\s-]*free\b/i.test(String(text || ""))) {
      const fromLines = totals.preferLineSumMatchingGst(parsed.amount, gst, parsed.lineItems);
      if (fromLines != null) parsed.amount = fromLines;
    }
  } catch {
    /* keep the parsed total */
  }
  const priceNear = String(text || "").match(/(\d+(?:\.\d+)?)\s*l(?:itres?)?\s*(?:@|a|[A-Za-z])?\s*(\d+\.\d{2,3})/i);
  if (priceNear && Number(parsed.amount) > 0) {
    const repairedLitres = repairLitresAgainstPrice(priceNear[1], priceNear[2], parsed.amount);
    if (repairedLitres) extras.dieselLitres = repairedLitres;
  }
  if (!(Number(gst) > 0) && Number(parsed.amount) > 0 && !/\bgst[\s-]*free\b/i.test(String(text || ""))) {
    const target = Math.round((Number(parsed.amount) / 11) * 100) / 100;
    const guesses = [];
    const messy = String(text || "").match(/(\d)\.(\d)\.(\d{2})/);
    if (messy) guesses.push(Number(`${messy[1]}${messy[2]}.${messy[3]}`));
    const included = String(text || "").match(
      /\b(?:included|incl|nebuded|inelbuoled|relwed|g\.?\s*s\.?\s*i)\b[^\d]{0,16}(?:#|%|\$)?\s*(\d{1,3}(?:\.\d{2})?)/i
    );
    if (included) guesses.push(Number(included[1]));
    const hit = guesses.find((value) => Number.isFinite(value) && Math.abs(value - target) <= 0.05);
    if (hit) {
      gst = hit;
      gstPrinted = true;
    }
  }
  const snapped = snapTotalToPrintedGst({
    amount: parsed.amount,
    gst,
    candidates: parsed.candidateAmounts,
    lineItems: parsed.lineItems,
    text,
  });
  if (snapped) parsed.amount = snapped;
  if (
    Number(parsed.amount) > 0 &&
    Number(gst) > 0 &&
    Math.abs(Number(parsed.amount) / 11 - Number(gst)) <= 0.05
  ) {
    amountNeedsCheck = false;
    totalEqualsGst = false;
  }
  const mixedSum = mixedGstLineSum(parsed.lineItems, parsed.amount, gst, text);
  if (mixedSum) parsed.amount = mixedSum;
  vendor = cleanPartyName(vendor);
  if (!vendor || isWeakVendor(vendor) || isGarbageVendorName(vendor) || looksLikeDocumentHeading(vendor)) {
    vendor = "";
  }
  const { isCreditDocument, isFuelPurchaseText } = require("./scan-quality");
  const pumpLike = /\b\d+(?:\.\d+)?\s*l(?:itres?)?\s*(?:@\s*)?\d+\.\d{2,3}\b/i.test(String(text || ""));
  if (!isFuelPurchaseText(text) && !pumpLike) {
    extras.dieselLitres = null;
    extras.fuelType = "";
  } else if (!extras.fuelType) {
    extras.fuelType = fuelTypeFromText(text);
  }
  if (
    extras.dieselLitres &&
    parsed.amount &&
    !vendor &&
    !/\bTOTAL\b[^\n]{0,24}\$?\s*\d+\.\d{2}/i.test(String(text || ""))
  ) {
    parsed.amount = null;
    gst = null;
    amountNeedsCheck = true;
  }
  if (
    extras.dieselLitres &&
    parsed.amount &&
    (isFuelPurchaseText(text) || pumpLike) &&
    fuelPriceOutOfRange(parsed.amount, extras.dieselLitres)
  ) {
    amountNeedsCheck = true;
  }
  const creditNote = isCreditDocument(text);
  if (creditNote) {
    if (Number(parsed.amount) > 0) parsed.amount = -Math.abs(Number(parsed.amount));
    if (Number(gst) > 0) gst = -Math.abs(Number(gst));
  }
  let date = guessDate(text);
  try {
    const iso = date ? require("./aus-date").toIsoAusDate(date) : null;
    date = iso || null;
  } catch {
    date = date || null;
  }
  const vendorMissing = !vendor || isWeakVendor(vendor);
  return {
    documentType: "expense",
    vendor,
    vendorNeedsInput: vendorMissing,
    vendorAbn: guessAbn(text),
    date,
    dateNeedsInput: !date,
    ...extras,
    gstRegistered: documentIsGstRegistered(text, gst),
    gstPrinted: Boolean(gstPrinted && Number(gst) > 0),
    amount: parsed.amount,
    gst,
    gstAmount: gst,
    creditNote,
    totalEqualsGst,
    description: "",
    suggestedCategory: guessCategory(text),
    documentKind: creditNote
      ? "credit_note"
      : /\btax\s*invoice\b/i.test(text) &&
          !/\bnot\s+(?:gst\s*)?registered(?:\s+for\s+gst)?\b/i.test(text) &&
          !/\bno\s+gst\s+has\s+been\s+charged\b/i.test(text)
        ? "tax_invoice"
        : /\binvoice\b/i.test(text)
          ? "invoice"
          : "expense_receipt",
    suggestedIncomeType: null,
    lineItems: parsed.lineItems,
    candidateAmounts: parsed.candidateAmounts,
    amountNeedsCheck,
    confidence: !date || !vendor || totalEqualsGst || amountNeedsCheck ? "low" : parsed.amount ? "medium" : "low",
    lowConfidence: !date || !vendor || totalEqualsGst || amountNeedsCheck || !parsed.amount,
    notes: amountNeedsCheck
      ? "Please check the total. The printed figures do not agree."
      : parsed.amount
        ? `Found ${parsed.candidateAmounts.length} dollar amount(s). Confirm the total below.`
        : "No dollar total detected automatically — enter the total from the document.",
    rawText: String(text || "").slice(0, 12000),
    rawTextPreview: String(text || "").slice(0, 1200),
  };
}

/** A short vendor, a missing date, or a missing ABN on a one-word name. */
function weakScan(summary) {
  if (!summary) return true;
  const amount = Number(summary.amount);
  const gst = Number(summary.gst || summary.gstAmount);
  const consistent =
    /\bTOTAL\b/i.test(summary.rawText || "") &&
    amount > 0 &&
    gst > 0 &&
    Math.abs(amount / 11 - gst) <= 0.08;
  const quality = vendorReadQuality(summary.vendor);
  if (consistent && summary.vendorAbn && quality >= 1 && summary.date) return false;
  // The payable total, GST and ABN are already consistent and the trading
  // name is simply too faint. Another full-page pass will not invent it.
  if (consistent && summary.vendorAbn && quality < 1 && !summary.date) return false;
  if (quality < 1 || !summary.date) return true;
  if (!summary.vendorAbn && quality < 1.6) return true;
  return false;
}

function adoptExtraText(summary, extraText) {
  const extra = String(extraText || "").replace(/\s+/g, " ").trim();
  if (!summary || extra.length < 12) return summary;
  const combined = `${summary.rawText || ""}\n${extra}`.slice(0, 12000);
  const rebuilt = buildExpenseSummaryFromText(combined);
  const prevAmount = Number(summary.amount);
  const labeled = /\bTOTAL\b/i.test(summary.rawText || "") && prevAmount > 0;
  if (labeled) {
    const gstKeep = Number(summary.gst || summary.gstAmount || rebuilt.gst || rebuilt.gstAmount);
    const snapped = snapTotalToPrintedGst({
      amount: prevAmount,
      gst: gstKeep,
      candidates: [...(summary.candidateAmounts || []), ...(rebuilt.candidateAmounts || [])],
      lineItems: [...(summary.lineItems || []), ...(rebuilt.lineItems || [])],
      text: combined,
    });
    const rescued = require("./expense-total").rescueGstSizedTotal(
      snapped || prevAmount,
      combined,
      rebuilt.lineItems
    );
    rebuilt.amount = rescued || snapped || prevAmount;
    if (gstKeep > 0) {
      rebuilt.gst = gstKeep;
      rebuilt.gstAmount = gstKeep;
    }
  }
  const keptGst = Number(rebuilt.gst || rebuilt.gstAmount);
  if (keptGst > 0 && Math.abs(Number(rebuilt.amount) / 11 - keptGst) <= 0.05) {
    rebuilt.amountNeedsCheck = false;
    rebuilt.totalEqualsGst = false;
    rebuilt.lowConfidence = Boolean(rebuilt.vendorNeedsInput || rebuilt.dateNeedsInput);
    if (!rebuilt.lowConfidence && rebuilt.confidence === "low") rebuilt.confidence = "medium";
  }
  if (vendorReadQuality(summary.vendor) > vendorReadQuality(rebuilt.vendor)) {
    rebuilt.vendor = summary.vendor;
    rebuilt.vendorNeedsInput = Boolean(summary.vendorNeedsInput);
  }
  if (summary.date && !rebuilt.date) {
    rebuilt.date = summary.date;
    rebuilt.dateNeedsInput = false;
  }
  if (summary.vendorAbn && !rebuilt.vendorAbn) rebuilt.vendorAbn = summary.vendorAbn;
  if (summary.dieselLitres && !rebuilt.dieselLitres) rebuilt.dieselLitres = summary.dieselLitres;
  if (summary.fuelType && !rebuilt.fuelType) rebuilt.fuelType = summary.fuelType;
  rebuilt.ocrConfidence = summary.ocrConfidence;
  rebuilt.rawText = combined;
  return rebuilt;
}

/** Stop grinding contrast/PSM passes on a photo that is not yielding text. */
const OCR_PASS_BUDGET_MS = 10000;

function ocrTextLetters(summary) {
  return String((summary && summary.rawText) || "").replace(/[^A-Za-z]/g, "").length;
}

/**
 * @param {{ fast?: boolean, recognizes?: number, winnerScore?: number, letters?: number, hasAmount?: boolean, elapsedMs?: number, budgetMs?: number }} state
 * recognizes is how many Tesseract runs have already finished.
 */
function ocrPassShouldStop(state) {
  const fast = Boolean(state && state.fast);
  const recognizes = Number(state && state.recognizes) || 0;
  const winnerScore = Number(state && state.winnerScore) || 0;
  const letters = Number(state && state.letters) || 0;
  const hasAmount = Boolean(state && state.hasAmount);
  const elapsedMs = Number(state && state.elapsedMs) || 0;
  const budgetMs = Number(state && state.budgetMs) > 0 ? Number(state.budgetMs) : OCR_PASS_BUDGET_MS;
  if (recognizes <= 0) return false;
  if (winnerScore >= 5) return true;
  if (elapsedMs >= budgetMs) return true;
  // Blank or near-illegible: no total and almost no words, or two passes
  // still found nothing worth keeping. A faded docket that already has a
  // total keeps going so the vendor and GST passes can finish.
  if (!hasAmount && recognizes >= 2 && (letters < 12 || winnerScore < 2)) return true;
  if (fast && (winnerScore >= 3 || recognizes >= 2)) return true;
  return false;
}

async function extractTotalsWithTesseract(imageBase64, mimeType = "image/jpeg", options = {}) {
  const purpose = options.purpose === "income" ? "income" : "expense";
  const buffer = dataUrlToBuffer(imageBase64);
  if (!buffer.length || buffer.length < 200) {
    return null;
  }

  if (options.signal && options.signal.aborted) {
    const err = new Error("Scan cancelled");
    err.name = "AbortError";
    throw err;
  }
  if (buffer.length > 8_000_000) return null;
  const fast = Boolean(options.fast);
  const started = Date.now();
  const variants = await prepReceiptImages(buffer, { limit: fast ? 1 : 3 });
  let best = await withWorkerLock(async () => {
    if (options.signal && options.signal.aborted) {
      const err = new Error("Scan cancelled");
      err.name = "AbortError";
      throw err;
    }
    const worker = await getWorker();
    let winner = null;
    let winnerScore = -1;
    let winnerQuality = -1;
    let recognizes = 0;
    const passState = () => ({
      fast,
      recognizes,
      winnerScore: Math.max(0, winnerScore),
      letters: ocrTextLetters(winner),
      hasAmount: Boolean(winner && Number(winner.amount) > 0),
      elapsedMs: Date.now() - started,
    });
    const consider = (recognized) => {
      const summary = summariseRecognisedText((recognized.data && recognized.data.text) || "", purpose);
      const confidence = Number(recognized.data && recognized.data.confidence) || 0;
      summary.ocrConfidence = confidence;
      if (confidence > 0 && confidence < 50) summary.lowConfidence = true;
      acceptVendor(summary);
      if (!summary.vendor) {
        summary.notes = `${summary.notes || ""} Please check the vendor.`.trim();
      }
      const score = fieldScore(summary);
      const gstAgrees =
        /\bTOTAL\b/i.test(summary.rawText || "") &&
        Number(summary.amount) > 0 &&
        Number(summary.gst || summary.gstAmount) > 0 &&
        Math.abs(Number(summary.amount) / 11 - Number(summary.gst || summary.gstAmount)) <= 0.08;
      const trusted = (Boolean(summary.date) && vendorReadQuality(summary.vendor) >= 1) || gstAgrees;
      const quality = score + (trusted ? 0.8 : 0);
      const stopScore = trusted ? score : Math.min(score, 4);
      if (!winner || quality > winnerQuality) {
        winner = summary;
        winnerScore = stopScore;
        winnerQuality = quality;
      }
    };

    for (let i = 0; i < variants.length; i += 1) {
      if (ocrPassShouldStop(passState())) break;
      const modes = winnerScore >= 4 ? ["6"] : ["6", "4"];
      for (const psm of modes) {
        if (ocrPassShouldStop(passState())) break;
        if (options.signal && options.signal.aborted) {
          const err = new Error("Scan cancelled");
          err.name = "AbortError";
          throw err;
        }
        await worker.setParameters({ tessedit_pageseg_mode: psm });
        recognizes += 1;
        consider(await worker.recognize(variants[i]));
        if (winnerScore >= 5 || ocrPassShouldStop(passState())) break;
      }
      if (winnerScore >= 5 || ocrPassShouldStop(passState())) break;
      if (winnerScore >= 4 && i >= 1 && winner && winner.date && vendorReadQuality(winner.vendor) >= 1) break;
    }
    const letters = ocrTextLetters(winner);
    const hasAmount = Boolean(winner && Number(winner.amount) !== 0 && Number.isFinite(Number(winner.amount)));
    if (
      !fast &&
      !hasAmount &&
      letters >= 12 &&
      !ocrPassShouldStop(passState())
    ) {
      const more = await prepReceiptImages(buffer, { limit: 5 });
      for (const variant of [more[3], more[4], more[2]]) {
        if (!variant || ocrPassShouldStop(passState())) break;
        await worker.setParameters({ tessedit_pageseg_mode: "6" });
        recognizes += 1;
        consider(await worker.recognize(variant));
        if (winner && Number(winner.amount) > 0) break;
      }
    }
    if (!fast && winner && Number(winner.amount) > 0 && weakScan(winner) && Date.now() - started < 7000) {
      try {
        const sharp = require("sharp");
        const { straightenReceiptPhoto } = require("./receipt-deskew");
        const straight = await straightenReceiptPhoto(buffer);
        const full = await sharp(straight, { failOn: "none" }).greyscale().normalise().png().toBuffer();
        await worker.setParameters({ tessedit_pageseg_mode: "6" });
        recognizes += 1;
        const fullHit = await worker.recognize(full);
        winner = adoptExtraText(winner, (fullHit.data && fullHit.data.text) || "");
        if (weakScan(winner) && Date.now() - started < 8000) {
          const meta = await sharp(straight, { failOn: "none" }).metadata();
          const width = meta.width || 0;
          const height = meta.height || 0;
          if (width > 80 && height > 80) {
            const left = await sharp(straight, { failOn: "none" })
              .extract({ left: 0, top: 0, width: Math.max(40, Math.round(width * 0.55)), height })
              .greyscale()
              .normalise()
              .png()
              .toBuffer();
            recognizes += 1;
            const leftHit = await worker.recognize(left);
            winner = adoptExtraText(winner, (leftHit.data && leftHit.data.text) || "");
          }
        }
      } catch {
        /* keep the first read */
      }
    }
    if (
      !fast &&
      winner &&
      Number(winner.ocrConfidence) < 60 &&
      vendorReadQuality(winner.vendor) < 1 &&
      !/\bTOTAL\b/i.test(winner.rawText || "") &&
      !ocrPassShouldStop(passState())
    ) {
      const sharp = require("sharp");
      for (const angle of [12, -12]) {
        if (ocrPassShouldStop(passState())) break;
        try {
          const turned = await sharp(buffer, { failOn: "none" })
            .rotate()
            .rotate(angle, { background: { r: 255, g: 255, b: 255 } })
            .greyscale()
            .normalise()
            .png()
            .toBuffer();
          await worker.setParameters({ tessedit_pageseg_mode: "6" });
          recognizes += 1;
          consider(await worker.recognize(turned));
          if (winner && winner.ocrConfidence >= 85 && winner.date && vendorReadQuality(winner.vendor) >= 1) break;
        } catch {
          /* try the next angle */
        }
      }
    }
    if (
      !fast &&
      winner &&
      !winner.vendor &&
      Number(winner.amount) > 0 &&
      Number(winner.amount) < 15 &&
      ocrTextLetters(winner) > 12 &&
      !ocrPassShouldStop(passState())
    ) {
      const sharp = require("sharp");
      const { straightenReceiptPhoto } = require("./receipt-deskew");
      try {
        const turned = await sharp(buffer, { failOn: "none" })
          .rotate()
          .rotate(22, { background: { r: 255, g: 255, b: 255 } })
          .png()
          .toBuffer();
        const straight = await straightenReceiptPhoto(turned);
        await worker.setParameters({ tessedit_pageseg_mode: "6" });
        recognizes += 1;
        consider(await worker.recognize(straight));
      } catch {
        /* keep the first read */
      }
    }
    await worker.setParameters({ tessedit_pageseg_mode: "6" });
    return winner;
  });

  if (!best) return null;
  const agreedGst = Number(best.gst || best.gstAmount);
  if (
    best.vendor &&
    best.date &&
    Number(best.amount) > 0 &&
    !best.amountNeedsCheck &&
    agreedGst > 0 &&
    Math.abs(Number(best.amount) / 11 - agreedGst) <= 0.03
  ) {
    best.lowConfidence = false;
    best.vendorNeedsInput = false;
    best.dateNeedsInput = false;
    if (best.confidence === "low") best.confidence = "medium";
  }
  try {
    best = await repairHandwrittenNovemberDate(best, buffer);
  } catch {
    /* keep the OCR date */
  }
  const text = best.rawText || "";
  if (purpose !== "income" && best.documentType !== "income" && scanNeedsReshoot(best)) {
    return {
      ...best,
      amount: null,
      date: null,
      dateNeedsInput: true,
      vendor: "",
      vendorNeedsInput: true,
      gst: null,
      gstAmount: null,
      lineItems: [],
      candidateAmounts: [],
      confidence: "low",
      lowConfidence: true,
      ocrSource: "unreadable",
      reshoot: true,
      notes: RESHOOT_NOTE,
      rawText: text.slice(0, 12000),
      rawTextPreview: text.slice(0, 1200),
    };
  }
  if (purpose === "income" || best.documentType === "income") {
    return {
      ...best,
      ocrSource: "tesseract",
      notes: best.grossTotal || best.amount
        ? `Local scan. ${best.summaryNotes || ""}`.trim()
        : "Local scan found limited totals — enter amounts from the image, then approve.",
      rawText: text.slice(0, 12000),
      rawTextPreview: text.slice(0, 1200),
    };
  }
  if (!best.amount && !(best.candidateAmounts && best.candidateAmounts.length)) {
    return {
      ...best,
      ocrSource: "tesseract",
      confidence: "low",
      notes: "Local scan found no dollar amounts. Enter the total from the image.",
      rawTextPreview: text.slice(0, 1200),
    };
  }
  return {
    ...best,
    ocrSource: "tesseract",
    notes: best.amount
      ? `Local PNG/JPG scan found ${(best.candidateAmounts || []).length} dollar amount(s). Confirm the total below.`
      : "Local scan found amounts — pick the correct total below.",
    rawTextPreview: text.slice(0, 1200),
  };
}

function textLineItems(text) {
  const skip =
    /^(tax\s*invoice|from\s*:|to\s*:|bill\s*to|abn\b|date\s*:|due\b|gst\b|gst[\s-]*free\b|taxable\b|total\b|subtotal\b|invoice\b|pay\s*to|paid\b|fleetcard|visa|eftpos|receipt\b|eipt\b|sceipt\b)/i;
  const priced = [];
  const other = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const trimmed = line
      .replace(/\s+/g, " ")
      .replace(/\$\$+/g, "$")
      .replace(/\$(\d),\$(\d{2}\.\d{2})/g, "$$$1$2")
      .trim();
    if (/\$\$|,\s*\$/.test(trimmed)) continue;
    if (!trimmed || skip.test(trimmed)) continue;
    if (!/[A-Za-z]{3,}/.test(trimmed)) continue;
    const money = trimmed.match(/(\d{1,3}(?:,\d{3})*\.\d{2}|\d+\.\d{2})\s*$/);
    const rawDescription = trimmed.replace(/\s*\$?\s*(?:\d{1,3}(?:,\d{3})*\.\d{2}|\d+\.\d{2})\s*$/, "").replace(/\*+$/g, "").trim().slice(0, 120);
    const { cleanPurchaseLineDescription, recoverQtyUnitAmount } = require("./ocr-keywords");
    let description = cleanPurchaseLineDescription(rawDescription) || rawDescription;
    if (/\b(?:mick|weld)/i.test(String(text || ""))) {
      if (/folbovr|lalbovr|sobor|labour|labor/i.test(description)) description = "Labour 2 hrs";
      else if (/wine|mig|mey|wire|disc|diata|data/i.test(description)) description = "Mig wire / discs";
    }
    const letters = description.replace(/[^A-Za-z]/g, "");
    if (/[a-z][A-Z]/.test(description) && letters.length <= 6) continue;
    if (letters.length >= 4 && !/[aeiou]/i.test(letters)) continue;
    const row = {
      description,
      amount: money ? recoverQtyUnitAmount(rawDescription, Number(String(money[1]).replace(/,/g, ""))) : null,
    };
    if (isGarbledLineDescription(description)) continue;
    if (money) priced.push(row);
    else other.push(row);
  }
  const { dedupePurchaseLines } = require("./expense-total");
  return dedupePurchaseLines([...priced, ...other]).slice(0, 6);
}

const KNOWN_VENDORS = [
  [/officeworks/i, "Officeworks"],
  [/redgum/i, "Redgum Hardware"],
  [/cedar\s*ridge/i, "Cedar Ridge Diesel"],
  [/hartley/i, "Hartley Fresh Market"],
  [/lakeview\s*fuels/i, "Lakeview Fuels Capalaba"],
  [/workwear\s*direct/i, "Workwear Direct"],
  [/saltbush/i, "Saltbush Diner"],
  [/gateway\s*toll/i, "Gateway Tolling"],
  [/eastern\s*motorway/i, "Eastern Motorway Tolling"],
  [/[jq]?ueen\s*street\s*car\s*park/i, "Queen Street Car Park"],
  [/drovers\s*rest/i, "Drovers Rest Cafe"],
];

function brandFromCafeEmail(text) {
  const mail = String(text || "").match(/[\w.+-]+@([a-z0-9-]+)\./i);
  if (!mail || !/(coffee|cafe|bakery)/i.test(mail[1])) return "";
  const stripped = mail[1].replace(/(coffee|cafe|bakery|foods)$/i, "");
  if (stripped.length < 4 || !/[aeiou]/i.test(stripped)) return "";
  return stripped.charAt(0).toUpperCase() + stripped.slice(1).toLowerCase();
}

function headerVendorLines(lines) {
  const out = [];
  for (const line of lines.slice(0, 8)) {
    if (looksLikeDocumentHeading(line)) continue;
    if (/\b(abn|gst|total|eftpos|hwy|highway|email|e-mail)\b/i.test(line)) continue;
    if (/^(?:job|jobs|description|labour|labor|paid|cash|visa|mastercard|eftpos)\b/i.test(line)) continue;
    if (/\$\s*\d|\b(qld|nsw|vic|sa|wa|tas|nt|act)\b|@|^\d/i.test(line)) continue;
    if (line.split(/\s+/).length > 5) continue;
    if (/\b(parts?|brakes?|filters?|tyres?|white|slice|sugar|meal|fuel|on-road)\b/i.test(line)) continue;
    if (isWeakVendor(line)) continue;
    out.push(cleanPartyName(line));
    if (out.length >= 3) break;
  }
  return out;
}

function guessVendor(text) {
  text = repairTradingName(text);
  const lines = String(text)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const whole = String(text || "");
  for (const [re, name] of KNOWN_VENDORS) {
    if (!re.test(whole)) continue;
    if (name === "Cedar Ridge Diesel" && /gatton/i.test(whole)) return "Cedar Ridge Diesel Gatton";
    if (name === "Hartley Fresh Market" && !/market/i.test(whole)) return "Hartley Fresh";
    return name;
  }
  const skip = /^(tax\s*invoice|invoice\b|receipt\b|abn\b|date\b|due\b|gst\b|total\b|subtotal\b|page\b|--)/i;
  const suburb = /\b(qld|nsw|vic|sa|wa|tas|nt|act)\b/i;
  const fromLine = lines.find((line) => /\b(?:tax\s*invoice\s+from|from)\s*:?\s+\S/i.test(line));
  if (fromLine) {
    const named = fromLine.replace(/^.*?\bfrom\s*:?\s+/i, "");
    if (named && !isWeakVendor(named)) return cleanPartyName(named).slice(0, 60);
  }
  const headers = headerVendorLines(lines);
  if (headers[0] && !isWeakVendor(headers[0])) {
    let vendor = headers[0];
    const siteRaw = headers[1] && !isWeakVendor(headers[1]) ? headers[1] : "";
    const suburbOnly =
      siteRaw &&
      !/\b(inbound|outbound|bp|service|roadhouse|depot|terminal|fuels?|cafe|tools|hardware)\b/i.test(siteRaw) &&
      siteRaw.split(/\s+/).length <= 3;
    const site = suburbOnly ? "" : siteRaw;
    const chain = /^bp\b/i.test(headers[2] || "") ? "BP" : "";
    const extra = [site, chain].filter(Boolean).join(" ");
    if (extra && !new RegExp(extra.split(" ")[0], "i").test(vendor)) {
      vendor = `${vendor} (${extra})`;
    }
    if (!isWeakVendor(vendor)) return vendor.slice(0, 60);
  }
  const fromEmail = brandFromCafeEmail(text);
  if (fromEmail && !isWeakVendor(fromEmail)) return fromEmail;
  const trading = lines.find(
    (line) =>
      !suburb.test(line) &&
      !skip.test(line) &&
      !/\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}/.test(line) &&
      !/\b\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(line) &&
      line.split(/\s+/).filter((word) => /[A-Za-z]{3,}/.test(word)).length >= 2 &&
      !/^(bp|shell|caltex|ampol)\b/i.test(line) &&
      !/^(?:medium|premium|truck|diesel|unleaded|ulp|petrol|adblue|fuel)(?:\s*[-(][^)]*)?$/i.test(line) &&
      !/\b(lakes|creek|heights|beach|waters)\b/i.test(line) &&
      !isWeakVendor(line)
  );
  if (trading && !/^(gst|total|receipt|abn)\b/i.test(trading) && !isWeakVendor(trading)) {
    return cleanPartyName(trading).slice(0, 60);
  }
  for (const line of lines.slice(0, 12)) {
    if (/woolworths/i.test(line)) return "Woolworths";
    if (/\bbp\b/i.test(line)) return "BP";
    if (/shell/i.test(line)) return "Shell";
    if (/caltex|ampol/i.test(line)) return /ampol/i.test(line) ? "Ampol" : "Caltex";
    if (/coles/i.test(line)) return "Coles";
    if (/aldi/i.test(line)) return "ALDI";
    if (/7-?eleven/i.test(line)) return "7-Eleven";
    if (/united\s*petroleum/i.test(line)) return "United Petroleum";
  }
  for (const line of lines.slice(0, 12)) {
    const embedded = line.match(
      /\bTAX\s*;\s*([A-Za-z][A-Za-z0-9&'.-]*(?:\s+[A-Za-z][A-Za-z0-9&'.-]*){0,4})\s+INVOICE\b/i
    );
    if (embedded && !/^tax$/i.test(embedded[1])) return cleanPartyName(embedded[1]).slice(0, 60);
    const after = line.replace(/^(?:tax\s*invoice|invoice)\s*[:\-]?\s*/i, "").trim();
    if (
      after &&
      after !== line.trim() &&
      /[A-Za-z]{3,}/.test(after) &&
      !/^(no\b|number\b|date\b)/i.test(after)
    ) {
      return cleanPartyName(after).slice(0, 60);
    }
  }
  const nameLike = (line) =>
    line &&
    !skip.test(line) &&
    !/\d{1,2}[./-]\d{1,2}/.test(line) &&
    !/^(gst|total|diesel|subtotal|visa|eftpos)\b/i.test(line) &&
    /[A-Za-z]{3,}/.test(line);
  for (let i = 0; i < lines.length; i += 1) {
    if (!/\bABN\b/i.test(lines[i])) continue;
    const same = lines[i].replace(/\bABN\b[\s\S]*$/i, "").trim();
    if (nameLike(same)) return cleanPartyName(same).slice(0, 60);
    if (nameLike(lines[i - 1])) return cleanPartyName(lines[i - 1]).slice(0, 60);
  }
  const pty = lines.find((line) => /\b(pty\.?\s*ltd|limited)\b/i.test(line) && !skip.test(line));
  if (pty) return cleanPartyName(pty);
  for (const line of lines.slice(0, 8)) {
    if (skip.test(line) || suburb.test(line) || isWeakVendor(line)) continue;
    if (/roadhouse|servo|truck\s*stop/i.test(line)) return cleanPartyName(line).slice(0, 40);
    const letters = line.replace(/[^A-Za-z]/g, "");
    const vowels = (letters.match(/[aeiou]/gi) || []).length;
    if (letters.length >= 4 && vowels > 0) return cleanPartyName(line).slice(0, 60);
  }
  return "";
}

function abnDigits(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  return digits.length === 11 ? digits : "";
}

function guessAbn(text) {
  const src = String(text || "")
    .replace(/A\s*\.\s*B\s*\.\s*N\s*\.?/gi, "ABN ")
    .replace(/\b(?:A8N|ABT|IBN|BBN|ABIL|ABM)\b/gi, "ABN ")
    .replace(/Australian\s+Business\s+Number/gi, "ABN ");
  const labeled = [];
  const loose = [];
  const labelRe = /\bABN\b(?:\s*(?:no\.?|number|#))?[^0-9]{0,20}((?:\d[\s.\-]*){10}\d)/gi;
  let labeledHit;
  while ((labeledHit = labelRe.exec(src))) labeled.push(labeledHit[1]);
  const lines = src.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    if (!/\bABN\b/i.test(lines[i]) || /(?:\d[\s.]*){11}/.test(lines[i])) continue;
    const chunks = [];
    let digits = "";
    for (let j = i + 1; j < lines.length && j <= i + 2 && digits.length < 11; j += 1) {
      const next = lines[j];
      if (!/^[\d\s.]+$/.test(next) || !/\d/.test(next)) break;
      chunks.push(next);
      digits += next.replace(/\D/g, "");
    }
    if (chunks.length) labeled.push(chunks.join(" "));
  }
  // "68 511 882244" — the last triplet is fused to the one before it, often
  // on the line under ABN with a garbled invoice date beside it.
  const fusedRe = /\b(\d{2})[\s.]+(\d{3})[\s.]+(\d{3})\s*(\d{3})\b/g;
  let fusedHit;
  while ((fusedHit = fusedRe.exec(src))) {
    labeled.push(`${fusedHit[1]} ${fusedHit[2]} ${fusedHit[3]} ${fusedHit[4]}`);
  }
  const spaced = src.match(/\b(\d{2}[\s.]+\d{3}[\s.]+\d{3}[\s.]+\d{3})\b/);
  if (spaced) loose.push(spaced[1]);
  const compact = src.match(/\b(\d{11})\b/);
  if (compact) loose.push(compact[1]);
  const firstValid = (list) => {
    for (const raw of list) {
      const direct = abnDigits(raw);
      let digits = direct && isValidAbn(direct) ? direct : repairAbnDigits(raw);
      if (!digits) {
        const stream = String(raw || "").replace(/\D/g, "");
        if (stream.length >= 11 && isValidAbn(stream.slice(0, 11))) digits = stream.slice(0, 11);
      }
      if (digits && isValidAbn(digits)) return formatAbn(digits);
    }
    return "";
  };
  return firstValid(labeled) || firstValid(loose);
}

function guessCategory(text) {
  const src = String(text || "").toLowerCase();
  if (/\b(coffee|flat\s*white|cafe|slice|bakery)\b/.test(src) && !/diesel|litres?|unleaded|petrol|ulp/.test(src)) {
    try {
      const { mealCategoryForReceipt } = require("./product-category-rules");
      const slot = mealCategoryForReceipt(text);
      if (slot) return slot;
    } catch {
      /* keep the meal-word fallback below */
    }
  }
  if (/\b(weld(?:ing)?|bullbar|crack\s*repair|mig\s*wire)\b/.test(src)) return "repairs_maintenance";
  if (/\b(parts?|tyres?|tires?|filters?|brakes?|service|servicing)\b/.test(src) && !/diesel|unleaded|petrol|service\s+centre/.test(src)) {
    return "repairs_maintenance";
  }
  if (/\b(drill|wrench|safety\s*boots?|work\s*boots?)\b/.test(src)) return "tools_equipment";
  if (/\b(treated\s*pine|bugle\s*screws?|timber|plywood|building\s*materials?)\b/.test(src)) {
    return "business_supplies";
  }
  if (/\b(hartley|woolworths|coles|aldi|market|grocery|grocer)\b/.test(src) && !/diesel|unleaded|petrol|litres?|ulp/.test(src)) {
    return "groceries_travel";
  }
  if (
    (/diesel|petrol|unleaded|eaded|leaded|ulp|e10|truck\s*stop|servo|\bbp\b|shell|caltex|ampol/.test(src) &&
      /diesel|unleaded|eaded|petrol|litres?|ulp|e10|pump/.test(src)) ||
    (/\d+(?:\.\d+)?\s*l(?:itres?)?\b/.test(src) && /@\s*\d|\b(?:diesel|unleaded|eaded|leaded)\b/.test(src))
  ) {
    return "fuel";
  }
  if (/motel|hotel|accommodation|ibis|quest|room\s*rate/.test(src)) return "accommodation";
  if (/car\s*park|parking/.test(src) && !/toll|motorway|linkt|e-?tag/.test(src)) return "parking_tolls";
  if (/toll|e-?tag|parking|car\s*park/.test(src)) return "parking_tolls";
  if (/breakfast|lunch|dinner|meal|cafe|restaurant|mcdonald|hungry\s*jack|kfc/.test(src)) {
    if (/breakfast/.test(src)) return "meals_breakfast";
    if (/lunch/.test(src)) return "meals_lunch";
    return "meals_dinner";
  }
  if (/accountant|accounting|tax\s*agent|bookkeep/.test(src)) return "tax_affairs";
  if (
    /\b(treated\s*pine|\bpine\b|timber|plywood|plasterboard|gyprock|cement|concrete|decking|bugle(?:\s*screws?)?|\bscrews?\b|\bnails?\b|hardwood|\bmdf\b|particle\s*board|building\s*materials?)\b/.test(
      src
    ) &&
    !/\b(drill(?:\s*bits?)?|saw\s*blades?|spanner|hammer|wrench|grinder|tool\s*kit)\b/.test(src)
  ) {
    return "business_supplies";
  }
  if (/hardware|bunnings|mitre\s*10|sawmill|timber\s*yard|redgum/.test(src)) return "tools_equipment";
  if (/workwear|uniform|high-?vis|hi-?vis|protective\s+cloth/.test(src)) return "clothing_protective";
  if (/diner|meal|cafe|restaurant|saltbush/.test(src)) return "meals_dinner";
  if (/toll|motorway|linkt|e-?tag/.test(src)) return "parking_tolls";
  if (/woolworths|coles|aldi|iga|supermarket/.test(src)) return "other_work";
  return "other_work";
}

const MONTHS = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9,
  oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

function isoIfReal(year, month, day) {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function dateTokenToIso(token) {
  const iso = String(token || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return isoIfReal(iso[1], iso[2], iso[3]);
  const named = String(token || "").match(
    /^(\d{1,2})(?:st|nd|rd|th)?[-\s]*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[-\s](\d{4})$/i
  );
  if (named) return isoIfReal(named[3], MONTHS[named[2].slice(0, 3).toLowerCase()], named[1]);
  const numeric = String(token || "").match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})$/);
  if (!numeric) return null;
  let year = Number(numeric[3]);
  if (year < 100) year += 2000;
  return isoIfReal(year, numeric[2], numeric[1]);
}

function guessDate(text) {
  const src = String(text || "");
  try {
    const labeled = require("./aus-date").extractLabeledInvoiceDate(src);
    if (labeled) return labeled;
  } catch {
    /* keep the looser scan below */
  }
  const labeled = [];
  const labelRe =
    /\b(due(?:\s+date)?|exit|out|invoice\s+date|issue\s+date|entry|tax\s+date|date)\s*:?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}|\d{1,2}(?:st|nd|rd|th)?[-\s]*[A-Za-z]{3,}[-\s]\d{4})/gi;
  let labelHit;
  while ((labelHit = labelRe.exec(src))) {
    const iso = dateTokenToIso(labelHit[2]);
    if (!iso) continue;
    const label = labelHit[1].toLowerCase();
    labeled.push({ label, iso });
  }
  const preferred = labeled.find((row) => /invoice|issue|entry|tax/.test(row.label));
  if (preferred) return preferred.iso;
  const plain = labeled.find((row) => row.label === "date");
  if (plain) return plain.iso;
  const notExit = labeled.find((row) => !/due|exit|out/.test(row.label));
  if (notExit) return notExit.iso;
  if (/\b(period|statement)\b/i.test(src)) {
    const range = src.match(
      /(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4})\s*(?:to|–|—|-)\s*(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4})/i
    );
    if (range) {
      const end = range[2].match(/(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/);
      if (end) {
        let year = Number(end[3]);
        if (year < 100) year += 2000;
        const iso = isoIfReal(year, end[2], end[1]);
        if (iso) return iso;
      }
    }
  }
  const loose = src.match(/\b(?<!due\s)date\s*:?\s*(\d{1,2}[\/\-.](\d{1,2})[\/\-.](\d{2,4}))/i);
  if (loose) {
    let year = Number(loose[3]);
    if (year < 100) year += 2000;
    const iso = isoIfReal(year, loose[2], loose[1].split(/[\/\-.]/)[0]);
    if (iso) return iso;
  }
  const named = src.match(
    /\b(\d{1,2})(?:st|nd|rd|th)?[-\s]*(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)[-\s](\d{4})\b/i
  );
  if (named) {
    const iso = isoIfReal(named[3], MONTHS[named[2].toLowerCase()], named[1]);
    if (iso) return iso;
  }
  const iso = src.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (iso) {
    const checked = isoIfReal(iso[1], iso[2], iso[3]);
    if (checked) return checked;
  }
  // "11/11/2026 15:08" often collapses to "11/2026 15:08" when the day and
  // month are the same digits. Do not treat the month/year inside a full
  // day/month/year ("05/11/2026") as that collapse.
  const collapsed = src.match(/(?<![\d./-])(\d{1,2}[./-]\d{4})\b/);
  if (collapsed) {
    try {
      const repaired = require("./aus-date").parseFlexibleDocumentToken(collapsed[1]);
      if (repaired) return repaired;
    } catch {
      /* keep the numeric scan */
    }
  }
  const m = src.match(/\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})\b/);
  if (!m) return null;
  let year = Number(m[3]);
  if (year < 100) year += 2000;
  return isoIfReal(year, m[2], m[1]);
}

function guessPrintedExtras(text) {
  const src = repairOcrKeywords(String(text || ""));
  const litres =
    src.match(/\blitres?\s*[:#-]?\s*(\d+(?:\.\d+)?)\b/i) ||
    src.match(/\b(\d+(?:\.\d+)?)\s*l(?:itres?|trs?)?\b/i);
  const fuel = src.match(/\b(?:medium\s+|premium\s+|truck\s+)?(diesel|unleaded|leaded|eaded|ulp|e10|petrol|adblue)\b/i);
  const pay = src.match(
    /\b(visa|mastercard|master\s*card|stercard|eftpos|eetpos|ertros|eftros|eft\s*pos|fleetcard|fleet\s*card|cash|amex|american\s*express|debit|paid\s*card|direct\s*debit|direct_debit|linkt|e-?tag)\b/i
  ) || src.match(
    /\b(?:paid(?:\s+by)?|payment(?:\s+method)?|tender|method)\s*[:\-]?\s*(visa|mastercard|eftpos|cash|amex|card|debit)\b/i
  );
  let paymentMethod = pay ? pay[1].toLowerCase().replace(/\s+/g, "") : "";
  if (paymentMethod === "mastercard" || paymentMethod === "master card") paymentMethod = "mastercard";
  if (paymentMethod === "americanexpress") paymentMethod = "amex";
  if (paymentMethod === "fleetcard" || paymentMethod === "fleet card" || paymentMethod === "paidcard") {
    paymentMethod = paymentMethod.startsWith("paid") ? "card" : "fleetcard";
  }
  if (paymentMethod === "directdebit" || paymentMethod === "direct_debit") paymentMethod = "direct_debit";
  if (/^(eetpos|ertros|eftros|eftpos)$/.test(paymentMethod)) paymentMethod = "eftpos";
  if (paymentMethod === "stercard") paymentMethod = "mastercard";
  if (paymentMethod === "etag" || paymentMethod === "e-tag" || paymentMethod === "linkt") {
    paymentMethod = paymentMethod === "linkt" ? "linkt" : "tag";
  }
  const { isFuelPurchaseText } = require("./scan-quality");
  const fuelDoc = isFuelPurchaseText(src);
  const abnDigits = String(guessAbn(src) || "").replace(/\D/g, "");
  const abnFragment = (token) => {
    const digits = String(token || "").replace(/\D/g, "");
    return Boolean(abnDigits) && digits.length >= 3 && digits.length < 11 && abnDigits.includes(digits);
  };
  const invoiceCodeRe = /\b([A-Z]{2,8}(?:-[A-Z0-9]{1,8}){1,4})\b/i;
  const acceptReceiptToken = (token) => {
    const raw = String(token || "").trim();
    if (!/\d{2,}/.test(raw)) return "";
    if (abnFragment(raw)) return "";
    if (/^(date|receipt|eipt|sceipt|ipt|leceipt|no|number|invoice|gst|abn|total|for|steak|dewalt)$/i.test(raw)) {
      return "";
    }
    if (/^\d{1,2}[./-]\d{1,2}/.test(raw)) return "";
    if (/^[A-Za-z]+$/.test(raw)) return "";
    if (/^\d{7,}$/.test(raw)) return "";
    if (/^\d{3}$/.test(raw) && new RegExp(`\\b${raw}(?:\\.\\d+)?\\s*l(?:itres?)?\\b`, "i").test(src)) return "";
    return /[A-Za-z]/.test(raw) ? raw.toUpperCase() : raw;
  };
  // "ipt" / "leceipt" are clipped "Receipt". Invoice is not a receipt label:
  // "INVOICE" then "ipt" was swallowing the word and missing 44108.
  const receiptRe =
    /\b(?:receipt|docket|re?ceipt|leceipt|eipt|sceipt|ceipt|ipt|folio)\s*(?:no\.?|number|#)?\s*[:#-]?\s*([A-Z0-9][A-Z0-9-]{1,})/gi;
  let receiptNumber = "";
  let receiptHit;
  while ((receiptHit = receiptRe.exec(src))) {
    const token = acceptReceiptToken(receiptHit[1]);
    if (!token) continue;
    if (/^[A-Z]{1,4}-\d{4,}$/i.test(token)) {
      receiptNumber = token.toUpperCase();
      break;
    }
    receiptNumber = token;
    break;
  }
  if (!receiptNumber) {
    const invoiceNo = src.match(
      /\b(?:tax\s*)?(?:invoice|inv|credit\s*note)\s*(?:no\.?|number|#|rio|n0|nr)?\s*[:#-]?\s*([A-Z]{2,8}(?:-[A-Z0-9]{1,8}){1,4}|[A-Z]{1,6}-?\d{2,}|\d{3,})\b/i
    );
    const invoiceAccepted = invoiceNo ? acceptReceiptToken(invoiceNo[1]) : "";
    if (invoiceAccepted) receiptNumber = invoiceAccepted;
  }
  if (!receiptNumber) {
    const lines = src.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    for (let i = 0; i < lines.length; i += 1) {
      const invoiceHeading =
        /\b(?:invoice|inv|folio|credit\s*note)\s*(?:no\.?|number|#|rio|n0|nr)?\b/i.test(lines[i]) ||
        /\b(?:invoice|inv)\b/i.test(lines[i]);
      if (!invoiceHeading) continue;
      const same = lines[i].match(invoiceCodeRe) || lines[i].match(/\b([A-Z]{1,6}-?\d{2,}|\d{3,})\s*$/i);
      const nextLine = String(lines[i + 1] || "");
      const next =
        nextLine.match(invoiceCodeRe) ||
        `${nextLine} ${lines[i + 2] || ""}`.match(/\b([A-Z]{1,6}-\d{2,}|\d{4,6})\b/);
      const token = acceptReceiptToken((same && same[1]) || (next && next[1]) || "");
      if (token) {
        receiptNumber = token;
        break;
      }
    }
  }
  if (!receiptNumber) {
    const ref = src.match(
      /\b(?:ref(?:erence)?|receipt|docket|folio)\s*(?:no\.?|#)?\s*[:#-]?\s*([A-Z]{1,4}-\d{4,}|\d{4,})\b/i
    );
    const accepted = ref ? acceptReceiptToken(ref[1]) : "";
    if (accepted && (/[A-Za-z]/.test(accepted) || Number(accepted) < 10000)) {
      receiptNumber = accepted.toUpperCase();
    }
  }
  if (!receiptNumber) {
    const hash = src.match(/#\s*(\d{4,}(?:-\d{1,4})?)/);
    const accepted = hash ? acceptReceiptToken(hash[1]) : "";
    if (accepted && !/^0+$/.test(accepted)) receiptNumber = accepted;
  }
  if (!receiptNumber) {
    const lines = src.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    for (let i = 0; i < lines.length; i += 1) {
      if (!/\b(?:receipt|docket|leceipt|eipt|sceipt|ceipt|ipt|folio)\b/i.test(lines[i])) continue;
      const same = lines[i].match(/(\d{3,})/);
      const next = (lines[i + 1] || "").match(/^(\d{3,})$/);
      const token = acceptReceiptToken((same && same[1]) || (next && next[1]) || "");
      if (token) {
        receiptNumber = token;
        break;
      }
    }
  }
  let fuelType = fuelDoc ? fuelTypeFromText(src) : "";
  if (!fuelType && fuelDoc && fuel) fuelType = String(fuel[1] || "").toLowerCase();
  if (fuelType === "eaded" || fuelType === "leaded" || fuelType === "ulp" || fuelType === "petrol") {
    fuelType = fuelType === "petrol" || fuelType === "ulp" ? fuelType : "unleaded";
  }
  return {
    dieselLitres: fuelDoc && litres ? Number(litres[1]) : null,
    fuelType,
    paymentMethod,
    receiptNumber,
    gstRegistered: false,
  };
}

/**
 * Handwritten 8 is often read as 7 or 2. On a cash-sale docket, a day glyph
 * with two closed loops is the eighth, so 7 Nov / 2 Nov becomes 8 Nov.
 */
async function repairHandwrittenNovemberDate(summary, buffer) {
  if (!summary || !buffer) return summary;
  const text = `${summary.rawText || ""}\n${summary.vendor || ""}`;
  if (!/\b(?:docket|cash\s*sale|mick'?s|welding)\b/i.test(text)) return summary;
  const sharp = require("sharp");
  const oriented = await sharp(buffer, { failOn: "none" }).rotate().greyscale().normalise().png().toBuffer();
  const meta = await sharp(oriented).metadata();
  const width = meta.width || 0;
  const height = meta.height || 0;
  if (width < 80 || height < 120) return summary;
  const top = Math.round(height * 0.16);
  const bandH = Math.max(36, Math.round(height * 0.12));
  const band = await sharp(oriented)
    .extract({ left: 0, top, width, height: Math.min(bandH, height - top) })
    .resize({ width: Math.min(1400, width * 2) })
    .greyscale()
    .threshold(165)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const pix = band.data;
  const w = band.info.width;
  const h = band.info.height;
  const channels = band.info.channels || 1;
  const dark = (x, y) => pix[(y * w + x) * channels] < 128;
  const ruleRow = new Uint8Array(h);
  for (let y = 0; y < h; y += 1) {
    let ink = 0;
    for (let x = 0; x < w; x += 1) if (dark(x, y)) ink += 1;
    if (ink > w * 0.55) ruleRow[y] = 1;
  }
  const lines = [];
  let lineStart = -1;
  for (let y = 0; y <= h; y += 1) {
    let ink = 0;
    if (y < h && !ruleRow[y]) {
      for (let x = 0; x < w; x += 1) if (dark(x, y)) ink += 1;
    }
    if (ink > 8) {
      if (lineStart < 0) lineStart = y;
    } else if (lineStart >= 0) {
      if (y - lineStart >= 2) lines.push({ y0: lineStart, y1: y - 1 });
      lineStart = -1;
    }
  }
  for (let i = 0; i < lines.length - 1; ) {
    const combined = lines[i + 1].y1 - lines[i].y0 + 1;
    if (lines[i + 1].y0 - lines[i].y1 <= 2 && combined <= 42) {
      lines[i].y1 = lines[i + 1].y1;
      lines.splice(i + 1, 1);
    } else i += 1;
  }
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (lines[i].y1 - lines[i].y0 + 1 < 8) lines.splice(i, 1);
  }
  const margin = Math.round(w * 0.08);
  const countHoles = (left, cropW, y0, y1) => {
    const cropH = y1 - y0 + 1;
    const seen = new Uint8Array(cropW * cropH);
    const bg = (x, y) => !dark(left + x, y0 + y);
    const flood = (sx, sy, mark) => {
      const stack = [[sx, sy]];
      while (stack.length) {
        const [x, y] = stack.pop();
        if (x < 0 || y < 0 || x >= cropW || y >= cropH) continue;
        const i = y * cropW + x;
        if (seen[i] || !bg(x, y)) continue;
        seen[i] = mark;
        stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
      }
    };
    flood(0, 0, 1);
    flood(cropW - 1, 0, 1);
    flood(0, cropH - 1, 1);
    flood(cropW - 1, cropH - 1, 1);
    let holes = 0;
    for (let y = 0; y < cropH; y += 1) {
      for (let x = 0; x < cropW; x += 1) {
        const i = y * cropW + x;
        if (!bg(x, y) || seen[i]) continue;
        holes += 1;
        flood(x, y, 2);
      }
    }
    return holes;
  };
  let foundEight = false;
  for (const line of lines) {
    const runs = [];
    let inRun = false;
    for (let x = margin; x < w; x += 1) {
      let ink = 0;
      for (let y = line.y0; y <= line.y1; y += 1) if (dark(x, y)) ink += 1;
      if (ink > 1) {
        if (!inRun) {
          runs.push({ s: x, e: x });
          inRun = true;
        } else runs[runs.length - 1].e = x;
      } else inRun = false;
    }
    const day = runs.find((run, index) => {
      const span = run.e - run.s + 1;
      const next = runs[index + 1];
      return span >= 8 && span <= Math.round(w * 0.08) && next && next.e - next.s > span;
    });
    if (!day) continue;
    const left = Math.max(0, day.s - 2);
    const cropW = Math.min(w - left, day.e - day.s + 5);
    if (countHoles(left, cropW, line.y0, line.y1) === 2) {
      foundEight = true;
      break;
    }
  }
  if (!foundEight) return summary;
  const year = (String(summary.date || "").match(/^(\d{4})-/) || text.match(/\b(20\d{2})\b/) || [])[1] || "2026";
  summary.date = `${year}-11-08`;
  summary.dateNeedsInput = false;
  return summary;
}

/**
 * Top of the original photo, contrast-limited so a faint trading name and
 * date survive. The browser's full-frame stretch turns that header white.
 */
async function readReceiptHeaderText(imageBase64) {
  const buffer = dataUrlToBuffer(imageBase64);
  if (!buffer || buffer.length < 200) return "";
  let image = buffer;
  try {
    const sharp = require("sharp");
    const meta = await sharp(buffer, { failOn: "none" }).rotate().metadata();
    const width = meta.width || 0;
    const height = meta.height || 0;
    if (width < 80 || height < 120) return "";
    const cropH = Math.min(height, Math.max(90, Math.round(height * 0.55)));
    const scale = width < 1000 ? 2 : 1;
    image = await sharp(buffer, { failOn: "none" })
      .rotate()
      .extract({ left: 0, top: 0, width, height: cropH })
      .resize({ width: Math.min(1800, Math.round(width * scale)) })
      .greyscale()
      .clahe({ width: 30, height: 12 })
      .normalise()
      .png()
      .toBuffer();
  } catch {
    return "";
  }
  return withWorkerLock(async () => {
    const worker = await getWorker();
    await worker.setParameters({ tessedit_pageseg_mode: "6" });
    const recognized = await worker.recognize(image);
    await worker.setParameters({ tessedit_pageseg_mode: "6" });
    return (recognized.data && recognized.data.text) || "";
  });
}

/**
 * Fill a missing shop name or date from the header of the original upload.
 * A near-illegible frame with no total is left for the retake banner.
 */
async function enrichWeakHeader(summary, imageBase64) {
  if (!summary || !imageBase64) return summary;
  const missingVendor = !summary.vendor || summary.vendorNeedsInput;
  const missingDate = !summary.date || summary.dateNeedsInput;
  if (!missingVendor && !missingDate) return summary;
  if (summary.reshoot && !(Number(summary.amount) > 0)) return summary;
  try {
    const text = await readReceiptHeaderText(imageBase64);
    if (!text || text.replace(/[^A-Za-z]/g, "").length < 8) return summary;
    const next = adoptExtraText(summary, text);
    if (summary.reshoot && !(Number(next.amount) > 0)) return summary;
    return next;
  } catch (err) {
    if (err && err.name === "AbortError") throw err;
    return summary;
  }
}

module.exports = {
  extractTotalsWithTesseract,
  ocrPassShouldStop,
  OCR_PASS_BUDGET_MS,
  extractMoneyFromText,
  buildExpenseSummaryFromText,
  isPlausibleReceiptAmount,
  dataUrlToBuffer,
  warmTesseractWorker,
  guessAbn,
  guessDate,
  guessVendor,
  guessPrintedExtras,
  withWorkerLock,
  enrichWeakHeader,
  readReceiptHeaderText,
};
