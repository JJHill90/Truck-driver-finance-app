/**
 * 28 Dec 2026 Suite audit: Approve checkbox gate, first-click save, stale
 * income banner, mixed-GST breakdown, ABN display, siblingUrl, and the Pro
 * Line-Item & GST-Split Reconciler.
 */
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const auth = require("./lib/auth");
const suite = require("./lib/suite");
const { siblingPublicUrl, productMeta } = require("./lib/suite/product");
const { analyzeScan, mergeCleanLineItems } = require("./lib/suite/breakdown");
const { stampSuiteIncomeFromScan, backfillSuiteIncomeAbn } = require("./lib/suite/scan-ledger");
const {
  inspectExpense,
  inspectScan,
  buildLineGstReconcileCheck,
  confirmLineGstReconcile,
} = require("./lib/suite/line-gst-reconciler");

const strongPass = "RoadSafe!99x";
const VALID_ABN = "51824753556";
const suiteJs = fs.readFileSync(path.join(__dirname, "public/suite.js"), "utf8");
const suiteHtml = fs.readFileSync(path.join(__dirname, "public/suite/index.html"), "utf8");
const hubHtml = fs.readFileSync(path.join(__dirname, "public/index.html"), "utf8");
const fixtures = path.join(__dirname, "test", "fixtures");

describe("Suite 28 Dec client hooks", () => {
  it("keeps Approve gated on every confirmation box and retries a missed first save", () => {
    expect(suiteJs).toMatch(/Approve stays off until you tick/);
    expect(suiteJs).toMatch(/uncheckedConfidenceLabels/);
    expect(suiteJs).toMatch(/wrapSuiteApproveRetry/);
    expect(suiteJs).toMatch(/confidenceFieldsConfirmed\(\)/);
    expect(suiteJs).not.toMatch(/fields\.every\(\(field\) => fieldEdited\(field\)\)/);
    expect(suiteHtml).toMatch(/suite\.js\?v=313/);
    expect(hubHtml).not.toMatch(/suite-line-gst-panel/);
  });

  it("refreshes the income review banner, paints Photo immediately, and unifies income labels", () => {
    expect(suiteJs).toMatch(/refreshSuiteAlerts/);
    expect(suiteJs).toMatch(/paintOptimisticReceiptStatus/);
    expect(suiteJs).toMatch(/Business sales \/ fees/);
    expect(suiteJs).toMatch(/suite-ledger-abn/);
    expect(suiteJs).toMatch(/ledgerCell\(tr, \/\^type\$\/i\)/);
    expect(suiteJs).toMatch(/__suiteChromePainting/);
    expect(suiteJs).toMatch(/restoreGstFreeBreakdownRows/);
    expect(suiteJs).toMatch(/Line-Item & GST-Split Reconciler/);
  });
});

describe("Suite siblingUrl points at the official Hub app", () => {
  const prev = { ...process.env };

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in prev)) delete process.env[key];
    }
    Object.assign(process.env, prev);
  });

  it("rewrites the deleted Render Hub URL", () => {
    process.env.APP_PRODUCT = "suite";
    process.env.DRIVERHUB_PUBLIC_URL = "https://haulage-finance.onrender.com/haulage"; // pragma: allowlist secret
    expect(siblingPublicUrl()).toBe("https://gotaxationhub.com/haulage/");
    expect(productMeta({ headers: {} }).siblingUrl).toBe("https://gotaxationhub.com/haulage/");
  });
});

describe("Suite mixed-GST breakdown keeps GST-free items", () => {
  it("puts GST-free grocery lines back into Breakdown by type", () => {
    const ocr = {
      vendor: "Hartley Fresh",
      amount: 18.4,
      gstAmount: 0.85,
      rawText: "Hartley Fresh\nGST FREE milk 2L 3.50\nGST FREE bread 2.80\nTaxable soap 12.10\nGST 0.85\nTOTAL 18.40",
      lineItems: [
        { description: "GST FREE milk 2L", amount: 3.5, gstFree: true, gstAmount: 0 },
        { description: "GST FREE bread", amount: 2.8, gstFree: true, gstAmount: 0 },
        { description: "Taxable soap", amount: 12.1, gstAmount: 1.1 },
      ],
    };
    const analyzed = analyzeScan(ocr, "expense", { financialYear: "2026-27" });
    const labels = (analyzed.componentBreakdown || []).map((row) => row.label).join(" | ");
    expect(labels).toMatch(/GST FREE milk 2L/);
    expect(labels).toMatch(/GST FREE bread/);
    expect(labels).toMatch(/Taxable soap/);
  });

  it("does not drop GST-free lines that the shared breakdown skipped", () => {
    const merged = mergeCleanLineItems(
      [
        { type: "line", label: "Taxable soap", amount: 12.1 },
        { type: "gst", label: "GST", amount: 0.85 },
        { type: "total", label: "Grand total", amount: 18.4 },
      ],
      {
        lineItems: [
          { description: "GST FREE milk 2L", amount: 3.5, gstFree: true },
          { description: "GST FREE bread", amount: 2.8, gstFree: true },
        ],
      }
    );
    const labels = merged.map((row) => row.label);
    expect(labels).toContain("GST FREE milk 2L");
    expect(labels).toContain("GST FREE bread");
  });
});

