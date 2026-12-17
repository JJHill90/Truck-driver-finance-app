/**
 * Expense category menu for dropdowns: hide unused entries, rename labels, and
 * expose Food/Meals plus breakfast / lunch / dinner (ATO meal reasonable amounts).
 * Keeps lib/ato-standards.js verbatim; registers `meals` for tax/OCR lookups.
 *
 * The Car Expenses/Claims panel uses a separate ATO car-focused list
 * (listSpecialClaimCategories) — cents/km or logbook plus common running costs.
 */
const {
  EXPENSE_CATEGORIES,
  CATEGORY_GROUPS,
  listCategories,
  getCategoryMeta,
  TRUCK_DRIVER_MEALS,
} = require("./ato-standards");

function round2(n) {
  return Math.round(n * 100) / 100;
}

const HIDDEN_FROM_MENU = new Set([
  "snacks_drinks",
  "truck_cabin_equipment",
  // Cents-per-km car claims and the Suite medical-equipment relabel are not
  // Hub expense categories. Truck fuel, repairs, tyres, tolls and registration
  // stay on the general menu.
  "vehicle_truck",
  "vehicle_car",
  "compulsory_assessment",
  "load_restraint",
]);

/** Display labels that differ from the ATO-standards source labels. */
const LABEL_OVERRIDES = {
  cleaning_supplies: "Truck cleaning (truck washing)",
  office_admin: "Logbook/Work Diary/EWD (Purchase and subscription)",
  fuel: "Truck fuel & AdBlue",
  repairs_maintenance: "Repairs & maintenance",
  tyres: "Tyres",
  parking_tolls: "Parking tolls & road charges",
  registration_insurance: "Registration, insurance & NHVR",
  weighbridge: "Weighbridge & NHVR compliance",
};

/** Move selected categories into a different dropdown group (ato-standards stay verbatim). */
const MEDICAL_GROUP = "Medical";
const GROUP_OVERRIDES = {
  compulsory_assessment: MEDICAL_GROUP,
};

/** Legacy meal category ids that map onto the consolidated meals claim. */
const LEGACY_MEAL_IDS = new Set(["meals_breakfast", "meals_lunch", "meals_dinner"]);

const COMBINED_MEALS_CAP = round2(
  (Number(TRUCK_DRIVER_MEALS.breakfast.cap) || 0) +
    (Number(TRUCK_DRIVER_MEALS.lunch.cap) || 0) +
    (Number(TRUCK_DRIVER_MEALS.dinner.cap) || 0)
);

const MEALS_META = {
  label: "Overnight travel meals",
  group: "Meals (ATO reasonable amounts)",
  atoSchedule: "D5 – Travel",
  method: "reasonable_or_actual",
  substantiation: "reasonable_amount",
  cap: COMBINED_MEALS_CAP,
  notes: "Daily food/meals when the meal type is unknown. Prefer breakfast/lunch/dinner when known. Shares the ATO daily meal pot with those lines.",
};

const MEAL_LABEL_OVERRIDES = {
  meals_breakfast: "Breakfast",
  meals_lunch: "Lunch",
  meals_dinner: "Dinner",
};

/** Ensure tax calculator / OCR can resolve category id `meals`. */
function ensureMealsRegistered() {
  EXPENSE_CATEGORIES.meals = { ...MEALS_META };
  EXPENSE_CATEGORIES.parking = {
    label: "Parking",
    group: "Vehicle & fuel",
    atoSchedule: "D2 – Work-related travel expenses",
    method: "actual",
    substantiation: "receipt",
  };
}

function applyMenuPresentation(cat) {
  const next = { ...cat };
  if (LABEL_OVERRIDES[cat.id]) next.label = LABEL_OVERRIDES[cat.id];
  if (MEAL_LABEL_OVERRIDES[cat.id]) next.label = MEAL_LABEL_OVERRIDES[cat.id];
  if (GROUP_OVERRIDES[cat.id]) next.group = GROUP_OVERRIDES[cat.id];
  return next;
}

