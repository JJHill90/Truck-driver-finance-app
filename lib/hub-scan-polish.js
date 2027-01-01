/**
 * GoTaxation Hub scan polish. Suite keeps its own polish path.
 * Faded dockets stay GST-unknown, and credit-note totals are not purchase lines.
 */

const { receiptSaysNotGstRegistered, applyLineItemTotalCheck, applyApproveGate } = require("./scan-quality");
const { applyHubCreditNoteLines, isCreditNoteOcr } = require("./hub-credit-note-lines");
const { polishHubScanLines, stripCreditTotalWording } = require("./hub-scan-lines");

function scanText(ocr = {}) {
  return `${ocr.rawText || ""}\n${ocr.rawTextPreview || ""}\n${ocr.notes || ""}`;
}

function gstWasRead(ocr = {}) {
  if (ocr.gstPrinted === true) return true;
  const gst = ocr.gstAmount != null && ocr.gstAmount !== "" ? ocr.gstAmount : ocr.gst;
  if (gst != null && gst !== "" && Number.isFinite(Number(gst)) && Math.abs(Number(gst)) > 0.004) return true;
  const text = scanText(ocr);
  return /\bgst\b[^.\n]{0,24}\$?\s*\d/i.test(text) || /\$\s*\d+\.\d{2}\s*gst\b/i.test(text);
}

function scanLooksLowConfidence(ocr = {}) {
  if (!ocr) return false;
  if (ocr.lowConfidence === true || String(ocr.confidence || "").toLowerCase() === "low") return true;
  if (ocr.gstUnsure === true || ocr.amountNeedsCheck === true || ocr.vendorNeedsInput === true) return true;
  if (ocr.reshoot === true || ocr.ocrSource === "unreadable" || ocr.ocrSource === "fallback") return true;
  const fields = ocr.fieldConfidence || {};
  return fields.gst === "low" || fields.amount === "low" || fields.vendor === "low";
}

/**
 * Unread faded scans must not assert "not GST registered".
 * Explicit "not registered" / "no GST charged" wording stays false.
 */
function leaveUnknownGstWhenUnread(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  const text = scanText(ocr);
  if (receiptSaysNotGstRegistered(text)) return ocr;
  if (ocr.abr && (ocr.abr.gstRegistered === true || ocr.abr.gstRegistered === false)) return ocr;
  if (gstWasRead(ocr)) {
    if (ocr.gstRegistered == null && Number(ocr.gstAmount ?? ocr.gst) > 0) ocr.gstRegistered = true;
    return ocr;
  }
  if (!scanLooksLowConfidence(ocr) && ocr.gstRegistered === true) return ocr;

  const unreadRegistration = ocr.gstRegistered !== true && !/\bgst[\s-]*registered\b/i.test(text);
  if (unreadRegistration && (scanLooksLowConfidence(ocr) || ocr.gstRegistered === false || ocr.gstRegistered == null)) {
    ocr.gstRegistered = null;
    ocr.gstRegistrationUnknown = true;
  }
  const currentGst = ocr.gstAmount != null && ocr.gstAmount !== "" ? Number(ocr.gstAmount) : Number(ocr.gst);
  if (
    !gstWasRead(ocr) &&
    !(Number.isFinite(currentGst) && Math.abs(currentGst) > 0.004) &&
    (scanLooksLowConfidence(ocr) || ocr.gstUnsure || ocr.gstAmount === 0 || ocr.gst === 0 || ocr.amount == null)
  ) {
    if (ocr.gstPrinted !== true) {
      ocr.gstAmount = null;
      ocr.gst = null;
      ocr.gstUnsure = true;
      ocr.gstUnknown = true;
    }
  }
  return ocr;
}

