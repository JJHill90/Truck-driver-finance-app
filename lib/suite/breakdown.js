/**
 * Scan breakdown + ATO compliance for Go Taxation Suite.
 * Reuses payslip/receipt parsing from document-breakdown, but skips truck-driver
 * LAFHA estimates and grades expenses against general TD travel / PAYG / SG /
 * GST rules for the selected entity type.
 */

const {
  buildComponentBreakdown,
  computePayPeriod,
  assessIncomeCompliance,
} = require("../document-breakdown");
const {
  getCurrentFinancialYear,
  getFinancialYearForDate,
  SUBSTANTIATION,
  getCategoryMeta,
  mealCapsForYear,
  sgRateForYear,
  GST_RATE,
} = require("./ato");
const { normalizeEntityType } = require("./profile");
const { scanQualityReasons } = require("../scan-quality");
const { isGarbledLineDescription } = require("../ocr-keywords");
const { keepExGstLineItems } = require("./ex-gst-lines");

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

const STATUS_RANK = { breach: 3, exceeds: 2, review: 1, within_policy: 0 };
const STATUS_LABEL = {
  within_policy: "Within ATO policy",
  review: "Needs review",
  exceeds: "Exceeds ATO limit",
  breach: "Possible compliance breach",
};

function worstStatus(checks) {
  let worst = "within_policy";
  for (const c of checks) {
    if (STATUS_RANK[c.status] > STATUS_RANK[worst]) worst = c.status;
  }
  return worst;
}

function buildSummary(scope, status, checks) {
  if (!checks.length) return `${scope}: no ATO compliance flags detected.`;
  const lead = STATUS_LABEL[status] || status;
  const flagged = checks.filter((c) => c.status !== "within_policy");
  if (!flagged.length) return `${scope}: ${lead}.`;
  return `${scope}: ${lead} — ${flagged.map((c) => c.name).join(", ")}.`;
}

function assessSuiteExpenseCompliance(ocr = {}, financialYear, profile = {}) {
  const fy = financialYear || getCurrentFinancialYear();
  const amount = num(ocr.amount);
  const category = ocr.suggestedCategory || "other_work";
  const checks = [];
  const salary = Number(profile.annualSalary) || 0;
  const meals = mealCapsForYear(fy, salary);

  const mealCaps = {
    meals: meals.mealsDaily,
    meals_breakfast: meals.breakfast,
    meals_lunch: meals.lunch,
    meals_dinner: meals.dinner,
    overtime_meals: meals.overtimeMealCap,
  };

  if (mealCaps[category] != null && amount) {
    const cap = mealCaps[category];
    if (amount > cap) {
      checks.push({
        name: "Reasonable amount (meals / travel)",
        status: "exceeds",
        message: `$${amount.toFixed(2)} exceeds the ATO reasonable amount $${cap.toFixed(2)} (${meals.determination}) — only $${cap.toFixed(2)} is deductible without full substantiation.`,
      });
    } else {
      checks.push({
        name: "Reasonable amount (meals / travel)",
        status: "within_policy",
        message: `$${amount.toFixed(2)} is within the ATO reasonable amount $${cap.toFixed(2)} (${meals.determination}).`,
      });
    }
  }

  if (amount > SUBSTANTIATION.totalWorkExpensesReceiptThreshold) {
    checks.push({
      name: "Substantiation",
      status: "within_policy",
      message: `Claim over $${SUBSTANTIATION.totalWorkExpensesReceiptThreshold} — the receipt is stored as written evidence.`,
    });
  }

  const meta = getCategoryMeta(category);
  if (meta && meta.workUseRequired) {
    checks.push({
      name: "Work-use apportionment",
      status: "within_policy",
      message: `${meta.label} uses the work-use % on this expense. It stays 100% until you change it.`,
    });
  }

  if (category === "groceries_travel") {
    checks.push({
      name: "Private vs work",
      status: "review",
      message: "Everyday groceries are private. This category is only for food bought while travelling overnight for work.",
    });
  }

  const quality = scanQualityReasons(ocr);
  if (quality.length) {
    checks.push({
      name: "Scan quality",
      status: "review",
      message: `Check this scan before saving (${quality.join(", ")}).`,
    });
  }

  const status = worstStatus(checks);
  return {
    scope: "expense",
    financialYear: fy,
    status: checks.length ? status : "within_policy",
    statusLabel: STATUS_LABEL[checks.length ? status : "within_policy"],
    checks,
    summary: buildSummary("Expense", checks.length ? status : "within_policy", checks),
  };
}