/**
 * Group headers for Hub expense dropdowns. Truck fuel / repairs / tyres / tolls
 * stay under "Vehicle & fuel". The Suite medical group is not inserted.
 */
function listMenuCategoryGroups() {
  const used = new Set(listMenuCategories().map((c) => c.group));
  return CATEGORY_GROUPS.filter((g) => used.has(g));
}

function listMenuCategories() {
  ensureMealsRegistered();
  const cats = listCategories()
    .filter((c) => !HIDDEN_FROM_MENU.has(c.id) && c.id !== "meals")
    .map(applyMenuPresentation);
  const overtimeIdx = cats.findIndex((c) => c.id === "overtime_meals");
  const entry = { id: "meals", ...MEALS_META };
  if (overtimeIdx >= 0) cats.splice(overtimeIdx, 0, entry);
  else {
    const mealsGroupIdx = cats.findIndex((c) => c.group === MEALS_META.group);
    if (mealsGroupIdx >= 0) cats.splice(mealsGroupIdx, 0, entry);
    else cats.push(entry);
  }
  return cats;
}

/**
 * ATO work-related car expense categories for the Car Expenses/Claims panel.
 * Covers D1 (cents per km / logbook) plus common logbook running costs and
 * separately claimable parking/tolls. Truck-only costs stay out.
 */
const CAR_CLAIM_CATEGORY_IDS = [
  "vehicle_car",
  "fuel",
  "repairs_maintenance",
  "tyres",
  "registration_insurance",
  "parking_tolls",
];

const CAR_CLAIM_GROUP = "Car expenses (ATO work-related)";

/** Clearer labels in the car-claims dropdown (source ato-standards stay verbatim). */
const CAR_CLAIM_LABEL_OVERRIDES = {
  vehicle_car: "Car — cents per km or logbook (ATO D1)",
  fuel: "Fuel (work car — logbook / actual)",
  repairs_maintenance: "Repairs & servicing (work car)",
  tyres: "Tyres & wheel services (work car)",
  registration_insurance: "Registration & insurance (work portion)",
  parking_tolls: "Parking tolls & road charges",
};

/**
 * Categories for #expense-category (Car Expenses/Claims). Independent of the
 * general expense/manual menus so laundry and other non-car claims stay elsewhere.
 */
function listSpecialClaimCategories() {
  return CAR_CLAIM_CATEGORY_IDS.map((id) => {
    const meta = getCategoryMeta(id) || EXPENSE_CATEGORIES[id];
    if (!meta) return null;
    return {
      id,
      ...meta,
      group: CAR_CLAIM_GROUP,
      label: CAR_CLAIM_LABEL_OVERRIDES[id] || meta.label,
    };
  }).filter(Boolean);
}

/**
 * Normalise expense category ids for save/OCR.
 * Breakfast / lunch / dinner stay as typed so Allowance caps can tally them;
 * unknown aliases still map onto `meals`.
 */
function normalizeExpenseCategoryId(categoryId) {
  if (!categoryId) return categoryId;
  const { canonicalCategoryId } = require("./official-categories");
  return canonicalCategoryId(categoryId);
}

function isMealSpendCategory(categoryId) {
  return categoryId === "meals" || LEGACY_MEAL_IDS.has(categoryId);
}

module.exports = {
  HIDDEN_FROM_MENU,
  LABEL_OVERRIDES,
  MEAL_LABEL_OVERRIDES,
  GROUP_OVERRIDES,
  MEDICAL_GROUP,
  LEGACY_MEAL_IDS,
  COMBINED_MEALS_CAP,
  MEALS_META,
  CAR_CLAIM_CATEGORY_IDS,
  CAR_CLAIM_GROUP,
  CAR_CLAIM_LABEL_OVERRIDES,
  ensureMealsRegistered,
  listMenuCategories,
  listMenuCategoryGroups,
  listSpecialClaimCategories,
  normalizeExpenseCategoryId,
  isMealSpendCategory,
};
