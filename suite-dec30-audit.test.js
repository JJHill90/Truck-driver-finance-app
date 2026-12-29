/**
 * 30 Dec 2026 Suite audit: dropped scans, silent Approve, unknown GST,
 * mixed-GST EOFY confidence, deductible consistency, inclusive lines,
 * and the Pro Mixed-GST Shop Splitter.
 */
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { JSDOM } = require("jsdom");
const auth = require("./lib/auth");
const suite = require("./lib/suite");
const { keepExGstLineItems } = require("./lib/suite/ex-gst-lines");
const { polishSuiteExpenseScan } = require("./lib/suite/scan-polish");
const { buildGstSupplierBadge } = require("./lib/suite/gst-supplier-badge");
const { buildEofyConfidenceCheck } = require("./lib/suite/eofy-confidence");
const { buildWorkSnapshot } = require("./lib/suite/work-snapshot");
const { alignLedgerSummary } = require("./lib/ledger-figures");
const { splitExpense, inspectScan } = require("./lib/suite/mixed-gst-splitter");
const { buildBasPack } = require("./lib/suite/bas-pack");
const { inspectExpense } = require("./lib/suite/line-gst-reconciler");

const strongPass = "RoadSafe!99x";
const VALID_ABN = "51824753556";
const suiteJs = fs.readFileSync(path.join(__dirname, "public/suite.js"), "utf8");
const suiteHtml = fs.readFileSync(path.join(__dirname, "public/suite/index.html"), "utf8");
const hubHtml = fs.readFileSync(path.join(__dirname, "public/index.html"), "utf8");

const ACCOUNTANT_INVOICE = `TAX INVOICE
Harbour Tax Advisers
ABN 51824753556
Date: 12/12/2026
Professional accounting services 500.00
Subtotal ex GST 500.00
GST 50.00
Total 550.00`;

const TOOLS = `Sydney Tools
Date: 12/12/2026
TAX INVOICE
Socket set 187.00
GST INCLUDED 17.00
TOTAL 187.00`;

const HARTLEY = {
  id: "hartley-1",
  date: "2026-11-02",
  vendor: "Hartley Fresh Market",
  amount: 22.6,
  gstAmount: 1.1,
  category: "other_work",
  workUsePercent: 100,
  receiptId: "r-hartley",
  lineItems: [
    { description: "Milk", amount: 6 },
    { description: "Apples (GST-free)", amount: 4.5, gstFree: true },
    { description: "Yoghurt (GST-free)", amount: 5.5, gstFree: true },
    { description: "Dish soap", amount: 5.5 },
    { description: "Bin bags", amount: 1.1 },
  ],
};

describe("Suite 30 Dec client guards", () => {
  it("wires scan reliability, vendor Approve, gallery All weeks and the splitter", () => {
    expect(suiteJs).toMatch(/wrapSuiteScanReliability/);
    expect(suiteJs).toMatch(/Vendor was not read/);
    expect(suiteJs).toMatch(/paintVendorApproveGate/);
    expect(suiteJs).toMatch(/GST registration unknown/);
    expect(suiteJs).toMatch(/keepSuiteGalleryFilter/);
    expect(suiteJs).toMatch(/Mixed-GST Shop Splitter/);
    expect(suiteJs).toMatch(/Other work-related expense/);
    expect(suiteJs).toMatch(/\$\{amount\.toFixed\(2\)\}/);
    expect(suiteHtml).toMatch(/suite\.js\?v=298/);
    expect(hubHtml).not.toMatch(/suite-mixed-gst-splitter/);
    expect(hubHtml).not.toMatch(/Mixed-GST Shop Splitter/);
  });

  it("shows a vendor message instead of a silent Approve no-op", async () => {
    const dom = new JSDOM(
      `<!doctype html><html><body class="gotax-suite">
        <div id="scan-result">
          <div class="scan-confirm">
            <div class="form-grid scan-confirm-form">
              <input id="scan-confirm-amount" value="22.00" />
            </div>
            <button id="scan-confirm-yes">Yes — approve &amp; save</button>
          </div>
        </div>
        <div id="income-scan-result"></div>
        <div id="expense-list"></div>
        <div id="income-list"></div>
      </body></html>`,
      { url: "http://127.0.0.1:3000/suite/", runScripts: "dangerously", pretendToBeVisual: true }
    );
    const { window } = dom;
    window.__suiteEntitlements = { isPro: true };
    window.fetch = async () => ({ ok: false, json: async () => ({}) });
    window.eval(suiteJs);
    window.document.dispatchEvent(new window.Event("DOMContentLoaded"));
    window.__suiteLastScan = { vendor: "", amount: 22, gstAmount: null, gstUnknown: true, gstRegistrationUnknown: true };
    window.document.getElementById("scan-result").appendChild(window.document.createElement("p"));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(window.document.querySelector(".suite-vendor-missing")).toBeTruthy();
    expect(window.document.getElementById("scan-confirm-yes").disabled).toBe(true);
  });
});

