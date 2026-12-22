/**
 * Shared Driver Hub identity for Taxation Hub.
 *
 * One login (`data/users.json`) + one records file (`data/users/<name>.json`)
 * already holds the Taxation Hub profile. Work vehicle stays on the profile
 * for EOFY and accountant working papers.
 */

const {
  getLicenceClassForSalary,
  getLicenceClassMeta,
  normalizeLicenceClassId,
} = require("./licence-class");
const { driverTypeLabel } = require("./driver-role-defaults");

const LICENCE_TO_COMBINATION = {
  lr_mr: "rigid",
  hr: "rigid",
  hc: "semi",
  mc: "b_double",
};

const WORK_COMBINATIONS = [
  { id: "rigid", label: "Heavy rigid", licence: "hr" },
  { id: "semi", label: "Prime mover + semi (single trailer)", licence: "hc" },
  { id: "b_double", label: "B-double", licence: "hc" },
  { id: "b_triple", label: "B-triple", licence: "mc" },
  { id: "road_train_t1", label: "Type 1 road train", licence: "mc" },
  { id: "road_train_t2", label: "Type 2 road train", licence: "mc" },
];

function normalizeDriverType(id) {
  const key = String(id || "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (key === "linehaul" || key === "line_haul" || key === "interstate") return "long_haul";
  if (key === "local" || key === "short_haul" || key === "long_haul" || key === "owner_driver") {
    return key;
  }
  return "long_haul";
}

function combinationFromLicence(licenceClass, driverType) {
  const licence = normalizeLicenceClassId(licenceClass) || "hc";
  const duty = normalizeDriverType(driverType);
  let combinationId = LICENCE_TO_COMBINATION[licence] || "semi";
  // Linehaul / owner-driver HC is commonly a B-double; local/short-haul HC stays a semi.
  if (licence === "hc" && (duty === "long_haul" || duty === "owner_driver")) {
    combinationId = "b_double";
  }
  if (licence === "mc" && duty === "local") combinationId = "semi";
  if (licence === "lr_mr" || licence === "hr") combinationId = "rigid";
  return combinationId;
}

function normalizeWorkCombination(id) {
  if (id == null || id === "") return null;
  const key = String(id)
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (key === "truck" || key === "car" || key === "vehicle") return null;
  return WORK_COMBINATIONS.some((c) => c.id === key) ? key : null;
}

function listWorkCombinations() {
  return WORK_COMBINATIONS.map((c) => ({
    id: c.id,
    label: c.label,
    licence: c.licence,
  }));
}

function getCombination(id) {
  return WORK_COMBINATIONS.find((c) => c.id === id) || null;
}

function resolveWorkCombination(profile = {}) {
  const saved = normalizeWorkCombination(profile.workCombination || profile.vehicleType);
  if (saved && saved !== "truck") return saved;
  return combinationFromLicence(profile.licenceClass, profile.driverType);
}

/**
 * Safe, app-agnostic snapshot of the signed-in driver.
 * `account` is auth.publicUser / getUser; `records` is the per-user JSON.
 */
function presentHubProfile(account, records) {
  const profile = (records && records.profile) || {};
  const salary = Number(profile.annualSalary) || 0;
  const licenceClass =
    normalizeLicenceClassId(profile.licenceClass) || getLicenceClassForSalary(salary) || "hc";
  const licence = getLicenceClassMeta(licenceClass);
  const driverType = normalizeDriverType(profile.driverType || "long_haul");
  const username = account && account.username ? account.username : null;
  const name = String(profile.name || "").trim();
  const cars = Array.isArray(profile.cars) ? profile.cars : [];
  const suggestedCombinationId = combinationFromLicence(licenceClass, driverType);
  const workCombination = resolveWorkCombination({
    ...profile,
    licenceClass,
    driverType,
  });
  const combo = getCombination(workCombination);
  return {
    username,
    linked: Boolean(username),
    displayName: name || username || "Driver",
    name,
    email: (account && account.email) || "",
    employer: String(profile.employer || "").trim(),
    abn: String(profile.abn || "").trim(),
    driverType,
    driverTypeLabel: driverTypeLabel(driverType),
    licenceClass,
    licenceLabel: licence ? licence.shortLabel : licenceClass,
    annualSalary: salary,
    financialYear: profile.financialYear || "",
    workCombination,
    workCombinationLabel: combo ? combo.label : workCombination,
    suggestedCombinationId,
    vehicleType: profile.vehicleType || "truck",
    tfnSupplied: Boolean(profile.tfnSupplied),
    plan: (account && (account.displayPlan || account.plan)) || "free",
    isPro: Boolean(account && account.isPro),
    workCarCount: cars.length,
    apps: ["taxationhub"],
  };
}

/**
 * Keep a saved driver type. Saving a profile must not turn "Local driver"
 * into linehaul.
 */
function preserveDriverType(incoming, existing) {
  const aliases = {
    local: "local",
    local_driver: "local",
    metro: "local",
    short_haul: "short_haul",
    short_haul_driver: "short_haul",
    regional: "short_haul",
    long_haul: "long_haul",
    long_haul_driver: "long_haul",
    linehaul: "long_haul",
    linehaul_driver: "long_haul",
    line_haul: "long_haul",
    interstate: "long_haul",
    owner_driver: "owner_driver",
    owner_driver_contractor: "owner_driver",
    contractor: "owner_driver",
  };
  const key = String(incoming == null ? "" : incoming)
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (key && aliases[key]) return aliases[key];
  const kept = String(existing || "").trim();
  if (kept && aliases[kept]) return aliases[kept];
  if (kept && aliases[kept.toLowerCase().replace(/[\s-]+/g, "_")]) {
    return aliases[kept.toLowerCase().replace(/[\s-]+/g, "_")];
  }
  return kept;
}

function applyProfileVehicleFields(body, existingProfile = {}) {
  const next = { ...(body || {}) };
  const driverType = preserveDriverType(next.driverType, existingProfile.driverType);
  if (driverType) next.driverType = driverType;
  else delete next.driverType;
  const licenceClass = next.licenceClass || existingProfile.licenceClass;
  if (next.workCombination != null && next.workCombination !== "") {
    next.workCombination =
      normalizeWorkCombination(next.workCombination) || combinationFromLicence(licenceClass, driverType);
  } else if (!existingProfile.workCombination) {
    next.workCombination = combinationFromLicence(licenceClass, driverType);
  }
  return next;
}

module.exports = {
  LICENCE_TO_COMBINATION,
  combinationFromLicence,
  normalizeDriverType,
  normalizeWorkCombination,
  listWorkCombinations,
  resolveWorkCombination,
  presentHubProfile,
  applyProfileVehicleFields,
  preserveDriverType,
};
