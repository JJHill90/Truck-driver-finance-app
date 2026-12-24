/**
 * End-to-end scanner gate. Starts the real server and POSTs the fixture
 * files as multipart, the same way the browser uploads a scan.
 * Tesseract, abort handling and image conversion are not mocked.
 *
 * With no OPENAI_API_KEY this must pass on local Tesseract.
 * When a vision key is set, the same assertions run with cloud OCR enabled.
 */
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

process.env.NODE_ENV = "test";
delete process.env.ABR_GUID;

const auth = require("./lib/auth");
const suite = require("./lib/suite");
const { repairOcrKeywords, cleanPartyName, isWeakVendor } = require("./lib/ocr-keywords");
const { categorizeExpense } = require("./lib/product-category-rules");
const suiteMenus = require("./lib/suite/menus");
const { buildExpenseSummaryFromText, guessAbn } = require("./lib/local-receipt-ocr");
const { parseTaxInvoice } = require("./lib/income-invoice");

const strongPass = "RoadSafe!99x";
const fixtures = path.join(__dirname, "test", "fixtures");
const FUEL = {
  vendor: /OUTBACK/i,
  date: "2026-11-01",
  amount: 86.4,
  gst: 7.85,
  abn: /53\s*004\s*085\s*616/,
  litres: 64.2,
};

function cookiePair(res) {
  const raw = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  const line = raw[0] || res.headers.get("set-cookie") || "";
  return String(line).split(";")[0];
}

function multipart(file, mime, purpose) {
  const buf = fs.readFileSync(path.join(fixtures, file));
  const form = new FormData();
  form.append("file", new Blob([buf], { type: mime }), file);
  form.append("mimeType", mime);
  form.append("filename", file);
  form.append("purpose", purpose);
  form.append("forceDuplicate", "true");
  return form;
}

