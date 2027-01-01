/**
 * GoTaxation Hub scan line items, toll trips and descriptions.
 * Suite keeps its own polish path.
 */

const { parseTollTrips, parsePeriod } = require("./hub-toll-dedup");
const { applyLineItemTotalCheck } = require("./scan-quality");

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function scanText(ocr = {}) {
  return `${ocr.rawText || ""}\n${ocr.rawTextPreview || ""}`;
}

function lineSum(items) {
  return round2((items || []).reduce((acc, row) => acc + (Number(row && row.amount) || 0), 0));
}

function printedSubtotalExGst(text) {
  const hit = String(text || "").match(
    /\bsub\s*total\s*\(?\s*ex\s*gst\)?[^\d$]{0,16}\$?\s*(\d{1,4}(?:,\d{3})*(?:\.\d{2})|\d+\.\d{2})/i
  );
  return hit ? round2(Number(String(hit[1]).replace(/,/g, ""))) : null;
}

function looksLikeTollStatement(ocr = {}) {
  const text = `${ocr.vendor || ""}\n${ocr.description || ""}\n${scanText(ocr)}`;
  if (ocr.suggestedCategory === "parking_tolls") return true;
  return /\b(toll|tolls|motorway|linkt|e-?tag)\b/i.test(text);
}

function recoverHubTollTripLines(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  if (!looksLikeTollStatement(ocr)) return ocr;
  const existing = (ocr.lineItems || []).filter((row) => row && Number(row.amount));
  if (existing.length >= 2) return ocr;
  const trips = parseTollTrips(scanText(ocr), ocr.lineItems || []);
  if (trips.length < 2) return ocr;
  ocr.lineItems = trips.map((trip) => {
    const bits = [trip.date, trip.gantry || trip.raw].filter(Boolean);
    return {
      description: bits.join(" ").replace(/\s+/g, " ").trim().slice(0, 80) || "Toll trip",
      amount: round2(trip.amount),
      gstBasis: "inc",
    };
  });
  return ocr;
}

function labelHubLineItemBasis(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  const items = Array.isArray(ocr.lineItems) ? ocr.lineItems : [];
  if (!items.length) return ocr;
  const text = scanText(ocr);
  const total = Math.abs(Number(ocr.amount) || 0);
  const gst = Math.abs(Number(ocr.gstAmount != null ? ocr.gstAmount : ocr.gst) || 0);
  const subtotal = printedSubtotalExGst(text);
  const sum = lineSum(items);
  const matchesTotal = total > 0 && Math.abs(sum - total) <= 0.08;
  const matchesExGst =
    (subtotal != null && Math.abs(sum - subtotal) <= 0.08) ||
    (gst > 0 && total > 0 && Math.abs(sum + gst - total) <= 0.08) ||
    (total > 0 && Math.abs(round2(sum * 1.1) - total) <= 0.12);
  const printedExGst = /\bex(?:cl(?:uding)?)?[\s-]*gst\b/i.test(text) && matchesExGst && !matchesTotal;
  const notGstRegistered =
    ocr.gstRegistered === false ||
    /\bnot\s+(?:gst[\s-]*)?registered(?:\s+for\s+gst)?\b|\bno\s+gst\s+(?:has\s+been\s+|was\s+)?charged\b/i.test(text);

  ocr.lineItems = items.map((row) => {
    const next = { ...row };
    if (printedExGst) next.gstBasis = "ex";
    else if (notGstRegistered) next.gstBasis = "printed";
    else if (matchesTotal || gst > 0) next.gstBasis = next.gstBasis || "inc";
    else next.gstBasis = next.gstBasis || "printed";
    return next;
  });
  ocr.lineItemsGstBasis = printedExGst ? "ex" : notGstRegistered ? "printed" : matchesTotal ? "inc" : ocr.lineItemsGstBasis || "printed";
  ocr.lineItemsBasisLabel = printedExGst
    ? "Line amounts are ex-GST, as printed. GST is shown separately. The invoice total stays GST-inclusive."
    : notGstRegistered
      ? "Line amounts as printed. This supplier is not registered for GST."
      : "Line amounts are GST-inclusive.";
  applyLineItemTotalCheck(ocr);
  return ocr;
}

function printedLineAmounts(text) {
  const rows = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const trimmed = line.replace(/\s+/g, " ").trim();
    if (!trimmed || /\b(sub\s*total|total|gst|amount\s*due|invoice|abn|bill to)\b/i.test(trimmed)) continue;
    const amounts = [...trimmed.matchAll(/\$?\s*(\d{1,4}(?:,\d{3})*\.\d{2})/g)].map((hit) =>
      round2(Number(String(hit[1]).replace(/,/g, "")))
    );
    if (!amounts.length) continue;
    rows.push({ line: trimmed, amount: amounts[amounts.length - 1], amounts });
  }
  return rows;
}