function isCreditSummaryLabel(label) {
  const words = String(label || "")
    .replace(/[^A-Za-z\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!words) return false;
  return /^(?:taxable(?:\s+total)?|gst[\s-]*free(?:\s+total)?|sub\s*total|subtotal|total(?:\s+due|\s+credit|\s+amount)?|credit(?:\s+total|\s+amount)?|amount\s+due|balance(?:\s+due)?|gst(?:\s+included)?)$/i.test(
    words
  );
}

function stripCreditSummaryLines(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  const total = Math.abs(Number(ocr.amount) || 0);
  const items = Array.isArray(ocr.lineItems) ? ocr.lineItems : [];
  ocr.lineItems = items.filter((row) => {
    if (!row) return false;
    const label = String(row.description || row.label || "").trim();
    if (isCreditSummaryLabel(label)) return false;
    const amount = Math.abs(Number(row.amount) || 0);
    if (total > 0 && Math.abs(amount - total) <= 0.02 && /total|credit|amount due|balance/i.test(label)) {
      return false;
    }
    return true;
  });
  return ocr;
}

function creditLineKey(label, amount) {
  return `${String(label || "")
    .toLowerCase()
    .replace(/\$?\s*\d{1,4}(?:,\d{3})*\.\d{2}\s*(?:cr|dr)?/gi, "")
    .replace(/[^a-z0-9]+/g, "")}:${Math.abs(Number(amount) || 0).toFixed(2)}`;
}

function syncHubCreditBreakdown(ocr) {
  if (!ocr || !isCreditNoteOcr(ocr) || !Array.isArray(ocr.componentBreakdown)) return ocr;
  const lines = [];
  const seen = new Set();
  for (const item of ocr.lineItems || []) {
    if (!item) continue;
    const label = String(item.description || item.label || "").trim();
    const amount = Number(item.amount);
    if (!label || !Number.isFinite(amount) || amount === 0) continue;
    if (isCreditSummaryLabel(label) || /\bcredit\s+total\b/i.test(label)) continue;
    const key = creditLineKey(label, amount);
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push({ type: "line", label, amount: -Math.abs(amount), detected: true });
  }
  const rest = ocr.componentBreakdown
    .filter((row) => row && row.type !== "line" && !/\bcredit\s+total\b/i.test(String(row.label || "")))
    .map((row) => {
      if (row.type === "gst" || row.type === "total") {
        return { ...row, amount: -Math.abs(Number(row.amount) || 0) };
      }
      return row;
    });
  ocr.componentBreakdown = [...lines, ...rest];
  return ocr;
}

function clearResolvedCreditReview(ocr) {
  if (!ocr || !isCreditNoteOcr(ocr)) return ocr;
  applyLineItemTotalCheck(ocr);
  if (ocr.lineItemTotalMismatch || ocr.gstTotalMismatch) return ocr;
  ocr.amountNeedsCheck = false;
  ocr.lineItemMismatchWarning = "";
  if (ocr.notes) {
    ocr.notes = String(ocr.notes)
      .replace(/Line items add to \$[\d.]+ but the receipt total is \$[\d.]+\.?\s*—?\s*/gi, "")
      .replace(/Needs review[^.]*\.?/gi, "")
      .trim();
  }
  return ocr;
}

function polishHubExpenseScan(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  if (isCreditNoteOcr(ocr)) {
    applyHubCreditNoteLines(ocr);
    stripCreditSummaryLines(ocr);
    applyLineItemTotalCheck(ocr);
    applyApproveGate(ocr);
  }
  leaveUnknownGstWhenUnread(ocr);
  polishHubScanLines(ocr);
  if (ocr.description) ocr.description = stripCreditTotalWording(ocr.description);
  if (isCreditNoteOcr(ocr)) {
    syncHubCreditBreakdown(ocr);
    clearResolvedCreditReview(ocr);
  }
  return ocr;
}

module.exports = {
  polishHubExpenseScan,
  leaveUnknownGstWhenUnread,
  stripCreditSummaryLines,
  gstWasRead,
  isCreditSummaryLabel,
  syncHubCreditBreakdown,
};
