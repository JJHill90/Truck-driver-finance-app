const { buildExpenseSummaryFromText } = require("./lib/local-receipt-ocr");
const { isWeakVendor } = require("./lib/ocr-keywords");
const { descriptionFromDocument } = require("./lib/scan-description");
const { mealCategoryForReceipt } = require("./lib/product-category-rules");
const { enrichOcrFromVendors } = require("./lib/vendor-enrichment");

const CALVINO = `Calvino
Wallan Inbound
BP Service Centre
1015 Hume Hwy
Wallan Vic
ABN: 39 474 985 804
#1191613-11 Matilda T 01-Dec-2026 13:05:52
TALL FLAT WHITE* $8.90
-> 2 SUGAR
Lemon Slice* $5.80
TOTAL $14.70
GST Subtotal $14.70
GST Amount $1.34
EFTPOS MANUAL $14.70
Please E-mail feedback to: info@calvinocoffee.com.au`;

const GARBAGE = "Wallan Vic\nSY 2 wal ol (oat o- 3 (Gi A - TA -; IESE Re Bei dans LLB y";

describe("Calvino Wallan cafe receipt", () => {
  const summary = buildExpenseSummaryFromText(CALVINO);

  it("keeps the cafe name and drops the address and OCR noise", () => {
    expect(summary.vendor).toMatch(/^Calvino/);
    expect(summary.vendor).toMatch(/Wallan Inbound/);
    expect(summary.vendor).toMatch(/BP/);
    expect(summary.vendor).not.toMatch(/Wallan Vic/);
    expect(isWeakVendor(GARBAGE.split("\n")[1])).toBe(true);
    expect(isWeakVendor("Wallan Vic")).toBe(true);
    const junk = buildExpenseSummaryFromText(GARBAGE);
    expect(junk.vendor || "").toBe("");
  });

  it("reads the docket fields and files 1pm coffee as lunch", () => {
    expect(summary.date).toBe("2026-12-01");
    expect(summary.amount).toBe(14.7);
    expect(summary.vendorAbn).toBe("39 474 985 804");
    expect(summary.gstAmount).toBe(1.34);
    expect(summary.receiptNumber).toBe("1191613-11");
    expect(summary.paymentMethod).toBe("eftpos");
    expect(summary.suggestedCategory).toBe("meals_lunch");
    expect(summary.suggestedCategory).not.toBe("meals");
    expect(mealCategoryForReceipt(CALVINO)).toBe("meals_lunch");
    const items = summary.lineItems.filter((row) => row.amount);
    expect(items.map((row) => row.amount)).toEqual(expect.arrayContaining([8.9, 5.8]));
    const description = descriptionFromDocument({
      text: CALVINO,
      lineItems: summary.lineItems,
      vendor: summary.vendor,
    });
    expect(description).toMatch(/flat white/i);
    expect(description).toMatch(/lemon slice/i);
    expect(description).not.toMatch(/IESE|Wallan Vic/);
  });

  it("does not let vendor enrichment turn the cafe into an overnight meal", () => {
    const enriched = enrichOcrFromVendors({ ...summary, rawText: CALVINO }, []);
    expect(enriched.vendor).toMatch(/Calvino/);
    expect(enriched.suggestedCategory).toBe("meals_lunch");
    expect(enriched.suggestedCategory).not.toBe("meals");
  });
});
