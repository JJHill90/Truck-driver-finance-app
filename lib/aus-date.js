/**
 * Australian date parsing and document-date resolution for expense/income scans.
 * Prefer labeled invoice/payment dates over the first date on the page (often a
 * YTD/period start), and never use V8's US MM/DD Date() for d/m/y strings.
 *
 * Years are clamped to a sliding window around "today" so OCR misreads like
 * 20/07/70 → 2070 do not create far-future financial years.
 */
const { getFinancialYearForDate } = require("./ato-standards");

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DMY_RE = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/;
// Do not match the tail of an ISO year (2026-11-12 must not become 26-11-12).
const DMY_GLOBAL_RE = /(?<!\d)(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})(?!\d)/g;
const ISO_GLOBAL_RE = /(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g;
const NAMED_GLOBAL_RE =
  /(?<!\d)(\d{1,2})(?:st|nd|rd|th)?[\s-]+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)[\s-]+(\d{4})(?!\d)/gi;
const YMD_SLASH_RE = /^(\d{4})[./-](\d{1,2})[./-](\d{1,2})$/;
const NAMED_MONTHS = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

/** How far back a receipt/payslip year may be (covers prior FY uploads). */
const DOCUMENT_YEAR_PAST = 20;
/** How far ahead a document year may be (next calendar year only). */
const DOCUMENT_YEAR_FUTURE = 1;

/** Labels that mark the real invoice / receipt / payment day. */
const STRONG_LABEL_RE =
  /\b(?:invoice\s*date|tax\s*invoice\s*date|receipt\s*date|transaction\s*date|payment\s*date|date\s*paid|pay\s*date|paid\s*on|date\s*of\s*payment|date\s*of\s*issue|issued?\s*on|sale\s*date|entry)\b/i;

/** A later date that is not the document day: due, exit, adjustment, print. */
const DEMOTED_LABEL_RE =
  /\b(?:due|pay\s*by|payment\s*due|exit|adjustment|printed|print(?:ed)?(?:\s*date)?|valid\s*(?:until|to|from)?|expir(?:y|es|ation)|best\s*before)\b/i;

/** EFTPOS / terminal timestamps on AU thermal dockets (DD/MM/YY HH:MM). */
const EFTPOS_TIMESTAMP_RE = /\b(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})\s+\d{1,2}:\d{2}\b/;

/**
 * Common OCR month-digit confusions on thermal paper (8↔6, 8↔0, …).
 * Only used to repair a date that is implausibly old vs today.
 */
const MONTH_DIGIT_CONFUSIONS = {
  0: [8, 9],
  3: [8],
  5: [6, 8],
  6: [8, 5, 0],
  8: [6, 0, 3],
  9: [0],
};

/**
 * Last-digit year confusions on thermal / low-contrast print (6↔8 is common).
 * Used when OCR yields an out-of-window or far-future year (18/08/2026 → 2028).
 */
const YEAR_LAST_DIGIT_CONFUSIONS = {
  0: [8, 6, 9],
  1: [7],
  3: [8, 5],
  5: [6, 3, 8],
  6: [8, 5, 0],
  7: [1],
  8: [6, 0, 3, 9],
  9: [8, 0],
};

/** Generic "Date:" near the value — still useful but below a strong label. */
const GENERIC_DATE_LABEL_RE = /\bdate\b/i;

/** Context that usually precedes a period/YTD/print date — not the document day. */
const WEAK_CONTEXT_RE =
  /\b(?:ytd|year[\s-]*to[\s-]*date|period\s*from|from\s*$|statement\s*period|printed|print(?:ed)?\s*date|due\s*date|payment\s*due|pay\s*by|valid\s*from|opening|closing|as\s*at|as\s*of)\b/i;

function pad2(n) {
  return String(n).padStart(2, "0");
}

function referenceYear(now = new Date()) {
  const y = now instanceof Date && !Number.isNaN(now.getTime()) ? now.getFullYear() : new Date().getFullYear();
  return y;
}

/** True when the year is close enough to today for a trucking receipt/payslip. */
function isPlausibleDocumentYear(year, now = new Date()) {
  if (!Number.isFinite(year)) return false;
  const ref = referenceYear(now);
  return year >= ref - DOCUMENT_YEAR_PAST && year <= ref + DOCUMENT_YEAR_FUTURE;
}

