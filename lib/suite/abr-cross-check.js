/**
 * Live ABR ABN & GST-registration cross-check for Go Taxation Suite Pro.
 *
 * Looks up saved supplier ABNs only. Never blocks a save. Assistance only —
 * not a lodged BAS or tax invoice check.
 */

const { withActiveLedger } = require("../ledger-lifecycle");
const { getFinancialYearForDate } = require("./ato");
const { storedLineGst } = require("../line-gst");
const { isValidAbn, normaliseAbn } = require("../vendor-enrichment");
const { lookupAbn } = require("../abr-lookup");
const { lineLooksGstFree } = require("./breakdown");

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function money(n) {
  return round2(n).toFixed(2);
}

function fyRows(list, fy) {
  return (Array.isArray(list) ? list : []).filter((row) => {
    if (!row || !row.id) return false;
    if (!fy) return true;
    return getFinancialYearForDate(row.date) === fy;
  });
}

function receiptIndex(receipts) {
  const map = new Map();
  for (const rec of Array.isArray(receipts) ? receipts : []) {
    if (rec && rec.id) map.set(rec.id, rec);
  }
  return map;
}

function vendorAbnOf(entry, receipt) {
  const stored = normaliseAbn((entry && (entry.vendorAbn || entry.supplierAbn || entry.abn)) || "");
  if (stored) return stored;
  const ocr = receipt && receipt.ocrResult;
  return normaliseAbn((ocr && (ocr.vendorAbn || ocr.supplierAbn || ocr.abn)) || "");
}

function gstAmountOf(entry) {
  const stored = storedLineGst(entry);
  if (stored != null) return stored;
  return 0;
}

function hasGstFreeItems(entry, receipt) {
  const ocr = (receipt && receipt.ocrResult) || {};
  const lines = []
    .concat(Array.isArray(entry && entry.lineItems) ? entry.lineItems : [])
    .concat(Array.isArray(ocr.lineItems) ? ocr.lineItems : []);
  if (lines.some((row) => row && (row.gstFree || lineLooksGstFree(row)))) return true;
  const text = `${ocr.rawText || ""} ${ocr.rawTextPreview || ""} ${entry.description || ""}`;
  return /\bgst[\s-]*free\b/i.test(text);
}

function actionFor(entry) {
  return {
    ledgerType: "expense",
    entryId: entry.id,
    date: entry.date || "",
    vendor: entry.vendor || "",
    amount: round2(entry.amount),
    action: "review",
  };
}

async function lookupSupplierAbn(abn, options = {}) {
  const digits = normaliseAbn(abn);
  if (!digits) return { status: "missing" };
  if (!isValidAbn(digits)) {
    return { status: "invalid", abn: digits, gstRegistered: null, abnStatus: null };
  }
  if (!process.env.ABR_GUID) {
    return { status: "unavailable", abn: digits, reason: "ABR_GUID is not configured." };
  }
  try {
    const details = await lookupAbn(digits, options);
    if (!details) {
      return { status: "unavailable", abn: digits, reason: "ABR lookup did not return a record." };
    }
    const abnStatus = String(details.abnStatus || details.status || "Active");
    if (/cancel/i.test(abnStatus)) {
      return {
        status: "cancelled",
        abn: digits,
        name: details.name || "",
        gstRegistered: Boolean(details.gstRegistered),
        abnStatus,
      };
    }
    return {
      status: "ok",
      abn: digits,
      name: details.name || "",
      gstRegistered: Boolean(details.gstRegistered),
      abnStatus,
    };
  } catch {
    return { status: "unavailable", abn: digits, reason: "ABR lookup failed." };
  }
}

