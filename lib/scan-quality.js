/**
 * Shared scan sanity checks: fuel litres, credit-note sign, and the
 * compliance flag when a read is too weak to call "Within ATO policy".
 */

const { isGarbageVendorName } = require("./ocr-keywords");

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
  if (ocr.dateUnsure === true) reasons.push("date needs a check");
  if (ocr.vendorNeedsInput === true) reasons.push("vendor not read");
  if (ocr.amountNeedsCheck === true) reasons.push("total needs a check");
  if (ocr.fuelPriceOutOfRange === true) reasons.push("fuel price per litre is outside $1–$4");
  if (ocr.totalEqualsGst === true) reasons.push("total equals the GST line");
  if (ocr.gstUnsure === true) reasons.push("GST needs a check");
  if (ocr.gstTotalMismatch === true) reasons.push("GST does not match the total");
  if (ocr.lineItemTotalMismatch === true) reasons.push("line items do not match the total");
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

/** Explicit supplier wording that GST was not charged. */
function receiptSaysNotGstRegistered(text) {
  return /\bnot\s+(?:gst[\s-]*)?registered(?:\s+for\s+gst)?\b|\bno\s+gst\s+(?:has\s+been\s+|was\s+)?charged\b|\bno\s+gst\s+charged\b|\bgst[\s-]*free\s+supplier\b/i.test(
    String(text || "")
  );
}

function scanGstText(ocr = {}) {
  return `${(ocr && ocr.rawText) || ""}\n${(ocr && ocr.rawTextPreview) || ""}\n${(ocr && ocr.notes) || ""}\n${(ocr && ocr.vendor) || ""}`;
}

