/**
 * 31 Dec 2026 Suite audit: BAS G10 threshold, qty × rate lines, credit-note
 * display, income banner refresh, Finish approval labels, Photo flash,
 * blank unread scans, and Pro+ Instant Asset Sorter.
 */
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const auth = require("./lib/auth");
const suite = require("./lib/suite");
const { capitalSplitForPurchase } = require("./lib/suite/capital-split");
const { polishSuiteExpenseScan } = require("./lib/suite/scan-polish");
const { buildGstSupplierBadge } = require("./lib/suite/gst-supplier-badge");
const { buildBasPack } = require("./lib/suite/bas-pack");
const { inspectExpense, applyLineOverride, buildInstantAssetSort } = require("./lib/suite/instant-asset-sorter");

const strongPass = "RoadSafe!99x";
const suiteJs = fs.readFileSync(path.join(__dirname, "public/suite.js"), "utf8");
const suiteHtml = fs.readFileSync(path.join(__dirname, "public/suite/index.html"), "utf8");
const hubHtml = fs.readFileSync(path.join(__dirname, "public/index.html"), "utf8");

const HARDWARE = {
  id: "redgum",
  date: "2026-11-11",
  vendor: "Redgum Hardware",
  amount: 220,
  gstAmount: 20,
  category: "tools_equipment",
  workUsePercent: 100,
  lineItems: [
    { description: "drill bits (set)", amount: 33 },
    { description: "Adjustable wrench", amount: 55 },
    { description: "Safety boots", amount: 132 },
  ],
};

describe("Suite 31 Dec scan and BAS repairs", () => {
  it("keeps under-$300 hardware lines in G11 and leaves the $467.50 tools buy in G10", () => {
    expect(capitalSplitForPurchase(HARDWARE)).toEqual({ capital: 0, nonCapital: 220 });
    expect(capitalSplitForPurchase({ amount: 467.5, category: "tools_equipment", capital: true })).toEqual({
      capital: 467.5,
      nonCapital: 0,
    });
    const pack = buildBasPack(
      {
        expenses: [
          HARDWARE,
          { id: "tools", date: "2026-11-12", amount: 467.5, gstAmount: 42.5, category: "tools_equipment", capital: true },
        ],
        income: [],
      },
      { financialYear: "2026-27", gstRegistered: true, entityType: "sole_trader" },
      { financialYear: "2026-27", quarter: "q2", product: "suite" }
    );
    expect(pack.boxes.find((box) => box.atoBox === "G10").amount).toBe(467.5);
    expect(pack.boxes.find((box) => box.atoBox === "G11").amount).toBe(220);
  });

  it("reads Labour 2 hrs @ $90 as $180 and keeps the qty × rate description", () => {
    const ocr = polishSuiteExpenseScan({
      rawText: "Mick's Mobile Welding\nLabour 2 hrs @ $90\nMig wire / discs 70.00\nTotal 250.00",
      amount: 250,
      gstAmount: 22.73,
      lineItems: [
        { description: "Labour", amount: 90 },
        { description: "Mig wire / discs", amount: 70 },
      ],
    });
    expect(ocr.lineItems[0]).toMatchObject({ description: "Labour 2 hrs @ $90", amount: 180 });
    expect(ocr.lineItems[1].amount).toBe(70);
  });

  it("signs credit-note lines negative and drops the extra credit-total row", () => {
    const ocr = polishSuiteExpenseScan({
      creditNote: true,
      documentKind: "credit_note",
      amount: -121,
      gstAmount: -11,
      gstRegistered: true,
      rawText: "CREDIT NOTE\nRETURN A4 paper + ink $121.00 CR\nCredit total $121.00\nGST $11.00",
      lineItems: [{ description: "RETURN A4 paper ink $121.00 CR", amount: 121 }],
      componentBreakdown: [
        { type: "line", label: "RETURN A4 paper ink $121.00 CR", amount: 121 },
        { type: "line", label: "Credit total", amount: 121 },
        { type: "gst", label: "GST", amount: -11 },
        { type: "total", label: "Total", amount: -121 },
      ],
    });
    expect(ocr.lineItems).toEqual([{ description: "RETURN A4 paper ink", amount: -121 }]);
    expect(ocr.componentBreakdown.some((row) => /credit total/i.test(row.label))).toBe(false);
    expect(ocr.componentBreakdown.find((row) => row.type === "line").amount).toBe(-121);
    expect(buildGstSupplierBadge(ocr)).toBeNull();
  });

  it("marks a blank unread scan so the placeholder category is not treated as read", () => {
    const ocr = polishSuiteExpenseScan({
      vendor: "",
      amount: null,
      date: null,
      suggestedCategory: "other_work",
      lowConfidence: true,
      rawText: "",
    });
    expect(ocr.blankScan).toBe(true);
    expect(ocr.suggestedCategoryPlaceholder).toBe(true);
    expect(ocr.notes).toMatch(/could not be read clearly/i);
  });

  it("classifies Instant Asset Sorter lines by threshold, write-off and decline in value", () => {
    const employee = inspectExpense(HARDWARE, { entityType: "employee", financialYear: "2026-27" }, "2026-27");
    expect(employee.lines.every((line) => line.treatment === "expense_now")).toBe(true);
    expect(employee.lines[2].reason).toBe("per_item_threshold");

    const over = inspectExpense(
      { id: "tools", date: "2026-11-12", vendor: "Bunnings", amount: 467.5, category: "tools_equipment" },
      { entityType: "employee", financialYear: "2026-27" },
      "2026-27"
    );
    expect(over.lines[0].treatment).toBe("depreciate");
    expect(over.lines[0].reason).toBe("decline_in_value");

    const business = inspectExpense(HARDWARE, { entityType: "sole_trader", financialYear: "2026-27" }, "2026-27");
    expect(business.lines[0].reason).toBe("instant_asset_write_off");

    const entry = { ...HARDWARE };
    applyLineOverride(entry, { key: "Safety boots", index: 2, treatment: "depreciate" });
    const overridden = inspectExpense(entry, { entityType: "employee", financialYear: "2026-27" }, "2026-27");
    expect(overridden.lines[2].treatment).toBe("depreciate");
    expect(overridden.lines[2].reason).toBe("override");
    expect(entry.capital).not.toBe(true);
    expect(capitalSplitForPurchase(entry)).toEqual({ capital: 132, nonCapital: 88 });
  });
});

