/**
 * 29 Dec 2026 GoTaxation Hub audit: EOFY labels, suiteEntryUrl, toll scans,
 * stationery labels, gallery defaults, BAS 1B note, and the Pro toll deduplicator.
 */
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const auth = require("./lib/auth");
const { suiteEntryUrl, siblingPublicUrl, productMeta } = require("./lib/suite/product");
const { mapExpenseSchedule, stampReport } = require("./lib/ato-return-labels");
const { buildAccountantReport } = require("./lib/tax-calculator");
const { alignLedgerSummary } = require("./lib/ledger-figures");
const { buildLodgementBrief } = require("./lib/accountant-brief");
const { buildExpenseSummaryFromText, guessPrintedExtras } = require("./lib/local-receipt-ocr");
const { repairScanFields, isCalendarYearToken, sanitizeReceiptNumber } = require("./lib/scan-field-repair");
const { pickBestExpenseTotal, preferTollStatementTotal } = require("./lib/expense-total");
const { applyApproveGate, applyLineItemTotalCheck } = require("./lib/scan-quality");
const { enrichOcrFromVendors } = require("./lib/vendor-enrichment");
const { applyHubStationeryScanLabel, MENU_LABEL } = require("./lib/hub-stationery-category");
const { officialCategoryLabel } = require("./lib/official-categories");
const { presentExpenseLabel } = require("./lib/report-present");
const {
  parseTollTrips,
  buildHubTollDedup,
  markTollDedupReviewed,
} = require("./lib/hub-toll-dedup");

const enhSrc = fs.readFileSync(path.join(__dirname, "public/enhancements.js"), "utf8");
const suiteJs = fs.readFileSync(path.join(__dirname, "public/suite.js"), "utf8");

const DOC15 = `Gateway Tolling Pty Ltd
Tax Invoice
Statement period 01/10/2026 to 31/10/2026
Date 31/10/2026
Trip 02/10/2026 Gateway Bridge 8.40
Trip 09/10/2026 Logan Motorway 13.20
Trip 16/10/2026 Airport Link 18.40
GST 3.64
TOTAL 40.00`;

const DOC43_FADED = `Eastern Motorway tolls
Trip Logan 13.20
Trip Gateway 18.40
Trip Airport 23.40
GST 0.00`;

const TOLL_LINES = [
  { description: "Trip Logan", amount: 13.2 },
  { description: "Trip Gateway", amount: 18.4 },
  { description: "Trip Airport", amount: 23.4 },
];

function hubReport(expenses, profile = {}) {
  const records = {
    profile: {
      financialYear: "2026-27",
      driverType: "long_haul",
      annualSalary: 90000,
      name: "Alex Driver",
      ...profile,
    },
    expenses,
    income: [
      {
        id: "i1",
        date: "2026-08-04",
        type: profile.driverType === "owner_driver" ? "remittance_owner" : "salary_wages",
        amount: 2000,
      },
    ],
    receipts: [],
  };
  const report = buildAccountantReport(records, records.profile);
  alignLedgerSummary(report.summary, records, records.profile, "haulage");
  stampReport(report, records.profile, "haulage");
  return { records, report };
}

describe("29 Dec — suiteEntryUrl", () => {
  const prev = { ...process.env };

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in prev)) delete process.env[key];
    }
    Object.assign(process.env, prev);
  });

  it("does not double /suite when SUITE_PUBLIC_URL already includes the path", () => {
    process.env.APP_PRODUCT = "haulage";
    process.env.SUITE_PUBLIC_URL = "https://go-taxation-suite.onrender.com/suite";
    expect(suiteEntryUrl()).toBe("https://go-taxation-suite.onrender.com/suite/");
    expect(suiteEntryUrl()).not.toMatch(/\/suite\/suite\/?$/);
    expect(siblingPublicUrl()).toBe("https://go-taxation-suite.onrender.com");
    expect(productMeta({ headers: {} }).suiteEntryUrl).toBe(
      "https://go-taxation-suite.onrender.com/suite/"
    );

    process.env.SUITE_PUBLIC_URL = "https://go-taxation-suite.onrender.com/suite/";
    expect(suiteEntryUrl()).toBe("https://go-taxation-suite.onrender.com/suite/");
  });
});

