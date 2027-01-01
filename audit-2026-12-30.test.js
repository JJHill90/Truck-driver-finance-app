/**
 * 30 Dec 2026 GoTaxation Hub audit: consistent ATO labels, accommodation cap,
 * gallery week persistence, toll trip count, and Hub compression/cache headers.
 */
const fs = require("fs");
const http = require("http");
const path = require("path");
const zlib = require("zlib");
const { mapExpenseSchedule, stampReport } = require("./lib/ato-return-labels");
const { buildAccountantReport } = require("./lib/tax-calculator");
const { alignLedgerSummary } = require("./lib/ledger-figures");
const { buildLodgementBrief } = require("./lib/accountant-brief");
const { buildAccountantPack } = require("./lib/accountant-pack");
const { assessExpenseCompliance } = require("./lib/document-breakdown");
const { travelRatesForYear, getSalaryBandForYear } = require("./lib/historical-rates");
const { parseTollTrips } = require("./lib/hub-toll-dedup");
const { coachNeeded, coachTips, mergeCropIntoOcr, freeTip } = require("./lib/hub-rescan-coach");

process.env.NODE_ENV = "test";
const { app } = require("./server");

const enhSrc = fs.readFileSync(path.join(__dirname, "public/enhancements.js"), "utf8");
const hubHtml = fs.readFileSync(path.join(__dirname, "public/index.html"), "utf8");

