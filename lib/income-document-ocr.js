const { parseMoney, uniqueAmounts } = require("./receipt-ocr-money");
const { extractMoneyFromText, dataUrlToBuffer, guessDate, guessAbn } = require("./local-receipt-ocr");
const { textLayerLooksGarbled } = require("./pdf-text-quality");

function isIncomeDocumentText(text) {
  const src = String(text || "").toLowerCase();
  // "Taxable" on a mixed GST docket is not a payslip. Only taxable income/pay is.
  return /payslip|pay\s*slip|payment\s*advice|remittance|pay\s*period|gross\s*pay|net\s*pay|taxable\s+(?:income|earnings|pay|wages)|payg|year\s*to\s*date|\bytd\b|employer|salary|\bwages\b|contractor\s*payment/.test(
    src
  );
}

function guessDocumentKind(text) {
  const src = String(text || "").toLowerCase();
  if (/tax\s*invoice|\binvoice\b/.test(src) && !/payslip|pay\s*slip|payment\s*advice/.test(src)) {
    return "tax_invoice";
  }
  if (/remittance|contractor payment|owner.?driver|abn\s*payment/.test(src)) return "remittance";
  if (/payslip|pay\s*slip|payment\s*advice|gross\s*pay|net\s*pay|\bpayg\b/.test(src)) return "payslip";
  return null;
}

function labeledAmount(text, patterns) {
  const src = String(text || "");
  // Allow spaces/dots/newlines between the label and the amount (common on payslips).
  const money = "((?:\\d{1,3}(?:,\\d{3})+|\\d{1,7})(?:\\.\\d{1,2})?)";
  for (const pattern of patterns) {
    const re = new RegExp(`${pattern}[^\\d$]{0,60}\\$?\\s*${money}`, "i");
    const m = src.match(re);
    if (m) {
      const amount = parseMoney(m[1]);
      // Ignore OCR'd years mistaken for pay figures.
      if (amount && amount > 0 && !(Number.isInteger(amount) && amount >= 1900 && amount <= 2100)) {
        return amount;
      }
    }
  }
  return null;
}

function guessEntity(text) {
  const { peelIssuerLine, isIssuerNoise } = require("./income-invoice");
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  for (const line of lines.slice(0, 12)) {
    const employer = line.match(/^(?:employer|paid\s*by|company|from|entity)[:\s]+(.+)$/i);
    if (employer) {
      const named = peelIssuerLine(employer[1]).slice(0, 60).trim();
      if (named && !isIssuerNoise(named)) return named;
    }
  }

  for (const raw of lines.slice(0, 8)) {
    const line = peelIssuerLine(raw);
    if (/payslip|pay\s*slip|remittance|payment\s*advice|tax\s*invoice|abn|page\s*\d|^--.*--$|^\d+\s+of\s+\d+/i.test(line)) {
      continue;
    }
    if (isIssuerNoise(line)) continue;
    if (/^\d+$/.test(line)) continue;
    if (line.length >= 3 && line.length <= 60) return line.slice(0, 60);
  }
  return "";
}

function guessPayPeriod(text) {
  const src = String(text || "");
  const range = src.match(
    /(?:period|pay\s*period|for\s*period)[:\s]*(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4})\s*(?:to|-|–)\s*(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4})/i
  );
  if (range) return `${range[1]} – ${range[2]}`;
  return "";
}

function stripPageMarkers(text) {
  return String(text || "")
    .split(/\r?\n/)
    .filter((line) => !/^\s*--\s*\d+\s+of\s+\d+\s*--\s*$/i.test(line))
    .filter((line) => !/^\s*\d+\s+of\s+\d+\s*$/i.test(line))
    .join("\n");
}

