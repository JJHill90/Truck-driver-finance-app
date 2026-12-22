/**
 * Monday 21 Dec 2026 audit: scanner accuracy and misrepresented expenses/income
 * on Driver Hub Taxation Hub and Go Taxation Suite.
 */
const fs = require("fs");
const path = require("path");
const { applyGstTotalSanity, gstTotalMismatch, settleUnreadScan, resolveConfirmDate } = require("./lib/scan-quality");
const { cleanPartyName, cleanLineItemDescription, repairOcrKeywords } = require("./lib/ocr-keywords");
const { parseTaxInvoice, applyTaxInvoiceToOcr, cleanInvoiceLine } = require("./lib/income-invoice");
const { applyFuelLineItems, parseFuelPurchase, formatFuelPurchaseLine, polishBreakdown } = require("./lib/fuel-line-items");
const { guessPrintedExtras, buildExpenseSummaryFromText } = require("./lib/local-receipt-ocr");
const { applyAbnEntityPairing } = require("./lib/abn-entity");
const { incomeReviewCardHtml } = require("./public/income-review-card");

const enhSrc = fs.readFileSync(path.join(__dirname, "public/enhancements.js"), "utf8");

const NIGHT_OWL_BAD = {
  vendor: "Night Owl DIESEL Coomera",
  amount: 3407,
  gst: 198,
  gstAmount: 198,
  date: null,
  dateNeedsInput: true,
  rawText: "Night Owl DIESEL Coomera\nABN TA 1760 3407.00\nGST INCLUDED 198",
};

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
55 Port Road, Brisbane QLD 4170
Linehaul Roma-Brishane (4 trips) 4 $500.00 $2,200.00
Linehaul Roma-Toowoomba (6 trips) 6 $500.00 $3,300.00
Waiting time / detention 10 h $100.00 $1,100.00
SUBTOTAL (ex GST) $6,600.00
GST 10% $660.00
TOTAL due $7,260.00`;

describe("21 Dec audit — missing date and GST mismatch", () => {
  it("blocks confirm when the scan date is missing", () => {
    expect(resolveConfirmDate({}, { date: null, dateNeedsInput: true })).toEqual({
      date: "",
      missing: true,
    });
    expect(enhSrc).toMatch(/btn\.disabled = missing/);
    expect(enhSrc).toMatch(/scanTotalIsMissing/);
    expect(enhSrc).toMatch(/scanDateIsMissing/);
    expect(enhSrc).toMatch(/ensureScanDateField/);
    expect(enhSrc).toMatch(/box\.__enhToken === latest\.token/);
    expect(enhSrc).toMatch(/payload\.date = ""/);
  });

  it("flags GST that is neither $0 nor about total/11 on a single-item docket", () => {
    expect(gstTotalMismatch(3407, 198, "Night Owl DIESEL")).toBe(true);
    expect(gstTotalMismatch(459.8, 41.8, "Diesel 220.00L")).toBe(false);
    expect(gstTotalMismatch(22.6, 1.1, "Apples (GST-free)\nYoghurt (GST-free)")).toBe(false);
    const flagged = applyGstTotalSanity({ ...NIGHT_OWL_BAD });
    expect(flagged.amountNeedsCheck).toBe(true);
    expect(flagged.gstUnsure).toBe(true);
    expect(flagged.gstTotalMismatch).toBe(true);
    expect(flagged.notes).toMatch(/does not match the total/);
    expect(enhSrc).toMatch(/enh-gst-mismatch/);
  });

  it("asks for a retake instead of keeping a faded $3,407 Night Owl total", () => {
    const settled = settleUnreadScan({ ...NIGHT_OWL_BAD });
    expect(settled.reshoot).toBe(true);
    expect(settled.amount).toBeNull();
    expect(settled.notes).toMatch(/too blurry\/faded to read/);
  });
});

describe("21 Dec audit — income payer and description", () => {
  it("stores the owner-driver payer and strips the trailing trip quantity", () => {
    expect(cleanInvoiceLine("Linehaul Roma-Brishane (4 trips) 4 $500.00 $2,200.00")).toBe(
      "Linehaul Roma-Brisbane (4 trips)"
    );
    const parsed = parseTaxInvoice(HUB_INVOICE, { product: "haulage" });
    expect(parsed.issuer).toBe("Western Rim Transport");
    expect(parsed.payer).toMatch(/Atlas Freight Solutions/);
    expect(parsed.billTo).toMatch(/Atlas Freight Solutions/);
    expect(parsed.description).toMatch(/Atlas Freight Solutions/);
    expect(parsed.description).toMatch(/Linehaul Roma-Brisbane \(4 trips\)/);
    expect(parsed.description).not.toMatch(/\(4 trips\) 4/);
    expect(parsed.description).not.toMatch(/Brishane/);
    const ocr = applyTaxInvoiceToOcr(
      { rawText: HUB_INVOICE, documentType: "income" },
      { product: "haulage" }
    );
    expect(ocr.payer).toMatch(/Atlas Freight Solutions/);
    expect(ocr.entity).toBe("Western Rim Transport");
    const html = incomeReviewCardHtml(ocr, { product: "haulage", filename: "14.pdf" });
    expect(html).toMatch(/Payer/);
    expect(html).toMatch(/Atlas Freight Solutions/);
    expect(html).toMatch(/Western Rim Transport/);
  });
});

describe("21 Dec audit — fuel lines, EFTPOS, vendor and line-item polish", () => {
  it("formats unleaded grade, litres and pump price instead of generic FUEL", () => {
    const parsed = parseFuelPurchase("Unleaded 91  48.00L @ 1.925\nFUEL $92.40");
    expect(formatFuelPurchaseLine(parsed)).toBe("Unleaded 91 48.00L @ 1.925");
    const metro = applyFuelLineItems({
      amount: 92.4,
      fuelType: "unleaded",
      dieselLitres: 48,
      description: "FUEL",
      rawText: "Metro Fuels Springfield\nUnleaded 91  48.00L @ 1.925\nFUEL $92.40\nTOTAL $92.40",
      lineItems: [{ description: "FUEL", amount: 92.4 }],
    });
    expect(metro.lineItems[0].description).toMatch(/Unleaded 91 48\.00L @ 1\.925/);
    expect(metro.description).toMatch(/Unleaded 91/);
    const lakeview = applyFuelLineItems({
      amount: 77,
      fuelType: "unleaded",
      dieselLitres: 40,
      description: "VOICE A · aded 91 40.00L 1.925",
      rawText: "Lakeview Fuels Capalaba\nUnleaded 91  40.00L @ 1.925\nFUEL\nTOTAL $77.00",
      lineItems: [],
    });
    expect(lakeview.lineItems[0].description).toMatch(/Unleaded 91 40\.00L/);
    const fadedLake = applyFuelLineItems({
      amount: 77,
      fuelType: "unleaded",
      dieselLitres: 40,
      rawText: "Lakeview Fuels Capalaba\nleaded 91 40.60L 1.925\nFUEL\nTOTAL $77.00",
      lineItems: [],
    });
    expect(fadedLake.lineItems[0].description).toBe("Unleaded 91 40.00L @ 1.925");
  });

  it("reads EFTPOS from a light-fade EETPOS line", () => {
    expect(repairOcrKeywords("EETPOS ****2281")).toMatch(/EFTPOS/);
    expect(guessPrintedExtras("Hartley Fresh Market\nTOTAL $22.60\nEETPOS ****2281").paymentMethod).toBe(
      "eftpos"
    );
    expect(guessPrintedExtras("Hartley Fresh Market\nTOTAL $22.60\nERTROS ****2281").paymentMethod).toBe(
      "eftpos"
    );
    const hartley = buildExpenseSummaryFromText(
      "Hartley Fresh Market\nABN 36 778 899 001\nDate: 02/11/2026\nTOTAL $22.60\nGST INCLUDED $1.10\nEETPOS ****2281"
    );
    expect(hartley.paymentMethod).toBe("eftpos");
  });

  it("cleans the ABN panel vendor and a clipped Lakeview header", () => {
    expect(cleanPartyName("Ironbark Tools (Logan Central")).toBe("Ironbark Tools");
    expect(cleanPartyName("akeview Fuels Capalaba 8")).toBe("Lakeview Fuels Capalaba");
    const tools = {
      vendor: "Ironbark Tools",
      vendorAbn: "98 911 000 111",
      rawText: "Ironbark Tools (Logan Central\nABN 98 911 000 111\nLogan Central\nTOTAL $187.00",
    };
    applyAbnEntityPairing(tools, "expense");
    expect(String(tools.abnEntityMatch && tools.abnEntityMatch.entity) || "").not.toMatch(/\($/);
    expect(enhSrc).toMatch(/cleanScanVendorName/);
  });

  it("strips a stray two-letter OCR prefix from a meal line", () => {
    expect(cleanLineItemDescription("Sh Rump steak dinner")).toBe("Rump steak dinner");
    expect(cleanLineItemDescription("ivi Lemonade")).toBe("Lemonade");
    expect(cleanLineItemDescription("2 Rump steak dinner")).toBe("2 Rump steak dinner");
    expect(cleanLineItemDescription("XL shirt")).toBe("XL shirt");
    const meal = polishBreakdown(
      [{ type: "line", label: "Sh Rump steak dinner", amount: 36.3 }],
      { lineItems: [{ description: "Rump steak dinner", amount: 36.3 }] }
    );
    expect(meal[0].label).toBe("Rump steak dinner");
    const fuel = polishBreakdown(
      [{ type: "line", label: "FUEL", amount: 92.4 }],
      { lineItems: [{ description: "Unleaded 91 48.00L @ 1.925", amount: 92.4 }] }
    );
    expect(fuel[0].label).toBe("Unleaded 91 48.00L @ 1.925");
  });
});
