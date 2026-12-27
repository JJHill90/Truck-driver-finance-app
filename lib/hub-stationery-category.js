/**
 * Hub scan labels for office_admin.
 * Stationery and Officeworks purchases stay office_admin for EOFY. The
 * driver-facing label matches the saved ledger and EOFY report:
 * "Stationery, logbook & work diary".
 */

const { officialCategoryLabel } = require("./official-categories");

const LOGBOOK_RE =
  /\b(log\s*books?|work\s*diary|ewd|electronic\s*work\s*diary|national\s*driver\s*work\s*diary)\b/i;

const STATIONERY_VENDOR_RE = /\b(officeworks|office\s*works|stationery|office\s*supplies)\b/i;

const STATIONERY_ITEM_RE =
  /\b(copy\s*paper|a4\b|pens?\b|pencils?|usb|stapler|envelopes?|notebooks?|printer\s*ink|toner|folders?|sticky\s*notes?|markers?)\b/i;

const MENU_LABEL = officialCategoryLabel("office_admin", "haulage") || "Stationery, logbook & work diary";
const STATIONERY_LABEL = MENU_LABEL;
const LOGBOOK_LABEL = MENU_LABEL;

function scanBlob(ocr = {}) {
  const lines = Array.isArray(ocr.lineItems)
    ? ocr.lineItems.map((row) => (row && (row.description || row.label)) || "").join("\n")
    : "";
  return `${ocr.vendor || ""}\n${ocr.description || ""}\n${ocr.rawText || ""}\n${ocr.rawTextPreview || ""}\n${lines}`;
}

function hasLogbookKeywords(text) {
  return LOGBOOK_RE.test(String(text || ""));
}

function looksLikeStationeryPurchase(ocr = {}) {
  const blob = scanBlob(ocr);
  if (STATIONERY_VENDOR_RE.test(blob)) return true;
  if (STATIONERY_ITEM_RE.test(blob) && !hasLogbookKeywords(blob)) return true;
  return false;
}

function hubOfficeAdminLabel(_text) {
  return MENU_LABEL;
}

function applyHubStationeryScanLabel(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  const blob = scanBlob(ocr);
  if (looksLikeStationeryPurchase(ocr) && !hasLogbookKeywords(blob)) {
    ocr.suggestedCategory = "office_admin";
    ocr.suggestedCategoryLabel = MENU_LABEL;
    ocr.categorySource = ocr.categorySource || "hub_stationery";
    return ocr;
  }
  if (ocr.suggestedCategory === "office_admin") {
    ocr.suggestedCategoryLabel = MENU_LABEL;
  }
  return ocr;
}

module.exports = {
  LOGBOOK_RE,
  STATIONERY_LABEL,
  LOGBOOK_LABEL,
  MENU_LABEL,
  hasLogbookKeywords,
  looksLikeStationeryPurchase,
  hubOfficeAdminLabel,
  applyHubStationeryScanLabel,
};
