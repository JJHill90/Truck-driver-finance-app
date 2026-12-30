/**
 * Apple StoreKit 2 verification + App Store Server Notifications V2.
 *
 * Signed transactions and notifications are JWS payloads. Verification uses
 * Apple's certificate chain through @apple/app-store-server-library (ESM,
 * loaded with dynamic import from this CommonJS app). Tests inject a mock
 * verifier so CI never talks to Apple.
 */
const fs = require("fs");
const path = require("path");
const {
  lookupAppleProduct,
  bundleIdForProduct,
  productFromBundleId,
  appleGroupLevel,
} = require("./iap-products");
const {
  ensureAppAccountToken,
  applyProviderSnapshot,
  assertCanPurchase,
  hydrateProviders,
} = require("./billing-providers");
const { normalizeBillingProduct, normalizeCheckoutPlan } = require("./entitlements");

const CERT_DIR = path.join(__dirname, "apple-certs");

let appleLibPromise = null;
let testVerifier = null;

function loadAppleLib() {
  if (!appleLibPromise) {
    appleLibPromise = import("@apple/app-store-server-library");
  }
  return appleLibPromise;
}

function setAppleVerifierForTests(verifier) {
  testVerifier = verifier || null;
}

function appleEnvironmentName() {
  const raw = String(process.env.APPLE_IAP_ENVIRONMENT || "Sandbox").trim();
  return raw.toLowerCase() === "production" ? "Production" : "Sandbox";
}

function appleConfigured() {
  return Boolean(
    process.env.APPLE_IAP_KEY_ID &&
      process.env.APPLE_IAP_ISSUER_ID &&
      (process.env.APPLE_IAP_PRIVATE_KEY || process.env.APPLE_IAP_PRIVATE_KEY_PATH)
  );
}

function loadRootCertificates() {
  if (!fs.existsSync(CERT_DIR)) return [];
  return fs
    .readdirSync(CERT_DIR)
    .filter((name) => name.endsWith(".cer") || name.endsWith(".der") || name.endsWith(".pem"))
    .map((name) => fs.readFileSync(path.join(CERT_DIR, name)));
}

