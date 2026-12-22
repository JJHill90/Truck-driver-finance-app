/**
 * 22–23 Dec 2026 Suite audit: Approve-to-ledger, immediate Income/Expense
 * list refresh, and rapid back-to-back deletes on /api/suite.
 */
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const vm = require("vm");
const auth = require("./lib/auth");
const suite = require("./lib/suite");

const strongPass = "RoadSafe!99x";
const enhSrc = fs.readFileSync(path.join(__dirname, "public/enhancements.js"), "utf8");
const fixtures = path.join(__dirname, "test", "fixtures");

function extractFunction(src, name) {
  const marker = `function ${name}`;
  const start = src.indexOf(marker);
  if (start < 0) throw new Error(`missing ${name}`);
  let i = src.indexOf("{", start);
  let depth = 0;
  let quote = null;
  let escaped = false;
  for (let j = i; j < src.length; j += 1) {
    const ch = src[j];
    if (quote) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return src.slice(start, j + 1);
    }
  }
  throw new Error(`unterminated ${name}`);
}

function loadHelpers() {
  const names = ["isRecordsGet", "isLedgerMutation", "recordsGetUsesLiveBody"];
  const code = `${names.map((name) => extractFunction(enhSrc, name)).join("\n")}\n${names
    .map((name) => `this.${name} = ${name};`)
    .join("\n")}`;
  const sandbox = {};
  vm.runInNewContext(code, sandbox, { filename: "suite-ledger-reliability.js" });
  return sandbox;
}

describe("Suite ledger client guards", () => {
  const api = loadHelpers();

  it("recognises Suite records GETs so a late response cannot rewind a save", () => {
    expect(api.isRecordsGet("http://127.0.0.1:3000/api/suite/records", "GET")).toBe(true);
    expect(api.isRecordsGet("https://gotaxationsuite.com/api/suite/records?financialYear=2026-27", "GET")).toBe(
      true
    );
    expect(
      api.recordsGetUsesLiveBody(
        "http://127.0.0.1:3000/api/suite/records",
        "GET",
        { headers: { "X-Haulage-Live-Records": "1" } },
        false
      )
    ).toBe(true);
  });

  it("wraps Approve and Income save so Suite lists update without a reload", () => {
    expect(enhSrc).toMatch(/haulageSuiteLedgerReliability/);
    expect(enhSrc).toMatch(/finalizeScannedTotals\.__haulageSuiteApproveWrapped/);
    expect(enhSrc).toMatch(/afterIncomeSaved\.__haulageSuiteIncomeWrapped/);
    expect(enhSrc).toMatch(/haulageApplyConfirmedReceipt/);
    expect(enhSrc).toMatch(/This scan is no longer open for approval/);
    expect(enhSrc).toMatch(/Approve did not save/);
    expect(enhSrc).toMatch(/ledgerDeleteChain/);
    expect(enhSrc).toMatch(/runSerializedLedgerDelete/);
    expect(enhSrc).toContain("/api\\/(?:haulage|suite)\\/records");
    expect(enhSrc).toMatch(/revealWeek\("haulage-gallery-week-expense"\)/);
    expect(enhSrc).toMatch(/haulageRevealReceiptPhoto\(entry\.receiptId\)/);
  });
});

