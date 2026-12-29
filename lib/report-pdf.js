/**
 * Builds an accountant-ready EOFY ledger PDF (pdfkit) for a tax return working
 * paper: taxpayer profile, income schedule, deduction schedule by individual
 * return label, category/vendor summary ledgers, tax estimate and ATO
 * reasonable-amount / substantiation notes. First-party; uses year-correct rates.
 */
const PDFDocument = require("pdfkit");
const { INK, MUTED, ACCENT, pageMetrics, ensureSpace, table, drawFooters } = require("./pdf-layout");
const { driverTypeLabel } = require("./driver-role-defaults");
const {
  summariseExpensesByCategory,
  summariseIncomeByVendor,
} = require("./report-ledgers");

function money(n) {
  const v = Number(n) || 0;
  const s = Math.abs(v).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (v < 0 ? "-$" : "$") + s;
}

function fyLabel(fy) {
  return String(fy || "").replace("-", "\u2013");
}

function eofyPdfBasename(product, fy) {
  const prefix = product === "suite" || product === "gotax" ? "suite" : "haulage";
  return `${prefix}-eofy-${fy || "report"}.pdf`;
}

/** Soft slate-teal for categories that include vending-machine purchases. */
const VENDING_FILL = "#c5d4d8";
const VENDING_INK = "#2a4045";

