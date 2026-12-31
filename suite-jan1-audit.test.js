/**
 * 1 Jan 2027 Suite audit: approve-card sync, faded scan category,
 * NBN plan-speed lines, G10 line fallback, and depreciation explainer.
 */
const fs = require("fs");
const path = require("path");
const { polishSuiteExpenseScan } = require("./lib/suite/scan-polish");
const { normalizeExpenseLineItems } = require("./lib/invoice-line-normalize");
const { buildBasPack } = require("./lib/suite/bas-pack");
const { inspectExpense } = require("./lib/suite/instant-asset-sorter");
const suiteJs = fs.readFileSync(path.join(__dirname, "public/suite.js"), "utf8");
const suiteCss = fs.readFileSync(path.join(__dirname, "public/suite.css"), "utf8");

describe("1 Jan Suite scan repairs", () => {
  it("keeps the printed NBN 50/20 amount instead of 20 × $33", () => {
    const ocr = {
      rawText: "Coral Coast Telecom\nNBN 50/20 $33.00\nMobile plan $55.00\nTotal $88.00",
      amount: 88,
      gstAmount: 8,
      suggestedCategory: "other_work",
      confidence: "medium",
      lowConfidence: true,
      lineItems: [
        { description: "NBN 50/20", amount: 33 },
        { description: "Mobile plan", amount: 55 },
      ],
    };
    normalizeExpenseLineItems(ocr);
    expect(ocr.lineItems.find((row) => /NBN/i.test(row.description)).amount).toBe(660);
    polishSuiteExpenseScan(ocr);
    expect(ocr.lineItems.find((row) => /NBN/i.test(row.description)).amount).toBe(33);
    expect(ocr.suggestedCategory).toBe("phone_internet");
    expect(ocr.workUsePrompt).toBe(true);
    expect(ocr.confidence).toBe("low");
  });

  it("does not suggest work accommodation for a grocery docket", () => {
    const ocr = polishSuiteExpenseScan({
      rawText: "Hartley Fresh Market\nReceipt 33901\nBananas 4.50",
      vendor: "Hartley Fresh Market",
      suggestedCategory: "accommodation",
      amount: 22.6,
    });
    expect(ocr.suggestedCategory).toBe("other_work");
    expect(ocr.categoryNeedsCheck).toBe(true);
  });

  it("keeps accommodation when the receipt names a hotel", () => {
    const ocr = polishSuiteExpenseScan({
      rawText: "Harbour Motel\nRoom rate 180.00",
      vendor: "Harbour Motel",
      suggestedCategory: "accommodation",
      amount: 180,
    });
    expect(ocr.suggestedCategory).toBe("accommodation");
  });
});

describe("1 Jan Suite BAS and depreciation", () => {
  it("uses receipt lines so a $38.50 saw-blade line stays out of G10", () => {
    const pack = buildBasPack(
      {
        expenses: [
          {
            id: "bunnings",
            date: "2026-11-12",
            amount: 467.5,
            gstAmount: 42.5,
            category: "tools_equipment",
            receiptId: "r1",
          },
        ],
        income: [],
        receipts: [
          {
            id: "r1",
            linkedExpenseId: "bunnings",
            ocrResult: {
              lineItems: [
                { description: "Drop saw", amount: 429 },
                { description: "Saw blades", amount: 38.5 },
              ],
            },
          },
        ],
      },
      { financialYear: "2026-27", gstRegistered: true, entityType: "sole_trader" },
      { financialYear: "2026-27", quarter: "q2", product: "suite" }
    );
    expect(pack.boxes.find((box) => box.atoBox === "G10").amount).toBe(429);
    expect(pack.boxes.find((box) => box.atoBox === "G11").amount).toBe(38.5);
  });

  it("explains method, life, days held and the write-off comparison", () => {
    const line = inspectExpense(
      {
        id: "bunnings",
        date: "2026-11-12",
        amount: 467.5,
        category: "tools_equipment",
        vendor: "Bunnings",
      },
      { entityType: "employee", financialYear: "2026-27" },
      "2026-27"
    ).lines[0];
    expect(line.treatment).toBe("depreciate");
    expect(line.method).toBe("prime_cost");
    expect(line.effectiveLifeYears).toBe(4);
    expect(line.startDate).toBe("2026-11-12");
    expect(line.daysHeld).toBeGreaterThan(0);
    expect(line.comparison.instantWriteOff).toBe(467.5);
    expect(line.comparison.declineInValue).toBeGreaterThan(0);
    expect(line.closingValue).toBeGreaterThan(0);
  });
});

describe("1 Jan Suite client copy", () => {
  it("syncs approve fields and uses Suite reconciler wording", () => {
    expect(suiteJs).toMatch(/syncSuiteApproveFields/);
    expect(suiteJs).toMatch(/Approve income invoice/);
    expect(suiteJs).toMatch(/phone or internet bills/);
    expect(suiteJs).not.toMatch(/fuel dockets/);
    expect(suiteJs).toMatch(/depreciation explainer/);
    expect(suiteCss).toMatch(/#view-expenses \.grid-2/);
  });
});
