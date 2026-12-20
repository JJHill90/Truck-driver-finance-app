/**
 * HTML for the income scan review card. The page and the scanner gate both
 * use this so a unit test of the parser cannot pass while the card still
 * says Payslip / Salary & wages.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.incomeReviewCard = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function looksLikePayslip(o) {
    const text = `${o.rawText || ""} ${o.description || ""} ${o.payPeriod || ""}`;
    return /payslip|pay\s*slip|payment\s*advice|gross\s*pay|\bpayg\b/i.test(text) && !/\binvoice\b/i.test(text);
  }

  function resolvedKind(o) {
    const kind = o.documentKind || "";
    if (kind === "tax_invoice" || kind === "invoice" || kind === "remittance" || kind === "payment_summary") {
      return kind;
    }
    const type = o.suggestedIncomeType || "";
    if (type === "remittance_owner" || type === "business_income" || type === "services_income") return "tax_invoice";
    if (kind === "payslip" || looksLikePayslip(o)) return "payslip";
    return "tax_invoice";
  }

  function resolvedType(o, product) {
    const type = o.suggestedIncomeType || "";
    if (type && type !== "salary_wages") return type;
    if ((o.documentKind === "payslip" || looksLikePayslip(o)) && o.documentKind !== "tax_invoice") {
      return "salary_wages";
    }
    return product === "suite" ? "business_income" : "remittance_owner";
  }

  function cleanName(value) {
    let s = String(value || "")
      .replace(/\b(?:tax\s+invoice|invoice|receipt)\b/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!s) return "";
    if (/gst\s*registered/i.test(s)) return "";
    if (/^[A-Za-z]{0,4}\s*[A-Z]{2,6}-\d{2,}$/i.test(s) || /^[A-Z]{2,6}-\d{3,}$/.test(s)) return "";
    if (/\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}/.test(s)) return "";
    if (/\b\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(s)) return "";
    const words = s.split(/\s+/).map((word) => word.replace(/[^A-Za-z]/g, "")).filter(Boolean);
    if (!words.some((word) => word.length >= 4 && /[aeiou]/i.test(word))) return "";
    return s;
  }

  function nameFromDescription(o) {
    const parts = String(o.description || "").split(/[;—]|(?:\s-\s)/);
    for (const part of parts) {
      const name = cleanName(part);
      if (name && /[A-Za-z]{4,}/.test(name) && name.split(/\s+/).length >= 2) return name;
    }
    return "";
  }

  function shownParty(o) {
    const bill = cleanName(o.billTo);
    const issuer = cleanName(o.issuer);
    if (issuer && issuer !== bill) return issuer;
    const entity = cleanName(o.entity || o.vendor || o.payer);
    if (entity && entity !== bill) return entity;
    const fromDescription = nameFromDescription(o);
    if (fromDescription && fromDescription !== bill) return fromDescription;
    return issuer || "";
  }

  function option(value, label, selected) {
    return `<option value="${esc(value)}"${selected === value ? " selected" : ""}>${esc(label)}</option>`;
  }

  function incomeReviewCardHtml(o, options) {
    const doc = o || {};
    const product = options && options.product === "suite" ? "suite" : "haulage";
    const kind = resolvedKind(doc);
    const type = resolvedType(doc, product);
    const invoice = kind === "tax_invoice" || kind === "invoice";
    const party = shownParty(doc);
    const billTo = cleanName(doc.billTo);
    const payer = cleanName(doc.payer || doc.issuer || party);
    const header = invoice
      ? "Approve tax invoice?"
      : kind === "payslip"
        ? "Approve remittance / payslip?"
        : "Approve income document?";
    const primary = (options && options.primary) || doc.netPay || doc.amount || doc.grossTotal || "";
    const filename = (options && options.filename) || "Document";
    const typeLabel =
      type === "business_income"
        ? "Business income"
        : type === "remittance_owner"
          ? "Owner-driver remittance"
          : type === "services_income"
            ? "Contractor / services"
            : type.replace(/_/g, " ");
    return `
      <div class="scan-confirm" data-income-review="1">
        <h3>${header}</h3>
        <p class="muted"><strong>${esc(filename)}</strong> scanned for income summary</p>
        <div class="income-mini-summary">
          <div class="income-mini-title">${esc(party || "Entity / company")}</div>
          <div class="income-mini-row"><span>Gross total</span><strong>${esc(doc.grossTotal ?? doc.amount ?? "")}</strong></div>
          <div class="income-mini-row"><span>Amount / net</span><strong>${esc(primary)}</strong></div>
          ${payer ? `<div class="income-mini-row"><span>Payer</span><strong>${esc(payer)}</strong></div>` : ""}
          ${billTo && billTo !== party ? `<div class="income-mini-row"><span>Bill to</span><strong>${esc(billTo)}</strong></div>` : ""}
        </div>
        <div class="form-grid scan-confirm-form">
          <label>Entity / company<input type="text" id="income-confirm-entity" value="${esc(party)}" /></label>
          <label>Bill to<input type="text" id="income-confirm-billto" value="${esc(billTo)}" /></label>
          <label>ABN<input type="text" id="income-confirm-abn" value="${esc(doc.vendorAbn || doc.abn || "")}" placeholder="11 222 333 444" /></label>
          <label>Invoice no.<input type="text" id="income-confirm-invoice" value="${esc(doc.invoiceNumber || "")}" /></label>
          <label>Date<input type="date" id="income-confirm-date" value="${esc(doc.issueDate || doc.date || "")}" /></label>
          <label>Document kind
            <select id="income-confirm-kind">
              ${option("", "—", kind)}
              ${option("tax_invoice", "Tax invoice", kind)}
              ${option("invoice", "Invoice", kind)}
              ${option("remittance", "Remittance", kind)}
              ${option("payslip", "Payslip", kind)}
            </select>
          </label>
          <label>Type
            <select id="income-confirm-type">
              ${option(type, typeLabel, type)}
              ${type === "salary_wages" ? "" : option("salary_wages", "Salary & wages", type)}
            </select>
          </label>
          <label>Gross ($)<input type="number" id="income-confirm-gross" step="0.01" value="${esc(doc.grossTotal ?? primary ?? "")}" /></label>
          <label>GST ($)<input type="number" id="income-confirm-gst" step="0.01" value="${doc.gstAmount ?? doc.gst ?? ""}" /></label>
          <input type="hidden" id="income-confirm-taxable" value="${esc(doc.taxableIncome ?? "")}" />
          <label class="scan-confirm-amount-label">Net ($)
            <input type="number" id="income-confirm-amount" step="0.01" value="${esc(doc.netPay ?? primary ?? "")}" required />
          </label>
          <label>Description<input type="text" id="income-confirm-description" value="${esc(doc.description || "")}" /></label>
          <label class="checkbox span-2"><input type="checkbox" id="income-confirm-gst-reg" ${doc.gstRegistered ? "checked" : ""} /> GST registered</label>
        </div>
        <div class="scan-confirm-actions">
          <button type="button" class="btn primary" id="income-confirm-yes">Approve &amp; save</button>
          <button type="button" class="btn secondary" id="income-confirm-discard">Discard</button>
        </div>
      </div>`;
  }

  return { incomeReviewCardHtml, resolvedKind, resolvedType, shownParty };
});
