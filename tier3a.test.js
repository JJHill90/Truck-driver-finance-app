/**
 * Tier 3A — ledger refresh, idempotent delete, BAS quarter races,
 * forecast entitlements, OCR pass cap, and inline PDF preview.
 */
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const auth = require("./lib/auth");
const suite = require("./lib/suite");
const { isPro, resolveEntitlements } = require("./lib/entitlements");
const { ocrPassShouldStop, OCR_PASS_BUDGET_MS } = require("./lib/local-receipt-ocr");
const { prepReceiptImages, SCAN_LONG_EDGE } = require("./lib/receipt-image-prep");

const strongPass = "RoadSafe!99x";
const appSrc = fs.readFileSync(path.join(__dirname, "public/app.js"), "utf8");
const enhSrc = fs.readFileSync(path.join(__dirname, "public/enhancements.js"), "utf8");

function tinyPdf() {
  const body = "TAX INVOICE\nHarbour Freight\nTotal 88.00\n";
  return Buffer.from(
    `%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R>>endobj\n4 0 obj<</Length ${body.length + 20}>>stream\nBT /F1 12 Tf 20 160 Td (${body.replace(/\n/g, ") Tj T* (")}) Tj ET\nendstream\nendobj\nxref\n0 5\ntrailer<</Size 5/Root 1 0 R>>\n%%EOF\n`
  );
}

describe("tier 3A client state", () => {
  it("refreshes the ledger after save, approve, discard and delete and blocks a second delete", () => {
    expect(appSrc).toMatch(/function releaseLedgerRefresh/);
    expect(appSrc).toMatch(/__haulageForceLiveRefresh = true/);
    expect(appSrc).toMatch(/const ledgerDeletesInFlight = new Set\(\)/);
    expect(appSrc).toMatch(/function deleteLedgerEntry/);
    expect(appSrc).toMatch(/function unmountApproveCard/);
    expect(appSrc).toMatch(/X-Haulage-Live-Records/);
    expect(enhSrc).toMatch(/if \(window\.__haulageForceLiveRefresh\) return false/);
    expect(enhSrc).toMatch(/isLedgerDelete/);
    expect(enhSrc).toMatch(/haulageClearApproveSurfaces/);
    expect(enhSrc).toMatch(/discardBtn\.disabled = true/);
  });

  it("discards a stale BAS quarter response", () => {
    expect(enhSrc).toMatch(/let basRequestSeq = 0/);
    expect(enhSrc).toMatch(/basAbort = new AbortController\(\)/);
    expect(enhSrc).toMatch(/basAbort\.abort\(\)/);
    expect(enhSrc).toMatch(/if \(seq !== basRequestSeq\) return/);
    expect(enhSrc).toMatch(/quarterAtRequest/);
    expect(enhSrc).toMatch(/basQuarterSelect\.dataset\.loaded = "1"/);
    let seq = 0;
    const begin = (quarter) => {
      seq += 1;
      return { id: seq, quarter };
    };
    const first = begin("q1");
    const second = begin("q2");
    const accept = (ticket, current) => ticket.id === seq && ticket.quarter === current;
    expect(accept(first, "q2")).toBe(false);
    expect(accept(second, "q2")).toBe(true);
  });

  it("does not request forecast for a known free account", () => {
    expect(appSrc).toMatch(/function viewerMayUseForecast/);
    expect(appSrc).toMatch(/if \(!\(await viewerMayUseForecast\(\)\)\) return/);
    expect(appSrc).toMatch(/ent\.canUseForecast/);
    expect(enhSrc).toMatch(/window\.__haulageForecastAccess = Boolean/);
    expect(enhSrc).toMatch(/window\.__haulageForecastAccess = null/);
  });

  it("previews an uploaded PDF inline and never as a downloading iframe", () => {
    expect(appSrc).toMatch(/function showPdfPreviewPlaceholder/);
    expect(appSrc).toMatch(/pdf-preview-note/);
    expect(appSrc).not.toMatch(/iframe class="pdf-preview"/);
    expect(enhSrc).toMatch(/pdf-preview-note/);
    expect(enhSrc).not.toMatch(/iframe class="pdf-preview"/);
    expect(enhSrc).not.toMatch(/\/receipts\/\$\{encodeURIComponent\(data\.receipt\.id\)\}\/file/);
    expect(enhSrc).toMatch(/height: \{ ideal: 1080 \}/);
  });
});

