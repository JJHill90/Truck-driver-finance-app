/**
 * Go Taxation Suite overlay. Loads after app.js + enhancements.js.
 * Keeps the same tabs and DOM contract; relabels truck-specific chrome and
 * injects general taxpayer fields. Sets gotax_product so /api/haulage uses
 * the general ATO engine.
 */
(function () {
  "use strict";

  document.cookie = "gotax_product=1; path=/; SameSite=Lax; Max-Age=31536000";
  document.body.classList.add("gotax-suite");
  try {
    localStorage.setItem("driverhub-selected-app", "taxationhub");
  } catch {
    /* ignore */
  }

  function byId(id) {
    return document.getElementById(id);
  }

  function relabelOvernight(root) {
    if (!root || root.dataset.gotaxOvernight === "1") return;
    const title = root.querySelector(".overnight-title");
    if (!title) return;
    if (title.textContent === "Work travel nights" || title.textContent === "Work-related claims") {
      root.dataset.gotaxOvernight = "1";
      return;
    }
    title.textContent = "Work travel nights";
    root.querySelectorAll(".overnight-stat, .overnight-hint, .overnight-meta, summary").forEach((el) => {
      const next = String(el.textContent || "")
        .replace(/Travel \/ Living Away from Home \(LAFHA\)/g, "work travel")
        .replace(/Living Away from Home days/g, "Work travel nights")
        .replace(/LAFHA/g, "travel")
        .replace(/truck-driver meal rate/g, "ATO reasonable travel meal rate")
        .replace(/Travel\/LAFHA/g, "work travel")
        .replace(/Travel \/ LAFHA days claimed YTD/g, "Work travel nights claimed YTD")
        .replace(/projected EOFY Travel \/ LAFHA days/g, "projected EOFY work travel nights");
      if (next !== el.textContent) el.textContent = next;
    });
    root.dataset.gotaxOvernight = "1";
  }

  function watchOvernight() {
    ["dashboard-overnight-box", "forecast-overnight-box"].forEach((id) => {
      const el = byId(id);
      if (!el) return;
      relabelOvernight(el);
      new MutationObserver(() => {
        el.dataset.gotaxOvernight = "";
        relabelOvernight(el);
      }).observe(el, { childList: true });
    });
  }

  function relabelScanCopy(root) {
    (root || document).querySelectorAll("label, p, h3, h4, summary").forEach((el) => {
      if (el.dataset.gotaxRelabelled) return;
      const t = el.textContent || "";
      if (!/Living Away from Home|LAFHA/.test(t)) return;
      el.dataset.gotaxRelabelled = "1";
      el.innerHTML = el.innerHTML
        .replace(/Living Away from Home days \(LAFHA\)/g, "Work travel nights")
        .replace(/Living Away from Home \/ Travel allowance/g, "Travel allowance")
        .replace(/Travel \/ LAFHA allowance/g, "Travel allowance")
        .replace(/LAFHA/g, "travel");
    });
  }

  function setFlagInput(form, name, checked) {
    let hidden = form.querySelector(`input[name="${name}"][type="hidden"]`);
    if (!hidden) {
      hidden = document.createElement("input");
      hidden.type = "hidden";
      hidden.name = name;
      form.appendChild(hidden);
    }
    hidden.value = checked ? "true" : "false";
  }

  function syncTravelFields() {
    const travel = byId("profile-travels-for-work");
    const wrap = byId("profile-overnight-wrap");
    const nights = byId("profile-overnight-allowance");
    const on = Boolean(travel && travel.checked);
    if (wrap) wrap.hidden = !on;
    if (!on && nights) nights.checked = false;
  }

  function occupationHint(occ) {
    const el = byId("suite-occupation-travel-hint");
    if (!el) return;
    if (!occ) {
      el.hidden = true;
      el.textContent = "";
      return;
    }
    el.hidden = false;
    el.textContent = occ.typicalOvernight
      ? `${occ.label || occ.name} commonly involves overnight work travel. ${occ.travelHint || ""} Tick the boxes below if that matches you.`
      : `${occ.label || occ.name} does not usually involve an overnight travel allowance. ${occ.travelHint || ""}`;
  }

  function wireOccupationTypeahead() {
    const input = byId("profile-occupation");
    const list = byId("profile-occupation-suggestions");
    const idEl = byId("profile-occupation-id");
    if (!input || !list) return;
    let timer = null;

    const hide = () => {
      list.hidden = true;
      list.innerHTML = "";
    };

    const pick = (occ) => {
      input.value = occ.name || "";
      if (idEl) idEl.value = occ.id || "";
      occupationHint(occ);
      hide();
    };

    input.addEventListener("input", () => {
      if (idEl) idEl.value = "";
      clearTimeout(timer);
      const q = input.value.trim();
      timer = setTimeout(async () => {
        try {
          const res = await fetch(
            `${window.location.origin}/api/haulage/occupations?q=${encodeURIComponent(q)}&limit=20`,
            { credentials: "same-origin" }
          );
          const data = await res.json().catch(() => ({}));
          const rows = Array.isArray(data.occupations) ? data.occupations : [];
          if (!rows.length) {
            hide();
            occupationHint(null);
            return;
          }
          list.innerHTML = rows
            .map(
              (o) =>
                `<li role="option"><button type="button" data-occ-id="${o.id}">${o.label || o.name}</button></li>`
            )
            .join("");
          list.hidden = false;
          list.querySelectorAll("button[data-occ-id]").forEach((btn) => {
            btn.addEventListener("click", () => {
              const occ = rows.find((r) => r.id === btn.getAttribute("data-occ-id"));
              if (occ) pick(occ);
            });
          });
        } catch {
          hide();
        }
      }, 180);
    });

    input.addEventListener("blur", () => setTimeout(hide, 200));
  }

  function syncEntityFields() {
    const select = byId("driver-type");
    const hint = byId("suite-entity-hint");
    const entity = select && select.value ? select.value : "employee";
    document.body.classList.toggle("gotax-entity-business", entity !== "employee");
    if (hint) {
      if (entity === "sole_trader") {
        hint.textContent =
          "Sole trader: record business sales/fees as income and business costs as expenses. GST-registered traders should tick GST and keep activity-statement amounts.";
      } else if (entity === "partnership") {
        hint.textContent =
          "Partnership: record your share of partnership net income (and any partner salary). The partnership itself is not taxed.";
      } else {
        hint.textContent =
          "Employee (PAYG): salary and allowances are assessable. Claim only work-related deductions with a sufficient connection to your job. Super Guarantee is paid by the employer.";
      }
    }
  }

  function injectHomeOfficeHours() {
    const form = byId("expense-form") || document.querySelector("#view-expenses form");
    if (!form || byId("suite-home-office-hours")) return;
    const wrap = document.createElement("label");
    wrap.id = "suite-home-office-hours-wrap";
    wrap.className = "gotax-hidden";
    wrap.innerHTML =
      'Hours worked from home<input type="number" name="homeOfficeHours" id="suite-home-office-hours" min="0" step="0.5" placeholder="e.g. 800" />';
    form.appendChild(wrap);
    const toggle = () => {
      const sel = form.querySelector("select[name='category'], #expense-category");
      const id = sel && sel.value;
      wrap.classList.toggle("gotax-hidden", id !== "home_office_hours");
    };
    form.addEventListener("change", toggle);
    setTimeout(toggle, 500);
  }

  function patchTitles() {
    const title = byId("page-title");
    if (title && /driver profile/i.test(title.textContent || "")) {
      title.textContent = "Taxpayer profile";
    }
    document.querySelectorAll("#view-report h3").forEach((h) => {
      const t = h.textContent || "";
      if (/Linehaul|Line Haulage/i.test(t) && !h.dataset.gotaxTitle) {
        h.dataset.gotaxTitle = "1";
        h.textContent = t
          .replace(/Linehaul Driver – Performance & Tax Summary/g, "Go Taxation Suite – Performance & Tax Summary")
          .replace(/Line Haulage Driver/g, "Taxpayer");
      }
    });
  }

  function suiteApiRoot() {
    return `${window.location.origin}/api/suite`;
  }

  function paidPlan() {
    const ent = window.__haulageEntitlements || window.__suiteEntitlements || {};
    return Boolean(ent.isPro || ent.isProPlus || ent.isAdmin);
  }

  function plusPlan() {
    const ent = window.__haulageEntitlements || window.__suiteEntitlements || {};
    return Boolean(ent.isProPlus || ent.isAdmin || ent.canShareAccountant);
  }

  async function refreshSuiteEntitlements() {
    try {
      const res = await fetch(`${suiteApiRoot()}/billing/entitlements`, { credentials: "same-origin" });
      if (!res.ok) return;
      const data = await res.json();
      window.__suiteEntitlements = data.entitlements || data;
    } catch {
      /* guest or offline */
    }
  }

  async function refreshSuiteLedgerSurfaces() {
    window.__haulageBlockRefreshAll = 0;
    window.__haulageSkipNextRefreshAll = false;
    window.__haulageQuietUntil = 0;
    window.__haulageForceLiveRefresh = true;
    window.__haulageLiveRecords = true;
    if (typeof window.haulageReleaseLedgerRefresh === "function") {
      window.haulageReleaseLedgerRefresh();
    }
    try {
      if (typeof window.refreshAll === "function") await window.refreshAll();
    } catch {
      /* keep local rows */
    }
    if (typeof window.renderExpenseList === "function") window.renderExpenseList();
    if (typeof window.renderIncomeList === "function") window.renderIncomeList();
    if (typeof window.renderExpenseTotals === "function") window.renderExpenseTotals();
    if (typeof window.renderReceiptGallery === "function") window.renderReceiptGallery();
    if (typeof window.renderIncomeGallery === "function") window.renderIncomeGallery();
    try {
      if (typeof window.refreshEofyLive === "function") await window.refreshEofyLive();
    } catch {
      /* summary can retry on the next view */
    }
    if (typeof window.renderExpenseTotals === "function") window.renderExpenseTotals();
  }

  function suiteState() {
    try {
      return Function("return typeof state !== 'undefined' ? state : null")();
    } catch {
      return null;
    }
  }

  function dropLinkedReceipts(kind, id) {
    const current = suiteState();
    if (!current || !current.records || !id) return;
    const key = kind === "income" ? "linkedIncomeId" : "linkedExpenseId";
    const list = kind === "income" ? current.records.income : current.records.expenses;
    const entry = (list || []).find((row) => row && String(row.id) === String(id));
    const receiptId = entry && entry.receiptId;
    current.records.receipts = (current.records.receipts || []).filter((receipt) => {
      if (!receipt) return false;
      if (receiptId && String(receipt.id) === String(receiptId)) return false;
      if (receipt[key] && String(receipt[key]) === String(id)) return false;
      return true;
    });
  }

  function wrapSuiteLedgerRefresh() {
    const drop = window.haulageDropLedgerRow;
    if (typeof drop === "function" && !drop.__suiteLedgerRefresh) {
      function suiteDropLedgerRow(kind, id) {
        dropLinkedReceipts(kind, id);
        const result = drop.apply(this, arguments);
        if (typeof window.renderReceiptGallery === "function") window.renderReceiptGallery();
        if (typeof window.renderIncomeGallery === "function") window.renderIncomeGallery();
        if (typeof window.renderExpenseTotals === "function") window.renderExpenseTotals();
        return result;
      }
      suiteDropLedgerRow.__suiteLedgerRefresh = true;
      window.haulageDropLedgerRow = suiteDropLedgerRow;
    }

    const wrapSave = (name) => {
      const orig = globalThis[name];
      if (typeof orig !== "function" || orig.__suiteLedgerRefresh) return;
      async function wrapped(entry) {
        revealSavedExpensePeriod(entry);
        const result = await orig.apply(this, arguments);
        revealSavedExpensePeriod(entry);
        await refreshSuiteLedgerSurfaces();
        revealSavedExpensePeriod(entry);
        return result;
      }
      wrapped.__suiteLedgerRefresh = true;
      globalThis[name] = wrapped;
    };
    wrapSave("afterExpenseSaved");
    wrapSave("afterIncomeSaved");

    if (!window.__suiteDeleteRefreshBound) {
      window.__suiteDeleteRefreshBound = true;
      document.addEventListener(
        "click",
        (event) => {
          const del =
            event.target && event.target.closest && event.target.closest("[data-del-expense], [data-del-income]");
          if (!del) return;
          setTimeout(() => {
            void refreshSuiteLedgerSurfaces();
          }, 80);
        },
        true
      );
    }
  }

  function focusIncomeTab() {
    if (typeof globalThis.setView === "function") globalThis.setView("income");
    else if (typeof window.setView === "function") window.setView("income");
  }

  function revealIncomeApproveCard() {
    focusIncomeTab();
    const box = byId("income-scan-result");
    if (!box) return;
    box.classList.remove("hidden");
    const card = box.querySelector(".scan-confirm") || box;
    const top = card.getBoundingClientRect().top + (window.scrollY || window.pageYOffset || 0) - 16;
    window.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  }

  function watchIncomeApproveCard() {
    const box = byId("income-scan-result");
    if (!box || box.dataset.suiteIncomeWatch === "1") return;
    box.dataset.suiteIncomeWatch = "1";
    new MutationObserver(() => {
      if (box.querySelector(".scan-confirm")) revealIncomeApproveCard();
    }).observe(box, { childList: true, subtree: true });
  }

  function pendingScan() {
    try {
      return Function("return typeof pendingReceiptConfirm !== 'undefined' ? pendingReceiptConfirm : null")();
    } catch {
      return null;
    }
  }

  function wrapIncomeUploadFocus() {
    const wrap = (name) => {
      const orig = window[name];
      if (typeof orig !== "function" || orig.__suiteIncomeFocus) return;
      async function wrapped() {
        focusIncomeTab();
        try {
          return await orig.apply(this, arguments);
        } finally {
          revealIncomeApproveCard();
          let tries = 0;
          const timer = setInterval(() => {
            tries += 1;
            revealIncomeApproveCard();
            const box = byId("income-scan-result");
            if ((box && box.querySelector(".scan-confirm")) || tries >= 16) clearInterval(timer);
          }, 250);
        }
      }
      wrapped.__suiteIncomeFocus = true;
      window[name] = wrapped;
    };
    wrap("uploadIncomeFile");
    wrap("uploadIncomePdf");
  }

  function wrapExpenseInvoiceToIncome() {
    const orig = window.uploadReceiptFile;
    if (typeof orig !== "function" || orig.__suiteIncomeOffer) return;
    async function wrapped(file) {
      const result = await orig.apply(this, arguments);
      const pending = pendingScan();
      const ocr = pending && pending.ocrResult;
      if (ocr && ocr.offerAsIncome && file && typeof window.uploadIncomeFile === "function") {
        try {
          if (pending.receiptId) {
            const del = await fetch(`${suiteApiRoot()}/receipts/${encodeURIComponent(pending.receiptId)}`, {
              method: "DELETE",
              credentials: "same-origin",
            });
            if (!del.ok && del.status !== 404) {
              /* keep going — the income upload is the useful result */
            }
          }
        } catch {
          /* continue to the income uploader */
        }
        const expenseBox = byId("scan-result");
        if (expenseBox) {
          expenseBox.classList.add("hidden");
          expenseBox.innerHTML = "";
        }
        revealIncomeApproveCard();
        await window.uploadIncomeFile(file);
        revealIncomeApproveCard();
      }
      return result;
    }
    wrapped.__suiteIncomeOffer = true;
    window.uploadReceiptFile = wrapped;
  }

  function revealSavedExpensePeriod(entry) {
    if (!entry || !entry.date) return;
    const current = suiteState();
    const rangeFn = globalThis.getExpensePeriodRange;
    if (!current || typeof rangeFn !== "function") return;
    const range = rangeFn(current.expenseTotalPeriod || "monthly");
    if (!range || (entry.date >= range.start && entry.date <= range.end)) return;
    if (typeof globalThis.setExpenseTotalPeriod === "function") {
      globalThis.setExpenseTotalPeriod("yearly");
    }
  }

  function paintGstSupplierBadge() {
    const box = byId("scan-result");
    if (!box) return;
    const existing = box.querySelector(".suite-gst-badge");
    if (!paidPlan()) {
      if (existing) existing.remove();
      return;
    }
    const latestBadge =
      (window.__suiteLastScan && window.__suiteLastScan.gstSupplierBadge) ||
      null;
    const gstField = byId("scan-confirm-gst");
    const gst = gstField ? Number(gstField.value) : NaN;
    if (!latestBadge || (Number.isFinite(gst) && gst > 0)) {
      if (existing) existing.remove();
      return;
    }
    if (existing && existing.textContent === (latestBadge.label || "")) return;
    if (existing) existing.remove();
    const badge = document.createElement("p");
    badge.className = `suite-gst-badge suite-gst-badge-${latestBadge.status || "unconfirmed"}`;
    badge.textContent = latestBadge.label || "GST registration could not be confirmed";
    if (latestBadge.detail) badge.title = latestBadge.detail;
    const panel = box.querySelector("#enh-panel") || box.querySelector(".scan-confirm");
    if (panel) panel.insertAdjacentElement("afterend", badge);
    else box.appendChild(badge);
  }

  function watchScanBadge() {
    const box = byId("scan-result");
    if (!box || box.dataset.suiteGstWatch === "1") return;
    box.dataset.suiteGstWatch = "1";
    new MutationObserver(() => paintGstSupplierBadge()).observe(box, { childList: true, subtree: true });
  }

  function captureSuiteScanPayload() {
    if (window.__suiteScanCapture) return;
    window.__suiteScanCapture = true;
    const orig = window.fetch;
    window.fetch = async function suiteScanFetch(input, _init) {
      const res = await orig.apply(this, arguments);
      try {
        const url = typeof input === "string" ? input : input && input.url;
        if (url && /\/api\/suite\/receipts\/(scan|[^/]+)$/.test(String(url).split("?")[0])) {
          const data = await res.clone().json();
          const ocr = (data && data.ocrResult) || {};
          window.__suiteLastScan = {
            gstSupplierBadge: ocr.gstSupplierBadge || null,
            gstAmount: ocr.gstAmount ?? ocr.gst ?? null,
            vendorAbn: ocr.vendorAbn || ocr.supplierAbn || ocr.abn || "",
            vendor: ocr.vendor || ocr.entity || "",
            amount: ocr.amount,
            confidence: ocr.confidence || "",
            lowConfidence: ocr.lowConfidence === true,
            amountNeedsCheck: ocr.amountNeedsCheck === true,
            gstUnsure: ocr.gstUnsure === true,
            vendorNeedsInput: ocr.vendorNeedsInput === true,
            fieldConfidence: ocr.fieldConfidence || null,
            lineItems: ocr.lineItems || [],
            gstRegistered: ocr.gstRegistered,
            abr: ocr.abr || null,
            receiptId: (data.receipt && data.receipt.id) || "",
          };
          setTimeout(paintGstSupplierBadge, 0);
          setTimeout(paintConfidenceGate, 0);
        }
      } catch {
        /* not a scan payload */
      }
      return res;
    };
  }

  async function downloadSuiteFile(path, filename) {
    const res = await fetch(`${suiteApiRoot()}${path}`, { credentials: "same-origin" });
    if (res.status === 402) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || "Upgrade to Pro+ to download the depreciation schedule.");
    }
    if (!res.ok) throw new Error("Could not download the depreciation schedule.");
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function wireDepreciationExport() {
    const host = byId("eofy-pro-plus-tools");
    if (!host || byId("suite-depreciation-export")) return;
    const block = document.createElement("div");
    block.className = "span-2";
    block.id = "suite-depreciation-export";
    block.innerHTML = `
      <h3 class="profile-section-title">Depreciation schedule (assets over $300)</h3>
      <p class="muted small">Multi-year decline-in-value working paper for your tax agent. Year 1 matches the EOFY explanation already shown for tools over $300. Pro+ download.</p>
      <div class="form-actions">
        <button type="button" class="btn secondary" id="suite-depreciation-csv">Download CSV</button>
        <button type="button" class="btn primary" id="suite-depreciation-pdf">Download PDF</button>
      </div>`;
    const grid = host.querySelector(".form-grid") || host;
    grid.appendChild(block);
    const run = async (kind) => {
      if (!plusPlan()) {
        if (window.toast) window.toast("Depreciation schedule export is included with Pro+.");
        return;
      }
      try {
        if (window.toast) window.toast("Preparing depreciation schedule…");
        await downloadSuiteFile(
          `/depreciation-schedule.${kind}`,
          `suite-depreciation-schedule.${kind}`
        );
      } catch (err) {
        if (window.toast) window.toast(err.message || "Depreciation schedule download failed");
      }
    };
    byId("suite-depreciation-csv")?.addEventListener("click", () => void run("csv"));
    byId("suite-depreciation-pdf")?.addEventListener("click", () => void run("pdf"));
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function scoreClass(score) {
    if (score < 50) return "is-low";
    if (score < 80) return "is-mid";
    return "is-high";
  }

  function renderConfidenceGroup(title, rows) {
    if (!rows || !rows.length) {
      return `<div class="eofy-confidence-group"><h3>${escapeHtml(title)}</h3><p class="muted small">None flagged.</p></div>`;
    }
    const items = rows
      .map(
        (row) => `<div class="eofy-confidence-item">
          <div>
            <strong>${escapeHtml(row.title)}</strong>
            <p>${escapeHtml(row.detail)}</p>
          </div>
          <button type="button" class="btn secondary small" data-eofy-jump="${escapeHtml(row.ledgerType)}" data-eofy-id="${escapeHtml(row.entryId)}">${row.action === "attach" ? "Attach / edit" : "Review"}</button>
        </div>`
      )
      .join("");
    return `<div class="eofy-confidence-group"><h3>${escapeHtml(title)}</h3>${items}</div>`;
  }

  function renderConfidenceResult(data) {
    const host = byId("eofy-confidence-result");
    if (!host) return;
    const ready = data.readiness || {};
    host.classList.remove("muted");
    host.innerHTML = `
      <div class="eofy-confidence-score ${scoreClass(Number(ready.score) || 0)}">
        <strong>${escapeHtml(String(ready.score ?? "—"))}%</strong>
        <span>${escapeHtml(ready.label || "EOFY Ledger Readiness Score")}</span>
      </div>
      <p class="muted small">${escapeHtml(ready.summary || "")}</p>
      ${renderConfidenceGroup("Claims over $300 missing a receipt", data.missingReceipts)}
      ${renderConfidenceGroup("Mixed-GST / GST-split review", data.mixedGst)}
      ${renderConfidenceGroup("Possible duplicates", data.duplicates)}
      ${renderConfidenceGroup("ABN / GST-registration anomalies", data.abnAnomalies)}
      ${renderConfidenceGroup("Unverified low-confidence scans", data.lowConfidence)}
      <p class="muted small">${escapeHtml(data.note || "")}</p>`;
  }

  async function jumpToLedgerItem(ledgerType, entryId) {
    const kind = ledgerType === "income" ? "income" : "expense";
    try {
      if (kind === "expense") localStorage.setItem("haulage-ledger-week-expense", "all");
      else localStorage.setItem("haulage-ledger-month-income", "all");
    } catch {
      /* ignore */
    }
    if (typeof globalThis.setView === "function") globalThis.setView(kind === "income" ? "income" : "expenses");
    else if (typeof window.setView === "function") window.setView(kind === "income" ? "income" : "expenses");
    if (typeof window.renderExpenseList === "function" && kind === "expense") window.renderExpenseList();
    if (typeof window.renderIncomeList === "function" && kind === "income") window.renderIncomeList();
    window.setTimeout(() => {
      const btn = document.querySelector(`[data-edit-${kind}="${entryId}"]`);
      if (btn) {
        btn.scrollIntoView({ block: "center", behavior: "smooth" });
        btn.click();
        return;
      }
      const row = document.querySelector(`[data-id="${entryId}"]`);
      if (row) row.scrollIntoView({ block: "center", behavior: "smooth" });
      if (window.toast) window.toast("Opened the ledger — use Edit on the flagged row.");
    }, 350);
  }

  function wireEofyConfidence() {
    const panel = byId("eofy-confidence-panel");
    const runBtn = byId("eofy-confidence-run");
    const result = byId("eofy-confidence-result");
    if (!panel || !runBtn || runBtn.dataset.wired === "1") return;
    runBtn.dataset.wired = "1";
    panel.addEventListener("click", (event) => {
      const jump = event.target.closest("[data-eofy-jump]");
      if (!jump) return;
      void jumpToLedgerItem(jump.getAttribute("data-eofy-jump"), jump.getAttribute("data-eofy-id"));
    });
    runBtn.addEventListener("click", async () => {
      if (!paidPlan()) {
        if (result) {
          result.innerHTML = `<p class="eofy-confidence-locked">EOFY Confidence &amp; Substantiation Check is included with Pro and Pro+.</p>`;
        }
        if (window.toast) window.toast("EOFY Confidence Check is included with Pro.");
        return;
      }
      runBtn.disabled = true;
      if (result) result.textContent = "Checking the saved FY ledger…";
      try {
        const fy =
          (typeof globalThis.state !== "undefined" &&
            globalThis.state.records &&
            globalThis.state.records.profile &&
            globalThis.state.records.profile.financialYear) ||
          "";
        const qs = fy ? `?financialYear=${encodeURIComponent(fy)}` : "";
        const res = await fetch(`${suiteApiRoot()}/eofy-confidence${qs}`, { credentials: "same-origin" });
        const data = await res.json().catch(() => ({}));
        if (res.status === 402) {
          if (result) {
            result.innerHTML = `<p class="eofy-confidence-locked">${escapeHtml(data.error || "Upgrade to Pro to run the EOFY check.")}</p>`;
          }
          return;
        }
        if (!res.ok) throw new Error(data.error || "Could not run the EOFY check.");
        renderConfidenceResult(data);
      } catch (err) {
        if (result) result.textContent = err.message || "EOFY check failed.";
      } finally {
        runBtn.disabled = false;
      }
    });
  }

  function scanNeedsConfidenceReview(scan) {
    const o = scan || window.__suiteLastScan || {};
    if (o.lowConfidence === true || String(o.confidence || "").toLowerCase() === "low") return true;
    if (o.amountNeedsCheck === true || o.gstUnsure === true || o.vendorNeedsInput === true) return true;
    const fields = o.fieldConfidence || {};
    return fields.amount === "low" || fields.total === "low" || fields.gst === "low" || fields.vendor === "low";
  }

  function confidenceFieldsConfirmed() {
    const boxes = document.querySelectorAll("[data-suite-confidence-field]");
    if (!boxes.length) return false;
    return Array.from(boxes).every((box) => box.checked);
  }

  function flaggedConfidenceFields(scan) {
    const o = scan || window.__suiteLastScan || {};
    const fields = [];
    const fieldConfidence = o.fieldConfidence || {};
    if (o.lowConfidence || String(o.confidence || "").toLowerCase() === "low" || o.amountNeedsCheck || fieldConfidence.amount === "low" || fieldConfidence.total === "low") {
      fields.push("amount");
    }
    if (o.lowConfidence || String(o.confidence || "").toLowerCase() === "low" || o.gstUnsure || fieldConfidence.gst === "low") {
      fields.push("gst");
    }
    if (o.lowConfidence || String(o.confidence || "").toLowerCase() === "low" || o.vendorNeedsInput || fieldConfidence.vendor === "low") {
      fields.push("vendor");
    }
    return [...new Set(fields)];
  }

  function fieldEdited(field) {
    const scan = window.__suiteLastScan || {};
    if (field === "amount") {
      const el = byId("scan-confirm-amount") || byId("enh-await-amount");
      if (!el || el.value === "") return false;
      return Math.abs(Number(el.value) - Number(scan.amount)) > 0.001;
    }
    if (field === "gst") {
      const el = byId("scan-confirm-gst") || byId("enh-await-gst");
      if (!el || el.value === "") return false;
      return Math.abs(Number(el.value) - Number(scan.gstAmount)) > 0.001;
    }
    if (field === "vendor") {
      const el = byId("scan-confirm-vendor") || byId("enh-await-entity");
      if (!el) return false;
      return String(el.value || "").trim().toLowerCase() !== String(scan.vendor || "").trim().toLowerCase();
    }
    return false;
  }

  function confidenceGateSatisfied() {
    if (!paidPlan() || !scanNeedsConfidenceReview()) return true;
    const fields = flaggedConfidenceFields();
    if (confidenceFieldsConfirmed()) return true;
    return fields.length > 0 && fields.every((field) => fieldEdited(field));
  }

  function paintConfidenceGate() {
    const hosts = [byId("scan-result"), byId("enh-awaiting-modal")].filter(Boolean);
    hosts.forEach((host) => {
      const existing = host.querySelector(".suite-confidence-gate");
      if (!paidPlan() || !scanNeedsConfidenceReview()) {
        if (existing) existing.remove();
        host.querySelectorAll("#scan-confirm-apply, #scan-confirm-yes, [data-enh-await-save]").forEach((btn) => {
          if (btn.dataset.suiteConfidenceGated === "1") {
            btn.disabled = false;
            delete btn.dataset.suiteConfidenceGated;
          }
        });
        return;
      }
      const fields = flaggedConfidenceFields();
      if (!existing) {
        const gate = document.createElement("div");
        gate.className = "suite-confidence-gate";
        gate.innerHTML = `<p class="suite-confidence-gate-title">Low-confidence scan — confirm these fields before Approve &amp; save</p>
          ${fields
            .map(
              (field) =>
                `<label class="checkbox"><input type="checkbox" data-suite-confidence-field="${field}" /> I checked the ${
                  field === "amount" ? "total" : field === "gst" ? "GST" : "vendor"
                } against the receipt</label>`
            )
            .join("")}`;
        const panel = host.querySelector(".scan-confirm") || host.querySelector(".enh-dup-card") || host;
        panel.appendChild(gate);
        gate.addEventListener("change", () => paintConfidenceGate());
      }
      const ready = confidenceGateSatisfied();
      host.querySelectorAll("#scan-confirm-apply, #scan-confirm-yes, [data-enh-await-save]").forEach((btn) => {
        btn.disabled = !ready;
        btn.dataset.suiteConfidenceGated = "1";
        btn.title = ready ? "" : "Confirm the flagged total, GST and vendor before saving.";
      });
    });
  }

  function watchConfidenceGate() {
    ["scan-result", "income-scan-result"].forEach((id) => {
      const box = byId(id);
      if (!box || box.dataset.suiteConfidenceWatch === "1") return;
      box.dataset.suiteConfidenceWatch = "1";
      new MutationObserver(() => paintConfidenceGate()).observe(box, { childList: true, subtree: true });
    });
    if (document.body.dataset.suiteConfidenceBodyWatch === "1") return;
    document.body.dataset.suiteConfidenceBodyWatch = "1";
    new MutationObserver(() => {
      const modal = byId("enh-awaiting-modal");
      if (!modal) return;
      if (!modal.querySelector("#enh-await-abn") && modal.querySelector("#enh-await-entity") && !modal.querySelector("#enh-await-type")) {
        const scan = window.__suiteLastScan || {};
        const records = (typeof globalThis.state !== "undefined" && globalThis.state.records) || {};
        const receipt = ((records.receipts || []).find((row) => row && row.awaitingConfirm) || {});
        const ocr = receipt.ocrResult || {};
        const abn = scan.vendorAbn || ocr.vendorAbn || ocr.supplierAbn || "";
        const label = document.createElement("label");
        label.innerHTML = `ABN<input type="text" id="enh-await-abn" value="${String(abn).replace(/"/g, "&quot;")}" placeholder="12 345 678 901" />`;
        const vendorLabel = modal.querySelector("#enh-await-entity") && modal.querySelector("#enh-await-entity").closest("label");
        if (vendorLabel) vendorLabel.insertAdjacentElement("afterend", label);
      }
      paintConfidenceGate();
    }).observe(document.body, { childList: true, subtree: true });
    document.addEventListener(
      "click",
      (event) => {
        const btn = event.target && event.target.closest && event.target.closest("#scan-confirm-apply, #scan-confirm-yes, [data-enh-await-save]");
        if (!btn) return;
        if (!paidPlan() || !scanNeedsConfidenceReview()) return;
        if (confidenceGateSatisfied()) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        paintConfidenceGate();
        if (window.toast) window.toast("Confirm the flagged total, GST and vendor before Approve & save.");
      },
      true
    );
  }

  function wrapSuiteConfirmFetch() {
    if (window.__suiteConfirmFetchWrapped) return;
    window.__suiteConfirmFetchWrapped = true;
    const orig = window.fetch;
    window.fetch = async function suiteConfirmFetch(input, init) {
      try {
        const url = typeof input === "string" ? input : input && input.url;
        const method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
        if (method === "POST" && url && /\/api\/(?:suite|haulage)\/receipts\/[^/]+\/confirm/.test(String(url).split("?")[0])) {
          const nextInit = init ? { ...init } : {};
          let body = nextInit.body;
          if (typeof body === "string") {
            const payload = JSON.parse(body);
            const scan = window.__suiteLastScan || {};
            const abnField = byId("scan-confirm-abn") || byId("enh-await-abn") || byId("income-confirm-abn");
            const abn = (abnField && abnField.value) || payload.vendorAbn || payload.supplierAbn || scan.vendorAbn || "";
            if (abn) {
              payload.vendorAbn = abn;
              payload.supplierAbn = abn;
            }
            if (scan.lineItems && scan.lineItems.length && !payload.lineItems) payload.lineItems = scan.lineItems;
            if (scan.gstRegistered === false || (scan.abr && scan.abr.gstRegistered === false) || (scan.gstSupplierBadge && scan.gstSupplierBadge.status === "not_registered")) {
              payload.supplierGstRegistered = false;
            }
            if (paidPlan() && scanNeedsConfidenceReview(scan)) {
              payload.confidenceVerified = confidenceGateSatisfied();
              payload.confidenceVerifiedFields = flaggedConfidenceFields(scan);
              payload.scanConfidence = "low";
              payload.lowConfidence = true;
            }
            nextInit.body = JSON.stringify(payload);
            return orig.call(this, input, nextInit);
          }
        }
      } catch {
        /* fall through to the original fetch */
      }
      return orig.apply(this, arguments);
    };
  }

  function start() {
    watchOvernight();
    relabelScanCopy(document);
    injectHomeOfficeHours();
    wrapSuiteLedgerRefresh();
    wrapIncomeUploadFocus();
    wrapExpenseInvoiceToIncome();
    watchIncomeApproveCard();
    captureSuiteScanPayload();
    wrapSuiteConfirmFetch();
    watchScanBadge();
    watchConfidenceGate();
    wireDepreciationExport();
    wireEofyConfidence();
    void refreshSuiteEntitlements();
    setTimeout(wrapSuiteLedgerRefresh, 400);
    setTimeout(wrapIncomeUploadFocus, 400);
    setTimeout(wrapExpenseInvoiceToIncome, 400);
    setTimeout(watchIncomeApproveCard, 400);
    setTimeout(watchConfidenceGate, 400);
    setTimeout(wireDepreciationExport, 800);
    setTimeout(wireEofyConfidence, 800);
    byId("driver-type")?.addEventListener("change", syncEntityFields);
    syncEntityFields();
    setInterval(patchTitles, 2000);
    patchTitles();

    const form = byId("profile-form");
    form?.addEventListener(
      "submit",
      () => {
        let hidden = form.querySelector('input[name="gstRegistered"][type="hidden"]');
        if (!hidden) {
          hidden = document.createElement("input");
          hidden.type = "hidden";
          hidden.name = "gstRegistered";
          form.appendChild(hidden);
        }
        hidden.value = byId("profile-gst-registered")?.checked ? "true" : "false";
        setFlagInput(form, "travelsForWork", Boolean(byId("profile-travels-for-work")?.checked));
        setFlagInput(form, "overnightAllowance", Boolean(byId("profile-overnight-allowance")?.checked));
      },
      true
    );
    let userEditedTravel = false;
    byId("profile-travels-for-work")?.addEventListener("change", () => {
      userEditedTravel = true;
      syncTravelFields();
    });
    byId("profile-overnight-allowance")?.addEventListener("change", () => {
      userEditedTravel = true;
    });
    syncTravelFields();
    wireOccupationTypeahead();
    const fillTravel = () => {
      if (userEditedTravel) return;
      try {
        const p = typeof globalThis.state !== "undefined" && globalThis.state.records && globalThis.state.records.profile;
        if (!p) return;
        const travel = byId("profile-travels-for-work");
        const nights = byId("profile-overnight-allowance");
        if (travel) travel.checked = Boolean(p.travelsForWork);
        if (nights) nights.checked = Boolean(p.overnightAllowance);
        if (byId("profile-occupation-id") && p.occupationId) {
          byId("profile-occupation-id").value = p.occupationId;
        }
        syncTravelFields();
      } catch {
        /* ignore */
      }
    };
    fillTravel();
    setTimeout(fillTravel, 600);
    setTimeout(fillTravel, 1800);

    const picker = byId("title-hub-picker");
    let opened = false;
    if (picker) {
      const tryOpen = () => {
        if (opened) return;
        if (!picker.classList.contains("hidden") && document.body.classList.contains("auth-locked")) {
          opened = true;
          byId("hub-open-taxationhub")?.click();
        }
      };
      tryOpen();
      new MutationObserver(tryOpen).observe(picker, { attributes: true, attributeFilter: ["class"] });
    }

    new MutationObserver((mutations) => {
      for (const m of mutations) {
        m.addedNodes.forEach((node) => {
          if (node.nodeType === 1) relabelScanCopy(node);
        });
      }
    }).observe(document.body, { childList: true, subtree: true });

    wireExtraEntity();
    wirePartnershipSeat();
  }

  function api(path, opts) {
    return fetch(`${window.location.origin}/api/haulage${path}`, {
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", ...(opts && opts.headers) },
      ...opts,
    }).then(async (res) => {
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || res.statusText);
      return data;
    });
  }

  function currentProfile() {
    try {
      return (
        (typeof globalThis.state !== "undefined" &&
          globalThis.state.records &&
          globalThis.state.records.profile) ||
        {}
      );
    } catch {
      return {};
    }
  }

  function renderExtraEntity(profile) {
    const extras = Array.isArray(profile.extraEntities) ? profile.extraEntities : [];
    const extra = extras[0] || null;
    const typeEl = byId("extra-entity-type");
    const nameEl = byId("extra-entity-name");
    const abnEl = byId("extra-entity-abn");
    const salaryEl = byId("extra-entity-salary");
    const gstEl = byId("extra-entity-gst");
    const status = byId("extra-entity-status");
    const active = byId("extra-entity-active");
    const remove = byId("extra-entity-remove");
    if (extra) {
      if (typeEl) typeEl.value = extra.entityType || "sole_trader";
      if (nameEl) nameEl.value = extra.tradingName || "";
      if (abnEl) abnEl.value = extra.abn || "";
      if (salaryEl) salaryEl.value = extra.annualSalary || "";
      if (gstEl) gstEl.checked = Boolean(extra.gstRegistered);
      if (remove) remove.classList.remove("hidden");
    } else if (remove) {
      remove.classList.add("hidden");
    }
    if (status) {
      status.textContent = extra
        ? `Saved extra entity: ${extra.tradingName || extra.entityType}.`
        : "Pro+ unlocks one extra entity on this login.";
    }
    if (active) {
      const id = profile.activeEntityId || "primary";
      active.textContent =
        id === "primary" || !extra
          ? "Active records: primary taxpayer profile."
          : `Active records: extra entity (${extra.tradingName || extra.entityType}).`;
    }
  }

  function wireExtraEntity() {
    const form = byId("extra-entity-form");
    if (!form || form.dataset.wired === "1") return;
    form.dataset.wired = "1";
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const existing = (currentProfile().extraEntities || [])[0] || {};
        await api("/profile/extra-entity", {
          method: "POST",
          body: JSON.stringify({
            id: existing.id,
            entityType: byId("extra-entity-type")?.value || "sole_trader",
            tradingName: byId("extra-entity-name")?.value || "",
            abn: byId("extra-entity-abn")?.value || "",
            annualSalary: byId("extra-entity-salary")?.value || 0,
            gstRegistered: Boolean(byId("extra-entity-gst")?.checked),
          }),
        });
        if (window.toast) window.toast("Extra entity saved");
        if (typeof globalThis.loadRecords === "function") globalThis.loadRecords();
      } catch (err) {
        if (window.toast) window.toast(err.message || "Could not save extra entity");
      }
    });
    byId("extra-entity-switch")?.addEventListener("click", async () => {
      const extra = (currentProfile().extraEntities || [])[0];
      const next =
        currentProfile().activeEntityId && currentProfile().activeEntityId !== "primary"
          ? "primary"
          : extra && extra.id;
      if (!next) {
        if (window.toast) window.toast("Save an extra entity first");
        return;
      }
      try {
        await api("/profile", {
          method: "PUT",
          body: JSON.stringify({ activeEntityId: next }),
        });
        if (window.toast) window.toast("Active entity updated");
        if (typeof globalThis.loadRecords === "function") globalThis.loadRecords();
      } catch (err) {
        if (window.toast) window.toast(err.message || "Could not switch entity");
      }
    });
    byId("extra-entity-remove")?.addEventListener("click", async () => {
      const extra = (currentProfile().extraEntities || [])[0];
      if (!extra) return;
      try {
        await api(`/profile/extra-entity/${encodeURIComponent(extra.id)}`, { method: "DELETE" });
        if (window.toast) window.toast("Extra entity removed");
        if (typeof globalThis.loadRecords === "function") globalThis.loadRecords();
      } catch (err) {
        if (window.toast) window.toast(err.message || "Could not remove extra entity");
      }
    });
    const fill = async () => {
      try {
        const data = await api("/records");
        if (data && data.profile) renderExtraEntity(data.profile);
        else renderExtraEntity(currentProfile());
      } catch {
        renderExtraEntity(currentProfile());
      }
    };
    fill();
    setTimeout(fill, 800);
    setTimeout(fill, 2000);
  }

  function renderPartnership(data) {
    const status = byId("partnership-seat-status");
    const revoke = byId("partner-seat-revoke");
    if (!status) return;
    if (data && data.isPartner) {
      status.textContent = `You are seated on ${data.owner || "a partner"}'s partnership ledger.`;
      if (revoke) revoke.classList.add("hidden");
      return;
    }
    if (data && data.partner) {
      status.textContent = `Second seat: ${data.partner}`;
      if (revoke) revoke.classList.remove("hidden");
    } else {
      status.textContent = "No partner seated yet.";
      if (revoke) revoke.classList.add("hidden");
    }
  }

  function wirePartnershipSeat() {
    const form = byId("partnership-seat-form");
    if (!form || form.dataset.wired === "1") return;
    form.dataset.wired = "1";
    const refresh = async () => {
      try {
        renderPartnership(await api("/suite/partnership"));
      } catch {
        /* ignore */
      }
    };
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const seat = await api("/suite/partnership/invite", {
          method: "POST",
          body: JSON.stringify({ username: byId("partner-seat-username")?.value || "" }),
        });
        renderPartnership(seat);
        if (window.toast) window.toast("Partner seated");
      } catch (err) {
        if (window.toast) window.toast(err.message || "Could not invite partner");
      }
    });
    byId("partner-seat-revoke")?.addEventListener("click", async () => {
      try {
        renderPartnership(await api("/suite/partnership/revoke", { method: "POST", body: "{}" }));
        if (window.toast) window.toast("Partner seat removed");
      } catch (err) {
        if (window.toast) window.toast(err.message || "Could not remove seat");
      }
    });
    refresh();
    setTimeout(refresh, 1200);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