/**
 * Expand a 2-digit year into a 4-digit year inside the plausible window.
 * Prefers 20xx; falls back to 19xx only when that lands in-window (rare).
 * Returns null when neither century fits (e.g. OCR "70" → 2070 today).
 */
function expandTwoDigitYear(yy, now = new Date()) {
  const y2 = ((Number(yy) % 100) + 100) % 100;
  if (!Number.isFinite(y2)) return null;
  const cand2000 = 2000 + y2;
  if (isPlausibleDocumentYear(cand2000, now)) return cand2000;
  const cand1900 = 1900 + y2;
  if (isPlausibleDocumentYear(cand1900, now)) return cand1900;
  return null;
}

function isValidCalendarYmd(year, month, day, now = new Date()) {
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  if (!isPlausibleDocumentYear(year, now)) return false;
  const dt = new Date(year, month - 1, day);
  return dt.getFullYear() === year && dt.getMonth() === month - 1 && dt.getDate() === day;
}

function isoFromParts(year, month, day, now = new Date()) {
  if (!isValidCalendarYmd(year, month, day, now)) return null;
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/**
 * Coerce common AU / ISO date strings to YYYY-MM-DD.
 * Ambiguous d/m/y (both ≤ 12) is always treated as day/month (Australian).
 */
function toIsoAusDate(input, now = new Date()) {
  if (input == null || input === "") return null;
  if (input instanceof Date && !Number.isNaN(input.getTime())) {
    return isoFromPartsWithOcrRepairs(
      input.getFullYear(),
      input.getMonth() + 1,
      input.getDate(),
      now
    );
  }
  const s = String(input).trim();
  let m = s.match(ISO_RE);
  if (m) return isoFromPartsWithOcrRepairs(Number(m[1]), Number(m[2]), Number(m[3]), now);

  m = s.match(YMD_SLASH_RE);
  if (m) return isoFromPartsWithOcrRepairs(Number(m[1]), Number(m[2]), Number(m[3]), now);

  m = s.match(DMY_RE);
  if (m) {
    let year = Number(m[3]);
    if (year < 100) {
      // Prefer 20xx even when out of window so year-digit repair can run
      // (guessDate does year += 2000 with no clamp — e.g. 28 → 2028).
      const expanded = expandTwoDigitYear(year, now);
      year = expanded != null ? expanded : 2000 + (((year % 100) + 100) % 100);
    }
    const day = Number(m[1]);
    const month = Number(m[2]);
    return isoFromPartsWithOcrRepairs(year, month, day, now);
  }

  // Long AU forms: "8 May 2026", "08 May 2026"
  m = s.match(/^(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})$/);
  if (m) {
    const months = {
      jan: 1,
      january: 1,
      feb: 2,
      february: 2,
      mar: 3,
      march: 3,
      apr: 4,
      april: 4,
      may: 5,
      jun: 6,
      june: 6,
      jul: 7,
      july: 7,
      aug: 8,
      august: 8,
      sep: 9,
      sept: 9,
      september: 9,
      oct: 10,
      october: 10,
      nov: 11,
      november: 11,
      dec: 12,
      december: 12,
    };
    const month = months[m[2].toLowerCase()];
    if (month) return isoFromPartsWithOcrRepairs(Number(m[3]), month, Number(m[1]), now);
  }

  return null;
}

function financialYearForAusDate(dateInput, now = new Date()) {
  const iso = toIsoAusDate(dateInput, now);
  if (!iso) return null;
  return getFinancialYearForDate(iso);
}

/**
 * Words that belong to this date only. A previous date on the same line
 * must not lend its "Date:" label to the due / adjustment date after it.
 */
function contextTouching(text, index) {
  const before = String(text || "").slice(Math.max(0, index - 72), index);
  const pieces = before.split(
    /\d{4}-\d{2}-\d{2}|\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]{3,9}\s+\d{4}/i
  );
  return String(pieces[pieces.length - 1] || "")
    .replace(/\s+/g, " ")
    .trim();
}

