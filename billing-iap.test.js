const {
  appleProductList,
  googleProductList,
  lookupAppleProduct,
  lookupGoogleProduct,
  catalogForProduct,
} = require("./lib/iap-products");
const billingProviders = require("./lib/billing-providers");
const billingApple = require("./lib/billing-apple");
const billingGoogle = require("./lib/billing-google");
const { applySubscriptionToUser } = require("./lib/billing-stripe");
const { isPro, isProPlus } = require("./lib/entitlements");

function memoryAuth(seed) {
  const users = { ...seed };
  return {
    getUserRecord(username) {
      return users[username] || null;
    },
    getUser(username) {
      return users[username] || null;
    },
    updateBilling(username, patch) {
      users[username] = { ...(users[username] || { username }), ...patch };
      return users[username];
    },
    findUsernameByAppAccountToken(token) {
      return Object.values(users).find((u) => u.appAccountToken === token)?.username || null;
    },
    findUsernameByAppleOriginalTransactionId(id) {
      return (
        Object.values(users).find(
          (u) =>
            u.appleOriginalTransactionId === id ||
            (u.billingProviders &&
              u.billingProviders.apple &&
              u.billingProviders.apple.originalTransactionId === id)
        )?.username || null
      );
    },
    findUsernameByGooglePurchaseToken(token) {
      return (
        Object.values(users).find(
          (u) =>
            u.googlePurchaseToken === token ||
            (u.billingProviders &&
              u.billingProviders.google &&
              u.billingProviders.google.purchaseToken === token)
        )?.username || null
      );
    },
    _users: users,
  };
}

describe("IAP product map", () => {
  it("keeps Hub and Suite product IDs apart and uses the confirmed Apple IDs", () => {
    const hubApple = appleProductList("haulage").map((row) => row.productId);
    const suiteApple = appleProductList("suite").map((row) => row.productId);
    expect(hubApple).toEqual([
      "com.gotaxation.godriverhub.premium.monthly",
      "com.gotaxation.godriverhub.premium.yearly",
      "com.gotaxation.godriverhub.premium.proplus.monthly",
      "com.gotaxation.godriverhub.premium.proplus.yearly",
    ]);
    expect(suiteApple).toEqual([
      "com.gotaxation.suite.premium.pro.monthly",
      "com.gotaxation.suite.premium.pro.yearly",
      "com.gotaxation.suite.premium.proplus.monthly",
      "com.gotaxation.suite.premium.proplus.yearly",
    ]);
    expect(hubApple.join(" ")).not.toMatch(/suite/);
    expect(suiteApple.join(" ")).not.toMatch(/godriverhub/);
    expect(lookupAppleProduct("com.gotaxation.suite.premium.proplus.yearly", "suite").tier).toBe("pro_plus");
    expect(lookupAppleProduct("com.gotaxation.godriverhub.premium.proplus.monthly", "haulage").tier).toBe("pro_plus");
    expect(lookupAppleProduct("com.gotaxation.godriverhub.premium.proplus.yearly", "haulage").tier).toBe("pro_plus");
    expect(lookupAppleProduct("com.gotaxation.godriverhub.premium.monthly", "suite")).toBeNull();
    expect(googleProductList("haulage")[0].productId).toBe("godriverhub_premium");
    expect(lookupGoogleProduct("godriverhub_pro_plus", "monthly", "haulage").tier).toBe("pro_plus");
    expect(lookupGoogleProduct("godriverhub_pro_plus", "yearly", "haulage").tier).toBe("pro_plus");
    expect(lookupGoogleProduct("suite_pro_plus", "yearly", "suite").tier).toBe("pro_plus");
    expect(catalogForProduct("haulage").google.some((row) => row.productId === "suite_pro")).toBe(false);
    expect(catalogForProduct("suite").apple.some((row) => /godriverhub/.test(row.productId))).toBe(false);
  });
});

