/**
 * Multi-year decline-in-value schedule for Go Taxation Suite assets over $300.
 * Working paper for a registered tax agent at EOFY — not a lodged return.
 */

const { withActiveLedger } = require("../ledger-lifecycle");
const {
  SUBSTANTIATION,
  getCategoryMeta,
  getFinancialYearForDate,
  instantAssetWriteOffForYear,
} = require("./ato");
const { normalizeEntityType } = require("./profile");
const { calcExpenseDeduction } = require("./tax");

const ASSET_CATEGORIES = new Set(["tools_equipment", "computer_software", "navigation_comms"]);
const DEFAULT_LIFE_YEARS = 4;

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function csvEscape(value) {
  const s = String(value == null ? "" : value);
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function moneyPlain(n) {
  return round2(n).toFixed(2);
}

function fyStartYear(fy) {
  const n = Number(String(fy || "").split("-")[0]);
  return Number.isFinite(n) ? n : null;
}

function fyLabelFromStart(startYear) {
  return `${startYear}-${String(startYear + 1).slice(-2)}`;
}

function workUsePercent(entry) {
  const n = Number(entry && entry.workUsePercent);
  if (!Number.isFinite(n)) return 100;
  return Math.min(100, Math.max(0, n));
}

function assetCost(entry) {
  return round2(entry && entry.amount);
}

function isOverThresholdAsset(entry) {
  if (!entry || entry.deletedAt) return false;
  if (!ASSET_CATEGORIES.has(entry.category)) return false;
  return assetCost(entry) > (SUBSTANTIATION.toolsImmediateWriteOff || 300);
}

function treatmentFor(entry, profile, fy) {
  const entity = normalizeEntityType((profile && (profile.entityType || profile.driverType)) || "employee");
  const cost = assetCost(entry);
  const workPortion = round2(cost * (workUsePercent(entry) / 100));
  const years = Number(entry.effectiveLifeYears) > 0 ? Number(entry.effectiveLifeYears) : DEFAULT_LIFE_YEARS;
  const iawo = instantAssetWriteOffForYear(fy);
  if (entity === "employee") {
    if (entry.claimMethod === "immediate") {
      return {
        method: "immediate",
        methodLabel: "Immediate deduction (confirmed)",
        lifeYears: 1,
        openingValue: workPortion,
        annualDecline: workPortion,
      };
    }
    return {
      method: "prime_cost",
      methodLabel: `Prime cost over ${years} years`,
      lifeYears: years,
      openingValue: workPortion,
      annualDecline: round2(workPortion / years),
    };
  }
  if (workPortion <= iawo) {
    return {
      method: "instant_asset_write_off",
      methodLabel: `Instant asset write-off (threshold $${iawo.toLocaleString("en-AU")})`,
      lifeYears: 1,
      openingValue: workPortion,
      annualDecline: workPortion,
    };
  }
  return {
    method: "prime_cost",
    methodLabel: `Prime cost over ${years} years`,
    lifeYears: years,
    openingValue: workPortion,
    annualDecline: round2(workPortion / years),
  };
}

function yearRows(entry, treatment, purchaseFy) {
  const start = fyStartYear(purchaseFy);
  const rows = [];
  let remaining = treatment.openingValue;
  const span = Math.max(1, treatment.lifeYears);
  for (let i = 0; i < span; i += 1) {
    const decline = i === span - 1 ? remaining : Math.min(remaining, treatment.annualDecline);
    const closing = round2(Math.max(0, remaining - decline));
    rows.push({
      financialYear: start != null ? fyLabelFromStart(start + i) : purchaseFy,
      yearIndex: i + 1,
      openingValue: round2(remaining),
      declineInValue: round2(decline),
      closingValue: closing,
    });
    remaining = closing;
    if (remaining <= 0) break;
  }
  return rows;
}

function scheduleAsset(entry, profile) {
  const fy =
    (entry.date && getFinancialYearForDate(entry.date)) ||
    (profile && profile.financialYear) ||
    "";
  const deduction = calcExpenseDeduction(entry, { ...profile, financialYear: fy });
  const treatment = treatmentFor(entry, profile, fy);
  const meta = getCategoryMeta(entry.category) || {};
  return {
    id: entry.id,
    date: entry.date || "",
    vendor: entry.vendor || "",
    description: entry.description || meta.label || entry.category,
    category: entry.category,
    categoryLabel: meta.label || entry.category,
    cost: assetCost(entry),
    workUsePercent: workUsePercent(entry),
    financialYear: fy,
    year1Deductible: round2(deduction && deduction.deductibleAmount),
    ...treatment,
    years: yearRows(entry, treatment, fy),
  };
}

function buildDepreciationSchedule(records, profile = {}, financialYear) {
  const active = withActiveLedger(records || {});
  const fy = financialYear || (profile && profile.financialYear) || "";
  const assets = (active.expenses || [])
    .filter(isOverThresholdAsset)
    .filter((entry) => {
      if (!fy || !entry.date) return true;
      try {
        const purchaseFy = getFinancialYearForDate(entry.date);
        const purchaseStart = fyStartYear(purchaseFy);
        const reportStart = fyStartYear(fy);
        if (purchaseStart == null || reportStart == null) return purchaseFy === fy;
        const life = Number(entry.effectiveLifeYears) > 0 ? Number(entry.effectiveLifeYears) : DEFAULT_LIFE_YEARS;
        return purchaseStart <= reportStart && reportStart < purchaseStart + life;
      } catch {
        return true;
      }
    })
    .map((entry) => scheduleAsset(entry, { ...profile, financialYear: fy || profile.financialYear }));

  return {
    product: "suite",
    financialYear: fy,
    generatedAt: new Date().toISOString(),
    threshold: SUBSTANTIATION.toolsImmediateWriteOff || 300,
    entityType: normalizeEntityType((profile && (profile.entityType || profile.driverType)) || "employee"),
    assetCount: assets.length,
    assets,
    note:
      "Working paper for a registered tax agent. Employee tools over $300 use decline in value. This is not a lodged return.",
  };
}

function scheduleFilename(schedule, ext) {
  const fy = String((schedule && schedule.financialYear) || "fy").replace(/[^\d-]/g, "");
  return `suite-depreciation-schedule-${fy || "fy"}.${ext}`;
}

function buildDepreciationScheduleCsv(schedule = {}) {
  const lines = [
    ["Go Taxation Suite depreciation schedule"],
    ["Working paper for a registered tax agent. Not a lodged return."],
    ["Financial year", schedule.financialYear || ""],
    ["Entity type", schedule.entityType || ""],
    ["Threshold", `Assets over $${schedule.threshold || 300}`],
    ["Generated", schedule.generatedAt || ""],
    [],
    [
      "Asset",
      "Vendor",
      "Date",
      "Category",
      "Cost",
      "Work-use %",
      "Method",
      "Effective life (years)",
      "Financial year",
      "Year",
      "Opening value",
      "Decline in value",
      "Closing value",
    ],
  ];
  for (const asset of schedule.assets || []) {
    for (const year of asset.years || []) {
      lines.push([
        asset.description || "",
        asset.vendor || "",
        asset.date || "",
        asset.categoryLabel || asset.category || "",
        moneyPlain(asset.cost),
        String(asset.workUsePercent),
        asset.methodLabel || asset.method || "",
        String(asset.lifeYears || ""),
        year.financialYear || "",
        String(year.yearIndex || ""),
        moneyPlain(year.openingValue),
        moneyPlain(year.declineInValue),
        moneyPlain(year.closingValue),
      ]);
    }
  }
  if (!(schedule.assets || []).length) {
    lines.push(["No assets over $300 in this schedule."]);
  }
  lines.push([]);
  lines.push([schedule.note || ""]);
  return lines.map((row) => row.map(csvEscape).join(",")).join("\n") + "\n";
}

function buildDepreciationSchedulePdf(schedule = {}) {
  const PDFDocument = require("pdfkit");
  const { INK, MUTED, pageMetrics, ensureSpace, table, banner, drawFooters } = require("../pdf-layout");
  const doc = new PDFDocument({ size: "A4", margin: 42, bufferPages: true });
  const { left, contentWidth } = pageMetrics(doc);

  doc.font("Helvetica-Bold").fontSize(16).fillColor(INK).text("Depreciation schedule");
  doc
    .font("Helvetica")
    .fontSize(9)
    .fillColor(MUTED)
    .text("Go Taxation Suite working paper for a registered tax agent");
  doc.moveDown(0.35);
  banner(doc, {
    title: "Not a lodged return",
    body: "Employee tools over $300 use decline in value. Copy these figures into the agent's asset schedule.",
    fill: "#fef3c7",
    ink: "#92400e",
  });
  doc.font("Helvetica").fontSize(10).fillColor(INK).text(`Financial year: ${schedule.financialYear || "—"}`);
  doc.text(`Entity: ${schedule.entityType || "—"}`);
  doc.text(`Assets over $${schedule.threshold || 300}: ${schedule.assetCount || 0}`);
  doc.moveDown(0.5);

  if (!(schedule.assets || []).length) {
    doc.font("Helvetica").fontSize(10).fillColor(INK).text("No assets over $300 are on this schedule.");
  }

  for (const asset of schedule.assets || []) {
    ensureSpace(doc, 90);
    doc.font("Helvetica-Bold").fontSize(11).fillColor(INK).text(
      `${asset.description || "Asset"} — ${asset.vendor || "Supplier"}`,
      left,
      doc.y,
      { width: contentWidth }
    );
    doc.font("Helvetica").fontSize(9).fillColor(MUTED).text(
      `${asset.date || "No date"} · cost $${moneyPlain(asset.cost)} · work use ${asset.workUsePercent}% · ${asset.methodLabel}`,
      { width: contentWidth }
    );
    doc.moveDown(0.25);
    const rows = (asset.years || []).map((year, i) => ({
      cells: [
        year.financialYear,
        String(year.yearIndex),
        `$${moneyPlain(year.openingValue)}`,
        `$${moneyPlain(year.declineInValue)}`,
        `$${moneyPlain(year.closingValue)}`,
      ],
      fill: i % 2 ? "#f8fafc" : null,
    }));
    table(
      doc,
      ["Year", "#", "Opening", "Decline", "Closing"],
      rows,
      [110, 40, (contentWidth - 150) / 3, (contentWidth - 150) / 3, (contentWidth - 150) / 3],
      ["left", "left", "right", "right", "right"]
    );
    doc.moveDown(0.45);
  }

  doc.font("Helvetica").fontSize(8).fillColor(MUTED).text(schedule.note || "", left, doc.y, { width: contentWidth });
  drawFooters(doc, (page, total) => {
    doc.font("Helvetica").fontSize(8).fillColor(MUTED).text(
      `Go Taxation Suite depreciation schedule  ·  ${page + 1} / ${total}`,
      42,
      doc.page.height - 28,
      { width: doc.page.width - 84, align: "center" }
    );
  });
  return doc;
}

module.exports = {
  ASSET_CATEGORIES,
  isOverThresholdAsset,
  buildDepreciationSchedule,
  buildDepreciationScheduleCsv,
  buildDepreciationSchedulePdf,
  scheduleFilename,
};
