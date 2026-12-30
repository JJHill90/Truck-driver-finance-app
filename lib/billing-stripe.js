/**
 * Stripe Checkout + Customer Portal + webhook for Taxation Hub Pro.
 *
 * Plans:
 *   Taxation Hub / GoTaxation Hub — Pro $5/month or $60/year (AUD)
 *                                 — Pro+ $9/month or $89.99/year (AUD)
 *   Go Taxation Suite         — Pro $10/month or $110/year (AUD)
 *                             — Pro+ $18/month or $190/year (AUD)
 *
 * Env:
 *   STRIPE_SECRET_KEY
 *   STRIPE_WEBHOOK_SECRET
 *   STRIPE_PRICE_ID                 GoTaxation Hub Pro monthly (preferred)
 *   STRIPE_PRICE_ID_YEARLY          GoTaxation Hub Pro yearly (preferred)
 *   STRIPE_PRICE_ID_PLUS            GoTaxation Hub Pro+ monthly
 *   STRIPE_PRICE_ID_PLUS_YEARLY     GoTaxation Hub Pro+ yearly
 *   STRIPE_PRICE_ID_SUITE           Suite Pro monthly (preferred)
 *   STRIPE_PRICE_ID_SUITE_YEARLY    Suite Pro yearly (preferred)
 *   STRIPE_PRICE_ID_SUITE_PLUS      Suite Pro+ monthly
 *   STRIPE_PRICE_ID_SUITE_PLUS_YEARLY Suite Pro+ yearly
 *   APP_BASE_URL            success/cancel + portal return URLs
 *
 * Without STRIPE_SECRET_KEY, checkout returns a clear “not configured” error;
 * entitlements/trials still work.
 */
const Stripe = require("stripe");
const {
  pricingForProduct,
  normalizeBillingProduct,
  normalizeCheckoutPlan,
  SUBSCRIPTION_TIER_PRO_PLUS,
  subscriptionStatusKeepsPro,
} = require("./entitlements");

function stripeConfigured() {
  return Boolean(process.env.STRIPE_SECRET_KEY);
}

function getStripe() {
  if (!process.env.STRIPE_SECRET_KEY) return null;
  return new Stripe(process.env.STRIPE_SECRET_KEY, {
    apiVersion: "2024-11-20.acacia",
  });
}

function appBaseUrl(req) {
  if (process.env.APP_BASE_URL) return String(process.env.APP_BASE_URL).replace(/\/$/, "");
  if (req && req.headers) {
    const host = req.headers["x-forwarded-host"] || req.headers.host;
    const proto = req.headers["x-forwarded-proto"] || "http";
    if (host) return `${proto}://${host}`;
  }
  return `http://localhost:${process.env.PORT || 3000}`;
}

function normaliseInterval(interval) {
  const v = String(interval || "month").toLowerCase();
  return v === "year" || v === "yearly" || v === "annual" ? "year" : "month";
}

/** Stripe Price ids look like price_1ABC… — never a product name or “$110 AUD”. */
function isStripePriceId(value) {
  return /^price_[A-Za-z0-9_]+$/.test(String(value || "").trim());
}