describe("entitlement merge and double-billing guard", () => {
  it("keeps Pro from Apple when a Stripe webhook cancels Stripe", () => {
    const user = {
      username: "dave",
      plan: "pro",
      billingProvider: "apple",
      billingProviders: {
        stripe: {
          status: "active",
          interval: "month",
          tier: "pro",
          currentPeriodEnd: "2027-01-30T00:00:00.000Z",
          stripeSubscriptionId: "sub_123",
        },
        apple: {
          status: "active",
          interval: "year",
          tier: "pro",
          currentPeriodEnd: "2027-12-30T00:00:00.000Z",
          originalTransactionId: "1001",
        },
        google: null,
      },
    };
    applySubscriptionToUser(user, {
      id: "sub_123",
      status: "canceled",
      cancel_at_period_end: false,
      current_period_end: Math.floor(Date.now() / 1000) - 10,
    });
    expect(user.billingProviders.stripe.status).toBe("canceled");
    expect(user.plan).toBe("pro");
    expect(user.billingProvider).toBe("apple");
    expect(isPro(user)).toBe(true);
  });

  it("does not offer a second provider while another subscription is active", () => {
    const user = {
      username: "dave",
      billingProviders: {
        stripe: {
          status: "active",
          tier: "pro",
          currentPeriodEnd: "2027-01-30T00:00:00.000Z",
        },
        apple: null,
        google: null,
      },
    };
    expect(() => billingProviders.assertCanPurchase(user, "apple")).toThrow(/stripe subscription/);
    expect(() => billingProviders.assertCanPurchase(user, "google")).toThrow(/stripe subscription/);
    expect(billingProviders.assertCanPurchase(user, "stripe")).toBe(true);
  });

  it("lets Suite Pro+ win over Pro when both snapshots exist", () => {
    const user = { username: "pat", billingProviders: { stripe: null, apple: null, google: null } };
    billingProviders.applyProviderSnapshot(user, "apple", {
      status: "active",
      tier: "pro",
      interval: "month",
      currentPeriodEnd: "2027-02-01T00:00:00.000Z",
    });
    billingProviders.applyProviderSnapshot(user, "google", {
      status: "canceled",
      tier: "pro_plus",
      interval: "year",
      currentPeriodEnd: "2026-01-01T00:00:00.000Z",
    });
    expect(user.subscriptionTier).toBe("pro");
    billingProviders.applyProviderSnapshot(user, "apple", {
      status: "active",
      tier: "pro_plus",
      interval: "year",
      currentPeriodEnd: "2027-12-01T00:00:00.000Z",
    });
    expect(isProPlus(user)).toBe(true);
    expect(user.billingProvider).toBe("apple");
  });
});

