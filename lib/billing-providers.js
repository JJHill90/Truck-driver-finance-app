/**
 * Merge Stripe, Apple and Google subscriptions onto one user profile.
 *
 * Each provider keeps its own snapshot. The shared fields that entitlements
 * already read (plan, subscriptionStatus, subscriptionTier, …) are recomputed
 * from whichever snapshots are still active. A webhook from one provider
 * never clears a live entitlement from another.
 */
const crypto = require("crypto");
const {
  subscriptionStatusKeepsPro,
  normalizeSubscriptionTier,
  SUBSCRIPTION_TIER_PRO_PLUS,
  clearForcedFreeGrantOnPaid,
} = require("./entitlements");

const PROVIDERS = ["stripe", "apple", "google"];
const ACTIVE_STATUSES = new Set(["active", "trialing", "past_due", "grace"]);

function nowIso(now = new Date()) {
  return (now instanceof Date ? now : new Date(now)).toISOString();
}

function ensureAppAccountToken(user) {
  if (!user) return null;
  if (user.appAccountToken && /^[0-9a-f-]{36}$/i.test(String(user.appAccountToken))) {
    return user.appAccountToken;
  }
  user.appAccountToken = crypto.randomUUID();
  return user.appAccountToken;
}

function emptyProviders() {
  return { stripe: null, apple: null, google: null };
}

function hydrateProviders(user) {
  if (!user) return emptyProviders();
  if (!user.billingProviders || typeof user.billingProviders !== "object") {
    user.billingProviders = emptyProviders();
  }
  for (const name of PROVIDERS) {
    if (user.billingProviders[name] === undefined) user.billingProviders[name] = null;
  }
  if (
    !user.billingProviders.stripe &&
    (user.stripeSubscriptionId || user.stripeCustomerId || user.billingProvider === "stripe")
  ) {
    user.billingProviders.stripe = {
      status: user.subscriptionStatus || (user.stripeSubscriptionId ? "active" : null),
      interval: user.subscriptionInterval || null,
      tier: user.subscriptionTier || "pro",
      currentPeriodEnd: user.currentPeriodEnd || null,
      cancelAtPeriodEnd: Boolean(user.cancelAtPeriodEnd),
      stripeCustomerId: user.stripeCustomerId || null,
      stripeSubscriptionId: user.stripeSubscriptionId || null,
    };
  }
  return user.billingProviders;
}

function snapshotActive(snapshot, now = new Date()) {
  if (!snapshot) return false;
  const status = String(snapshot.status || "").toLowerCase();
  if (!ACTIVE_STATUSES.has(status) && !subscriptionStatusKeepsPro(status)) return false;
  if (snapshot.currentPeriodEnd) {
    const end = new Date(snapshot.currentPeriodEnd).getTime();
    if (Number.isFinite(end) && end < now.getTime()) return false;
  }
  return true;
}

function snapshotTier(snapshot) {
  const t = String((snapshot && snapshot.tier) || "pro")
    .toLowerCase()
    .replace(/\+/g, "_plus");
  return t === SUBSCRIPTION_TIER_PRO_PLUS ? SUBSCRIPTION_TIER_PRO_PLUS : "pro";
}

function activeSnapshots(user, now = new Date()) {
  const providers = hydrateProviders(user);
  return PROVIDERS.map((name) => ({ name, snapshot: providers[name] })).filter((row) =>
    snapshotActive(row.snapshot, now)
  );
}

function winningSnapshot(user, now = new Date()) {
  const active = activeSnapshots(user, now);
  if (!active.length) return null;
  active.sort((a, b) => {
    const tierDelta =
      (snapshotTier(b.snapshot) === SUBSCRIPTION_TIER_PRO_PLUS ? 1 : 0) -
      (snapshotTier(a.snapshot) === SUBSCRIPTION_TIER_PRO_PLUS ? 1 : 0);
    if (tierDelta) return tierDelta;
    const aEnd = new Date(a.snapshot.currentPeriodEnd || 0).getTime() || 0;
    const bEnd = new Date(b.snapshot.currentPeriodEnd || 0).getTime() || 0;
    return bEnd - aEnd;
  });
  return active[0];
}

function mergeIntoUser(user, now = new Date()) {
  if (!user) return user;
  hydrateProviders(user);
  const winner = winningSnapshot(user, now);
  if (winner) {
    const snap = winner.snapshot;
    user.plan = "pro";
    user.subscriptionStatus = snap.status || "active";
    user.subscriptionInterval = snap.interval || user.subscriptionInterval || null;
    user.subscriptionTier = snapshotTier(snap);
    user.cancelAtPeriodEnd = Boolean(snap.cancelAtPeriodEnd);
    user.currentPeriodEnd = snap.currentPeriodEnd || null;
    user.billingProvider = winner.name;
    if (winner.name === "stripe") {
      user.stripeCustomerId = snap.stripeCustomerId || user.stripeCustomerId || null;
      user.stripeSubscriptionId = snap.stripeSubscriptionId || user.stripeSubscriptionId || null;
    }
    if (winner.name === "apple") {
      user.appleOriginalTransactionId = snap.originalTransactionId || user.appleOriginalTransactionId || null;
      user.appleProductId = snap.productId || user.appleProductId || null;
    }
    if (winner.name === "google") {
      user.googlePurchaseToken = snap.purchaseToken || user.googlePurchaseToken || null;
      user.googleProductId = snap.productId || user.googleProductId || null;
    }
    clearForcedFreeGrantOnPaid(user);
  } else {
    const anySnapshot = PROVIDERS.some((name) => user.billingProviders[name]);
    if (anySnapshot) {
      user.plan = "free";
      user.subscriptionStatus = "canceled";
      user.subscriptionTier = null;
      user.cancelAtPeriodEnd = false;
      user.billingProvider = user.billingProvider || null;
    }
  }
  user.planUpdatedAt = nowIso(now);
  return user;
}

