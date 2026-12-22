/**
 * Expense / income keyword rules that stay product-specific.
 *
 * Suite fuel brands (BP, Ampol, Shell, 7-Eleven, Caltex, …) map to the Suite
 * car-fuel category id `fuel` ("Fuel (work car)").
 * Hub maps the same servo brands, when the docket is diesel / fuel, to `fuel`
 * as well — the Hub menu labels that id "Truck fuel & AdBlue", not the Suite
 * car label. Tolls, tyres and repairs stay on Hub truck categories.
 *
 * Category ids are shared where the ledger already uses them. Labels and which
 * menu shows them are not.
 */

const FUEL_BRAND_RE =
  /\b(bp\b|ampol|caltex|shell\b|mobil\b|7[\s-]*(?:eleven|11)|seven[\s-]*eleven|liberty|united\s*petroleum|puma(?:\s*energy)?)\b/i;

const FUEL_ITEM_RE =
  /\b(diesel|distillate|ad[\s-]*blue|adblue|unleaded|petrol|ulp|e10|fuel|pump\s*#?\d*|bowser|\d+(?:\.\d+)?\s*l\b|litres?|ltrs?)\b/i;

const FOOD_ITEM_RE =
  /\b(coffee|flat\s*white|cappuccino|latte|meal|burger|sandwich|steak|chips|snack|pie\b|breakfast|lunch|dinner)\b/i;

const TOLL_RE = /\b(tolls?|linkt|eastlink|citylink|motorway|e[\s-]*way|go\s*via|road\s*user\s*charge)\b/i;
const TYRE_RE = /\b(tyres?|tires?|retread)\b/i;
const REPAIR_RE =
  /\b(repairs?|maintenance|servicing|workshop|mechanic|truck\s*repair|parts?\b|filters?|brakes?|bearings?|gaskets?)\b/i;
const BUILDING_MATERIAL_RE =
  /\b(treated\s*pine|\bpine\b|timber|plywood|plasterboard|gyprock|cement|concrete|decking|bugle(?:\s*screws?)?|\bscrews?\b|\bnails?\b|hardwood|\bmdf\b|particle\s*board|building\s*materials?)\b/i;
const HAND_TOOL_RE = /\b(drill(?:\s*bits?)?|saw\s*blades?|spanner|hammer|wrench|grinder|tool\s*kit|socket\s*set)\b/i;
const FUEL_PART_RE = /\bfuel\s+(?:filters?|pumps?|lines?|tanks?|caps?|hoses?|injectors?|senders?)\b/i;
const BUSINESS_INSURANCE_RE =
  /\b(public\s+liability|professional\s+indemnity|insurance\s+premium|business\s+insurance)\b|\b(?:insurance)\b[^.\n]{0,40}\b(?:premium|indemnity|liability|policy)\b|\b(?:premium|indemnity|liability|policy)\b[^.\n]{0,40}\binsurance\b/i;
const OVERNIGHT_MEAL_RE =
  /\b(roadhouse|overnight(?:\s+meal)?|nights?\s+away|travel\s+meals?|meal\s+away)\b/i;
const DRIVER_ROAD_MEAL_RE =
  /\b(diner|roadhouse|saltbush|drovers?\s*rest)\b/i;
const PLATED_MEAL_RE = /\b(dinner|steak|lunch|breakfast|meal)\b/i;
const CAFE_RE = /\b(cafe|caf[eé]|restaurant)\b/i;
const COFFEE_ONLY_RE = /\b(flat\s*white|coffee|latte|cappuccino|espresso|long\s*black)\b/i;
const PHONE_RE = /\b(telstra|optus|vodafone|amaysim|boost\s*mobile)\b/i;
const CLIENT_INVOICE_RE = /\b(clients?|invoice|\binv\b|inv[\s-]*\d+)\b/i;
const MEAL_ALLOW_RE = /\b(meal\s+allowance|travel\s+allowance|lafha|living\s+away)\b/i;
const SALARY_RE = /\b(salary|wages?|payg|payslip|payroll)\b/i;

function blobOf(vendor, text) {
  return `${vendor || ""}\n${text || ""}`;
}

function isDriverRoadMeal(vendor, text) {
  const docket = String(text || "");
  const src = blobOf(vendor, docket);
  // A remembered legal name such as "Roadhouse Cafe Pty Ltd" is not enough.
  if (DRIVER_ROAD_MEAL_RE.test(docket) || OVERNIGHT_MEAL_RE.test(docket)) return true;
  if (
    DRIVER_ROAD_MEAL_RE.test(String(vendor || "")) &&
    (PLATED_MEAL_RE.test(docket) || FOOD_ITEM_RE.test(docket))
  ) {
    return true;
  }
  if (!CAFE_RE.test(src) || !PLATED_MEAL_RE.test(docket)) return false;
  if (COFFEE_ONLY_RE.test(docket) && !/\b(dinner|steak|lunch|breakfast)\b/i.test(docket)) return false;
  return true;
}

/**
 * A coffee at 13:05 is lunch, not the overnight travel-meals bucket.
 * Overnight stays on `meals` only when the docket itself says the driver was away.
 * No clock and no meal word returns null so the caller can ask for a review.
 */
function mealCategoryForReceipt(text) {
  const src = String(text || "");
  if (OVERNIGHT_MEAL_RE.test(src)) return "meals";
  const food =
    FOOD_ITEM_RE.test(src) || /\b(slice|cafe|caf[eé]|bakery|lemon\s*slice)\b/i.test(src);
  if (!food) return null;
  const clock = src.match(/\b([01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?\b/);
  if (!clock) return null;
  const hour = Number(clock[1]);
  if (hour < 11) return "meals_breakfast";
  if (hour < 17) return "meals_lunch";
  return "meals_dinner";
}

/**
 * @returns {{ category: string, source: string } | null}
 */
function categorizeExpense({ product = "haulage", vendor = "", text = "", suggested = "" } = {}) {
  const src = blobOf(vendor, text).replace(FUEL_PART_RE, " ");
  const suite = product === "suite";
  const fuelish = FUEL_ITEM_RE.test(src);
  const food = FOOD_ITEM_RE.test(src);
  const brand = FUEL_BRAND_RE.test(src);

  if (!suite && REPAIR_RE.test(src) && !/\b(diesel|unleaded|petrol|ad[\s-]*blue)\b/i.test(src)) {
    return { category: "repairs_maintenance", source: "hub_parts" };
  }

  if (brand && fuelish && !(food && !/\b(diesel|unleaded|petrol|ad[\s-]*blue|fuel)\b/i.test(src))) {
    return {
      category: "fuel",
      source: suite ? "suite_fuel_vendor" : "hub_truck_fuel",
    };
  }

  // Use the docket text, not a remembered legal name ("Roadhouse Cafe Pty Ltd").
  if (OVERNIGHT_MEAL_RE.test(String(text || "")) && !fuelish) {
    return { category: "meals", source: suite ? "suite_travel_meal" : "hub_overnight_meal" };
  }
  // Driver Hub overnight travel meals: roadhouse / diner dockets, including a
  // sit-down cafe meal. Suite keeps the timed breakfast/lunch/dinner slots.
  if (!suite && !fuelish && isDriverRoadMeal(vendor, text)) {
    return { category: "meals", source: "hub_overnight_meal" };
  }

  if (/\b(car\s*park|parking)\b/i.test(src) && !TOLL_RE.test(src)) {
    return { category: "parking_tolls", source: "parking" };
  }
  if (!suite && TOLL_RE.test(src)) {
    return { category: "parking_tolls", source: "hub_tolls" };
  }
  if (!suite && TYRE_RE.test(src)) {
    return { category: "tyres", source: "hub_tyres" };
  }
  if (!suite && REPAIR_RE.test(src) && !/\b(diesel|unleaded|petrol)\b/i.test(src)) {
    return { category: "repairs_maintenance", source: "hub_repairs" };
  }

  if (suite && PHONE_RE.test(src)) {
    return { category: "phone_internet", source: "suite_phone" };
  }
  if (/\b(accountant|accounting|tax\s*agent|bookkeep(?:er|ing)?|tax\s*affairs)\b/i.test(src)) {
    return { category: "tax_affairs", source: "tax_affairs" };
  }
  if (BUSINESS_INSURANCE_RE.test(src) && !/\b(rego|registration|ctp|green\s*slip)\b/i.test(src)) {
    return {
      category: suite ? "insurance_business" : "business_supplies",
      source: "business_insurance",
    };
  }
  if (BUILDING_MATERIAL_RE.test(blobOf(vendor, text)) && !HAND_TOOL_RE.test(blobOf(vendor, text))) {
    return { category: "business_supplies", source: "building_materials" };
  }
  if (/\b(hardware|bunnings|mitre\s*10|sawmill|timber\s*yard|redgum)\b/i.test(src)) {
    return { category: "tools_equipment", source: "hardware" };
  }
  if (/\b(workwear|uniform|high-?vis|hi-?vis|protective\s+cloth(?:ing)?)\b/i.test(src)) {
    return { category: "clothing_protective", source: "workwear" };
  }

  if (TOLL_RE.test(src)) return { category: "parking_tolls", source: "keyword_toll" };
  if (TYRE_RE.test(src)) return { category: "tyres", source: "keyword_tyre" };

  if (suggested) return { category: suggested, source: "passthrough" };
  return null;
}

/**
 * @returns {{ type: string, source: string } | null}
 */
function categorizeIncome({ product = "haulage", text = "", suggested = "" } = {}) {
  const src = String(text || "");
  if (MEAL_ALLOW_RE.test(src) && !SALARY_RE.test(src)) {
    return { type: "allowance_travel", source: "meal_allowance" };
  }
  if (product === "suite" && CLIENT_INVOICE_RE.test(src) && !SALARY_RE.test(src)) {
    return { type: "business_income", source: "suite_client_invoice" };
  }
  if (suggested) return { type: suggested, source: "passthrough" };
  return null;
}

module.exports = {
  categorizeExpense,
  categorizeIncome,
  mealCategoryForReceipt,
  FUEL_BRAND_RE,
  FUEL_ITEM_RE,
  OVERNIGHT_MEAL_RE,
  DRIVER_ROAD_MEAL_RE,
  isDriverRoadMeal,
  PHONE_RE,
  CLIENT_INVOICE_RE,
  MEAL_ALLOW_RE,
};