function restorePrintedExGstLines(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  const text = scanText(ocr);
  if (!/\bex(?:cl(?:uding)?)?[\s-]*gst\b/i.test(text)) return ocr;
  const total = Math.abs(Number(ocr.amount) || 0);
  const gst = Math.abs(Number(ocr.gstAmount != null ? ocr.gstAmount : ocr.gst) || 0);
  const subtotal = printedSubtotalExGst(text);
  const items = Array.isArray(ocr.lineItems) ? ocr.lineItems : [];
  if (!items.length || !(total > 0)) return ocr;
  const sum = lineSum(items);
  if (Math.abs(sum - total) <= 0.08) {
    const printed = printedLineAmounts(text);
    const printedSum = lineSum(printed);
    const printedLooksEx =
      (subtotal != null && Math.abs(printedSum - subtotal) <= 0.08) ||
      (gst > 0 && Math.abs(printedSum + gst - total) <= 0.08);
    const printedLooksInc = Math.abs(printedSum - total) <= 0.08;
    if (printedLooksEx && !printedLooksInc && printed.length === items.length) {
      ocr.lineItems = items.map((row, index) => ({
        ...row,
        amount: printed[index].amount,
        gstBasis: "ex",
      }));
    }
    return ocr;
  }
  const alreadyEx =
    (subtotal != null && Math.abs(sum - subtotal) <= 0.08) ||
    (gst > 0 && Math.abs(sum + gst - total) <= 0.08);
  if (alreadyEx) {
    ocr.lineItems = items.map((row) => ({ ...row, gstBasis: "ex" }));
  }
  return ocr;
}

function statementPeriodLabel(text) {
  const period = parsePeriod(text);
  if (!period) return "";
  const fmt = (iso) => {
    const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : iso;
  };
  return `${fmt(period.start)} to ${fmt(period.end)}`;
}

function descriptionLooksWeak(description, vendor) {
  const desc = String(description || "").trim();
  const who = String(vendor || "").trim();
  if (!desc) return true;
  if (desc.length <= 12 && who.toLowerCase().startsWith(desc.toLowerCase())) return true;
  if (who && desc.toLowerCase() === who.toLowerCase()) return true;
  if (/^(tax invoice|invoice|receipt|tolls?)$/i.test(desc)) return true;
  return false;
}

function fillHubScanDescription(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  const vendor = String(ocr.vendor || ocr.entity || "").trim();
  const items = (ocr.lineItems || []).filter((row) => row && (row.description || row.label));
  if (!descriptionLooksWeak(ocr.description, vendor) && items.length < 2) return ocr;
  if (items.length >= 2 && descriptionLooksWeak(ocr.description, vendor)) {
    ocr.description = items
      .map((row) => String(row.description || row.label).trim())
      .filter(Boolean)
      .slice(0, 6)
      .join("; ");
    return ocr;
  }
  if (!descriptionLooksWeak(ocr.description, vendor)) return ocr;
  const period = statementPeriodLabel(scanText(ocr));
  if (vendor && period) {
    ocr.description = `${vendor}, statement period ${period}`;
    return ocr;
  }
  if (vendor) {
    ocr.description = ocr.documentKind === "tax_invoice" ? `Tax invoice — ${vendor}` : vendor;
  }
  return ocr;
}

function stripCreditTotalWording(value) {
  return String(value || "")
    .replace(/\s*[·|;,]?\s*CREDIT\s+TOTAL\b[^·|;]*/gi, "")
    .replace(/\s{2,}/g, " ")
    .replace(/^[·|;,\s]+|[·|;,\s]+$/g, "")
    .trim();
}

function polishHubScanLines(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  recoverHubTollTripLines(ocr);
  restorePrintedExGstLines(ocr);
  labelHubLineItemBasis(ocr);
  fillHubScanDescription(ocr);
  if (ocr.description) ocr.description = stripCreditTotalWording(ocr.description);
  if (Array.isArray(ocr.lineItems)) {
    ocr.lineItems = ocr.lineItems.filter((row) => {
      const label = String((row && (row.description || row.label)) || "");
      return !/\bcredit\s+total\b/i.test(label);
    });
  }
  return ocr;
}

module.exports = {
  recoverHubTollTripLines,
  restorePrintedExGstLines,
  labelHubLineItemBasis,
  fillHubScanDescription,
  polishHubScanLines,
  stripCreditTotalWording,
};
