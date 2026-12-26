/**
 * 24 Dec 2026 Suite audit: ledger refresh, income PDF focus, garbled
 * breakdown lines, Pro+ depreciation export, and paid $0 GST badge.
 */
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const auth = require("./lib/auth");
const suite = require("./lib/suite");
const { analyzeScan, filterSuiteBreakdown, isLowConfidenceBreakdownLabel } = require("./lib/suite/breakdown");
const { buildGstSupplierBadge } = require("./lib/suite/gst-supplier-badge");
const {
  buildDepreciationSchedule,
  buildDepreciationScheduleCsv,
} = require("./lib/suite/depreciation-schedule");

const strongPass = "RoadSafe!99x";
const suiteJs = fs.readFileSync(path.join(__dirname, "public/suite.js"), "utf8");
const suiteHtml = fs.readFileSync(path.join(__dirname, "public/suite/index.html"), "utf8");
const enhSrc = fs.readFileSync(path.join(__dirname, "public/enhancements.js"), "utf8");

const HAND_OCR = {
  vendor: "Mick's Mobile Welding",
  amount: 250,
  gstAmount: 22.73,
  date: "2026-11-08",
  rawText: `DOCKET - CASH SALE
Micks Mobile Welding
Job crack repair, bullbar bracket
Date: 8 Nov 2026
ABIL 66 920 334 455
Folbovr 2 Pro O $490 $/90.00
My wine / data %70.00
TOTAL $250.00
HIT included %2.2.73
Paid cash
Signed: Mick`,
  lineItems: [],
};

describe("Suite 24 Dec client hooks", () => {
  it("refreshes Suite ledgers, focuses Income after a PDF upload, and wires paid exports", () => {
    expect(suiteJs).toMatch(/refreshSuiteLedgerSurfaces/);
    expect(suiteJs).toMatch(/dropLinkedReceipts/);
    expect(suiteJs).toMatch(/focusIncomeTab/);
    expect(suiteJs).toMatch(/revealIncomeApproveCard/);
    expect(suiteJs).toMatch(/wrapExpenseInvoiceToIncome/);
    expect(suiteJs).toMatch(/revealSavedExpensePeriod/);
    expect(suiteJs).toMatch(/uploadIncomeFile/);
    expect(suiteJs).toMatch(/suite-gst-badge/);
    expect(suiteJs).toMatch(/depreciation-schedule/);
    expect(suiteHtml).toMatch(/suite\.js\?v=285/);
    expect(enhSrc).toMatch(/suiteLivePeriodDeductible/);
    expect(enhSrc).toMatch(/gstSupplierBadge/);
  });
});

describe("Suite garbled breakdown filter", () => {
  it("drops handwritten OCR fragments and keeps GST and the total", () => {
    expect(isLowConfidenceBreakdownLabel("Folbovr 2 Pro O $490 $/")).toBe(true);
    expect(isLowConfidenceBreakdownLabel("oO HIT nebuded %.2")).toBe(true);
    expect(isLowConfidenceBreakdownLabel("Labour 2 hrs")).toBe(false);
    const filtered = filterSuiteBreakdown([
      { type: "line", label: "Folbovr 2 Pro O $490 $/", amount: 90 },
      { type: "line", label: "Labour 2 hrs", amount: 180 },
      { type: "gst", label: "GST", amount: 22.73 },
      { type: "total", label: "Total", amount: 250 },
    ]);
    expect(filtered.map((row) => row.label)).toEqual(["Labour 2 hrs", "GST", "Total"]);
    const analyzed = analyzeScan(HAND_OCR, "expense", { entityType: "sole_trader" });
    const labels = (analyzed.componentBreakdown || []).map((row) => row.label).join(" | ");
    expect(labels).not.toMatch(/Folbovr|wine \/ data|nebuded|HIT included/i);
    expect(labels).toMatch(/GST/);
    expect(labels).toMatch(/Total|Grand total/i);
    const merged = analyzeScan(
      {
        ...HAND_OCR,
        lineItems: [
          { description: "Labour", amount: 90 },
          { description: "Mig wire / discs", amount: 70 },
        ],
      },
      "expense",
      { entityType: "sole_trader" }
    );
    const mergedLabels = (merged.componentBreakdown || []).map((row) => row.label).join(" | ");
    expect(mergedLabels).toMatch(/Labour/);
    expect(mergedLabels).toMatch(/Mig wire/);
  });
});

describe("Suite $0 GST supplier badge", () => {
  it("confirms an unregistered supplier from ABR, with a receipt fallback", () => {
    expect(
      buildGstSupplierBadge({
        gstAmount: 0,
        vendorAbn: "51824753556",
        abr: { gstRegistered: false, name: "Riverbank Handyman" },
      }).label
    ).toBe("Not registered for GST");
    expect(
      buildGstSupplierBadge({
        gstAmount: 0,
        gstRegistered: false,
        rawText: "Not registered for GST\nNo GST has been charged",
      }).source
    ).toBe("receipt");
    expect(buildGstSupplierBadge({ gstAmount: 12.5, abr: { gstRegistered: true } })).toBeNull();
    expect(buildGstSupplierBadge({ gstAmount: 0 }).source).toBe("fallback");
  });
});