function priceEnvLookup(product, interval = "month", plan = "pro") {
  const period = normaliseInterval(interval);
  const isSuite = normalizeBillingProduct(product) === "suite";
  const plus = normalizeCheckoutPlan(plan) === SUBSCRIPTION_TIER_PRO_PLUS;
  if (isSuite && plus) {
    if (period === "year") {
      return {
        key: "STRIPE_PRICE_ID_SUITE_PLUS_YEARLY",
        hint: "Suite Pro+ yearly ($190 AUD)",
        value: String(
          process.env.STRIPE_PRICE_ID_SUITE_PLUS_YEARLY || process.env.GOTAX_STRIPE_PRICE_ID_PLUS_YEARLY || ""
        ).trim(),
      };
    }
    return {
      key: "STRIPE_PRICE_ID_SUITE_PLUS",
      hint: "Suite Pro+ monthly ($18 AUD)",
      value: String(process.env.STRIPE_PRICE_ID_SUITE_PLUS || process.env.GOTAX_STRIPE_PRICE_ID_PLUS || "").trim(),
    };
  }
  if (isSuite) {
    if (period === "year") {
      return {
        key: "STRIPE_PRICE_ID_SUITE_YEARLY",
        hint: "Suite Pro yearly ($110 AUD)",
        value: String(process.env.STRIPE_PRICE_ID_SUITE_YEARLY || process.env.GOTAX_STRIPE_PRICE_ID_YEARLY || "").trim(),
      };
    }
    return {
      key: "STRIPE_PRICE_ID_SUITE",
      hint: "Suite Pro monthly ($10 AUD)",
      value: String(process.env.STRIPE_PRICE_ID_SUITE || process.env.GOTAX_STRIPE_PRICE_ID || "").trim(),
    };
  }
  if (plus) {
    if (period === "year") {
      return {
        key: "STRIPE_PRICE_ID_PLUS_YEARLY",
        hint: "GoTaxation Hub Pro+ yearly ($89.99 AUD)",
        lookupKey: "haulage_pro_plus_yearly",
        value: String(process.env.STRIPE_PRICE_ID_PLUS_YEARLY || "").trim(),
      };
    }
    return {
      key: "STRIPE_PRICE_ID_PLUS",
      hint: "GoTaxation Hub Pro+ monthly ($9 AUD)",
      lookupKey: "haulage_pro_plus_monthly",
      value: String(process.env.STRIPE_PRICE_ID_PLUS || "").trim(),
    };
  }
  if (period === "year") {
    return {
      key: "STRIPE_PRICE_ID_YEARLY",
      hint: "GoTaxation Hub Pro yearly ($60 AUD)",
      value: String(process.env.STRIPE_PRICE_ID_YEARLY || "").trim(),
    };
  }
  return {
    key: "STRIPE_PRICE_ID",
    hint: "GoTaxation Hub Pro monthly ($5 AUD)",
    value: String(process.env.STRIPE_PRICE_ID || "").trim(),
  };
}

function invalidPriceIdError(lookup) {
  const shown = lookup.value.length > 80 ? `${lookup.value.slice(0, 77)}…` : lookup.value;
  const isProductId = /^prod_[A-Za-z0-9_]+$/.test(lookup.value);
  const detail = isProductId
    ? `${lookup.key} is set to Product id ${shown}. Checkout needs the Price id under that product (starts with price_, not prod_). ` +
      `Open Stripe → Product catalog → ${shown} → Pricing and copy the ${lookup.hint} price_ id.`
    : `${lookup.key} must be a Stripe Price id starting with price_ (you have “${shown}”). ` +
      `In Stripe Dashboard → Product catalog → Prices, open ${lookup.hint} and copy the id — ` +
      `not the product name.`;
  const err = new Error(detail);
  err.code = "STRIPE_PRICE_INVALID";
  return err;
}

/**
 * Free users may start on Pro+ — no existing Pro subscription is required.
 * Hub and Suite both sell paid Pro+.
 */
function resolveCheckoutPlan(product, plan = "pro") {
  const prices = pricingForProduct(product);
  const checkoutPlan = normalizeCheckoutPlan(plan);
  if (checkoutPlan === SUBSCRIPTION_TIER_PRO_PLUS && !prices.plusPriceAud) {
    const err = new Error("Pro+ checkout is not available on this product.");
    err.code = "PLAN_UNAVAILABLE";
    throw err;
  }
  return checkoutPlan;
}

function configuredPriceId(product, interval = "month", plan = "pro") {
  const lookup = priceEnvLookup(product, interval, plan);
  return isStripePriceId(lookup.value) ? lookup.value : "";
}

