/**
 * Hub scan labels for office_admin.
 * Stationery and Officeworks purchases stay office_admin for EOFY, but the
 * driver-facing label is stationery unless the docket actually mentions a
 * logbook, work diary or EWD.
 */

const LOGBOOK_RE =
  /\b(log\s*books?|work\s*diary|ewd|electronic\s*work\s*diary|national\s*driver\s*work\s*diary)\b/i;

const STATIONERY_VENDOR_RE = /\b(officeworks|office\s*works|stationery|office\s*supplies)\b/i;

const STATIONERY_ITEM_RE =
  /\b(copy\s*paper|a4\b|pens?\b|pencils?|usb|stapler|envelopes?|notebooks?|printer\s*ink|toner|folders?|sticky\s*notes?|markers?)\b/i;

const STATIONERY_LABEL = "Stationery, printing & office supplies";
const LOGBOOK_LABEL = "Logbook/Work Diary/EWD (Purchase and subscription)";
const MENU_LABEL = "Stationery, logbook & work diary";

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

function hubOfficeAdminLabel(text) {
  return hasLogbookKeywords(text) ? LOGBOOK_LABEL : STATIONERY_LABEL;
}

function applyHubStationeryScanLabel(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  const blob = scanBlob(ocr);
  if (looksLikeStationeryPurchase(ocr) && !hasLogbookKeywords(blob)) {
    ocr.suggestedCategory = "office_admin";
    ocr.suggestedCategoryLabel = STATIONERY_LABEL;
    ocr.categorySource = ocr.categorySource || "hub_stationery";
    return ocr;
  }
  if (ocr.suggestedCategory === "office_admin") {
    ocr.suggestedCategoryLabel = hubOfficeAdminLabel(blob);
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