describe("tier 3A OCR pass cap", () => {
  it("stops a blank image after two empty reads and keeps going when text is present", () => {
    expect(OCR_PASS_BUDGET_MS).toBeGreaterThan(0);
    expect(ocrPassShouldStop({ recognizes: 0, letters: 0, hasAmount: false })).toBe(false);
    expect(
      ocrPassShouldStop({ recognizes: 1, winnerScore: 5, letters: 40, hasAmount: true, elapsedMs: 500 })
    ).toBe(true);
    expect(
      ocrPassShouldStop({ recognizes: 2, winnerScore: 0, letters: 4, hasAmount: false, elapsedMs: 4000 })
    ).toBe(true);
    expect(
      ocrPassShouldStop({ recognizes: 2, winnerScore: 1, letters: 80, hasAmount: false, elapsedMs: 3000 })
    ).toBe(true);
    expect(
      ocrPassShouldStop({ recognizes: 2, winnerScore: 3, letters: 80, hasAmount: true, elapsedMs: 3000 })
    ).toBe(false);
    expect(
      ocrPassShouldStop({ recognizes: 3, winnerScore: 2, letters: 80, hasAmount: true, elapsedMs: OCR_PASS_BUDGET_MS })
    ).toBe(true);
    expect(ocrPassShouldStop({ fast: true, recognizes: 2, winnerScore: 1, letters: 30, hasAmount: false })).toBe(
      true
    );
    expect(ocrPassShouldStop({ recognizes: 4, winnerScore: 3, letters: 90, hasAmount: true, elapsedMs: 1000 })).toBe(
      false
    );
  });

  it("builds only the requested number of contrast copies under the scan long edge", async () => {
    const file = fs.readFileSync(path.join(__dirname, "test/fixtures/receipt-clean.png"));
    const one = await prepReceiptImages(file, { limit: 1 });
    const three = await prepReceiptImages(file, { limit: 3 });
    expect(one).toHaveLength(1);
    expect(three).toHaveLength(3);
    expect(SCAN_LONG_EDGE).toBeLessThanOrEqual(1600);
  });
});

describe("tier 3A forecast entitlement", () => {
  const now = new Date("2026-08-15T12:00:00Z");

  it("keeps Pro for an admin and for a past-due subscription still inside the period", () => {
    expect(isPro({ isAdmin: true, plan: "free" }, now)).toBe(true);
    expect(
      isPro(
        {
          subscriptionStatus: "past_due",
          currentPeriodEnd: "2026-09-01T00:00:00Z",
          plan: "pro",
        },
        now
      )
    ).toBe(true);
    expect(
      isPro(
        {
          subscriptionStatus: "past_due",
          currentPeriodEnd: "2026-07-01T00:00:00Z",
        },
        now
      )
    ).toBe(false);
    const ent = resolveEntitlements({ isAdmin: true, plan: "free" }, { receipts: [] }, now);
    expect(ent.canUseForecast).toBe(true);
    expect(ent.isAdmin).toBe(true);
  });
});

