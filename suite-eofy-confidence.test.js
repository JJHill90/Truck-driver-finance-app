/**
 * Suite Pro / Pro+ EOFY Confidence & Substantiation Check.
 * Read-only FY audit: $300 receipts, mixed GST, duplicates, ABN anomalies.
 */
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const auth = require("./lib/auth");
const suite = require("./lib/suite");
const {
  buildEofyConfidenceCheck,
  gstLooksFullRate,
  RECEIPT_THRESHOLD,
} = require("./lib/suite/eofy-confidence");

const strongPass = "RoadSafe!99x";
const suiteJs = fs.readFileSync(path.join(__dirname, "public/suite.js"), "utf8");
const suiteHtml = fs.readFileSync(path.join(__dirname, "public/suite/index.html"), "utf8");
const hubHtml = fs.readFileSync(path.join(__dirname, "public/index.html"), "utf8");

const VALID_ABN = "51824753556";

function fyRecords(overrides = {}) {
  return {
    profile: { financialYear: "2026-27", entityType: "sole_trader", gstRegistered: true },
    receipts: overrides.receipts || [],
    expenses: overrides.expenses || [],
    income: overrides.income || [],
  };
}

describe("Suite EOFY confidence client hooks", () => {
  it("wires the Suite report panel and keeps Hub HTML free of the check", () => {
    expect(suiteHtml).toMatch(/eofy-confidence-panel/);
    expect(suiteHtml).toMatch(/EOFY Confidence/);
    expect(suiteHtml).toMatch(/eofy-confidence-run/);
    expect(suiteJs).toMatch(/wireEofyConfidence/);
    expect(suiteJs).toMatch(/\/eofy-confidence/);
    expect(suiteJs).toMatch(/data-eofy-jump/);
    expect(suiteJs).toMatch(/paidPlan\(\)/);
    expect(hubHtml).not.toMatch(/eofy-confidence-panel/);
    expect(hubHtml).not.toMatch(/EOFY Confidence/);
    expect(suiteHtml).not.toMatch(/Pre-Lodgement Receipt Audit/);
    expect(suiteHtml).not.toMatch(/hub-eofy-audit/);
  });
});

describe("Suite EOFY confidence audit", () => {
  it("flags claims over $300 with no stored receipt and ignores rows that have one", () => {
    const check = buildEofyConfidenceCheck(
      fyRecords({
        receipts: [{ id: "r1" }],
        expenses: [
          {
            id: "e-missing",
            date: "2026-08-12",
            vendor: "Ironbark Tools",
            amount: 480,
            category: "tools_equipment",
            gstAmount: 43.64,
            vendorAbn: VALID_ABN,
          },
          {
            id: "e-ok",
            date: "2026-08-13",
            vendor: "Ironbark Tools",
            amount: 480,
            category: "tools_equipment",
            gstAmount: 43.64,
            vendorAbn: VALID_ABN,
            receiptId: "r1",
          },
          {
            id: "e-small",
            date: "2026-08-14",
            vendor: "Newsagent",
            amount: 12,
            category: "office_admin",
            gstAmount: 1.09,
            vendorAbn: VALID_ABN,
          },
        ],
      }),
      { financialYear: "2026-27", gstRegistered: true },
      "2026-27"
    );
    expect(RECEIPT_THRESHOLD).toBe(300);
    expect(check.readOnly).toBe(true);
    expect(check.missingReceipts.map((row) => row.entryId)).toEqual(["e-missing"]);
    expect(check.missingReceipts[0].action).toBe("attach");
  });

  it("highlights mixed-GST supermarket rows and GST that is neither 0 nor 1/11th", () => {
    expect(gstLooksFullRate(110, 10)).toBe(true);
    expect(gstLooksFullRate(110, 4)).toBe(false);
    const check = buildEofyConfidenceCheck(
      fyRecords({
        expenses: [
          {
            id: "woolies",
            date: "2026-09-01",
            vendor: "Woolworths",
            amount: 86.4,
            category: "groceries_travel",
            gstAmount: 3.2,
            vendorAbn: VALID_ABN,
            receiptId: "r-w",
          },
          {
            id: "office",
            date: "2026-09-02",
            vendor: "Officeworks",
            amount: 55,
            category: "office_admin",
            gstAmount: 5,
            vendorAbn: VALID_ABN,
            receiptId: "r-o",
          },
          {
            id: "clean",
            date: "2026-09-03",
            vendor: "Bunnings",
            amount: 110,
            category: "tools_equipment",
            gstAmount: 10,
            vendorAbn: VALID_ABN,
            receiptId: "r-b",
          },
        ],
        receipts: [{ id: "r-w" }, { id: "r-o" }, { id: "r-b" }],
      }),
      { financialYear: "2026-27" },
      "2026-27"
    );
    const ids = check.mixedGst.map((row) => row.entryId).sort();
    expect(ids).toEqual(["office", "woolies"]);
    expect(check.mixedGst.find((row) => row.entryId === "woolies").detail).toMatch(/1\/11|GST-free|taxable/i);
  });

  it("flags duplicate same-day amounts and ABN / GST anomalies", () => {
    const check = buildEofyConfidenceCheck(
      fyRecords({
        expenses: [
          {
            id: "d1",
            date: "2026-10-04",
            vendor: "City Parking",
            amount: 22,
            category: "parking_tolls",
            gstAmount: 2,
            vendorAbn: VALID_ABN,
            receiptId: "r-d",
          },
          {
            id: "d2",
            date: "2026-10-04",
            vendor: "City Parking",
            amount: 22,
            category: "parking_tolls",
            gstAmount: 2,
            vendorAbn: VALID_ABN,
            receiptId: "r-d2",
          },
          {
            id: "bad-abn",
            date: "2026-10-05",
            vendor: "Copy Shop",
            amount: 90,
            category: "office_admin",
            gstAmount: 8.18,
            vendorAbn: "12345678901",
            receiptId: "r-c",
          },
          {
            id: "no-abn",
            date: "2026-10-06",
            vendor: "Cafe",
            amount: 95,
            category: "meals_travel",
            gstAmount: 8.64,
            receiptId: "r-cafe",
          },
        ],
        receipts: [{ id: "r-d" }, { id: "r-d2" }, { id: "r-c" }, { id: "r-cafe" }],
      }),
      { financialYear: "2026-27", gstRegistered: true },
      "2026-27"
    );
    expect(check.duplicates.length).toBeGreaterThan(0);
    expect(check.duplicates[0].entryId).toBe("d1");
    expect(check.abnAnomalies.some((row) => row.entryId === "bad-abn")).toBe(true);
    expect(check.abnAnomalies.some((row) => row.entryId === "no-abn")).toBe(true);
    expect(check.readiness.score).toBeLessThan(100);
    expect(check.actions.length).toBeGreaterThan(0);
    expect(check.actions[0].entryId).toBeTruthy();
  });

  it("does not mutate the source ledger and ignores other financial years", () => {
    const records = fyRecords({
      expenses: [
        {
          id: "old",
          date: "2025-08-12",
          vendor: "Old Tools",
          amount: 900,
          category: "tools_equipment",
          gstAmount: 10,
        },
        {
          id: "now",
          date: "2026-08-12",
          vendor: "Clean Co",
          amount: 110,
          category: "tools_equipment",
          gstAmount: 10,
          vendorAbn: VALID_ABN,
          receiptId: "r-now",
        },
      ],
      receipts: [{ id: "r-now" }],
    });
    const before = JSON.stringify(records);
    const check = buildEofyConfidenceCheck(records, records.profile, "2026-27");
    expect(JSON.stringify(records)).toBe(before);
    expect(check.counts.expenses).toBe(1);
    expect(check.missingReceipts).toEqual([]);
    expect(check.readiness.score).toBe(100);
  });
});

