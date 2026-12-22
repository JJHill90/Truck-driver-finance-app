/**
 * 22–23 Dec 2026 audits: Suite line-item save, clear-receipt fields, Hub income Payer.
 */
const { descriptionFromDocument, applyDescription, savedExpenseFromScan } = require("./lib/scan-description");
const { guessPrintedExtras, buildExpenseSummaryFromText } = require("./lib/local-receipt-ocr");
const { parseTaxInvoice, applyTaxInvoiceToOcr, supplierCannotIssueTaxInvoice } = require("./lib/income-invoice");
const { forceIncomeResult } = require("./lib/receipt-ocr");
const { sanitizeIncomeFields } = require("./lib/income-labels");
const { incomeReviewCardHtml } = require("./public/income-review-card");
const { enrichOcrFromVendors } = require("./lib/vendor-enrichment");
const { categorizeExpense } = require("./lib/product-category-rules");

const REDGUM_ITEMS = [
  { description: "drill bits", amount: 33 },
  { description: "Adjustable wrench", amount: 55 },
  { description: "Safety boots", amount: 132 },
];

const ACCOUNTANT_OCR = `TAX INVOICE a
Northside Tax Accounting INVOICE rio
NTA-2026-77
Level 2, 88 Gympie Road, Kedron QLD 4031
ABN 16402001007 Iuoice date
GST registered 20/11/2026
Due date
Bill to 041212026
Harbour Street Consulting
Preparation of 2025-26 individual return 1 $500.00 $500.00
GST 10% $50.00
TOTAL due $550.00`;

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

const TOOLS_OCR = `Ironbark Tools
Logan Central
ABN 98 911 000 111
TAX INVOICE
1/2 inch socket set $187.00
TOTAL $187.00
GST $17.00
Paid by Visa ****4412`;

const PARKING_OCR = `CityPark Brisbane
Date: 2026-11-07
Parking 2 hours $16.50
TOTAL $16.50
GST $1.50
Payment method: EFTPOS`;

const HARTLEY_OCR = `Hartley Fresh Market
ABN 36 778 899 001
Date: 02/11/2026
TAX INVOICE
Receipt 33901
Milk 3.50
Apples 2.00 GST-free
TOTAL $22.60
GST INCLUDED $1.10
EFTPOS ****2281`;

const HUB_INVOICE = `TAX INVOICE 1/2
Western Rim Transport INVOICE no
WRT-2261
Owner-driver PO Box 40, Roma QLD 4455
ABN 26 618 773 009
GST registered
Invoice date 1 Nov 2026
Due date 15 Nov 2026
Bill to
Atlas Freight Solutions Pty Ltd
ABN 20 246 801 358
Linehaul Roma-Brisbane (4 trips) 4 $500.00 $2,200.00
TOTAL due $7,260.00
GST 10% $660.00`;

describe("23 Dec audit — Suite saved line items", () => {
  it("keeps Safety boots when a Redgum scan is mapped onto the ledger row", () => {
    expect(descriptionFromDocument({ lineItems: REDGUM_ITEMS, vendor: "Redgum Hardware" })).toMatch(
      /Safety boots/
    );
    const truncated = {
      description: "drill bits; Adjustable wrench",
      lineItems: REDGUM_ITEMS,
      vendor: "Redgum Hardware",
    };
    applyDescription(truncated);
    expect(truncated.description).toMatch(/Safety boots/);
    const saved = savedExpenseFromScan(
      { vendor: "Redgum Hardware", description: "drill bits; Adjustable wrench", amount: 220 },
      { vendor: "Redgum Hardware", lineItems: REDGUM_ITEMS, receiptNumber: "77402", paymentMethod: "eftpos" }
    );
    expect(saved.lineItems.map((row) => row.description)).toEqual([
      "drill bits",
      "Adjustable wrench",
      "Safety boots",
    ]);
    expect(saved.description).toMatch(/Safety boots/);
    expect(saved.receiptNumber).toBe("77402");
    expect(saved.paymentMethod).toBe("eftpos");
  });
});

