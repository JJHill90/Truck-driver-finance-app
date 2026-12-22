/**
 * 22–23 Dec 2026 daily audit: Driver Hub scanner review-card and field extraction.
 */
const { applyFuelLineItems, polishLineItems, polishBreakdown } = require("./lib/fuel-line-items");
const { parseLabeledLineItems, buildComponentBreakdown } = require("./lib/document-breakdown");
const { cleanPurchaseLineDescription } = require("./lib/ocr-keywords");
const { guessPrintedExtras, buildExpenseSummaryFromText } = require("./lib/local-receipt-ocr");
const { enrichOcrFromVendors } = require("./lib/vendor-enrichment");
const { categorizeExpense } = require("./lib/product-category-rules");
const { normalizeOcrResult, forceIncomeResult } = require("./lib/receipt-ocr");
const { supplierCannotIssueTaxInvoice } = require("./lib/income-invoice");

const FUEL_OCR = `Outback Truckstop Roma
ABN 44 110 220 330
Date: 1 Nov 2026 03:42
TAX INVOICE
Diesel 400.00L @ 2.090
FUEL (on-road) $836.00
TOTAL $836.00
GST INCLUDED $76.00
FLEETCARD ****2291`;

const WORKSHOP_OCR = `TAX INVOICE
Valley Heavy Workshop Pty Ltd
Invoice no.
VHW-4419
ABN 23 333 444 555
GST registered
Invoice date 18/11/2026
B-service, prime mover (labour) 8.0h $110.00 $880.00
Oil filters and consumables 1 $352.00 $352.00
SUBTOTAL (ex GST) $1,120.00
GST 10% $112.00
Total due $1,232.00`;

const DINER_OCR = `Saltbush Diner
Goondiwindi QLD
ABN 11 334 455 667
Date: 9 Nov 2026 19:55
TAX INVOICE
Receipt 5519
Rump steak dinner $36.30
Lemonade $7.70
TOTAL $44.00
GST INCLUDED $4.00
PAID MASTERCARD ****1180`;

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

const CREDIT_OCR = `OFFICEWORKS
ABN 36 004 763 526
TAX CREDIT NOTE / ADJUSTMENT NOTE
Credit note: CN-2261 21/11/2026
Original invoice: 09/11/2026
RETURN A4 paper + ink $121.00 CR
CREDIT TOTAL $121.00 CR
GST $11.00 CR
Refunded to VISA ****6104`;

const HANDYMAN_OCR = `Riverbank Handyman
ABN 94 314 159 265
Date: 15/11/2026
INVOICE RH-118
Labour - shelf install $180.00
Materials $40.00
TOTAL $220.00
Not registered for GST
No GST has been charged
Paid: cash`;

describe("22 Dec audit — fuel summary line", () => {
  it("keeps the litre line and drops the repeated FUEL (on-road) total", () => {
    const ocr = applyFuelLineItems({
      amount: 836,
      fuelType: "diesel",
      dieselLitres: 400,
      rawText: FUEL_OCR,
      lineItems: [
        { description: "Diesel 400.00L @ 2.090", amount: 836 },
        { description: "FUEL (on-road)", amount: 836 },
      ],
    });
    expect(ocr.lineItems.map((row) => row.description).join(" | ")).toMatch(/Diesel 400\.00L/);
    expect(ocr.lineItems.some((row) => /fuel\s*\(?on-road\)?/i.test(row.description || ""))).toBe(false);
    expect(guessPrintedExtras(FUEL_OCR).receiptNumber || "").not.toBe("400");
    const breakdown = polishBreakdown(
      [
        { type: "line", label: "FUEL (on-road)", amount: 836, detected: true },
        { type: "gst", label: "GST", amount: 76, detected: true },
        { type: "total", label: "Total", amount: 836, detected: true },
      ],
      ocr
    );
    expect(breakdown.some((row) => /Diesel 400\.00L/.test(row.label || ""))).toBe(true);
    expect(breakdown.filter((row) => row.type === "line")).toHaveLength(1);
  });
});

describe("22 Dec audit — workshop line descriptions", () => {
  it("strips quantity and unit-price tails from invoice lines", () => {
    expect(cleanPurchaseLineDescription("B-service, prime mover (labour) 8.0h $110.00")).toBe(
      "B-service, prime mover (labour)"
    );
    expect(cleanPurchaseLineDescription("Oil filters and consumables 1 $352.00")).toBe(
      "Oil filters and consumables"
    );
    expect(cleanPurchaseLineDescription("Room 12 - 1 night")).toBe("Room 12 - 1 night");
    expect(cleanPurchaseLineDescription("Diesel 400.00L @ 2.090")).toBe("Diesel 400.00L @ 2.090");
    const labeled = parseLabeledLineItems(WORKSHOP_OCR);
    expect(labeled.some((row) => row.description === "B-service, prime mover (labour)")).toBe(true);
    expect(labeled.every((row) => !/\$\d/.test(row.description || ""))).toBe(true);
    const polished = polishLineItems({
      description: "B-service, prime mover (labour) 8.0h $110.00",
      lineItems: [
        { description: "B-service, prime mover (labour) 8.0h $110.00", amount: 380 },
        { description: "Oil filters and consumables 1 $352.00", amount: 352 },
      ],
    });
    expect(polished.lineItems[0].description).toBe("B-service, prime mover (labour)");
    expect(polished.lineItems[0].amount).toBe(880);
    expect(polished.lineItems[1].description).toBe("Oil filters and consumables");
  });
});