describe("29 Dec — EOFY and lodgement return labels", () => {
  it("maps Hub employee categories to the matching ATO labels and Expenses-page names", () => {
    expect(mapExpenseSchedule("fuel", "D2 – Work-related travel expenses", { product: "haulage" }).label).toBe(
      "D2 Work-related travel expenses"
    );
    expect(
      mapExpenseSchedule("repairs_maintenance", "D2 – Work-related travel expenses", { product: "haulage" }).code
    ).toBe("D2");
    expect(mapExpenseSchedule("parking_tolls", "D1 or D2", { product: "haulage" }).code).toBe("D2");
    expect(mapExpenseSchedule("meals", "D5 – Travel", { product: "haulage" }).code).toBe("D2");
    expect(mapExpenseSchedule("other_work", "D5 – Other work-related", { product: "haulage" }).code).toBe("D5");
    expect(mapExpenseSchedule("clothing_protective", "D3 – Work-related clothing", { product: "haulage" }).code).toBe(
      "D3"
    );
    expect(mapExpenseSchedule("fuel", "D1 – Work-related car expenses", { product: "suite" }).code).toBe("D1");

    const { records, report } = hubReport([
      { id: "e1", date: "2026-08-02", category: "fuel", amount: 200, description: "Diesel" },
      { id: "e2", date: "2026-08-02", category: "repairs_maintenance", amount: 150, description: "Repair" },
      { id: "e3", date: "2026-08-03", category: "parking_tolls", amount: 55, description: "Toll" },
      { id: "e4", date: "2026-08-03", category: "meals", amount: 28, description: "Meal" },
      { id: "e5", date: "2026-08-04", category: "other_work", amount: 40, description: "Other" },
    ]);
    const byCat = Object.fromEntries(
      report.summary.expenses.breakdown.map((row) => [row.category, row])
    );
    expect(byCat.fuel.label).toBe("Truck fuel & AdBlue");
    expect(byCat.fuel.atoSchedule).toBe("D2 Work-related travel expenses");
    expect(byCat.repairs_maintenance.label).toBe("Repairs & maintenance");
    expect(byCat.parking_tolls.label).toBe("Parking tolls & road charges");
    expect(byCat.meals.label).toBe("Overnight travel meals");
    expect(byCat.other_work.atoSchedule).toBe("D5 Other work-related expenses");
    expect(byCat.other_work.atoSchedule).not.toBe(byCat.fuel.atoSchedule);

    const brief = buildLodgementBrief(records, records.profile, report.summary, {
      product: "haulage",
    });
    const cats = brief.deductionCategories.map((row) => `${row.label}|${row.returnLabel}`);
    expect(cats).toEqual(
      expect.arrayContaining([
        "Truck fuel & AdBlue|D2 Work-related travel expenses",
        "Repairs & maintenance|D2 Work-related travel expenses",
        "Parking tolls & road charges|D2 Work-related travel expenses",
        "Overnight travel meals|D2 Work-related travel expenses",
        "Other work-related expense|D5 Other work-related expenses",
      ])
    );
  });

  it("puts owner-driver truck running costs on the business-schedule motor vehicle line", () => {
    expect(
      mapExpenseSchedule("fuel", "D2 – Work-related travel expenses", {
        product: "haulage",
        entity: "sole_trader",
      }).label
    ).toBe("Business schedule — motor vehicle expenses");
    expect(
      mapExpenseSchedule("adblue_fluids", "D2 – Work-related travel expenses", {
        product: "haulage",
        entity: "sole_trader",
      }).label
    ).toBe("Business schedule — motor vehicle expenses");
    expect(
      mapExpenseSchedule("other_work", "D5 – Other work-related", {
        product: "haulage",
        entity: "sole_trader",
      }).label
    ).toBe("Business schedule — all other expenses");
    expect(
      mapExpenseSchedule("fuel", "D1 – Work-related car expenses", {
        product: "suite",
        entity: "sole_trader",
      }).code
    ).toBe("D1");
  });
});

describe("29 Dec — receipt number year guard", () => {
  it("does not keep a bare 2026 year as the Gateway Tolling receipt number", () => {
    expect(isCalendarYearToken("2026")).toBe(true);
    expect(sanitizeReceiptNumber("2026", DOC15)).toBe("");
    expect(guessPrintedExtras(DOC15).receiptNumber).toBe("2026");

    const summary = buildExpenseSummaryFromText(DOC15);
    expect(String(summary.receiptNumber || "")).toBe("2026");
    repairScanFields(summary);
    expect(String(summary.receiptNumber || "")).not.toBe("2026");
    expect(String(summary.receiptNumber || "")).toBe("");

    const labeled = `${DOC15}\nStatement no. GT-44190`;
    expect(sanitizeReceiptNumber("2026", labeled)).toMatch(/GT-44190/);
    const kept = buildExpenseSummaryFromText(`${labeled}\nReceipt 2026`);
    repairScanFields(kept);
    expect(String(kept.receiptNumber || "")).toMatch(/GT-44190/);
    expect(String(kept.receiptNumber || "")).not.toBe("2026");
  });
});