describe("Suite income ABN persist", () => {
  it("stamps the payer ABN onto a saved income row", () => {
    const entry = { entity: "Hartley Fresh", amount: 220 };
    stampSuiteIncomeFromScan(entry, { vendorAbn: VALID_ABN }, {});
    expect(entry.vendorAbn).toBe(VALID_ABN);
    expect(entry.abn).toBe(VALID_ABN);
  });

  it("backfills a missing income ABN from the linked receipt OCR", () => {
    const records = {
      income: [{ id: "i1", receiptId: "r1", amount: 220 }],
      receipts: [{ id: "r1", ocrResult: { vendorAbn: VALID_ABN } }],
    };
    expect(backfillSuiteIncomeAbn(records).updated).toBe(1);
    expect(records.income[0].vendorAbn).toBe(VALID_ABN);
  });
});

describe("Suite Pro Line-Item & GST-Split Reconciler", () => {
  it("flags a mixed-GST receipt whose lines do not sum to the total", () => {
    const finding = inspectExpense(
      {
        id: "e-split",
        date: "2026-12-12",
        vendor: "Hartley Fresh",
        amount: 77,
        gstAmount: 4.2,
        category: "groceries_travel",
        lineItems: [
          { description: "GST FREE milk", amount: 3.5, gstFree: true },
          { description: "Taxable soap", amount: 73.3, gstAmount: 6.66 },
        ],
      },
      { ocrResult: { componentBreakdown: [{ type: "line", label: "Taxable soap", amount: 73.3 }] } }
    );
    expect(finding).toBeTruthy();
    expect(finding.flags.some((flag) => flag.kind === "line_sum_mismatch")).toBe(true);
    expect(finding.lineSum).toBe(76.8);
    expect(finding.total).toBe(77);
  });

  it("flags GST-free items that dropped out of the breakdown", () => {
    const finding = inspectScan(
      {
        vendor: "Hartley Fresh",
        amount: 18.4,
        gstAmount: 0.85,
        suggestedCategory: "groceries_travel",
        lineItems: [
          { description: "GST FREE milk 2L", amount: 3.5, gstFree: true },
          { description: "GST FREE bread", amount: 2.8, gstFree: true },
          { description: "Taxable soap", amount: 12.1 },
        ],
        componentBreakdown: [{ type: "line", label: "Taxable soap", amount: 12.1 }],
      },
      18.4
    );
    expect(finding.flags.some((flag) => flag.kind === "gst_free_missing")).toBe(true);
  });

  it("lets Pro confirm a flagged split and then omits it from the open findings", () => {
    const records = {
      profile: { financialYear: "2026-27" },
      receipts: [{ id: "r1" }],
      expenses: [
        {
          id: "e1",
          date: "2026-12-12",
          vendor: "Hartley Fresh",
          amount: 77,
          gstAmount: 4.2,
          category: "groceries_travel",
          receiptId: "r1",
          lineItems: [
            { description: "Item A", amount: 40 },
            { description: "Item B", amount: 36.8 },
          ],
        },
      ],
      income: [],
    };
    const before = buildLineGstReconcileCheck(records, "2026-27");
    expect(before.findings.map((row) => row.entryId)).toEqual(["e1"]);
    confirmLineGstReconcile(records, "e1", "tester");
    const after = buildLineGstReconcileCheck(records, "2026-27");
    expect(after.findings).toEqual([]);
    expect(after.reconciled.map((row) => row.entryId)).toEqual(["e1"]);
  });
});

