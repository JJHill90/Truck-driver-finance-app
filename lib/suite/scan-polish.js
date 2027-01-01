/**
 * Suite-only scan polish: inclusive vs ex-GST lines, unknown GST on unread
 * faded dockets, and credit-note / total rows that are not purchases.
 */

const { keepExGstLineItems } = require("./ex-gst-lines");
const { receiptSaysNotGstRegistered } = require("../scan-quality");

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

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
  const fields = ocr.fieldConfidence || {};
  return fields.gst === "low" || fields.amount === "low" || fields.vendor === "low";
}

/**
 * Faded scans that never printed GST or registration must not assert
 * "not registered" or $0 GST.
 */
function leaveUnknownGstWhenUnread(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  const text = scanText(ocr);
  if (receiptSaysNotGstRegistered(text) || ocr.gstRegistered === false && /not registered for gst|no gst (has been|was) charged/i.test(text)) {
    return ocr;
  }
  if (ocr.abr && (ocr.abr.gstRegistered === true || ocr.abr.gstRegistered === false)) return ocr;
  if (gstWasRead(ocr)) {
    if (ocr.gstRegistered == null && Number(ocr.gstAmount ?? ocr.gst) > 0) ocr.gstRegistered = true;
    return ocr;
  }
  if (!scanLooksLowConfidence(ocr) && ocr.gstRegistered === true) return ocr;
  if (!scanLooksLowConfidence(ocr) && gstWasRead(ocr)) return ocr;

  const unreadRegistration = ocr.gstRegistered !== true && !/\bgst[\s-]*registered\b/i.test(text);
  if (unreadRegistration && (scanLooksLowConfidence(ocr) || ocr.gstRegistered === false)) {
    ocr.gstRegistered = null;
    ocr.gstRegistrationUnknown = true;
  }
  const currentGst = ocr.gstAmount != null && ocr.gstAmount !== "" ? Number(ocr.gstAmount) : Number(ocr.gst);
  if (
    !gstWasRead(ocr) &&
    !(Number.isFinite(currentGst) && Math.abs(currentGst) > 0.004) &&
    (scanLooksLowConfidence(ocr) || ocr.gstUnsure || ocr.gstAmount === 0 || ocr.gst === 0)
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

function isSummaryPurchaseLabel(label) {
  const words = String(label || "")
    .replace(/[^A-Za-z\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!words) return false;
  return /^(?:taxable(?:\s+total)?|gst[\s-]*free(?:\s+total)?|sub\s*total|subtotal|total(?:\s+due|\s+credit|\s+amount)?|credit(?:\s+total|\s+amount)?|amount\s+due|balance(?:\s+due)?|gst(?:\s+included)?)(?:\s+(?:cr|dr))?$/i.test(
    words
  );
}

function stripSummaryLineItems(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  const total = Math.abs(Number(ocr.amount) || 0);
  const credit = ocr.creditNote === true || ocr.documentKind === "credit_note" || Number(ocr.amount) < 0;
  const items = Array.isArray(ocr.lineItems) ? ocr.lineItems : [];
  ocr.lineItems = items.filter((row) => {
    if (!row) return false;
    const label = String(row.description || row.label || "").trim();
    if (isSummaryPurchaseLabel(label)) return false;
    const amount = Math.abs(Number(row.amount) || 0);
    if (credit && total > 0 && Math.abs(amount - total) <= 0.02 && /total|credit|amount due|balance/i.test(label)) {
      return false;
    }
    return true;
  });
  if (Array.isArray(ocr.componentBreakdown)) {
    ocr.componentBreakdown = ocr.componentBreakdown.filter((row) => {
      if (!row || row.type !== "line") return true;
      return !isSummaryPurchaseLabel(row.label || row.description);
    });
  }
  return ocr;
}

function documentPrintsGstInclusive(ocr = {}) {
  const text = scanText(ocr);
  if (/\bgst[\s-]*included\b|\bincl(?:uding)?[\s-]*gst\b|\btotal includes gst\b/i.test(text)) return true;
  if (/\bex(?:cl(?:uding)?)?[\s-]*gst\b|\bgst[\s-]*exclusive\b|\bsubtotal ex gst\b/i.test(text)) return false;
  return null;
}

function restoreInclusiveLineItems(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  const inclusive = documentPrintsGstInclusive(ocr);
  if (inclusive === false) return ocr;
  if (ocr.lineItemsExGst && inclusive !== true && /\bex(?:cl(?:uding)?)?[\s-]*gst\b/i.test(scanText(ocr))) {
    return ocr;
  }
  if (!ocr.lineItemsExGst) return ocr;
  const total = Number(ocr.amount);
  const gst = Number(ocr.gstAmount != null ? ocr.gstAmount : ocr.gst);
  if (!(total > 0) || !(gst > 0)) return ocr;
  const items = Array.isArray(ocr.lineItems) ? ocr.lineItems : [];
  const sum = round2(items.reduce((acc, row) => acc + (Number(row && row.amount) || 0), 0));
  const exGst = round2(total - gst);
  if (Math.abs(sum - exGst) <= 0.08 && Math.abs(sum - total) > 0.08) {
    const factor = total / sum;
    ocr.lineItems = items.map((row) => ({ ...row, amount: round2((Number(row.amount) || 0) * factor) }));
    const drift = round2(total - ocr.lineItems.reduce((acc, row) => acc + (Number(row.amount) || 0), 0));
    if (ocr.lineItems.length && Math.abs(drift) >= 0.01 && Math.abs(drift) <= 0.05) {
      ocr.lineItems[ocr.lineItems.length - 1].amount = round2(ocr.lineItems[ocr.lineItems.length - 1].amount + drift);
    }
  }
  delete ocr.lineItemsExGst;
  return ocr;
}

function isCreditNoteOcr(ocr) {
  if (!ocr || typeof ocr !== "object") return false;
  if (ocr.creditNote === true || ocr.documentKind === "credit_note") return true;
  return Number(ocr.amount) < 0;
}

function recoverQtyRateLines(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  const text = scanText(ocr);
  const items = Array.isArray(ocr.lineItems) ? ocr.lineItems.slice() : [];
  const recovered = [];
  const qtyRe =
    /([A-Za-z][A-Za-z0-9 /&'+.-]{1,70}?)\s+(\d+(?:\.\d+)?)\s*(?:h|hrs?|hours?)?\s*@\s*\$?\s*(\d+(?:\.\d{1,2})?)/gi;
  let hit;
  while ((hit = qtyRe.exec(text)) !== null) {
    const qty = Number(hit[2]);
    const rate = Number(hit[3]);
    const amount = round2(qty * rate);
    if (!(qty > 0) || !(rate > 0) || !(amount > 0)) continue;
    const description = `${hit[1].replace(/\s+/g, " ").trim()} ${hit[2]} hrs @ $${rate % 1 ? rate.toFixed(2) : String(rate)}`.replace(
      /\s+/g,
      " "
    );
    recovered.push({
      description: /hrs @/i.test(hit[0]) || /hours?/i.test(hit[0]) ? hit[0].replace(/\s+/g, " ").trim() : description,
      amount,
      qty,
      rate,
    });
  }
  if (!recovered.length) return ocr;

  const next = items.map((row) => ({ ...row }));
  recovered.forEach((found) => {
    const match = next.find((row) => {
      const label = String((row && (row.description || row.label)) || "");
      return (
        /labour|labor/i.test(label) ||
        label.toLowerCase().includes(found.description.slice(0, 6).toLowerCase()) ||
        Math.abs(Number(row.amount) - found.rate) <= 0.02
      );
    });
    if (match) {
      const current = Number(match.amount);
      if (!Number.isFinite(current) || Math.abs(current - found.amount) > 0.04) {
        match.amount = found.amount;
      }
      if (!match.description || /^labour$/i.test(String(match.description).trim()) || /^labor$/i.test(String(match.description).trim())) {
        match.description = found.description;
      }
    } else {
      next.push({ description: found.description, amount: found.amount });
    }
  });
  ocr.lineItems = next;
  return ocr;
}

function negateCreditNoteLines(ocr) {
  if (!isCreditNoteOcr(ocr)) return ocr;
  const text = scanText(ocr);
  const items = Array.isArray(ocr.lineItems) ? ocr.lineItems : [];
  ocr.lineItems = items
    .filter((row) => row && !isSummaryPurchaseLabel(row.description || row.label))
    .map((row) => {
      const amount = Number(row.amount);
      const next = { ...row };
      if (Number.isFinite(amount) && amount !== 0) next.amount = -Math.abs(amount);
      const label = String(row.description || row.label || "").trim();
      if (label) {
        next.description = label
          .replace(/\s*\$?\s*\d{1,4}(?:,\d{3})*\.\d{2}\s*(?:CR|DR)?\s*$/i, "")
          .replace(/\s+/g, " ")
          .trim() || label;
      }
      return next;
    });
  if (!ocr.lineItems.length) {
    const extracted = [];
    for (const line of String(text || "").split(/\r?\n/)) {
      const trimmed = line.replace(/\s+/g, " ").trim();
      if (!trimmed || isSummaryPurchaseLabel(trimmed)) continue;
      const money = trimmed.match(/\$?\s*(\d{1,4}(?:,\d{3})*\.\d{2})\s*(?:CR|DR|-)?\s*$/i);
      if (!money || !/[A-Za-z]{3,}/.test(trimmed)) continue;
      const description = trimmed
        .replace(/\$?\s*\d{1,4}(?:,\d{3})*\.\d{2}\s*(?:CR|DR|-)?\s*$/i, "")
        .trim();
      if (!description || isSummaryPurchaseLabel(description)) continue;
      extracted.push({ description, amount: -Math.abs(Number(money[1].replace(/,/g, ""))) });
    }
    if (extracted.length) ocr.lineItems = extracted;
  }
  ocr.creditNote = true;
  if (ocr.documentKind !== "credit_note") ocr.documentKind = ocr.documentKind || "credit_note";
  return ocr;
}

function markBlankUnreadScan(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  const vendor = String(ocr.vendor || ocr.entity || "").trim();
  const amount = Number(ocr.amount);
  const date = String(ocr.date || "").trim();
  const unread =
    ocr.ocrSource === "unreadable" ||
    ocr.reshoot === true ||
    ocr.lowConfidence === true ||
    (!vendor && !(Math.abs(amount) > 0) && !date);
  if (!unread) return ocr;
  if (!vendor && !(Math.abs(amount) > 0)) {
    ocr.blankScan = true;
    ocr.categoryUnread = true;
    ocr.vendorNeedsInput = true;
    ocr.dateNeedsInput = !date;
    ocr.amountNeedsCheck = true;
    if (!ocr.suggestedCategory || ocr.suggestedCategory === "other_work") {
      ocr.suggestedCategoryPlaceholder = true;
    }
    ocr.notes = [
      ocr.notes,
      "This photo could not be read clearly. Vendor, date, total and category are blank until you type them from the receipt. Other work-related expense is only a placeholder.",
    ]
      .filter(Boolean)
      .join(" ");
  }
  return ocr;
}

function syncSuiteBreakdownLines(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  const items = Array.isArray(ocr.lineItems) ? ocr.lineItems : [];
  if (!Array.isArray(ocr.componentBreakdown)) return ocr;
  ocr.componentBreakdown = ocr.componentBreakdown
    .filter((row) => {
      if (!row) return false;
      if (row.type !== "line") return !isSummaryPurchaseLabel(row.label || row.description);
      return !isSummaryPurchaseLabel(row.label || row.description);
    })
    .map((row) => {
      if (!row || row.type !== "line") {
        if (row && (row.type === "total" || row.type === "gst") && isCreditNoteOcr(ocr) && Number(row.amount) > 0) {
          return { ...row, amount: -Math.abs(Number(row.amount)) };
        }
        return row;
      }
      const label = String(row.label || row.description || "")
        .trim()
        .toLowerCase();
      const hit = items.find((item) => {
        const name = String((item && (item.description || item.label)) || "")
          .trim()
          .toLowerCase();
        return name && (label.includes(name) || name.includes(label) || (/labour|labor/i.test(label) && /labour|labor/i.test(name)));
      });
      if (!hit) {
        if (isCreditNoteOcr(ocr) && Number(row.amount) > 0) return { ...row, amount: -Math.abs(Number(row.amount)) };
        return row;
      }
      return { ...row, label: hit.description || row.label, amount: round2(hit.amount) };
    });
  items.forEach((item) => {
    const label = String((item && (item.description || item.label)) || "").trim();
    const amount = Number(item && item.amount);
    if (!label || !Number.isFinite(amount) || amount === 0) return;
    const exists = ocr.componentBreakdown.some(
      (row) => row && row.type === "line" && String(row.label || "").toLowerCase().includes(label.toLowerCase().slice(0, 8))
    );
    if (exists) return;
    const insertAt = ocr.componentBreakdown.findIndex((row) => row && (row.type === "gst" || row.type === "total"));
    const line = { type: "line", label, amount: round2(amount), detected: true };
    if (insertAt < 0) ocr.componentBreakdown.push(line);
    else ocr.componentBreakdown.splice(insertAt, 0, line);
  });
  return ocr;
}

function repairSlashPlanLines(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  const text = scanText(ocr);
  const items = Array.isArray(ocr.lineItems) ? ocr.lineItems : [];
  ocr.lineItems = items.map((row) => {
    const label = String((row && (row.description || row.label)) || "");
    if (!/\d+\s*\/\s*\d+/.test(label) && !/\d+\s*\/\s*\d+/.test(text)) return row;
    const line = text
      .split(/\r?\n/)
      .map((part) => part.replace(/\s+/g, " ").trim())
      .find((part) => label && part.toLowerCase().includes(label.toLowerCase().slice(0, 8)) && /\$?\d+\.\d{2}/.test(part));
    if (!line) return row;
    const printed = line.match(/\$?\s*(\d{1,4}(?:,\d{3})*\.\d{2})\s*$/);
    if (!printed) return row;
    const amount = round2(Number(printed[1].replace(/,/g, "")));
    if (!(amount > 0)) return row;
    if (Math.abs(Number(row.amount) - amount) <= 0.02) return row;
    return { ...row, amount };
  });
  return ocr;
}

function accommodationEvidence(ocr) {
  const text = scanText(ocr);
  return /\b(hotel|motel|accommodation|serviced apartment|room rate|check[- ]?in|check[- ]?out|ibis|quest)\b/i.test(text);
}

function rejectAccommodationWithoutStay(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  if (String(ocr.suggestedCategory || "") !== "accommodation") return ocr;
  if (accommodationEvidence(ocr)) return ocr;
  const text = `${ocr.vendor || ""}\n${scanText(ocr)}`;
  if (/\b(market|grocery|grocer|supermarket|fruit|vegetable)\b/i.test(text)) {
    ocr.suggestedCategory = "other_work";
  } else {
    ocr.suggestedCategory = "other_work";
  }
  ocr.categoryNeedsCheck = true;
  return ocr;
}

function suggestPhoneInternet(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  const text = `${ocr.vendor || ""}\n${scanText(ocr)}`;
  if (!/\b(nbn|internet|mobile plan|telecom|broadband|phone bill)\b/i.test(text)) return ocr;
  if (!ocr.suggestedCategory || ocr.suggestedCategory === "other_work" || ocr.suggestedCategory === "phone_internet") {
    ocr.suggestedCategory = "phone_internet";
    ocr.workUsePrompt = true;
  }
  return ocr;
}

function alignSuiteConfidence(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  if (ocr.lowConfidence || ocr.amountNeedsCheck || ocr.vendorNeedsInput || ocr.dateNeedsInput) {
    ocr.confidence = "low";
    ocr.lowConfidence = true;
  }
  return ocr;
}

function repairSuiteScanLines(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  recoverQtyRateLines(ocr);
  repairSlashPlanLines(ocr);
  negateCreditNoteLines(ocr);
  stripSummaryLineItems(ocr);
  markBlankUnreadScan(ocr);
  rejectAccommodationWithoutStay(ocr);
  suggestPhoneInternet(ocr);
  alignSuiteConfidence(ocr);
  syncSuiteBreakdownLines(ocr);
  return ocr;
}

function creditLineKey(label, amount) {
  return `${String(label || "")
    .toLowerCase()
    .replace(/\$?\s*\d{1,4}(?:,\d{3})*\.\d{2}\s*(?:cr|dr)?/gi, "")
    .replace(/[^a-z0-9]+/g, "")}:${Math.abs(Number(amount) || 0).toFixed(2)}`;
}

function dedupeSuiteCreditBreakdown(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  if (!(ocr.creditNote === true || ocr.documentKind === "credit_note" || Number(ocr.amount) < 0)) return ocr;
  if (Array.isArray(ocr.lineItems)) {
    const seen = new Set();
    ocr.lineItems = ocr.lineItems.filter((row) => {
      if (!row) return false;
      const label = String(row.description || row.label || "");
      if (isSummaryPurchaseLabel(label) || /\bcredit\s+total\b/i.test(label)) return false;
      const key = creditLineKey(label, row.amount);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  if (Array.isArray(ocr.componentBreakdown)) {
    const seen = new Set();
    ocr.componentBreakdown = ocr.componentBreakdown.filter((row) => {
      if (!row) return false;
      const label = String(row.label || row.description || "");
      if (row.type === "line" && (isSummaryPurchaseLabel(label) || /\bcredit\s+total\b/i.test(label))) return false;
      if (row.type !== "line") return !/\bcredit\s+total\b/i.test(label);
      const key = creditLineKey(label, row.amount);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  const vendor = String(ocr.vendor || ocr.entity || "").trim();
  if (vendor && ocr.description) {
    ocr.description = collapseRepeatedVendor(ocr.description, vendor);
  }
  return ocr;
}

function collapseRepeatedVendor(description, vendor) {
  const who = String(vendor || "").trim();
  let desc = String(description || "").trim();
  if (!who || !desc) return desc;
  const escaped = who.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  desc = desc.replace(new RegExp(`^(?:${escaped}(?:\\s*[·|;,]\\s*|\\s+))+`, "i"), "").trim();
  return desc ? `${who} · ${desc}` : who;
}

function polishSuiteExpenseScan(ocr, options = {}) {
  if (!ocr || typeof ocr !== "object") return ocr;
  keepExGstLineItems(ocr);
  restoreInclusiveLineItems(ocr);
  repairSuiteScanLines(ocr);
  if (options.unknownGst !== false) leaveUnknownGstWhenUnread(ocr);
  if (ocr.gstRegistered === true) {
    ocr.gstRegistrationUnknown = false;
  }
  dedupeSuiteCreditBreakdown(ocr);
  return ocr;
}

function preserveUnknownGstForClient(ocr) {
  if (!ocr || typeof ocr !== "object") return ocr;
  if (ocr.gstRegistrationUnknown || ocr.gstRegistered == null) {
    ocr.gstRegistered = null;
    ocr.gstRegistrationUnknown = true;
  }
  if (ocr.gstUnknown) {
    ocr.gstAmount = null;
    ocr.gst = null;
  }
  return ocr;
}

module.exports = {
  polishSuiteExpenseScan,
  leaveUnknownGstWhenUnread,
  stripSummaryLineItems,
  restoreInclusiveLineItems,
  preserveUnknownGstForClient,
  isSummaryPurchaseLabel,
  gstWasRead,
  repairSuiteScanLines,
  recoverQtyRateLines,
  repairSlashPlanLines,
  rejectAccommodationWithoutStay,
  suggestPhoneInternet,
  alignSuiteConfidence,
  negateCreditNoteLines,
  markBlankUnreadScan,
  syncSuiteBreakdownLines,
  dedupeSuiteCreditBreakdown,
  collapseRepeatedVendor,
};
