/**
 * GoTaxation Hub Pro — Fuel Docket Rebuilder.
 * Accuracy-first checks so a faded diesel docket can still support BAS 7D.
 */

const DIESEL_MIN = 1.3;
const DIESEL_MAX = 3.2;

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function isoDate(value) {
  const text = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return "";
  const check = new Date(`${text}T00:00:00`);
  if (Number.isNaN(check.getTime())) return "";
  return text;
}

function validateFuelDocket(input = {}) {
  const errors = [];
  const servo = String(input.servo || input.vendor || "").trim();
  const date = isoDate(input.date);
  const litres = Number(input.litres);
  const total = Number(input.total);
  const gstRaw = input.gst;
  const gst = gstRaw === "" || gstRaw == null ? null : Number(gstRaw);
  const use = input.use === "off_road" ? "off_road" : input.use === "on_road" ? "on_road" : "";
  const fuelType = String(input.fuelType || "diesel").trim() || "diesel";

  if (servo.length < 2) errors.push("Enter the servo or fuel supplier.");
  if (!date) errors.push("Enter the date printed on the docket.");
  if (!(litres > 0) || litres > 2000) errors.push("Enter diesel litres greater than 0.");
  if (!(total > 0)) errors.push("Enter the docket total.");
  if (!use) errors.push("Choose on-road or off-road use.");

  let unitPrice = null;
  if (litres > 0 && total > 0) {
    unitPrice = round2(total / litres);
    if (/\b(diesel|distillate)\b/i.test(fuelType) && (unitPrice < DIESEL_MIN || unitPrice > DIESEL_MAX)) {
      errors.push(
        `Price per litre looks wrong: $${total.toFixed(2)} ÷ ${litres} L = $${unitPrice.toFixed(2)}/L. Australian diesel is usually $${DIESEL_MIN.toFixed(2)}–$${DIESEL_MAX.toFixed(2)}/L.`
      );
    }
  }

  if (gst != null) {
    if (!Number.isFinite(gst) || gst < 0) errors.push("GST must be zero or a dollar amount.");
    else if (total > 0 && gst > 0) {
      const expected = round2(total / 11);
      if (Math.abs(gst - expected) > Math.max(0.05, total * 0.02)) {
        errors.push(`GST $${gst.toFixed(2)} does not match one-eleventh of $${total.toFixed(2)} ($${expected.toFixed(2)}).`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    servo,
    date,
    litres: litres > 0 ? round2(litres) : null,
    total: total > 0 ? round2(total) : null,
    gst: gst == null || !Number.isFinite(gst) ? null : round2(gst),
    use: use || null,
    fuelType,
    unitPrice,
  };
}

function applyFuelDocketToOcr(ocr, rebuilt) {
  if (!ocr || !rebuilt || !rebuilt.ok) return ocr;
  ocr.vendor = rebuilt.servo;
  ocr.entity = rebuilt.servo;
  ocr.date = rebuilt.date;
  ocr.dateNeedsInput = false;
  ocr.amount = rebuilt.total;
  ocr.dieselLitres = rebuilt.litres;
  ocr.fuelType = rebuilt.fuelType || "diesel";
  ocr.suggestedCategory = "fuel";
  ocr.fuelTaxCreditUse = rebuilt.use;
  if (rebuilt.gst != null) {
    ocr.gstAmount = rebuilt.gst;
    ocr.gst = rebuilt.gst;
    ocr.gstUnknown = false;
    if (rebuilt.gst > 0) {
      ocr.gstRegistered = true;
      ocr.gstRegistrationUnknown = false;
    }
  }
  ocr.fuelDocketRebuilt = true;
  ocr.vendorNeedsInput = false;
  return ocr;
}

module.exports = {
  DIESEL_MIN,
  DIESEL_MAX,
  validateFuelDocket,
  applyFuelDocketToOcr,
};
