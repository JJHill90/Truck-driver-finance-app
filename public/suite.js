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
      paintConfidenceGate();
    } catch {
      /* guest or offline */
    }
  }

  async function refreshSuiteAlerts() {
    if (typeof window.haulageRefreshAlerts === "function") {
      try {
        await window.haulageRefreshAlerts();
      } catch {
        /* banner can retry on the next view */
      }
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
    paintOptimisticReceiptStatus();
    paintSuiteLedgerChrome();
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
    paintOptimisticReceiptStatus();
    paintSuiteLedgerChrome();
    await refreshSuiteAlerts();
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
        paintOptimisticReceiptStatus(entry);
        const result = await orig.apply(this, arguments);
        revealSavedExpensePeriod(entry);
        paintOptimisticReceiptStatus(entry);
        paintSuiteLedgerChrome();
        window.setTimeout(() => {
          void refreshSuiteLedgerSurfaces();
        }, 0);
        revealSavedExpensePeriod(entry);
        keepSuiteGalleryFilter();
        return result;
      }
      wrapped.__suiteLedgerRefresh = true;
      globalThis[name] = wrapped;
    };
    wrapSave("afterExpenseSaved");
    wrapSave("afterIncomeSaved");
    ["income-form", "manual-receipt-form", "expense-form"].forEach((id) => {
      const form = byId(id);
      if (!form || form.dataset.suiteAlertRefresh === "1") return;
      form.dataset.suiteAlertRefresh = "1";
      form.addEventListener(
        "submit",
        () => {
          window.setTimeout(() => {
            void refreshSuiteLedgerSurfaces();
          }, 80);
        },
        true
      );
    });

    if (!window.__suiteDeleteRefreshBound) {
      window.__suiteDeleteRefreshBound = true;
      document.addEventListener(
        "click",
        (event) => {
          const del =
            event.target && event.target.closest && event.target.closest("[data-del-expense], [data-del-income]");
          if (!del) return;
          window.setTimeout(() => {
            void refreshSuiteLedgerSurfaces();
          }, 0);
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
    const scan = window.__suiteLastScan || {};
    if (
      !latestBadge ||
      scan.blankScan ||
      latestBadge.status === "registered" ||
      scan.gstRegistered === true ||
      (Number.isFinite(gst) && Math.abs(gst) > 0)
    ) {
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
            componentBreakdown: data.componentBreakdown || ocr.componentBreakdown || [],
            lineGstReconcile: data.lineGstReconcile || null,
            gstRegistered: ocr.gstRegistered,
            gstRegistrationUnknown: ocr.gstRegistered === true ? false : ocr.gstRegistrationUnknown === true || ocr.gstRegistered == null,
            gstUnknown: ocr.gstUnknown === true,
            mixedGstSplit: data.mixedGstSplit || ocr.mixedGstSplit || null,
            abr: ocr.abr || null,
            receiptId: (data.receipt && data.receipt.id) || "",
            creditNote: ocr.creditNote === true || ocr.documentKind === "credit_note" || Number(ocr.amount) < 0,
            documentKind: ocr.documentKind || "",
            blankScan: ocr.blankScan === true,
            categoryUnread: ocr.categoryUnread === true || ocr.suggestedCategoryPlaceholder === true,
            suggestedCategory: ocr.suggestedCategory || "",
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
      ${renderAbrCrossCheckGroup(data.abrCrossCheck)}
      <p class="muted small">${escapeHtml(data.note || "")}</p>`;
  }

  function renderAbrCrossCheckGroup(check) {
    const rows = (check && check.findings) || [];
    if (!rows.length) {
      return `<div class="eofy-confidence-group" id="suite-abr-cross-check"><h3>Live ABR ABN &amp; GST-registration cross-check</h3><p class="muted small">${escapeHtml(
        (check && check.note) || "None flagged."
      )}</p></div>`;
    }
    const items = rows
      .map(
        (row) => `<div class="eofy-confidence-item">
          <div>
            <strong>${escapeHtml(row.title)}</strong>
            <p>${escapeHtml(row.detail)}</p>
          </div>
          <button type="button" class="btn secondary small" data-abr-review="${escapeHtml(row.entryId)}">Mark reviewed</button>
        </div>`
      )
      .join("");
    return `<div class="eofy-confidence-group" id="suite-abr-cross-check"><h3>Live ABR ABN &amp; GST-registration cross-check</h3>${items}<p class="muted small">${escapeHtml(
      (check && check.note) || ""
    )}</p></div>`;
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
      const review = event.target.closest("[data-abr-review]");
      if (review) {
        const id = review.getAttribute("data-abr-review");
        review.disabled = true;
        void fetch(`${suiteApiRoot()}/abr-cross-check/${encodeURIComponent(id)}/review`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        })
          .then(async (res) => {
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || "Could not mark that flag reviewed.");
            review.textContent = "Reviewed";
            if (window.toast) window.toast("ABR flag marked reviewed.");
          })
          .catch((err) => {
            review.disabled = false;
            if (window.toast) window.toast(err.message || "Could not mark that flag reviewed.");
          });
        return;
      }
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
        try {
          const abrRes = await fetch(`${suiteApiRoot()}/abr-cross-check${qs}`, { credentials: "same-origin" });
          const abr = await abrRes.json().catch(() => ({}));
          if (abrRes.ok) data.abrCrossCheck = abr;
          else data.abrCrossCheck = { findings: [], note: abr.error || "ABR cross-check is included with Pro." };
        } catch {
          data.abrCrossCheck = { findings: [], note: "ABR lookup is unavailable. Saving is not blocked." };
        }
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

  function confidenceBoxes() {
    const modal = byId("enh-awaiting-modal");
    const root = modal || byId("scan-result") || document;
    return Array.from(root.querySelectorAll("[data-suite-confidence-field]"));
  }

  function uncheckedConfidenceLabels() {
    return confidenceBoxes()
      .filter((box) => !box.checked)
      .map((box) => {
        const field = box.getAttribute("data-suite-confidence-field");
        return field === "amount" ? "total" : field === "gst" ? "GST" : "vendor";
      });
  }

  function confidenceFieldsConfirmed() {
    const boxes = confidenceBoxes();
    if (!boxes.length) return false;
    return boxes.every((box) => box.checked);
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

  function confidenceGateSatisfied() {
    if (!paidPlan() || !scanNeedsConfidenceReview()) return true;
    return confidenceFieldsConfirmed();
  }

  function paintConfidenceGate() {
    if (window.__suiteConfidencePainting) return;
    window.__suiteConfidencePainting = true;
    try {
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
        const missing = uncheckedConfidenceLabels();
        let hint = host.querySelector(".suite-confidence-gate-missing");
        if (!ready) {
          if (!hint) {
            hint = document.createElement("p");
            hint.className = "suite-confidence-gate-missing";
            const gate = host.querySelector(".suite-confidence-gate");
            if (gate) gate.appendChild(hint);
          }
          const nextHint = missing.length
            ? `Approve stays off until you tick: ${missing.join(", ")}.`
            : "Tick every confirmation box before Approve & save.";
          if (hint.textContent !== nextHint) hint.textContent = nextHint;
        } else if (hint) {
          hint.remove();
        }
        host.querySelectorAll("#scan-confirm-apply, #scan-confirm-yes, [data-enh-await-save]").forEach((btn) => {
          if (btn.disabled !== !ready) btn.disabled = !ready;
          btn.dataset.suiteConfidenceGated = "1";
          btn.title = ready ? "" : "Confirm the flagged total, GST and vendor before saving.";
        });
      });
    } finally {
      window.__suiteConfidencePainting = false;
    }
  }

  function pendingAwaitingReceipt(modal) {
    const current = suiteState();
    const records = (current && current.records) || {};
    const receipts = records.receipts || [];
    const named = modal && modal.querySelector("strong");
    const filename = named ? String(named.textContent || "").trim() : "";
    return (
      receipts.find((row) => row && row.awaitingConfirm && filename && row.filename === filename) ||
      receipts.find((row) => row && row.awaitingConfirm) ||
      null
    );
  }

  function hydrateAwaitingScan(modal) {
    const receipt = pendingAwaitingReceipt(modal);
    if (!receipt) return;
    const ocr = receipt.ocrResult || {};
    window.__suiteLastScan = {
      ...(window.__suiteLastScan || {}),
      gstSupplierBadge: ocr.gstSupplierBadge || (window.__suiteLastScan && window.__suiteLastScan.gstSupplierBadge) || null,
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
      gstRegistrationUnknown: ocr.gstRegistered === true ? false : ocr.gstRegistrationUnknown === true || ocr.gstRegistered == null,
      abr: ocr.abr || null,
      receiptId: receipt.id || "",
      creditNote: ocr.creditNote === true || ocr.documentKind === "credit_note" || Number(ocr.amount) < 0,
      blankScan: ocr.blankScan === true,
      categoryUnread: ocr.categoryUnread === true || ocr.suggestedCategoryPlaceholder === true,
      suggestedCategoryPlaceholder: ocr.suggestedCategoryPlaceholder === true,
      paymentMethod: ocr.paymentMethod || "",
      receiptNumber: ocr.receiptNumber || "",
      documentKind: ocr.documentKind || "",
    };
    modal.dataset.receiptId = receipt.id || "";
  }

  function suiteCategoryLabel(id) {
    const wanted = String(id || "");
    try {
      const cats =
        (typeof globalThis.state !== "undefined" && globalThis.state.standards && globalThis.state.standards.categories) ||
        [];
      const found = cats.find((row) => row && row.id === wanted);
      if (found && found.label) return found.label;
      const special =
        (typeof globalThis.state !== "undefined" &&
          globalThis.state.standards &&
          globalThis.state.standards.specialClaimCategories) ||
        [];
      const car = special.find((row) => row && row.id === wanted);
      if (car && car.label) return car.label;
    } catch {
      /* fall through */
    }
    const fallback = {
      vehicle_car: "Car — cents per km or logbook (ATO D1)",
      fuel: "Fuel (work car — logbook / actual)",
      repairs_maintenance: "Repairs & servicing (work car)",
      tyres: "Tyres & wheel services (work car)",
      registration_insurance: "Registration & insurance (work portion)",
      parking_tolls: "Parking, tolls & road charges (work)",
      travel_general: "Work travel (flights, fares, taxis)",
      accommodation: "Work accommodation (hotel, motel)",
      meals: "Meals while travelling for work",
      meals_breakfast: "Travel meals – breakfast",
      meals_lunch: "Travel meals – lunch",
      meals_dinner: "Travel meals – dinner",
      overtime_meals: "Overtime meal",
      groceries_travel: "Groceries while travelling for work",
      incidentals: "Travel incidentals",
      clothing_uniform: "Compulsory / registered uniform",
      clothing_protective: "Protective clothing & occupation-specific dress",
      laundry: "Laundry (eligible work clothing)",
      training_education: "Self-education & training",
      trade_subscriptions: "Professional journals & subscriptions",
      tools_equipment: "Tools, equipment & computers",
      phone_internet: "Phone & internet (work portion)",
      union_fees: "Union, professional & association fees",
      licence_permit: "Occupation licence / registration (not a standard driver licence)",
      compulsory_assessment: "Compulsory work medicals / police checks",
      office_admin: "Stationery, printing & office supplies",
      business_supplies: "Work consumables & supplies",
      first_aid: "First aid & workplace medical supplies",
      income_protection: "Income protection insurance",
      other_work: "Other work-related expense",
      home_office_hours: "Home office – revised fixed rate (hours)",
      home_office_actual: "Home office – actual running costs",
      donations_dgr: "Gifts & donations (DGR)",
      tax_affairs: "Cost of managing tax affairs",
      advertising: "Advertising & marketing",
      contractor_payments: "Contractors & subcontractors",
      stock_cogs: "Purchases / cost of sales",
      insurance_business: "Business insurance",
      bank_fees: "Bank fees & merchant charges",
      professional_fees: "Accounting, legal & professional fees",
      rent_occupancy: "Business rent / exclusive occupancy",
      utilities_business: "Business utilities (power, water, internet)",
      super_personal: "Personal super contributions (deductible)",
      cleaning_supplies: "Cleaning & workplace supplies",
    };
    if (fallback[wanted]) return fallback[wanted];
    try {
      if (typeof globalThis.categoryLabel === "function") {
        const named = globalThis.categoryLabel(wanted);
        if (named && named !== wanted && named.indexOf("_") < 0) return named;
      }
    } catch {
      /* fall through */
    }
    return fallback[wanted] || wanted.replace(/_/g, " ");
  }

  function enhanceAwaitingModal(modal) {
    if (!modal || modal.dataset.suiteAwaitEnhanced === "1") {
      const select = modal && modal.querySelector("#enh-await-category");
      if (select) {
        Array.from(select.options).forEach((opt) => {
          const label = suiteCategoryLabel(opt.value);
          if (label && opt.textContent !== label) opt.textContent = label;
        });
      }
      return;
    }
    const scan = window.__suiteLastScan || {};
    const receipt = pendingAwaitingReceipt(modal);
    const ocr = (receipt && receipt.ocrResult) || {};
    if (!modal.querySelector("#enh-await-abn") && modal.querySelector("#enh-await-entity") && !modal.querySelector("#enh-await-type")) {
      const abn = scan.vendorAbn || ocr.vendorAbn || ocr.supplierAbn || "";
      const label = document.createElement("label");
      label.innerHTML = `ABN<input type="text" id="enh-await-abn" value="${String(abn).replace(/"/g, "&quot;")}" placeholder="12 345 678 901" />`;
      const vendorLabel = modal.querySelector("#enh-await-entity") && modal.querySelector("#enh-await-entity").closest("label");
      if (vendorLabel) vendorLabel.insertAdjacentElement("afterend", label);
    }
    const grid = modal.querySelector(".scan-confirm-form") || modal.querySelector(".form-grid");
    if (grid && !modal.querySelector("#enh-await-pay") && !modal.querySelector("#enh-await-type")) {
      const extra = document.createElement("div");
      extra.className = "suite-await-extra";
      extra.innerHTML = `
        <label>Payment<input type="text" id="enh-await-pay" value="${escapeHtml(ocr.paymentMethod || scan.paymentMethod || "")}" placeholder="Visa / EFTPOS / cash" /></label>
        <label>Receipt no.<input type="text" id="enh-await-receipt" value="${escapeHtml(ocr.receiptNumber || scan.receiptNumber || "")}" /></label>
        <label>Document kind
          <select id="enh-await-kind">
            <option value="expense_receipt">Expense receipt</option>
            <option value="tax_invoice">Tax invoice</option>
            <option value="invoice">Invoice</option>
            <option value="credit_note">Credit note</option>
          </select>
        </label>
        <label class="checkbox span-2"><input type="checkbox" id="enh-await-gst-reg" ${
          ocr.gstRegistered || scan.gstRegistered ? "checked" : ""
        } /> GST registered</label>`;
      grid.appendChild(extra);
      const kind = modal.querySelector("#enh-await-kind");
      if (kind) kind.value = ocr.documentKind || scan.documentKind || "expense_receipt";
    }
    const select = modal.querySelector("#enh-await-category");
    if (select) {
      const current = select.value;
      const special =
        (typeof globalThis.state !== "undefined" &&
          globalThis.state.standards &&
          globalThis.state.standards.specialClaimCategories) ||
        [];
      special.forEach((row) => {
        if (!row || !row.id) return;
        if (![...select.options].some((opt) => opt.value === row.id)) {
          const opt = document.createElement("option");
          opt.value = row.id;
          opt.textContent = row.label || suiteCategoryLabel(row.id);
          select.appendChild(opt);
        }
      });
      if (current) select.value = current;
      Array.from(select.options).forEach((opt) => {
        const label = suiteCategoryLabel(opt.value);
        if (label) opt.textContent = label;
      });
    }
    modal.dataset.suiteAwaitEnhanced = "1";
  }

  function watchConfidenceGate() {
    ["scan-result", "income-scan-result"].forEach((id) => {
      const box = byId(id);
      if (!box || box.dataset.suiteConfidenceWatch === "1") return;
      box.dataset.suiteConfidenceWatch = "1";
      new MutationObserver(() => {
        if (window.__suiteConfidencePainting) return;
        paintConfidenceGate();
      }).observe(box, {
        childList: true,
        subtree: true,
      });
    });
    if (document.body.dataset.suiteConfidenceBodyWatch === "1") return;
    document.body.dataset.suiteConfidenceBodyWatch = "1";
    new MutationObserver(() => {
      if (window.__suiteAwaitingPainting) return;
      const modal = byId("enh-awaiting-modal");
      if (!modal) return;
      window.__suiteAwaitingPainting = true;
      try {
        hydrateAwaitingScan(modal);
        enhanceAwaitingModal(modal);
        paintBlankScanBanner();
        if (!window.__suiteLastScan || !window.__suiteLastScan.receiptId) {
          const pending = pendingAwaitingReceipt(modal);
          if (pending && pending.id) {
            void fetch(`${suiteApiRoot()}/receipts/${encodeURIComponent(pending.id)}`, { credentials: "same-origin" })
              .then((res) => res.json())
              .then((data) => {
                const ocr = (data && data.ocrResult) || {};
                window.__suiteLastScan = {
                  ...(window.__suiteLastScan || {}),
                  lowConfidence: ocr.lowConfidence === true,
                  confidence: ocr.confidence || "",
                  amount: ocr.amount,
                  gstAmount: ocr.gstAmount ?? ocr.gst ?? null,
                  vendor: ocr.vendor || ocr.entity || "",
                  vendorAbn: ocr.vendorAbn || "",
                  amountNeedsCheck: ocr.amountNeedsCheck === true,
                  gstUnsure: ocr.gstUnsure === true,
                  vendorNeedsInput: ocr.vendorNeedsInput === true,
                  fieldConfidence: ocr.fieldConfidence || null,
                  receiptId: pending.id,
                };
                paintConfidenceGate();
              })
              .catch(() => {});
          }
        }
        paintConfidenceGate();
      } finally {
        window.__suiteAwaitingPainting = false;
      }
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
        const missing = uncheckedConfidenceLabels();
        if (window.toast) {
          window.toast(
            missing.length
              ? `Tick ${missing.join(", ")} before Approve & save.`
              : "Confirm the flagged total, GST and vendor before Approve & save."
          );
        }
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
            const payField = byId("enh-await-pay") || byId("scan-confirm-pay");
            const receiptField = byId("enh-await-receipt") || byId("scan-confirm-receipt");
            const kindField = byId("enh-await-kind") || byId("scan-confirm-kind");
            const gstRegField = byId("enh-await-gst-reg") || byId("scan-confirm-gst-reg");
            if (payField && payField.value) payload.paymentMethod = payField.value;
            if (receiptField && receiptField.value) payload.receiptNumber = receiptField.value;
            if (kindField && kindField.value) payload.documentKind = kindField.value;
            const vendorField = byId("scan-confirm-vendor") || byId("enh-await-entity");
            if (vendorField && String(vendorField.value || "").trim()) payload.vendor = String(vendorField.value).trim();
            if (gstRegField) {
              if ((scan.gstRegistrationUnknown || scan.gstRegistered == null) && !gstRegField.checked) {
                delete payload.gstRegistered;
              } else {
                payload.gstRegistered = Boolean(gstRegField.checked);
              }
            }
            if (scan.gstRegistrationUnknown || scan.gstRegistered == null) {
              payload.gstRegistrationUnknown = true;
              if (payload.gstAmount === 0 && (scan.gstUnknown || scan.gstAmount == null)) {
                payload.gstAmount = null;
              }
            } else if (
              scan.gstRegistered === false ||
              (scan.abr && scan.abr.gstRegistered === false) ||
              (scan.gstSupplierBadge && scan.gstSupplierBadge.status === "not_registered")
            ) {
              payload.supplierGstRegistered = false;
            }
            if (scan.mixedGstSplit) payload.mixedGstSplit = scan.mixedGstSplit;
            const privateBoxes = document.querySelectorAll("[data-suite-private-line]:checked");
            if (privateBoxes.length) {
              payload.privateLineItems = Array.from(privateBoxes).map((box) => box.getAttribute("data-suite-private-line"));
            }
            if (paidPlan() && scanNeedsConfidenceReview(scan)) {
              const edited =
                (payload.amount != null && scan.amount != null && Math.abs(Number(payload.amount) - Number(scan.amount)) > 0.009) ||
                (payload.gstAmount != null && scan.gstAmount != null && Math.abs(Number(payload.gstAmount) - Number(scan.gstAmount)) > 0.009) ||
                (payload.vendor && scan.vendor && String(payload.vendor).trim().toLowerCase() !== String(scan.vendor).trim().toLowerCase());
              payload.confidenceVerified = confidenceGateSatisfied() || Boolean(edited);
              payload.confidenceVerifiedFields = flaggedConfidenceFields(scan);
              payload.scanConfidence = "low";
              payload.lowConfidence = true;
            }
            nextInit.body = JSON.stringify(payload);
            const saved = await orig.call(this, input, nextInit);
            if (saved && saved.ok) {
              window.setTimeout(() => {
                void refreshSuiteAlerts();
                void refreshSuiteLedgerSurfaces();
              }, 0);
            }
            return saved;
          }
        }
      } catch {
        /* fall through to the original fetch */
      }
      const res = await orig.apply(this, arguments);
      try {
        const url = typeof input === "string" ? input : input && input.url;
        const method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
        if (method === "POST" && url && /\/receipts\/[^/]+\/confirm/.test(String(url).split("?")[0]) && res && res.ok) {
          window.setTimeout(() => {
            void refreshSuiteAlerts();
            void refreshSuiteLedgerSurfaces();
          }, 0);
        }
      } catch {
        /* confirm refresh is best-effort */
      }
      return res;
    };
  }

  function formatAbn(raw) {
    const digits = String(raw || "").replace(/\D/g, "");
    if (digits.length !== 11) return String(raw || "").trim();
    return `${digits.slice(0, 2)} ${digits.slice(2, 5)} ${digits.slice(5, 8)} ${digits.slice(8)}`;
  }

  function entryAbn(entry) {
    if (!entry) return "";
    const direct = entry.vendorAbn || entry.supplierAbn || entry.abn || "";
    if (direct) return formatAbn(direct);
    const current = suiteState();
    const receipts = (current && current.records && current.records.receipts) || [];
    const receipt = receipts.find((row) => row && (row.id === entry.receiptId || row.linkedExpenseId === entry.id || row.linkedIncomeId === entry.id));
    const ocr = (receipt && receipt.ocrResult) || {};
    return formatAbn(ocr.vendorAbn || ocr.supplierAbn || ocr.abn || "");
  }

  function incomeTypeDisplay(id) {
    try {
      const types =
        (typeof globalThis.state !== "undefined" && globalThis.state.standards && globalThis.state.standards.incomeTypes) ||
        [];
      const found = types.find((row) => (row && row.id ? row.id : row) === id);
      if (found && found.label) return found.label;
    } catch {
      /* fall through */
    }
    if (id === "business_income") return "Business sales / fees";
    return String(id || "").replace(/_/g, " ");
  }

  function paintOptimisticReceiptStatus(entry) {
    const current = suiteState();
    if (!current || !current.records) return;
    const receipts = current.records.receipts || [];
    const mark = (row) => {
      if (!row || !row.receiptId) return;
      const receipt = receipts.find((item) => item && String(item.id) === String(row.receiptId));
      if (receipt && (receipt.hasImage || receipt.imagePath || receipt.fileAvailable) && !row.noReceipt) {
        receipt.hasImage = true;
        receipt.awaitingConfirm = false;
      } else if (!receipt && row.receiptId && !row.noReceipt) {
        current.records.receipts = current.records.receipts || [];
        current.records.receipts.push({ id: row.receiptId, hasImage: true, fileAvailable: true });
      }
    };
    if (entry) mark(entry);
    (current.records.expenses || []).forEach(mark);
    (current.records.income || []).forEach(mark);
    document.querySelectorAll("#expense-list tbody tr[data-expense-id], #income-list tbody tr[data-income-id]").forEach((tr) => {
      const expenseId = tr.getAttribute("data-expense-id");
      const incomeId = tr.getAttribute("data-income-id");
      const list = expenseId
        ? (current.records.expenses || [])
        : (current.records.income || []);
      const id = expenseId || incomeId;
      const row = list.find((item) => item && String(item.id) === String(id));
      if (!row || !row.receiptId) return;
      const receipt = receipts.find((item) => item && String(item.id) === String(row.receiptId));
      if (row.noReceipt) return;
      const receiptMissing = !receipt;
      const hasPhoto = Boolean(
        row.receiptId &&
          (receiptMissing || receipt.hasImage || receipt.imagePath || receipt.fileAvailable)
      );
      if (!hasPhoto) return;
      const actions = tr.querySelector(".row-actions");
      if (!actions) return;
      const attach = actions.querySelector("[data-attach-expense], [data-attach-income]");
      const photo = actions.querySelector("[data-view-receipt]");
      if (!attach && photo) return;
      actions.querySelectorAll("[data-attach-expense], [data-attach-income]").forEach((btn) => btn.remove());
      if (!actions.querySelector("[data-view-receipt]")) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn secondary small";
        btn.textContent = "Photo";
        btn.setAttribute("data-view-receipt", row.receiptId);
        const edit = actions.querySelector("[data-edit-expense], [data-edit-income]");
        if (edit) actions.insertBefore(btn, edit);
        else actions.insertBefore(btn, actions.firstChild);
      }
    });
  }

  function ledgerCell(tr, headerMatch) {
    const table = tr && tr.closest("table");
    if (!table) return null;
    const headers = Array.from(table.querySelectorAll("thead th"));
    const index = headers.findIndex((th) => headerMatch.test(String(th.textContent || "").trim()));
    if (index < 0) return null;
    return tr.children[index] || null;
  }

  function paintSuiteLedgerChrome() {
    const nested = window.__suiteChromePainting === true;
    if (!nested) window.__suiteChromePainting = true;
    try {
      const current = suiteState();
      if (!current || !current.records) return;
      document.querySelectorAll("#expense-list tbody tr[data-expense-id]").forEach((tr) => {
        const id = tr.getAttribute("data-expense-id");
        const entry = (current.records.expenses || []).find((row) => row && String(row.id) === String(id));
        const abn = entryAbn(entry);
        const cell = ledgerCell(tr, /vendor/i) || tr.querySelector("td:nth-child(4)");
        if (!cell || !abn) return;
        if (cell.querySelector(".suite-ledger-abn")) return;
        const tag = document.createElement("span");
        tag.className = "suite-ledger-abn muted small";
        tag.textContent = ` · ABN ${abn}`;
        cell.appendChild(tag);
      });
      document.querySelectorAll("#income-list tbody tr[data-income-id]").forEach((tr) => {
        const id = tr.getAttribute("data-income-id");
        const entry = (current.records.income || []).find((row) => row && String(row.id) === String(id));
        if (!entry) return;
        const typeCell = ledgerCell(tr, /^type$/i);
        const label = incomeTypeDisplay(entry.type);
        if (typeCell && typeCell.textContent !== label) typeCell.textContent = label;
        const abn = entryAbn(entry);
        const summary = tr.querySelector(".income-mini-summary") || ledgerCell(tr, /summary/i);
        if (summary && abn && !summary.querySelector(".suite-ledger-abn")) {
          const tag = document.createElement("div");
          tag.className = "suite-ledger-abn muted small";
          tag.textContent = `ABN ${abn}`;
          summary.appendChild(tag);
        }
      });
    } finally {
      if (!nested) window.__suiteChromePainting = false;
    }
  }

  function restoreGstFreeBreakdownRows() {
    const scan = window.__suiteLastScan || {};
    const host = byId("enh-panel") || byId("scan-result");
    const table = host && host.querySelector(".enh-breakdown tbody");
    if (!table) return;
    const existing = Array.from(table.querySelectorAll("tr")).map((tr) =>
      String((tr.children[0] && tr.children[0].textContent) || "")
        .trim()
        .toLowerCase()
    );
    const items = Array.isArray(scan.lineItems) ? scan.lineItems : [];
    const restored = new Set(
      Array.from(table.querySelectorAll("tr.suite-gst-free-line")).map((tr) =>
        String((tr.children[0] && tr.children[0].textContent) || "")
          .replace(/\s*GST-free\s*$/i, "")
          .trim()
          .toLowerCase()
      )
    );
    items.forEach((item) => {
      const label = String((item && (item.description || item.label)) || "").trim();
      const amount = Number(item && item.amount);
      if (!label || !Number.isFinite(amount) || amount === 0) return;
      const gstFree =
        item.gstFree === true ||
        item.gstAmount === 0 ||
        /\bgst[\s-]*free\b|\*\s*$/i.test(label);
      if (!gstFree) return;
      if (restored.has(label.toLowerCase())) return;
      if (existing.some((row) => row.includes(label.toLowerCase()))) return;
      restored.add(label.toLowerCase());
      const tr = document.createElement("tr");
      tr.className = "suite-gst-free-line";
      tr.innerHTML = `<td>${label.replace(/</g, "&lt;")} <span class="enh-badge">GST-free</span></td><td class="enh-amt">$${amount.toFixed(2)}</td>`;
      const gstRow = Array.from(table.querySelectorAll("tr")).find((row) =>
        /^gst$/i.test(String((row.children[0] && row.children[0].textContent) || "").trim())
      );
      if (gstRow) table.insertBefore(tr, gstRow);
      else table.appendChild(tr);
    });
  }

  function lineSumFromScan(scan) {
    const items = (scan && scan.lineItems) || [];
    return items.reduce((sum, item) => sum + Math.abs(Number(item && item.amount) || 0), 0);
  }

  function paintLineGstReconciler() {
    if (!paidPlan()) return;
    const scan = window.__suiteLastScan || {};
    const box = byId("scan-result");
    if (!box || !box.querySelector(".scan-confirm")) return;
    const total = Number((byId("scan-confirm-amount") && byId("scan-confirm-amount").value) || scan.amount || 0);
    const sum = Math.round(lineSumFromScan(scan) * 100) / 100;
    const gstFree = (scan.lineItems || []).filter(
      (item) => item && (item.gstFree || item.gstAmount === 0 || /\bgst[\s-]*free\b|\*\s*$/i.test(item.description || item.label || ""))
    );
    const mismatch = scan.lineItems && scan.lineItems.length >= 2 && total > 0 && Math.abs(sum - total) > 0.05;
    const missingFree = gstFree.length && !(box.querySelectorAll(".suite-gst-free-line").length >= gstFree.length);
    let card = box.querySelector(".suite-line-gst-reconciler");
    if (!mismatch && !missingFree && !(scan.lineGstReconcile && scan.lineGstReconcile.flags)) {
      if (card) card.remove();
      return;
    }
    if (!card) {
      card = document.createElement("div");
      card.className = "suite-line-gst-reconciler";
      const panel = box.querySelector("#enh-panel") || box.querySelector(".scan-confirm");
      if (panel) panel.insertAdjacentElement("afterend", card);
      else box.appendChild(card);
    }
    const bits = [];
    if (mismatch) bits.push(`Line items sum to $${sum.toFixed(2)} but the total is $${Number(total).toFixed(2)}.`);
    if (missingFree) bits.push("GST-free items were missing from Breakdown by type and have been restored.");
    if (scan.lineGstReconcile && scan.lineGstReconcile.detail) bits.push(scan.lineGstReconcile.detail);
    const html = `<p class="suite-line-gst-reconciler-title">Line-Item &amp; GST-Split Reconciler</p>
      <p>${bits.join(" ") || "Check the line items against the receipt total and GST split."}</p>
      <p class="muted small">Pro checks mixed-GST shop dockets and phone or internet bills before EOFY export. Confirm the split against the receipt.</p>`;
    const sig = `${mismatch ? 1 : 0}|${missingFree ? 1 : 0}|${sum}|${total}|${bits.join(" ")}`;
    if (card.dataset.suiteGstSig !== sig) {
      card.dataset.suiteGstSig = sig;
      card.innerHTML = html;
    }
  }

  function wrapSuiteApproveRetry() {
    const orig = globalThis.finalizeScannedTotals;
    if (typeof orig !== "function" || orig.__suiteApproveRetry) return;
    async function wrapped(opts) {
      const before = pendingScan();
      await orig.apply(this, arguments);
      const confirmed = !opts || opts.confirmed !== false;
      const after = pendingScan();
      if (!confirmed || !before || !after || String(after.receiptId) !== String(before.receiptId)) return;
      await new Promise((resolve) => window.setTimeout(resolve, 180));
      const still = pendingScan();
      if (!still || String(still.receiptId) !== String(before.receiptId)) return;
      const box = byId(before.purpose === "income" ? "income-scan-result" : "scan-result");
      const showSaveError = (message) => {
        if (!box) return;
        let note = box.querySelector(".saving-error");
        if (!note) {
          note = document.createElement("p");
          note.className = "muted saving-error";
          box.appendChild(note);
        }
        note.textContent = message || "Approve did not save. Check the date, vendor, total and GST, then try again.";
      };
      try {
        await orig.apply(this, arguments);
      } catch (err) {
        showSaveError((err && err.message) || "");
        return;
      }
      const leftover = pendingScan();
      if (leftover && String(leftover.receiptId) === String(before.receiptId)) {
        showSaveError("Approve did not save. Enter the date and vendor on the card, then try again.");
      }
    }
    wrapped.__suiteApproveRetry = true;
    globalThis.finalizeScannedTotals = wrapped;
  }

  function wireInstantAssetSorter() {
    const report = byId("view-report");
    if (!report || byId("suite-instant-asset-panel")) return;
    const panel = document.createElement("div");
    panel.className = "panel";
    panel.id = "suite-instant-asset-panel";
    panel.innerHTML = `<div class="panel-header">
        <h2>Instant Asset Sorter</h2>
        <span class="muted">Pro+</span>
      </div>
      <p class="muted">Before BAS or EOFY, each purchase line is marked expense now or depreciate, with the reason: per-item $300 threshold, instant asset write-off, or decline in value. The depreciation explainer shows method, effective life, start date, days held, this year's deduction and closing value, plus instant write-off versus decline in value. One tap overrides a line.</p>
      <div class="form-actions">
        <button type="button" class="btn primary" id="suite-instant-asset-run">Sort assets</button>
      </div>
      <div id="suite-instant-asset-result" class="eofy-confidence-result muted" aria-live="polite"></div>`;
    const bas = byId("bas-pack-result");
    if (bas && bas.parentNode) bas.parentNode.insertAdjacentElement("afterend", panel);
    else report.appendChild(panel);
    const runBtn = byId("suite-instant-asset-run");
    const result = byId("suite-instant-asset-result");
    const render = (data) => {
      if (!result) return;
      const rows = data.findings || [];
      if (!rows.length) {
        result.innerHTML = "<p>No purchases in this financial year to sort.</p>";
        return;
      }
      result.classList.remove("muted");
      result.innerHTML = rows
        .map((finding) => {
          const lines = (finding.lines || [])
            .map((line) => {
              const next = line.treatment === "depreciate" ? "expense_now" : "depreciate";
              const nextLabel = next === "depreciate" ? "Depreciate instead" : "Expense now instead";
              return `<div class="eofy-confidence-item">
                <div>
                  <strong>${escapeHtml(line.description)}</strong>
                  <p>${escapeHtml(line.treatmentLabel)} · $${Number(line.amount).toFixed(2)}</p>
                  <p class="muted small">${escapeHtml(line.reasonLabel)}</p>
                  <p class="muted small">${escapeHtml(line.methodLabel || "")} · life ${escapeHtml(String(line.effectiveLifeYears || ""))} years · start ${escapeHtml(line.startDate || "")} · ${escapeHtml(String(line.daysHeld || ""))} days held · this year $${Number(line.thisYearDeduction || 0).toFixed(2)} · closing $${Number(line.closingValue || 0).toFixed(2)}</p>
                  <p class="muted small">Instant write-off $${Number((line.comparison && line.comparison.instantWriteOff) || 0).toFixed(2)} vs decline in value $${Number((line.comparison && line.comparison.declineInValue) || 0).toFixed(2)}</p>
                </div>
                <button type="button" class="btn secondary small" data-asset-override="${escapeHtml(finding.id)}" data-asset-key="${escapeHtml(line.key)}" data-asset-index="${line.index}" data-asset-treatment="${next}">${nextLabel}</button>
              </div>`;
            })
            .join("");
          const yearDeduction = finding.thisYearDeduction != null ? ` · this year $${Number(finding.thisYearDeduction).toFixed(2)}` : "";
          return `<section class="suite-instant-asset-finding"><h3>${escapeHtml(finding.vendor || "Purchase")} · ${escapeHtml(finding.date || "")}${yearDeduction}</h3>${lines}</section>`;
        })
        .join("");
    };
    runBtn?.addEventListener("click", async () => {
      if (!plusPlan()) {
        if (result) result.innerHTML = `<p class="eofy-confidence-locked">Instant Asset Sorter is included with Pro+.</p>`;
        if (window.toast) window.toast("Instant Asset Sorter is included with Pro+.");
        return;
      }
      runBtn.disabled = true;
      if (result) result.textContent = "Sorting purchase lines…";
      try {
        const fy =
          (typeof globalThis.state !== "undefined" &&
            globalThis.state.records &&
            globalThis.state.records.profile &&
            globalThis.state.records.profile.financialYear) ||
          "";
        const qs = fy ? `?financialYear=${encodeURIComponent(fy)}` : "";
        const res = await fetch(`${suiteApiRoot()}/instant-asset-sort${qs}`, { credentials: "same-origin" });
        const data = await res.json().catch(() => ({}));
        if (res.status === 402) {
          if (result) result.innerHTML = `<p class="eofy-confidence-locked">${escapeHtml(data.error || "Upgrade to Pro+ to sort assets.")}</p>`;
          return;
        }
        if (!res.ok) throw new Error(data.error || "Could not sort assets.");
        render(data);
      } catch (err) {
        if (result) result.textContent = err.message || "Could not sort assets.";
      } finally {
        runBtn.disabled = false;
      }
    });
    panel.addEventListener("click", async (event) => {
      const btn = event.target.closest("[data-asset-override]");
      if (!btn) return;
      btn.disabled = true;
      try {
        const res = await fetch(`${suiteApiRoot()}/instant-asset-sort/${encodeURIComponent(btn.getAttribute("data-asset-override"))}`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            key: btn.getAttribute("data-asset-key"),
            index: Number(btn.getAttribute("data-asset-index")),
            treatment: btn.getAttribute("data-asset-treatment"),
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Could not override that line.");
        runBtn?.click();
      } catch (err) {
        btn.disabled = false;
        if (window.toast) window.toast(err.message || "Could not override that line.");
      }
    });
  }

  function wireLineGstReconcilePanel() {
    const report = byId("view-report");
    if (!report || byId("suite-line-gst-panel")) return;
    const panel = document.createElement("div");
    panel.className = "panel";
    panel.id = "suite-line-gst-panel";
    panel.innerHTML = `<div class="panel-header">
        <h2>Line-Item &amp; GST-Split Reconciler</h2>
        <span class="muted">Pro</span>
      </div>
      <p class="muted">Flags mixed-GST or fuel receipts whose line items do not sum to the stored total, or whose GST-free items dropped out of the breakdown. Confirm each split before EOFY export.</p>
      <div class="form-actions">
        <button type="button" class="btn primary" id="suite-line-gst-run">Run reconciler</button>
      </div>
      <div id="suite-line-gst-result" class="eofy-confidence-result muted" aria-live="polite"></div>`;
    const eofy = byId("eofy-confidence-panel");
    if (eofy && eofy.parentNode) eofy.insertAdjacentElement("afterend", panel);
    else report.appendChild(panel);
    const runBtn = byId("suite-line-gst-run");
    const result = byId("suite-line-gst-result");
    runBtn?.addEventListener("click", async () => {
      if (!paidPlan()) {
        if (result) result.innerHTML = `<p class="eofy-confidence-locked">Line-Item &amp; GST-Split Reconciler is included with Pro and Pro+.</p>`;
        return;
      }
      runBtn.disabled = true;
      if (result) result.textContent = "Checking mixed-GST and fuel receipts…";
      try {
        const fy =
          (typeof globalThis.state !== "undefined" &&
            globalThis.state.records &&
            globalThis.state.records.profile &&
            globalThis.state.records.profile.financialYear) ||
          "";
        const qs = fy ? `?financialYear=${encodeURIComponent(fy)}` : "";
        const res = await fetch(`${suiteApiRoot()}/line-gst-reconcile${qs}`, { credentials: "same-origin" });
        const data = await res.json().catch(() => ({}));
        if (res.status === 402) {
          if (result) result.innerHTML = `<p class="eofy-confidence-locked">${escapeHtml(data.error || "Upgrade to Pro to run the reconciler.")}</p>`;
          return;
        }
        if (!res.ok) throw new Error(data.error || "Could not run the reconciler.");
        const rows = data.findings || [];
        if (!result) return;
        result.classList.remove("muted");
        if (!rows.length) {
          result.innerHTML = `<p>No mixed-GST or fuel line-item mismatches on this FY ledger.</p>`;
          return;
        }
        result.innerHTML = rows
          .map(
            (row) => `<div class="eofy-confidence-item">
              <div>
                <strong>${escapeHtml(row.title)}</strong>
                <p>${escapeHtml(row.detail)}</p>
              </div>
              <button type="button" class="btn secondary small" data-suite-gst-confirm="${escapeHtml(row.entryId)}">Confirm split</button>
            </div>`
          )
          .join("");
        result.querySelectorAll("[data-suite-gst-confirm]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const id = btn.getAttribute("data-suite-gst-confirm");
            btn.disabled = true;
            try {
              const save = await fetch(`${suiteApiRoot()}/line-gst-reconcile/${encodeURIComponent(id)}/confirm`, {
                method: "POST",
                credentials: "same-origin",
                headers: { "Content-Type": "application/json" },
                body: "{}",
              });
              const saved = await save.json().catch(() => ({}));
              if (!save.ok) throw new Error(saved.error || "Could not confirm the split.");
              btn.textContent = "Confirmed";
              if (window.toast) window.toast("GST split confirmed for EOFY export.");
            } catch (err) {
              btn.disabled = false;
              if (window.toast) window.toast(err.message || "Could not confirm the split.");
            }
          });
        });
      } catch (err) {
        if (result) result.textContent = err.message || "Reconciler failed.";
      } finally {
        runBtn.disabled = false;
      }
    });

    const guardExport = (id) => {
      const btn = byId(id);
      if (!btn || btn.dataset.suiteGstExportGuard === "1") return;
      btn.dataset.suiteGstExportGuard = "1";
      btn.addEventListener(
        "click",
        async (event) => {
          if (!paidPlan()) return;
          try {
            const res = await fetch(`${suiteApiRoot()}/line-gst-reconcile`, { credentials: "same-origin" });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data.findings && data.findings.length) {
              event.preventDefault();
              event.stopImmediatePropagation();
              if (window.toast) {
                window.toast("Confirm the Line-Item & GST-Split Reconciler items before EOFY export.");
              }
              byId("suite-line-gst-run")?.click();
              panel.scrollIntoView({ block: "center", behavior: "smooth" });
            }
          } catch {
            /* export can continue if the check is offline */
          }
        },
        true
      );
    };
    guardExport("download-report-pdf");
    guardExport("export-report");
  }

  async function repairIncomePdfPreview() {
    if (window.__suitePdfRepairing) return;
    window.__suitePdfRepairing = true;
    try {
      await repairIncomePdfPreviewNow();
    } finally {
      window.__suitePdfRepairing = false;
    }
  }

  async function repairIncomePdfPreviewNow() {
    const preview = byId("income-preview");
    const gallery = byId("income-gallery");
    const ids = [];
    if (preview) {
      const img = preview.querySelector("img");
      const src = img && img.getAttribute("src");
      if (src && /\/receipts\/[^/]+\/file/.test(src) && !/^data:image\//i.test(src)) {
        const match = src.match(/\/receipts\/([^/?#]+)/);
        if (match) ids.push({ id: decodeURIComponent(match[1]), img });
      }
    }
    if (gallery) {
      gallery.querySelectorAll("[data-receipt-thumb], img[data-receipt-thumb]").forEach((img) => {
        const id = img.getAttribute("data-receipt-thumb");
        if (id) ids.push({ id, img });
      });
    }
    for (const row of ids) {
      try {
        const res = await fetch(`${suiteApiRoot()}/receipts/${encodeURIComponent(row.id)}/image`, {
          credentials: "same-origin",
        });
        if (res.status === 404) {
          const file = await fetch(`${suiteApiRoot()}/receipts/${encodeURIComponent(row.id)}/file`, {
            credentials: "same-origin",
          });
          if (!file.ok) continue;
        }
        if (!res.ok) continue;
        const data = await res.json().catch(() => ({}));
        if (data && data.dataUrl && /^data:image\//i.test(String(data.dataUrl)) && row.img) {
          row.img.src = data.dataUrl;
        }
      } catch {
        /* preview can retry on the next gallery paint */
      }
    }
  }

  function watchSuiteLedgerChrome() {
    ["expense-list", "income-list", "scan-result"].forEach((id) => {
      const el = byId(id);
      if (!el || el.dataset.suiteChromeWatch === "1") return;
      el.dataset.suiteChromeWatch = "1";
      new MutationObserver(() => {
        if (window.__suiteChromePainting) return;
        window.__suiteChromePainting = true;
        try {
          paintOptimisticReceiptStatus();
          paintSuiteLedgerChrome();
          restoreGstFreeBreakdownRows();
          restoreMissingBreakdownLines();
          paintLineGstReconciler();
          paintMixedGstSplitter();
          paintUnknownGstFields();
          paintVendorApproveGate();
          paintBlankScanBanner();
          paintSuiteCreditNoteLines();
          void repairIncomePdfPreview();
        } finally {
          window.__suiteChromePainting = false;
        }
      }).observe(el, { childList: true, subtree: true });
    });
  }

  function moneyAud(n) {
    const v = Number(n);
    if (!Number.isFinite(v)) return "";
    return `${v < 0 ? "-" : ""}$${Math.abs(v).toFixed(2)}`;
  }

  function restoreMissingBreakdownLines() {
    const scan = window.__suiteLastScan || {};
    const host = byId("enh-panel") || byId("scan-result");
    const table = host && host.querySelector(".enh-breakdown tbody");
    if (!table) return;
    const existing = Array.from(table.querySelectorAll("tr")).map((tr) =>
      String((tr.children[0] && tr.children[0].textContent) || "")
        .trim()
        .toLowerCase()
    );
    (scan.lineItems || []).forEach((item) => {
      const label = String((item && (item.description || item.label)) || "").trim();
      const amount = Number(item && item.amount);
      if (!label || !Number.isFinite(amount) || amount === 0) return;
      if (/^(total|gst|subtotal|credit total)$/i.test(label)) return;
      if (existing.some((row) => row.includes(label.toLowerCase()))) return;
      const tr = document.createElement("tr");
      tr.innerHTML = `<td>${label.replace(/</g, "&lt;")}</td><td class="enh-amt">${moneyAud(amount)}</td>`;
      const gstRow = Array.from(table.querySelectorAll("tr")).find((row) =>
        /^gst$/i.test(String((row.children[0] && row.children[0].textContent) || "").trim())
      );
      if (gstRow) table.insertBefore(tr, gstRow);
      else table.appendChild(tr);
    });
  }

  function paintBlankScanBanner() {
    const scan = window.__suiteLastScan || {};
    const hosts = [byId("scan-result"), byId("enh-awaiting-modal")].filter(Boolean);
    hosts.forEach((box) => {
      const card = box.querySelector(".scan-confirm") || box.querySelector(".enh-dup-card") || box;
      if (!card) return;
      const vendorField = box.querySelector("#scan-confirm-vendor, #enh-await-entity");
      const amountField = box.querySelector("#scan-confirm-amount, #enh-await-amount");
      const vendor = String((vendorField && vendorField.value) || scan.vendor || "").trim();
      const amount = Number((amountField && amountField.value) || scan.amount);
      const blank = scan.blankScan || scan.categoryUnread || scan.suggestedCategoryPlaceholder || (!vendor && !(Math.abs(amount) > 0));
      let banner = box.querySelector(".suite-blank-scan");
      if (!blank) {
        if (banner) banner.remove();
        return;
      }
      if (!banner) {
        banner = document.createElement("p");
        banner.className = "suite-blank-scan banner";
        card.insertAdjacentElement("afterbegin", banner);
      }
      const next =
        "This photo could not be read clearly. Vendor, date, total and GST are blank until you type them from the receipt. Other work-related expense is only a placeholder, not a scanned category.";
      if (banner.textContent !== next) banner.textContent = next;
      const cat = box.querySelector("#scan-confirm-category, #enh-await-category");
      if (cat && (!scan.suggestedCategory || scan.categoryUnread || scan.suggestedCategoryPlaceholder || scan.blankScan)) {
        if (!cat.querySelector('option[value=""]')) {
          const opt = document.createElement("option");
          opt.value = "";
          opt.textContent = "Choose a category — scan did not read one";
          cat.insertBefore(opt, cat.firstChild);
        }
        if (!cat.dataset.suiteBlankCategory) {
          cat.value = "";
          cat.dataset.suiteBlankCategory = "1";
        }
      }
    });
  }

  function paintSuiteCreditNoteLines() {
    const scan = window.__suiteLastScan || {};
    const box = byId("scan-result");
    if (!box || !box.querySelector(".scan-confirm") || !scan.creditNote) return;
    const items = Array.isArray(scan.lineItems) ? scan.lineItems : [];
    const table = box.querySelector(".enh-breakdown tbody");
    if (table) {
      Array.from(table.querySelectorAll("tr")).forEach((tr) => {
        const label = String((tr.children[0] && tr.children[0].textContent) || "").trim();
        if (/^(credit total|total credit|total)$/i.test(label) && /credit total/i.test(label)) tr.remove();
        const amtCell = tr.querySelector(".enh-amt") || tr.children[1];
        if (!amtCell) return;
        const hit = items.find((item) => label.toLowerCase().includes(String(item.description || item.label || "").toLowerCase().slice(0, 10)));
        if (hit && Number(hit.amount) < 0) {
          const nextAmt = `-$${Math.abs(Number(hit.amount)).toFixed(2)}`;
          if (amtCell.textContent !== nextAmt) amtCell.textContent = nextAmt;
        }
      });
    }
    const list = box.querySelector(".detected-totals");
    if (list && items.length) {
      const html = items
        .slice(0, 8)
        .map((row) => {
          const amount = Number(row.amount);
          const shown = Number.isFinite(amount) ? `<strong>-$${Math.abs(amount).toFixed(2)}</strong>` : "";
          return `<li><span>${String(row.description || row.label || "Item").replace(/</g, "&lt;")}</span>${shown}</li>`;
        })
        .join("");
      if (list.innerHTML !== html) list.innerHTML = html;
    }
  }

  function paintUnknownGstFields() {
    const scan = window.__suiteLastScan || {};
    if (!scan.gstRegistrationUnknown && scan.gstRegistered != null && !scan.gstUnknown) return;
    const gstEl = byId("scan-confirm-gst") || byId("enh-await-gst");
    if (gstEl && (scan.gstUnknown || scan.gstAmount == null) && !gstEl.dataset.suiteGstUnknown) {
      if (gstEl.value === "0" || gstEl.value === "0.00") gstEl.value = "";
      gstEl.placeholder = "GST not read";
      gstEl.dataset.suiteGstUnknown = "1";
    }
    const reg = byId("scan-confirm-gst-reg") || byId("enh-await-gst-reg");
    if (reg && scan.gstRegistered === true) {
      reg.checked = true;
      reg.indeterminate = false;
      const note = reg.closest("label") && reg.closest("label").querySelector(".suite-gst-unknown");
      if (note) note.remove();
    } else if (reg && (scan.gstRegistrationUnknown || scan.gstRegistered == null)) {
      reg.checked = false;
      reg.indeterminate = true;
      const label = reg.closest("label");
      if (label && !label.querySelector(".suite-gst-unknown")) {
        const note = document.createElement("span");
        note.className = "suite-gst-unknown muted small";
        note.textContent = " GST registration unknown — check the receipt";
        note.dataset.suiteGstUnknownNote = "1";
        label.appendChild(note);
      }
    }
  }

  function currentApproveVendor() {
    const field =
      byId("scan-confirm-vendor") ||
      byId("enh-await-entity") ||
      document.querySelector("#manual-receipt-form [name='vendor']");
    if (field && String(field.value || "").trim()) return String(field.value).trim();
    const scan = window.__suiteLastScan || {};
    return String(scan.vendor || "").trim();
  }

  function paintVendorApproveGate() {
    const box = byId("scan-result");
    if (!box || !box.querySelector(".scan-confirm")) return;
    let vendorField = byId("scan-confirm-vendor");
    if (!vendorField) {
      const grid = box.querySelector(".scan-confirm-form");
      if (grid) {
        const label = document.createElement("label");
        const scanVendor =
          window.__suiteLastScan && !window.__suiteLastScan.blankScan ? window.__suiteLastScan.vendor || "" : "";
        label.innerHTML = `Vendor<input type="text" id="scan-confirm-vendor" value="${String(scanVendor).replace(
          /"/g,
          "&quot;"
        )}" placeholder="Shop or supplier" />`;
        grid.appendChild(label);
        vendorField = byId("scan-confirm-vendor");
        vendorField.addEventListener("input", () => paintVendorApproveGate());
      }
    }
    const missing = !currentApproveVendor();
    let hint = box.querySelector(".suite-vendor-missing");
    if (missing) {
      if (!hint) {
        hint = document.createElement("p");
        hint.className = "suite-vendor-missing banner";
        const host = box.querySelector(".scan-confirm") || box;
        host.insertAdjacentElement("afterbegin", hint);
      }
      const nextHint = "Vendor was not read. Enter the shop or supplier before Approve & save.";
      if (hint.textContent !== nextHint) hint.textContent = nextHint;
    } else if (hint) {
      hint.remove();
    }
    box.querySelectorAll("#scan-confirm-yes, #scan-confirm-apply").forEach((btn) => {
      if (btn.dataset.suiteConfidenceGated === "1" && btn.disabled) return;
      if (missing) {
        btn.disabled = true;
        btn.dataset.suiteVendorGated = "1";
        btn.title = "Enter the vendor before Approve & save.";
      } else if (btn.dataset.suiteVendorGated === "1") {
        btn.disabled = false;
        delete btn.dataset.suiteVendorGated;
        btn.title = "";
      }
    });
  }

  function paintMixedGstSplitter() {
    if (!paidPlan()) return;
    const scan = window.__suiteLastScan || {};
    const split = scan.mixedGstSplit;
    const box = byId("scan-result");
    if (!box || !box.querySelector(".scan-confirm") || !split || !split.mixed) return;
    let card = box.querySelector(".suite-mixed-gst-splitter");
    if (!card) {
      card = document.createElement("div");
      card.className = "suite-mixed-gst-splitter";
      const panel = box.querySelector("#enh-panel") || box.querySelector(".scan-confirm");
      if (panel) panel.insertAdjacentElement("afterend", card);
      else box.appendChild(card);
    }
    const rows = (split.lines || [])
      .map(
        (row) => `<label class="checkbox"><input type="checkbox" data-suite-private-line="${String(row.description || "")
          .replace(/"/g, "&quot;")}" ${row.private ? "checked" : ""} /> ${String(row.description || "Item").replace(
          /</g,
          "&lt;"
        )} · ${moneyAud(row.amount)} · ${row.gstFree ? "GST-free" : "Taxable"} — mark private</label>`
      )
      .join("");
    const html = `<p class="suite-mixed-gst-splitter-title">Mixed-GST Shop Splitter</p>
      <p>GST-free ${moneyAud(split.gstFreeAmount)} · Taxable ${moneyAud(split.taxableAmount)} · GST credit ${moneyAud(
        split.gstCredit
      )} · Business portion ${moneyAud(split.businessAmount)}</p>
      <div class="suite-mixed-gst-lines">${rows}</div>
      <p class="muted small">Pro splits mixed shop dockets. Private lines stay off the claim. Saving is never blocked.</p>`;
    if (card.dataset.suiteSplitSig !== html) {
      card.dataset.suiteSplitSig = html;
      card.innerHTML = html;
    }
  }

  function keepSuiteGalleryFilter() {
    try {
      const chosen = localStorage.getItem("haulage-gallery-week-expense");
      if (!chosen) localStorage.setItem("haulage-gallery-week-expense", "all");
      const select = byId("gallery-week-expense");
      const wanted = localStorage.getItem("haulage-gallery-week-expense") || "all";
      if (select && select.value !== wanted) {
        select.value = wanted;
        select.dispatchEvent(new Event("change"));
      }
    } catch {
      /* ignore */
    }
  }

  function showScanSurfaceMessage(message) {
    const box = byId("scan-result");
    if (!box) return;
    box.classList.remove("hidden");
    if (!box.querySelector(".scan-confirm") && !box.querySelector(".suite-scan-error")) {
      box.innerHTML = `<p class="suite-scan-error muted">${String(message || "Scan did not open. Try the upload again.")}</p>`;
    }
    if (window.toast) window.toast(message);
  }

  function wrapSuiteScanReliability() {
    const pick = byId("pick-receipt");
    const fileInput = byId("receipt-file");
    if (pick && fileInput && pick.dataset.suiteScanReset !== "1") {
      pick.dataset.suiteScanReset = "1";
      pick.addEventListener(
        "click",
        () => {
          try {
            fileInput.value = "";
          } catch {
            /* ignore */
          }
        },
        true
      );
    }
    const orig = window.uploadReceiptFile;
    if (typeof orig !== "function" || orig.__suiteScanReliable) return;
    async function wrapped(file) {
      void file;
      if (window.__haulageScanBusy) {
        showScanSurfaceMessage("A scan is still running. Wait for it to finish, then upload again.");
        return;
      }
      const galleryBefore = (() => {
        try {
          return localStorage.getItem("haulage-gallery-week-expense") || "all";
        } catch {
          return "all";
        }
      })();
      try {
        const result = await orig.apply(this, arguments);
        const pending = pendingScan();
        const box = byId("scan-result");
        const hasCard = Boolean(box && box.querySelector(".scan-confirm"));
        const hasError = Boolean(box && /could not upload|scan did not|still running/i.test(box.textContent || ""));
        const records = suiteState() && suiteState().records;
        const awaiting = ((records && records.receipts) || []).some((row) => row && row.awaitingConfirm);
        if (!hasCard && !pending && !hasError && !awaiting) {
          showScanSurfaceMessage("The scan finished without an approve card. Upload the receipt again or enter it manually.");
        }
        try {
          localStorage.setItem("haulage-gallery-week-expense", galleryBefore || "all");
        } catch {
          /* ignore */
        }
        keepSuiteGalleryFilter();
        paintUnknownGstFields();
        paintVendorApproveGate();
        paintMixedGstSplitter();
        return result;
      } catch (err) {
        showScanSurfaceMessage((err && err.message) || "Could not upload that receipt.");
        throw err;
      }
    }
    wrapped.__suiteScanReliable = true;
    wrapped.__suiteIncomeOffer = orig.__suiteIncomeOffer;
    window.uploadReceiptFile = wrapped;
  }

  function filledApproveValue(ids) {
    for (const id of ids) {
      const nodes = document.querySelectorAll(`#${id}`);
      for (const node of nodes) {
        const value = String(node.value || "").trim();
        if (value) return value;
      }
    }
    return "";
  }

  function syncSuiteApproveFields(preferDetails) {
    const pairs = [
      ["scan-confirm-date"],
      ["scan-confirm-vendor"],
      ["scan-confirm-amount"],
      ["scan-confirm-gst"],
      ["scan-confirm-abn"],
    ];
    pairs.forEach(([id]) => {
      const nodes = Array.from(document.querySelectorAll(`#${id}`));
      if (nodes.length < 2) return;
      const source = preferDetails ? nodes[nodes.length - 1] : nodes.find((node) => String(node.value || "").trim()) || nodes[0];
      const value = String((source && source.value) || "").trim();
      if (!value) return;
      nodes.forEach((node) => {
        if (node !== source && String(node.value || "").trim() !== value) node.value = value;
      });
    });
  }

  function wireSuiteApproveSync() {
    if (document.documentElement.dataset.suiteApproveSync === "1") return;
    document.documentElement.dataset.suiteApproveSync = "1";
    window.__suiteApproveDraft = window.__suiteApproveDraft || { date: "", vendor: "" };
    document.addEventListener(
      "input",
      (event) => {
        const field = event.target;
        if (!field || !field.id || !/^scan-confirm-/.test(field.id)) return;
        if (field.id === "scan-confirm-date") window.__suiteApproveDraft.date = String(field.value || "").trim();
        if (field.id === "scan-confirm-vendor") window.__suiteApproveDraft.vendor = String(field.value || "").trim();
        const detailsOpen = Boolean(byId("scan-confirm-details") && !byId("scan-confirm-details").classList.contains("hidden"));
        syncSuiteApproveFields(detailsOpen && field.closest("#scan-confirm-details"));
        paintVendorApproveGate();
      },
      true
    );
    document.addEventListener(
      "click",
      (event) => {
        const edit = event.target && event.target.closest && event.target.closest("#scan-confirm-edit");
        if (edit) {
          const box = byId("scan-result");
          const draft = window.__suiteApproveDraft || {};
          const dateNow = String(draft.date || (box && box.querySelector("#scan-confirm-date") && box.querySelector("#scan-confirm-date").value) || "").trim();
          const vendorNow = String(draft.vendor || (box && box.querySelector("#scan-confirm-vendor") && box.querySelector("#scan-confirm-vendor").value) || "").trim();
          window.setTimeout(() => {
            const details = byId("scan-confirm-details");
            if (details && details.classList.contains("hidden") && typeof globalThis.showScanConfirmDetails === "function") {
              globalThis.showScanConfirmDetails(byId("scan-result"));
            }
            const dateField = details && details.querySelector("#scan-confirm-date");
            const vendorField = details && details.querySelector("#scan-confirm-vendor");
            if (dateField && dateNow) dateField.value = dateNow;
            if (vendorField && vendorNow) vendorField.value = vendorNow;
            syncSuiteApproveFields(false);
          }, 0);
        }
        const incomeYes = event.target && event.target.closest && event.target.closest("#income-confirm-yes");
        if (incomeYes) {
          window.setTimeout(() => {
            void refreshSuiteAlerts();
            void refreshSuiteLedgerSurfaces();
          }, 600);
        }
        const yes = event.target && event.target.closest && event.target.closest("#scan-confirm-yes, #scan-confirm-apply");
        if (yes && !yes.disabled) {
          const showDetails = yes.id === "scan-confirm-apply";
          window.setTimeout(() => {
            const box = byId("scan-result");
            if (!box || !box.querySelector(".scan-confirm") || box.querySelector(".saving-note")) return;
            if (typeof globalThis.finalizeScannedTotals === "function") {
              void globalThis.finalizeScannedTotals({ confirmed: true, showDetails });
            }
          }, 40);
        }
      },
      true
    );
    if (typeof globalThis.readScanConfirmPayload === "function" && !globalThis.readScanConfirmPayload.__suiteSync) {
      const orig = globalThis.readScanConfirmPayload;
      function wrapped(showDetails) {
        syncSuiteApproveFields(Boolean(showDetails));
        const payload = orig(showDetails);
        const date = filledApproveValue(["scan-confirm-date"]);
        const vendor = filledApproveValue(["scan-confirm-vendor"]);
        const amount = filledApproveValue(["scan-confirm-amount"]);
        if (date) payload.date = date;
        if (vendor) payload.vendor = vendor;
        if (amount) payload.amount = Number(amount);
        return payload;
      }
      wrapped.__suiteSync = true;
      globalThis.readScanConfirmPayload = wrapped;
    }
  }

  function paintSuiteScanClarity() {
    const box = byId("scan-result");
    const scan = window.__suiteLastScan || {};
    if (box) {
      const heading = Array.from(box.querySelectorAll("p.muted")).find((el) => /Scan confidence:/i.test(el.textContent || ""));
      if (heading && (scan.lowConfidence || scan.confidence === "low") && heading.textContent !== "Scan confidence: low") {
        heading.textContent = "Scan confidence: low";
      }
      const phoneBill = scan.workUsePrompt || scan.suggestedCategory === "phone_internet";
      if (phoneBill && !box.querySelector(".suite-work-use-prompt")) {
        const note = document.createElement("p");
        note.className = "suite-work-use-prompt banner";
        note.textContent = "Phone and internet bills are usually part work and part private. Set the work-use percent before you save.";
        box.querySelector(".scan-confirm")?.appendChild(note);
      }
    }
    const income = byId("income-scan-result") || byId("view-income");
    if (income) {
      income.querySelectorAll("h3").forEach((heading) => {
        if (/Approve tax invoice\?/i.test(heading.textContent || "")) heading.textContent = "Approve income invoice?";
      });
      income.querySelectorAll("span, p, strong, option").forEach((el) => {
        if ((el.textContent || "").trim() === "Tax invoice" && el.closest(".scan-confirm, #income-scan-result")) {
          el.textContent = "Income invoice";
        }
      });
    }
  }

  function start() {
    watchOvernight();
    relabelScanCopy(document);
    injectHomeOfficeHours();
    wrapSuiteLedgerRefresh();
    wrapIncomeUploadFocus();
    wrapExpenseInvoiceToIncome();
    wrapSuiteScanReliability();
    watchIncomeApproveCard();
    captureSuiteScanPayload();
    wrapSuiteConfirmFetch();
    wrapSuiteApproveRetry();
    wireSuiteApproveSync();
    paintSuiteScanClarity();
    wireInstantAssetSorter();
    watchScanBadge();
    watchConfidenceGate();
    watchSuiteLedgerChrome();
    wireDepreciationExport();
    wireEofyConfidence();
    wireLineGstReconcilePanel();
    void refreshSuiteEntitlements();
    setTimeout(wrapSuiteLedgerRefresh, 400);
    setTimeout(wrapIncomeUploadFocus, 400);
    setTimeout(wrapExpenseInvoiceToIncome, 400);
    setTimeout(wrapSuiteScanReliability, 450);
    setTimeout(watchIncomeApproveCard, 400);
    setTimeout(watchConfidenceGate, 400);
    setTimeout(wrapSuiteApproveRetry, 400);
    setTimeout(wireSuiteApproveSync, 400);
    setTimeout(paintSuiteScanClarity, 500);
    setInterval(paintSuiteScanClarity, 1200);
    setTimeout(watchSuiteLedgerChrome, 400);
    keepSuiteGalleryFilter();
    setTimeout(wireDepreciationExport, 800);
    setTimeout(wireEofyConfidence, 800);
    setTimeout(wireLineGstReconcilePanel, 800);
    setTimeout(wireInstantAssetSorter, 800);
    setTimeout(paintSuiteLedgerChrome, 600);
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