function applyNotGstRegistered(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  if (!receiptSaysNotGstRegistered(scanGstText(ocr))) return ocr;
  ocr.gstRegistered = false;
  const gst = Number(ocr.gstAmount != null ? ocr.gstAmount : ocr.gst);
  if (!Number.isFinite(gst) || Math.abs(gst) < 0.005) {
    ocr.gstAmount = 0;
    ocr.gst = 0;
    ocr.gstUnsure = false;
    ocr.gstPrinted = true;
    if (ocr.fieldConfidence && ocr.fieldConfidence.gst === "low") {
      ocr.fieldConfidence = { ...ocr.fieldConfidence, gst: "high" };
    }
    const amount = Number(ocr.amount);
    if (amount > 0 && !ocr.gstTotalMismatch && !ocr.lineItemTotalMismatch) {
      ocr.amountNeedsCheck = false;
      ocr.lowConfidence = false;
      if (String(ocr.confidence || "").toLowerCase() === "low") ocr.confidence = "medium";
      if (/printed figures do not agree/i.test(String(ocr.notes || ""))) {
        ocr.notes = String(ocr.notes || "")
          .replace(/Please check the total\. The printed figures do not agree\.?/i, "")
          .replace(/^\s*—\s*|\s*—\s*$/g, "")
          .trim();
      }
    }
  }
  return ocr;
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
 * A one-digit slip on the TOTAL line ($22.60 vs the printed $22.00) loses to
 * the figure that is exactly 11 × the GST. A mixed GST-free docket is left
 * alone, and a total that is already consistent is not replaced.
 */
function snapTotalToPrintedGst({ amount, gst, candidates, lineItems, text } = {}) {
  if (hasGstFreeWording(text)) return roundMoney(amount);
  const gstAmt = roundMoney(gst);
  const current = roundMoney(amount);
  if (!(gstAmt > 0) || !(current > 0) || gstAmt >= current) return current;
  const target = roundMoney(gstAmt * 11);
  if (target == null) return current;
  if (Math.abs(current - target) <= 0.05) return current;
  const pool = [current];
  for (const value of candidates || []) pool.push(roundMoney(value));
  for (const item of lineItems || []) pool.push(roundMoney(item && item.amount));
  let best = null;
  let gap = Infinity;
  for (const value of pool) {
    if (!(value > gstAmt)) continue;
    const delta = Math.abs(value - target);
    if (delta < gap) {
      gap = delta;
      best = value;
    }
  }
  if (best == null || gap > 0.05) return current;
  if (Math.abs(best - current) / current > 0.08) return current;
  return best;
}

/**
 * When litres × unit price misses the total by one misread digit
 * (339 L × $2.090 vs $689.70), use the litres that fit the total.
 */
/** Australian bowser prices sit roughly between $1.00/L and $4.00/L. */
const FUEL_PRICE_MIN = 1;
const FUEL_PRICE_MAX = 4;

function fuelUnitPrice(total, litres) {
  const qty = Number(litres);
  const payable = Number(total);
  if (!(qty > 0) || !(payable > 0)) return null;
  return roundMoney(payable / qty);
}

function fuelPriceOutOfRange(total, litres) {
  const unit = fuelUnitPrice(total, litres);
  if (unit == null) return false;
  return unit < FUEL_PRICE_MIN || unit > FUEL_PRICE_MAX;
}

/**
 * Recover a fuel total from litres × pump price when OCR drops or adds a digit
 * ($8.00 or $774.00 instead of $77.00 on 40 L at $1.925).
 */
function recoverFuelTotalFromPump({ amount, litres, unitPrice, gst, text: _text } = {}) {
  const qty = Number(litres);
  const price = Number(unitPrice);
  const current = roundMoney(amount);
  if (!(qty > 0) || !(price >= FUEL_PRICE_MIN) || !(price <= FUEL_PRICE_MAX)) {
    return { amount: current, gst: roundMoney(gst), recovered: false };
  }
  const computed = roundMoney(qty * price);
  if (!(computed > 0)) return { amount: current, gst: roundMoney(gst), recovered: false };
  const currentBad = !(current > 0) || fuelPriceOutOfRange(current, qty);
  const computedOk = !fuelPriceOutOfRange(computed, qty);
  if (currentBad && computedOk) {
    const nextGst =
      gst != null && Math.abs(Number(gst) - computed / 11) <= 0.08
        ? roundMoney(gst)
        : roundMoney(computed / 11);
    return { amount: computed, gst: nextGst, recovered: true };
  }
  if (current && Math.abs(current - computed) <= Math.max(0.08, computed * 0.02)) {
    return { amount: current, gst: roundMoney(gst), recovered: false };
  }
  return { amount: current, gst: roundMoney(gst), recovered: false };
}

function pumpPriceFromText(text) {
  const src = String(text || "");
  const hit =
    src.match(/\b(?:diesel|unleaded|ulp|petrol)[^\n]{0,24}?(\d+(?:\.\d+)?)\s*l(?:itres?)?\s*(?:@\s*)?(\d+\.\d{2,3})\b/i) ||
    src.match(/\b(\d+(?:\.\d+)?)\s*l(?:itres?)?\s*(?:@\s*)?(\d+\.\d{2,3})\b/i);
  if (!hit) return null;
  const litres = Number(hit[1]);
  const price = Number(hit[2]);
  if (!(litres > 0) || !(price > 0)) return null;
  return { litres, price };
}

/**
 * Single-item / fuel dockets should show GST of $0 or about total/11.
 * Mixed GST-free food lines are left alone. $198 GST on a $3,407 total is 5.8%.
 */
function gstTotalMismatch(amount, gst, text) {
  if (hasGstFreeWording(text)) return false;
  const total = roundMoney(amount);
  const tax = roundMoney(gst);
  if (!(Math.abs(total) > 0) || tax == null) return false;
  if (Math.abs(tax) < 0.005) return false;
  const expected = roundMoney(Math.abs(total) / 11);
  if (expected == null) return false;
  const tol = Math.max(0.12, Math.abs(total) * 0.02);
  return Math.abs(Math.abs(tax) - expected) > tol;
}

function applyGstTotalSanity(ocr = {}) {
  if (!ocr || typeof ocr !== "object") return ocr;
  const lineText = (ocr.lineItems || [])
    .map((row) => (row && (row.description || row.label)) || row || "")
    .join("\n");
  const text = `${ocr.vendor || ""}\n${ocr.description || ""}\n${ocr.rawText || ""}\n${ocr.rawTextPreview || ""}\n${lineText}`;
  const gst = ocr.gstAmount != null ? ocr.gstAmount : ocr.gst;
  if (!gstTotalMismatch(ocr.amount, gst, text)) {
    ocr.gstTotalMismatch = false;
    return ocr;
  }
  ocr.gstTotalMismatch = true;
  ocr.amountNeedsCheck = true;
  ocr.gstUnsure = true;
  ocr.lowConfidence = true;
  ocr.confidence = "low";
  ocr.fieldConfidence = { ...(ocr.fieldConfidence || {}), amount: "low", gst: "low" };
  const warning = `GST $${Math.abs(Number(gst)).toFixed(2)} does not match the total $${Math.abs(Number(ocr.amount)).toFixed(2)} (expected about $${(Math.abs(Number(ocr.amount)) / 11).toFixed(2)}). Check the amount and GST before saving.`;
  if (!String(ocr.notes || "").includes("does not match the total")) {
    ocr.notes = [warning, ocr.notes].filter(Boolean).join(" — ");
  }
  return ocr;
}

function applyFuelPriceGuardrail(ocr = {}) {
  if (!ocr || typeof ocr !== "object") return ocr;
  const text = `${ocr.vendor || ""}\n${ocr.description || ""}\n${ocr.rawText || ""}\n${ocr.rawTextPreview || ""}`;
  if (!isFuelPurchaseText(text) && !(Number(ocr.dieselLitres) > 0)) return ocr;
  const pump = pumpPriceFromText(text);
  const litres = Number(ocr.dieselLitres) > 0 ? Number(ocr.dieselLitres) : pump && pump.litres;
  if (pump && litres > 0) {
    const recovered = recoverFuelTotalFromPump({
      amount: ocr.amount,
      litres,
      unitPrice: pump.price,
      gst: ocr.gstAmount != null ? ocr.gstAmount : ocr.gst,
      text,
    });
    if (recovered.recovered) {
      ocr.amount = recovered.amount;
      ocr.gst = recovered.gst;
      ocr.gstAmount = recovered.gst;
      ocr.dieselLitres = litres;
      ocr.amountNeedsCheck = false;
      ocr.fuelPriceOutOfRange = false;
    }
  }
  if (!(litres > 0) || !totalWasRead(ocr.amount)) return ocr;
  if (!fuelPriceOutOfRange(ocr.amount, litres)) return ocr;
  ocr.amountNeedsCheck = true;
  ocr.gstUnsure = true;
  ocr.fuelPriceOutOfRange = true;
  ocr.lowConfidence = true;
  ocr.confidence = "low";
  ocr.fieldConfidence = { ...(ocr.fieldConfidence || {}), amount: "low", gst: "low" };
  const unit = fuelUnitPrice(ocr.amount, litres);
  const warning = `Fuel total looks wrong for ${litres} L (${unit != null ? `$${unit.toFixed(2)}/L` : "unit price unknown"}). Check the dollar amount before saving.`;
  ocr.notes = [warning, ocr.notes].filter(Boolean).join(" — ");
  return ocr;
}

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
  const gstAmtEarly = Number(summary.gst || summary.gstAmount);
  const gstAgreesEarly = amount > 0 && gstAmtEarly > 0 && Math.abs(amount / 11 - gstAmtEarly) <= 0.08;
  if (labeled && amount > 0 && words.length >= 4 && (amount >= 10 || totalLabelMatchesAmount(text, amount))) {
    // A faded photo can still print TOTAL beside a guessed figure. Keep the
    // read only when GST, a real shop, or a matching TOTAL line backs it up.
    if (
      ocrTextIsNonsense(text) &&
      !gstAgreesEarly &&
      (isGarbageVendorName(summary.vendor) || !summary.vendor)
    ) {
      return true;
    }
    return false;
  }
  if (labeled && amount > 0 && amount < 10 && !totalLabelMatchesAmount(text, amount)) return true;
  if (letters.length < 12 && !(amount > 0)) return false;
  const gstAmt = Number(summary.gst || summary.gstAmount);
  const gstAgrees = amount > 0 && gstAmt > 0 && Math.abs(amount / 11 - gstAmt) <= 0.08;
  if (gstAgrees && !isGarbageVendorName(summary.vendor) && realWords(text).length >= 4) return false;
  if (!labeled && amount >= 500) return true;
  if (!labeled && amount > 0 && amount < 10 && !/\$\s*\d+\.\d{2}/.test(text)) return true;
  if (!labeled && amount > 0 && amount < 15 && solid.length < 4) return true;
  if (!labeled && amount > 0 && words.length < 6) return true;
  if (!labeled && !(amount > 0) && letters.length >= 12) {
    if (words.length <= 6) return true;
    if (isGarbageVendorName(summary.vendor) || isGarbageVendorName(summary.entity)) return true;
    if (ocrTextIsNonsense(text)) return true;
  }
  return false;
}

