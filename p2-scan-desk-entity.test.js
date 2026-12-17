/**
 * Version 4.45: a white receipt tilted on a dark desk, and tax-invoice
 * entity lines that Tesseract mixes with the TAX INVOICE banner or a footer.
 */
const sharp = require("sharp");
const PDFDocument = require("pdfkit");
const { parseTaxInvoice } = require("./lib/income-invoice");
const { buildIncomeSummaryFromText } = require("./lib/income-document-ocr");
const { detectSkewDegrees, straightenReceiptPhoto } = require("./lib/receipt-deskew");
const { extractTotalsWithTesseract } = require("./lib/local-receipt-ocr");
const { ocrPdfViaRaster } = require("./lib/pdf-ocr");

const SUITE_OCR = `TAX INVOICE 1/2
Harbour Street Consulting INVOICE no
HSC-1047
14 Harbour Street, Brisbane QLD 4000
i Invoic te
ABN 92 550011 223 01/11/2026
GST registered
Du t
Bill to 15/11/2026
Brightfield Media Pty Ltd
ABN 78 135792 468
200 Adelaide Street, Brisbane QLD 4000
Bookkeeping and BAS prep Oct 2026 40 h $55.00 $2,200.00
SUBTOTAL (ex GST $2,200.00
GST 10% $220.00
TOTAL due $2,420.00
Continued on page 2 for payment detais and terms`;

const HUB_OCR = `TAX INVOICE 1/2
Western Rim Transport INVOICE no
WRT-2261
Owner-driver PO Box 40, Roma QLD 4455
ABN 26 618 773 009 pene
GST registered 1 Nov 2026
Du t
Bill to 15 Nov 2026
Atlas Freight Solutions Pty Ltd
ABN 20 246 801 358
55 Port Road, Brisbane QLD 4170
Linehaul Roma-Brisbane (4 trips) 4 $500.00 $2,200.00
Linehaul Roma-Toowoomba (6 trips) 6 $500.00 $3,300.00
Waiting time / detention 10 h $100.00 $1,100.00
SUBTOTAL (ex GST $6,600.00
GST 10% $660.00
TOTAL due $7,260.00
No superannuanon or LAFHA Is payable an this invaice`;

function receiptSvg() {
  const lines = [
    "City Servo Woolloongabba",
    "ABN 66 201 102 013",
    "Date: 06/11/2026 16:55",
    "TAX INVOICE",
    "Unleaded 95   35.00L @ 1.870   $65.45",
    "FUEL",
    "TOTAL   $65.45",
    "GST INCLUDED   $5.95",
    "PAID CARD ****7720",
  ];
  const body = lines
    .map(
      (line, index) =>
        `<text x="48" y="${72 + index * 52}" font-family="DejaVu Sans" font-size="32" font-weight="700">${line}</text>`
    )
    .join("");
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="980" height="560"><rect width="100%" height="100%" fill="#ffffff"/>${body}</svg>`
  );
}

async function deskPhoto() {
  const upright = await sharp(receiptSvg()).png().toBuffer();
  const meta = await sharp(upright).metadata();
  const black = await sharp({
    create: { width: meta.width, height: meta.height, channels: 3, background: "#111111" },
  })
    .png()
    .toBuffer();
  const paper = await sharp(upright).rotate(-14, { background: "#77756d" }).png().toBuffer();
  const shadow = await sharp(black).rotate(-14, { background: "#77756d" }).png().toBuffer();
  const placed = await sharp(paper).metadata();
  const canvasW = placed.width + 180;
  const canvasH = placed.height + 180;
  const matte = await sharp({
    create: { width: canvasW - 36, height: canvasH - 36, channels: 3, background: "#77756d" },
  })
    .png()
    .toBuffer();
  return sharp({
    create: { width: canvasW, height: canvasH, channels: 3, background: "#424242" },
  })
    .composite([
      { input: matte, left: 18, top: 18 },
      { input: shadow, left: 102, top: 108 },
      { input: paper, left: 86, top: 86 },
    ])
    .png()
    .toBuffer();
}

function invoiceSvg({ company, abn, billTo, billAbn, invoice, footer, gross, gst, net }) {
  const width = 1100;
  const height = 1500;
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="100%" height="100%" fill="#ffffff"/>
    <rect width="100%" height="92" fill="#1b3152"/>
    <text x="36" y="58" fill="#ffffff" font-family="DejaVu Sans" font-size="36" font-weight="700">TAX INVOICE</text>
    <text x="980" y="58" fill="#ffffff" font-family="DejaVu Sans" font-size="24">1 / 2</text>
    <text x="36" y="160" fill="#1b3152" font-family="DejaVu Sans" font-size="30" font-weight="700">${company}</text>
    <text x="700" y="160" fill="#1b3152" font-family="DejaVu Sans" font-size="24">Invoice no. ${invoice}</text>
    <text x="36" y="210" font-family="DejaVu Sans" font-size="24">14 Harbour Street, Brisbane QLD 4000</text>
    <text x="700" y="210" font-family="DejaVu Sans" font-size="24">Invoice date 01/11/2026</text>
    <text x="36" y="252" font-family="DejaVu Sans" font-size="24">ABN ${abn}</text>
    <text x="700" y="252" font-family="DejaVu Sans" font-size="24">Due date 15/11/2026</text>
    <text x="36" y="294" font-family="DejaVu Sans" font-size="24">GST registered</text>
    <text x="36" y="360" fill="#1b3152" font-family="DejaVu Sans" font-size="26" font-weight="700">Bill to</text>
    <text x="36" y="408" font-family="DejaVu Sans" font-size="26">${billTo}</text>
    <text x="36" y="450" font-family="DejaVu Sans" font-size="24">ABN ${billAbn}</text>
    <text x="36" y="560" font-family="DejaVu Sans" font-size="24">Consulting services</text>
    <text x="860" y="560" font-family="DejaVu Sans" font-size="24">$${net}</text>
    <text x="700" y="680" font-family="DejaVu Sans" font-size="24">GST ${gst}</text>
    <text x="700" y="730" font-family="DejaVu Sans" font-size="28" font-weight="700">Total ${gross}</text>
    <text x="36" y="1420" fill="#555555" font-family="DejaVu Sans" font-size="22">${footer}</text>
  </svg>`);
}

