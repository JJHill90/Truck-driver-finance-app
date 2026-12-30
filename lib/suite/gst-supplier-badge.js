/**
 * Paid-tier confirmation when a Suite scan shows $0 GST.
 * Uses ABR GST registration when the lookup is configured; otherwise falls
 * back to the receipt wording so a genuine $0 GST is not treated as a miss.
 */

function money(n) {
  const v = Number(n);
  return Number.isFinite(v) ? v : null;
}

function receiptSaysUnregistered(ocr = {}) {
  const text = `${ocr.rawText || ""} ${ocr.rawTextPreview || ""} ${ocr.notes || ""}`;
  return /not registered for gst|no gst (has been|was) charged|gst[\s-]*free supplier/i.test(text);
}

function buildGstSupplierBadge(ocr = {}) {
  const gst = money(ocr.gstAmount != null ? ocr.gstAmount : ocr.gst);
  if (gst != null && Math.abs(gst) > 0) return null;
  if (ocr.gstRegistered === true && ocr.gstRegistrationUnknown !== true) {
    return {
      status: "registered",
      label: "Registered for GST",
      detail: "GST registration is marked on this scan.",
      source: "receipt",
    };
  }

  const abr = ocr.abr && typeof ocr.abr === "object" ? ocr.abr : null;
  if (abr && abr.gstRegistered === false) {
    return {
      status: "not_registered",
      label: "Not registered for GST",
      detail: "ABR lookup confirms this ABN is not registered for GST, so $0 GST is expected.",
      source: "abr",
    };
  }
  if (abr && abr.gstRegistered === true) {
    return {
      status: "registered_zero",
      label: "Registered for GST — $0 GST on this receipt",
      detail: "ABR lookup shows this ABN is GST-registered. Check the receipt if GST should have been charged.",
      source: "abr",
    };
  }
  if (receiptSaysUnregistered(ocr) || (ocr.gstRegistered === false && ocr.gstRegistrationUnknown !== true)) {
    return {
      status: "not_registered",
      label: "Not registered for GST",
      detail: "The receipt indicates the supplier is not registered for GST, so $0 GST is expected.",
      source: "receipt",
    };
  }
  const gstUnread = gst == null || ocr.gstUnknown === true;
  return {
    status: "unconfirmed",
    label: "GST registration could not be confirmed",
    detail: gstUnread
      ? "GST and GST registration could not be read from this scan. Leave them blank until you check the receipt."
      : "ABR lookup is unavailable. $0 GST is shown from the scan — confirm against the receipt.",
    source: "fallback",
  };
}

module.exports = {
  buildGstSupplierBadge,
};