describe("scanner gate — real HTTP upload", () => {
  let server;
  let port;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "scanner-gate-"));

  beforeAll(async () => {
    auth.setDataDirForTests(tmp);
    suite.setDataDirForTests(tmp);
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
    suite.setDataDirForTests(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  async function session(base) {
    const name = `gate_${base.replace(/\W/g, "")}_${Date.now().toString(36)}`;
    auth.registerUser(name, strongPass, {}, `${name}@example.test`);
    const login = await fetch(`http://127.0.0.1:${port}${base}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: name, password: strongPass }),
    });
    expect(login.status).toBe(200);
    return cookiePair(login);
  }

  async function scan(base, cookie, file, mime, purpose) {
    const res = await fetch(`http://127.0.0.1:${port}${base}/receipts/scan`, {
      method: "POST",
      headers: { cookie, accept: "application/json" },
      body: multipart(file, mime, purpose),
    });
    const body = await res.json();
    expect(res.status, JSON.stringify(body).slice(0, 500)).toBe(200);
    return body;
  }

  function expectFuel(body) {
    const o = body.ocrResult || {};
    const notes = String(o.notes || "");
    expect(o.ocrError || "").not.toMatch(/timeout|abort/i);
    expect(notes).not.toMatch(/Couldn't read this receipt/);
    expect(o.ocrSource).not.toBe("unreadable");
    expect(o.vendor || "").toMatch(FUEL.vendor);
    expect(o.date).toBe(FUEL.date);
    expect(Number(o.amount)).toBeCloseTo(FUEL.amount, 2);
    expect(Number(o.gstAmount ?? o.gst)).toBeCloseTo(FUEL.gst, 2);
    expect(String(o.vendorAbn || "")).toMatch(FUEL.abn);
    expect(Number(o.dieselLitres)).toBeCloseTo(FUEL.litres, 1);
  }

  it("reads the fuel fixtures and the tax invoice on Hub and Suite", async () => {
    for (const base of ["/api/haulage", "/api/suite"]) {
      const cookie = await session(base);
      expectFuel(await scan(base, cookie, "receipt-clean.png", "image/png", "expense"));
      expectFuel(await scan(base, cookie, "receipt-faded-exif6.jpg", "image/jpeg", "expense"));
      expectFuel(await scan(base, cookie, "receipt.heic", "image/heic", "expense"));
      const faded = await scan(base, cookie, "receipt-faded-thermal.jpg", "image/jpeg", "expense");
      const fadedOcr = faded.ocrResult || {};
      expect(fadedOcr.vendor || "").toMatch(/CEDAR RIDGE/i);
      expect(fadedOcr.date).toBe("2026-11-08");
      expect(Number(fadedOcr.amount)).toBeCloseTo(96.8, 2);
      expect(Number(fadedOcr.gstAmount ?? fadedOcr.gst)).toBeCloseTo(8.8, 2);
      expect(Number(fadedOcr.dieselLitres)).toBeCloseTo(48.5, 1);
      expect(String(fadedOcr.paymentMethod || "")).toMatch(/visa/i);
      expect(String(fadedOcr.notes || "")).not.toMatch(/Couldn't read/);

      const pdf = await scan(base, cookie, "tax-invoice-2page.pdf", "application/pdf", "income");
      const o = pdf.ocrResult || {};
      const notes = String(o.notes || "");
      expect(o.ocrError || "").not.toMatch(/timeout|abort/i);
      expect(notes).not.toMatch(/Couldn't read this receipt/);
      expect(o.documentKind).toBe("tax_invoice");
      expect(o.documentKind).not.toBe("payslip");
      expect(o.suggestedIncomeType).not.toBe("salary_wages");
      expect(o.suggestedIncomeType).toBe(base.includes("suite") ? "business_income" : "remittance_owner");
      expect(o.date).toBe("2026-11-01");
      expect(o.dueDate).toBe("2026-11-15");
      expect(Number(o.gstAmount)).toBe(75);
      expect(Number(o.taxableIncome)).toBe(750);
      expect(Number(o.grossTotal)).toBe(825);
      expect(Number(o.netPay || o.amount)).toBe(750);
      expect(String(o.vendorAbn || "")).toMatch(/53\s*004\s*085\s*616/);
      expect(o.invoiceNumber || "").toMatch(/1842/);
      expect(notes).not.toMatch(/payslip/i);
    }
  }, 180000);

  it("returns an explicit error for a blank image, never a no-flags result", async () => {
    for (const base of ["/api/haulage", "/api/suite"]) {
      const cookie = await session(base);
      const body = await scan(base, cookie, "blank.png", "image/png", "expense");
      const o = body.ocrResult || {};
      const notes = `${o.notes || ""} ${body.compliance && body.compliance.summary ? body.compliance.summary : ""}`;
      expect(o.ocrSource).toBe("unreadable");
      expect(notes).toMatch(/Couldn't read this receipt/);
      expect(notes).not.toMatch(/no ATO compliance flags/i);
      expect(notes).not.toMatch(/within ATO policy/i);
      expect(body.compliance && body.compliance.status).not.toBe("within_policy");
    }
  }, 60000);

  it("reads invoice GST, the invoice date and the income type, and does not treat a shop docket as income", async () => {
    for (const base of ["/api/haulage", "/api/suite"]) {
      const cookie = await session(base);
      const file = base.includes("suite") ? "invoice-suite-2420.pdf" : "invoice-hub-7260.pdf";
      const body = await scan(base, cookie, file, "application/pdf", "income");
      const o = body.ocrResult || {};
      expect(o.suggestedIncomeType).not.toBe("salary_wages");
      expect(o.suggestedIncomeType).toBe(base.includes("suite") ? "business_income" : "remittance_owner");
      expect(o.date).toBe("2026-11-01");
      expect(o.dueDate).toBe("2026-11-15");
      expect(String(o.vendorAbn || "")).toMatch(/53\s*004\s*085\s*616/);
      if (base.includes("suite")) {
        expect(Number(o.gstAmount)).toBe(220);
        expect(Number(o.grossTotal || o.amount)).toBe(2420);
        expect(Number(o.netPay || o.taxableIncome)).toBe(2200);
      } else {
        expect(Number(o.gstAmount)).toBe(660);
        expect(Number(o.grossTotal || o.amount)).toBe(7260);
        expect(Number(o.netPay || o.taxableIncome)).toBe(6600);
        expect(o.issuer || "").toBe("Western Rim Transport");
        expect(o.entity || "").toBe("Western Rim Transport");
        expect(o.payer || "").toBe("Harbour Street Consulting");
        expect(o.billTo || "").toBe("Harbour Street Consulting");
        expect(o.description || "").not.toMatch(/\bel$/);
      }
      const shop = await scan(base, cookie, "officeworks-receipt.pdf", "application/pdf", "expense");
      expect(shop.ocrResult && shop.ocrResult.offerAsIncome).not.toBe(true);
      const customer = await scan(base, cookie, "invoice-suite-2420.pdf", "application/pdf", "expense");
      expect(customer.ocrResult && customer.ocrResult.offerAsIncome).toBe(true);
    }
  }, 120000);

  it("renders PDFs 13 and 14 as tax invoices on the review card in both apps", async () => {
    const { incomeReviewCardHtml } = require("./public/income-review-card");
    const cases = [
      {
        file: "14-hub-invoice.pdf",
        product: "haulage",
        party: /Western Rim Transport/,
        notParty: /GST registered|Atlas/,
        billTo: /Atlas Freight Solutions/,
        invoice: "WRT-2261",
        gst: 660,
        total: 7260,
      },
      {
        file: "13-suite-invoice.pdf",
        product: "suite",
        party: /Harbour Street Consulting/,
        notParty: /GST registered|Northside/,
        billTo: /Northside Consulting/,
        invoice: "HSC-1047",
        gst: 220,
        total: 2420,
      },
    ];
    for (const row of cases) {
      for (const base of ["/api/haulage", "/api/suite"]) {
        const cookie = await session(base);
        const body = await scan(base, cookie, row.file, "application/pdf", "income");
        const o = body.ocrResult || {};
        const product = base.includes("suite") ? "suite" : "haulage";
        const html = incomeReviewCardHtml(o, { product, filename: row.file });
        const kind = (html.match(/id="income-confirm-kind"[\s\S]*?<option value="([^"]*)" selected/) || [])[1];
        const type = (html.match(/id="income-confirm-type"[\s\S]*?<option value="([^"]*)" selected/) || [])[1];
        const header = (html.match(/<h3>([^<]+)<\/h3>/) || [])[1];
        const abn = (html.match(/id="income-confirm-abn"[^>]*value="([^"]*)"/) || [])[1] || "";
        const party = (html.match(/id="income-confirm-entity"[^>]*value="([^"]*)"/) || [])[1] || "";
        const bill = (html.match(/id="income-confirm-billto"[^>]*value="([^"]*)"/) || [])[1] || "";
        const invoiceNo = (html.match(/id="income-confirm-invoice"[^>]*value="([^"]*)"/) || [])[1] || "";
        const gstBox = html.match(/id="income-confirm-gst-reg"[^>]*>/) || [];
        expect(kind, `${row.file} ${base} kind`).not.toBe("payslip");
        expect(kind).toBe("tax_invoice");
        expect(type, `${row.file} ${base} type`).not.toBe("salary_wages");
        expect(type).toBe(product === "suite" ? "business_income" : "remittance_owner");
        if (product === "haulage") expect(header).not.toBe("Approve remittance / payslip?");
        expect(header).toBe("Approve tax invoice?");
        expect(abn.replace(/\s/g, "")).toBe("53004085616");
        expect(gstBox[0] || "").toMatch(/\bchecked\b/);
        if (product === row.product) {
          expect(party).toMatch(row.party);
          expect(party).not.toMatch(row.notParty);
          expect(bill).toMatch(row.billTo);
          expect(bill).not.toMatch(/Nov|\/20/);
          expect(invoiceNo).toBe(row.invoice);
          expect(party).not.toBe(row.invoice);
          expect(Number(o.gstAmount)).toBe(row.gst);
          expect(Number(o.grossTotal || o.amount)).toBe(row.total);
          const items = JSON.stringify(o.lineItems || []);
          expect(items).toMatch(row.product === "suite" ? /Accounting services/ : /freight/i);
          expect(String(o.description || "").match(new RegExp(row.invoice, "g")) || []).toHaveLength(1);
        }
      }
    }
  }, 120000);
});

describe("scanner gate — printed text", () => {
  it("repairs TOTAL and GST keywords and trims stray name fragments", () => {
    const text = repairOcrKeywords("1oTAL $86.40\n53 INCLUDED $7.85\nVISA ****6104\nReceipt No 18421");
    expect(text).toMatch(/TOTAL/);
    expect(text).toMatch(/GST INCLUDED/);
    const summary = buildExpenseSummaryFromText(text + "\nDIESEL 12.5 L\nPacific Tyre Co Pty Ltd");
    expect(summary.amount).toBeCloseTo(86.4, 2);
    expect(summary.gstAmount).toBeCloseTo(7.85, 2);
    expect(summary.vendor).toMatch(/Pacific Tyre/);
    expect(summary.paymentMethod).toBe("visa");
    expect(summary.receiptNumber).toMatch(/18421/);
    expect(summary.dieselLitres).toBeCloseTo(12.5, 1);
    expect(cleanPartyName("Harbour Street Consulting a")).toBe("Harbour Street Consulting");
    expect(cleanPartyName("Western Rim Transport el")).toBe("Western Rim Transport");
    expect(cleanPartyName("Pacific Tyre Co")).toBe("Pacific Tyre Co");
  });

  it("does not keep a $1 GST figure when the GST line also prints the real amount", () => {
    const parsed = parseTaxInvoice(
      `TAX INVOICE
Invoice number: INV-9
Invoice date: 01/11/2026
Due date: 15/11/2026
Bill to: Logan Freight
ABN 53 004 085 616
GST $1.00
Total GST 10% $220.00
Total 2420.00`,
      { product: "suite", entityType: "sole_trader" }
    );
    expect(parsed.gstAmount).toBe(220);
    expect(parsed.netPay).toBe(2200);
    expect(parsed.date).toBe("2026-11-01");
    expect(parsed.suggestedIncomeType).toBe("business_income");
    expect(parsed.gstUnsure).toBe(false);
  });

  it("reads a misread GST label and prefers total/11 when that amount is also printed", () => {
    const fuel = buildExpenseSummaryFromText("LAKEVIEW FUEL\n5ST INCLUDED $7.00\nDIESEL 40 L\nTOTAL $77.00");
    expect(fuel.gstAmount).toBeCloseTo(7, 2);
    const parts = parseTaxInvoice(
      `TAX INVOICE
From: Roadhouse Parts
ABN 53 004 085 616
Invoice number: INV-26
Invoice date: 01/11/2026
Due date: 15/11/2026
Bill to: Western Rim
Brake parts 260.00
GST 21.00
GST component 26.00
Total 286.00`,
      { product: "haulage" }
    );
    expect(parts.gstAmount).toBe(26);
    expect(parts.vendor || parts.payer).toBeTruthy();
    expect(parts.suggestedIncomeType).toBe("remittance_owner");
    expect(parts.vendorAbn).toMatch(/53/);
    const accountant = parseTaxInvoice(
      `TAX INVOICE
Tax Invoice from Harbour Accounting
ABN: 53 004 085 616
Invoice number: INV-50
Invoice date: 01/11/2026
Due date: 15/11/2026
Bill to: Alex Driver
GST 20.00
Total 550.00
50.00 GST component`,
      { product: "suite", entityType: "sole_trader" }
    );
    expect(accountant.gstAmount).toBe(50);
    expect(accountant.suggestedIncomeType).toBe("business_income");
    expect(accountant.issuer).toMatch(/Harbour Accounting/);
  });

  it("rejects junk vendors and does not file parts as fuel", () => {
    expect(isWeakVendor("banana")).toBe(true);
    expect(isWeakVendor("Indl")).toBe(true);
    expect(isWeakVendor("Roadhouse Parts")).toBe(false);
    const summary = buildExpenseSummaryFromText(
      "Tax Invoice from Roadhouse Parts\nABN 53 004 085 616\nBrake parts\nTOTAL 180.00"
    );
    expect(summary.vendor).toMatch(/Roadhouse Parts/);
    expect(summary.vendorAbn).toMatch(/53/);
    expect(summary.suggestedCategory).toBe("repairs_maintenance");
    expect(
      categorizeExpense({
        product: "haulage",
        vendor: "Roadhouse Parts",
        text: "Brake parts and filters",
        suggested: "fuel",
      }).category
    ).toBe("repairs_maintenance");
    expect(suiteMenus.listMenuCategories("employee").map((row) => row.id)).toContain("parking_tolls");
  });

  it("defaults invoices away from salary, caps GST, and ignores card digits and receipt labels", () => {
    const { incomeTypeForDocument } = require("./lib/receipt-ocr");
    const invoice = {
      documentKind: "tax_invoice",
      rawText: "TAX INVOICE\nFrom: Alex Driver\nBill to: Harbour Freight\nABN 53 004 085 616",
      suggestedIncomeType: "salary_wages",
    };
    expect(incomeTypeForDocument(invoice, "haulage")).toBe("remittance_owner");
    expect(incomeTypeForDocument(invoice, "suite")).toBe("business_income");
    const meal = buildExpenseSummaryFromText(
      "Cafe Lunch\nMeal\nDate: 07/11/2026\nTOTAL $44.00\nGST $44.00\nPAID CARD ****3302"
    );
    expect(meal.date).toBe("2026-11-07");
    expect(meal.suggestedCategory).toMatch(/meal/);
    expect(Number(meal.gstAmount || 0)).toBeLessThanOrEqual(44 / 11 + 0.5);
    expect(meal.paymentMethod).toMatch(/card|visa|eftpos|debit/);
    const labeled = buildExpenseSummaryFromText("Receipt date\nReceipt No 18421\nDiesel 10 L\nTOTAL 20.00");
    expect(labeled.receiptNumber).not.toMatch(/^(date|receipt|eipt|sceipt)$/i);
    expect(labeled.receiptNumber).toMatch(/18421/);
    const insured = buildExpenseSummaryFromText(
      "Harbour Insurance\nInsurance premium\nGST 225.00\nGST 10.00\nTotal 110.00"
    );
    expect(insured.fuelType || "").toBe("");
    expect(Number(insured.gstAmount || 0)).toBeLessThanOrEqual(110 / 11 + 1);
    const { applyDescription } = require("./lib/scan-description");
    const { applyAbnEntityPairing } = require("./lib/abn-entity");
    const printedAbn = buildExpenseSummaryFromText(
      "Harbour Freight\nABN No. 12 345 678 901\nTAX; Harbour Freight INVOICE no\nCartage of general freight 80.00\nGST registered\nTOTAL 88.00"
    );
    applyDescription(printedAbn);
    applyAbnEntityPairing(printedAbn, "expense");
    expect(guessAbn("ABN No. 53 004 085 616").replace(/\s/g, "")).toBe("53004085616");
    expect(String(printedAbn.vendorAbn || "").replace(/\s/g, "")).toBe("12345678901");
    expect(printedAbn.vendor).toMatch(/Harbour Freight/);
    expect(printedAbn.description || "").not.toMatch(/TAX\s*;/);
    expect(printedAbn.description || "").toMatch(/freight/i);
    expect(printedAbn.gstRegistered).toBe(true);
    expect((printedAbn.lineItems || []).some((row) => /freight/i.test(row.description || ""))).toBe(true);
    const suburb = buildExpenseSummaryFromText("Ipswich QLD\nHarbour Hardware\nABN 53 004 085 616\nSaw blades\nTOTAL 88.00\nGST 8.00");
    expect(suburb.vendor).toMatch(/Harbour Hardware/);
    expect(suburb.vendor).not.toMatch(/Ipswich/);
    expect(suburb.gstRegistered).toBe(true);
    const diesel = buildExpenseSummaryFromText(
      "Outback Diesel\nMEDIUM DIESEL\nLitres 330.00\nABN 53 004 085 616\nDate: 07/11/2026\nReceipt No 44108\nGST 62.70\nTOTAL 689.70"
    );
    expect(Number(diesel.amount)).toBeCloseTo(689.7, 2);
    expect(Number(diesel.dieselLitres)).toBeCloseTo(330, 0);
    expect(diesel.fuelType).toBe("diesel");
    expect(diesel.receiptNumber).toBe("44108");
    expect(String(diesel.vendorAbn || "")).toMatch(/53/);
    const junkNo = buildExpenseSummaryFromText("Receipt for\nReceipt Steak\nReceipt DeWalt\nReceipt No 44108\nTOTAL 12.00");
    expect(junkNo.receiptNumber).toBe("44108");
    const gst = buildExpenseSummaryFromText("Accountant tax invoice\nTotal 550.00\nGST 20.00\nGST 50.00");
    expect(Number(gst.gstAmount)).toBe(50);
    expect(gst.suggestedCategory).toBe("tax_affairs");
    const yard = buildExpenseSummaryFromText("Caboolture QLD\nSmith Sawmill\nTimber\nTOTAL 110.00\nGST 10.00");
    expect(yard.vendor).toMatch(/Sawmill/);
    expect(yard.vendor).not.toMatch(/Caboolture/);
    expect(yard.suggestedCategory).toBe("business_supplies");
    const fadedDiesel = buildExpenseSummaryFromText(
      "Cedar Ridge Diesel\n330.00L\nMEDIUM DIESEL\nDate: 08/11/2026\nABN 53 004 085 616\nReceipt 18421\nGST 62.70\nTOTAL 689.70"
    );
    expect(Number(fadedDiesel.amount)).toBeCloseTo(689.7, 2);
    expect(Number(fadedDiesel.dieselLitres)).toBeCloseTo(330, 0);
    expect(fadedDiesel.fuelType).toBe("diesel");
    expect(fadedDiesel.vendor).toMatch(/Cedar Ridge/i);
    expect(fadedDiesel.date).toBe("2026-11-08");
    expect(fadedDiesel.receiptNumber).toBe("18421");
    const toll = buildExpenseSummaryFromText(
      "Statement period 01/10/2026 to 31/10/2026\nGateway Tolling Pty Ltd\nTOTAL 18.40"
    );
    expect(toll.date).toBe("2026-10-31");
    expect(toll.vendor).toMatch(/Gateway Tolling/);
    const mixed = buildExpenseSummaryFromText(
      "Hartley Fresh\nApples 2.00\nGST 1.10\nTOTAL 22.00\nRECEIPT 33901"
    );
    expect(Number(mixed.gstAmount)).toBeCloseTo(1.1, 2);
    expect(mixed.receiptNumber).toBe("33901");
    const { descriptionFromDocument } = require("./lib/scan-description");
    expect(descriptionFromDocument({ text: "Hartley Fresh\nApples 2.00\nRECEIPT 33901\nTOTAL 22.00" })).not.toMatch(/33901/);
    const unticked = buildExpenseSummaryFromText(
      "Riverbank Handyman\nNot GST registered\nABN 53 004 085 616\nGST 0.00\nTOTAL 80.00"
    );
    expect(unticked.gstRegistered).toBe(false);
    const ticked = buildExpenseSummaryFromText("Redgum Hardware\nDrill bits\nABN 53 004 085 616\nGST 20.00\nTOTAL 220.00\nReceipt No 77402");
    expect(ticked.gstRegistered).toBe(true);
    expect(ticked.suggestedCategory).toBe("tools_equipment");
    expect(ticked.receiptNumber).toBe("77402");
    const wear = buildExpenseSummaryFromText("Workwear Direct\nHigh-vis shirt x2\nTOTAL 90.00");
    expect(wear.suggestedCategory).toBe("clothing_protective");
    const site = buildExpenseSummaryFromText("BP Voice\nLakeview Fuels Capalaba\nUnleaded 40.2 L\nTOTAL 77.00\n77.60");
    expect(site.vendor).toMatch(/Lakeview Fuels Capalaba/);
    expect(Number(site.amount)).toBeCloseTo(77, 2);
    expect(site.fuelType).toMatch(/unleaded/);
    expect(Number(site.dieselLitres)).toBeGreaterThan(30);
    const office = buildExpenseSummaryFromText(
      "Springfield Lakes\nOfficeworks Springfield Lakes\nA4 Copy Paper 12.00\nTOTAL 48.00\nReceipt A4"
    );
    expect(office.vendor).toBe("Officeworks");
    expect(office.receiptNumber || "").not.toBe("A4");
    const tollBug = buildExpenseSummaryFromText(
      "Eastern Motorway\nToll charges\nReference 90021\nGST 5.00\nTOTAL 55.00"
    );
    expect(Number(tollBug.amount)).toBe(55);
    expect(tollBug.suggestedCategory).toBe("parking_tolls");
    expect(String(tollBug.receiptNumber || "")).not.toBe("90021");
    const diner = buildExpenseSummaryFromText("Saltbush Diner\nMeal\nGST 4.00\nTOTAL 4.00\n44.00");
    expect(Number(diner.amount)).toBeGreaterThan(4);
    expect(diner.suggestedCategory).toMatch(/meal/);
    const garbled = buildExpenseSummaryFromText("Truck repair\nLabour $3,$80.00\nParts $$770.00\nTOTAL 1150.00");
    expect((garbled.lineItems || []).some((row) => /\$\$|,\s*\$/.test(row.description || ""))).toBe(false);
    const hartley = buildExpenseSummaryFromText("Hartley Fresh\nMilk 3.50\nBread 4.20\nRECEIPT\n33901\nGST 1.10\nTOTAL 22.00");
    expect(hartley.receiptNumber).toBe("33901");
    expect((hartley.lineItems || []).some((row) => /milk/i.test(row.description || ""))).toBe(true);
  });
});

describe("Version 4.52 degraded scans", () => {
  const { scanNeedsReshoot, settleUnreadScan, RESHOOT_NOTE } = require("./lib/scan-quality");
  const { mergeOcrResults, needsVisionFallback } = require("./lib/receipt-ocr");

  const cedar = `i eda Ridge DIESEL Gatton
ABN 31 112 233 445
date: 05/11/2026 04:18
TAX INVOICE
leceipt 88421
DIESEL 330.00L 2.090
UEL (on-road) $689.70
gL $689.70
RELWED $62.70
TCARD %6620`;

  const parking = `2026-11-07 08:50-18:10
INVOICE
ipt 44108
y-bird parking $22.00
TOTAL $22.60
T INCLUDED $2.00
AID CARD 9004
Queen Street Car Park
ABN 57 667 788 900
Receipt 44108
GST INCLUDED $2.00`;

  it("reads Cedar Ridge total, GST and vendor from the garbled contrast text and does not ask for a retake", () => {
    const row = buildExpenseSummaryFromText(cedar);
    expect(row.vendor).toBe("Cedar Ridge Diesel Gatton");
    expect(row.amount).toBeCloseTo(689.7, 2);
    expect(row.gstAmount).toBeCloseTo(62.7, 2);
    expect(row.date).toBe("2026-11-05");
    expect(String(row.vendorAbn).replace(/\s/g, "")).toBe("31112233445");
    expect(row.dieselLitres).toBe(330);
    expect(scanNeedsReshoot(row)).toBe(false);
    expect(needsVisionFallback(row)).toBe(false);
  });

  it("keeps $22.00 when GST is $2.00 and does not use an ABN fragment as the receipt number", () => {
    const row = buildExpenseSummaryFromText(parking);
    expect(row.vendor).toBe("Queen Street Car Park");
    expect(row.amount).toBe(22);
    expect(row.gstAmount).toBe(2);
    expect((row.lineItems || []).some((item) => /included/i.test(item.description || ""))).toBe(false);
    expect(row.date).toBe("2026-11-07");
    expect(row.receiptNumber).toBe("44108");
    expect(row.receiptNumber).not.toBe("667");
    const merged = mergeOcrResults(
      {
        ocrSource: "openai",
        vendor: "",
        amount: 22.6,
        gst: 2,
        date: null,
        receiptNumber: "667",
        vendorAbn: "57 667 788 900",
        rawText: "ABN 57 667 788 900",
        confidence: "low",
      },
      {
        ...row,
        ocrSource: "tesseract",
        lowConfidence: true,
      }
    );
    expect(merged.amount).toBe(22);
    expect(merged.receiptNumber).toBe("44108");
    expect(merged.vendor).toBe("Queen Street Car Park");
  });

  it("repairs a collapsed 11/2026 date and asks Vision when the shop name is still missing", () => {
    const row = buildExpenseSummaryFromText(
      `Redgum Hardware
11/2026 15:08
ABN 90 445 566 778
TOTAL $220.00
GST INCLUDED $20.00`
    );
    expect(row.date).toBe("2026-11-11");
    expect(row.amount).toBe(220);
    expect(row.gstAmount).toBe(20);
    expect(row.vendor).toBe("Redgum Hardware");
    const missing = { ...row, vendor: "", vendorNeedsInput: true, date: null, dateNeedsInput: true, lowConfidence: true, confidence: "low" };
    expect(needsVisionFallback(missing)).toBe(true);
    const filled = mergeOcrResults(
      {
        ocrSource: "openai",
        vendor: "Redgum Hardware",
        date: "2026-11-11",
        amount: 220,
        gst: 20,
        vendorAbn: "90 445 566 778",
        rawText: "",
        confidence: "high",
      },
      missing
    );
    expect(filled.vendor).toBe("Redgum Hardware");
    expect(filled.date).toBe("2026-11-11");
    expect(filled.amount).toBe(220);
  });

  it("still asks for a retake on the near-illegible hardware photo and does not send it to Vision", () => {
    const faded = settleUnreadScan({
      amount: null,
      date: null,
      vendorAbn: "",
      vendor: "art bananiitl (-t Rees",
      entity: "art bananiitl (-t Rees",
      rawText: "art bananiitl (-t Rees faded smear hardware docket",
      notes: "No dollar total detected automatically — enter the total from the document.",
      ocrSource: "tesseract",
    });
    expect(faded.reshoot).toBe(true);
    expect(faded.vendor).toBe("");
    expect(faded.amount).toBeNull();
    expect(faded.notes).toBe(RESHOOT_NOTE);
    expect(needsVisionFallback(faded)).toBe(false);
    const src = fs.readFileSync(path.join(__dirname, "public/app.js"), "utf8");
    expect(src).toMatch(/p10 >= 60/);
    expect(src).toMatch(/p95 - p5 >= 24/);
    expect(src).toMatch(/dark desk/);
  });

  const samples = "/cursor/stores/bot/tier3c-samples";
  const hasSamples = fs.existsSync(path.join(samples, "28_cedar_ridge_diesel_medium.jpg"));

  (hasSamples ? it : it.skip)(
    "reads the staged medium photos and still retakes the near-illegible one",
    async () => {
      const sharp = require("sharp");
      const { bakeExifOrientation } = require("./lib/scan-orient");
      const { extractReceiptData } = require("./lib/receipt-ocr");
      async function uploadPair(file, { stretchAlways = false } = {}) {
        const buf = fs.readFileSync(path.join(samples, file));
        const upright = await bakeExifOrientation(buf);
        const meta = await sharp(upright).metadata();
        const raw = await sharp(upright).removeAlpha().raw().toBuffer();
        const ys = [];
        const grey = Buffer.alloc(meta.width * meta.height);
        for (let i = 0, p = 0; i < raw.length; i += 3, p += 1) {
          const y = Math.round(raw[i] * 0.3 + raw[i + 1] * 0.59 + raw[i + 2] * 0.11);
          grey[p] = y;
          ys.push(y);
        }
        ys.sort((a, b) => a - b);
        const p10 = ys[Math.floor(ys.length * 0.1)] || 0;
        let out = grey;
        if (stretchAlways || p10 >= 60) {
          const min = ys[0];
          const max = ys[ys.length - 1];
          const span = Math.max(1, max - min);
          out = Buffer.alloc(grey.length);
          for (let i = 0; i < grey.length; i += 1) {
            out[i] = Math.max(0, Math.min(255, Math.round(((grey[i] - min) * 255) / span)));
          }
        }
        const contrast = await sharp(out, { raw: { width: meta.width, height: meta.height, channels: 1 } })
          .jpeg({ quality: 80 })
          .toBuffer();
        return extractReceiptData(null, `data:image/jpeg;base64,${upright.toString("base64")}`, "image/jpeg", file, {
          purpose: "expense",
          tesseractImage: `data:image/jpeg;base64,${contrast.toString("base64")}`,
          tesseractMime: "image/jpeg",
          visionMode: "off",
        });
      }

      const cedar = await uploadPair("28_cedar_ridge_diesel_medium.jpg", { stretchAlways: true });
      expect(cedar.vendor).toBe("Cedar Ridge Diesel Gatton");
      expect(cedar.amount).toBeCloseTo(689.7, 2);
      expect(Number(cedar.gstAmount ?? cedar.gst)).toBeCloseTo(62.7, 2);
      expect(cedar.date).toBe("2026-11-05");
      expect(cedar.reshoot).not.toBe(true);
      expect(String(cedar.notes || "")).not.toMatch(/too blurry/);

      const { buildComponentBreakdown } = require("./lib/document-breakdown");
      const { mergeDetectedTotals } = require("./lib/receipt-ocr");
      const { refineExpenseDetectedTotals } = require("./lib/expense-total");
      const { resolveDocumentDate } = require("./lib/aus-date");
      function shown(ocr) {
        const breakdown = buildComponentBreakdown(ocr, false, "2026-27");
        const detected = refineExpenseDetectedTotals(
          mergeDetectedTotals(ocr, breakdown.components, "expense"),
          ocr,
          breakdown.components
        );
        const primary = detected.find((row) => row.primary) || detected[0];
        return {
          amount: primary ? primary.amount : ocr.amount,
          date: resolveDocumentDate({
            ocrDate: ocr.date,
            rawText: ocr.rawText || "",
            purpose: "expense",
          }),
          lines: (breakdown.components || []).filter((row) => row.type === "line"),
        };
      }

      const hardware = await uploadPair("40_redgum_hardware_medium.jpg");
      expect(hardware.vendor).toBe("Redgum Hardware");
      expect(hardware.date).toBe("2026-11-11");
      expect(hardware.amount).toBe(220);
      expect(Number(hardware.gstAmount ?? hardware.gst)).toBe(20);
      const hardwareShown = shown(hardware);
      expect(hardwareShown.amount).toBe(220);
      expect(hardwareShown.date).toBe("2026-11-11");
      expect(hardwareShown.lines.length).toBeLessThanOrEqual(3);
      expect(new Set(hardwareShown.lines.map((row) => row.amount)).size).toBe(hardwareShown.lines.length);

      const parking = await uploadPair("48_queen_street_parking_medium.jpg");
      expect(parking.vendor).toBe("Queen Street Car Park");
      expect(parking.amount).toBe(22);
      expect(Number(parking.gstAmount ?? parking.gst)).toBe(2);
      expect(parking.date).toBe("2026-11-07");
      expect(parking.receiptNumber).toBe("44108");
      const parkingShown = shown(parking);
      expect(parkingShown.amount).toBe(22);
      expect(parkingShown.lines.some((row) => /included/i.test(row.label || ""))).toBe(false);

      const illegible = settleUnreadScan(await uploadPair("42_redgum_hardware_near_illegible.jpg"));
      expect(illegible.reshoot).toBe(true);
      expect(illegible.vendor).toBe("");
      expect(illegible.amount).toBeNull();
      expect(illegible.notes).toBe(RESHOOT_NOTE);
    },
    120000
  );
});
