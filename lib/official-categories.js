/**
 * One category id and one display label for the scanner, approval dialogs,
 * the ledger and EOFY. Hub and Suite share the parking/tolls id and keep
 * their own official wording.
 */

const PARKING_ID = "parking_tolls";

const INSURANCE_ID = "insurance_business";

const ALIASES = {
  parking: PARKING_ID,
  toll: PARKING_ID,
  tolls: PARKING_ID,
  "tolls & road user charges": PARKING_ID,
  "parking tolls & road charges": PARKING_ID,
  "parking, tolls & road charges": PARKING_ID,
  "parking, tolls & road charges (work)": PARKING_ID,
  "insurance business": INSURANCE_ID,
  "business insurance": INSURANCE_ID,
  business_insurance: INSURANCE_ID,
};

const HUB_LABELS = {
  [PARKING_ID]: "Parking tolls & road charges",
  tax_affairs: "Cost of managing tax affairs",
  fuel: "Truck fuel & AdBlue",
  meals: "Overnight travel meals",
  meals_breakfast: "Breakfast",
  meals_lunch: "Lunch",
  meals_dinner: "Dinner",
  cleaning_supplies: "Truck cleaning (truck washing)",
  office_admin: "Logbook/Work Diary/EWD (Purchase and subscription)",
  repairs_maintenance: "Repairs & maintenance",
  tyres: "Tyres",
  registration_insurance: "Registration, insurance & NHVR",
  weighbridge: "Weighbridge & NHVR compliance",
};

const SUITE_LABELS = {
  [PARKING_ID]: "Parking, tolls & road charges (work)",
  tax_affairs: "Cost of managing tax affairs",
  [INSURANCE_ID]: "Business insurance",
};

function canonicalCategoryId(raw) {
  if (raw == null || raw === "") return raw;
  const text = String(raw).trim();
  const spaced = text.toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  if (ALIASES[spaced]) return ALIASES[spaced];
  const asSlug = text.toLowerCase().replace(/\s+/g, "_");
  if (ALIASES[asSlug]) return ALIASES[asSlug];
  // Already an id (fuel, insurance_business). Display labels still fall through.
  if (!/\s/.test(text) && /^[a-z0-9_]+$/.test(text.toLowerCase())) return text.toLowerCase();
  const tables = [HUB_LABELS, SUITE_LABELS];
  for (const table of tables) {
    for (const [id, label] of Object.entries(table)) {
      if (label.toLowerCase() === spaced) return id;
    }
  }
  return text;
}

function officialCategoryLabel(raw, product) {
  const id = canonicalCategoryId(raw);
  if (!id) return "";
  const table = product === "suite" ? SUITE_LABELS : HUB_LABELS;
  if (table[id]) return table[id];
  // Suite keeps its own fuel / meal wording. Only the shared tax-affairs label
  // falls back to the Hub table.
  if (product === "suite" && id === "tax_affairs" && HUB_LABELS[id]) return HUB_LABELS[id];
  return "";
}

module.exports = {
  PARKING_ID,
  ALIASES,
  HUB_LABELS,
  SUITE_LABELS,
  canonicalCategoryId,
  officialCategoryLabel,
};
