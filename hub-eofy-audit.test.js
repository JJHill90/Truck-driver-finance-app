/**
 * GoTaxation Hub Pro EOFY pre-lodgement receipt audit.
 * Read-only analysis of saved FY expenses vs receipt metadata.
 */
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const auth = require("./lib/auth");
const {
  buildHubEofyAudit,
  CLAIM_RECEIPT_THRESHOLD,
} = require("./lib/hub-eofy-audit");

const enhSrc = fs.readFileSync(path.join(__dirname, "public/enhancements.js"), "utf8");
const hubHtml = fs.readFileSync(path.join(__dirname, "public/index.html"), "utf8");
const suiteHtml = fs.readFileSync(path.join(__dirname, "public/suite/index.html"), "utf8");
const suiteJs = fs.readFileSync(path.join(__dirname, "public/suite.js"), "utf8");

function sampleRecords(overrides = {}) {
  return {
    profile: { financialYear: "2026-27", name: "Alex Driver" },
    expenses: [],
    income: [],
    receipts: [],
    ...overrides,
  };
}

describe("Hub EOFY receipt audit — analysis", () => {
  it("flags claims over $300 that have no stored receipt image", () => {
    const records = sampleRecords({
      expenses: [
        {
          id: "e-big",
          date: "2026-08-12",
          vendor: "Pilot Supplies",
          amount: 349.5,
          category: "tools_equipment",
          noReceipt: true,
        },
        {
          id: "e-small",
          date: "2026-08-13",
          vendor: "Roadhouse",
          amount: 28.4,
          category: "meals",
          noReceipt: true,
        },
      ],
    });
    const before = JSON.stringify(records);
    const audit = buildHubEofyAudit(records, { financialYear: "2026-27" });
    expect(JSON.stringify(records)).toBe(before);
    expect(audit.readOnly).toBe(true);
    expect(CLAIM_RECEIPT_THRESHOLD).toBe(300);
    const big = audit.rows.find((row) => row.id === "e-big");
    const small = audit.rows.find((row) => row.id === "e-small");
    expect(big.flags.some((flag) => flag.code === "missing_receipt")).toBe(true);
    expect(small.flags.some((flag) => flag.code === "missing_receipt")).toBe(false);
    expect(audit.overall.missingReceiptOver300).toBe(1);
    expect(audit.overall.label).toBe("Items to review");
  });

  it("does not flag a $300+ claim that still has a stored receipt image", () => {
    const records = sampleRecords({
      expenses: [
        {
          id: "e-ok",
          date: "2026-09-01",
          vendor: "Repco",
          amount: 420,
          gstAmount: 38.18,
          category: "tools_equipment",
          receiptId: "r-ok",
        },
      ],
      receipts: [
        {
          id: "r-ok",
          imagePath: "receipts/r-ok.jpg",
          linkedExpenseId: "e-ok",
          ocrResult: {
            amount: 420,
            gstAmount: 38.18,
            date: "2026-09-01",
            suggestedCategory: "tools_equipment",
          },
        },
      ],
    });
    const audit = buildHubEofyAudit(records, { financialYear: "2026-27" });
    expect(audit.rows[0].hasReceiptImage).toBe(true);
    expect(audit.rows[0].flags).toEqual([]);
    expect(audit.overall.status).toBe("ready");
    expect(audit.overall.label).toBe("Ready for accountant pack");
    expect(audit.overall.score).toBe(100);
  });

  it("flags scan mismatches for total, GST, date and category", () => {
    const records = sampleRecords({
      expenses: [
        {
          id: "e-mis",
          date: "2026-10-02",
          vendor: "BP Archerfield",
          amount: 90,
          gstAmount: 4,
          category: "meals",
          receiptId: "r-mis",
        },
      ],
      receipts: [
        {
          id: "r-mis",
          imagePath: "receipts/r-mis.jpg",
          filename: "01.10.26 AUD$86.40.jpg",
          linkedExpenseId: "e-mis",
          ocrResult: {
            amount: 86.4,
            gstAmount: 7.85,
            date: "2026-10-01",
            suggestedCategory: "fuel",
          },
        },
      ],
    });
    const audit = buildHubEofyAudit(records, { financialYear: "2026-27" });
    const codes = audit.rows[0].flags.map((flag) => flag.code).sort();
    expect(codes).toEqual(["mismatch_amount", "mismatch_category", "mismatch_date", "mismatch_gst"]);
    expect(audit.overall.mismatches).toBe(1);
    expect(audit.rows[0].score).toBeLessThan(50);
  });

  it("flags possible duplicate expenses with the same date, total and vendor", () => {
    const records = sampleRecords({
      expenses: [
        {
          id: "e-a",
          date: "2026-11-04",
          vendor: "7-Eleven Store 2145",
          description: "Snacks",
          amount: 18.5,
          category: "meals",
          receiptId: "r-a",
        },
        {
          id: "e-b",
          date: "2026-11-04",
          vendor: "7-Eleven",
          description: "Snacks run",
          amount: 18.5,
          category: "meals",
          receiptId: "r-b",
        },
        {
          id: "e-c",
          date: "2026-11-05",
          vendor: "7-Eleven",
          amount: 18.5,
          category: "meals",
        },
      ],
      receipts: [
        { id: "r-a", imagePath: "receipts/a.jpg", linkedExpenseId: "e-a" },
        { id: "r-b", imagePath: "receipts/b.jpg", linkedExpenseId: "e-b" },
      ],
    });
    const audit = buildHubEofyAudit(records, { financialYear: "2026-27" });
    const a = audit.rows.find((row) => row.id === "e-a");
    const b = audit.rows.find((row) => row.id === "e-b");
    const c = audit.rows.find((row) => row.id === "e-c");
    expect(a.flags.some((flag) => flag.code === "duplicate")).toBe(true);
    expect(b.flags.some((flag) => flag.code === "duplicate")).toBe(true);
    expect(c.flags.some((flag) => flag.code === "duplicate")).toBe(false);
    expect(audit.overall.duplicates).toBe(2);
  });

  it("passes a diesel row with valid litres and on-road use with 0 Fuel Tax Credit flags", () => {
    const records = sampleRecords({
      expenses: [
        {
          id: "diesel-ok",
          date: "2026-11-01",
          vendor: "Outback Truckstop Roma",
          description: "Diesel",
          amount: 836,
          gstAmount: 76,
          category: "fuel",
          fuelType: "diesel",
          dieselLitres: 400,
          fuelTaxCreditUse: "on_road",
          receiptId: "r-diesel",
        },
      ],
      receipts: [
        {
          id: "r-diesel",
          imagePath: "receipts/diesel.jpg",
          linkedExpenseId: "diesel-ok",
          ocrResult: {
            amount: 836,
            gstAmount: 76,
            date: "2026-11-01",
            suggestedCategory: "fuel",
            fuelType: "diesel",
            dieselLitres: 400,
          },
        },
      ],
    });
    const audit = buildHubEofyAudit(records, { financialYear: "2026-27" });
    expect(audit.rows[0].sevenDFuel).toBe(true);
    expect(audit.rows[0].flags.filter((flag) => String(flag.code).startsWith("ftc_"))).toEqual([]);
    expect(audit.overall.fuelTaxCreditFlags).toBe(0);
    expect(audit.fuelTaxCreditCheck.flaggedCount).toBe(0);
    expect(audit.fuelTaxCreditCheck.ready).toBe(true);
    expect(audit.overall.status).toBe("ready");
    expect(audit.overall.score).toBe(100);
  });

  it("flags a diesel row missing litres or missing road-use and lowers readiness", () => {
    const records = sampleRecords({
      expenses: [
        {
          id: "diesel-no-litres",
          date: "2026-11-02",
          vendor: "BP Archerfield",
          description: "Diesel",
          amount: 210,
          category: "fuel",
          fuelType: "diesel",
          dieselLitres: 0,
          fuelTaxCreditUse: "on_road",
          receiptId: "r-nl",
        },
        {
          id: "diesel-no-use",
          date: "2026-11-03",
          vendor: "United Crestmead",
          description: "Diesel",
          amount: 418,
          category: "fuel",
          fuelType: "diesel",
          dieselLitres: 200,
          receiptId: "r-nu",
        },
      ],
      receipts: [
        { id: "r-nl", imagePath: "receipts/nl.jpg", linkedExpenseId: "diesel-no-litres" },
        { id: "r-nu", imagePath: "receipts/nu.jpg", linkedExpenseId: "diesel-no-use" },
      ],
    });
    const audit = buildHubEofyAudit(records, { financialYear: "2026-27" });
    const noLitres = audit.rows.find((row) => row.id === "diesel-no-litres");
    const noUse = audit.rows.find((row) => row.id === "diesel-no-use");
    expect(noLitres.flags.some((flag) => flag.code === "ftc_missing_litres")).toBe(true);
    expect(noLitres.flags.find((flag) => flag.code === "ftc_missing_litres").message).toMatch(/BAS Box 7D|litres/i);
    expect(noUse.flags.some((flag) => flag.code === "ftc_missing_road_use")).toBe(true);
    expect(noUse.flags.find((flag) => flag.code === "ftc_missing_road_use").message).toMatch(/road-use|on_road|BAS 7D/i);
    expect(audit.overall.fuelTaxCreditFlags).toBe(2);
    expect(audit.fuelTaxCreditCheck.flagged.map((row) => row.id).sort()).toEqual([
      "diesel-no-litres",
      "diesel-no-use",
    ]);
    expect(audit.overall.score).toBeLessThan(100);
    expect(audit.overall.status).toBe("review");
    expect(audit.overall.label).toBe("Items to review");
  });

  it("does not falsely flag non-diesel or non-fuel expense rows", () => {
    const records = sampleRecords({
      expenses: [
        {
          id: "meals",
          date: "2026-11-04",
          vendor: "Roadhouse",
          amount: 28.4,
          category: "meals",
          receiptId: "r-meals",
        },
        {
          id: "tools",
          date: "2026-11-05",
          vendor: "Repco",
          amount: 86,
          category: "tools_equipment",
          receiptId: "r-tools",
        },
        {
          id: "unleaded",
          date: "2026-11-06",
          vendor: "7-Eleven Store 2145",
          description: "Unleaded 95",
          amount: 72.1,
          category: "fuel",
          fuelType: "unleaded",
          receiptId: "r-ulp",
        },
      ],
      receipts: [
        { id: "r-meals", imagePath: "receipts/meals.jpg", linkedExpenseId: "meals" },
        { id: "r-tools", imagePath: "receipts/tools.jpg", linkedExpenseId: "tools" },
        { id: "r-ulp", imagePath: "receipts/ulp.jpg", linkedExpenseId: "unleaded" },
      ],
    });
    const audit = buildHubEofyAudit(records, { financialYear: "2026-27" });
    for (const row of audit.rows) {
      expect(row.flags.some((flag) => String(flag.code).startsWith("ftc_"))).toBe(false);
      expect(row.sevenDFuel).toBe(false);
    }
    expect(audit.overall.fuelTaxCreditFlags).toBe(0);
    expect(audit.fuelTaxCreditCheck.flaggedCount).toBe(0);
    expect(audit.overall.score).toBe(100);
    expect(audit.overall.status).toBe("ready");
  });

  it("ignores other financial years and soft-deleted rows", () => {
    const records = sampleRecords({
      expenses: [
        { id: "old", date: "2026-06-30", vendor: "Last FY", amount: 500, category: "tools_equipment" },
        {
          id: "gone",
          date: "2026-08-01",
          vendor: "Deleted",
          amount: 500,
          category: "tools_equipment",
          deletedAt: "2026-08-02T00:00:00.000Z",
        },
        {
          id: "live",
          date: "2026-08-03",
          vendor: "This FY",
          amount: 40,
          category: "meals",
          receiptId: "r-live",
        },
      ],
      receipts: [{ id: "r-live", imagePath: "receipts/live.jpg", linkedExpenseId: "live" }],
    });
    const audit = buildHubEofyAudit(records, { financialYear: "2026-27" });
    expect(audit.rows.map((row) => row.id)).toEqual(["live"]);
    expect(audit.overall.status).toBe("ready");
  });
});