function listen(serverApp) {
  return new Promise((resolve) => {
    const server = http.createServer(serverApp);
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function request(server, urlPath, headers = {}) {
  const { port } = server.address();
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: "127.0.0.1", port, path: urlPath, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
  });
}

function ownerDriverRecords() {
  return {
    profile: {
      financialYear: "2026-27",
      driverType: "owner_driver",
      annualSalary: 90000,
      name: "Alex Driver",
    },
    expenses: [
      { id: "e1", date: "2026-08-02", category: "fuel", amount: 836, description: "Diesel" },
      { id: "e2", date: "2026-08-03", category: "parking_tolls", amount: 86.9, description: "Toll" },
      { id: "e3", date: "2026-08-03", category: "meals", amount: 40, description: "Meal" },
      { id: "e4", date: "2026-08-04", category: "other_work", amount: 50, description: "Other" },
      { id: "e5", date: "2026-08-04", category: "business_supplies", amount: 47.5, description: "Supplies" },
    ],
    income: [{ id: "i1", date: "2026-08-04", type: "remittance_owner", amount: 2000 }],
    receipts: [],
  };
}

describe("30 Dec — consistent ATO labels", () => {
  it("maps owner-driver fuel and tolls to motor vehicle and meals to all other on every Hub view", () => {
    expect(
      mapExpenseSchedule("fuel", "D2", { product: "haulage", entity: "sole_trader" }).label
    ).toBe("Business schedule — motor vehicle expenses");
    expect(
      mapExpenseSchedule("parking_tolls", "D1 or D2", { product: "haulage", entity: "sole_trader" }).label
    ).toBe("Business schedule — motor vehicle expenses");
    expect(
      mapExpenseSchedule("meals", "D5", { product: "haulage", entity: "sole_trader" }).label
    ).toBe("Business schedule — all other expenses");

    const records = ownerDriverRecords();
    const report = buildAccountantReport(records, records.profile);
    alignLedgerSummary(report.summary, records, records.profile, "haulage");
    stampReport(report, records.profile, "haulage");
    const byCat = Object.fromEntries(report.summary.expenses.breakdown.map((row) => [row.category, row.atoSchedule]));
    expect(byCat.fuel).toBe("Business schedule — motor vehicle expenses");
    expect(byCat.parking_tolls).toBe("Business schedule — motor vehicle expenses");
    expect(byCat.meals).toBe("Business schedule — all other expenses");

    const brief = buildLodgementBrief(records, records.profile, report.summary, { product: "haulage" });
    const briefCats = Object.fromEntries(brief.deductionCategories.map((row) => [row.category, row.returnLabel]));
    expect(briefCats.fuel).toBe(byCat.fuel);
    expect(briefCats.parking_tolls).toBe(byCat.parking_tolls);
    expect(briefCats.meals).toBe(byCat.meals);
    const briefLabels = brief.deductionLabels.map((row) => row.label);
    expect(briefLabels).toContain("Business schedule — motor vehicle expenses");
    expect(briefLabels).toContain("Business schedule — all other expenses");
    const motor = brief.deductionLabels.find((row) => /motor vehicle/.test(row.label));
    const other = brief.deductionLabels.find((row) => /all other/.test(row.label));
    expect(motor.deductible).toBeCloseTo(922.9, 1);
    expect(other.deductible).toBeGreaterThan(0);
    expect(motor.deductible + other.deductible).toBeCloseTo(1060.4, 1);

    const pack = buildAccountantPack(records, records.profile, {
      product: "haulage",
      financialYear: "2026-27",
      summary: report.summary,
    });
    const packLabels = pack.deductions.schedules.map((row) => row.label);
    expect(packLabels).toContain("Business schedule — motor vehicle expenses");
    expect(packLabels).toContain("Business schedule — all other expenses");
    expect(pack.deductions.schedules).toHaveLength(2);
    const packCats = Object.fromEntries(pack.deductions.categories.map((row) => [row.category, row.atoSchedule]));
    expect(packCats.fuel).toBe(byCat.fuel);
    expect(packCats.meals).toBe(byCat.meals);
  });

  it("maps employee accommodation and repairs to D2 and tools / other work to D5", () => {
    expect(mapExpenseSchedule("accommodation", "D5", { product: "haulage" }).code).toBe("D2");
    expect(mapExpenseSchedule("repairs_maintenance", "D2", { product: "haulage" }).code).toBe("D2");
    expect(mapExpenseSchedule("other_work", "D5", { product: "haulage" }).code).toBe("D5");
    expect(mapExpenseSchedule("tools_equipment", "D5", { product: "haulage" }).code).toBe("D5");
    expect(mapExpenseSchedule("clothing_protective", "D3", { product: "haulage" }).code).toBe("D3");

    const records = {
      profile: { financialYear: "2026-27", driverType: "long_haul", annualSalary: 90000 },
      expenses: [
        { id: "a", date: "2026-08-02", category: "accommodation", amount: 120 },
        { id: "b", date: "2026-08-02", category: "repairs_maintenance", amount: 80 },
        { id: "c", date: "2026-08-02", category: "other_work", amount: 40 },
        { id: "d", date: "2026-08-02", category: "tools_equipment", amount: 55 },
      ],
      income: [{ id: "i1", date: "2026-08-02", type: "salary_wages", amount: 2000 }],
      receipts: [],
    };
    const report = buildAccountantReport(records, records.profile);
    stampReport(report, records.profile, "haulage");
    const brief = buildLodgementBrief(records, records.profile, report.summary, { product: "haulage" });
    const pack = buildAccountantPack(records, records.profile, {
      product: "haulage",
      financialYear: "2026-27",
      summary: report.summary,
    });
    const briefCats = Object.fromEntries(brief.deductionCategories.map((row) => [row.category, row.returnLabel]));
    const packCats = Object.fromEntries(pack.deductions.categories.map((row) => [row.category, row.atoSchedule]));
    expect(briefCats.accommodation).toBe("D2 Work-related travel expenses");
    expect(briefCats.repairs_maintenance).toBe("D2 Work-related travel expenses");
    expect(briefCats.other_work).toBe("D5 Other work-related expenses");
    expect(briefCats.tools_equipment).toBe("D5 Other work-related expenses");
    expect(packCats.accommodation).toBe(briefCats.accommodation);
    expect(packCats.tools_equipment).toBe(briefCats.tools_equipment);
  });

  it("leaves Suite fuel mapping on D1", () => {
    expect(mapExpenseSchedule("fuel", "D1 – Work-related car expenses", { product: "suite" }).code).toBe("D1");
  });
});

describe("30 Dec — accommodation cap matches the dashboard", () => {
  it("flags a $198 hotel stay over the FY 2026-27 band-1 $141 cap", () => {
    const fy = "2026-27";
    const band = getSalaryBandForYear(60000, fy);
    const cap = travelRatesForYear(fy).domesticTravelDaily[band].accommodation;
    expect(cap).toBe(141);
    const over = assessExpenseCompliance(
      { amount: 198, suggestedCategory: "accommodation" },
      fy,
      { annualSalary: 60000 }
    );
    const check = over.checks.find((row) => /accommodation/i.test(row.name));
    expect(check.status).toBe("exceeds");
    expect(check.message).toMatch(/141\.00/);
    expect(over.status).toBe("exceeds");
    expect(over.statusLabel).not.toBe("Within ATO policy");

    const within = assessExpenseCompliance(
      { amount: 120, suggestedCategory: "accommodation" },
      fy,
      { annualSalary: 60000 }
    );
    expect(within.checks.find((row) => /accommodation/i.test(row.name)).status).toBe("within_policy");
  });
});

describe("30 Dec — gallery week, toll trips, dashboard empty state, coach", () => {
  it("keeps the chosen gallery week and does not jump on reveal", () => {
    expect(enhSrc).toMatch(/Keep the driver's gallery week/);
    expect(enhSrc).not.toMatch(/chosenWeek\[key\] = week;\s*setStoredWeek\(key, week\)/);
    expect(enhSrc).toMatch(/haulage-gallery-week-expense/);
    expect(enhSrc).toMatch(/No income yet/);
    expect(enhSrc).toMatch(/data-rescan-coach/);
    expect(enhSrc).toMatch(/height: \{ ideal: 1080 \}/);
    expect(hubHtml).toMatch(/enhancements\.js\?v=309/);
    expect(hubHtml).toMatch(/defer/);
  });

  it("does not count the statement total as a seventh toll trip", () => {
    const text = `Linkt
Statement period 01/10/2026 to 31/10/2026
Trip 02/10/2026 Logan 8.40
Trip 05/10/2026 Gateway 13.20
Trip 09/10/2026 Airport 18.40
Trip 12/10/2026 Clem7 6.50
Trip 16/10/2026 Go Between 7.10
Trip 20/10/2026 Legacy 9.30
GST 5.72
TOTAL 62.90`;
    const trips = parseTollTrips(text, [
      { description: "Logan", amount: 8.4 },
      { description: "Gateway", amount: 13.2 },
      { description: "Airport", amount: 18.4 },
      { description: "Clem7", amount: 6.5 },
      { description: "Go Between", amount: 7.1 },
      { description: "Legacy", amount: 9.3 },
      { description: "Statement amount", amount: 62.9 },
    ]);
    expect(trips).toHaveLength(6);
    expect(trips.some((trip) => trip.amount === 62.9)).toBe(false);
  });

  it("builds Pro rescan tips and merges a crop without auto-approving", () => {
    const ocr = { amount: null, lowConfidence: true, notes: "faded thermal paper, total cropped", dateNeedsInput: true };
    expect(coachNeeded(ocr)).toBe(true);
    expect(coachTips(ocr).some((tip) => tip.id === "faded" || tip.id === "cropped_total")).toBe(true);
    expect(freeTip()).toMatch(/upgrade to Pro/);
    const merged = mergeCropIntoOcr(ocr, { amount: 24.5, gstAmount: 2.23, date: "2026-10-31" });
    expect(merged.amount).toBe(24.5);
    expect(merged.coachCropMerged).toBe(true);
    expect(merged.approveBlocked).toBe(false);
  });
});

describe("30 Dec — Hub compression and cache headers", () => {
  let server;
  beforeAll(async () => {
    server = await listen(app);
  });
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it("gzips Hub HTML, keeps HTML uncached, and caches versioned Hub scripts", async () => {
    const html = await request(server, "/haulage/", { "Accept-Encoding": "gzip" });
    expect(html.status).toBe(200);
    expect(html.headers["content-encoding"]).toBe("gzip");
    expect(html.headers["cache-control"]).toMatch(/no-store/);
    const decoded = zlib.gunzipSync(html.body).toString("utf8");
    expect(decoded).toMatch(/GoTaxation Hub/);

    const js = await request(server, "/haulage/enhancements.js?v=309", { "Accept-Encoding": "gzip" });
    expect(js.status).toBe(200);
    expect(js.headers["cache-control"]).toMatch(/immutable/);
    expect(js.headers["content-encoding"]).toBe("gzip");

    const api = await request(server, "/api/haulage/version", { "Accept-Encoding": "br" });
    expect(api.headers["cache-control"]).toMatch(/no-store/);
    expect(["br", "gzip"]).toContain(api.headers["content-encoding"]);
  });

  it("does not compress Suite HTML through the Hub layer", async () => {
    const suite = await request(server, "/suite/", { "Accept-Encoding": "gzip" });
    expect(suite.headers["content-encoding"]).toBeUndefined();
  });
});