function pdfOf(png) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 24 });
    const chunks = [];
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    doc.image(png, 24, 24, { fit: [545, 760] });
    doc.addPage();
    doc.fontSize(12).text("Payment details on page 2.", 48, 48);
    doc.end();
  });
}

describe("v4.45 invoice entity from banner and footer noise", () => {
  it("keeps Harbour Street Consulting when the banner is read as i Invoic", () => {
    const parsed = parseTaxInvoice(SUITE_OCR, { product: "suite", entityType: "sole_trader" });
    expect(parsed.entity).toBe("Harbour Street Consulting");
    expect(parsed.issuer).toBe("Harbour Street Consulting");
    expect(parsed.billTo).toBe("Brightfield Media Pty Ltd");
    expect(parsed.grossTotal).toBe(2420);
    expect(parsed.gstAmount).toBe(220);
    expect(parsed.netPay).toBe(2200);
    expect(String(parsed.vendorAbn).replace(/\s/g, "")).toBe("92550011223");
    expect(parsed.invoiceNumber).toBe("HSC-1047");
    expect(parsed.gstRegistered).toBe(true);
    const summary = buildIncomeSummaryFromText(SUITE_OCR, "income", {
      product: "suite",
      entityType: "sole_trader",
    });
    expect(summary.entity).toBe("Harbour Street Consulting");
    expect(summary.entity).not.toMatch(/invoic/i);
  });

  it("keeps Western Rim Transport when the footer is a superannuation sentence", () => {
    const parsed = parseTaxInvoice(HUB_OCR, { product: "haulage" });
    expect(parsed.entity).toBe("Western Rim Transport");
    expect(parsed.issuer).toBe("Western Rim Transport");
    expect(parsed.billTo).toBe("Atlas Freight Solutions Pty Ltd");
    expect(parsed.grossTotal).toBe(7260);
    expect(parsed.gstAmount).toBe(660);
    expect(parsed.netPay).toBe(6600);
    expect(String(parsed.vendorAbn).replace(/\s/g, "")).toBe("26618773009");
    expect(parsed.invoiceNumber).toBe("WRT-2261");
    expect(parsed.gstRegistered).toBe(true);
    expect(parsed.entity).not.toMatch(/superann|lafha|payable/i);
    const summary = buildIncomeSummaryFromText(HUB_OCR, "income", { product: "haulage" });
    expect(summary.entity).toBe("Western Rim Transport");
  });
});