function assessSuiteIncomeCompliance(ocr, breakdown, fy, profile) {
  const entity = normalizeEntityType(profile.entityType || profile.driverType);
  const base = assessIncomeCompliance(ocr, breakdown, fy);
  const checks = [...(base.checks || [])];

  if (entity === "employee") {
    checks.push({
      name: "PAYG income statement",
      status: "review",
      message: "Confirm this matches your income statement (STP) — gross, PAYG withheld and reportable employer super.",
    });
  }

  if (entity !== "employee") {
    const gst = num(ocr.gstAmount || ocr.gst);
    const gross = num(ocr.grossTotal || ocr.amount);
    if (profile.gstRegistered && gross && !gst) {
      checks.push({
        name: "GST",
        status: "review",
        message: `GST-registered ${entity.replace("_", " ")}: no GST detected. If this sale was taxable, GST is typically ${round2(gross * GST_RATE / (1 + GST_RATE)).toFixed(2)} of a GST-inclusive total.`,
      });
    } else if (profile.gstRegistered && gst) {
      checks.push({
        name: "GST",
        status: "within_policy",
        message: `GST $${gst.toFixed(2)} recorded for this supply — include on your activity statement.`,
      });
    }
    if (entity === "sole_trader") {
      checks.push({
        name: "Business income",
        status: "review",
        message: "Sole trader: include gross fees/sales here and claim business expenses in the Expenses tab. Super Guarantee applies if you have employees.",
      });
    }
    if (entity === "partnership") {
      checks.push({
        name: "Partnership distribution",
        status: "review",
        message: "Record your partnership net-income share (and any partner salary), not the whole firm's takings, unless this document is already your share.",
      });
    }
  }

  const status = worstStatus(checks);
  return {
    scope: "income",
    financialYear: fy,
    status,
    statusLabel: STATUS_LABEL[status],
    checks,
    summary: buildSummary("Income", status, checks),
  };
}

function isLowConfidenceBreakdownLabel(label) {
  const s = String(label || "").replace(/\s+/g, " ").trim();
  if (!s) return true;
  if (isGarbledLineDescription(s)) return true;
  const letters = (s.match(/[A-Za-z]/g) || []).length;
  const digits = (s.match(/\d/g) || []).length;
  const symbols = (s.match(/[^A-Za-z0-9\s]/g) || []).length;
  if (letters < 3 && digits === 0) return true;
  if (symbols >= 2 && letters < 8) return true;
  if (letters > 0 && symbols / Math.max(1, letters + digits) > 0.35) return true;
  return false;
}

function filterSuiteBreakdown(components) {
  return (Array.isArray(components) ? components : []).filter((row) => {
    if (!row) return false;
    if (row.type !== "line") return true;
    return !isLowConfidenceBreakdownLabel(row.label);
  });
}

function isGstFreeSummaryLabel(label) {
  return /^(?:taxable(?:\s+items?)?|gst[\s-]*fr[e3]e(?:\s+(?:items?|total))?)$/i.test(
    String(label || "").trim()
  );
}

function lineLooksGstFree(item) {
  if (!item) return false;
  if (item.gstFree === true || item.gst_free === true) return true;
  const gst = item.gstAmount != null ? Number(item.gstAmount) : item.gst != null ? Number(item.gst) : null;
  if (gst != null && Number.isFinite(gst) && Math.abs(gst) < 0.005) return true;
  const label = `${item.description || ""} ${item.label || ""}`;
  return /\bgst[\s-]*fr[e3]e\b|\*\s*$/i.test(label);
}

function parseGstFreeLinesFromText(rawText) {
  const extras = [];
  const lines = String(rawText || "").split(/\r?\n/);
  for (const line of lines) {
    const text = String(line || "").replace(/\s+/g, " ").trim();
    if (!text || isGstFreeSummaryLabel(text)) continue;
    if (!/\bgst[\s-]*fr[e3]e\b|\*\s*$/i.test(text)) continue;
    const money = text.match(/\$?\s*(-?\d{1,4}(?:,\d{3})*(?:\.\d{2})|-?\d+\.\d{2})\s*$/);
    if (!money) continue;
    const amount = Number(String(money[1]).replace(/,/g, ""));
    if (!Number.isFinite(amount) || amount === 0) continue;
    const label = text.slice(0, money.index).replace(/[:-]+$/, "").trim();
    if (!label || isGstFreeSummaryLabel(label) || isLowConfidenceBreakdownLabel(label)) continue;
    extras.push({ description: label, amount: round2(amount), gstFree: true });
  }
  return extras;
}

function gstFreeSourceItems(ocr = {}) {
  const fromLines = (ocr.lineItems || []).filter((item) => lineLooksGstFree(item));
  if (fromLines.length) return fromLines;
  return parseGstFreeLinesFromText(ocr.rawTextPreview || ocr.rawText || "");
}

