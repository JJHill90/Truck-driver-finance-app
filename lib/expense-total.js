/**
 * First-party expense total picker for photo/PDF receipts.
 * Prefer dollar amounts directly linked to TOTAL / SALE TOTAL (and similar
 * payable labels) over card tenders, line items, or a weak OCR amount guess.
 *
 * Payment lines (EFTPOS / VISA / SALE AUD) are never chosen as the total on
 * their own, but they corroborate or repair a TOTAL-linked amount when OCR
 * glues an extra digit ($599.44) or drops dollars ($0.44).
 */
const { parseMoney } = require("./receipt-ocr-money");

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/** Strongest → weakest payable-total labels. Subtotal / GST / payments excluded. */
const TOTAL_LABEL_SPECS = [
  { re: /\bsales?\s*total\b/i, label: "Sale total", rank: 100 },
  { re: /\bgrand\s*total\b/i, label: "Grand total", rank: 98 },
  { re: /\bpay\s*total\b/i, label: "Pay total", rank: 96 },
  { re: /\bamount\s*(?:due|payable)\b/i, label: "Amount due", rank: 94 },
  { re: /\bstatement\s*total\b/i, label: "Statement total", rank: 93 },
  { re: /\bbalance\s*due\b/i, label: "Balance due", rank: 92 },
  { re: /\btotal\s*due\b/i, label: "Total due", rank: 90 },
  { re: /\btotal\s*charges\b/i, label: "Total charges", rank: 89 },
  { re: /\binvoice\s*total\b/i, label: "Invoice total", rank: 88 },
  { re: /\btotal\s*payable\b/i, label: "Total payable", rank: 86 },
  { re: /\btotal\s*amount\b/i, label: "Total amount", rank: 85 },
  // Bare TOTAL — still strong, but below "sale total" / "grand total".
  { re: /\btotal\b/i, label: "Total", rank: 80 },
];

const REJECT_LABEL_RE =
  /\b(sub\s*total|subtotal|total\s*gst|gst\s*total|total\s*tax|tax\s*total|total\s*includes?\b|total\s*items|item\s*total|qty|quantity|points|ytd|year[\s-]*to[\s-]*date|you\s*saved|specials?|saved|rewards?|cookware|points?\s*balance)\b/i;

const PAYMENT_LABEL_RE =
  /\b(cash|change|eftpos|eft|visa|master(?:card)?|amex|debit|credit|card|tender|rounding|paid|payment|account)\b/i;

/**
 * Card PAN / mask fragments OCR often glues into fake money
 * (e.g. VISA ************8822 → "5822.10" or "8822.10").
 */