function recordStripeFromUser(user) {
  if (!user) return user;
  hydrateProviders(user);
  user.billingProviders.stripe = {
    status: user.subscriptionStatus || null,
    interval: user.subscriptionInterval || null,
    tier: user.subscriptionTier || (subscriptionStatusKeepsPro(user.subscriptionStatus) ? "pro" : null),
    currentPeriodEnd: user.currentPeriodEnd || null,
    cancelAtPeriodEnd: Boolean(user.cancelAtPeriodEnd),
    stripeCustomerId: user.stripeCustomerId || null,
    stripeSubscriptionId: user.stripeSubscriptionId || null,
  };
  return mergeIntoUser(user);
}

function applyProviderSnapshot(user, provider, snapshot, now = new Date()) {
  if (!user) throw new Error("User required.");
  if (!PROVIDERS.includes(provider)) throw new Error("Unknown billing provider.");
  hydrateProviders(user);
  user.billingProviders[provider] = snapshot
    ? {
        ...snapshot,
        updatedAt: nowIso(now),
      }
    : null;
  if (provider === "apple" && snapshot) {
    user.appleOriginalTransactionId = snapshot.originalTransactionId || user.appleOriginalTransactionId || null;
    user.appleProductId = snapshot.productId || user.appleProductId || null;
  }
  if (provider === "google" && snapshot) {
    user.googlePurchaseToken = snapshot.purchaseToken || user.googlePurchaseToken || null;
    user.googleProductId = snapshot.productId || user.googleProductId || null;
  }
  if (provider === "stripe" && snapshot) {
    user.stripeCustomerId = snapshot.stripeCustomerId || user.stripeCustomerId || null;
    user.stripeSubscriptionId = snapshot.stripeSubscriptionId || user.stripeSubscriptionId || null;
  }
  return mergeIntoUser(user, now);
}

function activeProvider(user, now = new Date()) {
  const winner = winningSnapshot(user, now);
  return winner ? winner.name : null;
}

function otherActiveProvider(user, provider, now = new Date()) {
  return activeSnapshots(user, now).find((row) => row.name !== provider) || null;
}

function assertCanPurchase(user, provider, now = new Date()) {
  const other = otherActiveProvider(user, provider, now);
  if (!other) return true;
  const err = new Error(
    `This profile already has an active ${other.name} subscription. Manage that plan before buying through ${provider}.`
  );
  err.code = "DOUBLE_BILLING";
  err.provider = other.name;
  throw err;
}

function billingPersistPatch(user) {
  if (!user) return {};
  hydrateProviders(user);
  return {
    plan: user.plan,
    stripeCustomerId: user.stripeCustomerId || null,
    stripeSubscriptionId: user.stripeSubscriptionId || null,
    subscriptionStatus: user.subscriptionStatus || null,
    subscriptionInterval: user.subscriptionInterval || null,
    subscriptionTier: user.subscriptionTier || null,
    cancelAtPeriodEnd: Boolean(user.cancelAtPeriodEnd),
    currentPeriodEnd: user.currentPeriodEnd || null,
    planUpdatedAt: user.planUpdatedAt || nowIso(),
    planGrant: user.planGrant == null ? null : user.planGrant,
    planGrantedAt: user.planGrantedAt || null,
    planGrantedBy: user.planGrantedBy || null,
    billingProvider: user.billingProvider || null,
    billingProviders: user.billingProviders,
    appAccountToken: user.appAccountToken || null,
    appleOriginalTransactionId: user.appleOriginalTransactionId || null,
    appleProductId: user.appleProductId || null,
    googlePurchaseToken: user.googlePurchaseToken || null,
    googleProductId: user.googleProductId || null,
  };
}

function publicBillingFields(user, now = new Date()) {
  if (!user) {
    return {
      billingProvider: null,
      hasAppleSubscription: false,
      hasGoogleSubscription: false,
      appAccountToken: null,
    };
  }
  hydrateProviders(user);
  return {
    billingProvider: activeProvider(user, now) || user.billingProvider || null,
    hasAppleSubscription: snapshotActive(user.billingProviders.apple, now),
    hasGoogleSubscription: snapshotActive(user.billingProviders.google, now),
    appAccountToken: user.appAccountToken || null,
    appleProductId: user.appleProductId || null,
    googleProductId: user.googleProductId || null,
  };
}

module.exports = {
  PROVIDERS,
  ensureAppAccountToken,
  hydrateProviders,
  snapshotActive,
  snapshotTier,
  activeSnapshots,
  winningSnapshot,
  mergeIntoUser,
  recordStripeFromUser,
  applyProviderSnapshot,
  activeProvider,
  otherActiveProvider,
  assertCanPurchase,
  billingPersistPatch,
  publicBillingFields,
  normalizeSubscriptionTier,
};
