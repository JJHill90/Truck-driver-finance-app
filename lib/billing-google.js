/**
 * Google Play Billing verification + Real-time Developer Notifications.
 *
 * Purchases are checked with purchases.subscriptionsv2.get using a service
 * account. Pub/Sub push JWTs are verified against Google's certs. Tests inject
 * mocks so CI never talks to Google.
 */
const crypto = require("crypto");
const {
  lookupGoogleProduct,
  packageNameForProduct,
  productFromPackageName,
} = require("./iap-products");
const {
  ensureAppAccountToken,
  applyProviderSnapshot,
  assertCanPurchase,
  hydrateProviders,
} = require("./billing-providers");
const { normalizeBillingProduct } = require("./entitlements");

let testClient = null;
let testPushVerifier = null;
let cachedAccessToken = null;

function setGoogleClientForTests(client) {
  testClient = client || null;
}

function setGooglePushVerifierForTests(verifier) {
  testPushVerifier = verifier || null;
}

function parseServiceAccount() {
  const raw = String(process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON || "").trim();
  if (raw) {
    try {
      return JSON.parse(raw);
    } catch {
      const err = new Error("GOOGLE_PLAY_SERVICE_ACCOUNT_JSON is not valid JSON.");
      err.code = "GOOGLE_NOT_CONFIGURED";
      throw err;
    }
  }
  const file = String(process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_FILE || "").trim();
  if (file) {
    const fs = require("fs");
    return JSON.parse(fs.readFileSync(file, "utf8"));
  }
  return null;
}

function googleConfigured() {
  try {
    const account = parseServiceAccount();
    return Boolean(account && account.client_email && account.private_key);
  } catch {
    return false;
  }
}

function base64url(input) {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

async function googleAccessToken() {
  if (testClient && typeof testClient.getAccessToken === "function") {
    return testClient.getAccessToken();
  }
  if (cachedAccessToken && cachedAccessToken.expiresAt > Date.now() + 30000) {
    return cachedAccessToken.token;
  }
  const account = parseServiceAccount();
  if (!account) {
    const err = new Error("Google Play service account is not configured.");
    err.code = "GOOGLE_NOT_CONFIGURED";
    throw err;
  }
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64url(
    JSON.stringify({
      iss: account.client_email,
      scope: "https://www.googleapis.com/auth/androidpublisher",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    })
  );
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(`${header}.${claim}`);
  const signature = signer
    .sign(account.private_key)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
  const assertion = `${header}.${claim}.${signature}`;
  const body = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion,
  });
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    const err = new Error(data.error_description || data.error || "Google auth failed.");
    err.code = "GOOGLE_AUTH_FAILED";
    throw err;
  }
  cachedAccessToken = {
    token: data.access_token,
    expiresAt: Date.now() + Number(data.expires_in || 3600) * 1000,
  };
  return data.access_token;
}

async function playFetch(url, options = {}) {
  if (testClient && typeof testClient.fetch === "function") {
    return testClient.fetch(url, options);
  }
  const token = await googleAccessToken();
  const res = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let json = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    const err = new Error(json.error && json.error.message ? json.error.message : `Play API ${res.status}`);
    err.code = "GOOGLE_PLAY_API";
    err.status = res.status;
    throw err;
  }
  return json;
}

async function getSubscriptionV2({ packageName, purchaseToken }) {
  const pkg = encodeURIComponent(packageName);
  const token = encodeURIComponent(purchaseToken);
  const url = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${pkg}/purchases/subscriptionsv2/tokens/${token}`;
  return playFetch(url);
}

async function acknowledgeSubscription({ packageName, productId, purchaseToken }) {
  const pkg = encodeURIComponent(packageName);
  const sub = encodeURIComponent(productId);
  const token = encodeURIComponent(purchaseToken);
  const url = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${pkg}/purchases/subscriptions/${sub}/tokens/${token}:acknowledge`;
  try {
    await playFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    return { acknowledged: true };
  } catch (err) {
    if (err && /already acknowledged/i.test(String(err.message || ""))) {
      return { acknowledged: true, already: true };
    }
    throw err;
  }
}

function statusFromGoogle(subscription) {
  const state = String((subscription && subscription.subscriptionState) || "").toUpperCase();
  if (state === "SUBSCRIPTION_STATE_ACTIVE") return "active";
  if (state === "SUBSCRIPTION_STATE_IN_GRACE_PERIOD") return "past_due";
  if (state === "SUBSCRIPTION_STATE_CANCELED") {
    const line = firstLineItem(subscription);
    const expiry = line && line.expiryTime ? new Date(line.expiryTime).getTime() : 0;
    return expiry > Date.now() ? "active" : "canceled";
  }
  if (state === "SUBSCRIPTION_STATE_ON_HOLD" || state === "SUBSCRIPTION_STATE_PAUSED") return "on_hold";
  if (state === "SUBSCRIPTION_STATE_PENDING") return "incomplete";
  return "canceled";
}

