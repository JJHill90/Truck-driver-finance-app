/**
 * Store product IDs for GoTaxation Hub and Go Taxation Suite.
 *
 * One map, env-var overrides, parameterised per app. Hub never lists Suite
 * products and Suite never lists Hub products.
 *
 * Apple (confirmed App Store Connect IDs):
 *   Hub group "GoTaxation Hub Premium" (22780359)
 *   Suite group "Go Taxation Suite Premium" (22780501) — Pro+ is level 1, Pro is level 2
 *
 * Google Play subscription products with base plans monthly / yearly.
 */
const { normalizeBillingProduct, normalizeCheckoutPlan, SUBSCRIPTION_TIER_PRO_PLUS } = require("./entitlements");

const HUB_BUNDLE_ID = "com.gotaxation.godriverhub";
const SUITE_BUNDLE_ID = "com.gotaxation.suite";
const HUB_PACKAGE_NAME = "com.gotaxation.godriverhub";
const SUITE_PACKAGE_NAME = "com.gotaxation.suite";

const DEFAULTS = {
  haulage: {
    apple: {
      monthly: "com.gotaxation.godriverhub.premium.monthly",
      yearly: "com.gotaxation.godriverhub.premium.yearly",
      plusMonthly: "com.gotaxation.godriverhub.premium.proplus.monthly",
      plusYearly: "com.gotaxation.godriverhub.premium.proplus.yearly",
    },
    google: {
      productId: "godriverhub_premium",
      plusProductId: "godriverhub_pro_plus",
      monthly: "monthly",
      yearly: "yearly",
    },
  },
  suite: {
    apple: {
      proMonthly: "com.gotaxation.suite.premium.pro.monthly",
      proYearly: "com.gotaxation.suite.premium.pro.yearly",
      plusMonthly: "com.gotaxation.suite.premium.proplus.monthly",
      plusYearly: "com.gotaxation.suite.premium.proplus.yearly",
    },
    google: {
      proProductId: "suite_pro",
      plusProductId: "suite_pro_plus",
      monthly: "monthly",
      yearly: "yearly",
    },
  },
};

function envTrim(key, fallback) {
  const value = String(process.env[key] || "").trim();
  return value || fallback;
}

function appleIdsForProduct(product) {
  const app = normalizeBillingProduct(product);
  if (app === "suite") {
    return {
      proMonthly: envTrim("APPLE_IAP_SUITE_PRO_MONTHLY", DEFAULTS.suite.apple.proMonthly),
      proYearly: envTrim("APPLE_IAP_SUITE_PRO_YEARLY", DEFAULTS.suite.apple.proYearly),
      plusMonthly: envTrim("APPLE_IAP_SUITE_PROPLUS_MONTHLY", DEFAULTS.suite.apple.plusMonthly),
      plusYearly: envTrim("APPLE_IAP_SUITE_PROPLUS_YEARLY", DEFAULTS.suite.apple.plusYearly),
    };
  }
  return {
    monthly: envTrim("APPLE_IAP_HUB_MONTHLY", DEFAULTS.haulage.apple.monthly),
    yearly: envTrim("APPLE_IAP_HUB_YEARLY", DEFAULTS.haulage.apple.yearly),
    plusMonthly: envTrim("APPLE_IAP_HUB_PROPLUS_MONTHLY", DEFAULTS.haulage.apple.plusMonthly),
    plusYearly: envTrim("APPLE_IAP_HUB_PROPLUS_YEARLY", DEFAULTS.haulage.apple.plusYearly),
  };
}

function googleIdsForProduct(product) {
  const app = normalizeBillingProduct(product);
  if (app === "suite") {
    return {
      proProductId: envTrim("GOOGLE_PLAY_SUITE_PRO_PRODUCT", DEFAULTS.suite.google.proProductId),
      plusProductId: envTrim("GOOGLE_PLAY_SUITE_PRO_PLUS_PRODUCT", DEFAULTS.suite.google.plusProductId),
      monthly: envTrim("GOOGLE_PLAY_SUITE_BASE_MONTHLY", DEFAULTS.suite.google.monthly),
      yearly: envTrim("GOOGLE_PLAY_SUITE_BASE_YEARLY", DEFAULTS.suite.google.yearly),
    };
  }
  return {
    productId: envTrim("GOOGLE_PLAY_HUB_PRODUCT", DEFAULTS.haulage.google.productId),
    plusProductId: envTrim("GOOGLE_PLAY_HUB_PRO_PLUS_PRODUCT", DEFAULTS.haulage.google.plusProductId),
    monthly: envTrim("GOOGLE_PLAY_HUB_BASE_MONTHLY", DEFAULTS.haulage.google.monthly),
    yearly: envTrim("GOOGLE_PLAY_HUB_BASE_YEARLY", DEFAULTS.haulage.google.yearly),
  };
}

function appleProductList(product) {
  const ids = appleIdsForProduct(product);
  if (normalizeBillingProduct(product) === "suite") {
    return [
      { productId: ids.proMonthly, plan: "pro", interval: "month", tier: "pro" },
      { productId: ids.proYearly, plan: "pro", interval: "year", tier: "pro" },
      { productId: ids.plusMonthly, plan: "pro_plus", interval: "month", tier: "pro_plus" },
      { productId: ids.plusYearly, plan: "pro_plus", interval: "year", tier: "pro_plus" },
    ];
  }
  return [
    { productId: ids.monthly, plan: "pro", interval: "month", tier: "pro" },
    { productId: ids.yearly, plan: "pro", interval: "year", tier: "pro" },
    { productId: ids.plusMonthly, plan: "pro_plus", interval: "month", tier: "pro_plus" },
    { productId: ids.plusYearly, plan: "pro_plus", interval: "year", tier: "pro_plus" },
  ];
}