describe("22 Dec Suite audit — clear receipt fields", () => {
  it("reads invoice numbers, printed payment methods, and a non-GST Invoice label", () => {
    expect(guessPrintedExtras(ACCOUNTANT_OCR).receiptNumber).toBe("NTA-2026-77");
    expect(guessPrintedExtras(HANDYMAN_OCR).receiptNumber).toBe("RH-118");
    expect(guessPrintedExtras(HARTLEY_OCR).receiptNumber).toBe("33901");
    expect(guessPrintedExtras("Redgum Hardware\nReceipt 77402\nTOTAL 220.00").receiptNumber).toBe("77402");
    expect(guessPrintedExtras(TOOLS_OCR).paymentMethod).toBe("visa");
    expect(guessPrintedExtras(PARKING_OCR).paymentMethod).toBe("eftpos");
    expect(guessPrintedExtras(HANDYMAN_OCR).paymentMethod).toBe("cash");
    expect(guessPrintedExtras(HARTLEY_OCR).paymentMethod).toBe("eftpos");
    expect(supplierCannotIssueTaxInvoice(HANDYMAN_OCR, false)).toBe(true);
    const handyman = buildExpenseSummaryFromText(HANDYMAN_OCR);
    expect(handyman.documentKind).toBe("invoice");
    const confirmed = forceIncomeResult({ ...handyman, documentType: "expense" }, "expense", "suite");
    expect(confirmed.documentKind).toBe("invoice");
    expect(confirmed.documentKind).not.toBe("tax_invoice");
    const accountant = buildExpenseSummaryFromText(ACCOUNTANT_OCR);
    expect(accountant.receiptNumber).toBe("NTA-2026-77");
    expect(accountant.documentKind).toBe("tax_invoice");
  });

  it("keeps Suite timed meal slots", () => {
    expect(
      categorizeExpense({
        product: "suite",
        vendor: "Saltbush Diner",
        text: "Saltbush Diner\nRump steak dinner $36.30\nTOTAL $44.00",
        suggested: "meals_dinner",
      }).category
    ).toBe("meals_dinner");
    const suite = enrichOcrFromVendors(
      {
        vendor: "Saltbush Diner",
        suggestedCategory: "meals_dinner",
        rawText: "Saltbush Diner\nRump steak dinner $36.30\nTOTAL $44.00",
      },
      [],
      "expense",
      "suite"
    );
    expect(suite.suggestedCategory).toBe("meals_dinner");
  });
});

describe("23 Dec Hub audit — income invoice Payer", () => {
  it("puts the billed client in Payer and keeps the issuer as the business", () => {
    const parsed = parseTaxInvoice(HUB_INVOICE, { product: "haulage" });
    expect(parsed.issuer).toBe("Western Rim Transport");
    expect(parsed.entity).toBe("Western Rim Transport");
    expect(parsed.billTo).toMatch(/Atlas Freight Solutions/);
    expect(parsed.payer).toMatch(/Atlas Freight Solutions/);
    expect(parsed.payer).not.toBe("Western Rim Transport");
    const ocr = applyTaxInvoiceToOcr({ rawText: HUB_INVOICE, documentType: "income" }, { product: "haulage" });
    sanitizeIncomeFields(ocr);
    expect(ocr.entity).toBe("Western Rim Transport");
    expect(ocr.payer).toMatch(/Atlas Freight Solutions/);
    const confirmed = forceIncomeResult({ ...ocr, documentType: "income" }, "income", "haulage");
    expect(confirmed.payer).toMatch(/Atlas Freight Solutions/);
    expect(confirmed.entity).toBe("Western Rim Transport");
    const html = incomeReviewCardHtml(confirmed, { product: "haulage", filename: "14_hub_owner_driver_invoice.pdf" });
    expect(html).toMatch(/<span>Payer<\/span><strong>Atlas Freight Solutions/);
    expect(html).toMatch(/income-confirm-entity"[^>]*value="Western Rim Transport"/);
    expect(html).not.toMatch(/<span>Payer<\/span><strong>Western Rim Transport/);
  });
});
