/**
 * GoTaxation Hub Pro — BAS quarter starter.
 * When a new BAS quarter begins, summarise last quarter, list unresolved
 * scans, and give a lodge-by checklist. Suite does not call this.
 */

const { withActiveLedger } = require("./ledger-lifecycle");
const { periodForQuarter, buildBasPack } = require("./suite/bas-pack");
const { auLocalIsoDate } = require("./au-local-date");

const QUARTERS = [
  { id: "q1", label: "Q1 Jul–Sep" },
  { id: "q2", label: "Q2 Oct–Dec" },
  { id: "q3", label: "Q3 Jan–Mar" },
  { id: "q4", label: "Q4 Apr–Jun" },
];

function asDate(now) {
  if (now instanceof Date && !Number.isNaN(now.getTime())) return now;
  const parsed = new Date(now);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

function currentQuarterId(now = new Date()) {
  const iso = auLocalIsoDate(asDate(now), "Australia/Sydney");
  const month = Number(String(iso).slice(5, 7)) || 1;
  if (month >= 7 && month <= 9) return "q1";
  if (month >= 10) return "q2";
  if (month <= 3) return "q3";
  return "q4";
}

function previousQuarter(quarterId, fy) {
  const id = String(quarterId || "");
  const year = String(fy || "");
  const start = Number(year.split("-")[0]) || 0;
  if (id === "q1") {
    const prevStart = start - 1;
    return { quarter: "q4", financialYear: prevStart ? `${prevStart}-${String(prevStart + 1).slice(-2)}` : year };
  }
  if (id === "q2") return { quarter: "q1", financialYear: year };
  if (id === "q3") return { quarter: "q2", financialYear: year };
  return { quarter: "q3", financialYear: year };
}

function daysUntil(iso, now = new Date()) {
  if (!iso) return null;
  const todayIso = auLocalIsoDate(asDate(now), "Australia/Sydney");
  const a = Date.parse(`${todayIso}T00:00:00Z`);
  const b = Date.parse(`${iso}T00:00:00Z`);
  return Math.round((b - a) / 86400000);
}

function unresolvedItems(records = {}) {
  const receipts = Array.isArray(records.receipts) ? records.receipts : [];
  const expenseIds = new Set((records.expenses || []).filter((row) => row && !row.deletedAt).map((row) => String(row.id)));
  const incomeIds = new Set((records.income || []).filter((row) => row && !row.deletedAt).map((row) => String(row.id)));
  const pendingScans = receipts.filter((row) => {
    if (!row || row.deletedAt) return false;
    if (row.awaitingConfirm === true) return true;
    if (row.linkedExpenseId || row.linkedIncomeId) return false;
    return Boolean(row.hasImage || row.imagePath);
  });
  const unlinkedPhotos = receipts.filter((row) => {
    if (!row || row.deletedAt) return false;
    if (row.missingLinkedLedger === true) return true;
    if (row.linkedExpenseId && !expenseIds.has(String(row.linkedExpenseId))) return true;
    if (row.linkedIncomeId && !incomeIds.has(String(row.linkedIncomeId))) return true;
    return false;
  });
  return {
    pendingScans: pendingScans.map((row) => ({
      id: row.id,
      filename: row.filename || "",
      purpose: row.purpose || "expense",
    })),
    unlinkedPhotos: unlinkedPhotos.map((row) => ({
      id: row.id,
      filename: row.filename || "",
      purpose: row.purpose || "expense",
    })),
    pendingCount: pendingScans.length,
    unlinkedCount: unlinkedPhotos.length,
  };
}

function reminderFor(dueDate, now = new Date()) {
  const days = daysUntil(dueDate, now);
  if (days == null) return null;
  if (days < 0) {
    return { level: "overdue", days, message: `Last quarter’s BAS lodge-by date ${dueDate} has passed. Lodge as soon as you can.` };
  }
  if (days === 0) {
    return { level: "today", days, message: `Last quarter’s BAS is due today (${dueDate}).` };
  }
  if (days <= 14) {
    return { level: "soon", days, message: `Last quarter’s BAS is due in ${days} day${days === 1 ? "" : "s"} (${dueDate}).` };
  }
  return { level: "upcoming", days, message: `Last quarter’s BAS lodge-by date is ${dueDate}.` };
}

function checklistFor(quarterId) {
  const label = (QUARTERS.find((row) => row.id === quarterId) || {}).label || quarterId;
  return [
    `The figures above are last quarter’s BAS, not ${label}. Do not copy those last-quarter amounts into the ${label} worksheet.`,
    `Open the BAS worksheet for ${label} and enter this quarter’s G1, 1A, G11, 1B and 9 from this quarter’s ledger.`,
    "Approve or discard pending scans so they land in this quarter or stay out.",
    "Restore or delete photos whose ledger row was removed.",
    "Check GST on diesel dockets before claiming BAS 7D.",
    "Lodge by the date shown, or send the worksheet to your BAS agent.",
  ];
}

function buildHubBasQuarterStarter(records = {}, profile = {}, opts = {}) {
  const now = opts.now ? asDate(opts.now) : new Date();
  const fy = String(opts.financialYear || profile.financialYear || "").trim();
  const quarter = String(opts.quarter || currentQuarterId(now));
  const prev = previousQuarter(quarter, fy);
  const active = withActiveLedger(records);
  const pack = buildBasPack(active, profile, {
    financialYear: prev.financialYear,
    quarter: prev.quarter,
    product: "haulage",
    now,
  });
  const period = periodForQuarter(prev.quarter, prev.financialYear);
  const unresolved = unresolvedItems(records);
  const reminder = reminderFor(period.dueDate, now);
  return {
    product: "haulage",
    financialYear: fy,
    quarter,
    quarterLabel: (QUARTERS.find((row) => row.id === quarter) || {}).label || quarter,
    previous: {
      financialYear: prev.financialYear,
      quarter: prev.quarter,
      label: (QUARTERS.find((row) => row.id === prev.quarter) || {}).label || prev.quarter,
      period,
      lodgeBy: period.dueDate,
      lodgeByLabel: period.dueDateLabel,
      boxes: pack.boxes || {},
      sales: pack.sales,
      purchases: pack.purchases,
      gstOnSales: pack.gstOnSales,
      gstOnPurchases: pack.gstOnPurchases,
      netGst: pack.netGst,
    },
    unresolved,
    checklist: checklistFor(quarter),
    reminder,
    note: "Working paper for the new BAS quarter. This app does not lodge an activity statement.",
  };
}

module.exports = {
  currentQuarterId,
  previousQuarter,
  buildHubBasQuarterStarter,
  reminderFor,
};
