/**
 * 27 Dec 2026 Suite Batch 3: EOFY mixed-GST false positives, supplier ABN
 * persist from scan confirm, and Pro confidence-gated Approve.
 */
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const auth = require("./lib/auth");
const suite = require("./lib/suite");
const { buildEofyConfidenceCheck } = require("./lib/suite/eofy-confidence");
const {
  lineGstReconciles,
  assessConfidenceGate,
  stampSuiteExpenseFromScan,
  supplierAbnFrom,
} = require("./lib/suite/scan-ledger");

const strongPass = "RoadSafe!99x";
const VALID_ABN = "51824753556";
const BUNNINGS_ABN = "26008672179";
const suiteJs = fs.readFileSync(path.join(__dirname, "public/suite.js"), "utf8");
const suiteHtml = fs.readFileSync(path.join(__dirname, "public/suite/index.html"), "utf8");
const hubHtml = fs.readFileSync(path.join(__dirname, "public/index.html"), "utf8");
const fixtures = path.join(__dirname, "test", "fixtures");

function fyRecords(overrides = {}) {
  return {
    profile: { financialYear: "2026-27", entityType: "sole_trader", gstRegistered: true },
    receipts: overrides.receipts || [],
    expenses: overrides.expenses || [],
    income: overrides.income || [],
  };
}

describe("Suite Batch 3 client hooks", () => {
  it("wires Suite confidence-gated Approve and keeps Hub HTML free of the gate", () => {
    expect(suiteJs).toMatch(/suite-confidence-gate/);
    expect(suiteJs).toMatch(/CONFIDENCE_REVIEW_REQUIRED|Confirm the flagged total/);
    expect(suiteJs).toMatch(/supplierAbn/);
    expect(suiteJs).toMatch(/enh-await-abn/);
    expect(suiteHtml).toMatch(/suite\.js\?v=286/);
    expect(hubHtml).not.toMatch(/suite-confidence-gate/);
  });
});

describe("Suite EOFY mixed-GST false positives", () => {
  it("does not flag a non-GST-registered supplier with $0 GST as mixed GST", () => {
    const check = buildEofyConfidenceCheck(
      fyRecords({
        receipts: [
          {
            id: "r-08",
            ocrResult: {
              gstRegistered: false,
              gstAmount: 0,
              rawText: "Not registered for GST\nNo GST has been charged",
              gstSupplierBadge: { status: "not_registered" },
            },
          },
        ],
        expenses: [
          {
            id: "e-08",
            date: "2026-11-08",
            vendor: "Riverbank Handyman",
            amount: 95,
            category: "other_work",
            gstAmount: 0,
            vendorAbn: VALID_ABN,
            supplierGstRegistered: false,
            receiptId: "r-08",
          },
        ],
      }),
      { financialYear: "2026-27", gstRegistered: true },
      "2026-27"
    );
    expect(check.mixedGst.map((row) => row.entryId)).toEqual([]);
  });

  it("does not flag a line-verified mixed-GST split that reconciles to stored GST", () => {
    const lines = [
      { description: "Milk 2L GST-free", amount: 28, gstFree: true, gstAmount: 0 },
      { description: "Laundry powder", amount: 22, gstAmount: 2 },
    ];
    expect(
      lineGstReconciles({
        amount: 50,
        gstAmount: 2,
        lineItems: lines,
      })
    ).toBe(true);
    const check = buildEofyConfidenceCheck(
      fyRecords({
        receipts: [{ id: "r-07" }],
        expenses: [
          {
            id: "e-07",
            date: "2026-11-07",
            vendor: "Woolworths",
            amount: 50,
            category: "groceries_travel",
            gstAmount: 2,
            vendorAbn: VALID_ABN,
            receiptId: "r-07",
            lineItems: lines,
          },
        ],
      }),
      { financialYear: "2026-27" },
      "2026-27"
    );
    expect(check.mixedGst.map((row) => row.entryId)).toEqual([]);
  });

  it("still flags GST that is neither $0 nor 1/11th and does not reconcile to the lines", () => {
    const check = buildEofyConfidenceCheck(
      fyRecords({
        expenses: [
          {
            id: "bad-gst",
            date: "2026-11-09",
            vendor: "Corner Shop",
            amount: 50,
            category: "other_work",
            gstAmount: 3.4,
            vendorAbn: VALID_ABN,
            receiptId: "r-bad",
            lineItems: [
              { description: "Item A", amount: 20 },
              { description: "Item B", amount: 30 },
            ],
          },
        ],
        receipts: [{ id: "r-bad" }],
      }),
      { financialYear: "2026-27" },
      "2026-27"
    );
    expect(check.mixedGst.map((row) => row.entryId)).toEqual(["bad-gst"]);
  });
});

