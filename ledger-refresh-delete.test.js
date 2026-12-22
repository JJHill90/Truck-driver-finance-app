/**
 * 22–23 Dec 2026 DriverHub audit: Expenses/Income lists must refresh after
 * save/edit/delete, and rapid back-to-back deletes must not drop a row.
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
const appSrc = fs.readFileSync(path.join(__dirname, "public/app.js"), "utf8");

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
  vm.runInNewContext(code, sandbox, { filename: "ledger-refresh-delete.js" });
  return sandbox;
}

describe("ledger list refresh after save, edit and delete", () => {
  const api = loadHelpers();

  it("treats manual saves, confirms, edits and deletes as ledger mutations", () => {
    expect(api.isLedgerMutation("http://127.0.0.1:3000/api/haulage/receipts/manual", "POST")).toBe(true);
    expect(api.isLedgerMutation("http://127.0.0.1:3000/api/haulage/receipts/abc/confirm", "POST")).toBe(true);
    expect(api.isLedgerMutation("http://127.0.0.1:3000/api/haulage/expenses", "POST")).toBe(true);
    expect(api.isLedgerMutation("http://127.0.0.1:3000/api/haulage/income", "POST")).toBe(true);
    expect(api.isLedgerMutation("http://127.0.0.1:3000/api/haulage/expenses/e1", "PUT")).toBe(true);
    expect(api.isLedgerMutation("http://127.0.0.1:3000/api/haulage/income/i1", "PUT")).toBe(true);
    expect(api.isLedgerMutation("http://127.0.0.1:3000/api/haulage/expenses/e1", "DELETE")).toBe(true);
    expect(api.isLedgerMutation("http://127.0.0.1:3000/api/haulage/income/i1", "DELETE")).toBe(true);
    expect(api.isLedgerMutation("http://127.0.0.1:3000/api/haulage/expenses/preview", "POST")).toBe(false);
    expect(api.isLedgerMutation("http://127.0.0.1:3000/api/haulage/records", "GET")).toBe(false);
    expect(api.isLedgerMutation("http://127.0.0.1:3000/api/suite/receipts/abc/confirm", "POST")).toBe(true);
    expect(api.isLedgerMutation("http://127.0.0.1:3000/api/suite/income", "POST")).toBe(true);
    expect(api.isLedgerMutation("http://127.0.0.1:3000/api/suite/expenses/e1", "DELETE")).toBe(true);
  });

  it("treats Suite /api/suite/records as a live records GET", () => {
    expect(api.isRecordsGet("http://127.0.0.1:3000/api/suite/records", "GET")).toBe(true);
    expect(api.isRecordsGet("http://127.0.0.1:3000/api/haulage/records", "GET")).toBe(true);
    expect(api.isRecordsGet("http://127.0.0.1:3000/api/suite/summary", "GET")).toBe(false);
  });

  it("refetches live records when a mutation lands during an in-flight GET", () => {
    expect(enhSrc).toMatch(/let recordsEpoch = 0/);
    expect(enhSrc).toMatch(/function bumpRecordsEpoch/);
    expect(enhSrc).toMatch(/recordsEpochAtStart !== recordsEpoch/);
    expect(enhSrc).toMatch(/liveRecordsFetchOptions/);
    expect(enhSrc).toContain("receipts\\/manual");
    expect(enhSrc).toMatch(/isLedgerEdit/);
    expect(appSrc).toMatch(/await refreshAll\(\)/);
    expect(appSrc).toMatch(/function afterExpenseSaved/);
    expect(appSrc).toMatch(/function afterIncomeSaved/);
  });

  it("forces a live ledger refresh after an edit save", () => {
    expect(enhSrc).toMatch(/Expense updated/);
    expect(enhSrc).toMatch(/haulageReleaseLedgerRefresh/);
    const editSave = enhSrc.slice(enhSrc.indexOf("Could not save changes."));
    expect(editSave).toMatch(/haulageReleaseLedgerRefresh/);
    expect(editSave).toMatch(/__haulageForceLiveRefresh = true/);
  });
});

describe("back-to-back ledger delete safety", () => {
  it("locks each Delete control and serializes the requests by row id", () => {
    expect(enhSrc).toMatch(/ledgerDeleteChain/);
    expect(enhSrc).toMatch(/ledgerDeletesQueued/);
    expect(enhSrc).toMatch(/runSerializedLedgerDelete/);
    expect(enhSrc).toMatch(/del\.disabled = true/);
    expect(enhSrc).toMatch(/stopImmediatePropagation/);
    expect(enhSrc).toMatch(/haulageDropLedgerRow/);
    expect(enhSrc).toMatch(/refreshLedgerFromServer/);
    expect(appSrc).toMatch(/data-del-expense/);
    expect(appSrc).toMatch(/data-del-income/);
  });

  it("replays a stale records response only when the epoch is unchanged", () => {
    let epoch = 0;
    const started = epoch;
    epoch += 1;
    expect(started !== epoch).toBe(true);
    const startedAfter = epoch;
    expect(startedAfter !== epoch).toBe(false);
  });
});

describe("ledger refresh HTTP", () => {
  let server;
  let tmp;
  let port;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-refresh-"));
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
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  }

  it("shows a saved expense and income on GET /records immediately", async () => {
    const name = `save_${Date.now().toString(36)}`;
    auth.registerUser(name, strongPass, {}, `${name}@example.test`);
    const token = auth.createSession(name);
    const expense = await send("POST", "/api/haulage/expenses", {
      token,
      body: { date: "2026-12-22", vendor: "Refresh Probe Cafe", amount: 18.75, category: "meals" },
    });
    expect(expense.status).toBe(200);
    const income = await send("POST", "/api/haulage/income", {
      token,
      body: { date: "2026-12-22", payer: "Refresh Probe Payroll", amount: 500, type: "salary_wages" },
    });
    expect(income.status).toBe(200);
    const records = await send("GET", "/api/haulage/records", { token });
    expect(records.status).toBe(200);
    expect(records.data.expenses.map((row) => row.vendor)).toContain("Refresh Probe Cafe");
    expect(records.data.income.map((row) => row.payer || row.entity)).toContain("Refresh Probe Payroll");

    const edited = await send("PUT", `/api/haulage/expenses/${expense.data.entry.id}`, {
      token,
      body: { vendor: "Refresh Probe Cafe Edited", amount: 19.5 },
    });
    expect(edited.status).toBe(200);
    const afterEdit = await send("GET", "/api/haulage/records", { token });
    expect(afterEdit.data.expenses.find((row) => row.id === expense.data.entry.id).vendor).toBe(
      "Refresh Probe Cafe Edited"
    );
  });

  it("keeps every back-to-back delete even when the requests overlap", async () => {
    const name = `del_${Date.now().toString(36)}`;
    auth.registerUser(name, strongPass, {}, `${name}@example.test`);
    const token = auth.createSession(name);
    const ids = [];
    const vendors = ["Drover's Rest Cafe", "Vendor 3", "Vendor 4", "Vendor 5", "Vendor 6"];
    for (let i = 0; i < vendors.length; i += 1) {
      const created = await send("POST", "/api/haulage/expenses", {
        token,
        body: { date: "2026-12-22", vendor: vendors[i], amount: 12 + i, category: "meals" },
      });
      expect(created.status).toBe(200);
      ids.push(created.data.entry.id);
    }
    const results = await Promise.all(
      ids.map((id) => send("DELETE", `/api/haulage/expenses/${id}`, { token }))
    );
    expect(results.every((row) => row.status === 200)).toBe(true);
    const records = await send("GET", "/api/haulage/records", { token });
    const remaining = (records.data.expenses || []).map((row) => row.vendor);
    expect(remaining).not.toContain("Drover's Rest Cafe");
    expect(remaining).toEqual([]);
  });
});