function tokenIsNonsense(word) {
  const letters = String(word || "").replace(/[^A-Za-z]/g, "");
  if (letters.length < 6) return false;
  if (/ii[bcdfghjklmnpqrstvwxyz]/i.test(letters)) return true;
  if (/[^aeiou]{5,}/i.test(letters)) return true;
  const vowels = (letters.match(/[aeiou]/gi) || []).length;
  return letters.length >= 8 && vowels / letters.length < 0.25;
}

/** Long OCR tokens that are not words, or a bracket shard beside one. */
function ocrTextIsNonsense(text) {
  const tokens = String(text || "").split(/\s+/).filter(Boolean);
  const long = tokens.map((token) => token.replace(/[^A-Za-z]/g, "")).filter((word) => word.length >= 4);
  if (!long.length) return false;
  const nonsense = long.filter(tokenIsNonsense);
  const shard = tokens.some((token) => /[()[\]{}]/.test(token) && token.replace(/[^A-Za-z]/g, "").length <= 2);
  if (shard && nonsense.length) return true;
  const short = tokens.filter((token) => token.replace(/[^A-Za-z]/g, "").length <= 2).length;
  if (tokens.length >= 8 && short / tokens.length >= 0.45) return true;
  const repeated = tokens.filter((token) => /([A-Za-z])\1{2,}/.test(token)).length;
  if (repeated >= 1 && String(text || "").replace(/\s+/g, " ").trim().length < 80) return true;
  return nonsense.length >= 1 && nonsense.length / long.length >= 0.34;
}