describe("tier 3A HTTP", () => {
  let server;
  let tmp;
  let port;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tier3a-"));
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

  function sessionFor(username) {
    return auth.createSession(username);
  }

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
    return { status: res.status, data, headers: res.headers };
  }

  it("deletes an expense twice without 400 and still rejects guests and other drivers", async () => {
    const owner = `owner_${Date.now().toString(36)}`;
    const other = `other_${Date.now().toString(36)}`;
    auth.registerUser(owner, strongPass, {}, `${owner}@example.test`);
    auth.registerUser(other, strongPass, {}, `${other}@example.test`);
    const ownerToken = sessionFor(owner);
    const otherToken = sessionFor(other);
    const created = await send("POST", "/api/haulage/expenses", {
      token: ownerToken,
      body: { date: "2026-08-02", vendor: "Cedar Ridge", amount: 40, category: "fuel" },
    });
    expect(created.status).toBe(200);
    const id = created.data.entry.id;
    const first = await send("DELETE", `/api/haulage/expenses/${id}`, { token: ownerToken });
    const second = await send("DELETE", `/api/haulage/expenses/${id}`, { token: ownerToken });
    expect(first.status).toBe(200);
    expect(first.data.alreadyDeleted).toBe(false);
    expect(second.status).toBe(200);
    expect(second.data.alreadyDeleted).toBe(true);
    expect(second.data.error).toBeUndefined();

    const guest = await send("DELETE", `/api/haulage/expenses/${id}`);
    expect(guest.status).toBe(403);

    const stranger = await send("DELETE", `/api/haulage/expenses/${id}`, { token: otherToken });
    expect(stranger.status).toBe(404);

    const income = await send("POST", "/api/haulage/income", {
      token: ownerToken,
      body: { date: "2026-08-03", payer: "Betts", amount: 500, type: "salary_wages" },
    });
    expect(income.status).toBe(200);
    const incomeId = income.data.entry.id;
    await send("POST", "/api/haulage/income/reconcile", {
      token: ownerToken,
      body: { ids: [incomeId] },
    });
    const locked = await send("DELETE", `/api/haulage/income/${incomeId}`, { token: ownerToken });
    expect(locked.status).toBe(409);
    expect(locked.data.code).toBe("reconciled");
  });

  it("serves forecast to admin and Pro accounts and blocks a free account", async () => {
    const adminToken = sessionFor(auth.envAdminUsername());
    const adminForecast = await send("GET", "/api/haulage/forecast?mode=realtime", { token: adminToken });
    expect(adminForecast.status).toBe(200);
    expect(adminForecast.data.code).not.toBe("PRO_REQUIRED");
    expect(adminForecast.data.projected).toBeTruthy();

    const proName = `pro_${Date.now().toString(36)}`;
    auth.registerUser(proName, strongPass, {}, `${proName}@example.test`);
    auth.updateBilling(proName, {
      plan: "pro",
      subscriptionStatus: "past_due",
      currentPeriodEnd: "2026-12-31T00:00:00.000Z",
      stripeSubscriptionId: "sub_tier3a",
    });
    const proForecast = await send("GET", "/api/haulage/forecast?mode=realtime", {
      token: sessionFor(proName),
    });
    expect(proForecast.status).toBe(200);
    expect(proForecast.data.projected).toBeTruthy();

    const freeName = `free_${Date.now().toString(36)}`;
    auth.registerUser(freeName, strongPass, {}, `${freeName}@example.test`);
    const freeForecast = await send("GET", "/api/haulage/forecast?mode=realtime", {
      token: sessionFor(freeName),
    });
    expect(freeForecast.status).toBe(402);
    expect(freeForecast.data.code).toBe("PRO_REQUIRED");

    const suiteAdmin = await send("GET", "/api/suite/forecast?mode=realtime", { token: adminToken });
    expect(suiteAdmin.status).toBe(200);
    expect(suiteAdmin.data.projected).toBeTruthy();
  });

  it("serves an uploaded income PDF inline unless the driver asks to download it", async () => {
    const name = `pdf_${Date.now().toString(36)}`;
    auth.registerUser(name, strongPass, {}, `${name}@example.test`);
    const token = sessionFor(name);
    const pdf = tinyPdf();
    const scan = await send("POST", "/api/haulage/receipts/scan", {
      token,
      body: {
        imageBase64: `data:application/pdf;base64,${pdf.toString("base64")}`,
        mimeType: "application/pdf",
        filename: "client-invoice.pdf",
        purpose: "income",
        forceDuplicate: true,
      },
    });
    expect(scan.status).toBe(200);
    expect(scan.data.receipt && scan.data.receipt.id).toBeTruthy();
    const id = scan.data.receipt.id;
    const inline = await fetch(`http://127.0.0.1:${port}/api/haulage/receipts/${id}/file`, {
      headers: { Cookie: `haulage_sid=${token}` },
    });
    expect(inline.status).toBe(200);
    expect(inline.headers.get("content-disposition")).toMatch(/^inline;/i);
    expect(inline.headers.get("content-disposition")).not.toMatch(/attachment/i);
    const download = await fetch(
      `http://127.0.0.1:${port}/api/haulage/receipts/${id}/file?download=1`,
      { headers: { Cookie: `haulage_sid=${token}` } }
    );
    expect(download.headers.get("content-disposition")).toMatch(/attachment/i);
  }, 30000);
});