function buildIncomeSummaryFromText(text, purpose = "income", options = {}) {
  text = stripPageMarkers(text);
  const { applyTaxInvoiceToOcr, isTaxInvoiceText, incomeTypeForInvoice } = require("./income-invoice");
  const incomeType = incomeTypeForInvoice(options.product || "haulage", options.entityType || "");
  if (purpose === "income" && isTaxInvoiceText(text)) {
    const summary = {
      documentType: "income",
      documentKind: "tax_invoice",
      rawText: String(text || "").slice(0, 12000),
      vendor: "",
      entity: "",
      payer: "",
    };
    applyTaxInvoiceToOcr(summary, options);
    const money = extractMoneyFromText(text);
    summary.candidateAmounts = uniqueAmounts([
      ...(money.candidateAmounts || []),
      summary.grossTotal,
      summary.gstAmount,
      summary.netPay,
    ]);
    summary.confidence = summary.grossTotal ? "medium" : "low";
    summary.ocrSource = summary.ocrSource || "invoice";
    summary.documentKind = "tax_invoice";
    summary.suggestedIncomeType = incomeType;
    if (summary.gstAmount > 0 && summary.grossTotal > summary.gstAmount) {
      summary.taxableIncome = Math.round((summary.grossTotal - summary.gstAmount) * 100) / 100;
    }
    summary.description = summary.description || (summary.invoiceNumber ? `Invoice ${summary.invoiceNumber}` : "Tax invoice");
    return summary;
  }
  const money = extractMoneyFromText(text);
  const kind = guessDocumentKind(text);
  const isIncome = purpose === "income" || Boolean(kind);

  const labeledGross = labeledAmount(text, [
    "gross\\s*pay",
    "gross\\s*earnings",
    "gross\\s*wages",
    "gross\\s*amount",
    "total\\s*gross",
    "ordinary\\s*time\\s*earnings",
    "remittance\\s*total",
    "payment\\s*total",
    "invoice\\s*total",
    "gross",
  ]);
  const candidates = uniqueAmounts([
    ...(money.candidateAmounts || []),
    money.amount,
  ]).sort((a, b) => b - a);
  // Prefer an explicit gross label; else largest plausible payslip amount.
  const grossTotal = labeledGross || money.amount || candidates[0] || null;

  const taxableIncome =
    labeledAmount(text, [
      "taxable\\s*income",
      "taxable\\s*earnings",
      "taxable\\s*pay",
      "taxable\\s*wages",
      "assessable\\s*income",
      "taxable",
    ]) || grossTotal;

  const { gstAmountFromText } = require("./income-invoice");
  const printedGst = gstAmountFromText(text, grossTotal || money.amount);
  const gstAmount =
    printedGst != null
      ? printedGst
      : labeledAmount(text, ["gst\\s*payable", "gst\\s*amount", "total\\s*gst", "gst"]) || money.gst || null;

  const netPay =
    labeledAmount(text, [
      "net\\s*pay",
      "net\\s*amount",
      "take\\s*home",
      "net\\s*wages",
      "net\\s*earnings",
    ]) || null;

  const entity = guessEntity(text);
  const payPeriod = guessPayPeriod(text);
  const resolvedAmount = netPay || grossTotal || money.amount || null;

  return {
    documentType: isIncome ? "income" : "expense",
    documentKind: kind,
    vendor: entity,
    entity,
    payer: entity,
    vendorAbn: guessAbn(text),
    date: guessDate(text),
    amount: resolvedAmount,
    grossTotal,
    taxableIncome: taxableIncome || grossTotal,
    gst: gstAmount,
    gstAmount,
    netPay,
    payPeriod,
    description: kind === "remittance" ? "Owner-driver remittance" : kind === "payslip" ? "Payslip" : "",
    suggestedCategory: "other_work",
    suggestedIncomeType:
      kind === "tax_invoice" || kind === "remittance"
        ? incomeType
        : kind === "payslip"
          ? "salary_wages"
          : null,
    lineItems: money.lineItems,
    candidateAmounts: uniqueAmounts([
      ...(money.candidateAmounts || []),
      grossTotal,
      taxableIncome,
      gstAmount,
      netPay,
      resolvedAmount,
    ]),
    confidence: grossTotal ? "medium" : "low",
    // Full text helps tabular payslip breakdown (DESCRIPTION / AMOUNT / YTD).
    rawText: String(text || "").slice(0, 12000),
    summaryNotes: [
      entity ? `Entity: ${entity}` : null,
      payPeriod ? `Period: ${payPeriod}` : null,
      grossTotal != null ? `Gross: $${Number(grossTotal).toFixed(2)}` : null,
      taxableIncome != null ? `Taxable: $${Number(taxableIncome).toFixed(2)}` : null,
      gstAmount ? `GST: $${Number(gstAmount).toFixed(2)}` : null,
      netPay != null ? `Net: $${Number(netPay).toFixed(2)}` : null,
    ]
      .filter(Boolean)
      .join(" · "),
  };
}

async function extractIncomeFromPdf(imageBase64, options = {}) {
  const buffer = dataUrlToBuffer(imageBase64);
  if (!buffer.length) return null;
  try {
    const { PDFParse } = require("pdf-parse");
    const parser = new PDFParse({ data: buffer });
    let text = "";
    try {
      const parsed = await parser.getText();
      text = parsed?.text || "";
    } finally {
      await parser.destroy().catch(() => {});
    }

    if (!text.trim() || textLayerLooksGarbled(text)) {
      return {
        documentType: "income",
        documentKind: null,
        amount: null,
        grossTotal: null,
        taxableIncome: null,
        gstAmount: null,
        netPay: null,
        vendor: "",
        entity: "",
        payer: "",
        rawText: String(text || "").slice(0, 12000),
        textLayerGarbled: textLayerLooksGarbled(text),
        ocrSource: "pdf",
        confidence: "low",
        notes: textLayerLooksGarbled(text)
          ? "PDF text could not be read. Reading the page image."
          : "PDF saved but no readable text. Enter totals manually, then approve.",
        suggestedIncomeType: null,
      };
    }
    const summary = buildIncomeSummaryFromText(text, "income", options);
    return {
      ...summary,
      ocrSource: "pdf-text",
      notes: summary.grossTotal || summary.amount
        ? `${summary.documentKind === "tax_invoice" ? "PDF tax invoice scanned." : "PDF remittance scanned."} ${summary.summaryNotes}`
        : "PDF saved. Enter totals from the document, then approve.",
      rawText: text.slice(0, 12000),
      rawTextPreview: text.slice(0, 1200),
    };
  } catch (err) {
    console.error("PDF income parse error:", err.message);
    return {
      documentType: "income",
      documentKind: null,
      amount: null,
      ocrSource: "pdf",
      confidence: "low",
      notes: "PDF saved. Enter totals manually, then approve.",
      suggestedIncomeType: null,
    };
  }
}

module.exports = {
  isIncomeDocumentText,
  guessDocumentKind,
  buildIncomeSummaryFromText,
  extractIncomeFromPdf,
};