describe("Hub EOFY receipt audit — Hub UI wiring", () => {
  it("adds a Hub-only Pro panel and keeps Suite / camera unchanged", () => {
    expect(enhSrc).toMatch(/haulageHubEofyReceiptAudit/);
    expect(enhSrc).toMatch(/Pre-Lodgement Receipt Audit/);
    expect(enhSrc).toMatch(/Fuel Tax Credit \(BAS 7D\) Check/);
    expect(enhSrc).toMatch(/Fuel Tax Credit Quarter-Close Check/);
    expect(enhSrc).toMatch(/fuelTaxCreditCheck/);
    expect(enhSrc).toMatch(/fuelTaxCreditQuarterClose/);
    expect(enhSrc).toMatch(/hub-eofy-audit-quarter/);
    expect(enhSrc).toMatch(/Other financial-year receipt flags/);
    expect(enhSrc).toMatch(/\/eofy-audit/);
    expect(enhSrc).toMatch(/data-audit-jump/);
    expect(enhSrc).toMatch(/haulage-ledger-week-expense/);
    expect(enhSrc).toMatch(/if \(isSuite\(\)\) return/);
    expect(enhSrc).toMatch(/syncPlanUi/);
    expect(enhSrc).toMatch(/entitlementsReady/);
    expect(enhSrc).toMatch(/Checking plan/);
    expect(enhSrc).toMatch(/height: \{ ideal: 1080 \}/);
    expect(hubHtml).toMatch(/id="view-report"/);
    expect(hubHtml).not.toMatch(/hub-eofy-audit/);
    expect(suiteHtml).not.toMatch(/Pre-Lodgement Receipt Audit/);
    expect(suiteJs).not.toMatch(/eofy-audit/);
    expect(suiteJs).not.toMatch(/Pre-Lodgement Receipt Audit/);
  });
});