describe("29 Dec — faded multi-line toll totals", () => {
  it("lets the line sum win when a faded toll photo kept a single trip amount", () => {
    expect(preferTollStatementTotal(13.2, DOC43_FADED, TOLL_LINES)).toBe(55);
    const picked = pickBestExpenseTotal({
      ocrAmount: 13.2,
      rawText: DOC43_FADED,
      lineItems: TOLL_LINES,
    });
    expect(picked.amount).toBe(55);

    const labelled = `${DOC43_FADED}\nTOTAL 55.00`;
    expect(preferTollStatementTotal(13.2, labelled, TOLL_LINES)).toBe(55);

    const mismatch = applyLineItemTotalCheck({
      amount: 13.2,
      gstAmount: 0,
      rawText: `${DOC43_FADED}\nTOTAL 50.00`,
      lineItems: TOLL_LINES,
    });
    expect(mismatch.lineItemTotalMismatch).toBe(true);
    expect(mismatch.lineItemMismatchWarning).toMatch(/55\.00/);

    const gated = applyApproveGate({
      amount: 13.2,
      gstAmount: 0,
      gstRegistered: true,
      vendor: "Eastern Motorway",
      rawText: DOC43_FADED,
      lineItems: TOLL_LINES,
      confidence: "low",
      lowConfidence: true,
    });
    expect(gated.approveBlocked).toBe(true);
  });
});

