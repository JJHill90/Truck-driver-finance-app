/**
 * 24 Dec 2026 GoTaxation Hub audit: approve refresh, Officeworks credit notes,
 * Pro diesel pump-band check, and Pro multi-week receipt jump.
 */
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const auth = require("./lib/auth");
const { extractCreditNoteLineItems, applyHubCreditNoteLines } = require("./lib/hub-credit-note-lines");
const {
  applyHubStationeryScanLabel,
  hubOfficeAdminLabel,
  STATIONERY_LABEL,
  LOGBOOK_LABEL,
  MENU_LABEL,
} = require("./lib/hub-stationery-category");
const { dieselPumpBandCheck, applyDieselPumpBand } = require("./lib/diesel-pump-band");
const { buildExpenseSummaryFromText } = require("./lib/local-receipt-ocr");
const { enrichOcrFromVendors } = require("./lib/vendor-enrichment");
const { officialCategoryLabel } = require("./lib/official-categories");
const { presentExpenseLabel } = require("./lib/report-present");

const enhSrc = fs.readFileSync(path.join(__dirname, "public/enhancements.js"), "utf8");
const appSrc = fs.readFileSync(path.join(__dirname, "public/app.js"), "utf8");

const OFFICEWORKS_CREDIT = `Officeworks
CREDIT NOTE
Date: 18/12/2026
A4 Copy Paper 12.00 CR
Blue Pens 8.50 CR
USB Drive 24.00 CR
GST 4.05 CR
TOTAL 44.50 CR
Refund to Visa`;

const OFFICEWORKS_LOGBOOK = `Officeworks
TAX INVOICE
National Driver Work Diary 32.00
TOTAL 32.00
GST 2.91`;

describe("24 Dec Hub — credit note lines and stationery labels", () => {
  it("extracts CR, trailing-minus and parentheses credit-note rows", () => {
    const cr = extractCreditNoteLineItems(OFFICEWORKS_CREDIT);
    expect(cr.map((row) => row.description)).toEqual(["A4 Copy Paper", "Blue Pens", "USB Drive"]);
    expect(cr.every((row) => row.amount < 0)).toBe(true);
    const minus = extractCreditNoteLineItems("Officeworks CREDIT NOTE\nA4 Copy Paper 12.00-\nTOTAL 12.00-");
    expect(minus).toHaveLength(1);
    expect(minus[0].amount).toBe(-12);
    const parens = extractCreditNoteLineItems("Officeworks CREDIT NOTE\nBlue Pens (8.50)\nTOTAL (8.50)");
    expect(parens[0].description).toMatch(/Blue Pens/);
    expect(parens[0].amount).toBe(-8.5);
  });

  it("fills missing credit-note line items after OCR", () => {
    const ocr = buildExpenseSummaryFromText(OFFICEWORKS_CREDIT);
    expect(ocr.creditNote).toBe(true);
    applyHubCreditNoteLines(ocr);
    expect((ocr.lineItems || []).filter((row) => Number(row.amount)).length).toBeGreaterThanOrEqual(3);
    expect(ocr.lineItems.some((row) => /copy paper/i.test(row.description || ""))).toBe(true);
  });

  it("labels Officeworks stationery as stationery unless logbook keywords are present", () => {
    const stationery = buildExpenseSummaryFromText(OFFICEWORKS_CREDIT);
    enrichOcrFromVendors(stationery, [], "expense", "haulage");
    applyHubStationeryScanLabel(stationery);
    expect(stationery.suggestedCategory).toBe("office_admin");
    expect(stationery.suggestedCategoryLabel).toBe(MENU_LABEL);
    expect(stationery.suggestedCategoryLabel).toBe(STATIONERY_LABEL);
    expect(stationery.suggestedCategoryLabel).not.toMatch(/Logbook\/Work Diary\/EWD/);
    expect(hubOfficeAdminLabel(OFFICEWORKS_CREDIT)).toBe(MENU_LABEL);

    const logbook = buildExpenseSummaryFromText(OFFICEWORKS_LOGBOOK);
    enrichOcrFromVendors(logbook, [], "expense", "haulage");
    applyHubStationeryScanLabel(logbook);
    expect(logbook.suggestedCategory).toBe("office_admin");
    expect(logbook.suggestedCategoryLabel).toBe(LOGBOOK_LABEL);
    expect(logbook.suggestedCategoryLabel).toBe(MENU_LABEL);
    expect(officialCategoryLabel("office_admin", "haulage")).toBe(MENU_LABEL);
    expect(presentExpenseLabel("office_admin", "haulage")).toBe(MENU_LABEL);
    expect(officialCategoryLabel("office_admin", "suite")).toBe("");
  });
});