describe("Suite supplier ABN persist helpers", () => {
  it("reads supplierAbn / vendorAbn from confirm payload or OCR", () => {
    expect(supplierAbnFrom({ vendorAbn: "26 008 672 179" }, {})).toBe(BUNNINGS_ABN);
    expect(supplierAbnFrom({}, { vendorAbn: BUNNINGS_ABN })).toBe(BUNNINGS_ABN);
    const entry = { vendor: "Bunnings" };
    stampSuiteExpenseFromScan(entry, {}, { vendorAbn: BUNNINGS_ABN, amount: 86.4, gstAmount: 7.85 });
    expect(entry.vendorAbn).toBe(BUNNINGS_ABN);
    expect(entry.supplierAbn).toBe(BUNNINGS_ABN);
  });

  it("clears the missing-ABN EOFY warning once the scanned ABN is on the row", () => {
    const missing = buildEofyConfidenceCheck(
      fyRecords({
        expenses: [
          {
            id: "bunnings-gap",
            date: "2026-12-12",
            vendor: "Bunnings",
            amount: 96.5,
            category: "tools_equipment",
            gstAmount: 8.77,
            receiptId: "r-bun",
          },
        ],
        receipts: [{ id: "r-bun", ocrResult: { vendorAbn: BUNNINGS_ABN } }],
      }),
      { financialYear: "2026-27", gstRegistered: true },
      "2026-27"
    );
    expect(missing.abnAnomalies.some((row) => row.entryId === "bunnings-gap")).toBe(false);

    const saved = buildEofyConfidenceCheck(
      fyRecords({
        expenses: [
          {
            id: "bunnings-saved",
            date: "2026-12-12",
            vendor: "Bunnings",
            amount: 96.5,
            category: "tools_equipment",
            gstAmount: 8.77,
            vendorAbn: BUNNINGS_ABN,
            supplierAbn: BUNNINGS_ABN,
            receiptId: "r-bun2",
          },
        ],
        receipts: [{ id: "r-bun2" }],
      }),
      { financialYear: "2026-27", gstRegistered: true },
      "2026-27"
    );
    expect(saved.abnAnomalies.some((row) => /ABN/.test(row.title) && row.entryId === "bunnings-saved")).toBe(
      false
    );
  });
});