function plusPriceIds() {
  return [
    process.env.STRIPE_PRICE_ID_PLUS,
    process.env.STRIPE_PRICE_ID_PLUS_YEARLY,
    process.env.STRIPE_PRICE_ID_SUITE_PLUS,
    process.env.STRIPE_PRICE_ID_SUITE_PLUS_YEARLY,
    process.env.GOTAX_STRIPE_PRICE_ID_PLUS,
    process.env.GOTAX_STRIPE_PRICE_ID_PLUS_YEARLY,
  ]
    .map((id) => String(id || "").trim())
    .filter(Boolean);
}

function tierFromSubscription(sub) {
  const meta = sub && sub.metadata;
  const fromMeta = String((meta && (meta.tier || meta.plan)) || "")
    .toLowerCase()
    .replace(/\+/g, "_plus");
  if (fromMeta === SUBSCRIPTION_TIER_PRO_PLUS) return SUBSCRIPTION_TIER_PRO_PLUS;
  const priceId =
    sub &&
    sub.items &&
    sub.items.data &&
    sub.items.data[0] &&
    sub.items.data[0].price &&
    sub.items.data[0].price.id;
  if (priceId && plusPriceIds().includes(String(priceId))) return SUBSCRIPTION_TIER_PRO_PLUS;
  return "pro";
}

async function ensurePriceId(stripe, interval = "month", product = "haulage", plan = "pro") {
  const period = normaliseInterval(interval);
  const plus = normalizeCheckoutPlan(plan) === SUBSCRIPTION_TIER_PRO_PLUS;
  const lookup = priceEnvLookup(product, period, plus ? SUBSCRIPTION_TIER_PRO_PLUS : "pro");
  if (lookup.value && !isStripePriceId(lookup.value)) {
    throw invalidPriceIdError(lookup);
  }
  const fromEnv = lookup.value;
  if (fromEnv) return fromEnv;

  if (lookup.lookupKey && stripe && typeof stripe.prices.list === "function") {
    const listed = await stripe.prices.list({
      lookup_keys: [lookup.lookupKey],
      active: true,
      limit: 1,
    });
    const found = listed && listed.data && listed.data[0] && listed.data[0].id;
    if (found && isStripePriceId(found)) return found;
  }

  const prices = pricingForProduct(product);
  const isYear = period === "year";
  const isSuite = prices.product === "suite";
  const usePlus = Boolean(plus && prices.plusPriceAud);
  const label = usePlus
    ? isYear
      ? prices.plusPriceYearlyLabel
      : prices.plusPriceLabel
    : isYear
      ? prices.priceYearlyLabel
      : prices.priceLabel;
  const amount = usePlus
    ? isYear
      ? prices.plusPriceYearlyAud
      : prices.plusPriceAud
    : isYear
      ? prices.priceYearlyAud
      : prices.priceAud;
  const planName = usePlus ? "Pro+" : "Pro";

  // Dev convenience: create a product+price once and log the id (prefer setting env).
  // Suite must not reuse the GoTaxation Hub $5/$60 price ids.
  const stripeProduct = await stripe.products.create({
    name: isYear ? `${prices.productName} ${planName} (yearly)` : `${prices.productName} ${planName}`,
    description: usePlus
      ? `Accountant share, extra entity, BAS pack, cloud OCR and priority support — ${label}`
      : `Unlimited uploads, PDF/EOFY export and forecast — ${label}`,
  });
  const price = await stripe.prices.create({
    product: stripeProduct.id,
    unit_amount: Math.round(amount * 100),
    currency: "aud",
    recurring: { interval: period },
    ...(lookup.lookupKey ? { lookup_key: lookup.lookupKey } : {}),
  });
  const envKey = isSuite
    ? usePlus
      ? isYear
        ? "STRIPE_PRICE_ID_SUITE_PLUS_YEARLY"
        : "STRIPE_PRICE_ID_SUITE_PLUS"
      : isYear
        ? "STRIPE_PRICE_ID_SUITE_YEARLY"
        : "STRIPE_PRICE_ID_SUITE"
    : usePlus
      ? isYear
        ? "STRIPE_PRICE_ID_PLUS_YEARLY"
        : "STRIPE_PRICE_ID_PLUS"
      : isYear
        ? "STRIPE_PRICE_ID_YEARLY"
        : "STRIPE_PRICE_ID";
  console.warn(`[billing] Created Stripe price ${price.id} — set ${envKey}=${price.id} in the environment.`);
  return price.id;
}

