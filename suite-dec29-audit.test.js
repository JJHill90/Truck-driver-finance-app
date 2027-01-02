/**
 * 29 Dec 2026 Suite audit: low-confidence freeze, Finish approval 409,
 * not-registered reconciler, ex-GST lines, and Pro ABR cross-check.
 */
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { JSDOM } = require("jsdom");
const auth = require("./lib/auth");
const suite = require("./lib/suite");
const { inspectExpense } = require("./lib/suite/line-gst-reconciler");
const { keepExGstLineItems } = require("./lib/suite/ex-gst-lines");
const { assessConfidenceGate } = require("./lib/suite/scan-ledger");
const { lookupSupplierAbn, buildAbrCrossCheck, flagsForLookup } = require("./lib/suite/abr-cross-check");

const strongPass = "RoadSafe!99x";
const VALID_ABN = "51824753556";
const suiteJs = fs.readFileSync(path.join(__dirname, "public/suite.js"), "utf8");
const suiteHtml = fs.readFileSync(path.join(__dirname, "public/suite/index.html"), "utf8");
const hubHtml = fs.readFileSync(path.join(__dirname, "public/index.html"), "utf8");
const fixtures = path.join(__dirname, "test", "fixtures");

const ACCOUNTANT_INVOICE = `TAX INVOICE
Harbour Tax Advisers
ABN 51824753556
Date: 12/12/2026
Professional accounting services 500.00
Subtotal ex GST 500.00
GST 50.00
Total 550.00`;

