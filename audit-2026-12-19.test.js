/**
 * Weekend 19–20 Dec 2026 audit: Hub EOFY/BAS/labels plus shared scanner fixes.
 */
const fs = require("fs");
const path = require("path");
const { buildLodgementBrief } = require("./lib/accountant-brief");
const { summariseYear } = require("./lib/tax-calculator");
const { alignLedgerSummary } = require("./lib/ledger-figures");
const { presentExpenseLabel } = require("./lib/report-present");
const { applyDescription, descriptionFromDocument } = require("./lib/scan-description");
const { resolveDocumentDate, extractLabeledDueDates } = require("./lib/aus-date");
const { cleanPartyName } = require("./lib/ocr-keywords");
const { buildExpenseSummaryFromText } = require("./lib/local-receipt-ocr");
const { parseLabeledLineItems, buildComponentBreakdown } = require("./lib/document-breakdown");
const { applyFuelPriceGuardrail, fuelPriceOutOfRange } = require("./lib/scan-quality");

const enhSrc = fs.readFileSync(path.join(__dirname, "public/enhancements.js"), "utf8");

const WORKSHOP_OCR = `TAX INVOICE a
Valley Heavy Workshop Pty Ltd INVOICE no
VHW-4419
14 Anvil Street, Toowoomba QLD 4350
ABN 23 333444 555 INVOICE date
GST registered 16/11/2026
Due dale
Bill to 0211212026
Western Rim Transport
B-service, prime mover (labour) 8.0h $110.00 $380.00
Oil filters and consumables 1 $352.00 $352.00
SUBTOTAL (ex GST $1,120.00
GST 10% $112.00
TOTAL due $1,232.00`;

const HOTEL_OCR = `Pacific Motor Inn
ABN 35 102 938 475
Roma QLD
Arrival: 3 Nov 2026
Departure: 4 Nov 2026
TAX INVOICE FOLIO 6621
Room 12 - 1 night $198.00
TOTAL $198.00
GST $18.00
PAID VISA ****3345`;

const LAKEVIEW_OCR = `Lakeview Fuels Capalaba
ABN 21 223 344 556
Date: 08/11/2026 17:42
TAX INVOICE
Receipt 102338
Unleaded 91  40.00L 1.925
FUEL
TOTAL $774 00
GST INCLUDED $3.00
PAID VISA ****4419`;

const HARTLEY_OCR = `Hartley Fresh Market
ABN 36 778 899 001
Date: 02/11/2026 09:14
TAX INVOICE
RECEIPT 33901
Apples (GST-free) $6.00
Yoghurt (GST-free) $4.50
Dish soap $5.50
Bin bags $6.60
GST-FREE $10.50
TAXABLE $12.10
TOTAL $22.60
GST INCLUDED $1.10`;

describe("19 Dec audit — Hub EOFY checklist and labels", () => {
  it("clears the sole-trader invoice warning when Hub remittance income is recorded", () => {
    const records = {
      income: [{ id: "i1", date: "2026-11-12", type: "remittance_owner", amount: 6600, vendor: "Client Co" }],
      expenses: [],
    };
    const profile = {
      name: "Pat Driver",
      driverType: "owner_driver",
      abn: "51824753556",
      tradingName: "Pat Haulage",
      tfnSupplied: true,
      financialYear: "2026-27",
    };
    const summary = summariseYear(records, profile);
    const brief = buildLodgementBrief(records, profile, summary, { product: "haulage" });
    expect(summary.income.assessableTotal).toBe(6600);
    expect(brief.gaps.some((gap) => gap.code === "business_income")).toBe(false);
    expect(brief.gaps.map((gap) => gap.message).join("\n")).not.toMatch(/No business sales/);
  });

  it("uses the ledger category label on the EOFY breakdown", () => {
    expect(presentExpenseLabel("fuel")).toBe("Truck fuel & AdBlue");
    expect(presentExpenseLabel("parking_tolls", "haulage")).toBe("Parking tolls & road charges");
    expect(presentExpenseLabel("meals")).toBe("Overnight travel meals");
    expect(presentExpenseLabel("fuel", "suite")).toBe("Fuel (work car — logbook / actual)");
    const records = {
      income: [],
      expenses: [{ id: "e1", date: "2026-11-08", category: "fuel", amount: 77, workUsePercent: 100 }],
      profile: { financialYear: "2026-27" },
    };
    const summary = summariseYear(records, records.profile);
    expect(summary.expenses.breakdown[0].label).toBe("Fuel (truck / non-car vehicle)");
    alignLedgerSummary(summary, records, records.profile, "haulage");
    expect(summary.expenses.breakdown[0].label).toBe("Truck fuel & AdBlue");
  });
});

