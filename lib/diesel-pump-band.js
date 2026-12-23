/**
 * Pre-BAS 7D sanity check for Hub diesel receipts.
 * total ÷ litres should land inside a realistic Australian diesel pump band.
 * OCR litres that are 10× too small or too large fall outside and must be
 * shown on the approve card before the credit is stored.
 */

const { isDieselFuelContext } = require("./fuel-tax-credit");

const DIESEL_PUMP_MIN = 1.3;
const DIESEL_PUMP_MAX = 3.2;

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function dieselPumpBandCheck({ total, litres, fuelType, category, text } = {}) {
  const qty = Number(litres);
  const payable = Math.abs(Number(total));
  if (!(qty > 0) || !(payable > 0)) return null;
  if (!isDieselFuelContext({ fuelType, category, text })) return null;
  const unitPrice = round2(payable / qty);
  const outside = unitPrice < DIESEL_PUMP_MIN || unitPrice > DIESEL_PUMP_MAX;
  return {
    litres: round2(qty),
    total: round2(payable),
    unitPrice,
    min: DIESEL_PUMP_MIN,
    max: DIESEL_PUMP_MAX,
    outside,
    warning: outside
      ? `Diesel pump price looks wrong: $${payable.toFixed(2)} ÷ ${qty} L = $${unitPrice.toFixed(2)}/L. Australian diesel is usually $${DIESEL_PUMP_MIN.toFixed(2)}–$${DIESEL_PUMP_MAX.toFixed(2)}/L. Check the litres before saving so BAS 7D is not distorted.`
      : "",
  };
}

function applyDieselPumpBand(ocr = {}) {
  if (!ocr || typeof ocr !== "object") return ocr;
  const text = `${ocr.vendor || ""}\n${ocr.description || ""}\n${ocr.rawText || ""}\n${ocr.rawTextPreview || ""}`;
  const check = dieselPumpBandCheck({
    total: ocr.amount,
    litres: ocr.dieselLitres || (ocr.fuelTaxCredit && ocr.fuelTaxCredit.litres),
    fuelType: ocr.fuelType,
    category: ocr.suggestedCategory || ocr.category,
    text,
  });
  ocr.dieselPumpCheck = check;
  if (check && check.outside) {
    ocr.amountNeedsCheck = true;
    ocr.fuelPriceOutOfRange = true;
    if (!String(ocr.notes || "").includes("BAS 7D")) {
      ocr.notes = [check.warning, ocr.notes].filter(Boolean).join(" — ");
    }
  }
  return ocr;
}

module.exports = {
  DIESEL_PUMP_MIN,
  DIESEL_PUMP_MAX,
  dieselPumpBandCheck,
  applyDieselPumpBand,
};
