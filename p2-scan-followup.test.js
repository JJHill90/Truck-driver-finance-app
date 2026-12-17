/**
 * Live v4.43 scan failures: skewed unleaded photo, mixed-basket GST,
 * Suite income invoice date/entity, and an image-only Hub invoice.
 * Images and PDFs are drawn in the test so the repo does not gain large binaries.
 */
const sharp = require("sharp");
const PDFDocument = require("pdfkit");
const { parseTaxInvoice } = require("./lib/income-invoice");
const { buildExpenseSummaryFromText } = require("./lib/local-receipt-ocr");
const { isIncomeDocumentText, extractIncomeFromPdf } = require("./lib/income-document-ocr");
const { analyzeScan } = require("./lib/suite/breakdown");
const { textLayerLooksGarbled } = require("./lib/pdf-text-quality");
const { shouldRasterPdf, ocrPdfViaRaster } = require("./lib/pdf-ocr");
const { detectSkewDegrees, straightenReceiptPhoto } = require("./lib/receipt-deskew");
const { extractTotalsWithTesseract } = require("./lib/local-receipt-ocr");
const { applyTaxInvoiceToOcr } = require("./lib/income-invoice");

function svg(lines) {
  const body = lines
    .map(
      (line, index) =>
        `<text x="48" y="${80 + index * 64}" font-family="DejaVu Sans" font-size="32" font-weight="700">${line}</text>`
    )
    .join("");
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="820" height="${140 + lines.length * 64}"><rect width="100%" height="100%" fill="white"/>${body}</svg>`
  );
}

function pdfBuffer(draw) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 40 });
    const chunks = [];
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    draw(doc);
    doc.end();
  });
}

describe("v4.44 scan follow-up", () => {
  it("keeps a mixed GST docket as an expense with GST $1.60 and no super estimate", () => {
    const text = `Freshway Grocer
TAX INVOICE
Date: 12/10/2026
Bread 5.50
GST-free apples 12.00
Taxable supplies 16.00
GST 1.60
TOTAL 31.10`;
    expect(isIncomeDocumentText(text)).toBe(false);
    const expense = buildExpenseSummaryFromText(text);
    expect(expense.documentType).toBe("expense");
    expect(expense.amount).toBe(31.1);
    expect(expense.gstAmount).toBe(1.6);
    expect(expense.gst).toBe(1.6);
    expect(expense.gstRegistered).toBe(true);
    const scan = analyzeScan(
      { ...expense, rawText: text, documentType: "income" },
      "expense",
      { entityType: "employee", driverType: "employee" }
    );
    expect(scan.breakdownKind).toBe("expense");
    const gst = scan.componentBreakdown.find((row) => row.type === "gst" && /^gst$/i.test(row.label));
    expect(gst.amount).toBe(1.6);
    expect(scan.componentBreakdown.some((row) => /super/i.test(row.label))).toBe(false);
  });

  it("reads the issuer and the invoice date when the PDF lays dates in columns", async () => {
    const pdf = await pdfBuffer((doc) => {
      doc.fontSize(12);
      doc.text("Bookkeeping and BAS prep Oct 2026 40", 50, 260);
      doc.text("TAX INVOICE", 50, 40);
      doc.text("Invoice date", 50, 120);
      doc.text("Due date", 320, 120);
      doc.text("01/11/2026", 50, 145);
      doc.text("15/11/2026", 320, 145);
      doc.text("Harbour Street Consulting", 50, 70);
      doc.text("ABN 53 004 085 616", 50, 92);
      doc.text("Invoice HSC-1047", 50, 180);
      doc.text("Bill to", 50, 200);
      doc.text("Brightfield Media Pty Ltd", 50, 220);
      doc.text("GST 220.00", 50, 340);
      doc.text("Total 2420.00", 50, 365);
    });
    const parsed = await extractIncomeFromPdf(pdf.toString("base64"), { product: "suite", entityType: "sole_trader" });
    expect(parsed.entity || parsed.issuer).toBe("Harbour Street Consulting");
    expect(parsed.billTo).toBe("Brightfield Media Pty Ltd");
    expect(String(parsed.entity || "")).not.toMatch(/Bookkeeping/);
    expect(String(parsed.billTo || "")).not.toMatch(/Bookkeeping/);
    expect(parsed.date).toBe("2026-11-01");
    expect(parsed.dueDate).toBe("2026-11-15");
    expect(parsed.grossTotal).toBe(2420);
    expect(parsed.gstAmount).toBe(220);
    expect(parsed.netPay).toBe(2200);
  });

  it("does not use a line item as the company when it is the first text on the page", () => {
    const text = `TAX INVOICE
Bookkeeping and BAS prep Oct 2026 40
Invoice date Due date
01/11/2026 15/11/2026
Harbour Street Consulting
ABN 53 004 085 616
Invoice HSC-1047
Bill to
Brightfield Media Pty Ltd
GST 220.00
Total 2420.00`;
    const parsed = parseTaxInvoice(text, { product: "suite", entityType: "sole_trader" });
    expect(parsed.entity).toBe("Harbour Street Consulting");
    expect(parsed.billTo).toBe("Brightfield Media Pty Ltd");
    expect(parsed.date).toBe("2026-11-01");
    expect(parsed.dueDate).toBe("2026-11-15");
  });

  it("rasters a garbled invoice text layer instead of trusting $15", () => {
    const garbage = "TAA NWNOCe At Wrt p 15 Nov 2026 Xkqq Brrn Zzpt Qwpl Mnop Lkjh Pqrs";
    expect(textLayerLooksGarbled(garbage)).toBe(true);
    expect(
      shouldRasterPdf(
        { amount: 15, grossTotal: 15, gstAmount: 15, netPay: 15, rawText: garbage },
        "income",
        garbage
      )
    ).toBe(true);
    const digital = `TAX INVOICE
Western Rim Transport
Invoice date: 01/11/2026
Due date: 15/11/2026
Total 7260.00
GST 660.00`;
    expect(textLayerLooksGarbled(digital)).toBe(false);
    expect(shouldRasterPdf({ grossTotal: 7260, rawText: digital }, "income", digital)).toBe(false);
  });

  it("straightens a 22 degree unleaded photo and reads vendor, date, total, GST and litres", async () => {
    const upright = await sharp(
      svg([
        "UNLEADED SERVO",
        "TAX INVOICE",
        "Date 12/10/2026",
        "UNLEADED 40.00 L",
        "GST 7.27",
        "TOTAL 80.00",
        "ABN 53 004 085 616",
      ])
    )
      .png()
      .toBuffer();
    const turned = await sharp(upright).rotate(22, { background: "#ffffff" }).png().toBuffer();
    const straight = await straightenReceiptPhoto(turned);
    const sample = await sharp(straight).greyscale().raw().toBuffer({ resolveWithObject: true });
    expect(Math.abs(detectSkewDegrees(sample.data, sample.info.width, sample.info.height))).toBeLessThan(2.5);
    const ocr = await extractTotalsWithTesseract(`data:image/png;base64,${turned.toString("base64")}`, "image/png", {
      purpose: "expense",
    });
    expect(ocr.vendor).toMatch(/UNLEADED SERVO/i);
    expect(ocr.date).toBe("2026-10-12");
    expect(ocr.amount).toBe(80);
    expect(ocr.gstAmount).toBe(7.27);
    expect(ocr.gstRegistered).toBe(true);
    expect(ocr.dieselLitres).toBe(40);
  }, 90000);

  it("reads an image-only Hub invoice at the higher raster zoom", async () => {
    const page = await sharp(
      svg([
        "TAX INVOICE",
        "Western Rim Transport",
        "ABN 26 618 773 009",
        "GST registered",
        "Invoice no WRT-2261",
        "Invoice date 01/11/2026",
        "Due date 15/11/2026",
        "Bill to",
        "Atlas Freight Solutions Pty Ltd",
        "Cartage of general freight",
        "GST 660.00",
        "Total 7260.00",
      ])
    )
      .png()
      .toBuffer();
    const pdf = await pdfBuffer((doc) => {
      doc.image(page, 40, 40, { fit: [500, 700] });
    });
    const raster = await ocrPdfViaRaster(pdf.toString("base64"), { purpose: "income" });
    applyTaxInvoiceToOcr(raster, { product: "haulage" });
    expect(raster.entity || raster.vendor).toBe("Western Rim Transport");
    expect(raster.billTo).toBe("Atlas Freight Solutions Pty Ltd");
    expect(String(raster.vendorAbn || "").replace(/\s/g, "")).toBe("26618773009");
    expect(raster.invoiceNumber).toBe("WRT-2261");
    expect(raster.date).toBe("2026-11-01");
    expect(raster.dueDate).toBe("2026-11-15");
    expect(raster.grossTotal).toBe(7260);
    expect(raster.gstAmount).toBe(660);
    expect(raster.netPay).toBe(6600);
    expect(raster.gstRegistered).toBe(true);
  }, 90000);
});