async function ensureCustomer(stripe, user) {
  if (user.stripeCustomerId) {
    try {
      await stripe.customers.retrieve(user.stripeCustomerId);
      return user.stripeCustomerId;
    } catch {
      /* recreate below */
    }
  }
  const customer = await stripe.customers.create({
    email: user.email || undefined,
    name: user.username,
    metadata: { username: user.username },
  });
  return customer.id;
}

/**
 * @param {{ user: object, req: object, saveCustomerId: Function, interval?: "month"|"year", product?: string, homePath?: string, plan?: string }} args
 */
async function createCheckoutSession({
  user,
  req,
  saveCustomerId,
  interval = "month",
  product = "haulage",
  homePath = "/haulage/",
  plan = "pro",
}) {
  const stripe = getStripe();
  if (!stripe) {
    const err = new Error(
      "Card payments are not configured yet (missing STRIPE_SECRET_KEY). Entitlements still apply for trials."
    );
    err.code = "STRIPE_NOT_CONFIGURED";
    throw err;
  }
  if (!user.email) {
    const err = new Error("Add an email on your Profile before upgrading — Stripe receipts need it.");
    err.code = "EMAIL_REQUIRED";
    throw err;
  }

  const period = normaliseInterval(interval);
  const prices = pricingForProduct(product);
  const checkoutPlan = resolveCheckoutPlan(product, plan);
  const customerId = await ensureCustomer(stripe, user);
  if (customerId !== user.stripeCustomerId && typeof saveCustomerId === "function") {
    saveCustomerId(customerId);
  }

  const priceId = await ensurePriceId(stripe, period, product, checkoutPlan);
  const base = appBaseUrl(req);
  const home = String(homePath || "/haulage/").replace(/\/?$/, "/");
  const priceLabel =
    checkoutPlan === SUBSCRIPTION_TIER_PRO_PLUS
      ? period === "year"
        ? prices.plusPriceYearlyLabel
        : prices.plusPriceLabel
      : period === "year"
        ? prices.priceYearlyLabel
        : prices.priceLabel;
  const session = await stripe.checkout.sessions.create({
    ui_mode: "hosted",
    mode: "subscription",
    customer: customerId,
    client_reference_id: user.username,
    line_items: [{ price: priceId, quantity: 1 }],
    success_url: `${base}${home}?billing=success`,
    cancel_url: `${base}${home}?billing=cancel`,
    billing_address_collection: "auto",
    phone_number_collection: { enabled: false },
    automatic_tax: { enabled: false },
    allow_promotion_codes: false,
    payment_method_collection: "always",
    submit_type: "auto",
    integration_identifier: "hosted_mobile_app_0001",
    origin_context: "mobile_app",
    metadata: {
      username: user.username,
      interval: period,
      product: prices.product,
      plan: checkoutPlan,
      tier: checkoutPlan,
    },
    subscription_data: {
      metadata: {
        username: user.username,
        interval: period,
        product: prices.product,
        plan: checkoutPlan,
        tier: checkoutPlan,
      },
    },
  });
  return {
    url: session.url,
    sessionId: session.id,
    interval: period,
    product: prices.product,
    plan: checkoutPlan,
    priceLabel,
  };
}