const KNOWN_SHORT_SHOPS =
  /^(woolworths|coles|aldi|officeworks|bunnings|shell|ampol|caltex|bp|7-eleven|7 eleven|united|iga|liberty|bp connect)$/i;

function blankVendorFields(ocr) {
  ocr.vendor = "";
  ocr.entity = "";
  ocr.payer = "";
  ocr.vendorNeedsInput = true;
}

/**
 * Drop a nonsense shop name, and a one-word guess when the total, date and
 * ABN were all unread. A real multi-word name is left for the driver.
 */
function clearUngroundedVendor(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  const vendor = String(ocr.vendor || ocr.entity || ocr.payer || "").trim();
  if (!vendor) return ocr;
  const garbage =
    isGarbageVendorName(vendor) ||
    isGarbageVendorName(ocr.vendor) ||
    isGarbageVendorName(ocr.entity);
  const hasTotal = totalWasRead(ocr.amount);
  const hasDate = Boolean(ocr.date);
  const hasAbn = String(ocr.vendorAbn || "").replace(/\D/g, "").length === 11;
  const tokens = vendor.split(/\s+/).filter((token) => token.replace(/[^A-Za-z]/g, "").length >= 3);
  const ungrounded =
    !hasTotal &&
    !hasDate &&
    !hasAbn &&
    !KNOWN_SHORT_SHOPS.test(vendor) &&
    (tokens.length <= 1 || isGarbageVendorName(vendor));
  if (!garbage && !ungrounded) return ocr;
  blankVendorFields(ocr);
  return ocr;
}

/**
 * Near-illegible photos (no total, nonsense OCR) ask for a retake and drop
 * the guessed vendor. A "couldn't read" result drops an ungrounded vendor
 * such as a one-word hallucination when nothing else was read.
 */
