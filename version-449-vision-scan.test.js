/**
 * Version 4.49: live Vision still returned the due date and a blank ABN for
 * samples 11 and 12. The browser's contrast JPEG is a different picture from
 * the one Vision reads, and that JPEG dropped "Invoice date" / the next-line
 * ABN. These tests cover that read, and a Vision JSON that has no Tesseract
 * text of its own.
 */
const fs = require("fs");
const path = require("path");

const { buildExpenseSummaryFromText } = require("./lib/local-receipt-ocr");
const { extractReceiptData, mergeOcrResults } = require("./lib/receipt-ocr");
const { extractLabeledInvoiceDate, extractLabeledDueDates } = require("./lib/aus-date");

const SAMPLES = "/cursor/stores/bot/tier3b-samples";

function vision(payload) {
  return {
    chat: {
      completions: {
        create: async () => ({
          choices: [{ message: { content: JSON.stringify(payload) } }],
        }),
      },
    },
  };
}

function digits(value) {
  return String(value || "").replace(/\D/g, "");
}

/** The contrast-stretched 1400px JPEG Tesseract actually returned on these two. */
const TYRES_CONTRAST = `TAX INVOICE ai
Pacific Tyre Co Pty Ltd INVOICE no
PT-8891
290 Ipswich Road, Woolloongabba QLD 4102
ABN 72.418.200.119 Ivope date
GST registered 11/2026
Due date
Bill to 25/11/2026
Western Rim Transport
Steer tyre 295/80R22.5 (fitted) 2 $700.00 $1,400.00
SUBTOTAL (ex GST $1,400.00
GST 10% $140.00
TOTAL due $1,540.00`;

const PARTS_CONTRAST = `TAX INVOICE ai
Roadhouse Parts QLD INVOICE rio
RP-3102
9 Depot Road, Dinmore QLD 4303
280 INVOICE date
68 511 882244 07Y2026
GST registered Due date
21/11/2026
Bill to
Western Rim Transport
Fuel filter kit (primary second) 1 $160.00 $176.00
Air filter 1 $100.00 $110.00
SUBTOTAL (ex GST $260.00
GST 10% $26.00
TOTAL due $286.00`;

describe("Version 4.49 Vision prompt", () => {
  it("tells Vision to keep the invoice date and a next-line ABN apart from the due date", () => {
    const src = fs.readFileSync(path.join(__dirname, "lib/receipt-ocr.js"), "utf8");
    expect(src).toMatch(/NEVER put the Due Date/);
    expect(src).toMatch(/next one or two lines/);
    expect(src).toMatch(/"dueDate":/);
    expect(src).toMatch(/response_format: \{ type: "json_object" \}/);
  });
});

describe("Version 4.49 contrast JPEG that Vision is merged with", () => {
  it("keeps 11 November on the tyres invoice when Vision returns the due date", () => {
    expect(extractLabeledInvoiceDate(TYRES_CONTRAST)).toBe("2026-11-11");
    expect(extractLabeledDueDates(TYRES_CONTRAST)).toContain("2026-11-25");
    const local = buildExpenseSummaryFromText(TYRES_CONTRAST);
    expect(local.date).toBe("2026-11-11");
    const merged = mergeOcrResults(
      {
        ocrSource: "openai",
        vendor: "Pacific Tyre Co Pty Ltd",
        vendorAbn: "",
        amount: 1540,
        gst: 140,
        date: "2026-11-25",
        rawText: "",
        confidence: "high",
      },
      { ...local, ocrSource: "tesseract" }
    );
    expect(merged.date).toBe("2026-11-11");
    expect(digits(merged.vendorAbn)).toBe("72418200119");
    expect(merged.amount).toBe(1540);
    expect(merged.gst).toBe(140);
  });

  it("reads the next-line ABN and 7 November when Vision leaves both blank or uses the due date", () => {
    expect(extractLabeledInvoiceDate(PARTS_CONTRAST)).toBe("2026-11-07");
    expect(extractLabeledDueDates(PARTS_CONTRAST)).toContain("2026-11-21");
    const local = buildExpenseSummaryFromText(PARTS_CONTRAST);
    expect(local.date).toBe("2026-11-07");
    expect(digits(local.vendorAbn)).toBe("68511882244");
    const merged = mergeOcrResults(
      {
        ocrSource: "openai",
        vendor: "Roadhouse Parts QLD",
        vendorAbn: "",
        amount: 286,
        gst: 26,
        date: "2026-11-21",
        rawText: "",
        confidence: "high",
      },
      { ...local, ocrSource: "tesseract" }
    );
    expect(merged.date).toBe("2026-11-07");
    expect(digits(merged.vendorAbn)).toBe("68511882244");
    expect(merged.amount).toBe(286);
    expect(merged.gst).toBe(26);
  });
});

describe("Version 4.49 Vision JSON with no Tesseract text", () => {
  it("uses the invoice date and the ABN from Vision's own header transcript", async () => {
    const tyres = await extractReceiptData(
      vision({
        documentType: "expense",
        vendor: "Pacific Tyre Co Pty Ltd",
        vendorAbn: "",
        date: "2026-11-25",
        due_date: "2026-11-25",
        amount: 1540,
        gst: 140,
        rawText: `Pacific Tyre Co Pty Ltd
ABN 72.418.200.119
Invoice date
11/11/2026
Due date
25/11/2026
Total due $1,540.00`,
        confidence: "high",
      }),
      "data:image/png;base64,aaaa",
      "image/png",
      "11_tyres_invoice_abn_dotted.png"
    );
    expect(tyres.date).toBe("2026-11-11");
    expect(tyres.dueDate).toBe("2026-11-25");
    expect(digits(tyres.vendorAbn)).toBe("72418200119");
    expect(tyres.amount).toBe(1540);

    const parts = await extractReceiptData(
      vision({
        documentType: "expense",
        vendor: "Roadhouse Parts QLD",
        vendorAbn: "",
        date: "2026-11-21",
        dueDate: "2026-11-21",
        amount: 286,
        gst: 26,
        rawText: `Roadhouse Parts QLD
ABN
68 511 882 244
Invoice date
07/11/2026
Due date
21/11/2026
Total due $286.00`,
        confidence: "high",
      }),
      "data:image/png;base64,aaaa",
      "image/png",
      "12_parts_invoice_abn_next_line.png"
    );
    expect(parts.date).toBe("2026-11-07");
    expect(parts.dueDate).toBe("2026-11-21");
    expect(digits(parts.vendorAbn)).toBe("68511882244");
    expect(parts.amount).toBe(286);
  });
});