describe("Suite 28 Dec HTTP", () => {
  let server;
  let tmp;
  let port;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "suite-dec28-"));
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
    const headers = { Accept: "application/json" };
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

  it("returns the official Hub sibling URL from /api/suite/version", async () => {
    const prevUrl = process.env.DRIVERHUB_PUBLIC_URL;
    const prevProduct = process.env.APP_PRODUCT;
    process.env.APP_PRODUCT = "suite";
    process.env.DRIVERHUB_PUBLIC_URL = "https://haulage-finance.onrender.com/haulage"; // pragma: allowlist secret
    const res = await send("GET", "/api/suite/version");
    process.env.DRIVERHUB_PUBLIC_URL = prevUrl;
    if (prevProduct === undefined) delete process.env.APP_PRODUCT;
    else process.env.APP_PRODUCT = prevProduct;
    expect(res.status).toBe(200);
    expect(res.data.siblingUrl).toBe("https://gotaxationhub.com/haulage/");
  });

  it("clears the no-income alert after an income invoice is saved", async () => {
    const user = suiteUser("banner");
    const before = await send("GET", "/api/suite/alerts", { token: user.token });
    expect(before.status).toBe(200);
    expect((before.data.alerts || []).some((row) => /No income recorded/i.test(row.message))).toBe(true);

    const saved = await send("POST", "/api/suite/income", {
      token: user.token,
      body: {
        date: "2026-12-12",
        type: "business_income",
        amount: 220,
        entity: "Hartley Fresh",
        vendorAbn: VALID_ABN,
        gstAmount: 20,
      },
    });
    expect(saved.status).toBe(200);
    expect(String(saved.data.entry.vendorAbn || "").replace(/\s/g, "")).toBe(VALID_ABN);

    const after = await send("GET", "/api/suite/alerts", { token: user.token });
    expect((after.data.alerts || []).some((row) => /No income recorded/i.test(row.message))).toBe(false);

    const records = await send("GET", "/api/suite/records", { token: user.token });
    const row = (records.data.income || []).find((item) => item.id === saved.data.entry.id);
    expect(String((row && row.vendorAbn) || "").replace(/\s/g, "")).toBe(VALID_ABN);
  });

  it("saves a parking scan on the first confirm", async () => {
    const user = suiteUser("park");
    const buf = fs.readFileSync(path.join(fixtures, "receipt-clean.png"));
    const form = new FormData();
    form.append("file", new Blob([buf], { type: "image/png" }), "receipt-clean.png");
    form.append("mimeType", "image/png");
    form.append("filename", "23_iso_date_parking.png");
    form.append("purpose", "expense");
    form.append("forceDuplicate", "true");
    const scanned = await send("POST", "/api/suite/receipts/scan", { token: user.token, form });
    expect(scanned.status).toBe(200);
    const receiptId = scanned.data.receipt.id;
    const o = scanned.data.ocrResult || {};
    const confirm = await send("POST", `/api/suite/receipts/${receiptId}/confirm`, {
      token: user.token,
      body: {
        confirmed: true,
        purpose: "expense",
        amount: Number(o.amount) || 16.5,
        date: o.date || "2026-10-20",
        vendor: o.vendor || "CityPark Brisbane",
        category: o.suggestedCategory || "parking_tolls",
        gstAmount: o.gstAmount ?? o.gst ?? 1.5,
        vendorAbn: VALID_ABN,
      },
    });
    expect(confirm.status, JSON.stringify(confirm.data).slice(0, 400)).toBe(200);
    expect(confirm.data.entry && confirm.data.entry.id).toBeTruthy();
    const again = await send("POST", `/api/suite/receipts/${receiptId}/confirm`, {
      token: user.token,
      body: {
        confirmed: true,
        purpose: "expense",
        amount: Number(o.amount) || 16.5,
        date: o.date || "2026-10-20",
        vendor: o.vendor || "CityPark Brisbane",
        category: o.suggestedCategory || "parking_tolls",
      },
    });
    expect(again.status).toBe(200);
    expect(again.data.alreadyLinked || again.data.entry.id === confirm.data.entry.id).toBeTruthy();
  });

  it("gates the Pro reconciler and lets Pro confirm a flagged split", async () => {
    const free = suiteUser("free");
    const denied = await send("GET", "/api/suite/line-gst-reconcile?financialYear=2026-27", {
      token: free.token,
    });
    expect(denied.status).toBe(402);

    const pro = suiteUser("pro", "pro");
    const created = await send("POST", "/api/suite/expenses", {
      token: pro.token,
      body: {
        date: "2026-12-12",
        vendor: "Hartley Fresh",
        amount: 77,
        gstAmount: 4.2,
        category: "groceries_travel",
        workUsePercent: 100,
        vendorAbn: VALID_ABN,
        lineItems: [
          { description: "Item A", amount: 40 },
          { description: "Item B", amount: 36.8 },
        ],
      },
    });
    expect(created.status).toBe(200);
    const check = await send("GET", "/api/suite/line-gst-reconcile?financialYear=2026-27", {
      token: pro.token,
    });
    expect(check.status).toBe(200);
    expect((check.data.findings || []).some((row) => row.entryId === created.data.entry.id)).toBe(true);

    const confirmed = await send("POST", `/api/suite/line-gst-reconcile/${created.data.entry.id}/confirm`, {
      token: pro.token,
      body: {},
    });
    expect(confirmed.status).toBe(200);
    expect(confirmed.data.entry.lineGstReconciled).toBe(true);

    const after = await send("GET", "/api/suite/line-gst-reconcile?financialYear=2026-27", {
      token: pro.token,
    });
    expect((after.data.findings || []).some((row) => row.entryId === created.data.entry.id)).toBe(false);
  });
});
