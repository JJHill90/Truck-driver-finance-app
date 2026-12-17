/**
 * One category id and one display label for the scanner, approval dialogs,
 * the ledger and EOFY. Hub and Suite share the parking/tolls id and keep
 * their own official wording.
 */

const PARKING_ID = "parking_tolls";

const ALIASES = {
  parking: PARKING_ID,
  toll: PARKING_ID,
  tolls: PARKING_ID,
  "tolls & road user charges": PARKING_ID,
  "parking tolls & road charges": PARKING_ID,
  "parking, tolls & road charges": PARKING_ID,
  "parking, tolls & road charges (work)": PARKING_ID,
};

const HUB_LABELS = {
  [PARKING_ID]: "Parking tolls & road charges",
  tax_affairs: "Cost of managing tax affairs",
};

const SUITE_LABELS = {
  [PARKING_ID]: "Parking, tolls & road charges (work)",
  tax_affairs: "Cost of managing tax affairs",
};

function canonicalCategoryId(raw) {
  if (raw == null || raw === "") return raw;
  const text = String(raw).trim();
  const key = text.toLowerCase().replace(/\s+/g, " ");
  if (ALIASES[key]) return ALIASES[key];
  if (/^[a-z0-9_]+$/.test(key)) return key;
  const tables = [HUB_LABELS, SUITE_LABELS];
  for (const table of tables) {
    for (const [id, label] of Object.entries(table)) {
      if (label.toLowerCase() === key) return id;
    }
  }
  return text;
}

function officialCategoryLabel(raw, product) {
  const id = canonicalCategoryId(raw);
  if (!id) return "";
  const table = product === "suite" ? SUITE_LABELS : HUB_LABELS;
  if (table[id]) return table[id];
  if (product === "suite" && HUB_LABELS[id]) return HUB_LABELS[id];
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