const hasSamples = fs.existsSync(path.join(SAMPLES, "expected.json"));
if (!hasSamples) {
  describe.skip("Version 4.49 real sample files", () => {
    it("sample pack is not mounted in this environment", () => {});
  });
}

async function contrastJpeg(file) {
  const sharp = require("sharp");
  const input = fs.readFileSync(file);
  const meta = await sharp(input).metadata();
  const maxDim = 1400;
  let width = meta.width || 1;
  let height = meta.height || 1;
  if (width > maxDim || height > maxDim) {
    const scale = maxDim / Math.max(width, height);
    width = Math.round(width * scale);
    height = Math.round(height * scale);
  }
  const resized = await sharp(input).resize(width, height).greyscale().raw().toBuffer();
  let min = 255;
  let max = 0;
  for (let i = 0; i < resized.length; i += 1) {
    if (resized[i] < min) min = resized[i];
    if (resized[i] > max) max = resized[i];
  }
  const span = Math.max(1, max - min);
  const stretched = Buffer.alloc(resized.length);
  for (let i = 0; i < resized.length; i += 1) {
    stretched[i] = Math.max(0, Math.min(255, Math.round(((resized[i] - min) * 255) / span)));
  }
  const jpeg = await sharp(stretched, { raw: { width, height, channels: 1 } }).jpeg({ quality: 80 }).toBuffer();
  return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
}

if (hasSamples) describe("Version 4.49 real sample files", () => {
  const expected = JSON.parse(fs.readFileSync(path.join(SAMPLES, "expected.json"), "utf8"));

  async function dataUrl(file) {
    const buf = fs.readFileSync(path.join(SAMPLES, file));
    const mime = /\.png$/i.test(file) ? "image/png" : "image/jpeg";
    return { url: `data:${mime};base64,${buf.toString("base64")}`, mime };
  }

  it("reads date, total, GST and ABN from each sample with local Tesseract", async () => {
    for (const spec of Object.values(expected)) {
      const image = await dataUrl(spec.file);
      const row = await extractReceiptData(null, image.url, image.mime, spec.file, { purpose: "expense" });
      expect(row.date, spec.file).toBe(spec.date);
      expect(Number(row.amount), spec.file).toBeCloseTo(spec.total, 2);
      expect(Number(row.gstAmount ?? row.gst), spec.file).toBeCloseTo(spec.gst, 2);
      expect(digits(row.vendorAbn), spec.file).toBe(spec.abn);
    }
  }, 120000);

  it("corrects a Vision due date and a blank ABN on 11 and 12 with no transcript", async () => {
    const cases = [
      ["11_tyres_invoice_abn_dotted.png", "2026-11-25", "Pacific Tyre Co Pty Ltd"],
      ["12_parts_invoice_abn_next_line.png", "2026-11-21", "Roadhouse Parts QLD"],
    ];
    for (const [file, due, vendor] of cases) {
      const spec = expected[file];
      const image = await dataUrl(file);
      const row = await extractReceiptData(
        vision({
          documentType: "expense",
          vendor,
          vendorAbn: "",
          date: due,
          dueDate: due,
          amount: spec.total,
          gst: spec.gst,
          rawText: "",
          confidence: "high",
        }),
        image.url,
        image.mime,
        file,
        { purpose: "expense" }
      );
      expect(row.date, file).toBe(spec.date);
      expect(digits(row.vendorAbn), file).toBe(spec.abn);
      expect(Number(row.amount), file).toBeCloseTo(spec.total, 2);
      expect(Number(row.gstAmount ?? row.gst), file).toBeCloseTo(spec.gst, 2);
    }
  }, 120000);

  it("still corrects 11 and 12 when the contrast JPEG is what Tesseract read first", async () => {
    const cases = [
      ["11_tyres_invoice_abn_dotted.png", "2026-11-25", "Pacific Tyre Co Pty Ltd"],
      ["12_parts_invoice_abn_next_line.png", "2026-11-21", "Roadhouse Parts QLD"],
    ];
    for (const [file, due, vendor] of cases) {
      const spec = expected[file];
      const image = await dataUrl(file);
      const tesseractImage = await contrastJpeg(path.join(SAMPLES, file));
      const row = await extractReceiptData(
        vision({
          documentType: "expense",
          vendor,
          vendorAbn: "",
          date: due,
          amount: spec.total,
          gst: spec.gst,
          rawText: "",
          confidence: "high",
        }),
        image.url,
        image.mime,
        file,
        { purpose: "expense", tesseractImage, tesseractMime: "image/jpeg" }
      );
      expect(row.date, file).toBe(spec.date);
      expect(digits(row.vendorAbn), file).toBe(spec.abn);
      expect(Number(row.gstAmount ?? row.gst), file).toBeCloseTo(spec.gst, 2);
    }
  }, 180000);
});