describe("22 Dec audit — diner meal category", () => {
  it("suggests Overnight travel meals on Driver Hub for diner and cafe meals", () => {
    expect(
      categorizeExpense({
        product: "haulage",
        vendor: "Saltbush Diner",
        text: DINER_OCR,
        suggested: "meals_dinner",
      }).category
    ).toBe("meals");
    expect(
      categorizeExpense({
        product: "haulage",
        vendor: "Drover's Rest Cafe",
        text: "Drover's Rest Cafe\nRump steak dinner 32.00\nTOTAL 32.00",
        suggested: "meals_dinner",
      }).category
    ).toBe("meals");
    const hub = enrichOcrFromVendors(
      {
        vendor: "Saltbush Diner",
        suggestedCategory: "meals_dinner",
        rawText: DINER_OCR,
      },
      [],
      "expense",
      "haulage"
    );
    expect(hub.suggestedCategory).toBe("meals");
    const suite = enrichOcrFromVendors(
      {
        vendor: "Saltbush Diner",
        suggestedCategory: "meals_dinner",
        rawText: DINER_OCR,
      },
      [],
      "expense",
      "suite"
    );
    expect(suite.suggestedCategory).toBe("meals_dinner");
  });
});

describe("22 Dec audit — receipt numbers and payment methods", () => {
  it("reads folio, invoice and credit-note numbers plus printed payment methods", () => {
    expect(guessPrintedExtras(HOTEL_OCR).receiptNumber).toBe("6621");
    expect(guessPrintedExtras(HOTEL_OCR).paymentMethod).toBe("visa");
    expect(guessPrintedExtras(HANDYMAN_OCR).receiptNumber).toBe("RH-118");
    expect(guessPrintedExtras(HANDYMAN_OCR).paymentMethod).toBe("cash");
    expect(guessPrintedExtras(WORKSHOP_OCR).receiptNumber).toBe("VHW-4419");
    expect(guessPrintedExtras("TAX INVOICE\nDiesel 400.00L @ 2.090\nTOTAL 836.00").receiptNumber || "").not.toBe(
      "400"
    );
    expect(guessPrintedExtras(CREDIT_OCR).receiptNumber).toBe("CN-2261");
    expect(guessPrintedExtras(CREDIT_OCR).paymentMethod).toBe("visa");
    expect(guessPrintedExtras(DINER_OCR).receiptNumber).toBe("5519");
    expect(guessPrintedExtras(DINER_OCR).paymentMethod).toBe("mastercard");
    expect(guessPrintedExtras("Saltbush Diner\nceipt 5519\nSTERCARD ****1180").paymentMethod).toBe(
      "mastercard"
    );
    expect(guessPrintedExtras("Gateway Tolling\nLinkt\nTOTAL 18.40").paymentMethod).toBe("linkt");
    expect(buildExpenseSummaryFromText(HOTEL_OCR).receiptNumber).toBe("6621");
    expect(buildExpenseSummaryFromText(HANDYMAN_OCR).receiptNumber).toBe("RH-118");
  });
});

describe("22 Dec audit — credit-note sign and non-GST document kind", () => {
  it("keeps a credit note negative on the breakdown panel", () => {
    const summary = buildExpenseSummaryFromText(CREDIT_OCR);
    expect(summary.creditNote).toBe(true);
    expect(summary.amount).toBe(-121);
    expect(summary.gstAmount).toBe(-11);
    const normalized = normalizeOcrResult(summary);
    expect(normalized.amount).toBe(-121);
    expect(normalized.gstAmount).toBe(-11);
    const breakdown = buildComponentBreakdown(normalized, false, "2026-27");
    polishBreakdown(breakdown.components, normalized);
    const total = breakdown.components.find((row) => row.type === "total");
    const gst = breakdown.components.find((row) => row.type === "gst");
    expect(total.amount).toBe(-121);
    expect(gst.amount).toBe(-11);
  });

  it("labels a supplier who is not GST registered as an invoice, not a tax invoice", () => {
    expect(supplierCannotIssueTaxInvoice(HANDYMAN_OCR, false)).toBe(true);
    const summary = buildExpenseSummaryFromText(HANDYMAN_OCR);
    expect(summary.gstRegistered).toBe(false);
    expect(summary.documentKind).toBe("invoice");
    const confirmed = forceIncomeResult({ ...summary, documentType: "expense" }, "expense", "haulage");
    expect(confirmed.documentKind).toBe("invoice");
    expect(confirmed.documentKind).not.toBe("tax_invoice");
    const hotel = forceIncomeResult(
      {
        ...buildExpenseSummaryFromText(HOTEL_OCR),
        documentType: "expense",
      },
      "expense",
      "haulage"
    );
    expect(hotel.documentKind).toBe("tax_invoice");
  });
});