describe("Hub EOFY receipt audit — HTTP gate", () => {
  let server;
  let tmp;
  let port;
  const strongPass = "RoadSafe!99x";

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hub-eofy-audit-"));
    auth.setDataDirForTests(tmp);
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

  it("requires login and Pro on Hub, stays read-only, and 404s on Suite", async () => {
    const guest = await send("GET", "/api/haulage/eofy-audit?financialYear=2026-27");
    expect(guest.status).toBe(401);

    const freeName = `free_${Date.now().toString(36)}`;
    auth.registerUser(freeName, strongPass, {}, `${freeName}@example.test`);
    const freeToken = auth.createSession(freeName);
    const created = await send("POST", "/api/haulage/expenses", {
      token: freeToken,
      body: {
        date: "2026-12-10",
        vendor: "Audit Tools",
        amount: 360,
        category: "tools_equipment",
        noReceipt: true,
      },
    });
    expect(created.status).toBe(200);
    const freeAudit = await send("GET", "/api/haulage/eofy-audit?financialYear=2026-27", {
      token: freeToken,
    });
    expect(freeAudit.status).toBe(402);
    expect(freeAudit.data.code).toBe("PRO_REQUIRED");
    expect(freeAudit.data.feature).toBe("eofy_audit");

    auth.setPlanGrant(freeName, "pro_plus", { by: "test" });
    const before = await send("GET", "/api/haulage/records", { token: freeToken });
    const paid = await send("GET", "/api/haulage/eofy-audit?financialYear=2026-27", {
      token: freeToken,
    });
    expect(paid.status).toBe(200);
    expect(paid.data.readOnly).toBe(true);
    expect(paid.data.overall.missingReceiptOver300).toBeGreaterThanOrEqual(1);
    expect(paid.data.flagged.some((row) => row.vendor === "Audit Tools")).toBe(true);
    const after = await send("GET", "/api/haulage/records", { token: freeToken });
    expect(after.data.expenses).toEqual(before.data.expenses);

    const suite = await send("GET", "/api/suite/eofy-audit?financialYear=2026-27", {
      token: freeToken,
    });
    expect(suite.status).toBe(404);
  });
});