async function createPortalSession({ user, req, homePath = "/haulage/" }) {
  const stripe = getStripe();
  if (!stripe) {
    const err = new Error("Card payments are not configured yet.");
    err.code = "STRIPE_NOT_CONFIGURED";
    throw err;
  }
  if (!user.stripeCustomerId) {
    const err = new Error("No billing customer on file — start a Pro subscription first.");
    err.code = "NO_CUSTOMER";
    throw err;
  }
  const base = appBaseUrl(req);
  const home = String(homePath || "/haulage/").replace(/\/?$/, "/");
  const session = await stripe.billingPortal.sessions.create({
    customer: user.stripeCustomerId,
    return_url: `${base}${home}?billing=portal`,
  });
  return { url: session.url };
}

function applySubscriptionToUser(user, sub) {
  if (!user || !sub) return;
  user.stripeSubscriptionId = sub.id || user.stripeSubscriptionId || null;
  user.subscriptionStatus = sub.status || null;
  const keepsPro = subscriptionStatusKeepsPro(sub.status);
  user.plan = keepsPro ? "pro" : "free";
  user.cancelAtPeriodEnd = Boolean(sub.cancel_at_period_end);
  if (sub.current_period_end) {
    user.currentPeriodEnd = new Date(sub.current_period_end * 1000).toISOString();
  }
  if (sub.customer) {
    user.stripeCustomerId =
      typeof sub.customer === "string" ? sub.customer : sub.customer.id || user.stripeCustomerId;
  }
  const interval =
    sub.items &&
    sub.items.data &&
    sub.items.data[0] &&
    sub.items.data[0].price &&
    sub.items.data[0].price.recurring &&
    sub.items.data[0].price.recurring.interval;
  if (interval === "year" || interval === "month") {
    user.subscriptionInterval = interval;
  }
  if (keepsPro) {
    user.subscriptionTier = tierFromSubscription(sub);
  } else {
    user.subscriptionTier = null;
  }
  // Paid Stripe Pro supersedes an admin forced-Free grant.
  if (keepsPro) {
    try {
      const { clearForcedFreeGrantOnPaid } = require("./entitlements");
      clearForcedFreeGrantOnPaid(user);
    } catch {
      /* ignore */
    }
  }
  try {
    const { recordStripeFromUser } = require("./billing-providers");
    recordStripeFromUser(user);
  } catch {
    /* merge is best-effort if providers module is unavailable */
  }
}

/**
 * Cancel at period end — keeps Pro benefits until currentPeriodEnd.
 * @param {{ user: object, saveUser?: Function }} args
 */
/**
 * Immediate cancel (account wipe). Stops further invoices.
 * @param {{ user: object }} args
 */
async function cancelSubscriptionImmediately({ user }) {
  const stripe = getStripe();
  if (!stripe || !user || !user.stripeSubscriptionId) {
    return { canceled: false };
  }
  await stripe.subscriptions.cancel(user.stripeSubscriptionId);
  user.subscriptionStatus = "canceled";
  user.cancelAtPeriodEnd = false;
  user.stripeSubscriptionId = null;
  return { canceled: true };
}

async function cancelSubscriptionAtPeriodEnd({ user }) {
  const stripe = getStripe();
  if (!stripe) {
    const err = new Error("Card payments are not configured yet.");
    err.code = "STRIPE_NOT_CONFIGURED";
    throw err;
  }
  if (!user || !user.stripeSubscriptionId) {
    const err = new Error("No active Pro subscription to cancel.");
    err.code = "NO_SUBSCRIPTION";
    throw err;
  }
  const sub = await stripe.subscriptions.update(user.stripeSubscriptionId, {
    cancel_at_period_end: true,
  });
  applySubscriptionToUser(user, sub);
  return {
    cancelAtPeriodEnd: true,
    currentPeriodEnd: user.currentPeriodEnd,
    subscriptionStatus: user.subscriptionStatus,
  };
}