describe("Suite EOFY confidence HTTP gates", () => {
  let server;
  let tmp;
  let port;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "suite-eofy-"));
    auth.setDataDirForTests(tmp);
    suite.setDataDirForTests(tmp);
    fs.mkdirSync(path.join(tmp, "users"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "receipts"), { recursive: true });
    auth.ensureAdminBootstrap();
    const { app } = require("./server");
    server = await new Promise((resolve) => {
      const s = http.createServer(app);
      s.listen(0, "127.0.0.1", () => resolve(s));
    });
    port = server.address().port;
  });

  afterAll(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    auth.setDataDirForTests(null);
    suite.setDataDirForTests(null);
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  });

  async function send(method, urlPath, { token, body } = {}) {
    const headers = { Accept: "application/json" };
    if (token) headers.Cookie = `haulage_sid=${token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  }

  function suiteUser(prefix, grant) {
    const name = `${prefix}_${Date.now().toString(36)}`;
    auth.registerUser(name, strongPass, {}, `${name}@example.test`);
    if (grant === "pro_plus") auth.setPlanGrant(name, "pro_plus", { by: "test" });
    if (grant === "pro") {
      auth.updateBilling(name, {
        plan: "pro",
        subscriptionStatus: "active",
        subscriptionTier: "pro",
        currentPeriodEnd: "2027-12-31T00:00:00.000Z",
      });
    }
    return { name, token: auth.createSession(name) };
  }

  it("hides the check from Free and Hub, and serves Pro and Pro+", async () => {
    const free = suiteUser("free");
    const denied = await send("GET", "/api/suite/eofy-confidence?financialYear=2026-27", {
      token: free.token,
    });
    expect(denied.status).toBe(402);
    expect(denied.data.code).toBe("PRO_REQUIRED");

    const hubPro = suiteUser("hub", "pro");
    const hubDenied = await send("GET", "/api/haulage/eofy-confidence?financialYear=2026-27", {
      token: hubPro.token,
    });
    expect(hubDenied.status).toBe(404);

    const pro = suiteUser("pro", "pro");
    const created = await send("POST", "/api/suite/expenses", {
      token: pro.token,
      body: {
        date: "2026-08-12",
        vendor: "Ironbark Tools",
        amount: 480,
        gstAmount: 43.64,
        category: "tools_equipment",
        workUsePercent: 100,
        vendorAbn: VALID_ABN,
      },
    });
    expect(created.status).toBe(200);
    const before = await send("GET", "/api/suite/records", { token: pro.token });
    const check = await send("GET", "/api/suite/eofy-confidence?financialYear=2026-27", {
      token: pro.token,
    });
    expect(check.status).toBe(200);
    expect(check.data.readOnly).toBe(true);
    expect(check.data.missingReceipts.length).toBeGreaterThan(0);
    expect(check.data.readiness.score).toBeLessThan(100);
    const after = await send("GET", "/api/suite/records", { token: pro.token });
    expect(after.data.expenses).toEqual(before.data.expenses);

    const plus = suiteUser("plus", "pro_plus");
    const plusCheck = await send("GET", "/api/suite/eofy-confidence?financialYear=2026-27", {
      token: plus.token,
    });
    expect(plusCheck.status).toBe(200);
    expect(plusCheck.data.product).toBe("suite");
  });
});