function rankDateContext(ctx, purpose) {
  const c = String(ctx || "");
  const tail = c.slice(-36);
  const nearest = tail.slice(-22);
  // The label touching this date wins. "Invoice date … Due date 25/11/2026"
  // must not lend the invoice label to the due day.
  const dueNearest = /\b(?:payment\s*due|due\s*date|pay\s*by|due)\s*:?\s*$/i.test(nearest);
  const invoiceNearest = /\b(?:invoice\s*date|issue\s*date|date\s*of\s*issue|receipt\s*date|tax\s*date)\b/i.test(
    nearest
  );
  if (dueNearest && !invoiceNearest) return 8;
  // "Date: 01/11/2026 Due: 15/11/2026" — the due date's lookbehind still
  // contains "Date:", which used to tie the ranks and keep the later day.
  if (DEMOTED_LABEL_RE.test(tail) && !/\b(?:payment\s*date|date\s*paid|date\s*of\s*issue|issued|invoice\s*date|receipt\s*date)\b/i.test(tail)) {
    return 8;
  }
  if (DEMOTED_LABEL_RE.test(c) && !STRONG_LABEL_RE.test(c)) return 8;
  if (STRONG_LABEL_RE.test(c)) {
    if (/payment|paid|pay\s*date/i.test(c)) return purpose === "income" ? 96 : 90;
    return 100;
  }
  if (WEAK_CONTEXT_RE.test(c)) return 12;
  if (GENERIC_DATE_LABEL_RE.test(c)) return 75;
  return 40;
}

function daysBetweenIso(a, b) {
  const da = new Date(`${a}T00:00:00`);
  const db = new Date(`${b}T00:00:00`);
  return Math.round((db - da) / 86400000);
}

function yearLastDigitAlternatives(year) {
  const y = Number(year);
  if (!Number.isFinite(y) || y < 1000 || y > 9999) return [];
  const last = y % 10;
  const stem = y - last;
  return (YEAR_LAST_DIGIT_CONFUSIONS[last] || [])
    .map((d) => stem + d)
    .filter((alt) => alt !== y);
}

/**
 * When OCR misreads a year so the date is out of the plausible window, more
 * than a day in the future, or a whole year off (2026 → 2020 / 2016), try
 * last-digit confusions and, for far-off years, the current / previous year.
 * Keeps day/month. Does not rewrite last-FY dates (1–4 years old).
 */
function maybeRepairConfusedYear(year, month, day, now = new Date(), options = {}) {
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  const currentYear = now.getFullYear();
  const todayIso = isoFromParts(currentYear, now.getMonth() + 1, now.getDate(), now);
  if (!todayIso) return null;

  const directOk = isValidCalendarYmd(year, month, day, now);
  const directIso = directOk ? `${year}-${pad2(month)}-${pad2(day)}` : null;
  const directAge = directIso != null ? daysBetweenIso(directIso, todayIso) : null;
  const yearDelta = currentYear - year;
  // A due date a few weeks ahead is still this year. Do not snap 26/11/2026
  // back to 2025 just because it is more than one day in the future.
  if (
    directIso &&
    directAge != null &&
    directAge < 0 &&
    directAge >= -45 &&
    Math.abs(year - currentYear) <= 1
  ) {
    return null;
  }
  const lastDigitNeeds = !directIso || directAge < -1;
  // OCR-only: thermal slips like 2026 → 2020 / 2016. Off for stored/manual ISO
  // dates so a real 2014 label or ledger row is not rewritten.
  const farOffYear =
    Boolean(options.allowFarYearSnap) &&
    Number.isFinite(yearDelta) &&
    Math.abs(yearDelta) >= 5 &&
    isPlausibleDocumentYear(year, now);
  if (!lastDigitNeeds && !farOffYear) return null;

  let best = null;
  let bestScore = -Infinity;
  const consider = (altYear) => {
    const alt = isoFromParts(altYear, month, day, now);
    if (!alt) return;
    const age = daysBetweenIso(alt, todayIso);
    if (age < -1) return;
    // Only accept nearby alternatives — do not jump to multi-year-old dates.
    if (age > 400) return;
    // Prefer recent dockets (typical scan-soon-after-purchase).
    const score = age <= 120 ? 2000 - age : 800 - age / 5;
    if (score > bestScore) {
      bestScore = score;
      best = alt;
    }
  };

  for (const altYear of yearLastDigitAlternatives(year)) {
    consider(altYear);
  }
  // In-window but a whole year off (2020, 2016): also try this year / last year.
  // Do not snap out-of-window junk (20/07/70 → 2070) onto today.
  if (farOffYear) {
    consider(currentYear);
    consider(currentYear - 1);
  }
  return best;
}

/**
 * When OCR misreads a month digit (20/08/26 → 20/06/26) on a same-day or
 * very recent thermal receipt, prefer the confusion alternative closest to today.
 */