function firstLineItem(subscription) {
  const items = (subscription && subscription.lineItems) || [];
  return items[0] || null;
}

function snapshotFromGoogle({ subscription, purchaseToken, product, notificationType }) {
  const line = firstLineItem(subscription);
  const productId = (line && (line.productId || (line.offerDetails && line.offerDetails.productId))) || "";
  const basePlanId =
    (line && line.offerDetails && (line.offerDetails.basePlanId || line.offerDetails.basePlanid)) || "";
  const mapped = lookupGoogleProduct(productId, basePlanId, product);
  if (!mapped) {
    const err = new Error("That Google Play product is not sold in this app.");
    err.code = "GOOGLE_PRODUCT_MISMATCH";
    throw err;
  }
  let status = statusFromGoogle(subscription);
  const type = Number(notificationType);
  // 12 = REVOKED, 13 = EXPIRED
  if (type === 12 || type === 13) status = "canceled";
  // 5 = ON_HOLD, 10 = PAUSED
  if (type === 5 || type === 10) status = "on_hold";
  // 6 = IN_GRACE_PERIOD
  if (type === 6) status = "past_due";
  const autoRenew =
    line && line.autoRenewingPlan ? Boolean(line.autoRenewingPlan.autoRenewEnabled) : status === "active";
  const canceledButPaid = String(subscription.subscriptionState || "").includes("CANCELED") && status === "active";
  return {
    status,
    interval: mapped.interval,
    tier: mapped.tier,
    productId: mapped.productId,
    basePlanId: mapped.basePlanId,
    currentPeriodEnd: line && line.expiryTime ? new Date(line.expiryTime).toISOString() : null,
    cancelAtPeriodEnd: canceledButPaid || (status === "active" && !autoRenew),
    purchaseToken: String(purchaseToken || ""),
    obfuscatedExternalAccountId:
      (subscription.externalAccountIdentifiers &&
        subscription.externalAccountIdentifiers.obfuscatedExternalAccountId) ||
      null,
    acknowledgementState: subscription.acknowledgementState || null,
    packageName: packageNameForProduct(product),
  };
}

function findUserForGoogle({ auth, subscription, purchaseToken, username }) {
  if (username) {
    const byName = auth.getUserRecord(username);
    if (byName) return byName;
  }
  const accountId =
    subscription &&
    subscription.externalAccountIdentifiers &&
    subscription.externalAccountIdentifiers.obfuscatedExternalAccountId;
  if (accountId) {
    const name = auth.findUsernameByAppAccountToken(accountId);
    if (name) return auth.getUserRecord(name);
  }
  if (purchaseToken) {
    const name = auth.findUsernameByGooglePurchaseToken(purchaseToken);
    if (name) return auth.getUserRecord(name);
  }
  return null;
}

function applyGoogleToUser(user, snapshot) {
  ensureAppAccountToken(user);
  if (
    snapshot.obfuscatedExternalAccountId &&
    user.appAccountToken &&
    snapshot.obfuscatedExternalAccountId !== user.appAccountToken
  ) {
    const err = new Error("This Google Play purchase is linked to a different profile.");
    err.code = "GOOGLE_ACCOUNT_MISMATCH";
    throw err;
  }
  applyProviderSnapshot(user, "google", snapshot);
  return user;
}