/**
 * Undo a scheduled cancel (resume auto-renewal).
 * @param {{ user: object }} args
 */
async function resumeSubscription({ user }) {
  const stripe = getStripe();
  if (!stripe) {
    const err = new Error("Card payments are not configured yet.");
    err.code = "STRIPE_NOT_CONFIGURED";
    throw err;
  }
  if (!user || !user.stripeSubscriptionId) {
    const err = new Error("No subscription on file to resume.");
    err.code = "NO_SUBSCRIPTION";
    throw err;
  }
  const sub = await stripe.subscriptions.update(user.stripeSubscriptionId, {
    cancel_at_period_end: false,
  });
  applySubscriptionToUser(user, sub);
  return {
    cancelAtPeriodEnd: false,
    currentPeriodEnd: user.currentPeriodEnd,
    subscriptionStatus: user.subscriptionStatus,
  };
}

/**
 * @param {{ rawBody: Buffer, signature: string, findUserByUsername: Function, findUserByCustomerId: Function, saveUser: Function }} args
 */
async function handleWebhook({ rawBody, signature, findUserByUsername, findUserByCustomerId, saveUser }) {
  const stripe = getStripe();
  if (!stripe) {
    const err = new Error("Stripe not configured");
    err.code = "STRIPE_NOT_CONFIGURED";
    throw err;
  }
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) {
    const err = new Error("STRIPE_WEBHOOK_SECRET is not set");
    err.code = "STRIPE_NOT_CONFIGURED";
    throw err;
  }

  const event = stripe.webhooks.constructEvent(rawBody, signature, secret);
  const type = event.type;

  async function loadUserFromSub(sub) {
    const username = sub.metadata && sub.metadata.username;
    if (username) {
      const u = findUserByUsername(username);
      if (u) return u;
    }
    const customerId = typeof sub.customer === "string" ? sub.customer : sub.customer && sub.customer.id;
    if (customerId) return findUserByCustomerId(customerId);
    return null;
  }

  if (type === "checkout.session.completed") {
    const session = event.data.object;
    const username = session.client_reference_id || (session.metadata && session.metadata.username);
    let user = username ? findUserByUsername(username) : null;
    if (!user && session.customer) {
      user = findUserByCustomerId(
        typeof session.customer === "string" ? session.customer : session.customer.id
      );
    }
    if (user) {
      if (session.customer) {
        user.stripeCustomerId =
          typeof session.customer === "string" ? session.customer : session.customer.id;
      }
      if (session.subscription) {
        const subId =
          typeof session.subscription === "string"
            ? session.subscription
            : session.subscription.id;
        const sub = await stripe.subscriptions.retrieve(subId);
        applySubscriptionToUser(user, sub);
      } else {
        user.plan = "pro";
        user.subscriptionStatus = "active";
        user.cancelAtPeriodEnd = false;
      }
      saveUser(user);
    }
  }

  if (
    type === "customer.subscription.updated" ||
    type === "customer.subscription.created" ||
    type === "customer.subscription.deleted"
  ) {
    const sub = event.data.object;
    const user = await loadUserFromSub(sub);
    if (user) {
      applySubscriptionToUser(user, sub);
      if (type === "customer.subscription.deleted") {
        user.plan = "free";
        user.subscriptionStatus = "canceled";
        user.cancelAtPeriodEnd = false;
      }
      saveUser(user);
    }
  }

  return { received: true, type };
}

module.exports = {
  stripeConfigured,
  getStripe,
  appBaseUrl,
  normaliseInterval,
  createCheckoutSession,
  createPortalSession,
  cancelSubscriptionImmediately,
  cancelSubscriptionAtPeriodEnd,
  resumeSubscription,
  handleWebhook,
  applySubscriptionToUser,
  ensurePriceId,
  configuredPriceId,
  resolveCheckoutPlan,
  isStripePriceId,
  priceEnvLookup,
  tierFromSubscription,
};