describe("Suite confidence-gated Approve helpers", () => {
  const faded = {
    vendor: "Faded Mart",
    amount: 45,
    gstAmount: 0,
    confidence: "low",
    lowConfidence: true,
    amountNeedsCheck: true,
  };

  it("blocks Pro Approve until flagged fields are confirmed, and leaves high-confidence scans open", () => {
    const blocked = assessConfidenceGate({ ocr: faded, payload: { amount: 45, gstAmount: 0, vendor: "Faded Mart" }, paid: true });
    expect(blocked.required).toBe(true);
    expect(blocked.satisfied).toBe(false);
    const confirmed = assessConfidenceGate({
      ocr: faded,
      payload: {
        amount: 22.6,
        gstAmount: 0,
        vendor: "Faded Mart",
        confidenceVerified: true,
      },
      paid: true,
    });
    expect(confirmed.satisfied).toBe(true);
    const edited = assessConfidenceGate({
      ocr: faded,
      payload: { amount: 22.6, gstAmount: 2.05, vendor: "Faded Mart Corrected" },
      paid: true,
    });
    expect(edited.satisfied).toBe(true);
    const partialEdit = assessConfidenceGate({
      ocr: faded,
      payload: { amount: 22.6, gstAmount: 0, vendor: "Faded Mart" },
      paid: true,
    });
    expect(partialEdit.satisfied).toBe(false);
    const free = assessConfidenceGate({ ocr: faded, payload: { amount: 45 }, paid: false });
    expect(free.required).toBe(false);
    const clean = assessConfidenceGate({
      ocr: { vendor: "CityPark", amount: 16.5, gstAmount: 1.5, confidence: "high" },
      payload: { amount: 16.5 },
      paid: true,
    });
    expect(clean.required).toBe(false);
  });

  it("feeds user-verified low-confidence rows into the EOFY score and flags unverified ones", () => {
    const unverified = buildEofyConfidenceCheck(
      fyRecords({
        expenses: [
          {
            id: "fade-open",
            date: "2026-12-18",
            vendor: "Faded Mart",
            amount: 22.6,
            category: "tools_equipment",
            gstAmount: 2.05,
            vendorAbn: VALID_ABN,
            receiptId: "r-fade",
            lowConfidence: true,
            scanConfidence: "low",
            confidenceVerified: false,
          },
        ],
        receipts: [{ id: "r-fade" }],
      }),
      { financialYear: "2026-27" },
      "2026-27"
    );
    expect(unverified.lowConfidence.map((row) => row.entryId)).toEqual(["fade-open"]);
    expect(unverified.readiness.score).toBeLessThan(100);

    const verified = buildEofyConfidenceCheck(
      fyRecords({
        expenses: [
          {
            id: "fade-ok",
            date: "2026-12-18",
            vendor: "Faded Mart",
            amount: 22.6,
            category: "tools_equipment",
            gstAmount: 2.05,
            vendorAbn: VALID_ABN,
            receiptId: "r-fade2",
            lowConfidence: true,
            scanConfidence: "low",
            confidenceVerified: true,
          },
        ],
        receipts: [{ id: "r-fade2" }],
      }),
      { financialYear: "2026-27" },
      "2026-27"
    );
    expect(verified.lowConfidence).toEqual([]);
    expect(verified.readiness.score).toBe(100);
  });
});