async function verifyAndApplyPurchase({
  auth,
  username,
  purchaseToken,
  productId,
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
  const token = String(purchaseToken || "").trim();
  if (!token) {
    const err = new Error("Missing Google Play purchase token.");
    err.code = "GOOGLE_TOKEN_REQUIRED";
    throw err;
  }
  if (!allowRestore) assertCanPurchase(user, "google");
  const packageName = packageNameForProduct(product);
  const subscription = await getSubscriptionV2({ packageName, purchaseToken: token });
  const snapshot = snapshotFromGoogle({ subscription, purchaseToken: token, product });
  if (productId && snapshot.productId && String(productId) !== snapshot.productId) {
    const err = new Error("Purchase token does not match that Play product.");
    err.code = "GOOGLE_PRODUCT_MISMATCH";
    throw err;
  }
  applyGoogleToUser(user, snapshot);
  const ackState = String(subscription.acknowledgementState || "");
  if (!/ACKNOWLEDGED/i.test(ackState)) {
    await acknowledgeSubscription({
      packageName,
      productId: snapshot.productId,
      purchaseToken: token,
    });
  }
  auth.updateBilling(user.username, require("./billing-providers").billingPersistPatch(user));
  return { user: auth.getUser(user.username), snapshot, subscription };
}

async function restorePurchases({ auth, username, purchases, product }) {
  const list = Array.isArray(purchases) ? purchases : [];
  if (!list.length) {
    const err = new Error("No Google Play purchases to restore.");
    err.code = "GOOGLE_TOKEN_REQUIRED";
    throw err;
  }
  let last = null;
  for (const row of list) {
    last = await verifyAndApplyPurchase({
      auth,
      username,
      purchaseToken: row.purchaseToken || row.token,
      productId: row.productId,
      product,
      allowRestore: true,
    });
  }
  return last;
}

function decodePubSubMessage(body) {
  const message = body && body.message;
  if (!message || !message.data) {
    const err = new Error("Pub/Sub message data is missing.");
    err.code = "GOOGLE_RTDN_INVALID";
    throw err;
  }
  const json = Buffer.from(String(message.data), "base64").toString("utf8");
  return JSON.parse(json);
}

async function verifyPubSubPush(req) {
  if (testPushVerifier) return testPushVerifier(req);
  const audience = String(process.env.GOOGLE_PUBSUB_AUDIENCE || process.env.GOOGLE_PLAY_PUBSUB_AUDIENCE || "").trim();
  const header = String((req && req.headers && (req.headers.authorization || req.headers.Authorization)) || "");
  const token = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  if (!token) {
    const err = new Error("Pub/Sub push is missing a bearer token.");
    err.code = "GOOGLE_RTDN_AUTH";
    throw err;
  }
  const parts = token.split(".");
  if (parts.length !== 3) {
    const err = new Error("Pub/Sub bearer token is not a JWT.");
    err.code = "GOOGLE_RTDN_AUTH";
    throw err;
  }
  const payload = JSON.parse(Buffer.from(parts[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
  if (audience && payload.aud !== audience && !(Array.isArray(payload.aud) && payload.aud.includes(audience))) {
    const err = new Error("Pub/Sub token audience does not match.");
    err.code = "GOOGLE_RTDN_AUTH";
    throw err;
  }
  if (payload.exp && payload.exp * 1000 < Date.now()) {
    const err = new Error("Pub/Sub token has expired.");
    err.code = "GOOGLE_RTDN_AUTH";
    throw err;
  }
  const certsRes = await fetch("https://www.googleapis.com/oauth2/v3/certs");
  const certs = await certsRes.json();
  const headerJson = JSON.parse(Buffer.from(parts[0].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
  const jwk = (certs.keys || []).find((key) => key.kid === headerJson.kid);
  if (!jwk) {
    const err = new Error("Pub/Sub token signing key was not found.");
    err.code = "GOOGLE_RTDN_AUTH";
    throw err;
  }
  const key = crypto.createPublicKey({ key: jwk, format: "jwk" });
  const verifier = crypto.createVerify("RSA-SHA256");
  verifier.update(`${parts[0]}.${parts[1]}`);
  const signature = Buffer.from(parts[2].replace(/-/g, "+").replace(/_/g, "/"), "base64");
  if (!verifier.verify(key, signature)) {
    const err = new Error("Pub/Sub token signature is invalid.");
    err.code = "GOOGLE_RTDN_AUTH";
    throw err;
  }
  return payload;
}

async function handleNotification({ auth, req, product }) {
  await verifyPubSubPush(req);
  const payload = decodePubSubMessage(req.body || {});
  if (payload.testNotification) {
    return { received: true, test: true };
  }
  const packageName = payload.packageName;
  const mappedProduct = productFromPackageName(packageName) || normalizeBillingProduct(product);
  if (mappedProduct !== normalizeBillingProduct(product)) {
    return { received: true, ignored: true, reason: "package" };
  }
  const note = payload.subscriptionNotification || payload.voidedPurchaseNotification;
  if (!note) {
    return { received: true, ignored: true };
  }
  const purchaseToken = note.purchaseToken;
  if (!purchaseToken) return { received: true, ignored: true };
  const subscription = await getSubscriptionV2({
    packageName: packageNameForProduct(product),
    purchaseToken,
  });
  const user = findUserForGoogle({ auth, subscription, purchaseToken });
  if (!user) return { received: true, unmatched: true };
  hydrateProviders(user);
  const snapshot = snapshotFromGoogle({
    subscription,
    purchaseToken,
    product,
    notificationType: note.notificationType,
  });
  applyGoogleToUser(user, snapshot);
  auth.updateBilling(user.username, require("./billing-providers").billingPersistPatch(user));
  return { received: true, username: user.username, notificationType: note.notificationType || null };
}

module.exports = {
  googleConfigured,
  setGoogleClientForTests,
  setGooglePushVerifierForTests,
  getSubscriptionV2,
  acknowledgeSubscription,
  snapshotFromGoogle,
  verifyAndApplyPurchase,
  restorePurchases,
  handleNotification,
  verifyPubSubPush,
  decodePubSubMessage,
  findUserForGoogle,
  applyGoogleToUser,
};
