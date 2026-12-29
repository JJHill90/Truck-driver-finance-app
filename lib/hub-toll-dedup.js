/**
 * GoTaxation Hub Pro — Heavy-Vehicle Toll & Road-Charge Deduplicator.
 *
 * Parses multi-trip toll statements into trips, cross-checks standalone toll
 * receipts and other statements, and flags likely double-claims. Read-only
 * against the ledger: never edits or deletes a row. Suite does not call this.
 */

const { getFinancialYearForDate } = require("./ato-standards");
const { withActiveLedger } = require("./ledger-lifecycle");
const { toIsoAusDate } = require("./aus-date");

const AMOUNT_TOLERANCE = 0.02;
const TOLL_HINT_RE =
  /\b(toll|tolls|motorway|linkt|e-?tag|road[\s-]*charge|gateway|eastlink|citylink|airport\s*link)\b/i;
const STATEMENT_HINT_RE = /\b(statement|period|trips?|account)\b/i;
const PERIOD_RE =
  /(?:statement\s*)?period\s*[:-]?\s*(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})\s*(?:to|-|–|—)\s*(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})/i;
const TIME_RE = /\b([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?\b/;
const TAG_RE = /\b(?:tag|e-?tag|tag\s*id)[:\s#-]*([A-Z0-9-]{4,})\b/i;
const PLATE_RE = /\b(?:plate|rego|registration)[:\s#-]*([A-Z0-9]{3,8})\b/i;
const MONEY_RE = /\$?\s*(-?\d{1,4}(?:,\d{3})*\.\d{2})\b/;
const DATE_RE = /\b(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{4}-\d{2}-\d{2})\b/;

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function isoDate(value) {
  if (value == null || value === "") return null;
  return toIsoAusDate(value) || String(value).slice(0, 10) || null;
}

function fyOf(entry, fy) {
  if (!fy) return true;
  return getFinancialYearForDate(entry && entry.date) === fy;
}

function blobOf(expense, receipt) {
  const ocr = (receipt && receipt.ocrResult) || {};
  const lines = Array.isArray(ocr.lineItems)
    ? ocr.lineItems.map((row) => `${row.description || row.label || ""} ${row.amount != null ? row.amount : ""}`).join("\n")
    : "";
  return [
    expense && expense.vendor,
    expense && expense.description,
    expense && expense.notes,
    receipt && receipt.filename,
    ocr.vendor,
    ocr.rawText,
    ocr.rawTextPreview,
    lines,
  ]
    .filter(Boolean)
    .join("\n");
}

function receiptForExpense(records, expense) {
  const receipts = (records && records.receipts) || [];
  const id = expense && expense.receiptId;
  if (id) {
    const found = receipts.find((r) => r && String(r.id) === String(id) && !r.deletedAt);
    if (found) return found;
  }
  if (!expense || !expense.id) return null;
  return (
    receipts.find(
      (r) => r && !r.deletedAt && r.linkedExpenseId && String(r.linkedExpenseId) === String(expense.id)
    ) || null
  );
}

function isTollExpense(expense, receipt) {
  if (!expense) return false;
  if (expense.category === "parking_tolls" || expense.category === "parking") return true;
  return TOLL_HINT_RE.test(blobOf(expense, receipt));
}

function parsePeriod(text) {
  const hit = String(text || "").match(PERIOD_RE);
  if (!hit) return null;
  const start = isoDate(hit[1]);
  const end = isoDate(hit[2]);
  if (!start || !end) return null;
  return { start, end };
}

function looksLikeStatement(text, trips) {
  const src = String(text || "");
  if (parsePeriod(src)) return true;
  if (STATEMENT_HINT_RE.test(src) && TOLL_HINT_RE.test(src) && trips.length >= 2) return true;
  return trips.length >= 2;
}

function parseTripLine(line) {
  const src = String(line || "").trim();
  if (!src) return null;
  if (/\b(total|gst|subtotal|amount\s*due|balance|statement\s*period)\b/i.test(src)) return null;
  const money = src.match(MONEY_RE);
  if (!money) return null;
  const amount = round2(String(money[1]).replace(/,/g, ""));
  if (!(Math.abs(amount) > 0)) return null;
  const dateHit = src.match(DATE_RE);
  const timeHit = src.match(TIME_RE);
  const tagHit = src.match(TAG_RE);
  const plateHit = src.match(PLATE_RE);
  const gantry = src
    .replace(DATE_RE, " ")
    .replace(TIME_RE, " ")
    .replace(MONEY_RE, " ")
    .replace(TAG_RE, " ")
    .replace(PLATE_RE, " ")
    .replace(/\b(trip|toll|gantry)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!dateHit && !/\btrip\b/i.test(src) && !TOLL_HINT_RE.test(src) && gantry.length < 3) return null;
  return {
    date: dateHit ? isoDate(dateHit[1]) : null,
    time: timeHit ? `${timeHit[1].padStart(2, "0")}:${timeHit[2]}` : "",
    tag: tagHit ? tagHit[1].toUpperCase() : "",
    plate: plateHit ? plateHit[1].toUpperCase() : "",
    gantry: gantry || "",
    amount: Math.abs(amount),
    raw: src,
  };
}

function dropStatementTotalTrips(trips) {
  if (!Array.isArray(trips) || trips.length < 2) return trips || [];
  return trips.filter((trip, _i, all) => {
    const others = all.filter((row) => row !== trip);
    if (others.length < 1) return true;
    const sum = round2(others.reduce((total, row) => total + (Number(row.amount) || 0), 0));
    if (Math.abs(sum - trip.amount) > AMOUNT_TOLERANCE) return true;
    const raw = String(trip.raw || "");
    if (/\btrip\b/i.test(raw) && trip.date) return true;
    return false;
  });
}

function parseTollTrips(text, lineItems) {
  const trips = [];
  const seen = new Set();
  const push = (trip) => {
    if (!trip) return;
    const gantry = String(trip.gantry || "").toLowerCase();
    const key = `${trip.date || ""}|${trip.amount}|${gantry}`;
    const amountKey = `amt|${trip.amount}`;
    if (seen.has(key)) return;
    // Line-item rows often omit the trip date; don't count them again.
    if (!trip.date && seen.has(amountKey)) return;
    seen.add(key);
    seen.add(amountKey);
    trips.push(trip);
  };
  for (const line of String(text || "").split(/\r?\n/)) push(parseTripLine(line));
  for (const row of lineItems || []) {
    const desc = String((row && (row.description || row.label)) || "");
    const amount = row && row.amount != null ? Number(row.amount) : null;
    const line = amount != null && Number.isFinite(amount) ? `${desc} ${amount.toFixed(2)}` : desc;
    push(parseTripLine(line));
  }
  return dropStatementTotalTrips(trips);
}

function periodsOverlap(a, b) {
  if (!a || !b || !a.start || !a.end || !b.start || !b.end) return false;
  return a.start <= b.end && b.start <= a.end;
}

function amountsClose(a, b) {
  return Math.abs(round2(a) - round2(b)) <= AMOUNT_TOLERANCE;
}

function flagId(parts) {
  return parts.filter(Boolean).join(":");
}

function reviewsOf(records) {
  const raw = records && records.tollDedupReviews;
  return raw && typeof raw === "object" ? raw : {};
}

/**
 * @param {object} records
 * @param {{ financialYear?: string }} [opts]
 */
function buildHubTollDedup(records = {}, opts = {}) {
  const live = withActiveLedger(records);
  const fy = opts.financialYear || (live.profile && live.profile.financialYear) || "";
  const reviews = reviewsOf(records);
  const expenses = (live.expenses || []).filter((row) => row && fyOf(row, fy));

  const statements = [];
  const standalones = [];

  for (const expense of expenses) {
    const receipt = receiptForExpense(live, expense);
    if (!isTollExpense(expense, receipt)) continue;
    const text = blobOf(expense, receipt);
    const ocr = (receipt && receipt.ocrResult) || {};
    const trips = parseTollTrips(text, ocr.lineItems || expense.lineItems);
    const period = parsePeriod(text);
    const statement = looksLikeStatement(text, trips);
    const row = {
      id: expense.id,
      date: isoDate(expense.date),
      vendor: expense.vendor || "",
      amount: round2(expense.amount),
      category: expense.category || "",
      receiptId: (receipt && receipt.id) || expense.receiptId || null,
      period,
      trips,
      statement,
      text,
    };
    if (statement) statements.push(row);
    else standalones.push(row);
  }

  const flags = [];

  for (const statement of statements) {
    for (const trip of statement.trips) {
      const tripDate = trip.date || statement.date;
      if (!tripDate) continue;
      for (const receipt of standalones) {
        if (!receipt.date || receipt.date !== tripDate) continue;
        if (!amountsClose(receipt.amount, trip.amount)) continue;
        const id = flagId(["trip", statement.id, receipt.id, tripDate, trip.amount]);
        flags.push({
          id,
          code: "statement_receipt_trip",
          statementId: statement.id,
          receiptExpenseId: receipt.id,
          date: tripDate,
          amount: trip.amount,
          gantry: trip.gantry || "",
          time: trip.time || "",
          tag: trip.tag || "",
          plate: trip.plate || "",
          message: `Possible double-claim: ${tripDate} toll ${trip.amount.toFixed(2)} appears on statement “${statement.vendor || statement.id}” and on receipt “${receipt.vendor || receipt.id}”.`,
          reviewed: Boolean(reviews[id] && reviews[id].reviewedAt),
          reviewedAt: (reviews[id] && reviews[id].reviewedAt) || null,
        });
      }
    }
  }

  for (let i = 0; i < statements.length; i += 1) {
    for (let j = i + 1; j < statements.length; j += 1) {
      const a = statements[i];
      const b = statements[j];
      if (!periodsOverlap(a.period, b.period)) continue;
      const id = flagId(["period", a.id, b.id, a.period.start, b.period.start]);
      flags.push({
        id,
        code: "overlapping_statement_period",
        statementId: a.id,
        otherStatementId: b.id,
        date: a.period.start,
        amount: null,
        message: `Overlapping toll statement periods: “${a.vendor || a.id}” ${a.period.start}–${a.period.end} and “${b.vendor || b.id}” ${b.period.start}–${b.period.end}.`,
        reviewed: Boolean(reviews[id] && reviews[id].reviewedAt),
        reviewedAt: (reviews[id] && reviews[id].reviewedAt) || null,
      });
    }
  }

  const open = flags.filter((flag) => !flag.reviewed);
  return {
    product: "haulage",
    readOnly: true,
    financialYear: fy,
    generatedAt: new Date().toISOString(),
    statementCount: statements.length,
    standaloneCount: standalones.length,
    tripCount: statements.reduce((sum, row) => sum + row.trips.length, 0),
    flagCount: flags.length,
    openFlagCount: open.length,
    ready: open.length === 0,
    note:
      open.length > 0
        ? `${open.length} possible toll double-claim${open.length === 1 ? "" : "s"} to review before BAS / EOFY. Nothing is deleted automatically.`
        : flags.length
          ? "Reviewed toll flags stay listed. Nothing was deleted."
          : statements.length || standalones.length
            ? "No overlapping toll statements or matching trip receipts in this financial year."
            : "No toll or road-charge rows in this financial year.",
    statements: statements.map((row) => ({
      id: row.id,
      date: row.date,
      vendor: row.vendor,
      amount: row.amount,
      period: row.period,
      trips: row.trips,
    })),
    flags,
    openFlags: open,
  };
}

function markTollDedupReviewed(records, flagIdValue, actor) {
  if (!records || typeof records !== "object") return records;
  const id = String(flagIdValue || "").trim();
  if (!id) return records;
  if (!records.tollDedupReviews || typeof records.tollDedupReviews !== "object") {
    records.tollDedupReviews = {};
  }
  records.tollDedupReviews[id] = {
    reviewedAt: new Date().toISOString(),
    reviewedBy: actor || "",
  };
  return records;
}

module.exports = {
  AMOUNT_TOLERANCE,
  parseTollTrips,
  parsePeriod,
  buildHubTollDedup,
  markTollDedupReviewed,
  isTollExpense,
};