describe("Apple verify and notifications", () => {
  afterEach(() => {
    billingApple.setAppleVerifierForTests(null);
  });

  it("verifies a signed Hub transaction and writes the shared profile fields", async () => {
    const token = "11111111-1111-4111-8111-111111111111";
    const auth = memoryAuth({
      dave: { username: "dave", plan: "free", appAccountToken: token },
    });
    billingApple.setAppleVerifierForTests({
      async verifyAndDecodeTransaction() {
        return {
          productId: "com.gotaxation.godriverhub.premium.yearly",
          bundleId: "com.gotaxation.godriverhub",
          originalTransactionId: "9001",
          transactionId: "9002",
          expiresDate: Date.parse("2027-12-30T00:00:00.000Z"),
          appAccountToken: token,
          environment: "Sandbox",
        };
      },
    });
    const result = await billingApple.verifyAndApplyPurchase({
      auth,
      username: "dave",
      signedTransaction: "jws-hub",
      product: "haulage",
    });
    expect(result.user.plan).toBe("pro");
    expect(result.user.billingProvider).toBe("apple");
    expect(result.user.subscriptionInterval).toBe("year");
    expect(result.user.appleOriginalTransactionId).toBe("9001");
    expect(result.snapshot.tier).toBe("pro");
  });

  it("maps a Hub Pro+ Apple product to pro_plus", async () => {
    const token = "11111111-1111-4111-8111-111111111111";
    const auth = memoryAuth({
      dave: { username: "dave", plan: "free", appAccountToken: token },
    });
    billingApple.setAppleVerifierForTests({
      async verifyAndDecodeTransaction() {
        return {
          productId: "com.gotaxation.godriverhub.premium.proplus.monthly",
          bundleId: "com.gotaxation.godriverhub",
          originalTransactionId: "9101",
          expiresDate: Date.parse("2027-02-01T00:00:00.000Z"),
          appAccountToken: token,
        };
      },
    });
    const result = await billingApple.verifyAndApplyPurchase({
      auth,
      username: "dave",
      signedTransaction: "jws-hub-plus",
      product: "haulage",
    });
    expect(result.user.subscriptionTier).toBe("pro_plus");
    expect(result.snapshot.tier).toBe("pro_plus");
  });

  it("maps a Suite Pro+ Apple product and ignores a Hub product on Suite", async () => {
    const auth = memoryAuth({
      kim: { username: "kim", plan: "free", appAccountToken: "22222222-2222-4222-8222-222222222222" },
    });
    billingApple.setAppleVerifierForTests({
      async verifyAndDecodeTransaction() {
        return {
          productId: "com.gotaxation.suite.premium.proplus.monthly",
          bundleId: "com.gotaxation.suite",
          originalTransactionId: "8001",
          expiresDate: Date.parse("2027-02-01T00:00:00.000Z"),
          appAccountToken: "22222222-2222-4222-8222-222222222222",
        };
      },
    });
    const result = await billingApple.verifyAndApplyPurchase({
      auth,
      username: "kim",
      signedTransaction: "jws-suite",
      product: "suite",
    });
    expect(result.user.subscriptionTier).toBe("pro_plus");
    const other = memoryAuth({
      lee: { username: "lee", plan: "free", appAccountToken: "44444444-4444-4444-8444-444444444444" },
    });
    billingApple.setAppleVerifierForTests({
      async verifyAndDecodeTransaction() {
        return {
          productId: "com.gotaxation.godriverhub.premium.monthly",
          bundleId: "com.gotaxation.suite",
          originalTransactionId: "8002",
          expiresDate: Date.now() + 86400000,
        };
      },
    });
    await expect(
      billingApple.verifyAndApplyPurchase({
        auth: other,
        username: "lee",
        signedTransaction: "jws-wrong",
        product: "suite",
      })
    ).rejects.toMatchObject({ code: "APPLE_PRODUCT_MISMATCH" });
  });

  it("applies Apple expiry without wiping an active Stripe entitlement", async () => {
    const auth = memoryAuth({
      dave: {
        username: "dave",
        plan: "pro",
        appAccountToken: "11111111-1111-4111-8111-111111111111",
        billingProvider: "stripe",
        stripeSubscriptionId: "sub_live",
        billingProviders: {
          stripe: {
            status: "active",
            tier: "pro",
            interval: "month",
            currentPeriodEnd: "2027-06-01T00:00:00.000Z",
            stripeSubscriptionId: "sub_live",
          },
          apple: {
            status: "active",
            tier: "pro",
            interval: "year",
            currentPeriodEnd: "2027-12-01T00:00:00.000Z",
            originalTransactionId: "9001",
          },
          google: null,
        },
      },
    });
    billingApple.setAppleVerifierForTests({
      async verifyAndDecodeNotification() {
        return {
          notificationType: "EXPIRED",
          data: { signedTransactionInfo: "tx", bundleId: "com.gotaxation.godriverhub" },
        };
      },
      async verifyAndDecodeTransaction() {
        return {
          productId: "com.gotaxation.godriverhub.premium.yearly",
          bundleId: "com.gotaxation.godriverhub",
          originalTransactionId: "9001",
          expiresDate: Date.parse("2026-01-01T00:00:00.000Z"),
          appAccountToken: "11111111-1111-4111-8111-111111111111",
        };
      },
    });
    const result = await billingApple.handleNotification({
      auth,
      signedPayload: "note",
      product: "haulage",
    });
    expect(result.username).toBe("dave");
    expect(auth.getUserRecord("dave").plan).toBe("pro");
    expect(auth.getUserRecord("dave").billingProvider).toBe("stripe");
  });
});