describe("19 Dec audit — BAS quarter refresh", () => {
  it("reloads the worksheet when the quarter changes after a sheet is already showing", () => {
    expect(enhSrc).toMatch(/alreadyShown/);
    expect(enhSrc).toMatch(/cache: "no-store"/);
    expect(enhSrc).toMatch(/Loading \$\{esc/);
    expect(enhSrc).toMatch(/void loadBasWorksheet\(\)/);
  });
});

describe("19 Dec audit — scanner description, date, vendor, fuel, lines", () => {
  it("uses the hotel line item instead of repeating the vendor", () => {
    const summary = buildExpenseSummaryFromText(HOTEL_OCR);
    applyDescription(summary);
    expect(summary.lineItems.some((row) => /Room 12/i.test(row.description || ""))).toBe(true);
    expect(summary.description).toMatch(/Room 12/);
    expect(summary.description).not.toMatch(/Pacific Motor Inn · Pacific Motor Inn/);
    expect(descriptionFromDocument({ text: HOTEL_OCR, vendor: "Pacific Motor Inn", lineItems: summary.lineItems })).toMatch(
      /Room 12/
    );
  });

  it("repairs the workshop invoice day from 16 to 18 using the due date", () => {
    expect(extractLabeledDueDates(WORKSHOP_OCR)).toContain("2026-12-02");
    expect(resolveDocumentDate({ ocrDate: "2026-11-16", rawText: WORKSHOP_OCR, purpose: "expense" })).toBe(
      "2026-11-18"
    );
  });

  it("fills a blank vendor from the ABN / entity name on the approve payload", () => {
    expect(enhSrc).toMatch(/ocr\.vendor \|\| ocr\.entity/);
    expect(enhSrc).toMatch(/abnEntityMatch && ocr\.abnEntityMatch\.entity/);
  });

  it("recovers a degraded fuel total from litres and pump price, or flags an impossible $/L", () => {
    const recovered = buildExpenseSummaryFromText(LAKEVIEW_OCR);
    expect(Number(recovered.dieselLitres)).toBeCloseTo(40, 1);
    expect(Number(recovered.amount)).toBeCloseTo(77, 2);
    expect(Number(recovered.gstAmount)).toBeCloseTo(7, 2);
    expect(fuelPriceOutOfRange(8, 40)).toBe(true);
    const flagged = applyFuelPriceGuardrail({
      amount: 8,
      gst: 0,
      dieselLitres: 40,
      rawText: "Unleaded 40 L\nTOTAL 8.00",
      vendor: "Lakeview Fuels Capalaba",
    });
    expect(flagged.amountNeedsCheck).toBe(true);
    expect(String(flagged.notes || "")).toMatch(/Fuel total looks wrong/);
  });

  it("drops TAXABLE and GST-FREE summary lines from extracted purchases", () => {
    const summary = buildExpenseSummaryFromText(HARTLEY_OCR);
    expect(Number(summary.amount)).toBeCloseTo(22.6, 2);
    expect(Number(summary.gstAmount)).toBeCloseTo(1.1, 2);
    expect((summary.lineItems || []).map((row) => row.description)).not.toContain("TAXABLE");
    const labeled = parseLabeledLineItems(HARTLEY_OCR);
    expect(labeled.map((row) => row.description)).not.toContain("TAXABLE");
    expect(labeled.map((row) => row.description)).not.toContain("GST-FREE");
    const breakdown = buildComponentBreakdown(
      { documentType: "expense", amount: 22.6, gst: 1.1, rawText: HARTLEY_OCR, lineItems: summary.lineItems },
      false,
      "2026-27"
    );
    const lines = (breakdown.components || []).filter((row) => row.type === "line");
    expect(lines.map((row) => row.label).join(" ")).not.toMatch(/TAXABLE/i);
  });

  it("strips an unmatched trailing location parenthesis from the vendor", () => {
    expect(cleanPartyName("Ironbark Tools (Logan Central")).toBe("Ironbark Tools");
    const tools = buildExpenseSummaryFromText(
      "Ironbark Tools\nLogan Central\nABN 98 911 000 111\n08/11/2026 10:03\nTAX INVOICE\n1/2 inch socket set $187.00\nTOTAL $187.00\nGST $17.00"
    );
    expect(tools.vendor).toBe("Ironbark Tools");
    expect(tools.vendor).not.toMatch(/\(/);
  });
});