describe("Suite 31 Dec client guards", () => {
  it("wires banner refresh, friendly categories, Photo, blank scan and the sorter", () => {
    expect(suiteJs).toMatch(/refreshSuiteAlerts/);
    expect(suiteJs).toMatch(/Work travel \(flights, fares, taxis\)/);
    expect(suiteJs).toMatch(/Phone & internet \(work portion\)/);
    expect(suiteJs).toMatch(/receiptMissing/);
    expect(suiteJs).toMatch(/suite-blank-scan/);
    expect(suiteJs).toMatch(/Instant Asset Sorter/);
    expect(suiteJs).toMatch(/paintSuiteCreditNoteLines/);
    expect(suiteHtml).toMatch(/suite\.js\?v=309/);
    expect(hubHtml).not.toMatch(/Instant Asset Sorter/);
    expect(hubHtml).not.toMatch(/suite-instant-asset-panel/);
  });

  it("maps Finish approval short ids to the friendly Suite labels", () => {
    expect(suiteJs).toMatch(/travel_general: "Work travel \(flights, fares, taxis\)"/);
    expect(suiteJs).toMatch(/meals: "Meals while travelling for work"/);
    expect(suiteJs).toMatch(/phone_internet: "Phone & internet \(work portion\)"/);
  });
});

describe("Suite 31 Dec HTTP", () => {
  let server;
  let tmp;
  let port;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "suite-dec31-"));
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
    const headers = { Accept: "application/json", "X-Gotax-Product": "suite" };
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

  it("clears the no-income banner after an income invoice is saved", async () => {
    const user = suiteUser("income31");
    const before = await send("GET", "/api/suite/alerts", { token: user.token });
    expect((before.data.alerts || []).some((row) => /No income recorded/i.test(row.message))).toBe(true);
    const saved = await send("POST", "/api/suite/income", {
      token: user.token,
      body: {
        date: "2026-12-12",
        type: "business_income",
        amount: 220,
        entity: "Client Co",
        gstAmount: 20,
      },
    });
    expect(saved.status).toBe(200);
    const after = await send("GET", "/api/suite/alerts", { token: user.token });
    expect((after.data.alerts || []).some((row) => /No income recorded/i.test(row.message))).toBe(false);
  });

  it("gates Instant Asset Sorter to Pro+ and stores a one-tap override", async () => {
    const free = suiteUser("freeasset");
    const denied = await send("GET", "/api/suite/instant-asset-sort?financialYear=2026-27", { token: free.token });
    expect(denied.status).toBe(402);

    const pro = suiteUser("proasset", "pro");
    const proDenied = await send("GET", "/api/suite/instant-asset-sort?financialYear=2026-27", { token: pro.token });
    expect(proDenied.status).toBe(402);

    const plus = suiteUser("plusasset", "pro_plus");
    const created = await send("POST", "/api/suite/expenses", {
      token: plus.token,
      body: {
        date: "2026-11-11",
        vendor: "Redgum Hardware",
        amount: 220,
        gstAmount: 20,
        category: "tools_equipment",
        workUsePercent: 100,
        lineItems: HARDWARE.lineItems,
      },
    });
    expect(created.status).toBe(200);
    const listed = await send("GET", "/api/suite/instant-asset-sort?financialYear=2026-27", { token: plus.token });
    expect(listed.status).toBe(200);
    expect((listed.data.findings || []).length).toBeGreaterThan(0);
    expect(listed.data.findings[0].lines.every((line) => line.treatment === "expense_now")).toBe(true);

    const overridden = await send("POST", `/api/suite/instant-asset-sort/${created.data.entry.id}`, {
      token: plus.token,
      body: { key: "Safety boots", index: 2, treatment: "depreciate" },
    });
    expect(overridden.status).toBe(200);
    expect(overridden.data.finding.lines[2].treatment).toBe("depreciate");
    expect(buildInstantAssetSort({ expenses: [created.data.entry], income: [], receipts: [] }, { entityType: "employee" }, "2026-27").findings.length).toBe(1);
  });
});