describe("Google Play verify and notifications", () => {
  afterEach(() => {
    billingGoogle.setGoogleClientForTests(null);
    billingGoogle.setGooglePushVerifierForTests(null);
  });

  it("validates a Play token, acknowledges it, and stores googlePurchaseToken", async () => {
    const calls = [];
    billingGoogle.setGoogleClientForTests({
      async fetch(url) {
        calls.push(url);
        if (String(url).includes("subscriptionsv2")) {
          return {
            subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
            acknowledgementState: "ACKNOWLEDGEMENT_STATE_PENDING",
            lineItems: [
              {
                productId: "godriverhub_premium",
                expiryTime: "2027-12-30T00:00:00.000Z",
                offerDetails: { basePlanId: "yearly" },
                autoRenewingPlan: { autoRenewEnabled: true },
              },
            ],
            externalAccountIdentifiers: {
              obfuscatedExternalAccountId: "11111111-1111-4111-8111-111111111111",
            },
          };
        }
        return {};
      },
    });
    const auth = memoryAuth({
      dave: {
        username: "dave",
        plan: "free",
        appAccountToken: "11111111-1111-4111-8111-111111111111",
      },
    });
    const result = await billingGoogle.verifyAndApplyPurchase({
      auth,
      username: "dave",
      purchaseToken: "play-token",
      productId: "godriverhub_premium",
      product: "haulage",
    });
    expect(result.user.plan).toBe("pro");
    expect(result.user.billingProvider).toBe("google");
    expect(result.user.googlePurchaseToken).toBe("play-token");
    expect(result.user.subscriptionInterval).toBe("year");
    expect(calls.some((url) => String(url).includes(":acknowledge"))).toBe(true);
  });

  it("maps Suite Pro+ Play products and handles expiry notifications", async () => {
    billingGoogle.setGooglePushVerifierForTests(async () => ({ aud: "test" }));
    billingGoogle.setGoogleClientForTests({
      async fetch(url) {
        if (String(url).includes("subscriptionsv2")) {
          return {
            subscriptionState: "SUBSCRIPTION_STATE_EXPIRED",
            acknowledgementState: "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED",
            lineItems: [
              {
                productId: "suite_pro_plus",
                expiryTime: "2026-01-01T00:00:00.000Z",
                offerDetails: { basePlanId: "monthly" },
              },
            ],
            externalAccountIdentifiers: {
              obfuscatedExternalAccountId: "33333333-3333-4333-8333-333333333333",
            },
          };
        }
        return {};
      },
    });
    const auth = memoryAuth({
      kim: {
        username: "kim",
        plan: "pro",
        subscriptionStatus: "active",
        subscriptionTier: "pro_plus",
        appAccountToken: "33333333-3333-4333-8333-333333333333",
        googlePurchaseToken: "suite-token",
        billingProvider: "google",
        billingProviders: {
          stripe: null,
          apple: null,
          google: {
            status: "active",
            tier: "pro_plus",
            interval: "month",
            currentPeriodEnd: "2027-01-01T00:00:00.000Z",
            purchaseToken: "suite-token",
            productId: "suite_pro_plus",
          },
        },
      },
    });
    const body = {
      message: {
        data: Buffer.from(
          JSON.stringify({
            packageName: "com.gotaxation.suite",
            subscriptionNotification: {
              notificationType: 13,
              purchaseToken: "suite-token",
              subscriptionId: "suite_pro_plus",
            },
          })
        ).toString("base64"),
      },
    };
    const result = await billingGoogle.handleNotification({
      auth,
      req: { headers: { authorization: "Bearer test" }, body },
      product: "suite",
    });
    expect(result.username).toBe("kim");
    expect(auth.getUserRecord("kim").plan).toBe("free");
  });
});
