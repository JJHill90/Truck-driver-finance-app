/**
 * 27 Dec 2026 shared-core audit: first-click Approve, Hub BAS 7D litres,
 * faded-scan Approve gating, toll statement totals, and fuel line totals.
 */
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const auth = require("./lib/auth");
const suite = require("./lib/suite");
const { applyFuelLineItems } = require("./lib/fuel-line-items");
const { pickBestExpenseTotal, preferTollStatementTotal } = require("./lib/expense-total");
const { applyApproveGate } = require("./lib/scan-quality");
const {
  creditFromStoredInputs,
  fuelFieldsFromConfirm,
  stampFuelCreditOnEntry,
} = require("./lib/fuel-tax-credit");
const { buildBasPack } = require("./lib/suite/bas-pack");

const enhSrc = fs.readFileSync(path.join(__dirname, "public/enhancements.js"), "utf8");
const fixtures = path.join(__dirname, "test", "fixtures");
const strongPass = "RoadSafe!99x";

const TOLL = `Gateway Motorway Tolling
Statement period 01/10/2026 to 31/10/2026
Trip Logan 13.20
Trip Gateway 18.40
Trip Airport 23.40
GST 5.00
Statement total 55.00`;

describe("27 Dec — first-click Approve", () => {
  it("does not swallow the native click and recovers a drifted pointerup", () => {
    expect(enhSrc).toMatch(/bindReliableApprovePress/);
    expect(enhSrc).toMatch(/pointerup/);
    expect(enhSrc).toMatch(/live\.click\(\)/);
    expect(enhSrc).toMatch(/dx \* dx \+ dy \* dy > 48 \* 48/);
    expect(enhSrc).toMatch(/Approve did not save/);
    expect(enhSrc).toMatch(/saving-error/);
    expect(enhSrc).toMatch(/setTimeout\(\(\) => \{\s*clearApproveSaving\(\);/);
    expect(enhSrc).not.toMatch(
      /pointerdown[\s\S]{0,220}event\.preventDefault\(\)/
    );
    expect(enhSrc).toMatch(/height: \{ ideal: 1080 \}/);
    expect(enhSrc).not.toMatch(/ideal: 3840/);
  });
});

describe("27 Dec — fuel lines, toll totals and Approve gate", () => {
  it("shows the fuel purchase total instead of the pump unit price", () => {
    const ocr = applyFuelLineItems({
      amount: 748,
      fuelType: "diesel",
      dieselLitres: 400,
      rawText: "Diesel 400.00L @ 1.870\nTOTAL 748.00",
      lineItems: [{ description: "Diesel 400.00L @ 1.870", amount: 1.87 }],
    });
    expect(ocr.lineItems[0].amount).toBe(748);
    expect(ocr.lineItems[0].amount).not.toBe(1.87);

    const litresAsAmount = applyFuelLineItems({
      amount: 86.4,
      fuelType: "diesel",
      dieselLitres: 64.2,
      rawText: "DIESEL 64.20 L\nGST $7.85\nTOTAL $86.40",
      lineItems: [{ description: "DIESEL 64.20 L", amount: 64.2 }],
    });
    expect(litresAsAmount.lineItems[0].amount).toBe(86.4);
  });

  it("prefers a toll statement total over the last trip line", () => {
    expect(preferTollStatementTotal(13.2, TOLL, [
      { description: "Trip Logan", amount: 13.2 },
      { description: "Trip Gateway", amount: 18.4 },
      { description: "Trip Airport", amount: 23.4 },
    ])).toBe(55);
    const picked = pickBestExpenseTotal({
      ocrAmount: 13.2,
      rawText: TOLL,
      lineItems: [
        { description: "Trip Logan", amount: 13.2 },
        { description: "Trip Gateway", amount: 18.4 },
        { description: "Trip Airport", amount: 23.4 },
      ],
    });
    expect(picked.amount).toBe(55);
  });

  it("blocks Approve when a faded total or GST does not reconcile", () => {
    const toll = applyApproveGate({
      amount: 13.2,
      gstAmount: 0,
      gstRegistered: true,
      vendor: "Gateway Motorway Tolling",
      rawText: TOLL,
      lineItems: [
        { description: "Trip Logan", amount: 13.2 },
        { description: "Trip Gateway", amount: 18.4 },
        { description: "Trip Airport", amount: 23.4 },
      ],
      confidence: "low",
      lowConfidence: true,
    });
    expect(toll.approveBlocked).toBe(true);
    expect(toll.approveBlockReason).toMatch(/line items|GST/i);

    const mixed = applyApproveGate({
      amount: 45,
      gstAmount: 0,
      gstRegistered: false,
      vendor: "Hartley Fresh Market",
      rawText: "TAX INVOICE\nABN 36 778 899 001\nMilk 6.00\nTOTAL 22.60",
      lineItems: [
        { description: "Milk", amount: 6 },
        { description: "Apples", amount: 4.5 },
        { description: "Yoghurt", amount: 5.5 },
        { description: "Dish soap", amount: 5.5 },
        { description: "Bin bags", amount: 1.1 },
      ],
      confidence: "low",
      lowConfidence: true,
      fieldConfidence: { amount: "low", gst: "low" },
    });
    expect(mixed.approveBlocked).toBe(true);

    const clean = applyApproveGate({
      amount: 86.4,
      gstAmount: 7.85,
      gstRegistered: true,
      vendor: "Outback Truckstop",
      rawText: "TAX INVOICE\nDiesel 64.20L\nGST 7.85\nTOTAL 86.40",
      lineItems: [{ description: "Diesel 64.20L", amount: 86.4 }],
      confidence: "medium",
    });
    expect(clean.approveBlocked).toBe(false);
  });
});

describe("27 Dec — BAS 7D diesel persistence", () => {
  it("calculates $85.20 for 400 L on public roads and fills Finish-approval gaps from the scan", () => {
    const credit = creditFromStoredInputs({
      category: "fuel",
      dieselLitres: 400,
      date: "2026-11-01",
      use: "on_road",
      fuelType: "diesel",
    });
    expect(credit.amount).toBe(85.2);

    const filled = fuelFieldsFromConfirm(
      { category: "fuel", amount: 836, date: "2026-11-01" },
      { dieselLitres: 400, fuelType: "diesel", fuelTaxCredit: { litres: 400, use: "on_road" } }
    );
    expect(filled.dieselLitres).toBe(400);
    expect(filled.fuelTaxCreditUse).toBe("on_road");
    expect(filled.fuelType).toBe("diesel");

    const entry = stampFuelCreditOnEntry({}, { ...filled, fuelTaxCredit: credit });
    expect(entry.dieselLitres).toBe(400);
    expect(entry.fuelTaxCredit.amount).toBe(85.2);
    expect(enhSrc).toMatch(/enh-await-litres/);
    expect(enhSrc).toMatch(/scan-confirm-litres/);
  });
});

describe("27 Dec — Approve HTTP saves on Hub and Suite", () => {
  let server;
  let tmp;
  let port;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "audit-27dec-"));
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

  function session(prefix) {
    const name = `${prefix}_${Date.now().toString(36)}`;
    auth.registerUser(name, strongPass, {}, `${name}@example.test`);
    return auth.createSession(name);
  }

  async function scan(base, token) {
    const buf = fs.readFileSync(path.join(fixtures, "receipt-clean.png"));
    const form = new FormData();
    form.append("file", new Blob([buf], { type: "image/png" }), "receipt-clean.png");
    form.append("mimeType", "image/png");
    form.append("filename", "receipt-clean.png");
    form.append("purpose", "expense");
    form.append("forceDuplicate", "true");
    return send("POST", `${base}/receipts/scan`, { token, form });
  }

  it("saves the first confirm and a consecutive scan without a reload", async () => {
    for (const base of ["/api/haulage", "/api/suite"]) {
      const token = session(`appr_${base.includes("suite") ? "s" : "h"}`);
      const first = await scan(base, token);
      expect(first.status, JSON.stringify(first.data).slice(0, 300)).toBe(200);
      const o1 = first.data.ocrResult || {};
      const confirm1 = await send("POST", `${base}/receipts/${first.data.receipt.id}/confirm`, {
        token,
        body: {
          confirmed: true,
          purpose: "expense",
          amount: Number(o1.amount) || 86.4,
          date: o1.date || "2026-11-01",
          vendor: o1.vendor || "Outback Truckstop",
          category: o1.suggestedCategory || "fuel",
          gstAmount: o1.gstAmount ?? o1.gst ?? 7.85,
          dieselLitres: o1.dieselLitres,
          fuelType: o1.fuelType || "diesel",
          fuelTaxCreditUse: "on_road",
        },
      });
      expect(confirm1.status, JSON.stringify(confirm1.data).slice(0, 300)).toBe(200);
      expect(confirm1.data.entry && confirm1.data.entry.id).toBeTruthy();

      const second = await scan(base, token);
      expect(second.status).toBe(200);
      const o2 = second.data.ocrResult || {};
      const confirm2 = await send("POST", `${base}/receipts/${second.data.receipt.id}/confirm`, {
        token,
        body: {
          confirmed: true,
          purpose: "expense",
          amount: Number(o2.amount) || 86.4,
          date: o2.date || "2026-11-01",
          vendor: o2.vendor || "Outback Truckstop",
          category: o2.suggestedCategory || "fuel",
          gstAmount: o2.gstAmount ?? o2.gst ?? 7.85,
          forceDuplicate: true,
        },
      });
      expect(confirm2.status, JSON.stringify(confirm2.data).slice(0, 300)).toBe(200);
    }
  });

  it("keeps diesel litres and BAS 7D $85.20 on direct Approve and Finish approval", async () => {
    const token = session("bas7d");
    const scanned = await scan("/api/haulage", token);
    expect(scanned.status).toBe(200);
    const o = scanned.data.ocrResult || {};
    const direct = await send("POST", `/api/haulage/receipts/${scanned.data.receipt.id}/confirm`, {
      token,
      body: {
        confirmed: true,
        purpose: "expense",
        amount: 836,
        date: "2026-11-01",
        vendor: o.vendor || "Outback Truckstop Roma",
        category: "fuel",
        gstAmount: 76,
        dieselLitres: 400,
        fuelType: "diesel",
        fuelTaxCreditUse: "on_road",
      },
    });
    expect(direct.status, JSON.stringify(direct.data).slice(0, 400)).toBe(200);
    expect(direct.data.entry.dieselLitres).toBe(400);
    expect(direct.data.entry.fuelTaxCreditUse).toBe("on_road");
    expect(direct.data.entry.fuelTaxCredit.amount).toBe(85.2);

    const pending = await scan("/api/haulage", token);
    expect(pending.status).toBe(200);
    const finish = await send("POST", `/api/haulage/receipts/${pending.data.receipt.id}/confirm`, {
      token,
      body: {
        confirmed: true,
        purpose: "expense",
        amount: 836,
        date: "2026-11-01",
        vendor: (pending.data.ocrResult && pending.data.ocrResult.vendor) || "Outback Truckstop Roma",
        category: "fuel",
        gstAmount: 76,
        fuelType: "diesel",
        forceDuplicate: true,
      },
    });
    expect(finish.status, JSON.stringify(finish.data).slice(0, 400)).toBe(200);
    expect(Number(finish.data.entry.dieselLitres)).toBeGreaterThan(0);
    expect(finish.data.entry.fuelTaxCredit && finish.data.entry.fuelTaxCredit.amount).toBeGreaterThan(0);

    const records = await send("GET", "/api/haulage/records", { token });
    const expenses = (records.data.expenses || []).filter((row) => !row.deletedAt);
    const pack = buildBasPack(
      { ...records.data, expenses },
      { ...(records.data.profile || {}), gstRegistered: true, financialYear: "2026-27" },
      { financialYear: "2026-27", quarter: "q2", product: "haulage" }
    );
    const box = (pack.boxes || pack.labels || []).find((row) => row && (row.id === "7D" || row.atoBox === "7D"));
    const amount = box ? Number(box.amount) : Number(pack.fuelTaxCredit && pack.fuelTaxCredit.amount);
    expect(amount).toBeGreaterThanOrEqual(85.2);
  });
});