function maybeRepairConfusedMonth(iso, now = new Date()) {
  if (!iso) return null;
  const parts = String(iso).split("-").map(Number);
  if (parts.length !== 3) return null;
  const [year, month, day] = parts;
  const todayIso = isoFromParts(now.getFullYear(), now.getMonth() + 1, now.getDate(), now);
  if (!todayIso) return null;

  const ageDays = daysBetweenIso(iso, todayIso);
  // Only repair dates that look "too old" for a fresh scan (2+ weeks), while
  // still in the same calendar year / plausible window.
  if (!(ageDays >= 14)) return null;

  const confusions = MONTH_DIGIT_CONFUSIONS[month] || [];
  let best = null;
  for (const altMonth of confusions) {
    const alt = isoFromParts(year, altMonth, day, now);
    if (!alt) continue;
    const altAge = daysBetweenIso(alt, todayIso);
    // Prefer alternatives within the last few days (typical for "scan now").
    if (altAge < 0 || altAge > 3) continue;
    if (!best || Math.abs(altAge) < Math.abs(daysBetweenIso(best, todayIso))) {
      best = alt;
    }
  }
  return best;
}

/** Build ISO date, applying year then month OCR digit repairs when needed. */
function isoFromPartsWithOcrRepairs(year, month, day, now = new Date(), options = {}) {
  const repairedYear = maybeRepairConfusedYear(year, month, day, now, options);
  let iso = repairedYear || isoFromParts(year, month, day, now);
  if (!iso) return null;
  const repairedMonth = maybeRepairConfusedMonth(iso, now);
  return repairedMonth || iso;
}

function boostEftposTimestamp(src, iso) {
  if (!iso || !src) return 0;
  const match = String(src).match(EFTPOS_TIMESTAMP_RE);
  if (!match) return 0;
  const tsIso = toIsoAusDate(match[1]);
  if (tsIso && tsIso === iso) return 45;
  return 0;
}

/**
 * A contrast pass can drop the first 1 of 11/11/2026 and leave 1/11/2026 15:08,
 * while the other pass still has 11/2026 15:08 or 11/11/2026 15:08.
 * Same clock + a repeated day/month wins over the truncated day.
 */
function preferRepeatedDayTimestamp(src, iso) {
  const parts = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!parts) return iso;
  const year = Number(parts[1]);
  const month = Number(parts[2]);
  const day = Number(parts[3]);
  if (!(month >= 1 && month <= 12) || month === day) return iso;
  if (!String(month).endsWith(String(day)) || String(month).length <= String(day).length) return iso;
  const repeated = `${year}-${pad2(month)}-${pad2(month)}`;
  const stampRe = /(?<![\d./-])(\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{1,2}[./-]\d{4})\s+(\d{1,2}:\d{2})\b/g;
  let chosenClock = "";
  const repeatedClocks = new Set();
  let match;
  while ((match = stampRe.exec(String(src || ""))) != null) {
    const parsed = parseFlexibleDocumentToken(match[1]);
    if (!parsed) continue;
    if (parsed === iso && !chosenClock) chosenClock = match[2];
    if (parsed === repeated) repeatedClocks.add(match[2]);
  }
  if (chosenClock && repeatedClocks.has(chosenClock)) return repeated;
  return iso;
}

/**
 * Find the best document date in OCR text (AU day/month).
 * @returns {{ date: string, rank: number, label: string } | null}
 */
function parseFlexibleDocumentToken(token, now = new Date()) {
  const raw = String(token || "").trim();
  // OCR often reads the slashes in 02/12/2026 as 1s: 0211212026.
  const slashAsOne = raw.match(/^(\d{2})1(\d{2})1(\d{4})$/);
  if (slashAsOne) return toIsoAusDate(`${slashAsOne[1]}/${slashAsOne[2]}/${slashAsOne[3]}`, now);
  const compact = raw.match(/^(\d{2})(\d{2})(\d{4})$/);
  if (compact) return toIsoAusDate(`${compact[1]}/${compact[2]}/${compact[3]}`, now);
  // Repeated day/month collapsed by OCR: 11/11/2026 → 11/2026.
  const collapsed = raw.match(/^(\d{1,2})[./-](\d{4})$/);
  if (collapsed) {
    const n = Number(collapsed[1]);
    const year = Number(collapsed[2]);
    if (n >= 1 && n <= 12 && year >= 1990) return toIsoAusDate(`${n}/${n}/${year}`, now);
  }
  return toIsoAusDate(raw, now);
}

