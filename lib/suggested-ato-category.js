/**
 * Canonical suggested_ato_category for Hub and Suite scans.
 *
 * Expense scans keep each app's ledger key (fuel, tools_equipment,
 * office_admin, groceries_travel / other_work). Income invoices use the
 * product income type (remittance_owner / business_income).
 */

const { isFuelPurchaseText } = require("./scan-quality");
const { looksLikeStationeryPurchase } = require("./hub-stationery-category");

const TOOL_RE =
  /\b(tools?|drill|socket(?:\s*set)?|spanner|wrench|hammer|grinder|tool\s*kit|cordless|equipment)\b/i;
const GROCER_RE =
  /\b(grocer|grocery|groceries|market|woolworths|coles|aldi|iga|bread|milk|fruit|veg)\b/i;
const OFFICE_RE =
  /\b(officeworks|office\s*works|stationery|office\s*supplies|copy\s*paper|printer\s*ink|toner)\b/i;

function scanBlob(ocr = {}) {
  const lines = Array.isArray(ocr.lineItems)
    ? ocr.lineItems
        .map((row) => (row && typeof row === "object" ? row.description || row.label || "" : String(row || "")))
        .join("\n")
    : "";
  return `${ocr.vendor || ""}\n${ocr.entity || ""}\n${ocr.description || ""}\n${ocr.rawText || ""}\n${ocr.rawTextPreview || ""}\n${lines}`;
}

function incomeAtoCategory(ocr = {}, product = "haulage") {
  const type = String(ocr.suggestedIncomeType || "").trim();
  if (type && type !== "salary_wages") return type;
  if (ocr.documentKind === "tax_invoice" || ocr.documentKind === "invoice") {
    return product === "suite" ? "business_income" : "remittance_owner";
  }
  return type || null;
}

function canonicalExpenseCategory(ocr = {}, product = "haulage") {
  const text = scanBlob(ocr);
  const amount = Number(ocr.amount);
  const fuelDoc =
    isFuelPurchaseText(text) ||
    Number(ocr.dieselLitres) > 0 ||
    /^(diesel|unleaded|ulp|e10)$/i.test(String(ocr.fuelType || ""));
  if (fuelDoc && (Number(ocr.dieselLitres) > 0 || /\b(diesel|unleaded|ulp|e10|ad[\s-]*blue)\b/i.test(text))) {
    return "fuel";
  }
  if (TOOL_RE.test(text) && amount > 300) return "tools_equipment";
  if (looksLikeStationeryPurchase(ocr) || OFFICE_RE.test(text)) return "office_admin";
  if (/\bgst[\s-]*free\b/i.test(text) && GROCER_RE.test(text)) {
    return product === "suite" ? "other_work" : "groceries_travel";
  }
  return ocr.suggestedCategory || null;
}

function stampSuggestedAtoCategory(ocr, { product = "haulage", purpose = "expense" } = {}) {
  if (!ocr || typeof ocr !== "object") return ocr;
  if (purpose === "income") {
    const category = incomeAtoCategory(ocr, product);
    if (category) ocr.suggested_ato_category = category;
    return ocr;
  }
  const mapped = canonicalExpenseCategory(ocr, product);
  if (mapped) ocr.suggestedCategory = mapped;
  ocr.suggested_ato_category = ocr.suggestedCategory || mapped || null;
  return ocr;
}

module.exports = {
  scanBlob,
  incomeAtoCategory,
  canonicalExpenseCategory,
  stampSuggestedAtoCategory,
};
