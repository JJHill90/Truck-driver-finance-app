const { buildExpenseSummaryFromText } = require("./lib/local-receipt-ocr");
const { parseTaxInvoice } = require("./lib/income-invoice");
const { incomeReviewCardHtml } = require("./public/income-review-card");
const { categorizeExpense } = require("./lib/product-category-rules");
const { cleanPartyName } = require("./lib/ocr-keywords");

describe("2 Dec audit — income invoices", () => {
  it("rejects a garbled issuer and keeps Harbour Street Consulting from the description", () => {
    const html = incomeReviewCardHtml(
      {
        entity: "Tur dae",
        vendor: "Tur dae",
        description: "HSC-1047 — Harbour Street Consulting INVOICE — Brightfield Media Pty Ltd",
        documentKind: "tax_invoice",
        suggestedIncomeType: "business_income",
        invoiceNumber: "HSC-1047",
      },
      { product: "suite", filename: "13-suite-invoice.pdf" }
    );
    expect(html).toMatch(/Harbour Street Consulting/);
    expect(html).not.toMatch(/Tur dae/);
    const parsed = parseTaxInvoice(
      "TAX INVOICE\nHSC-1047\nHarbour Street Consulting\nInvoice date: 01/11/2026\nDue date: 15/11/2026\nBill to\nBrightfield Media Pty Ltd\nAccounting services\nTotal 2420.00\nGST 220.00"
    );
    expect(parsed.issuer).toBe("Harbour Street Consulting");
    expect(parsed.date).toBe("2026-11-01");
    expect(parsed.dueDate).toBe("2026-11-15");
    expect(parsed.lineItems.map((row) => row.description || row).join(" ")).toMatch(/Accounting services/);
    expect(parsed.description.match(/HSC-1047/g)).toHaveLength(1);
  });

  it("prefers the invoice date over the due date and does not repeat the invoice number", () => {
    const parsed = parseTaxInvoice(
      "TAX INVOICE\np WRT-2261\nDue date: 15/11/2026\nGST registered 1 Nov 2026\nWestern Rim Transport\nInvoice date: 01/11/2026\nBill to\nAtlas Freight Solutions Pty Ltd\nCartage of general freight\nTotal 7260.00\nGST 660.00"
    );
    expect(parsed.date).toBe("2026-11-01");
    expect(parsed.dueDate).toBe("2026-11-15");
    expect(parsed.issuer).toBe("Western Rim Transport");
    expect(parsed.billTo).toMatch(/Atlas Freight/);
    expect(parsed.description.match(/WRT-2261/g)).toHaveLength(1);
    expect(parsed.lineItems.map((row) => row.description || row).join(" ")).toMatch(/freight/i);
  });
});

describe("2 Dec audit — expense receipts", () => {
  it("strips tax-invoice wording and repairs a faded diner name", () => {
    expect(cleanPartyName("Drovers Rest Cafe (TAX INVOICE)")).toBe("Drovers Rest Cafe");
    const cafe = buildExpenseSummaryFromText("Drovers Rest Cafe (TAX INVOICE)\nFlat white 5.50\nTOTAL 5.50");
    expect(cafe.vendor).toBe("Drovers Rest Cafe");
    expect(cafe.vendor).not.toMatch(/TAX INVOICE/);
    expect(cafe.suggestedCategory).toMatch(/meal/);
  });

  it("keeps readable header vendors, toll references and parking dates", () => {
    const toll = buildExpenseSummaryFromText(
      "Eastern Motorway Tolling\nReference TM-90021\nDirect debit\nGST 5.00\nTOTAL 55.00"
    );
    expect(toll.vendor).toBe("Eastern Motorway Tolling");
    expect(toll.receiptNumber).toBe("TM-90021");
    expect(toll.paymentMethod).toBe("direct_debit");
    expect(toll.suggestedCategory).toBe("parking_tolls");
    expect(toll.documentKind).toBe("expense_receipt");
    const park = buildExpenseSummaryFromText(
      "Queen Street Car Park\nExit: 26/11/2026\nDate: 07/11/2026\nTOTAL 18.00"
    );
    expect(park.vendor).toBe("Queen Street Car Park");
    expect(park.date).toBe("2026-11-07");
    expect(park.suggestedCategory).toBe("parking_tolls");
    expect(categorizeExpense({ product: "haulage", vendor: park.vendor, text: "Queen Street Car Park", suggested: "parking_tolls" }).category).toBe("parking_tolls");
    const hardware = buildExpenseSummaryFromText("Redgum Hardware\nDrill bits 40.00\nABN 53 004 085 616\nTOTAL 40.00");
    expect(hardware.vendor).toBe("Redgum Hardware");
    const market = buildExpenseSummaryFromText("Hartley Fresh Market\nApples 4.00\nruTAL\nTOTAL 51.20");
    expect(market.vendor).toMatch(/Hartley Fresh/);
    expect(market.suggestedCategory).not.toBe("fuel");
    expect(market.suggestedCategory).toBe("groceries_travel");
    expect((market.lineItems || []).some((row) => /rutal/i.test(row.description || ""))).toBe(false);
  });

  it("derives the diesel total from litres times the pump price", () => {
    const diesel = buildExpenseSummaryFromText(
      "FUEL (on-road)\nDiesel 330.00L @ 2.090 (on-road)\nABN 31 112 233 445\nFLEETCARD\nGST 1.00\nTOTAL 8.20\nCedar Ridge Diesel Gatton"
    );
    expect(diesel.vendor).toMatch(/Cedar Ridge/);
    expect(diesel.vendor).not.toMatch(/on-road/i);
    expect(Number(diesel.amount)).toBeCloseTo(689.7, 2);
    expect(Number(diesel.gstAmount)).toBeCloseTo(62.7, 2);
    expect(Number(diesel.dieselLitres)).toBeCloseTo(330, 0);
    expect(diesel.fuelType).toBe("diesel");
    expect(diesel.vendorAbn).toBe("31 112 233 445");
    expect(diesel.paymentMethod).toBe("fleetcard");
    expect(diesel.gstRegistered).toBe(true);
    expect(diesel.documentKind).toBe("expense_receipt");
    const unsure = buildExpenseSummaryFromText("TOTAL 8.20\nGST 62.70");
    expect(unsure.amount).toBeNull();
    expect(unsure.amountNeedsCheck).toBe(true);
    expect(unsure.notes).toMatch(/Please check the total/);
    const invoice = buildExpenseSummaryFromText("TAX INVOICE\nOfficeworks\nTOTAL 48.00");
    expect(invoice.documentKind).toBe("tax_invoice");
  });
});