describe("24 Dec Hub — Pro diesel pump band and week jump wiring", () => {
  it("flags diesel totals whose $/L sits outside the Australian pump band", () => {
    const bad = dieselPumpBandCheck({
      total: 86.4,
      litres: 6.42,
      fuelType: "diesel",
      category: "fuel",
      text: "Diesel 6.42L",
    });
    expect(bad.outside).toBe(true);
    expect(bad.warning).toMatch(/BAS 7D/);
    const ok = dieselPumpBandCheck({
      total: 86.4,
      litres: 64.2,
      fuelType: "diesel",
      category: "fuel",
      text: "Diesel 64.2L",
    });
    expect(ok.outside).toBe(false);
    const unleaded = dieselPumpBandCheck({
      total: 77,
      litres: 4,
      fuelType: "unleaded",
      category: "fuel",
      text: "Unleaded 4L",
    });
    expect(unleaded).toBeNull();
    const flagged = applyDieselPumpBand({
      amount: 86.4,
      dieselLitres: 6.42,
      fuelType: "diesel",
      suggestedCategory: "fuel",
      rawText: "Cedar Ridge Diesel\nDiesel 6.42L\nTOTAL 86.40",
    });
    expect(flagged.dieselPumpCheck.outside).toBe(true);
  });

  it("refreshes the Hub expense list after approve and gates Pro week jump / litres check", () => {
    expect(enhSrc).toMatch(/wrapAfterExpenseSavedReliable/);
    expect(enhSrc).toMatch(/haulageApplyConfirmedReceipt/);
    expect(enhSrc).toMatch(/Jump to receipt week/);
    expect(enhSrc).toMatch(/haulageOfferReceiptWeekJump/);
    expect(enhSrc).toMatch(/Check diesel litres before BAS 7D/);
    expect(enhSrc).toMatch(/observe\(box, \{ childList: true \}\)/);
    expect(enhSrc).not.toMatch(/if \(ocr && ocr\.dieselPumpCheck\) return ocr\.dieselPumpCheck/);
    expect(enhSrc).toMatch(/hubPaidTier/);
    expect(enhSrc).toMatch(/height: \{ ideal: 1080 \}/);
    expect(appSrc).toMatch(/function afterExpenseSaved/);
    expect(appSrc).toMatch(/await refreshAll\(\)/);
  });
});

describe("24 Dec Hub — confirm writes the expense onto GET /records", () => {
  let server;
  let tmp;
  let port;
  const strongPass = "RoadSafe!99x";

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hub-dec24-"));
    auth.setDataDirForTests(tmp);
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

  it("returns the approved expense on the next live records query", async () => {
    const name = `hub24_${Date.now().toString(36)}`;
    auth.registerUser(name, strongPass, {}, `${name}@example.test`);
    const token = auth.createSession(name);
    for (let i = 0; i < 4; i += 1) {
      const created = await send("POST", "/api/haulage/expenses", {
        token,
        body: { date: "2026-12-22", vendor: `Week row ${i + 1}`, amount: 10 + i, category: "meals" },
      });
      expect(created.status).toBe(200);
    }
    const fifth = await send("POST", "/api/haulage/expenses", {
      token,
      body: {
        date: "2026-12-23",
        vendor: "Approve Refresh Cafe",
        amount: 18.4,
        category: "meals",
      },
    });
    expect(fifth.status).toBe(200);
    const records = await send("GET", "/api/haulage/records", { token });
    expect(records.status).toBe(200);
    expect(records.data.expenses).toHaveLength(5);
    expect(records.data.expenses.some((row) => row.vendor === "Approve Refresh Cafe")).toBe(true);
  });
});
