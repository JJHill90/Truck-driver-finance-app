/**
 * Tax-invoice parser for income scans (Suite and Hub).
 *
 * A "TAX INVOICE" with a From / To layout is not a payslip. The payer is the
 * bill-to party, the document date is the issue date (not the due date), and
 * GST is the dollar amount on the GST line (not the "10%" rate).
 *
 * Fuel dockets also print "TAX INVOICE" without a bill-to party. Those stay
 * expense receipts — this detector requires a From/To (or invoice-number + To)
 * layout.
 */

const { getFinancialYearForDate } = require("./ato-standards");
const { guessAbn } = require("./local-receipt-ocr");
const { cleanPartyName, looksLikeDocumentHeading } = require("./ocr-keywords");

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function parseMoney(raw) {
  if (raw == null) return null;
  const s = String(raw).replace(/[$,\s]/g, "");
  if (!s || /%$/.test(String(raw).trim())) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return null;
  if (Number.isInteger(n) && n >= 1900 && n <= 2100 && !String(raw).includes(".")) return null;
  return round2(n);
}

/** AU day/month token → ISO. Does not rewrite a plausible year. */
function parseAuDateToken(token) {
  const compact = String(token || "").match(/^(\d{2})(\d{2})(\d{4})$/);
  if (compact) {
    return parseAuDateToken(`${compact[1]}/${compact[2]}/${compact[3]}`);
  }
  // "11/11/2026" often collapses to "11/2026" when the repeated day/month is dropped.
  const collapsed = String(token || "").match(/^(\d{1,2})[./-](\d{4})$/);
  if (collapsed) {
    const n = Number(collapsed[1]);
    const year = Number(collapsed[2]);
    if (n >= 1 && n <= 12 && year >= 1990 && year <= 2100) {
      return parseAuDateToken(`${String(n).padStart(2, "0")}/${String(n).padStart(2, "0")}/${year}`);
    }
  }
  const isoMatch = String(token || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31 && year >= 1990) {
      const value = `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
      const check = new Date(`${value}T00:00:00`);
      if (!Number.isNaN(check.getTime()) && check.getMonth() + 1 === month && check.getDate() === day) return value;
    }
  }
  const named = String(token || "").match(
    /(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{4})/i
  );
  if (named) {
    const months = {
      jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
    };
    const month = months[named[2].slice(0, 3).toLowerCase()];
    const year = Number(named[3]);
    const day = Number(named[1]);
    if (month && day >= 1 && day <= 31 && year >= 1990) {
      const iso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      const check = new Date(`${iso}T00:00:00`);
      if (!Number.isNaN(check.getTime()) && check.getMonth() + 1 === month && check.getDate() === day) return iso;
    }
  }
  const m = String(token || "").match(/(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/);
  if (!m) return null;
  const day = Number(m[1]);
  const month = Number(m[2]);
  let year = Number(m[3]);
  if (year < 100) year += year >= 70 ? 1900 : 2000;
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1990 || year > 2100) return null;
  const iso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const check = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(check.getTime())) return null;
  if (check.getMonth() + 1 !== month || check.getDate() !== day) return null;
  return iso;
}

function cleanParty(raw) {
  return cleanPartyName(raw);
}

/**
 * True for a bill (From / To, or an invoice number plus a bill-to party).
 * Thermal fuel dockets that only say "TAX INVOICE" return false.
 */
function isTaxInvoiceText(text) {
  const src = String(text || "");
  if (/\bpayslip|pay\s*slip|payment\s*advice|gross\s*pay\b/i.test(src) && !/\binvoice\b/i.test(src)) {
    return false;
  }
  if (!/\btax\s*invoice\b|\binvoice\b/i.test(src)) return false;
  if (/\b(diesel|unleaded|\d+(?:\.\d+)?\s*l)\b/i.test(src) && !/\binvoice\s*(?:no|number|#)/i.test(src) && !/\bbill\s*to\b/i.test(src)) {
    return false;
  }
  const fuel = /\b(diesel|unleaded|pump|\d+(?:\.\d+)?\s*l)\b/i.test(src);
  const bill = /\b(?:bill\s*to|sold\s*to)\b/i.test(src);
  const due = /\bdue\s+date\b/i.test(src);
  const hasFrom = /\bfrom\b/i.test(src);
  const hasTo = /\b(?:bill\s*to|sold\s*to|\bto\s*:)/i.test(src);
  const hasNumber = /\b(?:inv(?:oice)?|haul)[\s\-:#]*\d{2,}\b/i.test(src);
  if (fuel && !bill && !due && !hasFrom) return false;
  if (hasFrom && hasTo) return true;
  if (bill && (due || hasNumber || hasFrom)) return true;
  if (hasNumber && (hasTo || hasFrom || /\babn\b/i.test(src))) return true;
  if (due && /\b(?:invoice\s*date|issue\s*date)\b/i.test(src)) return true;
  if (/\babn\b/i.test(src) && /\b(total|gst|amount)\b/i.test(src)) return true;
  return false;
}

function lineItemDescription(row) {
  if (row && typeof row === "object") return String(row.description || row.label || "").trim();
  return String(row || "").trim();
}

function isWeakInvoiceLine(desc) {
  const s = String(desc || "").trim();
  if (!s) return true;
  if (/^(?:\d+(?:\.\d+)?\s*(?:hrs?|hours?|h)\b)/i.test(s)) return true;
  if (/@$/.test(s) || /\bhrs?\s*@$/i.test(s)) return true;
  return false;
}

function lineItemsFromText(text) {
  const { parseInvoicePurchaseLines } = require("./invoice-line-normalize");
  const skip =
    /^(tax\s*invoice|from\s*:|to\s*:|bill\s*to|abn\b|date\s*:|due\b|gst\b|total\b|subtotal\b|invoice\b|pay\s*to|bsb\b|acc\b|paid\b|fleetcard|visa|eftpos|gst\s*registered|--)/i;
  const service = /\b(services?|freight|cartage|labour|labor|delivery|hours|fee|consulting fee)\b/i;
  const priced = parseInvoicePurchaseLines(text).map((row) => ({
    description: String(row.description || "").slice(0, 120),
    amount: row.amount,
  }));
  const serviceLines = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const trimmed = line.replace(/\s+/g, " ").trim();
    if (!trimmed || skip.test(trimmed)) continue;
    if (looksLikeInvoiceCode(trimmed)) continue;
    if (!/[A-Za-z]{3,}/.test(trimmed)) continue;
    if (/^\d/.test(trimmed) && !/[A-Za-z]{4,}/.test(trimmed)) continue;
    const pricedLine = /\$?\s*\d+\.\d{2}\b/.test(trimmed) && !/^(total|gst|subtotal)\b/i.test(trimmed);
    if (pricedLine || !service.test(trimmed)) continue;
    if (/\bpty\b/i.test(trimmed)) continue;
    const description = cleanInvoiceLine(trimmed).slice(0, 120);
    if (description) serviceLines.push(description);
  }
  if (priced.length) {
    return priced.slice(0, 8).map((row, index) => ({
      description: isWeakInvoiceLine(row.description) && serviceLines[index] ? serviceLines[index] : row.description,
      amount: row.amount,
    }));
  }
  return serviceLines.slice(0, 8).map((description) => ({ description, amount: null }));
}

function cleanInvoiceLine(raw) {
  let s = String(raw || "").replace(/\s+/g, " ").trim();
  s = s.replace(/\s+\$[\d,.]+(?:\s+\$[\d,.]+)*\s*$/g, "").trim();
  // Drop a trailing column quantity ("(4 trips) 4") and keep "10 h".
  s = s.replace(/\s+\d+\s*$/, (tail, offset, whole) =>
    /\(\d+\s+trips?\)\s*$/i.test(whole.slice(0, offset)) ? "" : tail
  );
  s = s.replace(/\bBrishane\b/gi, "Brisbane");
  return s.replace(/\s+/g, " ").trim();
}

/**
 * Dollar amount on a GST line. Ignores a bare "10%" rate.
 * "GST 10%    $220.00" → 220. "GST INCLUDED $80.00" → 80.
 */
function moneyTokens(blob) {
  const withoutCards = String(blob || "")
    .replace(/\*{2,}\s*\d{2,6}/g, " ")
    .replace(/\b(?:card|visa|mastercard|fleetcard|eftpos|amex)\b[^\n]{0,24}\d{3,4}/gi, " ");
  const withoutRate = withoutCards.replace(/\b\d{1,2}(?:\.\d+)?\s*%/g, " ");
  const monies = [];
  const re = /\$?\s*((?:\d{1,3}(?:,\d{3})+|\d{1,7})(?:\.\d{2})?)/g;
  let m;
  while ((m = re.exec(withoutRate))) {
    const amount = parseMoney(m[1]);
    if (amount != null && amount > 0 && amount !== 10) monies.push(amount);
  }
  return monies;
}

/**
 * Money attached to the word GST on this line only.
 * "Bread 5.50 GST 1.60" is 1.60. "50.00 GST component" is 50.
 * "Not GST registered" and "GST-free 12.00" contribute nothing.
 * "GST 0.00" is a real zero, not a missing figure.
 */
function gstMoneyTokens(blob) {
  const found = [];
  const re = /\$?\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})?)/g;
  let match;
  while ((match = re.exec(String(blob || "")))) {
    const raw = match[1];
    const amount = parseMoney(raw);
    if (amount == null) continue;
    // A bare 10 with no cents is the GST rate, not $10.00.
    if (amount === 10 && !/[.,]/.test(raw)) continue;
    found.push(amount);
  }
  return found;
}

function gstAmountsOnLine(line) {
  const src = String(line || "");
  if (/\bnot\s+gst\s*registered\b/i.test(src)) return { amounts: [], zero: false };
  // "(ex GST)" on a subtotal is not the GST dollar line. "$1,400.00" must not
  // become GST $1 because the comma stops a short digit match.
  const withoutEx = src.replace(/\([^)]*\b(?:ex|excl(?:uding)?|plus|incl(?:uding)?)\s*gst\b[^)]*\)/gi, " ");
  const body = withoutEx
    .replace(/\bgst[\s-]*free\b/gi, " ")
    .replace(/\b\d{1,2}(?:\.\d+)?\s*%/g, " ")
    .replace(/\b(?:card|visa|mastercard|fleetcard|eftpos|amex)\b[^\n]{0,24}\d{3,6}/gi, " ");
  if (/\bgst\s*registered\b/i.test(body) && !/\$?\s*\d/.test(body)) return { amounts: [], zero: false };
  if (!/\bgst\b/i.test(body)) return { amounts: [], zero: false };
  const gstAt = body.search(/\bgst\b/i);
  const after = body.slice(gstAt);
  if (/\bgst\b[^0-9$]{0,16}0\.00\b/i.test(after)) {
    const rest = after.replace(/\bgst\b[^0-9$]{0,16}0\.00\b/i, " ");
    if (!gstMoneyTokens(rest).some((amount) => amount > 0)) return { amounts: [], zero: true };
  }
  const afterAmounts = gstMoneyTokens(after).filter((amount) => amount > 0);
  if (afterAmounts.length) return { amounts: [afterAmounts[0]], zero: false };
  const before = body.match(/\$?\s*((?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2})\s+gst\b/i);
  if (before) {
    const amount = parseMoney(before[1]);
    if (amount === 0) return { amounts: [], zero: true };
    if (amount > 0) return { amounts: [amount], zero: false };
  }
  return { amounts: [], zero: false };
}

/** Every dollar amount printed on a GST line. The next line is not GST. */
function gstCandidatesFromText(text) {
  const lines = String(text || "").split(/\r?\n/);
  const found = [];
  for (const line of lines) {
    const row = gstAmountsOnLine(line);
    for (const amount of row.amounts) {
      if (amount > 0 && !found.includes(amount)) found.push(amount);
    }
  }
  return found;
}

function gstAmountFromText(text, gross) {
  const lines = String(text || "").split(/\r?\n/);
  let zero = false;
  const found = [];
  for (const line of lines) {
    const row = gstAmountsOnLine(line);
    if (row.zero) zero = true;
    for (const amount of row.amounts) {
      if (amount > 0 && !found.includes(amount)) found.push(amount);
    }
  }
  if (!found.length) {
    const linesOnly = String(text || "").split(/\r?\n/);
    for (let i = 0; i < linesOnly.length; i += 1) {
      if (!/^\s*gst\s*:?\s*$/i.test(linesOnly[i])) continue;
      const next = String(linesOnly[i + 1] || "").trim();
      const money = next.match(/^\$?\s*(\d{1,7}\.\d{2})$/);
      if (!money) continue;
      const amount = parseMoney(money[1]);
      if (amount > 0) found.push(amount);
    }
  }
  if (!found.length) return zero ? 0 : null;
  // Printed GST lines only. Do not hunt the rest of the docket for a
  // figure closer to total/11 — that turned a $1.60 mixed-basket GST into $5.50.
  const chosen = chooseGstAmount(found, gross, []);
  if (chosen.amount == null) return zero ? 0 : null;
  return reconcileFullyTaxableGst({
    total: gross,
    gst: chosen.amount,
    text,
    gstRegistered: documentIsGstRegistered(text, chosen.amount),
  });
}

/** GST-free / mixed-supply wording. Those dockets keep the printed GST. */
function documentHasGstFreeItems(text) {
  return /\bgst[\s-]*free\b|\bzero[\s-]*rated\b|\binput[\s-]*taxed\b|\bgst[\s-]*exempt\b|\bno\s+gst\b/i.test(
    String(text || "")
  );
}

/**
 * A fully taxable GST-inclusive total is divisible by 11, so GST is total/11.
 * A single misread digit ($5.85 vs $5.95) still sits inside a loose "close
 * enough" band. Snap that one-digit miss back to total/11. A mixed basket
 * (GST-free lines, or a GST that is not a one-digit slip) is left as printed.
 */
function isSingleDigitGstMiss(read, expected) {
  const a = Math.round(Number(read) * 100);
  const b = Math.round(Number(expected) * 100);
  if (!(a > 0) || !(b > 0) || a === b) return false;
  if (Math.abs(a - b) > 10) return false;
  const left = String(a);
  const right = String(b);
  if (left.length !== right.length) return false;
  let diffs = 0;
  for (let i = 0; i < left.length; i += 1) if (left[i] !== right[i]) diffs += 1;
  return diffs === 1;
}

function reconcileFullyTaxableGst({ total, gst, text = "", gstRegistered } = {}) {
  if (gst == null || gst === "") return null;
  const amount = Number(total);
  const read = Number(gst);
  if (!Number.isFinite(read)) return null;
  if (!(amount > 0) || !(read > 0)) return round2(read);
  const src = String(text || "");
  if (/\bnot\s+gst\s*registered\b/i.test(src)) return round2(read);
  if (documentHasGstFreeItems(src)) return round2(read);
  const registered = gstRegistered === true || documentIsGstRegistered(src, read);
  if (!registered) return round2(read);
  const cents = Math.round(amount * 100);
  if (cents % 11 !== 0) return round2(read);
  const expected = round2(cents / 11 / 100);
  if (!isSingleDigitGstMiss(read, expected)) return round2(read);
  return expected;
}

/**
 * Pick the GST dollars. A printed amount close to 1/11 of the gross wins.
 * $1 or a bare rate is kept only as an unsure value when nothing else is printed.
 */
function chooseGstAmount(candidates, gross, documentAmounts) {
  const list = (candidates || []).filter((n) => Number(n) > 0);
  const grossN = Number(gross) || 0;
  const close = (amount, target) => Math.abs(amount - target) <= Math.max(0.5, target * 0.08);
  if (grossN > 1) {
    const target = grossN / 11;
    const onLine = list.filter((amount) => amount > 0 && amount < grossN && amount !== 10);
    const near = [...onLine].sort((a, b) => Math.abs(a - target) - Math.abs(b - target))[0];
    if (near != null && close(near, target)) return { amount: round2(near), unsure: false };
    // A printed GST line that is under total/11 stays. Do not replace it with
    // some other figure that happens to be total/11 (mixed GST / GST-free).
    const explicit = [...onLine].filter((amount) => amount <= target * 1.08).sort((a, b) => b - a)[0];
    if (explicit != null) return { amount: round2(explicit), unsure: false };
    const elsewhere = (documentAmounts || []).find(
      (amount) => amount > 0 && amount < grossN && amount !== 10 && close(amount, target)
    );
    if (elsewhere != null) return { amount: round2(elsewhere), unsure: false };
    if (onLine.some((amount) => amount > target * 1.08)) return { amount: null, unsure: true };
  }
  const plausible = list.filter((n) => n !== 1 && n !== 10);
  const amount = plausible.length ? plausible[plausible.length - 1] : list.length ? list[list.length - 1] : null;
  const unsure = amount != null && grossN > 20 && Math.abs(amount - grossN / 11) > Math.max(1, grossN * 0.02);
  return { amount: amount == null ? null : round2(amount), unsure };
}

function documentIsGstRegistered(text, gstAmount) {
  const src = String(text || "");
  if (/\bnot\s+(?:gst\s*)?registered(?:\s+for\s+gst)?\b/i.test(src)) return false;
  if (/\bno\s+gst\s+has\s+been\s+charged\b/i.test(src)) return false;
  if (/\bgst\s*registered\b/i.test(src)) return true;
  return Number(gstAmount) > 0;
}

function supplierCannotIssueTaxInvoice(text, _gstRegistered) {
  const src = String(text || "");
  if (/\bnot\s+(?:gst\s*)?registered(?:\s+for\s+gst)?\b/i.test(src)) return true;
  if (/\bno\s+gst\s+has\s+been\s+charged\b/i.test(src)) return true;
  return false;
}

function sameParty(a, b) {
  const left = String(a || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const right = String(b || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (!left || !right) return false;
  return left === right || left.includes(right) || right.includes(left);
}

function looksLikeDateText(value) {
  const s = String(value || "");
  if (/\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}/.test(s)) return true;
  return /\b\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{2,4}\b/i.test(s);
}

function looksLikeInvoiceCode(value) {
  const s = String(value || "").trim();
  if (/^[A-Za-z]{0,4}\s*[A-Z]{2,6}-\d{2,}$/i.test(s)) return true;
  if (/^[A-Z]{2,6}-\d{3,}$/.test(s)) return true;
  if (/\binvoice\s*(?:no|number|#)/i.test(s)) return true;
  return false;
}

function looksLikePricedLine(value) {
  const s = String(value || "");
  if (/\$\s*\d/.test(s)) return true;
  const monies = s.match(/\d+\.\d{2}/g) || [];
  if (monies.length >= 2) return true;
  if (/\b\d+(?:\.\d+)?\s*h(?:rs?|ours?)?\b/i.test(s) && /\d/.test(s)) return true;
  return false;
}

function looksLikeServiceLine(value) {
  const s = String(value || "").trim();
  if (!s) return false;
  if (/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+\d{4}\b/i.test(s)) return true;
  if (/\s\d{1,3}$/.test(s) && !/\b(?:pty|ltd|inc|trust)\b/i.test(s)) return true;
  const business = /\b(?:pty|ltd|inc|trust|transport|consulting|solutions|group|holdings)\b/i.test(s);
  if (
    !business &&
    /\b(?:bookkeeping|\bbas\b|\bprep\b|cartage|freight|labour|labor|accounting services|consulting services)\b/i.test(s)
  ) {
    return true;
  }
  return false;
}

function looksLikePartyName(value) {
  const s = String(value || "").trim();
  if (looksLikePricedLine(s)) return false;
  if (looksLikeServiceLine(s)) return false;
  if (s.length < 3) return false;
  if (looksLikeInvoiceCode(s)) return false;
  if (/\bgst\s*registered\b/i.test(s)) return false;
  if (/\bnot\s+gst\b/i.test(s)) return false;
  if (looksLikeDateText(s)) return false;
  if (/^(abn|date|due|invoice|total|gst|from|to|bill\s*to|receipt|fuel)\b/i.test(s)) return false;
  if (/\bon-road\b/i.test(s)) return false;
  const letters = s.replace(/[^A-Za-z]/g, "");
  if (letters.length < 4) return false;
  if (letters.length <= 6 && /\d{3,}/.test(s)) return false;
  const words = s.split(/\s+/).map((word) => word.replace(/[^A-Za-z]/g, "")).filter(Boolean);
  const longWord = words.some((word) => word.length >= 4 && /[aeiou]/i.test(word));
  if (!longWord && !/^(bp|shell|aldi)$/i.test(s)) return false;
  return true;
}

function partyAfterLabel(text, label) {
  const lines = String(text || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const re =
    label === "to"
      ? /^to(?:\s*:\s*|\s+)(.*)$/i
      : new RegExp(`^${label}(?:\\s*:\\s*|\\s+|(?=$))(.*)$`, "i");
  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(re);
    if (!match) continue;
    const same = cleanParty(String(match[1] || "").split(/\b(?:abn|date|due)\b/i)[0]);
    if (looksLikePartyName(same)) return same;
    for (let j = i + 1; j < Math.min(lines.length, i + 4); j += 1) {
      const next = cleanParty(lines[j]);
      if (looksLikePartyName(next)) return next;
    }
  }
  return "";
}

const BUSINESS_NAME_RE =
  /\b(?:pty\.?|ltd\.?|limited|inc\.?|trust|transport|consulting|accounting|insurance|mechanical|parts|tyres?|servo|warehouse|solutions|group|holdings|logistics|haulage|freight|carriers?|roadhouse|partners?|trading)\b/i;

const ISSUER_NOISE_RE =
  /\b(?:superannuat\w*|lafha|lafta|payable\s+on\s+this|payment\s+(?:terms|details)|continued\s+on\s+page|fictional\s+document)\b/i;

/**
 * Drop a trailing invoice label or street address that Tesseract glued onto
 * the business name ("Harbour Street Consulting INVOICE no").
 */
function peelIssuerLine(line) {
  let s = String(line || "").replace(/\s+/g, " ").trim();
  const peeledInvoice = s.replace(/\s+(?:tax\s*)?invoic\w*(?:\s+(?:no\.?|number|#)\b.*)?$/i, "").trim();
  if (peeledInvoice && peeledInvoice !== s && /[A-Za-z]{4,}/.test(peeledInvoice)) s = peeledInvoice;
  const peeledAddress = s
    .replace(/,?\s+\d{1,5}\s+[A-Za-z].*$/, "")
    .replace(/,?\s+\b(?:po\s*box|p\.?o\.?\s*box)\b.*$/i, "")
    .trim();
  if (peeledAddress && peeledAddress !== s && /[A-Za-z]{4,}/.test(peeledAddress)) s = peeledAddress;
  const peeledNote = s
    .replace(/\s+\b(?:no\s+)?(?:superannuat\w*|lafha|payable\s+on\s+this|continued\s+on\s+page|fictional\s+document)\b.*$/i, "")
    .trim();
  if (peeledNote && peeledNote !== s && /[A-Za-z]{4,}/.test(peeledNote)) s = peeledNote;
  return s;
}

/**
 * Banner scraps ("i Invoic") and footer sentences are not a business name.
 */
function isIssuerNoise(line) {
  const s = String(line || "").replace(/\s+/g, " ").trim();
  if (!s) return true;
  if (ISSUER_NOISE_RE.test(s)) return true;
  if (/^\d{1,5}\s+\S+.*\b(?:street|st|road|rd|avenue|ave|drive|dr|lane|way|parade|crescent|highway|hwy)\b/i.test(s)) {
    return true;
  }
  if (/\b(?:po\s*box|p\.?o\.?\s*box)\b/i.test(s) && !BUSINESS_NAME_RE.test(s)) return true;
  const business = BUSINESS_NAME_RE.test(s);
  if (!business && /\binvoic|\btax\s*inv\b|\breceipt\b|\bstatement\b/i.test(s)) return true;
  const words = s.split(/\s+/).filter((word) => /[A-Za-z]/.test(word));
  if (!business && words.length > 6) return true;
  return false;
}

function issuerFromHeader(text, labeledFrom, billTo) {
  if (labeledFrom && looksLikePartyName(labeledFrom) && !isIssuerNoise(labeledFrom) && !sameParty(labeledFrom, billTo)) {
    return cleanParty(labeledFrom);
  }
  const fromAnywhere = String(text || "").match(/\bfrom\s*:?\s+([A-Za-z][^\n]{2,80})/i);
  if (fromAnywhere && !sameParty(fromAnywhere[1], billTo)) {
    const named = cleanParty(peelIssuerLine(fromAnywhere[1]));
    if (named && looksLikePartyName(named) && !isIssuerNoise(named) && !sameParty(named, billTo)) return named;
  }
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const skip = /^(?:tax\s*invoice|abn\b|invoice\b|due\b|date\b|bill\s*to|sold\s*to|page\b|--|\d+\s+of\s+\d+|gst\s*registered)\b/i;
  const candidates = [];
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index];
    const line = peelIssuerLine(raw);
    if (!line || skip.test(line)) continue;
    if (looksLikeDocumentHeading(line) || looksLikeDocumentHeading(raw)) continue;
    if (isIssuerNoise(line)) continue;
    if (sameParty(line, billTo)) continue;
    if (!looksLikePartyName(line)) continue;
    const name = cleanParty(line);
    if (!name || isIssuerNoise(name) || sameParty(name, billTo) || !looksLikePartyName(name)) continue;
    const ahead = lines.slice(index + 1, index + 4).join(" ");
    const nearAddress = /\b(?:street|st|road|rd|avenue|ave|drive|dr|po\s*box|p\.?o\.?\s*box)\b|\bABN\b/i.test(ahead);
    const beforeBill = !lines.slice(0, index).some((row) => /\b(?:bill\s*to|sold\s*to)\b/i.test(row));
    let score = 0;
    if (BUSINESS_NAME_RE.test(name)) score += 50;
    if (nearAddress) score += 40;
    if (beforeBill) score += 15;
    candidates.push({ name, index, score });
  }
  if (!candidates.length) return "";
  candidates.sort((a, b) => b.score - a.score || a.index - b.index);
  return candidates[0].name;
}

const DATE_LABEL_RE =
  /\b(invoice\s+date|iuoice\s+date|invo[i1l]ce\s+date|issue\s+date|date\s+of\s+issue|tax\s+date|payment\s+date|due\s+date|(?<!amount\s)due(?=\s*:)|date)\b/gi;
const DATE_TOKEN_RE =
  /\b(\d{4}-\d{2}-\d{2}|\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{1,2}[./-]\d{4}|(?<!\d)\d{8}(?!\d)|\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]{3,9}\s+\d{4})\b/gi;

/**
 * Pair date labels with the date that belongs to them.
 * A header row "Invoice date    Due date" followed by "01/11/2026    15/11/2026"
 * zips in order. A label with its own date on the same stretch stays with that date.
 */
function pairDateLabels(text) {
  const src = String(text || "");
  const labels = [];
  let match;
  const labelRe = new RegExp(DATE_LABEL_RE.source, "gi");
  while ((match = labelRe.exec(src))) {
    labels.push({
      label: String(match[1] || "").toLowerCase().replace(/\s+/g, " "),
      index: match.index,
      end: match.index + match[0].length,
    });
  }
  const dates = [];
  const dateRe = new RegExp(DATE_TOKEN_RE.source, "gi");
  while ((match = dateRe.exec(src))) {
    dates.push({ token: match[1], index: match.index });
  }
  const used = new Set();
  const pairs = [];
  let i = 0;
  while (i < labels.length) {
    let j = i;
    while (j + 1 < labels.length) {
      const between = dates.some(
        (row) => row.index >= labels[j].end && row.index < labels[j + 1].index
      );
      if (between) break;
      j += 1;
    }
    const run = labels.slice(i, j + 1);
    if (run.length > 1) {
      const after = dates.filter(
        (row) => !used.has(row.index) && row.index >= run[run.length - 1].end && parseAuDateToken(row.token)
      );
      run.forEach((label, index) => {
        const row = after[index];
        if (!row) return;
        used.add(row.index);
        pairs.push({ label: label.label, token: row.token });
      });
      i = j + 1;
      continue;
    }
    const label = run[0];
    const next = labels[i + 1];
    const inline = dates.find(
      (row) => !used.has(row.index) && row.index >= label.end && (!next || row.index < next.index) && parseAuDateToken(row.token)
    );
    if (inline) {
      used.add(inline.index);
      pairs.push({ label: label.label, token: inline.token });
    }
    i += 1;
  }
  return pairs;
}

function labeledParty(text, label) {
  return partyAfterLabel(text, label);
}

/**
 * Expense vendor is the issuer, never the Bill to / customer block.
 * Returns "" when the document has no customer block.
 */
function vendorFromIssuer(text) {
  const src = String(text || "");
  if (!/\b(?:bill\s*to|sold\s*to|customer)\b/i.test(src)) return "";
  const billTo =
    partyAfterLabel(src, "bill\\s*to") ||
    partyAfterLabel(src, "sold\\s*to") ||
    partyAfterLabel(src, "customer");
  const labeledFrom = partyAfterLabel(src, "from") || partyAfterLabel(src, "supplier");
  const issuer = issuerFromHeader(src, labeledFrom, billTo);
  if (issuer && !sameParty(issuer, billTo)) return issuer;
  return "";
}

function invoiceNumberFromText(text) {
  const src = String(text || "");
  const labeled = src.match(/\b(?:invoice|inv)\s*(?:no\.?|number|#)?\s*[:#-]?\s*([A-Z]{1,6}-?\d{2,}|\d{3,})\b/i);
  if (labeled) return labeled[1].replace(/\s+/g, "").toUpperCase();
  const coded = src.match(/\b([A-Z]{2,6}-\d{3,})\b/);
  if (coded) return coded[1].toUpperCase();
  const legacy = src.match(/\b((?:INV|HAUL)[\s\-:#]*\d{2,})\b/i);
  if (!legacy) return "";
  return legacy[1].replace(/\s+/g, "").toUpperCase();
}

function totalDueFromText(text) {
  const src = String(text || "");
  const re =
    /\b(invoice\s*total|amount\s*due|total\s*due|total)\b(?!\s*gst)\s*:?\s*\$?\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})?)/gi;
  let best = null;
  let match;
  while ((match = re.exec(src))) {
    const amount = parseMoney(match[2]);
    if (amount != null && amount > 20) best = amount;
  }
  return best;
}

/**
 * Suggested income type for a tax invoice. Never PAYG salary.
 * Suite: business sales for a sole trader or an employee who issues the
 * invoice; partnership invoices use contractor fees.
 * Hub: owner-driver / contract remittance.
 */
function incomeTypeForInvoice(product, entityType) {
  if (product === "suite") {
    const entity = String(entityType || "").toLowerCase();
    if (entity === "partnership") return "services_income";
    return "business_income";
  }
  return "remittance_owner";
}

function assessFy(dateIso, selectedFy) {
  if (!dateIso) return { outside: false, documentFy: null, selectedFy: selectedFy || null };
  let documentFy = null;
  try {
    documentFy = getFinancialYearForDate(dateIso);
  } catch {
    documentFy = null;
  }
  const selected = String(selectedFy || "").trim();
  if (!selected || !documentFy) {
    return { outside: false, documentFy, selectedFy: selected || null };
  }
  return {
    outside: documentFy !== selected,
    documentFy,
    selectedFy: selected,
  };
}

/**
 * Parse a tax invoice. Returns null when the text is not a From/To invoice.
 */
function parseTaxInvoice(text, { product = "haulage", entityType = "", selectedFy = "" } = {}) {
  const src = String(text || "");
  if (!isTaxInvoiceText(src)) return null;

  const billTo =
    partyAfterLabel(src, "bill\\s*to") ||
    partyAfterLabel(src, "sold\\s*to") ||
    partyAfterLabel(src, "customer") ||
    partyAfterLabel(src, "to");
  const issuer = issuerFromHeader(src, partyAfterLabel(src, "from") || partyAfterLabel(src, "supplier"), billTo);
  const labeled = pairDateLabels(src);
  const dueHit = labeled.find((row) => /^due\b/.test(row.label));
  const dueDate = dueHit ? parseAuDateToken(dueHit.token) : null;
  let issueHit = labeled.find((row) => /invoice|issue|tax|payment/.test(row.label) && !/^due\b/.test(row.label));
  if (!issueHit) issueHit = labeled.find((row) => row.label === "date");
  let issueDate = issueHit ? parseAuDateToken(issueHit.token) : null;
  if (!issueDate && dueDate) {
    const any = [];
    const anyRe = /\b(\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{1,2}\s+[A-Za-z]{3,}\s+\d{4})\b/g;
    let anyHit;
    while ((anyHit = anyRe.exec(src))) {
      const iso = parseAuDateToken(anyHit[1]);
      if (iso && iso !== dueDate && !any.includes(iso)) any.push(iso);
    }
    const earlier = any.filter((iso) => iso < dueDate);
    if (earlier.length) issueDate = earlier[0];
    else if (any.length) issueDate = any[0];
  }
  const total = totalDueFromText(src);
  const gstAmount = gstAmountFromText(src, total);
  const gstChoice = { amount: gstAmount, unsure: false };
  const exGst =
    total != null && gstAmount != null && total > gstAmount ? round2(total - gstAmount) : null;
  const items = lineItemsFromText(src);
  const invoiceNumber = invoiceNumberFromText(src);
  const description = invoiceDescription({ invoiceNumber, items, payer: billTo, issuer });
  const fy = assessFy(issueDate || dueDate, selectedFy);

  return {
    documentType: "income",
    documentKind: "tax_invoice",
    invoiceNumber,
    gstRegistered: documentIsGstRegistered(src, gstAmount),
    vendorAbn: guessAbn(src),
    issuer,
    billTo,
    payer: billTo || "",
    entity: issuer || "",
    vendor: issuer || "",
    date: issueDate,
    issueDate,
    dueDate,
    gstAmount,
    gst: gstAmount,
    grossTotal: total,
    taxableIncome: exGst != null ? exGst : total,
    netPay: exGst != null ? exGst : total,
    gstUnsure: Boolean(gstChoice.unsure),
    amount: total,
    lineItems: items,
    description,
    suggestedIncomeType: incomeTypeForInvoice(product, entityType),
    suggestedCategory: null,
    dateOutsideSelectedFy: fy.outside,
    documentFinancialYear: fy.documentFy,
    selectedFinancialYear: fy.selectedFy || null,
    fyWarning: fy.outside
      ? `Issue date ${issueDate} is in FY ${fy.documentFy}, outside the selected FY ${fy.selectedFy}.`
      : "",
  };
}

function invoiceDescription({ invoiceNumber, items, payer, issuer }) {
  const names = new Set([cleanPartyName(payer), cleanPartyName(issuer)].filter(Boolean));
  const item =
    (items || []).find((row) => {
      const cleaned = cleanPartyName(lineItemDescription(row));
      return cleaned && !names.has(cleaned) && !looksLikeInvoiceCode(cleaned) && !isWeakInvoiceLine(cleaned);
    }) || "";
  const shortItem = cleanInvoiceLine(lineItemDescription(item));
  const who = payer || issuer || "";
  const bits = [];
  const push = (value) => {
    const clean = /\(\d+\s+trips?\)/i.test(String(value || ""))
      ? String(value || "").replace(/\s+/g, " ").trim()
      : cleanPartyName(value).replace(/\s+/g, " ").trim();
    if (!clean) return;
    const key = clean.replace(/\s+/g, "").toLowerCase();
    if (bits.some((bit) => bit.replace(/\s+/g, "").toLowerCase() === key)) return;
    bits.push(clean);
  };
  if (invoiceNumber) push(String(invoiceNumber).replace(/\s+/g, ""));
  if (shortItem) push(shortItem.slice(0, 80));
  if (who) push(who);
  if (bits.length) return bits.join(" — ");
  return "Tax invoice";
}

/**
 * Overlay invoice fields onto an OCR result. No-op for payslips and fuel dockets.
 * Mutates and returns ocrResult.
 */
function applyTaxInvoiceToOcr(ocrResult, options = {}) {
  if (!ocrResult || typeof ocrResult !== "object") return ocrResult;
  const text = ocrResult.rawText || ocrResult.rawTextPreview || "";
  const parsed = parseTaxInvoice(text, options);
  if (!parsed) return ocrResult;

  ocrResult.documentType = "income";
  ocrResult.documentKind = "tax_invoice";
  ocrResult.invoiceNumber = parsed.invoiceNumber;
  ocrResult.issuer = parsed.issuer;
  if (parsed.vendorAbn) ocrResult.vendorAbn = parsed.vendorAbn;
  if (parsed.billTo) ocrResult.billTo = parsed.billTo;
  if (parsed.issuer) ocrResult.issuer = parsed.issuer;
  if (parsed.billTo) ocrResult.payer = parsed.billTo;
  else if (!ocrResult.payer && parsed.payer) ocrResult.payer = parsed.payer;
  ocrResult.gstRegistered = Boolean(parsed.gstRegistered);
  const shown = parsed.issuer || "";
  if (shown) {
    ocrResult.entity = shown;
    ocrResult.vendor = shown;
    if (!ocrResult.payer) ocrResult.payer = parsed.billTo || shown;
  }
  if (parsed.issueDate) {
    ocrResult.date = parsed.issueDate;
    ocrResult.issueDate = parsed.issueDate;
    ocrResult.dateNeedsInput = false;
  } else {
    ocrResult.dateNeedsInput = true;
    if (parsed.dueDate && ocrResult.date === parsed.dueDate) ocrResult.date = null;
  }
  if (parsed.issuer && looksLikePricedLine(ocrResult.entity || ocrResult.vendor)) {
    ocrResult.entity = parsed.issuer;
    ocrResult.vendor = parsed.issuer;
  }
  if (parsed.billTo && looksLikePricedLine(ocrResult.payer)) {
    ocrResult.payer = parsed.billTo;
  }
  if (parsed.dueDate) ocrResult.dueDate = parsed.dueDate;
  if (parsed.gstAmount != null) {
    ocrResult.gstAmount = parsed.gstAmount;
    ocrResult.gst = parsed.gstAmount;
  }
  if (parsed.grossTotal != null) {
    ocrResult.grossTotal = parsed.grossTotal;
    ocrResult.amount = parsed.grossTotal;
    ocrResult.netPay = parsed.netPay != null ? parsed.netPay : parsed.grossTotal;
    ocrResult.ocrPending = false;
  } else if (!(Number(ocrResult.amount) > 0) && Number(ocrResult.grossTotal) > 0) {
    ocrResult.amount = Number(ocrResult.grossTotal);
  }
  if (parsed.gstUnsure) {
    ocrResult.gstUnsure = true;
    ocrResult.notes = `${ocrResult.notes || ""} GST amount looks wrong — check it.`.trim();
  }
  if (parsed.taxableIncome != null) ocrResult.taxableIncome = parsed.taxableIncome;
  if (parsed.description) ocrResult.description = parsed.description;
  if (parsed.lineItems && parsed.lineItems.length) ocrResult.lineItems = parsed.lineItems;
  try {
    const { normalizeIncomeLineItems } = require("./invoice-line-normalize");
    normalizeIncomeLineItems(ocrResult);
  } catch {
    /* keep parsed invoice lines */
  }
  ocrResult.suggestedIncomeType = parsed.suggestedIncomeType;
  ocrResult.dateOutsideSelectedFy = parsed.dateOutsideSelectedFy;
  ocrResult.documentFinancialYear = parsed.documentFinancialYear;
  ocrResult.selectedFinancialYear = parsed.selectedFinancialYear;
  if (parsed.fyWarning) ocrResult.fyWarning = parsed.fyWarning;
  ocrResult.summaryNotes = [
    parsed.invoiceNumber ? `Invoice ${parsed.invoiceNumber}` : "Tax invoice",
    parsed.billTo ? `To ${parsed.billTo}` : parsed.payer ? `To ${parsed.payer}` : null,
    parsed.issuer ? `From ${parsed.issuer}` : null,
    parsed.issueDate ? `Issued ${parsed.issueDate}` : null,
    parsed.gstAmount != null ? `GST $${parsed.gstAmount.toFixed(2)}` : null,
    parsed.fyWarning || null,
  ]
    .filter(Boolean)
    .join(" · ");
  return ocrResult;
}

module.exports = {
  isTaxInvoiceText,
  parseTaxInvoice,
  applyTaxInvoiceToOcr,
  gstAmountFromText,
  parseAuDateToken,
  incomeTypeForInvoice,
  assessFy,
  lineItemsFromText,
  lineItemDescription,
  isWeakInvoiceLine,
  documentIsGstRegistered,
  supplierCannotIssueTaxInvoice,
  looksLikePartyName,
  looksLikeServiceLine,
  looksLikePricedLine,
  pairDateLabels,
  looksLikeInvoiceCode,
  cleanInvoiceLine,
  vendorFromIssuer,
  peelIssuerLine,
  isIssuerNoise,
  gstAmountsOnLine,
  documentHasGstFreeItems,
  isSingleDigitGstMiss,
  reconcileFullyTaxableGst,
};
