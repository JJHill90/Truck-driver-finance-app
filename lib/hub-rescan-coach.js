/**
 * GoTaxation Hub Pro — Faded-Receipt Rescan Coach.
 * Tips come from what the scan failed to read. Never auto-approves.
 */

function scanBlob(ocr = {}) {
  return [
    ocr.notes,
    ocr.ocrError,
    ocr.rawText,
    ocr.rawTextPreview,
    ocr.compliance && ocr.compliance.summary,
    Array.isArray(ocr.qualityReasons) ? ocr.qualityReasons.join(" ") : "",
  ]
    .filter(Boolean)
    .join("\n")
    .toLowerCase();
}

function coachNeeded(ocr = {}) {
  if (!ocr || typeof ocr !== "object") return false;
  if (ocr.reshoot) return true;
  if (ocr.lowConfidence) return true;
  if (String(ocr.confidence || "").toLowerCase() === "low") return true;
  if (ocr.ocrSource === "unreadable" || ocr.ocrSource === "fallback") return true;
  if (ocr.approveBlocked) return true;
  const amount = Number(ocr.amount);
  if (!Number.isFinite(amount) || amount === 0) return true;
  return false;
}

function coachTips(ocr = {}) {
  const blob = scanBlob(ocr);
  const tips = [];
  const amount = Number(ocr.amount);
  if (/dark|underexposed|shadow|too dim/.test(blob) || ocr.tooDark) {
    tips.push({ id: "dark", text: "The photo looks too dark. Move into brighter light and retake." });
  }
  if (/glare|flash|reflect|shiny/.test(blob) || ocr.glare) {
    tips.push({ id: "glare", text: "Glare is hiding the print. Tilt the receipt and keep the flash off." });
  }
  if (/blur|soft|out of focus|shake/.test(blob) || ocr.blurry) {
    tips.push({ id: "blur", text: "The photo is blurry. Hold still, fill the amber frame, and wait for focus." });
  }
  if (/fad|thermal|blank|washed/.test(blob) || ocr.faded) {
    tips.push({
      id: "faded",
      text: "Thermal paper looks faded. Increase contrast: dark background, even light, no flash.",
    });
  }
  if (
    ocr.amountNeedsCheck ||
    !Number.isFinite(amount) ||
    amount === 0 ||
    /crop|cut off|missing total|total not/.test(blob)
  ) {
    tips.push({
      id: "cropped_total",
      text: "The total or GST line looks cropped. Capture just that area as a second photo.",
    });
  }
  if (ocr.dateNeedsInput || ocr.dateUnsure || /date not read|wrong date/.test(blob)) {
    tips.push({ id: "date", text: "The date did not read cleanly. Include the top of the slip in the retake." });
  }
  if (!tips.length) {
    tips.push({
      id: "generic",
      text: "This scan is too weak to approve. Retake in even light with the whole receipt in frame.",
    });
  }
  return tips;
}

function freeTip() {
  return "This photo is hard to read. Retake in good light, or upgrade to Pro for a guided rescan.";
}

function mergeCropIntoOcr(original = {}, crop = {}) {
  const next = { ...original };
  const cropAmount = Number(crop.amount);
  if (Number.isFinite(cropAmount) && cropAmount !== 0) {
    next.amount = cropAmount;
    next.amountNeedsCheck = false;
  }
  const cropGst = Number(crop.gstAmount != null ? crop.gstAmount : crop.gst);
  if (Number.isFinite(cropGst)) {
    next.gstAmount = cropGst;
    next.gst = cropGst;
    next.gstUnsure = false;
  }
  if (crop.date && !next.date) next.date = crop.date;
  if (crop.vendor && !next.vendor) next.vendor = crop.vendor;
  next.coachCropMerged = true;
  next.lowConfidence = !(Number(next.amount) !== 0 && next.date);
  if (!next.lowConfidence) next.confidence = next.confidence === "low" ? "medium" : next.confidence;
  next.approveBlocked = Boolean(next.lowConfidence);
  return next;
}

module.exports = {
  coachNeeded,
  coachTips,
  freeTip,
  mergeCropIntoOcr,
};