/**
 * The date that belongs to Invoice date / Issue date, including a value on
 * the next line and an 8-digit DDMMYYYY with the slashes dropped.
 * Stops before Due date so a later due day is not the document date.
 */
const DOCUMENT_DATE_TOKEN_RE =
  /(\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{1,2}[./-]\d{4}|(?<!\d)\d{2}1\d{2}1\d{4}(?!\d)|(?<!\d)\d{8}(?!\d)|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})/;

/** Invoice / issue label, including thermal misreads such as "Ivope date". */
const INVOICE_DATE_LABEL_RE =
  /\b(?:invoice\s*date|iuoice\s*date|invo[i1l]ce\s*date|ivope\s*date|invoce\s*date|invoipe\s*date|issue\s*date|date\s*of\s*issue|tax\s*date)\b/gi;

/**
 * "07Y2026" is 07/11/2026 when the slashes and the 11 collapse into one Y.
 * Only used in the stretch that belongs to the invoice date.
 */
function collapsedSlashElevenDate(slice, now) {
  const repaired = String(slice || "").match(/\b(0?[1-9]|[12]\d|3[01])Y(20\d{2})\b/);
  if (!repaired) return null;
  return parseFlexibleDocumentToken(`${repaired[1]}/11/${repaired[2]}`, now);
}

function extractLabeledInvoiceDate(text, now = new Date()) {
  const src = String(text || "");
  const labelRe = new RegExp(INVOICE_DATE_LABEL_RE.source, "gi");
  let match;
  while ((match = labelRe.exec(src))) {
    const window = src.slice(match.index + match[0].length, match.index + match[0].length + 160);
    const stop = window.search(/\b(?:due\s*da[lt]e|payment\s*due|pay\s*by|bill\s*to|sold\s*to)\b/i);
    const slice = stop >= 0 ? window.slice(0, stop) : window;
    let token = slice.match(DOCUMENT_DATE_TOKEN_RE);
    // "Invoice date    Due date" on one header line, then "11/11/2026    25/11/2026".
    // The first date after that pair is the invoice date. A due date on a later
    // line is not that pair — taking it turned a missed invoice day into the due day.
    if (!token && stop >= 0 && !/[\r\n]/.test(slice)) {
      const afterDue = window.slice(stop).replace(/^\s*(?:due\s*date|payment\s*due|pay\s*by)\b/i, "");
      token = afterDue.match(DOCUMENT_DATE_TOKEN_RE);
    }
    if (token) {
      const iso = parseFlexibleDocumentToken(token[1], now);
      if (iso) return iso;
    }
    const collapsed = collapsedSlashElevenDate(slice, now);
    if (collapsed) return collapsed;
  }
  return null;
}

/** Dates that belong to Due / Payment due / Pay by, not the transaction day. */
function extractLabeledDueDates(text, now = new Date()) {
  const src = String(text || "");
  const found = [];
  const labelRe = /\b(?:payment\s*due|due\s*da[lt]e|pay\s*by|(?<!amount\s)due(?=\s*:))\b/gi;
  let match;
  while ((match = labelRe.exec(src))) {
    const window = src.slice(match.index + match[0].length, match.index + match[0].length + 80);
    const stop = window.search(/\b(?:invoice\s*date|issue\s*date|bill\s*to|sold\s*to)\b/i);
    let slice = stop >= 0 ? window.slice(0, stop) : window;
    // Column OCR puts "Bill to" on the same line as the due day. Keep that day.
    if (stop >= 0 && !DOCUMENT_DATE_TOKEN_RE.test(slice)) {
      const sameLine = window.slice(stop).split(/\r?\n/)[0];
      if (DOCUMENT_DATE_TOKEN_RE.test(sameLine)) slice = sameLine;
    }
    const dates = [];
    const tokenRe = new RegExp(DOCUMENT_DATE_TOKEN_RE.source, "g");
    let token;
    while ((token = tokenRe.exec(slice))) dates.push(token[1]);
    // A header "Invoice date Due date" then two dates: the due label's own
    // day is the second one. A "Due date 25/11/2026" line is the first.
    const picked = dates.length > 1 ? dates[1] : dates[0];
    if (!picked) continue;
    const iso = parseFlexibleDocumentToken(picked, now);
    if (iso && !found.includes(iso)) found.push(iso);
  }
  return found;
}