function appleIdForProduct(product) {
  const key =
    normalizeBillingProduct(product) === "suite" ? "APPLE_APP_APPLE_ID_SUITE" : "APPLE_APP_APPLE_ID_HUB";
  const n = Number(process.env[key] || "");
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

async function makeVerifier(product) {
  if (testVerifier) return testVerifier;
  const lib = await loadAppleLib();
  const envName = appleEnvironmentName();
  const environment = envName === "Production" ? lib.Environment.PRODUCTION : lib.Environment.SANDBOX;
  const roots = loadRootCertificates();
  if (!roots.length) {
    const err = new Error("Apple root certificates are missing from lib/apple-certs.");
    err.code = "APPLE_NOT_CONFIGURED";
    throw err;
  }
  const bundleId = bundleIdForProduct(product);
  const appAppleId = envName === "Production" ? appleIdForProduct(product) : undefined;
  if (envName === "Production" && !appAppleId) {
    const err = new Error(
      `Set ${normalizeBillingProduct(product) === "suite" ? "APPLE_APP_APPLE_ID_SUITE" : "APPLE_APP_APPLE_ID_HUB"} for Production verification.`
    );
    err.code = "APPLE_NOT_CONFIGURED";
    throw err;
  }
  const enableOnlineChecks = String(process.env.APPLE_IAP_ONLINE_CHECKS || "1") !== "0";
  return new lib.SignedDataVerifier(roots, enableOnlineChecks, environment, bundleId, appAppleId);
}

async function verifySignedTransaction(signedTransaction, product) {
  const jws = String(signedTransaction || "").trim();
  if (!jws) {
    const err = new Error("Missing signed StoreKit transaction.");
    err.code = "APPLE_TRANSACTION_REQUIRED";
    throw err;
  }
  const verifier = await makeVerifier(product);
  if (typeof verifier.verifyAndDecodeTransaction === "function") {
    return verifier.verifyAndDecodeTransaction(jws);
  }
  const err = new Error("Apple verifier is not available.");
  err.code = "APPLE_NOT_CONFIGURED";
  throw err;
}

async function verifyNotificationPayload(signedPayload, product) {
  const jws = String(signedPayload || "").trim();
  if (!jws) {
    const err = new Error("Missing signed notification payload.");
    err.code = "APPLE_NOTIFICATION_REQUIRED";
    throw err;
  }
  const verifier = await makeVerifier(product);
  const decoded = await verifier.verifyAndDecodeNotification(jws);
  let transaction = null;
  let renewal = null;
  const signedTx = decoded && decoded.data && decoded.data.signedTransactionInfo;
  const signedRenewal = decoded && decoded.data && decoded.data.signedRenewalInfo;
  if (signedTx) transaction = await verifier.verifyAndDecodeTransaction(signedTx);
  if (signedRenewal && typeof verifier.verifyAndDecodeRenewalInfo === "function") {
    renewal = await verifier.verifyAndDecodeRenewalInfo(signedRenewal);
  }
  return { notification: decoded, transaction, renewal };
}

function msToIso(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(n).toISOString();
}

function statusFromApple({ transaction, notificationType, subtype }) {
  const type = String(notificationType || "").toUpperCase();
  if (type === "REFUND" || type === "REVOKE" || type === "EXPIRED" || type === "GRACE_PERIOD_EXPIRED") {
    return "canceled";
  }
  if (transaction && transaction.revocationDate) return "canceled";
  if (type === "DID_FAIL_TO_RENEW") {
    return String(subtype || "").toUpperCase() === "GRACE_PERIOD" ? "past_due" : "past_due";
  }
  const expires = transaction && (transaction.expiresDate || transaction.expiresDateMs);
  if (expires && Number(expires) < Date.now()) return "canceled";
  return "active";
}

function snapshotFromApple({ transaction, renewal, notificationType, subtype, product }) {
  const mapped = lookupAppleProduct(transaction && transaction.productId, product);
  if (!mapped) {
    const err = new Error("That Apple product is not sold in this app.");
    err.code = "APPLE_PRODUCT_MISMATCH";
    throw err;
  }
  const autoRenew = renewal ? Number(renewal.autoRenewStatus) === 1 : true;
  const pendingProductId = renewal && renewal.autoRenewProductId ? String(renewal.autoRenewProductId) : null;
  const pendingMapped = pendingProductId ? lookupAppleProduct(pendingProductId, product) : null;
  let tier = mapped.tier;
  let interval = mapped.interval;
  let productId = mapped.productId;
  // Suite group: Pro+ is level 1 (higher). An upgrade applies immediately.
  // A downgrade stays on the current product until Apple renews onto the lower one.
  if (pendingMapped && appleGroupLevel(pendingMapped.plan) < appleGroupLevel(mapped.plan)) {
    tier = pendingMapped.tier;
    interval = pendingMapped.interval;
    productId = pendingMapped.productId;
  }
  const status = statusFromApple({ transaction, notificationType, subtype });
  return {
    status,
    interval,
    tier,
    productId,
    pendingProductId: pendingMapped && pendingMapped.productId !== mapped.productId ? pendingMapped.productId : null,
    currentPeriodEnd: msToIso(transaction && transaction.expiresDate),
    cancelAtPeriodEnd: status === "active" ? !autoRenew : false,
    originalTransactionId: String(
      (transaction && (transaction.originalTransactionId || transaction.transactionId)) || ""
    ),
    transactionId: transaction && transaction.transactionId ? String(transaction.transactionId) : null,
    appAccountToken: transaction && transaction.appAccountToken ? String(transaction.appAccountToken) : null,
    bundleId: transaction && transaction.bundleId ? String(transaction.bundleId) : bundleIdForProduct(product),
    environment: transaction && transaction.environment ? String(transaction.environment) : appleEnvironmentName(),
  };
}

function findUserForApple({ auth, transaction, username }) {
  if (username) {
    const byName = auth.getUserRecord(username);
    if (byName) return byName;
  }
  const token = transaction && transaction.appAccountToken;
  if (token) {
    const name = auth.findUsernameByAppAccountToken(token);
    if (name) return auth.getUserRecord(name);
  }
  const original = transaction && (transaction.originalTransactionId || transaction.transactionId);
  if (original) {
    const name = auth.findUsernameByAppleOriginalTransactionId(original);
    if (name) return auth.getUserRecord(name);
  }
  return null;
}

function applyAppleToUser(user, snapshot) {
  ensureAppAccountToken(user);
  if (snapshot.appAccountToken && user.appAccountToken && snapshot.appAccountToken !== user.appAccountToken) {
    const err = new Error("This Apple purchase is linked to a different profile.");
    err.code = "APPLE_ACCOUNT_MISMATCH";
    throw err;
  }
  applyProviderSnapshot(user, "apple", snapshot);
  return user;
}

async function verifyAndApplyPurchase({
  auth,
  username,
  signedTransaction,
  product,
  allowRestore = false,
}) {
  const user = auth.getUserRecord(username);
  if (!user) {
    const err = new Error("Sign in to verify this purchase.");
    err.code = "AUTH_REQUIRED";
    throw err;
  }
  ensureAppAccountToken(user);
  const transaction = await verifySignedTransaction(signedTransaction, product);
  const bundleProduct = productFromBundleId(transaction.bundleId) || normalizeBillingProduct(product);
  if (bundleProduct !== normalizeBillingProduct(product)) {
    const err = new Error("That Apple purchase belongs to the other app.");
    err.code = "APPLE_PRODUCT_MISMATCH";
    throw err;
  }
  if (!allowRestore) assertCanPurchase(user, "apple");
  else {
    try {
      assertCanPurchase(user, "apple");
    } catch (err) {
      if (err.code === "DOUBLE_BILLING") throw err;
    }
  }
  const snapshot = snapshotFromApple({ transaction, product });
  applyAppleToUser(user, snapshot);
  auth.updateBilling(user.username, require("./billing-providers").billingPersistPatch(user));
  return { user: auth.getUser(user.username), snapshot, transaction };
}

async function restorePurchases({ auth, username, signedTransactions, product }) {
  const list = Array.isArray(signedTransactions) ? signedTransactions : [];
  if (!list.length) {
    const err = new Error("No App Store transactions to restore.");
    err.code = "APPLE_TRANSACTION_REQUIRED";
    throw err;
  }
  let last = null;
  for (const signed of list) {
    last = await verifyAndApplyPurchase({
      auth,
      username,
      signedTransaction: signed,
      product,
      allowRestore: true,
    });
  }
  return last;
}

async function handleNotification({ auth, signedPayload, product }) {
  const decoded = await verifyNotificationPayload(signedPayload, product);
  const transaction = decoded.transaction;
  if (!transaction) {
    return { received: true, ignored: true, type: decoded.notification && decoded.notification.notificationType };
  }
  const bundleProduct =
    productFromBundleId(transaction.bundleId) ||
    productFromBundleId(decoded.notification && decoded.notification.data && decoded.notification.data.bundleId) ||
    normalizeBillingProduct(product);
  if (bundleProduct !== normalizeBillingProduct(product)) {
    return { received: true, ignored: true, reason: "bundle" };
  }
  const user = findUserForApple({ auth, transaction });
  if (!user) {
    return { received: true, unmatched: true };
  }
  hydrateProviders(user);
  const snapshot = snapshotFromApple({
    transaction,
    renewal: decoded.renewal,
    notificationType: decoded.notification && decoded.notification.notificationType,
    subtype: decoded.notification && decoded.notification.subtype,
    product,
  });
  applyAppleToUser(user, snapshot);
  auth.updateBilling(user.username, require("./billing-providers").billingPersistPatch(user));
  return {
    received: true,
    type: decoded.notification && decoded.notification.notificationType,
    username: user.username,
  };
}

function catalogPayload(product) {
  const { catalogForProduct } = require("./iap-products");
  return catalogForProduct(product, "apple");
}

module.exports = {
  appleConfigured,
  appleEnvironmentName,
  setAppleVerifierForTests,
  verifySignedTransaction,
  verifyNotificationPayload,
  snapshotFromApple,
  verifyAndApplyPurchase,
  restorePurchases,
  handleNotification,
  catalogPayload,
  findUserForApple,
  applyAppleToUser,
  normalizeCheckoutPlan,
};