describe("29 Dec — stationery labels, stale approve errors, gallery, BAS 1B", () => {
  it("keeps stationery preview and Edit labels aligned, clears stale errors, and defaults gallery weeks", () => {
    const ocr = buildExpenseSummaryFromText(
      "Officeworks\nA4 Copy Paper 12.00\nTOTAL 12.00\nGST 1.09"
    );
    enrichOcrFromVendors(ocr, [], "expense", "haulage");
    applyHubStationeryScanLabel(ocr);
    expect(ocr.suggestedCategory).toBe("office_admin");
    expect(ocr.suggestedCategoryLabel).toBe(MENU_LABEL);
    expect(officialCategoryLabel("office_admin", "haulage")).toBe("Stationery, logbook & work diary");
    expect(presentExpenseLabel("office_admin", "haulage")).toBe(MENU_LABEL);

    expect(enhSrc).toMatch(/bindClearStaleApproveErrors/);
    expect(enhSrc).toMatch(/scan-confirm-edit/);
    expect(enhSrc).toMatch(/saving-error/);
    expect(enhSrc).toMatch(/Default: All weeks/);
    expect(enhSrc).toMatch(/haulage-gallery-week-expense", "all"/);
    expect(enhSrc).toMatch(/keep the photo gallery on All weeks/);
    expect(enhSrc).toMatch(/gallery-fy-car-expense/);
    expect(enhSrc).toMatch(/bas-1b-not-registered/);
    expect(enhSrc).toMatch(/not marked GST registered/);
    expect(enhSrc).toMatch(/Heavy-Vehicle Toll/);
    expect(suiteJs).not.toMatch(/Heavy-Vehicle Toll/);
    expect(suiteJs).not.toMatch(/toll-dedup/);
  });
});

describe("29 Dec — Hub Pro toll deduplicator", () => {
  const statementText = `Gateway Tolling Pty Ltd
Statement period 01/10/2026 to 31/10/2026
02/10/2026 08:14 Tag ABCD1234 Loganlea 13.20
09/10/2026 17:02 Tag ABCD1234 Gateway Bridge 18.40
TOTAL 31.60`;

  it("parses trips and flags a matching standalone receipt without deleting rows", () => {
    const trips = parseTollTrips(statementText);
    expect(trips.length).toBeGreaterThanOrEqual(2);
    expect(trips.some((trip) => trip.date === "2026-10-02" && trip.amount === 13.2)).toBe(true);
    expect(trips.some((trip) => /Loganlea/i.test(trip.gantry))).toBe(true);

    const records = {
      profile: { financialYear: "2026-27", name: "Alex Driver" },
      expenses: [
        {
          id: "stmt-1",
          date: "2026-10-31",
          vendor: "Gateway Tolling Pty Ltd",
          amount: 31.6,
          category: "parking_tolls",
          receiptId: "r-stmt",
        },
        {
          id: "rcpt-1",
          date: "2026-10-02",
          vendor: "Loganlea Toll",
          amount: 13.2,
          category: "parking_tolls",
          receiptId: "r-trip",
        },
      ],
      income: [],
      receipts: [
        {
          id: "r-stmt",
          linkedExpenseId: "stmt-1",
          ocrResult: { rawText: statementText, lineItems: trips },
        },
        {
          id: "r-trip",
          linkedExpenseId: "rcpt-1",
          ocrResult: { rawText: "Loganlea Toll\n02/10/2026\nTOTAL 13.20" },
        },
      ],
    };
    const before = JSON.stringify(records.expenses);
    const result = buildHubTollDedup(records, { financialYear: "2026-27" });
    expect(JSON.stringify(records.expenses)).toBe(before);
    expect(result.readOnly).toBe(true);
    expect(result.statementCount).toBe(1);
    expect(result.flags.some((flag) => flag.code === "statement_receipt_trip")).toBe(true);
    expect(result.openFlagCount).toBeGreaterThan(0);

    const flagId = result.flags.find((flag) => flag.code === "statement_receipt_trip").id;
    markTollDedupReviewed(records, flagId, "alex");
    const reviewed = buildHubTollDedup(records, { financialYear: "2026-27" });
    expect(reviewed.flags.find((flag) => flag.id === flagId).reviewed).toBe(true);
    expect(records.expenses).toHaveLength(2);
  });

  it("flags overlapping statement periods", () => {
    const records = {
      profile: { financialYear: "2026-27" },
      expenses: [
        {
          id: "s1",
          date: "2026-10-31",
          vendor: "Gateway Tolling",
          amount: 40,
          category: "parking_tolls",
          receiptId: "rs1",
        },
        {
          id: "s2",
          date: "2026-11-15",
          vendor: "Gateway Tolling",
          amount: 22,
          category: "parking_tolls",
          receiptId: "rs2",
        },
      ],
      receipts: [
        {
          id: "rs1",
          ocrResult: {
            rawText:
              "Gateway Tolling\nStatement period 01/10/2026 to 31/10/2026\nTrip 02/10/2026 Logan 13.20\nTrip 09/10/2026 Gateway 18.40\nTOTAL 31.60",
          },
        },
        {
          id: "rs2",
          ocrResult: {
            rawText:
              "Gateway Tolling\nStatement period 20/10/2026 to 15/11/2026\nTrip 22/10/2026 Logan 8.40\nTrip 01/11/2026 Airport 13.60\nTOTAL 22.00",
          },
        },
      ],
      income: [],
    };
    const result = buildHubTollDedup(records, { financialYear: "2026-27" });
    expect(result.flags.some((flag) => flag.code === "overlapping_statement_period")).toBe(true);
  });
});

describe("29 Dec — toll dedup HTTP gate", () => {
  let server;
  let tmp;
  let port;
  const strongPass = "RoadSafe!99x";

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hub-toll-dedup-"));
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

  it("requires Pro on Hub and 404s on Suite", async () => {
    const guest = await send("GET", "/api/haulage/toll-dedup?financialYear=2026-27");
    expect(guest.status).toBe(401);

    const freeName = `toll_${Date.now().toString(36)}`;
    auth.registerUser(freeName, strongPass, {}, `${freeName}@example.test`);
    const token = auth.createSession(freeName);
    const free = await send("GET", "/api/haulage/toll-dedup?financialYear=2026-27", { token });
    expect(free.status).toBe(402);
    expect(free.data.code).toBe("PRO_REQUIRED");
    expect(free.data.feature).toBe("toll_dedup");

    auth.setPlanGrant(freeName, "pro_plus", { by: "test" });
    const paid = await send("GET", "/api/haulage/toll-dedup?financialYear=2026-27", { token });
    expect(paid.status).toBe(200);
    expect(paid.data.readOnly).toBe(true);

    const suite = await send("GET", "/api/suite/toll-dedup?financialYear=2026-27", { token });
    expect(suite.status).toBe(404);
  });
});