function buildReportPdf(report, records, fy) {
  const doc = new PDFDocument({ size: "A4", margin: 42, bufferPages: true });
  const s = report.summary;
  const { left, contentWidth } = pageMetrics(doc);

  function heading(text) {
    ensureSpace(doc, 58);
    doc.moveDown(0.6);
    doc.x = left;
    doc.font("Helvetica-Bold").fontSize(11.5).fillColor(INK).text(text);
    doc.moveTo(left, doc.y + 2).lineTo(left + contentWidth, doc.y + 2).lineWidth(1).strokeColor(ACCENT).stroke();
    doc.moveDown(0.4);
    doc.font("Helvetica").fontSize(8.5).fillColor(INK);
  }

  function note(text) {
    ensureSpace(doc, 24);
    doc.x = left;
    doc.font("Helvetica-Oblique").fontSize(7.8).fillColor(MUTED).text(text, { width: contentWidth });
    doc.font("Helvetica").fillColor(INK);
  }

  // ---- Header ----------------------------------------------------------
  doc.font("Helvetica-Bold").fontSize(17).fillColor(INK).text("EOFY Performance Statement");
  doc.font("Helvetica").fontSize(9.5).fillColor(MUTED).text("Tax return working paper \u2014 prepared for a registered tax agent");
  doc.moveDown(0.3);
  doc.fontSize(10).fillColor(INK).text(`Australian financial year ${fyLabel(fy)}`);
  doc.fontSize(8.5).fillColor(MUTED).text(
    `Generated ${new Date(report.generatedAt || Date.now()).toLocaleString("en-AU", {
      timeZone: "Australia/Sydney",
      timeZoneName: "short",
    })}`
  );

  // ---- Taxpayer profile ------------------------------------------------
  const d = report.driver || {};
  const brief = report.lodgementBrief || null;
  const ident = (brief && brief.identity) || {};
  heading(brief ? "Taxpayer profile (lodgement)" : "Taxpayer / driver profile");
  const profileRows = [
    { cells: ["Name", ident.name || d.name || "\u2014"] },
    { cells: ["Registration / role", (brief && brief.entityLabel) || (d.driverType ? driverTypeLabel(d.driverType) : "\u2014")] },
    { cells: ["Occupation", ident.occupation || d.occupation || "\u2014"] },
    {
      cells: [
        brief && (brief.entityType === "sole_trader" || brief.entityType === "partnership")
          ? "Payer"
          : "Employer / payer",
        ident.employer || d.employer || "\u2014",
      ],
    },
  ];
  if (brief && brief.entityType === "sole_trader") {
    profileRows.push({ cells: ["Trading name", ident.tradingName || ident.employer || "\u2014"] });
  }
  if (brief && brief.entityType === "partnership") {
    profileRows.push({ cells: ["Partnership name", ident.partnershipName || "\u2014"] });
    profileRows.push({ cells: ["Partner share", `${ident.partnerSharePercent}%`] });
  }
  profileRows.push({ cells: ["ABN", ident.abn || d.abn || "\u2014"] });
  profileRows.push({ cells: ["TFN supplied to employer / on file", ident.tfnSupplied || d.tfnSupplied ? "Yes" : "No"] });
  const profileTotal = Number(ident.annualSalary || d.annualSalary) || 0;
  if (profileTotal > 0) {
    const entity = (brief && brief.entityType) || d.driverType || "";
    const expected = entity === "sole_trader" || entity === "partnership" || entity === "owner_driver";
    profileRows.push({
      cells: [expected ? "Expected income (profile)" : "Annual salary (profile)", money(profileTotal)],
    });
  }
  if (report.product !== "gotax") {
    const licenceLabels = { lr_mr: "LR/MR", hr: "HR", hc: "HC", mc: "MC" };
    const vehicleLabels = {
      rigid: "Heavy rigid",
      semi: "Prime mover + semi",
      b_double: "B-double",
      b_triple: "B-triple",
      road_train_t1: "Type 1 road train",
      road_train_t2: "Type 2 road train",
    };
    const licence = licenceLabels[String(d.licenceClass || ident.licenceClass || "").toLowerCase()];
    const vehicle = vehicleLabels[String(d.workCombination || ident.workCombination || "").toLowerCase()];
    if (licence) profileRows.push({ cells: ["Licence class", licence] });
    if (vehicle) profileRows.push({ cells: ["Work vehicle", vehicle] });
  }
  if (brief && (brief.entityType === "sole_trader" || brief.entityType === "partnership")) {
    profileRows.push({ cells: ["GST registered", ident.gstRegistered ? "Yes" : "No"] });
  } else {
    profileRows.push({
      cells: [
        "Salary band (travel allowance table)",
        s.profile && s.profile.salaryBand ? s.profile.salaryBand.replace("band", "Band ") : "\u2014",
      ],
    });
  }
  table(doc, ["Field", "Detail"], profileRows, [200, contentWidth - 200], ["left", "left"]);
  if (brief && brief.returnTitle) {
    note(`${brief.returnTitle}. ${brief.purpose}`);
  }

  // ---- Income schedule --------------------------------------------------
  heading("Assessable income (individual return items)");
  const incRows = (s.income.breakdown || []).map((b) => ({
    cells: [b.label, money(b.grossTotal), money(b.assessableTotal)],
  }));
  if (!incRows.length) incRows.push({ cells: [`No income recorded for FY ${fyLabel(fy)}`, "", ""] });
  incRows.push({ cells: ["Total assessable income", money(s.income.grossTotal), money(s.income.assessableTotal)], bold: true });
  table(doc, ["Return item", "Gross", "Assessable"], incRows, [contentWidth - 220, 110, 110], ["left", "right", "right"]);
  note("Item 1 Salary or wages. Item 2 Allowances, earnings, tips, directors fees etc. Item 5 Australian Government allowances and payments. Item 10 Gross interest. Item 11 Dividends. Item 13 Partnerships and trusts. Item 24 Other income. Business and contractor amounts are gross; item 15 on the return is the net. Allowances are assessable only where a related deduction is claimed. Working paper only — this app does not lodge a return.");

  // ---- Deduction schedule by ATO label ---------------------------------
  heading("Deductions (individual return labels)");
  const dedRows = (s.expenses.breakdown || []).map((b) => ({
    cells: [b.label, b.atoSchedule || "\u2014", String(b.count), money(b.deductibleTotal)],
  }));
  if (!dedRows.length) dedRows.push({ cells: [`No deductions recorded for FY ${fyLabel(fy)}`, "", "", ""] });
  dedRows.push({ cells: ["Total deductions", "", "", money(s.expenses.deductibleTotal)], bold: true });
  table(
    doc,
    ["Category", "Return label", "Items", "Deductible"],
    dedRows,
    [contentWidth - 310, 200, 40, 70],
    ["left", "left", "right", "right"]
  );
  note("D1 Work-related car expenses. D2 Work-related travel expenses (overnight travel, meals, accommodation and incidentals). D3 Work-related clothing, laundry and dry-cleaning expenses. D4 Work-related self-education expenses. D5 Other work-related expenses (including overtime meals and employee home office). D9 Gifts or donations. D10 Cost of managing tax affairs. D12 Personal superannuation contributions. D15 Other deductions. Sole trader and partnership operating costs use the business schedule. Amounts are the deductible portion after apportionment.");

  // ---- Expense ledger by category (compact) -----------------------------
  const pdfProduct =
    report && (report.product === "gotax" || report.product === "suite") ? "suite" : "haulage";
  const expenseByCategory = summariseExpensesByCategory(
    records.expenses,
    fy,
    pdfProduct,
    pdfProduct === "haulage" ? report.profile || records.profile : undefined
  );
  heading("Expense ledger (by category)");
  const expLedger = expenseByCategory.map((row) => {
    const flags = [];
    if (row.vendingCount) flags.push(`Vending ${row.vendingCount}`);
    if (row.cashCount) flags.push(`Cash ${row.cashCount}`);
    if (row.noReceiptCount) flags.push(`No receipt ${row.noReceiptCount}`);
    const out = {
      cells: [
        row.label,
        row.atoSchedule,
        String(row.count),
        money(row.amountTotal),
        money(row.deductibleTotal),
        flags.join(", ") || "\u2014",
      ],
    };
    if (row.vendingCount > 0) {
      out.fill = VENDING_FILL;
      out.ink = VENDING_INK;
    }
    return out;
  });
  if (!expLedger.length) {
    expLedger.push({ cells: ["No expense categories for this year", "", "", "", "", ""] });
  } else {
    const totAmt = expenseByCategory.reduce((a, r) => a + r.amountTotal, 0);
    const totDed = expenseByCategory.reduce((a, r) => a + r.deductibleTotal, 0);
    const totCount = expenseByCategory.reduce((a, r) => a + r.count, 0);
    expLedger.push({
      cells: ["Total", "", String(totCount), money(totAmt), money(totDed), ""],
      bold: true,
    });
  }
  table(doc, 
    ["Category", "Sch.", "Items", "Amount", "Deductible", "Flags"],
    expLedger,
    [contentWidth - 310, 42, 40, 70, 70, 88],
    ["left", "left", "right", "right", "right", "left"]
  );
  note("Category totals only (individual transactions are omitted to keep the working paper short). Soft slate-teal rows include one or more vending-machine purchases.");

  // ---- Income ledger by vendor + roaming total -------------------------
  const incomeByVendor = summariseIncomeByVendor(records.income, fy);
  heading("Income ledger (by vendor)");
  const incLedger = incomeByVendor.map((row) => ({
    cells: [
      row.vendor,
      String(row.count),
      money(row.grossTotal),
      money(row.assessableTotal),
      money(row.runningTotal),
    ],
  }));
  if (!incLedger.length) {
    incLedger.push({ cells: ["No income vendors for this year", "", "", "", ""] });
  } else {
    const last = incomeByVendor[incomeByVendor.length - 1];
    const totGross = incomeByVendor.reduce((a, r) => a + r.grossTotal, 0);
    const totAssess = incomeByVendor.reduce((a, r) => a + r.assessableTotal, 0);
    const totCount = incomeByVendor.reduce((a, r) => a + r.count, 0);
    incLedger.push({
      cells: ["Total", String(totCount), money(totGross), money(totAssess), money(last.runningTotal)],
      bold: true,
    });
  }
  table(doc, 
    ["Vendor / payer", "Entries", "Gross", "Assessable", "Running total"],
    incLedger,
    [contentWidth - 320, 50, 80, 90, 100],
    ["left", "right", "right", "right", "right"]
  );
  note("Income is grouped by vendor / payer. The running total is a roaming assessable total that grows as more income is added and the report is regenerated.");

  // ---- Tax estimate ----------------------------------------------------
  heading("Tax estimate");
  const t = s.taxEstimate || {};
  const taxRows = [
    { cells: ["Taxable income (assessable less deductions)", money(t.taxableIncome)] },
    { cells: ["Income tax", money(t.incomeTax)] },
    { cells: ["Medicare levy (2%)", money(t.medicareLevy)] },
  ];
  if (t.budgetRepairLevy) taxRows.push({ cells: ["Temporary Budget Repair Levy", money(t.budgetRepairLevy)] });
  taxRows.push({ cells: ["Total estimated tax", money(t.totalTax)], bold: true });
  if (brief && brief.taxPosition) {
    taxRows.push({ cells: ["PAYG withheld (from income statements)", money(brief.taxPosition.paygWithheld)] });
    taxRows.push({
      cells: ["Estimated refund / amount payable", brief.taxPosition.outcomeLabel],
      bold: true,
    });
    if (brief.taxPosition.lito) taxRows.push({ cells: ["Low income tax offset (LITO)", money(brief.taxPosition.lito)] });
  }
  taxRows.push({ cells: ["Effective rate", `${Number(t.effectiveRate || 0).toFixed(2)}%`] });
  table(doc, ["Item", "Amount"], taxRows, [contentWidth - 150, 150], ["left", "right"]);
  note(`Tax computed using the resident individual rates and levies for FY ${fyLabel(t.ratesFinancialYear || fy)}. Excludes HELP/HECS and private health considerations unless shown.`);

  if (brief) {
    heading("Lodgement brief for the tax agent");
    if (brief.entitySpecific && brief.entitySpecific.heading) {
      doc.font("Helvetica-Bold").fontSize(8.5).fillColor(INK).text(brief.entitySpecific.heading, { width: contentWidth });
      doc.moveDown(0.15);
    }
    (brief.entitySpecific && brief.entitySpecific.points ? brief.entitySpecific.points : []).forEach((p) => {
      doc.font("Helvetica").fontSize(8).fillColor(INK).text(`\u2022 ${p}`, { width: contentWidth });
    });
    (brief.extraEntities || []).forEach((p) => {
      doc.font("Helvetica").fontSize(8).fillColor(INK).text(`\u2022 ${p}`, { width: contentWidth });
    });

    if (brief.payers && brief.payers.length) {
      heading("Payers / income statements");
      const payerRows = brief.payers.map((p) => ({
        cells: [
          p.payer,
          p.abn || "\u2014",
          String(p.count),
          money(p.assessable),
          money(p.paygWithheld),
        ],
      }));
      table(doc, 
        ["Payer", "ABN", "Rows", "Assessable", "PAYG withheld"],
        payerRows,
        [contentWidth - 310, 90, 40, 90, 90],
        ["left", "left", "right", "right", "right"]
      );
      note("Use these payer totals to reconcile myGov income statements (item 1 / label T) or invoices.");
    }

    if (brief.incomeLabels && brief.incomeLabels.length) {
      heading("Suggested income labels on the return");
      table(doc, 
        ["Return item", "Label", "Assessable"],
        brief.incomeLabels.map((row) => ({
          cells: [`${row.returnItem}`, row.returnLabel, money(row.assessable)],
        })),
        [120, contentWidth - 230, 110],
        ["left", "left", "right"]
      );
    }

    if (brief.deductionLabels && brief.deductionLabels.length) {
      heading("Suggested deduction labels on the return");
      table(doc, 
        ["Schedule", "Deductible", "Items"],
        brief.deductionLabels.map((row) => ({
          cells: [row.label, money(row.deductible), String(row.count)],
        })),
        [contentWidth - 180, 110, 70],
        ["left", "right", "right"]
      );
    }

    heading("Questions for the taxpayer / gaps");
    (brief.gaps || []).forEach((g) => {
      doc.font("Helvetica").fontSize(8).fillColor(INK).text(`\u2022 Gap: ${g.message}`, { width: contentWidth });
    });
    (brief.questions || []).slice(0, 8).forEach((q) => {
      doc.font("Helvetica").fontSize(8).fillColor(INK).text(`\u2022 ${q}`, { width: contentWidth });
    });
    if (brief.disclaimer) note(brief.disclaimer);
  }

  // ---- ATO reasonable amounts (haulage always; Suite only if travel is on) --
  const a = s.allowances || {};
  const meals = a.truckDriverMealsDaily || {};
  const showTravelCaps = !brief || brief.product !== "suite" || brief.includeTravelCaps;
  if (showTravelCaps) {
    heading(
      brief && brief.product === "suite"
        ? "ATO reasonable amounts & travel (if claiming)"
        : "ATO reasonable amounts & allowances (truck drivers)"
    );
    const capRows = [
      { cells: ["Breakfast (reasonable amount)", money(meals.breakfast && meals.breakfast.cap)] },
      { cells: ["Lunch (reasonable amount)", money(meals.lunch && meals.lunch.cap)] },
      { cells: ["Dinner (reasonable amount)", money(meals.dinner && meals.dinner.cap)] },
      { cells: ["Overtime meal (reasonable amount)", money(a.overtimeMealCap)] },
    ];
    if (a.domesticTravelCaps) {
      capRows.push({ cells: ["Domestic travel \u2013 accommodation (daily)", money(a.domesticTravelCaps.accommodation)] });
      capRows.push({ cells: ["Domestic travel \u2013 incidentals (daily)", money(a.domesticTravelCaps.incidentals)] });
    }
    table(doc, ["Allowance", "Daily amount"], capRows, [contentWidth - 150, 150], ["left", "right"]);
    note("Reasonable amounts (per the relevant year's Taxation Determination) are a substantiation exception under Subdivision 900-B of the ITAA 1997. You may claim only what you actually incurred; a travel diary / work (fatigue) diary supports the claim. Meal amounts are per meal and cannot be aggregated or transferred between meals.");
  }

  // ---- Substantiation & records ----------------------------------------
  heading("Substantiation & record-keeping");
  const sub = s.substantiation || {};
  doc.font("Helvetica").fontSize(8.5).fillColor(INK).text(`\u2022 ${sub.message || "Keep records for all expenses."}`, { width: contentWidth });
  doc.text("\u2022 Written evidence (receipts/invoices) is required where total work-related deductions exceed $300.", { width: contentWidth });
  doc.text("\u2022 Retain records for five years from the date you lodge your return.", { width: contentWidth });
  doc.text("\u2022 Reimbursed amounts are not deductible; salary-sacrificed / employer-provided items are excluded.", { width: contentWidth });
  if (s.warnings && s.warnings.length) {
    doc.moveDown(0.2).font("Helvetica-Bold").fontSize(8.5).fillColor(ACCENT).text("Review items:");
    doc.font("Helvetica").fillColor(INK);
    s.warnings.slice(0, 8).forEach((w) => doc.text(`\u2022 ${w.message}`, { width: contentWidth }));
  }

  // ---- Disclaimer + page numbers ---------------------------------------
  doc.moveDown(0.6);
  note(report.disclaimer || "Estimates only \u2014 not tax advice.");
  note("This working paper is not a tax return and has not been lodged with the ATO. Provide it to your registered tax agent for review.");

  drawFooters(doc, (pageIndex, pageCount) => {
    doc.font("Helvetica").fontSize(7.5).fillColor(MUTED).text(
      `${report.product === "gotax" ? "Go Taxation Suite" : "Taxation Hub"} EOFY working paper \u2014 FY ${fyLabel(fy)} \u2014 page ${pageIndex + 1} of ${pageCount}`,
      left,
      doc.page.height - 26,
      { width: contentWidth, align: "center" }
    );
  });
  doc.flushPages();

  return doc;
}

module.exports = { buildReportPdf, eofyPdfBasename };