describe("Suite inclusive vs ex-GST lines and unknown GST", () => {
  it("keeps GST-inclusive retail lines inclusive", () => {
    const ocr = {
      amount: 187,
      gstAmount: 17,
      rawText: TOOLS,
      lineItems: [{ description: "Socket set", amount: 187 }],
    };
    keepExGstLineItems(ocr);
    expect(ocr.lineItemsExGst).not.toBe(true);
    expect(ocr.lineItems[0].amount).toBe(187);
    polishSuiteExpenseScan({
      ...ocr,
      amount: 16.5,
      gstAmount: 1.5,
      rawText: "CityPark\nParking 16.50\nGST 1.50\nTOTAL 16.50",
      lineItems: [{ description: "Parking", amount: 16.5 }],
    });
  });

  it("keeps accountant tax-invoice lines at the printed ex-GST amount", () => {
    const ocr = {
      amount: 550,
      gstAmount: 50,
      rawText: ACCOUNTANT_INVOICE,
      lineItems: [{ description: "Professional accounting services", amount: 500 }],
    };
    keepExGstLineItems(ocr);
    expect(ocr.lineItemsExGst).toBe(true);
    expect(ocr.lineItems[0].amount).toBe(500);
  });

  it("leaves unread GST and registration unknown on a faded scan", () => {
    const ocr = polishSuiteExpenseScan({
      vendor: "",
      amount: 48,
      gstAmount: 0,
      gst: 0,
      gstRegistered: false,
      lowConfidence: true,
      confidence: "low",
      rawText: "Lakeview Fuels\nTotal 48.00",
    });
    expect(ocr.gstRegistered).toBeNull();
    expect(ocr.gstRegistrationUnknown).toBe(true);
    expect(ocr.gstAmount).toBeNull();
    const badge = buildGstSupplierBadge(ocr);
    expect(badge.label).toMatch(/could not be confirmed/i);
    expect(badge.label).not.toMatch(/Not registered for GST/);
  });

  it("does not treat a credit-note total as a line item", () => {
    const ocr = polishSuiteExpenseScan({
      amount: -44.5,
      creditNote: true,
      documentKind: "credit_note",
      rawText: "Officeworks CREDIT NOTE\nA4 Copy Paper 12.00\nTOTAL 44.50 CR",
      lineItems: [
        { description: "A4 Copy Paper", amount: 12 },
        { description: "TOTAL", amount: 44.5 },
      ],
    });
    expect(ocr.lineItems.map((row) => row.description)).toEqual(["A4 Copy Paper"]);
  });
});