describe("Suite Approve, refresh and delete HTTP", () => {
  let server;
  let tmp;
  let port;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "suite-ledger-"));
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

  function suiteSession(prefix) {
    const name = `${prefix}_${Date.now().toString(36)}`;
    auth.registerUser(name, strongPass, {}, `${name}@example.test`);
    return auth.createSession(name);
  }

  it("approves a Suite scan onto the expense ledger and clears Needs approval", async () => {
    const token = suiteSession("approve");
    const buf = fs.readFileSync(path.join(fixtures, "receipt-clean.png"));
    const form = new FormData();
    form.append("file", new Blob([buf], { type: "image/png" }), "receipt-clean.png");
    form.append("mimeType", "image/png");
    form.append("filename", "23_iso_date_parking.png");
    form.append("purpose", "expense");
    form.append("forceDuplicate", "true");
    const scanned = await send("POST", "/api/suite/receipts/scan", { token, form });
    expect(scanned.status, JSON.stringify(scanned.data).slice(0, 400)).toBe(200);
    const receiptId = scanned.data.receipt && scanned.data.receipt.id;
    expect(receiptId).toBeTruthy();
    const o = scanned.data.ocrResult || {};
    const before = await send("GET", "/api/suite/records", { token });
    const pending = (before.data.receipts || []).find((row) => row.id === receiptId);
    expect(pending && pending.awaitingConfirm).toBe(true);

    const confirm = await send("POST", `/api/suite/receipts/${receiptId}/confirm`, {
      token,
      body: {
        confirmed: true,
        purpose: "expense",
        amount: Number(o.amount) || 16.5,
        date: o.date || "2026-10-20",
        vendor: o.vendor || "CityPark Brisbane",
        category: o.suggestedCategory || "parking_tolls",
        gstAmount: o.gstAmount ?? o.gst ?? 1.5,
      },
    });
    expect(confirm.status, JSON.stringify(confirm.data).slice(0, 400)).toBe(200);
    expect(confirm.data.entry && confirm.data.entry.id).toBeTruthy();

    const after = await send("GET", "/api/suite/records", { token });
    expect((after.data.expenses || []).some((row) => row.id === confirm.data.entry.id)).toBe(true);
    const savedReceipt = (after.data.receipts || []).find((row) => row.id === receiptId);
    expect(savedReceipt.awaitingConfirm).toBe(false);
    expect(savedReceipt.linkedExpenseId).toBe(confirm.data.entry.id);

    const summary = await send("GET", "/api/suite/summary?financialYear=2026-27", { token });
    expect(summary.status).toBe(200);
    expect(Number(summary.data.expenses && summary.data.expenses.grossTotal)).toBeGreaterThan(0);
  }, 90000);

  it("returns a clear error when Suite Approve is rejected", async () => {
    const token = suiteSession("reject");
    const buf = fs.readFileSync(path.join(fixtures, "receipt-clean.png"));
    const form = new FormData();
    form.append("file", new Blob([buf], { type: "image/png" }), "receipt-clean.png");
    form.append("mimeType", "image/png");
    form.append("filename", "receipt-clean.png");
    form.append("purpose", "expense");
    form.append("forceDuplicate", "true");
    const scanned = await send("POST", "/api/suite/receipts/scan", { token, form });
    expect(scanned.status).toBe(200);
    const receiptId = scanned.data.receipt.id;
    const rejected = await send("POST", `/api/suite/receipts/${receiptId}/confirm`, {
      token,
      body: {
        confirmed: true,
        purpose: "expense",
        amount: 16.5,
        date: "2010-01-15",
        vendor: "CityPark Brisbane",
        category: "parking_tolls",
      },
    });
    expect(rejected.status).toBeGreaterThanOrEqual(400);
    expect(String(rejected.data.error || rejected.data.code || "")).toMatch(/date|financial year|outside/i);
    const records = await send("GET", "/api/suite/records", { token });
    const pending = (records.data.receipts || []).find((row) => row.id === receiptId);
    expect(pending && pending.awaitingConfirm).toBe(true);
  }, 90000);

  it("shows Suite income and expenses on GET /records immediately after save, edit and delete", async () => {
    const token = suiteSession("refresh");
    const expense = await send("POST", "/api/suite/expenses", {
      token,
      body: { date: "2026-12-22", vendor: "Suite Refresh Cafe", amount: 18.75, category: "meals" },
    });
    expect(expense.status).toBe(200);
    const income = await send("POST", "/api/suite/income", {
      token,
      body: {
        date: "2026-12-22",
        payer: "Suite Refresh Payroll",
        entity: "Suite Refresh Payroll",
        amount: 500,
        netPay: 500,
        grossTotal: 500,
        type: "salary_wages",
      },
    });
    expect(income.status, JSON.stringify(income.data)).toBe(200);

    const records = await send("GET", "/api/suite/records", { token });
    expect(records.data.expenses.map((row) => row.vendor)).toContain("Suite Refresh Cafe");
    expect(records.data.income.map((row) => row.payer || row.entity)).toContain("Suite Refresh Payroll");

    const editedIncome = await send("PUT", `/api/suite/income/${income.data.entry.id}`, {
      token,
      body: { amount: 520, netPay: 520 },
    });
    expect(editedIncome.status).toBe(200);
    const afterEdit = await send("GET", "/api/suite/records", { token });
    expect(afterEdit.data.income.find((row) => row.id === income.data.entry.id).amount).toBe(520);

    const delIncome = await send("DELETE", `/api/suite/income/${income.data.entry.id}`, { token });
    expect(delIncome.status).toBe(200);
    const delExpense = await send("DELETE", `/api/suite/expenses/${expense.data.entry.id}`, { token });
    expect(delExpense.status).toBe(200);
    const afterDelete = await send("GET", "/api/suite/records", { token });
    expect((afterDelete.data.income || []).map((row) => row.id)).not.toContain(income.data.entry.id);
    expect((afterDelete.data.expenses || []).map((row) => row.id)).not.toContain(expense.data.entry.id);
  });

  it("keeps every Suite expense and income row when deletes overlap", async () => {
    const token = suiteSession("del");
    const expenseIds = [];
    const incomeIds = [];
    const vendors = [
      ["Drover's Rest Cafe", 12],
      ["City Servo", 20],
      ["Vendor 4", 31],
    ];
    for (const [vendor, amount] of vendors) {
      const created = await send("POST", "/api/suite/expenses", {
        token,
        body: { date: "2026-12-22", vendor, amount, category: "meals" },
      });
      expect(created.status).toBe(200);
      expenseIds.push(created.data.entry.id);
    }
    const payers = [
      ["Suite Payroll A", 200],
      ["Suite Payroll B", 240],
    ];
    for (const [payer, amount] of payers) {
      const created = await send("POST", "/api/suite/income", {
        token,
        body: {
          date: "2026-12-22",
          payer,
          entity: payer,
          amount,
          netPay: amount,
          type: "salary_wages",
        },
      });
      expect(created.status).toBe(200);
      incomeIds.push(created.data.entry.id);
    }

    const expenseDeletes = await Promise.all(
      expenseIds.slice(0, 2).map((id) => send("DELETE", `/api/suite/expenses/${id}`, { token }))
    );
    const incomeDeletes = await Promise.all(
      incomeIds.map((id) => send("DELETE", `/api/suite/income/${id}`, { token }))
    );
    expect(expenseDeletes.every((row) => row.status === 200)).toBe(true);
    expect(incomeDeletes.every((row) => row.status === 200)).toBe(true);

    const records = await send("GET", "/api/suite/records", { token });
    const remainingExpenses = (records.data.expenses || []).map((row) => row.vendor);
    expect(remainingExpenses).toContain("Vendor 4");
    expect(remainingExpenses).not.toContain("City Servo");
    expect(remainingExpenses).not.toContain("Drover's Rest Cafe");
    expect(records.data.income || []).toEqual([]);
  });
});