describe("Suite depreciation schedule", () => {
  it("builds a multi-year prime-cost schedule for an employee tool over $300", () => {
    const schedule = buildDepreciationSchedule(
      {
        expenses: [
          {
            id: "tool-1",
            date: "2026-08-12",
            vendor: "Ironbark Tools",
            description: "Socket set",
            category: "tools_equipment",
            amount: 480,
            workUsePercent: 100,
          },
        ],
        income: [],
      },
      { entityType: "employee", financialYear: "2026-27" },
      "2026-27"
    );
    expect(schedule.assetCount).toBe(1);
    expect(schedule.assets[0].lifeYears).toBe(4);
    expect(schedule.assets[0].years).toHaveLength(4);
    expect(schedule.assets[0].years[0].declineInValue).toBeCloseTo(120, 2);
    expect(schedule.assets[0].years[3].closingValue).toBeCloseTo(0, 2);
    const csv = buildDepreciationScheduleCsv(schedule);
    expect(csv).toMatch(/Decline in value/);
    expect(csv).toMatch(/Socket set/);
    expect(csv).toMatch(/2026-27/);
    expect(csv).toMatch(/2029-30/);
  });
});

describe("Suite 24 Dec HTTP gates", () => {
  let server;
  let tmp;
  let port;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "suite-dec24-"));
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
    const buf = Buffer.from(await res.arrayBuffer());
    let data = {};
    try {
      data = JSON.parse(buf.toString("utf8"));
    } catch {
      data = { raw: buf };
    }
    return { status: res.status, data, headers: res.headers, buf };
  }

  function suiteUser(prefix, grant) {
    const name = `${prefix}_${Date.now().toString(36)}`;
    auth.registerUser(name, strongPass, {}, `${name}@example.test`);
    if (grant) auth.setPlanGrant(name, grant, { by: "test" });
    return { name, token: auth.createSession(name) };
  }

  it("keeps Suite summary and photos in step after approve-equivalent save and delete", async () => {
    const { token } = suiteUser("led");
    const expense = await send("POST", "/api/suite/expenses", {
      token,
      body: { date: "2026-12-22", vendor: "Officeworks", amount: 16.5, category: "office_admin" },
    });
    expect(expense.status).toBe(200);
    const summary = await send("GET", "/api/suite/summary?financialYear=2026-27", { token });
    expect(Number(summary.data.expenses && summary.data.expenses.grossTotal)).toBeGreaterThan(0);

    const income = await send("POST", "/api/suite/income", {
      token,
      body: {
        date: "2026-12-22",
        payer: "Suite Client",
        entity: "Suite Client",
        amount: 220,
        netPay: 220,
        type: "business_income",
      },
    });
    expect(income.status).toBe(200);

    const delExpense = await send("DELETE", `/api/suite/expenses/${expense.data.entry.id}`, { token });
    const delIncome = await send("DELETE", `/api/suite/income/${income.data.entry.id}`, { token });
    expect(delExpense.status).toBe(200);
    expect(delIncome.status).toBe(200);
    const after = await send("GET", "/api/suite/records", { token });
    expect(after.data.expenses || []).toEqual([]);
    expect(after.data.income || []).toEqual([]);
    const emptySummary = await send("GET", "/api/suite/summary?financialYear=2026-27", { token });
    expect(Number(emptySummary.data.expenses && emptySummary.data.expenses.deductibleTotal) || 0).toBe(0);
  });

  it("hides the depreciation export from Free and Hub, and serves CSV to Suite Pro+", async () => {
    const free = suiteUser("free");
    const denied = await send("GET", "/api/suite/depreciation-schedule.csv", { token: free.token });
    expect(denied.status).toBe(402);

    const hub = suiteUser("hub", "pro_plus");
    const hubDenied = await send("GET", "/api/haulage/depreciation-schedule.csv", { token: hub.token });
    expect(hubDenied.status).toBe(404);

    const plus = suiteUser("plus", "pro_plus");
    const created = await send("POST", "/api/suite/expenses", {
      token: plus.token,
      body: {
        date: "2026-08-12",
        vendor: "Ironbark Tools",
        description: "Socket set",
        amount: 480,
        category: "tools_equipment",
        workUsePercent: 100,
      },
    });
    expect(created.status).toBe(200);
    const csv = await send("GET", "/api/suite/depreciation-schedule.csv?financialYear=2026-27", {
      token: plus.token,
    });
    expect(csv.status).toBe(200);
    expect(String(csv.headers.get("content-type") || "")).toMatch(/csv/);
    expect(csv.buf.toString("utf8")).toMatch(/Socket set|Ironbark/);
  });
});

const samples = "/cursor/stores/bot/tier3c-samples";
const handwritten = path.join(samples, "22_handwritten_docket.png");

(fs.existsSync(handwritten) ? describe : describe.skip)("Suite handwritten docket scan", () => {
  let server;
  let tmp;
  let port;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "suite-hand-"));
    auth.setDataDirForTests(tmp);
    suite.setDataDirForTests(tmp);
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

  it("keeps the $250 total and drops garbled breakdown lines", async () => {
    const name = `hand_${Date.now().toString(36)}`;
    auth.registerUser(name, strongPass, {}, `${name}@example.test`);
    const token = auth.createSession(name);
    const buf = fs.readFileSync(handwritten);
    const form = new FormData();
    form.append("file", new Blob([buf], { type: "image/png" }), "22_handwritten_docket.png");
    form.append("mimeType", "image/png");
    form.append("filename", "22_handwritten_docket.png");
    form.append("purpose", "expense");
    form.append("forceDuplicate", "true");
    const res = await fetch(`http://127.0.0.1:${port}/api/suite/receipts/scan`, {
      method: "POST",
      headers: { Cookie: `haulage_sid=${token}`, Accept: "application/json" },
      body: form,
    });
    const data = await res.json();
    expect(res.status, JSON.stringify(data).slice(0, 400)).toBe(200);
    const o = data.ocrResult || {};
    expect(Number(o.amount)).toBe(250);
    expect(Number(o.gstAmount ?? o.gst)).toBeCloseTo(22.73, 2);
    const labels = (data.componentBreakdown || []).map((row) => row.label).join(" | ");
    expect(labels).not.toMatch(/Folbovr|wine \/ data|nebuded|HIT included/i);
  }, 90000);
});