function extractBestDocumentDate(text, purpose = "expense", now = new Date()) {
  const src = String(text || "");
  if (!src.trim()) return null;

  let best = null;
  DMY_GLOBAL_RE.lastIndex = 0;
  let match;
  while ((match = DMY_GLOBAL_RE.exec(src)) != null) {
    let year = Number(match[3]);
    if (year < 100) {
      const expanded = expandTwoDigitYear(year, now);
      year = expanded != null ? expanded : 2000 + (((year % 100) + 100) % 100);
    }
    const day = Number(match[1]);
    const month = Number(match[2]);
    const iso = isoFromPartsWithOcrRepairs(year, month, day, now, { allowFarYearSnap: true });
    if (!iso) continue;

    const ctx = contextTouching(src, match.index);
    let rank = rankDateContext(ctx, purpose);
    rank += boostEftposTimestamp(src, iso);
    // Year/month repairs already applied in isoFromPartsWithOcrRepairs.
    if (iso !== isoFromParts(year, month, day, now)) rank += 20;
    const candidate = { date: iso, rank, label: ctx.slice(-40) };

    if (
      !best ||
      candidate.rank > best.rank ||
      (candidate.rank === best.rank && candidate.date > best.date)
    ) {
      best = candidate;
    }
  }

  // ISO dates (YYYY-MM-DD). A labeled ISO day beats a later due date.
  ISO_GLOBAL_RE.lastIndex = 0;
  let im;
  while ((im = ISO_GLOBAL_RE.exec(src)) != null) {
    const iso = isoFromPartsWithOcrRepairs(Number(im[1]), Number(im[2]), Number(im[3]), now, {
      allowFarYearSnap: false,
    });
    if (!iso) continue;
    const ctx = contextTouching(src, im.index);
    let rank = rankDateContext(ctx, purpose);
    if (iso !== isoFromParts(Number(im[1]), Number(im[2]), Number(im[3]), now)) rank += 20;
    const candidate = { date: iso, rank, label: ctx.slice(-40) };
    if (
      !best ||
      candidate.rank > best.rank ||
      (candidate.rank === best.rank && candidate.date > best.date)
    ) {
      best = candidate;
    }
  }

  NAMED_GLOBAL_RE.lastIndex = 0;
  let named;
  while ((named = NAMED_GLOBAL_RE.exec(src)) != null) {
    const month = NAMED_MONTHS[String(named[2]).slice(0, 3).toLowerCase()];
    const iso = isoFromPartsWithOcrRepairs(Number(named[3]), month, Number(named[1]), now, {
      allowFarYearSnap: false,
    });
    if (!iso) continue;
    const ctx = contextTouching(src, named.index);
    let rank = rankDateContext(ctx, purpose);
    const candidate = { date: iso, rank, label: ctx.slice(-40) };
    if (
      !best ||
      candidate.rank > best.rank ||
      (candidate.rank === best.rank && candidate.date > best.date)
    ) {
      best = candidate;
    }
  }

  return best;
}

/**
 * Pick the invoice/payment date that should drive FY placement.
 * Prefer labeled text / payment date over a weak first-match OCR date.
 */
