/**
 * Fuel dockets often print the grade, litres and pump price on one line and a
 * generic "FUEL" total on the next. Keep the real purchase line on the approve
 * card instead of the placeholder or an empty list.
 */

const { isFuelPurchaseText } = require("./scan-quality");
const {
  cleanLineItemDescription,
  cleanPurchaseLineDescription,
  recoverQtyUnitAmount,
} = require("./ocr-keywords");

function roundLitres(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 100) / 100;
}

function titleFuelGrade(raw) {
  const src = String(raw || "").replace(/\s+/g, " ").trim();
  if (!src) return "";
  return src
    .replace(/\b(unleaded|diesel|petrol|ulp|e10|adblue)\b/gi, (word) => {
      const lower = word.toLowerCase();
      if (lower === "ulp") return "ULP";
      if (lower === "e10") return "E10";
      if (lower === "adblue") return "AdBlue";
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .replace(/\s+/g, " ")
    .trim();
}

function parseFuelPurchase(text) {
  const src = String(text || "");
  const hit =
    src.match(
      /\b((?:premium\s+|medium\s+|truck\s+)?(?:unleaded|diesel|petrol|ulp|e10)(?:\s*(?:91|95|98))?)\s+(\d+(?:\.\d+)?)\s*l(?:itres?)?(?:\s*@?\s*(\d+\.\d{2,3}))?/i
    ) ||
    src.match(/\b((?:un)?leaded(?:\s*(?:91|95|98))?)\s+(\d+(?:\.\d+)?)\s*l(?:itres?)?(?:\s*@?\s*(\d+\.\d{2,3}))?/i) ||
    src.match(/\b(diesel)\s+(\d+(?:\.\d+)?)\s*l(?:itres?)?(?:\s*@?\s*(\d+\.\d{2,3}))?/i);
  if (!hit) return null;
  let grade = titleFuelGrade(hit[1]);
  grade = grade.replace(/^(?:un)?(?:l)?eaded\b/i, "Unleaded");
  if (/^unleaded$/i.test(grade) && /\b(?:un)?leaded\s*91\b/i.test(src)) grade = "Unleaded 91";
  const litres = roundLitres(hit[2]);
  const unitPrice = hit[3] != null ? Number(hit[3]) : null;
  if (!grade || !(litres > 0)) return null;
  return {
    grade,
    litres,
    unitPrice: unitPrice >= 1 && unitPrice <= 4 ? unitPrice : null,
  };
}

function formatFuelPurchaseLine(parsed) {
  if (!parsed || !parsed.grade || !(parsed.litres > 0)) return "";
  const litres = parsed.litres.toFixed(2);
  if (parsed.unitPrice) return `${parsed.grade} ${litres}L @ ${parsed.unitPrice.toFixed(3)}`;
  return `${parsed.grade} ${litres}L`;
}

function isGenericFuelLabel(value) {
  return /^(?:fuel|uel|mal|diesel|unleaded)(?:\s*\(?\s*on-?road\s*\)?)?$/i.test(String(value || "").trim());
}

function isCreditScan(ocr) {
  if (!ocr) return false;
  if (ocr.creditNote || ocr.documentKind === "credit_note") return true;
  return Number(ocr.amount) < 0;
}

function signedScanAmount(ocr, amount) {
  const n = Number(amount);
  if (!Number.isFinite(n) || n === 0) return n;
  return isCreditScan(ocr) ? -Math.abs(n) : n;
}

function applyFuelLineItems(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  const text = `${ocr.rawText || ""}\n${ocr.rawTextPreview || ""}\n${ocr.description || ""}`;
  const fuelDoc = isFuelPurchaseText(text) || Number(ocr.dieselLitres) > 0 || Boolean(ocr.fuelType);
  if (!fuelDoc) return ocr;
  const parsed =
    parseFuelPurchase(text) ||
    (ocr.fuelType && Number(ocr.dieselLitres) > 0
      ? {
          grade: titleFuelGrade(
            ocr.fuelType === "unleaded" && /\b91\b/.test(text) ? "Unleaded 91" : ocr.fuelType
          ),
          litres: roundLitres(ocr.dieselLitres),
          unitPrice: null,
        }
      : null);
  if (
    parsed &&
    Number(ocr.dieselLitres) > 0 &&
    parsed.litres &&
    Math.abs(parsed.litres - Number(ocr.dieselLitres)) <= 1
  ) {
    parsed.litres = roundLitres(ocr.dieselLitres);
  }
  const label = formatFuelPurchaseLine(parsed);
  if (!label) return ocr;
  if (parsed.litres && !(Number(ocr.dieselLitres) > 0)) ocr.dieselLitres = parsed.litres;
  if (parsed.grade && !ocr.fuelType) {
    ocr.fuelType = /diesel/i.test(parsed.grade) ? "diesel" : "unleaded";
  }
  const amount = Number(ocr.amount);
  const existing = Array.isArray(ocr.lineItems) ? ocr.lineItems : [];
  const kept = existing.filter((row) => {
    const desc = String((row && (row.description || row.label)) || row || "");
    return desc && !isGenericFuelLabel(desc) && !/^(voice|tax invoice|invoice)\b/i.test(desc);
  });
  const already = kept.some((row) => {
    const desc = String((row && (row.description || row.label)) || "");
    return /unleaded|diesel|ulp|e10/i.test(desc) && /\d/.test(desc);
  });
  if (!already) {
    kept.unshift({
      description: label,
      amount: Number.isFinite(amount) && amount !== 0 ? amount : null,
    });
  }
  ocr.lineItems = kept.slice(0, 8).map((row) => repairFuelLineAmount(row, ocr, parsed));
  const desc = String(ocr.description || "").trim();
  if (!desc || isGenericFuelLabel(desc) || /voice\s*a/i.test(desc) || /^aded\b/i.test(desc)) {
    ocr.description = label;
  }
  return ocr;
}

function polishBreakdown(breakdown, ocr) {
  const rows = Array.isArray(breakdown)
    ? breakdown
    : breakdown && Array.isArray(breakdown.components)
      ? breakdown.components
      : null;
  if (!rows) return breakdown;
  const fuelLabel =
    ocr && Array.isArray(ocr.lineItems) && ocr.lineItems[0] && ocr.lineItems[0].description
      ? String(ocr.lineItems[0].description)
      : "";
  const next = rows.map((row) => {
    if (!row) return row;
    const amount = signedScanAmount(ocr, row.amount);
    if (row.type !== "line") return { ...row, amount };
    let label = cleanLineItemDescription(row.label || "");
    if (isGenericFuelLabel(label) && fuelLabel && !isGenericFuelLabel(fuelLabel)) {
      label = fuelLabel;
    } else {
      label = cleanPurchaseLineDescription(label) || label;
    }
    const repaired = repairFuelLineAmount({ description: label, amount }, ocr, parseFuelPurchase(`${ocr && (ocr.rawText || ocr.rawTextPreview || "")}\n${label}`));
    return { ...row, label, amount: repaired && repaired.amount != null ? signedScanAmount(ocr, repaired.amount) : amount };
  });
  const hasFuelLine = next.some(
    (row) => row && row.type === "line" && /unleaded|diesel|ulp|e10/i.test(String(row.label || ""))
  );
  if (fuelLabel && !isGenericFuelLabel(fuelLabel) && !hasFuelLine) {
    const amount = signedScanAmount(
      ocr,
      (ocr.lineItems && ocr.lineItems[0] && ocr.lineItems[0].amount) || ocr.amount
    );
    if (amount) next.unshift({ type: "line", label: fuelLabel, amount, detected: true });
  }
  if (isCreditScan(ocr)) {
    const gst = signedScanAmount(ocr, ocr.gstAmount != null ? ocr.gstAmount : ocr.gst);
    if (gst && !next.some((row) => row && row.type === "gst")) {
      const totalAt = next.findIndex((row) => row && row.type === "total");
      const gstRow = { type: "gst", label: "GST", amount: gst, detected: true };
      if (totalAt >= 0) next.splice(totalAt, 0, gstRow);
      else next.push(gstRow);
    }
  }
  const seenLines = new Set();
  for (let i = next.length - 1; i >= 0; i -= 1) {
    const row = next[i];
    if (!row || row.type !== "line") continue;
    const key = `${String(row.label || "").toLowerCase()}:${Number(row.amount).toFixed(2)}`;
    if (seenLines.has(key)) next.splice(i, 1);
    else seenLines.add(key);
  }
  if (Array.isArray(breakdown)) {
    breakdown.splice(0, breakdown.length, ...next);
    return breakdown;
  }
  breakdown.components = next;
  return breakdown;
}

function looksLikePumpUnitPrice(amount) {
  const n = Number(amount);
  return Number.isFinite(n) && n >= 1 && n <= 4;
}

function repairFuelLineAmount(row, ocr, parsed) {
  if (!row || typeof row !== "object") return row;
  const desc = String(row.description || row.label || "");
  if (!/unleaded|diesel|ulp|e10|petrol/i.test(desc) && !(parsed && parsed.grade && desc.includes(parsed.grade))) {
    return row;
  }
  const total = Number(ocr && ocr.amount);
  const current = Number(row.amount);
  const litres = (parsed && parsed.litres) || Number(ocr && ocr.dieselLitres);
  const unit = (parsed && parsed.unitPrice) || (looksLikePumpUnitPrice(current) ? current : null);
  const computed = litres > 0 && unit > 0 ? Math.round(litres * unit * 100) / 100 : null;
  if (looksLikePumpUnitPrice(current) && total > 10) {
    const next = computed && Math.abs(computed - total) <= Math.max(0.2, total * 0.03) ? computed : total;
    return { ...row, amount: next };
  }
  if (litres > 0 && Number.isFinite(current) && Math.abs(current - litres) < 0.051 && total > litres + 1) {
    return { ...row, amount: total };
  }
  if ((!Number.isFinite(current) || current === 0) && total > 0) {
    return { ...row, amount: total };
  }
  return row;
}

function polishLineItems(ocr) {
  if (!ocr || !Array.isArray(ocr.lineItems)) return ocr;
  ocr.lineItems = ocr.lineItems.map((row) => {
    if (!row || typeof row !== "object") {
      return { description: cleanPurchaseLineDescription(row), amount: null };
    }
    const rawDesc = row.description || row.label || "";
    const amount = recoverQtyUnitAmount(rawDesc, row.amount);
    return repairFuelLineAmount(
      {
        ...row,
        amount,
        description: cleanPurchaseLineDescription(rawDesc),
      },
      ocr,
      parseFuelPurchase(`${ocr.rawText || ""}\n${ocr.rawTextPreview || ""}\n${rawDesc}`)
    );
  });
  if (ocr.description) {
    ocr.description = String(ocr.description)
      .split(/\s*[·;]\s*/)
      .map((part) => cleanPurchaseLineDescription(part))
      .filter(Boolean)
      .join(" · ");
  }
  return ocr;
}

module.exports = {
  parseFuelPurchase,
  formatFuelPurchaseLine,
  applyFuelLineItems,
  polishLineItems,
  polishBreakdown,
  isGenericFuelLabel,
  isCreditScan,
  repairFuelLineAmount,
};