function googleProductList(product) {
  const ids = googleIdsForProduct(product);
  if (normalizeBillingProduct(product) === "suite") {
    return [
      { productId: ids.proProductId, basePlanId: ids.monthly, plan: "pro", interval: "month", tier: "pro" },
      { productId: ids.proProductId, basePlanId: ids.yearly, plan: "pro", interval: "year", tier: "pro" },
      { productId: ids.plusProductId, basePlanId: ids.monthly, plan: "pro_plus", interval: "month", tier: "pro_plus" },
      { productId: ids.plusProductId, basePlanId: ids.yearly, plan: "pro_plus", interval: "year", tier: "pro_plus" },
    ];
  }
  return [
    { productId: ids.productId, basePlanId: ids.monthly, plan: "pro", interval: "month", tier: "pro" },
    { productId: ids.productId, basePlanId: ids.yearly, plan: "pro", interval: "year", tier: "pro" },
    { productId: ids.plusProductId, basePlanId: ids.monthly, plan: "pro_plus", interval: "month", tier: "pro_plus" },
    { productId: ids.plusProductId, basePlanId: ids.yearly, plan: "pro_plus", interval: "year", tier: "pro_plus" },
  ];
}

function lookupAppleProduct(productId, product) {
  const id = String(productId || "").trim();
  const apps = product ? [normalizeBillingProduct(product)] : ["haulage", "suite"];
  for (const app of apps) {
    const match = appleProductList(app).find((row) => row.productId === id);
    if (match) return { ...match, product: app };
  }
  return null;
}

function lookupGoogleProduct(productId, basePlanId, product) {
  const pid = String(productId || "").trim();
  const base = String(basePlanId || "").trim().toLowerCase();
  const apps = product ? [normalizeBillingProduct(product)] : ["haulage", "suite"];
  for (const app of apps) {
    const rows = googleProductList(app);
    const match = rows.find((row) => row.productId === pid && (!base || row.basePlanId === base));
    if (match) return { ...match, product: app };
    const byProduct = rows.find((row) => row.productId === pid);
    if (byProduct && !base) return { ...byProduct, product: app };
  }
  return null;
}

function appleProductIdFor(product, plan, interval) {
  const checkoutPlan = normalizeCheckoutPlan(plan);
  const period = String(interval || "month").toLowerCase() === "year" ? "year" : "month";
  const row = appleProductList(product).find(
    (item) => item.plan === checkoutPlan && item.interval === period
  );
  return row ? row.productId : "";
}

function googleOfferFor(product, plan, interval) {
  const checkoutPlan = normalizeCheckoutPlan(plan);
  const period = String(interval || "month").toLowerCase() === "year" ? "year" : "month";
  return (
    googleProductList(product).find((item) => item.plan === checkoutPlan && item.interval === period) ||
    null
  );
}

function bundleIdForProduct(product) {
  if (normalizeBillingProduct(product) === "suite") {
    return envTrim("APPLE_BUNDLE_ID_SUITE", SUITE_BUNDLE_ID);
  }
  return envTrim("APPLE_BUNDLE_ID_HUB", HUB_BUNDLE_ID);
}

function packageNameForProduct(product) {
  if (normalizeBillingProduct(product) === "suite") {
    return envTrim("GOOGLE_PLAY_PACKAGE_SUITE", SUITE_PACKAGE_NAME);
  }
  return envTrim("GOOGLE_PLAY_PACKAGE_HUB", HUB_PACKAGE_NAME);
}

function productFromBundleId(bundleId) {
  const id = String(bundleId || "").trim();
  if (id && id === bundleIdForProduct("suite")) return "suite";
  if (id && id === bundleIdForProduct("haulage")) return "haulage";
  return null;
}

function productFromPackageName(packageName) {
  const id = String(packageName || "").trim();
  if (id && id === packageNameForProduct("suite")) return "suite";
  if (id && id === packageNameForProduct("haulage")) return "haulage";
  return null;
}

function appleGroupLevel(plan) {
  return normalizeCheckoutPlan(plan) === SUBSCRIPTION_TIER_PRO_PLUS ? 1 : 2;
}

function catalogForProduct(product, platform) {
  const app = normalizeBillingProduct(product);
  const apple = appleProductList(app);
  const google = googleProductList(app);
  return {
    product: app,
    bundleId: bundleIdForProduct(app),
    packageName: packageNameForProduct(app),
    apple,
    google,
    platform: platform || null,
  };
}

module.exports = {
  HUB_BUNDLE_ID,
  SUITE_BUNDLE_ID,
  HUB_PACKAGE_NAME,
  SUITE_PACKAGE_NAME,
  DEFAULTS,
  appleIdsForProduct,
  googleIdsForProduct,
  appleProductList,
  googleProductList,
  lookupAppleProduct,
  lookupGoogleProduct,
  appleProductIdFor,
  googleOfferFor,
  bundleIdForProduct,
  packageNameForProduct,
  productFromBundleId,
  productFromPackageName,
  appleGroupLevel,
  catalogForProduct,
};