function resolveDocumentDate({
  ocrDate = null,
  rawText = "",
  purpose = "expense",
  payPeriod = null,
  now = new Date(),
} = {}) {
  const purposeKey = purpose === "income" ? "income" : "expense";
  const fromText = extractBestDocumentDate(rawText, purposeKey, now);
  const ocrIso = toIsoAusDate(ocrDate, now);
  const paymentIso = toIsoAusDate(payPeriod && payPeriod.paymentDate, now);
  const periodEndIso = toIsoAusDate(payPeriod && payPeriod.to, now);

  const candidates = [];
  const labeledInvoice = extractLabeledInvoiceDate(rawText, now);
  const dueDates = extractLabeledDueDates(rawText, now);
  if (labeledInvoice) {
    candidates.push({ date: labeledInvoice, rank: 100, source: "invoiceLabel" });
  }
  if (fromText) {
    candidates.push({ date: fromText.date, rank: fromText.rank, source: "text" });
  }
  if (paymentIso) {
    candidates.push({
      date: paymentIso,
      rank: purposeKey === "income" ? 94 : 88,
      source: "payment",
    });
  }
  if (periodEndIso) {
    candidates.push({
      date: periodEndIso,
      rank: purposeKey === "income" ? 70 : 50,
      source: "periodEnd",
    });
  }
  if (ocrIso) {
    // Downgrade OCR date when raw text shows it was only a weak period/YTD hit.
    let rank = 55;
    if (fromText && fromText.date === ocrIso) rank = Math.min(rank, fromText.rank);
    else if (fromText && fromText.rank >= 75 && fromText.date !== ocrIso) rank = 35;
    candidates.push({ date: ocrIso, rank, source: "ocr" });
  }

  if (!candidates.length) return null;

  // A due date must not outrank a labelled invoice / issue date, including
  // when Vision put the due date in the date field.
  if (labeledInvoice) {
    for (const cand of candidates) {
      if (cand.date !== labeledInvoice && dueDates.includes(cand.date)) cand.rank = Math.min(cand.rank, 4);
    }
  }

  // Final pass: repair OCR month/year digit confusion on the winning candidate
  // when the scan is clearly "today-ish" (e.g. 20/06/26 vs 20/08/26, or 2028 vs 2026).
  candidates.sort((a, b) => {
    if (b.rank !== a.rank) return b.rank - a.rank;
    return a.date < b.date ? 1 : a.date > b.date ? -1 : 0;
  });
  const top = candidates[0];
  const keepRepeatedDay = (iso) => preferRepeatedDayTimestamp(rawText, iso) || iso;
  // A labeled invoice / receipt day is already the document date. Do not
  // snap it toward today or let a due date a month later replace it.
  // Still repair a 6↔8 day slip when the due date matches 7/14/21/30-day terms.
  if (top.rank >= 75) {
    const repaired = repairInvoiceDayAgainstDueDate(top.date, rawText, now);
    return keepRepeatedDay(repaired.date);
  }
  const parts = String(top.date || "").split("-").map(Number);
  if (parts.length === 3) {
    const repaired = isoFromPartsWithOcrRepairs(parts[0], parts[1], parts[2], now, {
      allowFarYearSnap: top.rank < 60,
    });
    if (repaired) return keepRepeatedDay(repaired);
  }
  const repairedMonth = maybeRepairConfusedMonth(top.date, now);
  const againstDue = repairInvoiceDayAgainstDueDate(repairedMonth || top.date, rawText, now);
  return keepRepeatedDay(againstDue.date);
}

const COMMON_PAYMENT_TERMS = new Set([7, 14, 21, 28, 30]);
const DAY_DIGIT_CONFUSIONS = { 6: [8], 8: [6] };

/**
 * 18/11/2026 is often read as 16/11/2026. If the due date is 14 days after
 * the 18th and 16 days after the 16th, keep the day that matches the terms.
 */
function repairInvoiceDayAgainstDueDate(iso, rawText, now = new Date()) {
  const dueDates = extractLabeledDueDates(rawText, now);
  if (!iso || !dueDates.length) return { date: iso, unsure: false };
  const due = dueDates[0];
  const gap = daysBetweenIso(iso, due);
  if (COMMON_PAYMENT_TERMS.has(gap)) return { date: iso, unsure: false };
  const parts = String(iso).split("-").map(Number);
  if (parts.length !== 3) return { date: iso, unsure: false };
  const last = parts[2] % 10;
  const stem = parts[2] - last;
  for (const digit of DAY_DIGIT_CONFUSIONS[last] || []) {
    const alt = isoFromParts(parts[0], parts[1], stem + digit, now);
    if (!alt) continue;
    if (COMMON_PAYMENT_TERMS.has(daysBetweenIso(alt, due))) return { date: alt, unsure: false };
  }
  if (gap > 0 && gap <= 45) return { date: iso, unsure: true };
  return { date: iso, unsure: false };
}

module.exports = {
  toIsoAusDate,
  financialYearForAusDate,
  extractBestDocumentDate,
  extractLabeledInvoiceDate,
  extractLabeledDueDates,
  parseFlexibleDocumentToken,
  resolveDocumentDate,
  repairInvoiceDayAgainstDueDate,
  preferRepeatedDayTimestamp,
  isValidCalendarYmd,
  isPlausibleDocumentYear,
  expandTwoDigitYear,
  maybeRepairConfusedMonth,
  maybeRepairConfusedYear,
  isoFromPartsWithOcrRepairs,
  DOCUMENT_YEAR_PAST,
  DOCUMENT_YEAR_FUTURE,
};