function flagsForLookup(entry, receipt, lookup) {
  const findings = [];
  const gst = gstAmountOf(entry);
  const abn = lookup.abn;
  if (lookup.status === "invalid") {
    findings.push({
      id: `abr-invalid-${entry.id}`,
      kind: "abr_invalid",
      severity: "high",
      title: "Supplier ABN is invalid",
      detail: `${entry.vendor || "Expense"} on ${entry.date || "unknown date"} has ABN ${abn}, which fails the ABN checksum.`,
      abn,
      reviewed: entry.abrCrossCheckReviewed === true,
      ...actionFor(entry),
    });
    return findings;
  }
  if (lookup.status === "cancelled") {
    findings.push({
      id: `abr-cancelled-${entry.id}`,
      kind: "abr_cancelled",
      severity: "high",
      title: "Supplier ABN is cancelled",
      detail: `${entry.vendor || "Expense"} on ${entry.date || "unknown date"} uses ABN ${abn}, which ABR reports as cancelled.`,
      abn,
      reviewed: entry.abrCrossCheckReviewed === true,
      ...actionFor(entry),
    });
  }
  if (lookup.status === "ok" || lookup.status === "cancelled") {
    if (gst > 0.005 && lookup.gstRegistered === false) {
      findings.push({
        id: `abr-gst-unregistered-${entry.id}`,
        kind: "abr_gst_unregistered",
        severity: "high",
        title: "GST charged by a supplier not registered for GST",
        detail: `${entry.vendor || "Expense"} on ${entry.date || "unknown date"} stores GST $${money(gst)} but ABR shows ABN ${abn} is not registered for GST.`,
        abn,
        gstAmount: gst,
        reviewed: entry.abrCrossCheckReviewed === true,
        ...actionFor(entry),
      });
    }
    if (Math.abs(gst) < 0.005 && lookup.gstRegistered === true && !hasGstFreeItems(entry, receipt)) {
      findings.push({
        id: `abr-gst-zero-${entry.id}`,
        kind: "abr_gst_zero",
        severity: "medium",
        title: "$0 GST claimed from a GST-registered supplier",
        detail: `${entry.vendor || "Expense"} on ${entry.date || "unknown date"} stores $0.00 GST and ABN ${abn} is GST-registered, with no GST-free items recorded.`,
        abn,
        gstAmount: 0,
        reviewed: entry.abrCrossCheckReviewed === true,
        ...actionFor(entry),
      });
    }
  }
  return findings;
}

async function buildAbrCrossCheck(records, financialYear, options = {}) {
  const active = withActiveLedger(records || {});
  const fy =
    financialYear ||
    (active.profile && active.profile.financialYear) ||
    (records && records.profile && records.profile.financialYear);
  const expenses = fyRows(active.expenses, fy);
  const receiptsById = receiptIndex(active.receipts || (records && records.receipts));
  const lookupCache = new Map();
  const findings = [];
  const reviewed = [];
  let unavailable = 0;

  for (const exp of expenses) {
    const receipt = exp.receiptId ? receiptsById.get(exp.receiptId) : null;
    const abn = vendorAbnOf(exp, receipt);
    if (!abn) continue;
    let lookup = lookupCache.get(abn);
    if (!lookup) {
      lookup = await lookupSupplierAbn(abn, options);
      lookupCache.set(abn, lookup);
    }
    if (lookup.status === "unavailable") {
      unavailable += 1;
      if (!isValidAbn(abn)) {
        const invalid = flagsForLookup(exp, receipt, { status: "invalid", abn });
        for (const row of invalid) {
          if (row.reviewed) reviewed.push(row);
          else findings.push(row);
        }
      }
      continue;
    }
    const rows = flagsForLookup(exp, receipt, lookup);
    for (const row of rows) {
      if (row.reviewed) reviewed.push(row);
      else findings.push(row);
    }
  }

  return {
    product: "suite",
    feature: "abr_cross_check",
    financialYear: fy || null,
    generatedAt: new Date().toISOString(),
    guidConfigured: Boolean(process.env.ABR_GUID),
    counts: {
      flagged: findings.length,
      reviewed: reviewed.length,
      unavailable,
    },
    findings,
    reviewed,
    note: process.env.ABR_GUID
      ? "Pro checks saved supplier ABNs against the Australian Business Register. Only the ABN is sent to ABR. Flags never block saving."
      : "Live ABR lookups are off because ABR_GUID is not set on the server. The owner can request a GUID from the ABR Web Services page (https://abr.business.gov.au/Tools/WebServices) and add ABR_GUID in the host environment. Invalid ABN checksums are still flagged. Saving is never blocked.",
  };
}

function confirmAbrCrossCheck(records, entryId, username) {
  const entry = ((records && records.expenses) || []).find((row) => row && row.id === entryId && !row.deletedAt);
  if (!entry) return null;
  entry.abrCrossCheckReviewed = true;
  entry.abrCrossCheckReviewedAt = new Date().toISOString();
  entry.abrCrossCheckReviewedBy = username || null;
  return entry;
}

module.exports = {
  lookupSupplierAbn,
  buildAbrCrossCheck,
  confirmAbrCrossCheck,
  flagsForLookup,
};