function looksLikeCardPanFragment(raw, amount) {
  const s = String(raw || "");
  if (!s.trim()) return false;
  if (/\*{3,}|X{4,}|#{4,}|\bCARD\s*:|\bPAN\b|\*{2,}\d{2,}/i.test(s)) return true;
  // Masked last-4 then optional .cc glued on: ************8822.10
  const glued = s.match(/\*{2,}(\d{3,4})(?:\.(\d{2}))?/);
  if (glued) {
    const last4 = Number(glued[1]);
    const cents = glued[2] != null ? Number(glued[2]) / 100 : null;
    const v = round2(amount);
    if (Number.isFinite(last4) && Math.floor(v) === last4) return true;
    if (cents != null && Math.abs(v - (last4 + cents)) < 0.001) return true;
  }
  // "VISA … 5822.10" / "Visa (EBT CAD, 5822.1" — card line with a huge amount
  // and no purchase/paid wording on the same span.
  if (
    /\b(visa|master(?:card)?|amex|debit|credit|eft\s*cad|ebt)\b/i.test(s) &&
    !/\b(purchase|sale\s*aud|total\s*aud|amount\s*charged|paid)\b/i.test(s) &&
    round2(amount) >= 500
  ) {
    return true;
  }
  return false;
}

/** Payable totals on AU thermal receipts always include cents. */
const MONEY_CENTS = String.raw`\$?\s*(-?\d{1,4}(?:,\d{3})*\.\d{2})`;

const TENDER_LABEL_RE =
  /\b(?:eftpos|eft|visa|master(?:card)?|amex|debit|credit\s*card|card\s*payment|tender|sale\s*aud|aud)\b/i;

function isRejectedTotalLabel(label) {
  const s = String(label || "");
  if (REJECT_LABEL_RE.test(s)) return true;
  if (PAYMENT_LABEL_RE.test(s)) return true;
  return false;
}

function rankTotalLabel(label) {
  const s = String(label || "").trim();
  if (!s || isRejectedTotalLabel(s)) return 0;
  for (const spec of TOTAL_LABEL_SPECS) {
    if (spec.re.test(s)) return spec.rank;
  }
  return 0;
}

function canonicalTotalLabel(label) {
  const s = String(label || "").trim();
  for (const spec of TOTAL_LABEL_SPECS) {
    if (spec.re.test(s)) return spec.label;
  }
  return "Total";
}

function moneyAmountsIn(text) {
  const src = String(text || "");
  const out = [];
  const re = new RegExp(MONEY_CENTS, "gi");
  let m;
  while ((m = re.exec(src)) != null) {
    const amount = parseMoney(m[1]);
    if (amount) out.push(round2(amount));
  }
  return out;
}

function rightmostMoney(text) {
  const amounts = moneyAmountsIn(text);
  return amounts.length ? amounts[amounts.length - 1] : null;
}

function amountKey(amount) {
  return round2(amount).toFixed(2);
}

/** "GST INCLUDED" / truncated "T INCLUDED" is a tax summary, not a purchase. */
function isGstSummaryDescription(desc) {
  const words = String(desc || "")
    .replace(/[^A-Za-z\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!words) return false;
  if (/^[gt]?\s*included$/i.test(words)) return true;
  if (/^(?:gst|tax)(?:\s+incl(?:uded)?)?$/i.test(words)) return true;
  if (/\bincluded\b/i.test(words) && /\b(?:gst|tax)\b/i.test(words) && words.split(" ").length <= 4) return true;
  return isSummaryLineDescription(desc);
}

/** TAXABLE / GST-FREE / SUBTOTAL / TOTAL lines are receipt summaries, not purchases. */
function isSummaryLineDescription(desc) {
  const words = String(desc || "")
    .replace(/[^A-Za-z\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!words) return false;
  if (
    /^(?:taxable(?:\s+total)?|gst[\s-]*free(?:\s+total)?|gst[\s-]*fr[e3]e(?:\s+total)?|sub\s*total|subtotal|total(?:\s+due)?|amount\s+due|balance\s+due|gst(?:\s+included)?)$/i.test(
      words
    )
  ) {
    return true;
  }
  return /^(?:fuel|uel|mal)(?:\s+on-?road)?$/i.test(words);
}

/**
 * Drop GST summaries and a second OCR pass of the same priced row
 * ("HSS drill bits" and "5S drill bits" at $33).
 */
function dedupePurchaseLines(items) {
  const kept = [];
  const extras = [];
  for (const item of items || []) {
    const description = String((item && (item.description || item.label)) || "").trim();
    if (!description || isGstSummaryDescription(description) || isSummaryLineDescription(description)) continue;
    // A second OCR pass flattens the shop, ABN and a price onto one line.
    if (/\b(?:abn|tax\s*invoice|eftpos)\b/i.test(description)) continue;
    const amount = round2(item && item.amount);
    if (!(amount > 0)) {
      extras.push({ description, amount: null, raw: item && item.raw });
      continue;
    }
    const letters = description.toLowerCase().replace(/[^a-z]/g, "");
    const duplicate = kept.some((row) => {
      if (Math.abs(row.amount - amount) > 0.001) return false;
      const other = row.description.toLowerCase().replace(/[^a-z]/g, "");
      if (!other || !letters) return false;
      if (other === letters) return true;
      const tail = letters.slice(-12);
      if (tail.length >= 8 && other.slice(-12) === tail) return true;
      return letters.length >= 8 && (other.endsWith(letters) || letters.endsWith(other));
    });
    if (duplicate) continue;
    kept.push({ description, amount, raw: item && item.raw });
  }
  return [...kept, ...extras];
}

function printedGstAmount(text) {
  let found = null;
  for (const line of String(text || "").split(/\r?\n/)) {
    if (/\bgst[\s-]*free\b/i.test(line)) continue;
    const amounts = moneyAmountsIn(line);
    if (!amounts.length) continue;
    const larger = Math.max(...amounts);
    const gstLike = amounts.find((value) => larger > value + 0.5 && Math.abs(larger / 11 - value) <= 0.08);
    if (gstLike && /\b(?:gst|tax|included)\b/i.test(line)) {
      found = gstLike;
      continue;
    }
    // A short "GST included $2.00" / "GST total in sale $9.04" line. A long
    // flattened header that also says TOTAL is not a GST figure.
    const short = line.trim().length <= 48;
    if (!short || amounts.length !== 1) continue;
    if (/\bgst\b/i.test(line) && !/\b(?:sale\s*total|grand\s*total)\b/i.test(line)) {
      found = amounts[0];
      continue;
    }
    if (/\bincluded\b/i.test(line) && !/\btotal\b/i.test(line)) found = amounts[0];
  }
  return found;
}

function uniquePurchaseSum(lineItems) {
  const rows = dedupePurchaseLines(lineItems).filter((row) => row.amount > 0);
  const sum = round2(rows.reduce((acc, row) => acc + row.amount, 0));
  return { sum, count: rows.length };
}

/** The rightmost cents figure on a flattened EFTPOS line is often the GST. */
function gstSizedRightmost(line, amount) {
  const right = round2(amount);
  if (!(right > 0)) return false;
  return moneyAmountsIn(line).some((value) => value > right + 0.5 && Math.abs(value / 11 - right) <= 0.06);
}

/**
 * A payable total must not be the GST line when 11 × GST is printed or is
 * the sum of the unique purchases.
 */
function rescueGstSizedTotal(amount, rawText, lineItems) {
  const total = round2(amount);
  const gst = printedGstAmount(rawText);
  if (!(total > 0) || !(gst > 0) || Math.abs(total - gst) > 0.02) return total;
  const eleven = round2(gst * 11);
  const pool = [
    ...extractLabeledExpenseTotals(rawText).map((hit) => hit.amount),
    uniquePurchaseSum(lineItems).sum,
  ];
  const match = pool.find((value) => value > gst + 0.5 && Math.abs(value - eleven) <= 0.06);
  return match || total;
}

function presentPickedTotal(chosen, rawText, lineItems) {
  if (!chosen) return null;
  const { snapTotalToPrintedGst } = require("./scan-quality");
  let amount = rescueGstSizedTotal(chosen.amount, rawText, lineItems);
  const snapped = snapTotalToPrintedGst({
    amount,
    gst: printedGstAmount(rawText),
    candidates: [...extractLabeledExpenseTotals(rawText).map((hit) => hit.amount), ...moneyAmountsIn(rawText)],
    lineItems: dedupePurchaseLines(lineItems),
    text: rawText,
  });
  if (snapped) amount = snapped;
  const toll = preferTollStatementTotal(amount, rawText, lineItems);
  if (toll) amount = toll;
  return { ...chosen, amount };
}

/**
 * True when `big` looks like OCR glued an extra leading digit onto `small`
 * (e.g. 599.44 vs 99.44, or 187.50 vs 87.50).
 */
function looksLikeGluedAmount(big, small) {
  const a = round2(big);
  const b = round2(small);
  if (!(a > b) || !(b > 0)) return false;
  const as = amountKey(a);
  const bs = amountKey(b);
  if (as === bs) return false;
  // $220.00 is 11 × $20.00 GST, not a glued extra digit on a $20 tender.
  if (Math.abs(a / 11 - b) <= 0.05) return false;
  if (as.endsWith(bs) && as.length > bs.length && as.length - bs.length <= 2) {
    return true;
  }
  // "5" + "99.44" with a missing decimal glue already normalised by parseMoney.
  const aDigits = as.replace(/\D/g, "");
  const bDigits = bs.replace(/\D/g, "");
  return aDigits.length === bDigits.length + 1 && aDigits.endsWith(bDigits);
}

function isMicroAmount(amount) {
  return round2(amount) > 0 && round2(amount) < 1;
}

/** True when `amount` appears on a GST / tax line in the receipt text. */
function amountAppearsAsGst(text, amount) {
  const key = amountKey(amount);
  const src = String(text || "");
  if (!src.trim() || !(round2(amount) > 0)) return false;
  const re = new RegExp(
    String.raw`\b(?:gst|tax)\b[^0-9$]{0,24}${key.replace(".", "\\.")}|${key.replace(".", "\\.")}[^0-9]{0,12}\b(?:gst|tax)\b`,
    "i"
  );
  return re.test(src);
}

/** True when the labeled TOTAL also appears on PURCHASE / EFT / TOTAL AUD lines. */
function amountCorroboratedAsPayable(rawText, amount) {
  const key = amountKey(amount);
  const src = String(rawText || "");
  if (!src.trim() || !(round2(amount) > 0)) return false;
  // Do not treat GST/tax lines as payable corroboration.
  if (amountAppearsAsGst(src, amount)) return false;
  const re = new RegExp(
    String.raw`\b(?:purchase|sale\s*aud|total\s*aud|amount\s*charged|paid)\b[^0-9$]{0,24}${key.replace(".", "\\.")}|${key.replace(".", "\\.")}[^0-9]{0,12}\b(?:purchase|sale\s*aud|total\s*aud|amount\s*charged)\b`,
    "i"
  );
  return re.test(src);
}

/**
 * When TOTAL disagrees with tenders, only repair if TOTAL looks like GST or is
 * smaller than every tender (OCR latched the wrong figure). Never demote a
 * larger SALE TOTAL just because a partial VISA/EFTPOS line exists.
 * Never repair upward to a card-PAN fragment (************8822 → $5822.10).
 */
function shouldRepairLabeledAgainstTenders(hitAmount, tenders, rawText) {
  if (!tenders || !tenders.length) return false;
  const usable = (tenders || []).filter((t) => !looksLikeCardPanFragment(t.raw, t.amount));
  if (!usable.length) return false;
  const keys = tenderSet(usable);
  if (keys.has(amountKey(hitAmount))) return false;
  // Correct TOTAL is also on PURCHASE/EFT — do not replace with a larger tender.
  if (amountCorroboratedAsPayable(rawText, hitAmount)) return false;
  if (amountAppearsAsGst(rawText, hitAmount)) return true;
  if (isMicroAmount(hitAmount)) return true;
  return usable.every((t) => round2(t.amount) > round2(hitAmount) + 0.009);
}

/**
 * Card / EFTPOS / SALE AUD amounts — corroborate TOTAL labels, never primary alone.
 */
function extractPaymentTenders(text) {
  const src = String(text || "");
  if (!src.trim()) return [];

  const hits = [];
  const seen = new Set();

  function push(amount, raw) {
    const v = round2(amount);
    if (!(v > 0)) return;
    const span = String(raw || "").trim();
    if (looksLikeCardPanFragment(span, v)) return;
    const key = amountKey(v);
    if (seen.has(key)) return;
    seen.add(key);
    hits.push({ amount: v, raw: span });
  }

  const sameLine = new RegExp(`${TENDER_LABEL_RE.source}[^\\n\\d$]{0,32}${MONEY_CENTS}`, "gi");
  let m;
  while ((m = sameLine.exec(src)) != null) {
    // Skip GST / change clutter near the match.
    const around = src.slice(Math.max(0, m.index - 12), Math.min(src.length, m.index + m[0].length + 8));
    if (/\b(gst|change|cash\s*out)\b/i.test(around) && !/\b(eftpos|visa|sale\s*aud)\b/i.test(m[0])) {
      continue;
    }
    const amount = parseMoney(m[1]);
    if (amount && !gstSizedRightmost(m[0], amount)) push(amount, m[0]);
  }

  const lines = src.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || !TENDER_LABEL_RE.test(line)) continue;
    if (/\b(gst|change)\b/i.test(line) && !/\b(eftpos|visa|sale\s*aud)\b/i.test(line)) continue;
    const onLine = rightmostMoney(line);
    if (onLine) {
      if (!gstSizedRightmost(line, onLine)) push(onLine, line);
      else {
        const larger = moneyAmountsIn(line).find(
          (value) => value > onLine + 0.5 && Math.abs(value / 11 - onLine) <= 0.06
        );
        if (larger) push(larger, line);
      }
      continue;
    }
    for (let j = i + 1; j <= i + 3 && j < lines.length; j++) {
      const next = lines[j].trim();
      if (!next) continue;
      if (/^[-_=*.\s]+$/.test(next)) continue;
      const only = next.match(new RegExp(`^${MONEY_CENTS}$`, "i"));
      if (only && parseMoney(only[1])) {
        push(parseMoney(only[1]), `${line} ${next}`);
        break;
      }
      // Stop at the next labelled row so we do not steal the following total.
      if (rankTotalLabel(next) > 0 || TENDER_LABEL_RE.test(next) || REJECT_LABEL_RE.test(next)) {
        break;
      }
      const embedded = rightmostMoney(next);
      if (embedded && next.length <= 16) {
        push(embedded, `${line} ${next}`);
        break;
      }
      break;
    }
  }

  return hits;
}

/**
 * Pull payable totals that sit on the same line as (or immediately after) a
 * TOTAL / SALE TOTAL style label in OCR text.
 */
function extractLabeledExpenseTotals(text) {
  const src = String(text || "");
  if (!src.trim()) return [];

  const hits = [];
  const seen = new Set();

  function push(label, amount, rank, raw) {
    const v = round2(amount);
    if (!(v > 0)) return;
    const key = `${rank}:${amountKey(v)}:${String(label).toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    hits.push({ label: canonicalTotalLabel(label), amount: v, rank, raw: String(raw || "").trim() });
  }

  // Same-line: "SALE TOTAL $187.50" / "Total: 45.00" / "SALE TOTAL:$99.44"
  for (const spec of TOTAL_LABEL_SPECS) {
    const re = new RegExp(`${spec.re.source}[^\\n\\d$]{0,24}${MONEY_CENTS}`, "gi");
    let m;
    while ((m = re.exec(src)) != null) {
      const around = src.slice(Math.max(0, m.index - 16), Math.min(src.length, m.index + m[0].length + 12));
      if (
        /sub\s*total|subtotal|total\s*gst|gst\s*total|total\s*tax|total\s*includes?/i.test(around) &&
        spec.rank <= 80
      ) {
        continue;
      }
      // Prefer the rightmost cents amount in the matched span (column-aligned totals).
      const spanAmounts = moneyAmountsIn(m[0]);
      const amount = spanAmounts.length ? spanAmounts[spanAmounts.length - 1] : parseMoney(m[1]);
      if (amount) push(spec.label, amount, spec.rank, m[0]);
    }
  }

  // Split line: "SALE TOTAL" then "$187.50" on a following money-only line.
  const lines = src.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const rank = rankTotalLabel(line);
    if (!(rank > 0)) continue;

    const same = rightmostMoney(line);
    // Strong labels (Total due, Amount due, Invoice total) stay payable even
    // when the dollars are column-aligned far to the right. A bare "total"
    // on a long item line is still ignored.
    if (same && (line.length <= 48 || rank >= 86)) {
      push(line, same, rank, line);
      continue;
    }

    for (let j = i + 1; j <= i + 3 && j < lines.length; j++) {
      const next = lines[j].trim();
      if (!next) continue;
      if (/^[-_=*.\s]+$/.test(next)) continue;
      const onlyMoney = next.match(new RegExp(`^${MONEY_CENTS}$`, "i"));
      if (onlyMoney && parseMoney(onlyMoney[1])) {
        push(line, parseMoney(onlyMoney[1]), rank, `${line} ${next}`);
        break;
      }
      // Short right-aligned amount lines sometimes keep a trailing currency code.
      const shortMoney = next.match(new RegExp(`^${MONEY_CENTS}\\s*(?:aud)?$`, "i"));
      if (shortMoney && parseMoney(shortMoney[1]) && next.length <= 16) {
        push(line, parseMoney(shortMoney[1]), rank, `${line} ${next}`);
        break;
      }
      break;
    }
  }

  hits.sort((a, b) => b.rank - a.rank || b.amount - a.amount);
  return hits;
}

function tenderSet(tenders) {
  return new Set((tenders || []).map((t) => amountKey(t.amount)));
}

function scoreCandidate(candidate, tenders, rawText = "") {
  const keys = tenderSet(tenders);
  let score = candidate.rank * 1000;
  const key = amountKey(candidate.amount);

  if (keys.has(key)) score += 500;
  if (isMicroAmount(candidate.amount)) score -= 800;
  if (amountCorroboratedAsPayable(rawText, candidate.amount)) score += 600;
  if (/\byou\s*saved\b|\bspecials?\b/i.test(String(candidate.raw || ""))) score -= 1200;

  for (const t of tenders || []) {
    if (looksLikeGluedAmount(candidate.amount, t.amount)) {
      score -= 900;
    }
  }

  // Soft preference for typical receipt totals over tiny leftovers.
  if (candidate.amount >= 1) score += 20;
  return score;
}

/**
 * Choose the expense amount that should be approved as the receipt total.
 * @returns {{ amount: number, label: string, rank: number, source: string } | null}
 */
function pickBestExpenseTotal({ ocrAmount = null, rawText = "", lineItems = [] } = {}) {
  const fromText = extractLabeledExpenseTotals(rawText);
  const tenders = extractPaymentTenders(rawText).filter(
    (t) => !looksLikeCardPanFragment(t.raw, t.amount)
  );
  const tenderKeys = tenderSet(tenders);

  function amountLooksLikePanInText(amount) {
    const v = round2(amount);
    if (!(v > 0)) return false;
    return String(rawText || "")
      .split(/\r?\n/)
      .some((line) => {
        if (!looksLikeCardPanFragment(line, v)) return false;
        const intPart = String(Math.floor(v));
        return new RegExp(String.raw`\b${intPart}(?:\.\d{1,2})?\b`).test(line);
      });
  }

  const fromLines = [];
  for (const item of lineItems || []) {
    const label = item.description || item.label || "";
    const rank = rankTotalLabel(label);
    if (!(rank > 0)) continue;
    const amount = round2(item.amount);
    if (!(amount > 0)) continue;
    if (amountLooksLikePanInText(amount)) continue;
    // Line-item totals without cents are rare; still accept if OCR structured them.
    fromLines.push({
      label: canonicalTotalLabel(label),
      amount,
      rank,
      raw: label,
    });
  }

  const pool = [];
  const seen = new Set();

  function addCandidate(base, { amount = base.amount, source = "labeled", repaired = false } = {}) {
    const v = round2(amount);
    if (!(v > 0)) return;
    if (amountLooksLikePanInText(v)) return;
    const key = `${base.rank}:${amountKey(v)}:${String(base.label).toLowerCase()}:${source}`;
    if (seen.has(key)) return;
    seen.add(key);
    const candidate = {
      label: base.label,
      amount: v,
      rank: base.rank,
      raw: base.raw,
      source,
      repaired,
    };
    candidate.score = scoreCandidate(candidate, tenders, rawText);
    // Repaired amounts that match a tender are strongly preferred over the glue.
    if (repaired && tenderKeys.has(amountKey(v))) candidate.score += 400;
    pool.push(candidate);
  }

  for (const hit of [...fromText, ...fromLines]) {
    addCandidate(hit, { source: "labeled" });

    // If SALE TOTAL OCR looks glued relative to a card/EFTPOS amount, offer the
    // tender figure under the same TOTAL label (United $599.44 → $99.44).
    for (const t of tenders) {
      if (looksLikeGluedAmount(hit.amount, t.amount)) {
        addCandidate(hit, { amount: t.amount, source: "labeled-repaired", repaired: true });
      }
    }

    // Micro TOTAL ($0.44) while EFTPOS/VISA shows the real payable → repair.
    if (isMicroAmount(hit.amount)) {
      for (const t of tenders) {
        if (t.amount >= 1) {
          addCandidate(hit, { amount: t.amount, source: "labeled-repaired", repaired: true });
        }
      }
    }

    // TOTAL amount is GST / too small vs every tender (BP TOTAL $1.54 + DEBIT $16.90).
    if (shouldRepairLabeledAgainstTenders(hit.amount, tenders, rawText)) {
      for (const t of tenders) {
        if (t.amount >= 1) {
          addCandidate(hit, { amount: t.amount, source: "labeled-repaired", repaired: true });
        }
      }
    }
  }

  pool.sort((a, b) => b.score - a.score || b.rank - a.rank || b.amount - a.amount);

  if (pool.length) {
    const best = pool[0];
    // Prefer a repaired tender twin when the labeled TOTAL was glued, micro,
    // GST-sized, or smaller than every card amount.
    const safer = pool.find(
      (c) =>
        c.rank === best.rank &&
        c.repaired &&
        tenderKeys.has(amountKey(c.amount)) &&
        (looksLikeGluedAmount(best.amount, c.amount) ||
          isMicroAmount(best.amount) ||
          shouldRepairLabeledAgainstTenders(best.amount, tenders, rawText))
    );
    const chosen = safer || best;
    return presentPickedTotal(
      {
        amount: chosen.amount,
        label: chosen.label,
        rank: chosen.rank,
        source: chosen.source,
      },
      rawText,
      lineItems
    );
  }

  // No TOTAL label — only then consider OCR amount / tender agreement.
  const fallback = round2(ocrAmount);
  if (fallback > 0) {
    // Drop OCR amounts that only appear on a card/PAN line in the raw text.
    const panLine = String(rawText || "")
      .split(/\r?\n/)
      .find((line) => {
        if (!looksLikeCardPanFragment(line, fallback)) return false;
        const amounts = moneyAmountsIn(line);
        if (amounts.some((a) => Math.abs(a - fallback) < 0.005)) return true;
        // OCR often drops a trailing zero: 5822.1 vs 5822.10
        const intPart = String(Math.floor(fallback));
        return new RegExp(String.raw`\b${intPart}(?:\.\d{1,2})?\b`).test(line);
      });
    if (panLine) {
      /* fall through to tenders / null */
    } else if (tenderKeys.size && !tenderKeys.has(amountKey(fallback))) {
      const gluedTender = tenders.find((t) => looksLikeGluedAmount(fallback, t.amount));
      if (gluedTender) {
        return presentPickedTotal(
          { amount: gluedTender.amount, label: "Total", rank: 20, source: "ocr-repaired" },
          rawText,
          lineItems
        );
      }
      // OCR amount conflicts with every tender and looks like GST / too small.
      if (shouldRepairLabeledAgainstTenders(fallback, tenders, rawText)) {
        const top = [...tenders].sort((a, b) => b.amount - a.amount)[0];
        return presentPickedTotal(
          { amount: top.amount, label: "Total", rank: 18, source: "tender-preferred" },
          rawText,
          lineItems
        );
      }
      return presentPickedTotal({ amount: fallback, label: "Total", rank: 20, source: "ocr" }, rawText, lineItems);
    } else {
      return presentPickedTotal({ amount: fallback, label: "Total", rank: 20, source: "ocr" }, rawText, lineItems);
    }
  }

  if (tenders.length) {
    const top = [...tenders].sort((a, b) => b.amount - a.amount)[0];
    return presentPickedTotal({ amount: top.amount, label: "Total", rank: 15, source: "tender" }, rawText, lineItems);
  }

  return null;
}

/**
 * After mergeDetectedTotals, force the primary to a TOTAL/SALE TOTAL-linked amount
 * when raw text/components prove a stronger payable total exists.
 */
/**
 * A line-item or ex-GST subtotal must not beat the GST-inclusive total.
 * When the chosen amount is the ex-GST subtotal and subtotal + GST is also
 * printed, that larger figure is the payable total.
 */
/**
 * When OCR turns $110.00 into $116.00, the line items plus the printed GST
 * still describe the real total. Use that sum when it agrees with GST and
 * the scanned total does not.
 */
function preferLineSumMatchingGst(amount, gst, lineItems) {
  const total = round2(amount);
  const gstAmt = round2(gst);
  if (!(total > 0) || !(gstAmt > 0)) return total || null;
  const items = (lineItems || [])
    .map((item) => round2(item && (item.amount != null ? item.amount : item)))
    .filter((value) => value > 0 && value < total);
  if (items.length < 2) return total;
  const sum = round2(items.reduce((acc, value) => acc + value, 0));
  if (!(sum > 0) || Math.abs(sum - total) / total > 0.15) return total;
  const gap = (value) => Math.abs(value / 11 - gstAmt);
  if (gap(sum) + 0.05 < gap(total) && gap(sum) <= 0.08) return sum;
  return total;
}

function looksLikeTollStatement(text) {
  return /\b(toll|statement|linkt|e-?tag|trip)\b/i.test(String(text || ""));
}

/**
 * Toll statements print each trip and a statement total. A faded read can
 * keep the last trip ($13.20) instead of the statement total ($55.00).
 */
function preferTollStatementTotal(amount, rawText, lineItems) {
  const chosen = round2(amount);
  const text = String(rawText || "");
  if (!looksLikeTollStatement(text)) return chosen || null;
  const labeled = extractLabeledExpenseTotals(text)
    .filter((hit) => hit.rank >= 80)
    .sort((a, b) => b.rank - a.rank || b.amount - a.amount);
  const statement = labeled.find((hit) => hit.amount > (chosen || 0) + 0.5) || labeled[0];
  const { sum, count } = uniquePurchaseSum(lineItems);
  const chosenIsSingleLine =
    chosen > 0 &&
    (lineItems || []).some((row) => Math.abs(round2(row && row.amount) - chosen) < 0.02);
  // Labelled TOTAL / statement total wins over a single trip line.
  if (statement && statement.amount > 0 && (!(chosen > 0) || statement.amount > chosen + 0.5)) {
    return statement.amount;
  }
  if (count >= 2 && sum > 0 && (!(chosen > 0) || sum > chosen + 0.5)) {
    const printed = moneyAmountsIn(text).some((value) => Math.abs(value - sum) < 0.02);
    if (printed || (statement && Math.abs(statement.amount - sum) < 0.05)) return sum;
    // Faded multi-line toll photo: TOTAL unread, OCR kept one trip ($13.20)
    // while the trip lines add to the real charge ($55.00).
    if (!statement && (chosenIsSingleLine || !(chosen > 0))) return sum;
  }
  return chosen || null;
}

function preferInclusiveOverSubtotal(text, amount, gst) {
  const src = String(text || "");
  const chosen = round2(amount);
  const gstAmt = round2(gst);
  if (!(chosen > 0) || !(gstAmt > 0)) return chosen || null;
  const subLine = src
    .split(/\r?\n/)
    .find((line) => /\bsub\s*total|\bsubtotal\b/i.test(line));
  const subAmount = subLine ? rightmostMoney(subLine) : null;
  if (subAmount == null || Math.abs(subAmount - chosen) > 0.02) return chosen;
  const inclusive = round2(subAmount + gstAmt);
  if (Math.abs(inclusive - chosen) < 0.02) return chosen;
  const printed = moneyAmountsIn(src).some((value) => Math.abs(value - inclusive) < 0.02);
  return printed ? inclusive : chosen;
}

function refineExpenseDetectedTotals(detectedTotals, ocrResult = {}, components = []) {
  const purposeItems = (components || [])
    .filter((c) => c && c.detected !== false)
    .map((c) => ({ description: c.label, amount: c.amount }));

  const best = pickBestExpenseTotal({
    ocrAmount: ocrResult.amount,
    rawText: ocrResult.rawText || ocrResult.rawTextPreview || "",
    lineItems: [...purposeItems, ...(ocrResult.lineItems || [])],
  });

  const out = Array.isArray(detectedTotals) ? detectedTotals.map((t) => ({ ...t })) : [];
  // Strip card-PAN-looking rows even when we cannot find a better total.
  for (let i = out.length - 1; i >= 0; i--) {
    const row = out[i];
    const rawHint = `${row.label || ""} ${ocrResult.rawText || ocrResult.rawTextPreview || ""}`;
    const lineHit = String(ocrResult.rawText || ocrResult.rawTextPreview || "")
      .split(/\r?\n/)
      .find((line) => {
        if (!looksLikeCardPanFragment(line, row.amount)) return false;
        const intPart = String(Math.floor(Number(row.amount) || 0));
        return new RegExp(String.raw`\b${intPart}(?:\.\d{1,2})?\b`).test(line);
      });
    if (lineHit || looksLikeCardPanFragment(rawHint, row.amount)) {
      out.splice(i, 1);
    }
  }

  if (!best) {
    if (out.length) {
      for (const t of out) t.primary = false;
      out.sort((a, b) => b.amount - a.amount);
      // Prefer a remaining mid-size total over nothing; leave empty if all were PAN.
      if (out[0]) out[0].primary = true;
    }
    return out;
  }

  // Ensure the winning total is present and primary.
  let row = out.find((t) => Math.abs(Number(t.amount) - best.amount) < 0.005);
  if (!row) {
    row = { label: best.label, amount: best.amount, primary: false };
    out.unshift(row);
  } else if (best.rank >= 80) {
    // Prefer the stronger TOTAL/SALE TOTAL wording when we found one.
    row.label = best.label;
  }

  for (const t of out) t.primary = false;
  row.primary = true;
  out.sort((a, b) => Number(b.primary) - Number(a.primary) || b.amount - a.amount);
  return out;
}

module.exports = {
  extractLabeledExpenseTotals,
  extractPaymentTenders,
  preferInclusiveOverSubtotal,
  preferLineSumMatchingGst,
  pickBestExpenseTotal,
  preferTollStatementTotal,
  refineExpenseDetectedTotals,
  rankTotalLabel,
  canonicalTotalLabel,
  isRejectedTotalLabel,
  looksLikeGluedAmount,
  isGstSummaryDescription,
  isSummaryLineDescription,
  dedupePurchaseLines,
  rescueGstSizedTotal,
  looksLikeCardPanFragment,
  amountCorroboratedAsPayable,
  shouldRepairLabeledAgainstTenders,
};