function mergeCleanLineItems(components, ocr = {}) {
  const rows = Array.isArray(components) ? components.slice() : [];
  const seen = new Set();
  rows
    .filter((row) => row && row.type === "line")
    .forEach((row) => {
      const label = String(row.label || "").trim().toLowerCase();
      seen.add(label);
      seen.add(`${label.replace(/[^a-z0-9]+/g, "")}:${Math.abs(Number(row.amount) || 0).toFixed(2)}`);
    });
  const extras = [];
  const sources = [...(ocr.lineItems || []), ...gstFreeSourceItems(ocr)];
  for (const item of sources) {
    const label = String((item && (item.description || item.label)) || "").trim();
    const amount = Number(item && item.amount);
    if (!label || !Number.isFinite(amount) || amount === 0) continue;
    if (isGstFreeSummaryLabel(label)) continue;
    if (/\bcredit\s+total\b/i.test(label)) continue;
    if (isLowConfidenceBreakdownLabel(label) && !lineLooksGstFree(item) && label.split(/\s+/).length < 2) continue;
    const key = `${label.toLowerCase().replace(/[^a-z0-9]+/g, "")}:${Math.abs(amount).toFixed(2)}`;
    if (seen.has(label.toLowerCase()) || seen.has(key)) continue;
    seen.add(label.toLowerCase());
    seen.add(key);
    extras.push({
      type: "line",
      label,
      amount: round2(amount),
      detected: true,
      gstFree: lineLooksGstFree(item) || undefined,
    });
  }
  if (!extras.length) return rows;
  const insertAt = rows.findIndex((row) => row && (row.type === "gst" || row.type === "total"));
  if (insertAt < 0) return rows.concat(extras);
  return rows.slice(0, insertAt).concat(extras, rows.slice(insertAt));
}

function analyzeScan(ocr = {}, purpose = "expense", profile = {}) {
  const isIncome = purpose === "income";
  const payPeriod = isIncome ? computePayPeriod(ocr.rawText || ocr.rawTextPreview || "") : null;
  const fyFromDoc =
    (payPeriod && payPeriod.to && getFinancialYearForDate(payPeriod.to)) ||
    (ocr.date && getFinancialYearForDate(ocr.date)) ||
    null;
  const fy = fyFromDoc || profile.financialYear || getCurrentFinancialYear();
  const breakdown = buildComponentBreakdown(ocr, isIncome, fy);
  if (!isIncome) {
    keepExGstLineItems(ocr);
    breakdown.components = mergeCleanLineItems(filterSuiteBreakdown(breakdown.components), ocr);
    if (ocr.lineItemsExGst && Array.isArray(breakdown.components) && Array.isArray(ocr.lineItems)) {
      const byLabel = new Map(
        ocr.lineItems.map((row) => [String(row.description || row.label || "").trim().toLowerCase(), row])
      );
      breakdown.components = breakdown.components.map((row) => {
        if (!row || row.type !== "line") return row;
        const hit = byLabel.get(String(row.label || "").trim().toLowerCase());
        return hit ? { ...row, amount: hit.amount } : row;
      });
    }
  }
  const compliance = isIncome
    ? assessSuiteIncomeCompliance(ocr, breakdown, fy, profile)
    : assessSuiteExpenseCompliance(ocr, fy, profile);

  const result = {
    componentBreakdown: breakdown.components,
    breakdownKind: breakdown.kind,
    compliance,
  };
  if (isIncome && payPeriod) result.payPeriod = payPeriod;

  if (isIncome) {
    const entity = normalizeEntityType(profile.entityType || profile.driverType);
    const rate = sgRateForYear(fy);
    if (entity === "employee") {
      result.componentBreakdown = result.componentBreakdown || [];
      const hasSuper = (result.componentBreakdown || []).some((c) => c.type === "super");
      if (!hasSuper) {
        const gross = num(ocr.grossTotal) || num(ocr.amount);
        if (gross) {
          result.componentBreakdown.push({
            type: "super",
            label: `Employer Super Guarantee (${(rate * 100).toFixed(1)}% estimate)`,
            amount: round2(gross * rate),
            detected: false,
            note: `SG is paid by the employer on ordinary time earnings — it is usually not a deduction on your individual return. Confirm against your income statement.`,
          });
        }
      }
    }
  }

  return result;
}

module.exports = {
  analyzeScan,
  assessSuiteExpenseCompliance,
  assessSuiteIncomeCompliance,
  filterSuiteBreakdown,
  mergeCleanLineItems,
  isLowConfidenceBreakdownLabel,
  lineLooksGstFree,
  parseGstFreeLinesFromText,
};
