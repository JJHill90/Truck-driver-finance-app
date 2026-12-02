const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const { lookupAbn } = require("./lib/abr-lookup");
const { runWithinScanBudget } = require("./lib/scan-budget");

const TINY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function cookiePair(res) {
  const raw = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  const line = raw[0] || res.headers.get("set-cookie") || "";
  return String(line).split(";")[0];
}

describe("scan response budget", () => {
  let server;
  let port;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "scan-budget-"));
  const auth = require("./lib/auth");

  beforeAll(async () => {
    process.env.SCAN_RESPONSE_BUDGET_MS = "40";
    global.__haulageExtractReceiptData = () =>
      new Promise((resolve) => {
        setTimeout(
          () =>
            resolve({
              documentType: "income",
              amount: 88,
              confidence: "medium",
              ocrSource: "test",
              rawText: "TOTAL 88.00",
              date: "2026-11-01",
            }),
          150
        );
      });
    auth.setDataDirForTests(tmp);
    const { app } = require("./server");
    server = await new Promise((resolve) => {
      const listening = http.createServer(app);
      listening.listen(0, "127.0.0.1", () => resolve(listening));
    });
    port = server.address().port;
  });

  afterAll(async () => {
    delete process.env.SCAN_RESPONSE_BUDGET_MS;
    delete global.__haulageExtractReceiptData;
    if (server) await new Promise((resolve) => server.close(resolve));
    auth.setDataDirForTests(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("returns ocrPending inside the budget and keeps a single receipt", async () => {
    const name = `budget_${Date.now().toString(36)}`;
    auth.registerUser(name, "RoadSafe!99x", {}, `${name}@example.test`);
    const login = await fetch(`http://127.0.0.1:${port}/api/haulage/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: name, password: "RoadSafe!99x" }),
    });
    expect(login.status).toBe(200);
    const cookie = cookiePair(login);
    const started = Date.now();
    const res = await fetch(`http://127.0.0.1:${port}/api/haulage/receipts/scan`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        imageBase64: TINY_PNG,
        mimeType: "image/png",
        filename: "payslip.png",
        purpose: "income",
      }),
    });
    const body = await res.json();
    expect(Date.now() - started).toBeLessThan(500);
    expect(res.status).toBe(200);
    expect(body.ocrPending).toBe(true);
    expect(body.receipt && body.receipt.id).toBeTruthy();

    await new Promise((resolve) => setTimeout(resolve, 250));
    const again = await fetch(
      `http://127.0.0.1:${port}/api/haulage/receipts/${encodeURIComponent(body.receipt.id)}`,
      { headers: { cookie } }
    );
    const stored = await again.json();
    expect(stored.ocrPending).toBe(false);
    expect(Number(stored.ocrResult.amount)).toBe(88);
    const records = await fetch(`http://127.0.0.1:${port}/api/haulage/records`, { headers: { cookie } });
    const listed = await records.json();
    const rows = (listed.receipts || listed.records && listed.records.receipts) || [];
    expect(rows.filter((row) => row && row.id === body.receipt.id)).toHaveLength(1);
    expect(rows.length).toBe(1);
  });
});

describe("ABR lookup timeout", () => {
  const previous = process.env.ABR_GUID;

  afterEach(() => {
    if (previous == null) delete process.env.ABR_GUID;
    else process.env.ABR_GUID = previous;
  });

  it("treats a hung ABR response as no data", async () => {
    process.env.ABR_GUID = "test-guid";
    const started = Date.now();
    const result = await lookupAbn("53004085616", {
      fetch: (_url, opts) =>
        new Promise((_resolve, reject) => {
          const signal = opts && opts.signal;
          if (signal && signal.aborted) {
            reject(signal.reason || new Error("aborted"));
            return;
          }
          if (signal) {
            signal.addEventListener("abort", () => reject(signal.reason || new Error("aborted")), { once: true });
          }
        }),
    });
    expect(result).toBeNull();
    expect(Date.now() - started).toBeLessThan(5000);
  }, 8000);
});

describe("scan budget helper", () => {
  it("applies a late result to the receipt saved at the deadline", async () => {
    const saved = [];
    const outcome = await runWithinScanBudget(
      () => new Promise((resolve) => setTimeout(() => resolve({ amount: 42 }), 60)),
      {
        budgetMs: 15,
        onTimeout() {
          saved.push({ id: "r1", amount: null });
          return "r1";
        },
        onLate(value) {
          const row = saved.find((item) => item.id === "r1");
          row.amount = value.amount;
        },
      }
    );
    expect(outcome.timedOut).toBe(true);
    expect(saved).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(saved).toEqual([{ id: "r1", amount: 42 }]);
  });
});

describe("PDF client wait", () => {
  const enhancements = fs.readFileSync(path.join(__dirname, "public/enhancements.js"), "utf8");
  const app = fs.readFileSync(path.join(__dirname, "public/app.js"), "utf8");

  it("waits past the server budget and explains an abort", () => {
    expect(enhancements).toMatch(/PDF_SCAN_TIMEOUT_MS = 35000/);
    expect(enhancements).toMatch(/looksPdf \? PDF_SCAN_TIMEOUT_MS : 55000/);
    expect(enhancements).toMatch(
      /Server is busy — your file may still have saved\. Check Needs approval before re-uploading\./
    );
    expect(app).toMatch(
      /Server is busy — your file may still have saved\. Check Needs approval before re-uploading\./
    );
  });
});