describe("Suite Batch 3 HTTP gates", () => {
  let server;
  let tmp;
  let port;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "suite-batch3-"));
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

  async function scanClean(token) {
    const buf = fs.readFileSync(path.join(fixtures, "receipt-clean.png"));
    const form = new FormData();
    form.append("file", new Blob([buf], { type: "image/png" }), "receipt-clean.png");
    form.append("mimeType", "image/png");
    form.append("filename", "receipt-clean.png");
    form.append("purpose", "expense");
    form.append("forceDuplicate", "true");
    return send("POST", "/api/suite/receipts/scan", { token, form });
  }

  it("persists the scanned supplier ABN when Finish approval omits vendorAbn", async () => {
    const user = suiteUser("abn", "pro");
    const scanned = await scanClean(user.token);
    expect(scanned.status, JSON.stringify(scanned.data).slice(0, 400)).toBe(200);
    const receiptId = scanned.data.receipt.id;
    const o = scanned.data.ocrResult || {};
    expect(String(o.vendorAbn || "").replace(/\s/g, "")).toMatch(/53004085616/);

    const confirm = await send("POST", `/api/suite/receipts/${receiptId}/confirm`, {
      token: user.token,
      body: {
        confirmed: true,
        purpose: "expense",
        amount: Number(o.amount) || 86.4,
        date: o.date || "2026-11-01",
        vendor: o.vendor || "Outback Fuel",
        category: o.suggestedCategory || "fuel",
        gstAmount: o.gstAmount ?? o.gst ?? 7.85,
      },
    });
    expect(confirm.status, JSON.stringify(confirm.data).slice(0, 400)).toBe(200);
    expect(String(confirm.data.entry.vendorAbn || "").replace(/\s/g, "")).toBe("53004085616");
    expect(String(confirm.data.entry.supplierAbn || confirm.data.entry.vendorAbn || "").replace(/\s/g, "")).toBe(
      "53004085616"
    );

    const check = await send("GET", "/api/suite/eofy-confidence?financialYear=2026-27", { token: user.token });
    expect(check.status).toBe(200);
    expect(
      (check.data.abnAnomalies || []).some(
        (row) => row.entryId === confirm.data.entry.id && /without a supplier ABN/i.test(row.title)
      )
    ).toBe(false);
  }, 90000);

  it("blocks Pro Approve on a low-confidence scan until fields are confirmed", async () => {
    const user = suiteUser("gate", "pro");
    const scanned = await scanClean(user.token);
    expect(scanned.status).toBe(200);
    const receiptId = scanned.data.receipt.id;
    const file = suite.recordsFileFor(user.name);
    const records = JSON.parse(fs.readFileSync(file, "utf8"));
    const receipt = (records.receipts || []).find((row) => row.id === receiptId);
    receipt.ocrResult = {
      ...(receipt.ocrResult || {}),
      vendor: "Faded Mart",
      amount: 45,
      gstAmount: 0,
      date: "2026-12-18",
      confidence: "low",
      lowConfidence: true,
      amountNeedsCheck: true,
    };
    fs.writeFileSync(file, JSON.stringify(records, null, 2));
    require("./server").clearRecordsCache();

    const blocked = await send("POST", `/api/suite/receipts/${receiptId}/confirm`, {
      token: user.token,
      body: {
        confirmed: true,
        purpose: "expense",
        amount: 45,
        gstAmount: 0,
        date: "2026-12-18",
        vendor: "Faded Mart",
        category: "other_work",
      },
    });
    expect(blocked.status).toBe(409);
    expect(blocked.data.code).toBe("CONFIDENCE_REVIEW_REQUIRED");

    const saved = await send("POST", `/api/suite/receipts/${receiptId}/confirm`, {
      token: user.token,
      body: {
        confirmed: true,
        purpose: "expense",
        amount: 22.6,
        gstAmount: 2.05,
        date: "2026-12-18",
        vendor: "Faded Mart",
        category: "other_work",
        vendorAbn: VALID_ABN,
        confidenceVerified: true,
      },
    });
    expect(saved.status, JSON.stringify(saved.data).slice(0, 400)).toBe(200);
    expect(saved.data.entry.lowConfidence).toBe(true);
    expect(saved.data.entry.confidenceVerified).toBe(true);

    const check = await send("GET", "/api/suite/eofy-confidence?financialYear=2026-27", { token: user.token });
    expect(check.status).toBe(200);
    expect((check.data.lowConfidence || []).some((row) => row.entryId === saved.data.entry.id)).toBe(false);
  }, 90000);

  it("keeps Hub confirm free of the Suite confidence gate", async () => {
    const user = suiteUser("hubgate", "pro");
    const buf = fs.readFileSync(path.join(fixtures, "receipt-clean.png"));
    const form = new FormData();
    form.append("file", new Blob([buf], { type: "image/png" }), "receipt-clean.png");
    form.append("mimeType", "image/png");
    form.append("filename", "receipt-clean.png");
    form.append("purpose", "expense");
    form.append("forceDuplicate", "true");
    const scanned = await send("POST", "/api/haulage/receipts/scan", { token: user.token, form });
    expect(scanned.status).toBe(200);
    const receiptId = scanned.data.receipt.id;
    const o = scanned.data.ocrResult || {};
    const confirm = await send("POST", `/api/haulage/receipts/${receiptId}/confirm`, {
      token: user.token,
      body: {
        confirmed: true,
        purpose: "expense",
        amount: Number(o.amount) || 86.4,
        date: o.date || "2026-11-01",
        vendor: o.vendor || "Outback Fuel",
        category: o.suggestedCategory || "fuel",
        gstAmount: o.gstAmount ?? o.gst ?? 7.85,
      },
    });
    expect(confirm.status, JSON.stringify(confirm.data).slice(0, 400)).toBe(200);
    expect(confirm.data.code).not.toBe("CONFIDENCE_REVIEW_REQUIRED");
  }, 90000);
});
