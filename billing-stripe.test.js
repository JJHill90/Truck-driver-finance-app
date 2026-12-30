const {
  applySubscriptionToUser,
  configuredPriceId,
  ensurePriceId,
  isStripePriceId,
  resolveCheckoutPlan,
} = require("./lib/billing-stripe");

describe("applySubscriptionToUser", () => {
  it("stores cancel_at_period_end so Pro benefits can continue until period end", () => {
    const user = { username: "dave", plan: "free" };
    applySubscriptionToUser(user, {
      id: "sub_123",
      status: "active",
      cancel_at_period_end: true,
      current_period_end: Math.floor(new Date("2027-09-15T00:00:00Z").getTime() / 1000),
      customer: "cus_abc",
      items: { data: [{ price: { recurring: { interval: "month" } } }] },
    });
    expect(user.plan).toBe("pro");
    expect(user.subscriptionStatus).toBe("active");
    expect(user.cancelAtPeriodEnd).toBe(true);
    expect(user.stripeSubscriptionId).toBe("sub_123");
    expect(user.stripeCustomerId).toBe("cus_abc");
    expect(user.subscriptionInterval).toBe("month");
    expect(user.currentPeriodEnd).toBe("2027-09-15T00:00:00.000Z");
  });

  it("clears cancelAtPeriodEnd when Stripe resumes renewal", () => {
    const user = {
      username: "dave",
      plan: "pro",
      cancelAtPeriodEnd: true,
      stripeSubscriptionId: "sub_123",
    };
    applySubscriptionToUser(user, {
      id: "sub_123",
      status: "active",
      cancel_at_period_end: false,
      current_period_end: Math.floor(new Date("2027-10-15T00:00:00Z").getTime() / 1000),
    });
    expect(user.cancelAtPeriodEnd).toBe(false);
  });

  it("uses Suite Stripe price ids and never the Driver Hub $5 prices", () => {
    const prev = {
      STRIPE_PRICE_ID: process.env.STRIPE_PRICE_ID,
      STRIPE_PRICE_ID_YEARLY: process.env.STRIPE_PRICE_ID_YEARLY,
      STRIPE_PRICE_ID_SUITE: process.env.STRIPE_PRICE_ID_SUITE,
      STRIPE_PRICE_ID_SUITE_YEARLY: process.env.STRIPE_PRICE_ID_SUITE_YEARLY,
    };
    process.env.STRIPE_PRICE_ID = "price_hub_month";
    process.env.STRIPE_PRICE_ID_YEARLY = "price_hub_year";
    process.env.STRIPE_PRICE_ID_SUITE = "price_suite_month";
    process.env.STRIPE_PRICE_ID_SUITE_YEARLY = "price_suite_year";
    try {
      expect(configuredPriceId("haulage", "month")).toBe("price_hub_month");
      expect(configuredPriceId("haulage", "year")).toBe("price_hub_year");
      expect(configuredPriceId("suite", "month")).toBe("price_suite_month");
      expect(configuredPriceId("suite", "year")).toBe("price_suite_year");
      delete process.env.STRIPE_PRICE_ID_SUITE;
      expect(configuredPriceId("suite", "month")).toBe("");
    } finally {
      for (const [key, value] of Object.entries(prev)) {
        if (value == null) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("rejects a Product id (prod_) pasted into STRIPE_PRICE_ID_SUITE", async () => {
    const prev = process.env.STRIPE_PRICE_ID_SUITE;
    process.env.STRIPE_PRICE_ID_SUITE = "prod_VPIfphkpGLPC63";
    try {
      expect(isStripePriceId("prod_VPIfphkpGLPC63")).toBe(false);
      expect(configuredPriceId("suite", "month")).toBe("");
      await expect(ensurePriceId({}, "month", "suite", "pro")).rejects.toMatchObject({
        code: "STRIPE_PRICE_INVALID",
        message: expect.stringMatching(/prod_VPIfphkpGLPC63[\s\S]*price_/),
      });
    } finally {
      if (prev == null) delete process.env.STRIPE_PRICE_ID_SUITE;
      else process.env.STRIPE_PRICE_ID_SUITE = prev;
    }
  });

  it("rejects a product name pasted into STRIPE_PRICE_ID_SUITE_YEARLY", async () => {
    expect(isStripePriceId("price_1ABC123xyz")).toBe(true);
    expect(isStripePriceId("Suite Pro yearly Price id ($110 AUD)")).toBe(false);
    const prev = process.env.STRIPE_PRICE_ID_SUITE_YEARLY;
    process.env.STRIPE_PRICE_ID_SUITE_YEARLY = "Suite Pro yearly Price id ($110 AUD)";
    try {
      expect(configuredPriceId("suite", "year")).toBe("");
      await expect(ensurePriceId({}, "year", "suite", "pro")).rejects.toMatchObject({
        code: "STRIPE_PRICE_INVALID",
        message: expect.stringMatching(/STRIPE_PRICE_ID_SUITE_YEARLY[\s\S]*price_/),
      });
    } finally {
      if (prev == null) delete process.env.STRIPE_PRICE_ID_SUITE_YEARLY;
      else process.env.STRIPE_PRICE_ID_SUITE_YEARLY = prev;
    }
  });

  it("starts Suite Pro+ checkout from Free without an existing Pro subscription", () => {
    expect(resolveCheckoutPlan("suite", "pro_plus")).toBe("pro_plus");
    expect(resolveCheckoutPlan("suite", "plus")).toBe("pro_plus");
    expect(resolveCheckoutPlan("suite", "pro")).toBe("pro");
    expect(resolveCheckoutPlan("haulage", "pro_plus")).toBe("pro_plus");
    expect(resolveCheckoutPlan("haulage", "plus")).toBe("pro_plus");
  });

  it("reads Hub Pro+ Stripe price ids from env without using Suite prices", () => {
    const prev = {
      STRIPE_PRICE_ID_PLUS: process.env.STRIPE_PRICE_ID_PLUS,
      STRIPE_PRICE_ID_PLUS_YEARLY: process.env.STRIPE_PRICE_ID_PLUS_YEARLY,
      STRIPE_PRICE_ID_SUITE_PLUS: process.env.STRIPE_PRICE_ID_SUITE_PLUS,
    };
    process.env.STRIPE_PRICE_ID_PLUS = "price_hub_plus_month";
    process.env.STRIPE_PRICE_ID_PLUS_YEARLY = "price_hub_plus_year";
    process.env.STRIPE_PRICE_ID_SUITE_PLUS = "price_suite_plus_month";
    try {
      expect(configuredPriceId("haulage", "month", "pro_plus")).toBe("price_hub_plus_month");
      expect(configuredPriceId("haulage", "year", "pro_plus")).toBe("price_hub_plus_year");
      expect(configuredPriceId("suite", "month", "pro_plus")).toBe("price_suite_plus_month");
    } finally {
      for (const [key, value] of Object.entries(prev)) {
        if (value == null) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});