describe("Suite EOFY mixed GST, deductibles and splitter", () => {
  it("does not flag Hartley when the GST-free split matches stored GST", () => {
    const check = buildEofyConfidenceCheck(
      {
        profile: { financialYear: "2026-27", gstRegistered: true },
        receipts: [
          {
            id: "r-hartley",
            ocrResult: {
              rawText:
                "Hartley Fresh Market\nGST-FREE $10.00\nTAXABLE $12.60\nTOTAL $22.60\nGST INCLUDED $1.10",
              lineItems: HARTLEY.lineItems,
            },
          },
        ],
        expenses: [HARTLEY],
        income: [],
      },
      { financialYear: "2026-27", gstRegistered: true },
      "2026-27"
    );
    expect(check.mixedGst.some((row) => row.entryId === "hartley-1")).toBe(false);
  });

  it("uses the same deductible total on the dashboard summary and work snapshot", () => {
    const profile = { financialYear: "2026-27", entityType: "sole_trader", gstRegistered: true };
    const expenses = [
      HARTLEY,
      { id: "park", date: "2026-11-03", vendor: "CityPark", amount: 16.5, gstAmount: 1.5, category: "parking_tolls", workUsePercent: 100 },
      { id: "tools", date: "2026-11-04", vendor: "Sydney Tools", amount: 187, gstAmount: 17, category: "tools_equipment", workUsePercent: 100 },
      { id: "wear", date: "2026-11-05", vendor: "Workwear Direct", amount: 132, gstAmount: 12, category: "clothing_protective", workUsePercent: 100 },
    ];
    const records = { profile, expenses, income: [], receipts: [] };
    const summary = alignLedgerSummary(suite.summariseYear(records, profile), records, profile, "suite");
    const snap = buildWorkSnapshot(records, profile, "2026-27");
    expect(snap.deductibleTotal).toBe(summary.expenses.deductibleTotal);
  });

  it("splits a mixed grocery docket and keeps the reconciler consistent", () => {
    const split = splitExpense(HARTLEY, { lineItems: HARTLEY.lineItems, amount: 22.6, gstAmount: 1.1 });
    expect(split).toBeTruthy();
    expect(split.gstFreeAmount).toBeCloseTo(10, 2);
    expect(split.taxableAmount).toBeCloseTo(12.6, 2);
    expect(split.gstCredit).toBeCloseTo(1.1, 2);
    const withPrivate = splitExpense(
      {
        ...HARTLEY,
        lineItems: HARTLEY.lineItems.map((row) =>
          /milk/i.test(row.description) ? { ...row, private: true } : row
        ),
      },
      {}
    );
    expect(withPrivate.privateAmount).toBeCloseTo(6, 2);
    expect(withPrivate.businessAmount).toBeCloseTo(16.6, 2);

    const entry = { ...HARTLEY, mixedGstSplit: split };
    const finding = inspectExpense(entry, { ocrResult: { lineItems: HARTLEY.lineItems } });
    const flags = (finding && finding.flags) || [];
    expect(flags.some((flag) => flag.kind === "gst_split_mismatch")).toBe(false);

    const pack = buildBasPack(
      { expenses: [entry], income: [], receipts: [] },
      { financialYear: "2026-27", gstRegistered: true, entityType: "sole_trader" },
      { financialYear: "2026-27", product: "suite" }
    );
    expect(pack.gstOnPurchases).toBeCloseTo(1.1, 2);
    expect(inspectScan({ ...HARTLEY, suggestedCategory: "other_work", lineItems: HARTLEY.lineItems })).toBeTruthy();
  });
});