function settleUnreadScan(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  const text = `${ocr.rawText || ""}\n${ocr.rawTextPreview || ""}`;
  const letters = text.replace(/[^A-Za-z]/g, "");
  const hasTotal = totalWasRead(ocr.amount);
  const already =
    Boolean(ocr.reshoot) || /too blurry\/faded to read/i.test(String(ocr.notes || ocr.ocrError || ""));
  const nearIllegible =
    !hasTotal &&
    letters.length >= 12 &&
    (isGarbageVendorName(ocr.vendor) || isGarbageVendorName(ocr.entity) || ocrTextIsNonsense(text));
  // A faded docket can still invent a large unlabeled figure ($3,407). The
  // Night Owl check already treats that as a retake; apply it even when a
  // total was guessed so Approve cannot save the bogus amount.
  const nonsenseTotal = hasTotal && scanNeedsReshoot(ocr);
  if (nearIllegible || nonsenseTotal || (already && !hasTotal) || (already && nonsenseTotal)) {
    ocr.reshoot = true;
    ocr.ocrSource = "unreadable";
    ocr.amount = null;
    ocr.gst = null;
    ocr.gstAmount = null;
    ocr.candidateAmounts = [];
    ocr.lineItems = [];
    ocr.description = "";
    ocr.confidence = "low";
    ocr.lowConfidence = true;
    ocr.notes = RESHOOT_NOTE;
    ocr.date = null;
    ocr.dateNeedsInput = true;
    blankVendorFields(ocr);
    return ocr;
  }
  const unreadable =
    ocr.ocrSource === "unreadable" ||
    /Couldn't read this receipt/i.test(String(ocr.notes || ocr.ocrError || ""));
  if (unreadable) {
    ocr.date = null;
    ocr.dateNeedsInput = true;
    clearUngroundedVendor(ocr);
  } else if (!hasTotal) {
    const garbageVendor = isGarbageVendorName(ocr.vendor) || isGarbageVendorName(ocr.entity);
    const nonsense = ocrTextIsNonsense(text);
    if (garbageVendor || nonsense) clearUngroundedVendor(ocr);
    if (ocr.date && (garbageVendor || nonsense)) {
      ocr.date = null;
      ocr.dateNeedsInput = true;
    }
  } else if (isGarbageVendorName(ocr.vendor) || isGarbageVendorName(ocr.entity)) {
    clearUngroundedVendor(ocr);
  }
  return ocr;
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

function pricedPurchaseLines(ocr) {
  const { dedupePurchaseLines } = require("./expense-total");
  return dedupePurchaseLines(ocr && ocr.lineItems).filter((row) => Number(row && row.amount) > 0);
}

function looksTaxableReceipt(ocr) {
  const text = `${(ocr && ocr.rawText) || ""}\n${(ocr && ocr.rawTextPreview) || ""}\n${(ocr && ocr.vendor) || ""}`;
  if (receiptSaysNotGstRegistered(text) || (ocr && ocr.gstRegistered === false && receiptSaysNotGstRegistered(scanGstText(ocr)))) {
    return false;
  }
  if (hasGstFreeWording(text) && !/\bgst\b[^-\n]{0,12}\$?\s*\d/i.test(text)) return false;
  if (ocr && ocr.gstRegistered === true) return true;
  if (/\btax\s*invoice\b/i.test(text)) return true;
  if (/\babn\b/i.test(text) && /\bgst\b/i.test(text)) return true;
  return false;
}

function lineItemTotalCheck(ocr = {}) {
  const lines = pricedPurchaseLines(ocr);
  const amount = Math.abs(Number(ocr.amount));
  const sum = roundMoney(lines.reduce((acc, row) => acc + Number(row.amount), 0)) || 0;
  if (!lines.length || !(amount > 0) || !(sum > 0)) {
    return { mismatch: false, sum, total: Number.isFinite(amount) ? amount : 0, tolerance: 0.05 };
  }
  const gst = Math.abs(Number(ocr.gstAmount != null ? ocr.gstAmount : ocr.gst) || 0);
  const tolerance = Math.max(0.05, lines.length * 0.02);
  const matches =
    Math.abs(sum - amount) <= tolerance ||
    (gst > 0 && Math.abs(sum + gst - amount) <= tolerance) ||
    (gst > 0 && Math.abs(sum - (amount - gst)) <= tolerance);
  return { mismatch: !matches, sum, total: amount, tolerance };
}

function applyLineItemTotalCheck(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  const check = lineItemTotalCheck(ocr);
  ocr.lineItemSum = check.sum;
  ocr.lineItemTotal = check.total;
  ocr.lineItemTotalMismatch = Boolean(check.mismatch);
  if (check.mismatch) {
    ocr.amountNeedsCheck = true;
    ocr.lineItemMismatchWarning = `Line items add to $${check.sum.toFixed(2)} but the receipt total is $${check.total.toFixed(2)}.`;
    if (!String(ocr.notes || "").includes("Line items add to")) {
      ocr.notes = [ocr.lineItemMismatchWarning, ocr.notes].filter(Boolean).join(" — ");
    }
  } else {
    ocr.lineItemMismatchWarning = "";
  }
  return ocr;
}

/**
 * Light/medium faded scans can keep Approve enabled after a bad total or GST.
 * Block one-click save when the money fields do not reconcile. Clear receipts
 * with matching totals stay one-click.
 */
function applyApproveGate(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  if (ocr.reshoot) {
    ocr.approveBlocked = true;
    ocr.approveBlockReason = RESHOOT_NOTE;
    return ocr;
  }
  applyNotGstRegistered(ocr);
  applyLineItemTotalCheck(ocr);
  const reasons = [];
  const amount = Number(ocr.amount);
  const gst = Number(ocr.gstAmount != null ? ocr.gstAmount : ocr.gst);
  if (ocr.lineItemTotalMismatch) {
    const payable = Math.abs(amount);
    reasons.push(`total $${payable.toFixed(2)} does not match the line items ($${Number(ocr.lineItemSum).toFixed(2)})`);
    ocr.amountNeedsCheck = true;
  }
  if (ocr.gstTotalMismatch) reasons.push("GST does not match the total");
  if (
    amount > 0 &&
    (!Number.isFinite(gst) || Math.abs(gst) < 0.005) &&
    looksTaxableReceipt(ocr) &&
    !receiptSaysNotGstRegistered(scanGstText(ocr))
  ) {
    reasons.push("GST is $0.00 on a receipt that looks GST-registered");
    ocr.gstUnsure = true;
  }
  const fields = ocr.fieldConfidence || {};
  if (fields.amount === "low" || fields.gst === "low") {
    reasons.push("low confidence on the total or GST");
  } else if (
    (ocr.lowConfidence === true || String(ocr.confidence || "").toLowerCase() === "low") &&
    (ocr.amountNeedsCheck || ocr.gstUnsure || ocr.gstTotalMismatch)
  ) {
    reasons.push("low confidence on the total or GST");
  }
  if (!reasons.length) {
    ocr.approveBlocked = false;
    ocr.approveBlockReason = "";
    return ocr;
  }
  ocr.approveBlocked = true;
  ocr.approveBlockReason = `Check the flagged amounts before saving (${[...new Set(reasons)].join("; ")}).`;
  ocr.lowConfidence = true;
  ocr.confidence = ocr.confidence === "high" ? "medium" : ocr.confidence || "low";
  ocr.fieldConfidence = { ...fields, amount: fields.amount || "low", gst: fields.gst || "low" };
  if (!String(ocr.notes || "").includes("Check the flagged amounts")) {
    ocr.notes = [ocr.approveBlockReason, ocr.notes].filter(Boolean).join(" — ");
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
  snapTotalToPrintedGst,
  repairLitresAgainstPrice,
  recoverFuelTotalFromPump,
  applyFuelPriceGuardrail,
  applyGstTotalSanity,
  gstTotalMismatch,
  fuelPriceOutOfRange,
  scanNeedsReshoot,
  ocrTextIsNonsense,
  clearUngroundedVendor,
  settleUnreadScan,
  resolveConfirmDate,
  stampMissingDate,
  hasGstFreeWording,
  receiptSaysNotGstRegistered,
  applyNotGstRegistered,
  lineItemTotalCheck,
  applyLineItemTotalCheck,
  applyApproveGate,
};