describe("Suite 29 Dec client freeze guards", () => {
  it("stops the low-confidence paint loop and keeps Hub HTML free of Suite gates", () => {
    expect(suiteJs).toMatch(/__suiteConfidencePainting/);
    expect(suiteJs).toMatch(/__suiteAwaitingPainting/);
    expect(suiteJs).toMatch(/dataset\.suiteGstSig/);
    expect(suiteJs).not.toMatch(/attributeFilter:\s*\["disabled"\]/);
    expect(suiteJs).toMatch(/hydrateAwaitingScan/);
    expect(suiteJs).toMatch(/enh-await-pay/);
    expect(suiteJs).toMatch(/Repairs & servicing \(work car\)/);
    expect(suiteJs).toMatch(/\/abr-cross-check/);
    expect(suiteHtml).toMatch(/suite\.js\?v=312/);
    expect(hubHtml).not.toMatch(/suite-confidence-gate/);
    expect(hubHtml).not.toMatch(/abr-cross-check/);
  });

  it("paints a low-confidence approve card without locking the Suite overlay", async () => {
    const dom = new JSDOM(
      `<!doctype html><html><body class="gotax-suite">
        <div id="scan-result">
          <div class="scan-confirm">
            <h3>Approve scanned total?</h3>
            <input id="scan-confirm-amount" value="22.00" />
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
    window.__suiteLastScan = {
      lowConfidence: true,
      confidence: "low",
      amount: 22,
      gstAmount: 0,
      vendor: "Mick Handyman",
    };
    const started = Date.now();
    window.document.getElementById("scan-result").appendChild(window.document.createElement("p"));
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(Date.now() - started).toBeLessThan(1000);
    expect(window.document.querySelector(".scan-confirm")).toBeTruthy();
    expect(window.document.querySelector(".suite-confidence-gate")).toBeTruthy();
    expect(window.document.getElementById("scan-confirm-yes").disabled).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
});

describe("Suite not-registered reconciler and ex-GST lines", () => {
  it("does not flag a not-registered handyman invoice for a $0 GST split", () => {
    const finding = inspectExpense(
      {
        id: "handy-1",
        date: "2026-12-12",
        vendor: "Mick's Handyman Services",
        amount: 220,
        gstAmount: 0,
        category: "repairs_maintenance",
        supplierGstRegistered: false,
        gstRegistered: false,
        lineItems: [
          { description: "Labour", amount: 120 },
          { description: "Materials", amount: 100 },
        ],
      },
      {
        ocrResult: {
          rawText: "Not registered for GST\nNo GST has been charged\nLabour 120\nMaterials 100\nTotal 220",
          gstRegistered: false,
        },
      }
    );
    const flags = (finding && finding.flags) || [];
    expect(flags.some((flag) => flag.kind === "gst_split_mismatch")).toBe(false);
  });

  it("keeps accountant tax-invoice lines at the printed ex-GST amount", () => {
    const ocr = {
      amount: 550,
      gstAmount: 50,
      rawText: ACCOUNTANT_INVOICE,
      lineItems: [{ description: "Professional accounting services", amount: 550 }],
    };
    keepExGstLineItems(ocr);
    expect(ocr.lineItemsExGst).toBe(true);
    expect(ocr.lineItems[0].amount).toBe(500);
  });
});

describe("Suite ABR cross-check helpers", () => {
  const prevGuid = process.env.ABR_GUID;
  const prevFetch = global.fetch;

  afterEach(() => {
    if (prevGuid == null) delete process.env.ABR_GUID;
    else process.env.ABR_GUID = prevGuid;
    global.fetch = prevFetch;
  });

  it("flags an invalid ABN without calling ABR when the GUID is unset", async () => {
    delete process.env.ABR_GUID;
    const lookup = await lookupSupplierAbn("123");
    expect(lookup.status).toBe("invalid");
    const flags = flagsForLookup(
      { id: "e1", date: "2026-12-12", vendor: "Unknown", amount: 40, gstAmount: 0 },
      null,
      lookup
    );
    expect(flags[0].kind).toBe("abr_invalid");
  });

  it("uses a mocked ABR payload and never sends more than the ABN", async () => {
    process.env.ABR_GUID = "test-guid";
    const seen = [];
    global.fetch = async (url) => {
      seen.push(String(url));
      return {
        ok: true,
        text: async () =>
          'callback({"Abn":"51824753556","AbnStatus":"Active","EntityName":"Example Pty Ltd","Gst":null})',
      };
    };
    const lookup = await lookupSupplierAbn(VALID_ABN);
    expect(lookup.status).toBe("ok");
    expect(lookup.gstRegistered).toBe(false);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(/AbnDetails\.aspx\?abn=51824753556/);
    expect(seen[0]).not.toMatch(/vendor|amount|receipt/i);

    const check = await buildAbrCrossCheck(
      {
        profile: { financialYear: "2026-27" },
        receipts: [],
        expenses: [
          {
            id: "gst-bad",
            date: "2026-12-12",
            vendor: "Example Pty Ltd",
            amount: 110,
            gstAmount: 10,
            vendorAbn: VALID_ABN,
          },
        ],
        income: [],
      },
      "2026-27"
    );
    expect(check.findings.some((row) => row.kind === "abr_gst_unregistered")).toBe(true);
  });
});

describe("Suite 29 Dec HTTP", () => {
  let server;
  let tmp;
  let port;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "suite-dec29-"));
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

  it("returns 409 for a Pro low-confidence confirm until the fields are confirmed", async () => {
    const user = suiteUser("low", "pro");
    const sharp = require("sharp");
    const svg = `<svg width="800" height="1100" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="#f4efe4"/>
      <text x="40" y="80" font-family="Comic Sans MS, cursive" font-size="28" fill="#b9b09a">Mick Handyman</text>
      <text x="40" y="140" font-family="Comic Sans MS, cursive" font-size="22" fill="#c2b8a4">labour 120</text>
      <text x="40" y="180" font-family="Comic Sans MS, cursive" font-size="22" fill="#c2b8a4">materials 100</text>
      <text x="40" y="240" font-family="Comic Sans MS, cursive" font-size="22" fill="#c4baa6">total 220</text>
    </svg>`;
    const buf = await sharp(Buffer.from(svg)).jpeg({ quality: 28 }).toBuffer();
    const form = new FormData();
    form.append("file", new Blob([buf], { type: "image/jpeg" }), "22_handwritten_docket.jpg");
    form.append("mimeType", "image/jpeg");
    form.append("filename", "22_handwritten_docket.jpg");
    form.append("purpose", "expense");
    form.append("forceDuplicate", "true");
    const scanned = await send("POST", "/api/suite/receipts/scan", { token: user.token, form });
    expect(scanned.status).toBe(200);
    const receiptId = scanned.data.receipt.id;
    const ocr = scanned.data.ocrResult || {};
    expect(ocr.lowConfidence === true || String(ocr.confidence).toLowerCase() === "low").toBe(true);

    const blocked = await send("POST", `/api/suite/receipts/${receiptId}/confirm`, {
      token: user.token,
      body: {
        confirmed: true,
        purpose: "expense",
        amount: Number(ocr.amount) || 220,
        date: ocr.date || "2026-12-12",
        vendor: ocr.vendor || "Mick Handyman",
        category: "repairs_maintenance",
        gstAmount: ocr.gstAmount ?? ocr.gst ?? 0,
      },
    });
    expect(blocked.status).toBe(409);
    expect(blocked.data.code).toBe("CONFIDENCE_REVIEW_REQUIRED");

    const gate = assessConfidenceGate({
      ocr,
        payload: {
          confidenceVerified: true,
          amount: Number(ocr.amount) || 220,
          vendor: ocr.vendor || "Mick Handyman",
          gstAmount: ocr.gstAmount ?? ocr.gst ?? 0,
        },
      paid: true,
    });
    expect(gate.required).toBe(true);
    expect(gate.satisfied).toBe(true);

    const saved = await send("POST", `/api/suite/receipts/${receiptId}/confirm`, {
      token: user.token,
      body: {
        confirmed: true,
        purpose: "expense",
        amount: Number(ocr.amount) || 220,
        date: ocr.date || "2026-12-12",
        vendor: ocr.vendor || "Mick Handyman",
        category: "repairs_maintenance",
        gstAmount: ocr.gstAmount ?? ocr.gst ?? 0,
        confidenceVerified: true,
        paymentMethod: "cash",
        receiptNumber: "H-22",
        documentKind: "invoice",
        gstRegistered: false,
      },
    });
    expect(saved.status, JSON.stringify(saved.data).slice(0, 400)).toBe(200);
    expect(saved.data.entry && saved.data.entry.id).toBeTruthy();
  }, 20000);

  it("gates the ABR cross-check to Pro and lets Pro mark a flag reviewed", async () => {
    const free = suiteUser("freeabr");
    const denied = await send("GET", "/api/suite/abr-cross-check?financialYear=2026-27", { token: free.token });
    expect(denied.status).toBe(402);

    const pro = suiteUser("proabr", "pro");
    const created = await send("POST", "/api/suite/expenses", {
      token: pro.token,
      body: {
        date: "2026-12-12",
        vendor: "Bad ABN Co",
        amount: 40,
        gstAmount: 0,
        category: "office_admin",
        workUsePercent: 100,
        vendorAbn: "123",
      },
    });
    expect(created.status).toBe(200);
    const check = await send("GET", "/api/suite/abr-cross-check?financialYear=2026-27", { token: pro.token });
    expect(check.status).toBe(200);
    expect((check.data.findings || []).some((row) => row.entryId === created.data.entry.id)).toBe(true);

    const reviewed = await send("POST", `/api/suite/abr-cross-check/${created.data.entry.id}/review`, {
      token: pro.token,
      body: {},
    });
    expect(reviewed.status).toBe(200);
    expect(reviewed.data.entry.abrCrossCheckReviewed).toBe(true);

    const after = await send("GET", "/api/suite/abr-cross-check?financialYear=2026-27", { token: pro.token });
    expect((after.data.findings || []).some((row) => row.entryId === created.data.entry.id)).toBe(false);
  });

  it("serves a Suite income PDF preview after upload", async () => {
    const user = suiteUser("pdf");
    const pdf = fs.readFileSync(path.join(fixtures, "13-suite-invoice.pdf"));
    const form = new FormData();
    form.append("file", new Blob([pdf], { type: "application/pdf" }), "13-suite-invoice.pdf");
    form.append("mimeType", "application/pdf");
    form.append("filename", "13-suite-invoice.pdf");
    form.append("purpose", "income");
    form.append("forceDuplicate", "true");
    const scanned = await send("POST", "/api/suite/receipts/scan", { token: user.token, form });
    expect(scanned.status).toBe(200);
    const id = scanned.data.receipt.id;
    const image = await fetch(`http://127.0.0.1:${port}/api/suite/receipts/${id}/image`, {
      headers: { Cookie: `haulage_sid=${user.token}`, "X-Gotax-Product": "suite" },
    });
    expect(image.status).toBe(200);
    const file = await fetch(`http://127.0.0.1:${port}/api/suite/receipts/${id}/file`, {
      headers: { Cookie: `haulage_sid=${user.token}`, "X-Gotax-Product": "suite" },
    });
    expect(file.status).toBe(200);
  });
});