describe("v4.45 desk photo and navy-banner invoices", () => {
  it("straightens a 14 degree receipt on a dark desk and reads the unleaded docket", async () => {
    const photo = await deskPhoto();
    const before = await sharp(photo).greyscale().resize({ width: 420 }).raw().toBuffer({ resolveWithObject: true });
    const skew = detectSkewDegrees(before.data, before.info.width, before.info.height);
    expect(Math.abs(skew)).toBeGreaterThan(8);
    expect(Math.abs(skew)).toBeLessThan(22);
    const straight = await straightenReceiptPhoto(photo);
    expect(straight.equals(photo)).toBe(false);
    const after = await sharp(straight).greyscale().resize({ width: 420 }).raw().toBuffer({ resolveWithObject: true });
    expect(Math.abs(detectSkewDegrees(after.data, after.info.width, after.info.height))).toBeLessThan(2.5);
    const ocr = await extractTotalsWithTesseract(`data:image/png;base64,${photo.toString("base64")}`, "image/png", {
      purpose: "expense",
    });
    expect(ocr.vendor).toMatch(/City Servo Woolloongabba/i);
    expect(ocr.date).toBe("2026-11-06");
    expect(ocr.amount).toBe(65.45);
    expect(ocr.gstAmount).toBe(5.95);
    expect(ocr.gstRegistered).toBe(true);
    expect(String(ocr.vendorAbn || "").replace(/\s/g, "")).toBe("66201102013");
    expect(String(ocr.paymentMethod || "")).toMatch(/card/i);
    expect(String(ocr.fuelType || "")).toMatch(/unleaded/i);
    const litres = ocr.dieselLitres == null ? null : Math.round(Number(ocr.dieselLitres));
    expect(litres === null || litres === 35).toBe(true);
    expect(litres).not.toBe(95);
  }, 90000);

  it("reads the issuer under a navy TAX INVOICE banner", async () => {
    const suitePng = await sharp(
      invoiceSvg({
        company: "Harbour Street Consulting",
        abn: "92 550 011 223",
        billTo: "Brightfield Media Pty Ltd",
        billAbn: "78 135 792 468",
        invoice: "HSC-1047",
        footer: "Continued on page 2 for payment details and terms.",
        gross: "2420.00",
        gst: "220.00",
        net: "2200.00",
      })
    )
      .png()
      .toBuffer();
    const suitePdf = await pdfOf(suitePng);
    const suite = await ocrPdfViaRaster(suitePdf.toString("base64"), { purpose: "income" });
    expect(suite.entity || suite.vendor).toBe("Harbour Street Consulting");
    expect(suite.billTo).toBe("Brightfield Media Pty Ltd");
    expect(suite.date).toBe("2026-11-01");
    expect(suite.grossTotal).toBe(2420);
    expect(suite.gstAmount).toBe(220);
    expect(suite.netPay).toBe(2200);
    expect(String(suite.vendorAbn || "").replace(/\s/g, "")).toBe("92550011223");
    expect(suite.invoiceNumber).toBe("HSC-1047");
    expect(String(suite.entity || "")).not.toMatch(/invoic/i);

    const hubPng = await sharp(
      invoiceSvg({
        company: "Western Rim Transport",
        abn: "26 618 773 009",
        billTo: "Atlas Freight Solutions Pty Ltd",
        billAbn: "20 246 801 358",
        invoice: "WRT-2261",
        footer: "No superannuation or LAFHA is payable on this invoice.",
        gross: "7260.00",
        gst: "660.00",
        net: "6600.00",
      })
    )
      .png()
      .toBuffer();
    const hubPdf = await pdfOf(hubPng);
    const hub = await ocrPdfViaRaster(hubPdf.toString("base64"), { purpose: "income" });
    expect(hub.entity || hub.vendor).toBe("Western Rim Transport");
    expect(hub.billTo).toBe("Atlas Freight Solutions Pty Ltd");
    expect(hub.date).toBe("2026-11-01");
    expect(hub.grossTotal).toBe(7260);
    expect(hub.gstAmount).toBe(660);
    expect(hub.netPay).toBe(6600);
    expect(String(hub.vendorAbn || "").replace(/\s/g, "")).toBe("26618773009");
    expect(hub.invoiceNumber).toBe("WRT-2261");
    expect(String(hub.entity || "")).not.toMatch(/superann|lafha|payable/i);
  }, 120000);
});
