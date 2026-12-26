/**
 * Optional camera / upload hint for receipt framing.
 * Direct file uploads omit the field; unknown values are ignored.
 */

const { AsyncLocalStorage } = require("async_hooks");

const RECEIPT_TYPES = new Set(["receipt", "long", "a4"]);
const store = new AsyncLocalStorage();

function normalizeReceiptType(value) {
  const key = String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-");
  if (key === "receipt" || key === "till" || key === "slip") return "receipt";
  if (key === "long" || key === "long-receipt" || key === "docket") return "long";
  if (key === "a4" || key === "a4-invoice" || key === "invoice" || key === "page") return "a4";
  return "";
}

function currentReceiptType() {
  const held = store.getStore();
  return held && RECEIPT_TYPES.has(held.receiptType) ? held.receiptType : "";
}

function runWithReceiptType(receiptType, fn) {
  const key = normalizeReceiptType(receiptType);
  return store.run({ receiptType: key }, fn);
}

module.exports = {
  RECEIPT_TYPES,
  normalizeReceiptType,
  currentReceiptType,
  runWithReceiptType,
};