describe("Suite 30 Dec HTTP", () => {
  let server;
  let tmp;
  let port;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "suite-dec30-"));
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

  async function send(method, urlPath, { token, body, form } = {}) {
    const headers = { Accept: "application/json", "X-Gotax-Product": "suite" };
    if (token) headers.Cookie = `haulage_sid=${token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
      method,
      headers,
      body: form || (body !== undefined ? JSON.stringify(body) : undefined),
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  }

  function suiteUser(prefix, grant) {
    const name = `${prefix}_${Date.now().toString(36)}`;
    auth.registerUser(name, strongPass, {}, `${name}@example.test`);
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

  it("saves a second scan after the first expense without dropping the upload", async () => {
    const user = suiteUser("drop");
    const sharp = require("sharp");
    async function scanNamed(label, vendor) {
      const svg = `<svg width="700" height="900" xmlns="http://www.w3.org/2000/svg">
        <rect width="100%" height="100%" fill="#fff"/>
        <text x="40" y="80" font-size="32" fill="#111">${vendor}</text>
        <text x="40" y="140" font-size="24" fill="#111">Date: 12/12/2026</text>
        <text x="40" y="200" font-size="24" fill="#111">Parking 16.50</text>
        <text x="40" y="250" font-size="24" fill="#111">GST 1.50</text>
        <text x="40" y="300" font-size="24" fill="#111">TOTAL 16.50</text>
      </svg>`;
      const buf = await sharp(Buffer.from(svg)).png().toBuffer();
      const form = new FormData();
      form.append("file", new Blob([buf], { type: "image/png" }), label);
      form.append("mimeType", "image/png");
      form.append("filename", label);
      form.append("purpose", "expense");
      form.append("forceDuplicate", "true");
      return send("POST", "/api/suite/receipts/scan", { token: user.token, form });
    }

    const first = await scanNamed("handyman.png", "Mick Handyman");
    expect(first.status).toBe(200);
    expect(first.data.receipt && first.data.receipt.id).toBeTruthy();
    const saved = await send("POST", `/api/suite/receipts/${first.data.receipt.id}/confirm`, {
      token: user.token,
      body: {
        confirmed: true,
        purpose: "expense",
        amount: Number(first.data.ocrResult && first.data.ocrResult.amount) || 16.5,
        date: "2026-12-12",
        vendor: "Mick Handyman",
        category: "repairs_maintenance",
        gstAmount: 1.5,
      },
    });
    expect(saved.status).toBe(200);

    const second = await scanNamed("citypark.png", "CityPark");
    expect(second.status).toBe(200);
    expect(second.data.receipt && second.data.receipt.id).toBeTruthy();
    expect(second.data.ocrResult).toBeTruthy();
    const records = await send("GET", "/api/suite/records", { token: user.token });
    const pending = (records.data.receipts || []).find((row) => row.id === second.data.receipt.id);
    expect(pending).toBeTruthy();
  }, 30000);

  it("persists the accountant invoice line at $500", async () => {
    const user = suiteUser("acct");
    const created = await send("POST", "/api/suite/expenses", {
      token: user.token,
      body: {
        date: "2026-12-12",
        vendor: "Harbour Tax Advisers",
        amount: 550,
        gstAmount: 50,
        category: "tax_affairs",
        workUsePercent: 100,
        vendorAbn: VALID_ABN,
        lineItems: [{ description: "Professional accounting services", amount: 500 }],
        lineItemsExGst: true,
      },
    });
    expect(created.status).toBe(200);
    const records = await send("GET", "/api/suite/records", { token: user.token });
    const row = (records.data.expenses || []).find((item) => item.id === created.data.entry.id);
    expect(row.lineItems[0].amount).toBe(500);
  });

  it("clears the no-income banner after income is saved", async () => {
    const user = suiteUser("income");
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

  it("gates the Mixed-GST Shop Splitter to Pro and never blocks a save", async () => {
    const free = suiteUser("freesplit");
    const denied = await send("GET", "/api/suite/mixed-gst-split?financialYear=2026-27", { token: free.token });
    expect(denied.status).toBe(402);

    const pro = suiteUser("prosplit", "pro");
    const created = await send("POST", "/api/suite/expenses", {
      token: pro.token,
      body: {
        date: "2026-11-02",
        vendor: "Hartley Fresh Market",
        amount: 22.6,
        gstAmount: 1.1,
        category: "other_work",
        workUsePercent: 100,
        lineItems: HARTLEY.lineItems,
      },
    });
    expect(created.status).toBe(200);
    const listed = await send("GET", "/api/suite/mixed-gst-split?financialYear=2026-27", { token: pro.token });
    expect(listed.status).toBe(200);
    expect((listed.data.findings || []).length).toBeGreaterThan(0);

    const updated = await send("POST", `/api/suite/mixed-gst-split/${created.data.entry.id}`, {
      token: pro.token,
      body: { privateLineItems: ["Milk"] },
    });
    expect(updated.status).toBe(200);
    expect(updated.data.entry.mixedGstSplit.privateAmount).toBeCloseTo(6, 1);
  });
});
