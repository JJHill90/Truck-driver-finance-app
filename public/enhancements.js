/*
 * Progressive enhancement layer (loaded after app.js, which is kept verbatim).
 * Adds, without modifying app.js:
 *   1. A "Breakdown by type" + "ATO compliance" panel in the scan-review boxes,
 *      driven by the enriched /receipts/scan response.
 *   2. Click-to-enlarge lightbox for the scanned receipt/payslip image so the
 *      user can read the totals while reviewing.
 */
(function () {
  "use strict";

  let latest = null; // { breakdown, compliance, purpose, token }

  function esc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  const fmt = (n) =>
    new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(n) || 0);

  function cleanScanVendorName(raw) {
    let s = String(raw || "").replace(/\s+/g, " ").trim();
    if (!s) return "";
    const dangling = s.match(/^(.*\S)\s*\(([^)]*)$/);
    if (dangling) {
      const inside = dangling[2].trim();
      const site = /\b(inbound|outbound|bp|service|roadhouse|depot|terminal)\b/i.test(inside);
      if (!site) s = dangling[1].trim();
    }
    if (/^akeview\b/i.test(s)) s = `L${s}`;
    s = s.replace(/\s+\d{1,2}$/g, "").trim();
    return s;
  }

  function fmtDateShort(d) {
    if (!d) return "—";
    try {
      return new Date(d).toLocaleDateString("en-AU");
    } catch {
      return String(d);
    }
  }

  /* --- OCR in-progress timing (income + expense scans) --------------------
   * Scanned PDFs and duplicate "Continue upload" re-reads can take a while.
   * Show a clear elapsed timer so the wait does not feel like a hang.
   *
   * Firefox note: giant JSON base64 bodies block the main thread (timer + CSS
   * spinner freeze at 0:00). Large scans are converted to multipart FormData
   * before fetch, and we yield after painting so the first tick can land.
   */
  const ocrProgress = {
    el: null,
    timer: null,
    hideTimer: null,
    generation: 0,
    startedAt: 0,
    purpose: "expense",
    phase: "reading",
    passStartedAt: 0,
    abortController: null,
  };

  const PDF_SCAN_TIMEOUT_MS = 35000; // a few seconds past the server's 25s scan budget
  const MULTIPART_SCAN_MIN = 400000; // ~400 KB JSON → prefer FormData on Firefox
  const NATIVE_PDF_MAX_BYTES = 12 * 1024 * 1024;

  function formatElapsed(ms) {
    const totalSec = Math.max(0, Math.floor(Number(ms) / 1000));
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  function ocrPhaseCopy(phase, purpose) {
    const income = purpose === "income";
    if (phase === "awaiting-duplicate") {
      return {
        title: "Possible duplicate",
        phase: "Waiting for your choice…",
        button: income ? "Waiting…" : "Waiting…",
        hint: "If you continue, the document is read again so it can be saved.",
      };
    }
    if (phase === "retrying") {
      return {
        title: "OCR in progress",
        phase: "Connection was slow — trying again…",
        button: income ? "Retrying remittance / payslip…" : "Retrying receipt…",
        hint: "The server may be waking up. The same photo is sent again.",
      };
    }
    if (phase === "rereading") {
      return {
        title: "OCR in progress",
        phase: "Re-reading document (duplicate confirmed)…",
        button: income ? "Re-scanning remittance / payslip…" : "Re-scanning dollar totals…",
        hint: "Second pass — same OCR as the first read. Elapsed time keeps running.",
      };
    }
    if (phase === "faded") {
      return {
        title: "OCR in progress",
        phase: income ? "Faded payslip — still reading…" : "Faded or dim photo — still reading…",
        button: income ? "Still reading payslip…" : "Still reading faded receipt…",
        hint: "A faint photo can take a few extra seconds. Keep this tab open, or retake in better light if it fails.",
      };
    }
    return {
      title: "OCR in progress",
      phase: income ? "Saving remittance / payslip…" : "Reading receipt totals…",
      button: income ? "Saving remittance / payslip…" : "Scanning dollar totals…",
      hint: income
        ? "The payslip is saved first so a slow scan cannot lose the file. Totals fill in when ready."
        : "Scanned PDFs and first-time OCR can take longer. Please keep this tab open.",
    };
  }

  /** Peek purpose / forceDuplicate without JSON.parse of a multi-MB body. */
  function peekScanJsonMeta(bodyStr) {
    const s = String(bodyStr || "");
    const head = s.slice(0, 400);
    const tail = s.slice(-800);
    const purpose =
      /"purpose"\s*:\s*"income"/.test(tail) || /"purpose"\s*:\s*"income"/.test(head)
        ? "income"
        : "expense";
    const forceDuplicate =
      /"forceDuplicate"\s*:\s*true/.test(tail) || /"forceDuplicate"\s*:\s*true/.test(head);
    return { purpose, forceDuplicate };
  }

  /**
   * Pull data-URL fields from app.js's JSON.stringify order without a full
   * JSON.parse (keeps Firefox responsive on remittance PDFs).
   */
  function extractScanJsonFields(bodyStr) {
    const s = String(bodyStr || "");
    const key = '"imageBase64":"';
    const start = s.indexOf(key);
    if (start < 0) return null;
    const dataStart = start + key.length;
    let dataEnd = s.indexOf('","mimeType":"', dataStart);
    if (dataEnd < 0) dataEnd = s.indexOf('","mimeType": "', dataStart);
    if (dataEnd < 0) dataEnd = s.indexOf('","', dataStart);
    if (dataEnd < 0) return null;
    const dataUrl = s
      .slice(dataStart, dataEnd)
      .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, "\\");
    const rest = s.slice(dataEnd);
    const mimeType = (rest.match(/"mimeType"\s*:\s*"([^"]*)"/) || [])[1] || "";
    const filename = (rest.match(/"filename"\s*:\s*"([^"]*)"/) || [])[1] || "upload.bin";
    const meta = peekScanJsonMeta(s);
    return {
      dataUrl,
      mimeType,
      filename,
      purpose: meta.purpose,
      forceDuplicate: meta.forceDuplicate,
    };
  }

  async function jsonScanBodyToFormData(bodyStr) {
    const fields = extractScanJsonFields(bodyStr);
    if (!fields || !fields.dataUrl) return null;
    let blob;
    try {
      blob = await (await fetch(fields.dataUrl)).blob();
    } catch {
      return null;
    }
    const form = new FormData();
    form.append("file", blob, fields.filename || "upload.bin");
    form.append("mimeType", fields.mimeType || blob.type || "application/octet-stream");
    form.append("filename", fields.filename || "upload.bin");
    form.append("purpose", fields.purpose || "expense");
    if (fields.forceDuplicate) form.append("forceDuplicate", "true");
    const receiptType = pendingCameraReceiptType() || fields.receiptType || "";
    if (receiptType) form.append("receiptType", receiptType);
    return form;
  }

  function pendingCameraReceiptType() {
    const raw = String(window.__haulagePendingReceiptType || "").trim().toLowerCase();
    if (raw === "receipt" || raw === "long" || raw === "a4") return raw;
    return "";
  }

  function injectReceiptTypeIntoScanJson(bodyStr) {
    const receiptType = pendingCameraReceiptType();
    if (!receiptType || typeof bodyStr !== "string" || !bodyStr) return bodyStr;
    if (/"receiptType"\s*:/.test(bodyStr)) return bodyStr;
    return bodyStr.replace(/\}\s*$/, `,"receiptType":"${receiptType}"}`);
  }

  function yieldToUi() {
    return new Promise((resolve) => {
      requestAnimationFrame(() => {
        setTimeout(resolve, 0);
      });
    });
  }

  function ensureOcrProgressEl(purpose) {
    let el = document.getElementById("ocr-progress");
    if (!el) {
      el = document.createElement("div");
      el.id = "ocr-progress";
      el.className = "ocr-progress hidden";
      el.setAttribute("role", "status");
      el.setAttribute("aria-live", "polite");
      el.innerHTML = `
        <div class="ocr-progress-card">
          <div class="ocr-progress-spinner" aria-hidden="true"></div>
          <div class="ocr-progress-copy">
            <h3 class="ocr-progress-title">OCR in progress</h3>
            <p class="ocr-progress-phase"></p>
            <p class="ocr-progress-elapsed">Elapsed <strong>0:00</strong></p>
            <p class="ocr-progress-hint muted"></p>
            <button type="button" class="btn secondary small ocr-progress-cancel hidden">Cancel scan</button>
          </div>
        </div>`;
      document.body.appendChild(el);
      el.querySelector(".ocr-progress-cancel")?.addEventListener("click", () => {
        if (ocrProgress.abortController) {
          try {
            ocrProgress.abortController.abort();
          } catch {
            /* ignore */
          }
        }
      });
    }
    const anchor =
      purpose === "income"
        ? document.getElementById("income-scan-result") ||
          document.getElementById("income-preview") ||
          document.getElementById("pick-income")
        : document.getElementById("scan-result") ||
          document.getElementById("receipt-preview") ||
          document.getElementById("pick-receipt");
    if (anchor && anchor.parentNode) {
      if (el.parentNode !== anchor.parentNode || el.nextSibling !== anchor) {
        anchor.parentNode.insertBefore(el, anchor);
      }
    }
    ocrProgress.el = el;
    return el;
  }

  function updateOcrProgressButtons(copy, elapsedLabel) {
    const pickId = ocrProgress.purpose === "income" ? "pick-income" : "pick-receipt";
    const pick = document.getElementById(pickId);
    if (!pick) return;
    // Keep the label in sync for the whole OCR session, not only while disabled
    // (some paths briefly clear disabled before our finally runs).
    if (!ocrProgress.startedAt && !pick.disabled) return;
    const next = `${copy.button} ${elapsedLabel}`;
    if (pick.textContent !== next) pick.textContent = next;
  }

  function paintOcrProgress() {
    try {
      paintOcrProgressUnsafe();
    } catch (err) {
      console.warn("OCR progress paint failed:", err);
    }
  }

  function paintOcrProgressUnsafe() {
    const el = ocrProgress.el || ensureOcrProgressEl(ocrProgress.purpose);
    if (!el) return;
    const copy = ocrPhaseCopy(ocrProgress.phase, ocrProgress.purpose);
    const elapsed = formatElapsed(Date.now() - ocrProgress.startedAt);
    const passElapsed = formatElapsed(Date.now() - (ocrProgress.passStartedAt || ocrProgress.startedAt));
    const title = el.querySelector(".ocr-progress-title");
    const phase = el.querySelector(".ocr-progress-phase");
    const elapsedEl = el.querySelector(".ocr-progress-elapsed");
    const hint = el.querySelector(".ocr-progress-hint");
    const cancelBtn = el.querySelector(".ocr-progress-cancel");
    if (title && title.textContent !== copy.title) title.textContent = copy.title;
    if (phase && phase.textContent !== copy.phase) phase.textContent = copy.phase;
    if (elapsedEl) {
      const nextHtml =
        ocrProgress.phase === "rereading"
          ? `Elapsed <strong>${elapsed}</strong> <span class="muted">(this pass ${passElapsed})</span>`
          : `Elapsed <strong>${elapsed}</strong>`;
      if (elapsedEl.innerHTML !== nextHtml) elapsedEl.innerHTML = nextHtml;
    }
    if (hint && hint.textContent !== copy.hint) hint.textContent = copy.hint;
    if (cancelBtn) {
      // Ensure cancel exists even if an older progress card was left in the DOM.
      const showCancel =
        Boolean(ocrProgress.abortController) && ocrProgress.phase !== "awaiting-duplicate";
      cancelBtn.classList.toggle("hidden", !showCancel);
    }
    el.classList.remove("hidden");
    el.classList.toggle("ocr-progress-wait", ocrProgress.phase === "awaiting-duplicate");
    updateOcrProgressButtons(copy, elapsed);
  }

  function startOcrProgress(purpose, phase = "reading") {
    if (ocrProgress.hideTimer) {
      clearTimeout(ocrProgress.hideTimer);
      ocrProgress.hideTimer = null;
    }
    ocrProgress.generation += 1;
    ocrProgress.purpose = purpose === "income" ? "income" : "expense";
    ocrProgress.phase = phase;
    if (!ocrProgress.startedAt) ocrProgress.startedAt = Date.now();
    ocrProgress.passStartedAt = Date.now();
    ensureOcrProgressEl(ocrProgress.purpose);
    paintOcrProgress();
    if (ocrProgress.timer) clearInterval(ocrProgress.timer);
    // 250ms feels snappier; still cheap. Critical path is not blocking the thread.
    ocrProgress.timer = setInterval(() => {
      if (
        ocrProgress.startedAt &&
        ocrProgress.phase === "reading" &&
        Date.now() - ocrProgress.startedAt >= 6000
      ) {
        ocrProgress.phase = "faded";
      }
      paintOcrProgress();
    }, 250);
  }

  function setOcrProgressPhase(phase) {
    if (!ocrProgress.startedAt) {
      startOcrProgress(ocrProgress.purpose || "expense", phase);
      return;
    }
    ocrProgress.phase = phase;
    ocrProgress.passStartedAt = Date.now();
    paintOcrProgress();
  }

  function stopOcrProgress(opts = {}) {
    if (ocrProgress.timer) {
      clearInterval(ocrProgress.timer);
      ocrProgress.timer = null;
    }
    if (ocrProgress.hideTimer) {
      clearTimeout(ocrProgress.hideTimer);
      ocrProgress.hideTimer = null;
    }
    ocrProgress.abortController = null;
    const elapsedMs = ocrProgress.startedAt ? Date.now() - ocrProgress.startedAt : 0;
    const el = ocrProgress.el || document.getElementById("ocr-progress");
    const silent = Boolean(opts.silent);
    const gen = ocrProgress.generation;
    if (el && elapsedMs > 0 && !silent) {
      const title = el.querySelector(".ocr-progress-title");
      const phase = el.querySelector(".ocr-progress-phase");
      const elapsedEl = el.querySelector(".ocr-progress-elapsed");
      const hint = el.querySelector(".ocr-progress-hint");
      const cancelBtn = el.querySelector(".ocr-progress-cancel");
      const domAmount =
        document.getElementById("scan-confirm-amount")?.value ||
        document.getElementById("income-confirm-amount")?.value;
      const readableTotal = (value) => {
        const n = Number(value);
        return Number.isFinite(n) && n !== 0;
      };
      const foundTotal = [opts.amount, domAmount].some(readableTotal);
      const pending = Boolean(opts.pending) || /reading the document/i.test(String(opts.notes || ""));
      const reshoot =
        Boolean(opts.reshoot) || /too blurry\/faded to read/i.test(String(opts.notes || ""));
      if (title) {
        title.textContent = foundTotal
          ? "OCR finished"
          : pending
            ? "Reading the document"
            : reshoot
              ? "Photo needs a retake"
              : "Check the document";
      }
      if (phase) {
        phase.textContent = foundTotal
          ? "Totals are ready to review."
          : pending
            ? "Reading the document…"
            : reshoot
              ? "Photo is too blurry/faded to read — please retake in good light"
              : "The total was not read. Enter it from the document.";
      }
      if (elapsedEl) elapsedEl.innerHTML = `Took <strong>${formatElapsed(elapsedMs)}</strong>`;
      if (hint) hint.textContent = "";
      if (cancelBtn) cancelBtn.classList.add("hidden");
      el.classList.remove("ocr-progress-wait");
      el.classList.remove("hidden");
      ocrProgress.hideTimer = setTimeout(() => {
        if (ocrProgress.generation === gen) el.classList.add("hidden");
        ocrProgress.hideTimer = null;
      }, 1600);
    } else if (el) {
      el.classList.add("hidden");
    }
    const pickId = ocrProgress.purpose === "income" ? "pick-income" : "pick-receipt";
    const pick = document.getElementById(pickId);
    if (pick && /saving|scanning|re-scanning|waiting/i.test(pick.textContent || "")) {
      pick.disabled = false;
      pick.textContent = "Upload file";
    }
    ocrProgress.startedAt = 0;
    ocrProgress.passStartedAt = 0;
    ocrProgress.phase = "reading";
  }
  window.__haulageStopOcrProgress = stopOcrProgress;

  /**
   * Firefox freezes when app.js JSON.stringify's a multi-MB PDF data-URL.
   * For PDFs, skip building that giant string — stash an in-memory copy and
   * send multipart FormData from the fetch wrapper instead.
   *
   * Do not construct a File/Blob with type application/pdf. Chrome Android
   * hands that to Pdfium and can Aw Snap after OCR on AcroForm remittances.
   * Do not clear <input type=file> while app.js still holds the picker File.
   */
  let pendingScanFile = null;
  const TINY_PDF_STUB =
    "data:application/octet-stream;base64,JVBERi0xLjEKdHJhaWxlcjw8Pj4KJSVFT0YK";

  function isPdfFile(file) {
    if (!file) return false;
    const ext = String(file.name || "")
      .split(".")
      .pop()
      .toLowerCase();
    return file.type === "application/pdf" || ext === "pdf";
  }

  function isNativeAppUserAgent(ua) {
    return /\b(DriverHubApp|GoTaxationSuiteApp|GoDriverHubApp)\b/i.test(String(ua || ""));
  }

  function isAndroidLike() {
    if (typeof navigator !== "undefined" && isNativeAppUserAgent(navigator.userAgent)) {
      return true;
    }
    if (typeof window.haulageIsNativeShell === "function" && window.haulageIsNativeShell()) {
      return true;
    }
    return /Android/i.test(String(navigator.userAgent || ""));
  }

  function clearScanFileInputs() {
    ["income-file", "receipt-file", "enh-attach-receipt-input"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.value = "";
    });
  }

  function detachedPdfBlob(buf, filename) {
    const blob = new Blob([buf], { type: "application/octet-stream" });
    blob.name = filename || "upload.pdf";
    return blob;
  }

  async function copyPdfToMemory(file) {
    const filename = String((file && file.name) || "upload.pdf");
    const buf = await file.arrayBuffer();
    return detachedPdfBlob(buf, filename);
  }

  function patchPrepareImageForUpload() {
    const orig = window.prepareImageForUpload;
    if (typeof orig !== "function" || orig.__haulagePdfPatch) return;
    async function patched(file, ...rest) {
      if (isPdfFile(file)) {
        const native =
          typeof window.haulageIsNativeShell === "function" && window.haulageIsNativeShell();
        const maxBytes = native ? NATIVE_PDF_MAX_BYTES : 25 * 1024 * 1024;
        if (file.size > maxBytes) {
          const limit = native ? "12 MB" : "25 MB";
          throw new Error(`${file.name} exceeds ${limit}. Use a smaller file or manual entry.`);
        }
        if (!pendingScanFile) {
          try {
            pendingScanFile = await copyPdfToMemory(file);
          } catch {
            throw new Error(
              "Could not read that PDF. Take a photo of the page, or use Add income manually."
            );
          }
        }
        return {
          dataUrl: TINY_PDF_STUB,
          mimeType: "application/pdf",
          kind: "pdf",
        };
      }
      pendingScanFile = null;
      try {
        const upright = await uprightJpegFile(file);
        if (upright) return orig.call(this, upright, ...rest);
      } catch {
        /* the server still bakes EXIF when the original JPEG is uploaded */
      }
      return orig.call(this, file, ...rest);
    }
    patched.__haulagePdfPatch = true;
    window.prepareImageForUpload = patched;
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", patchPrepareImageForUpload);
  } else {
    patchPrepareImageForUpload();
  }

  async function buildScanFormDataFromFile(file, meta) {
    const form = new FormData();
    const filename = file.name || meta.filename || "upload.pdf";
    const mime = /\.pdf$/i.test(filename) ? "application/pdf" : file.type || meta.mimeType || "application/octet-stream";
    form.append("file", file, filename);
    form.append("mimeType", mime);
    form.append("filename", filename);
    form.append("purpose", meta.purpose || "expense");
    if (meta.forceDuplicate) form.append("forceDuplicate", "true");
    const receiptType = pendingCameraReceiptType() || (meta && meta.receiptType) || "";
    if (receiptType) form.append("receiptType", receiptType);
    return form;
  }

  function haulageApiRoot() {
    const base = isGotaxSuitePage() ? "/api/suite" : "/api/haulage";
    return `${window.location.origin}${base}`;
  }

  /** Suite pages must not request the Hub mount. */
  function rewriteSuiteApiUrl(url) {
    if (!isGotaxSuitePage() || url == null) return url;
    const s = String(url);
    if (!/\/api\/haulage(?=\/|\?|$)/.test(s)) return s;
    return s.replace(/\/api\/haulage(?=\/|\?|$)/g, "/api/suite");
  }
  window.__haulageRewriteSuiteApiUrl = rewriteSuiteApiUrl;

  function isGotaxSuitePage() {
    try {
      if (document.body && document.body.classList.contains("gotax-suite")) return true;
      return /\/suite(\/|$)/i.test(String(window.location.pathname || ""));
    } catch {
      return false;
    }
  }

  function withSuiteProductHeader(options) {
    const opts = options || {};
    if (!isGotaxSuitePage()) return opts;
    const headers = Object.assign({}, opts.headers || {});
    if (!headers["X-Gotax-Product"] && !headers["x-gotax-product"]) {
      headers["X-Gotax-Product"] = "suite";
    }
    return Object.assign({}, opts, { headers });
  }
  window.__haulageWithSuiteProductHeader = withSuiteProductHeader;
  window.__haulageIsGotaxSuitePage = isGotaxSuitePage;

  function isScanFieldDirty(el) {
    return Boolean(el && el.dataset && el.dataset.scanUserEdited === "1");
  }

  function markScanFieldDirty(el) {
    if (el && el.dataset) el.dataset.scanUserEdited = "1";
  }

  function setScanFieldValue(id, value) {
    const el = document.getElementById(id);
    if (!el || value == null || value === "") return;
    if (isScanFieldDirty(el)) return;
    el.value = value;
  }

  function setFormFieldValue(form, name, value) {
    if (!form || !name || value == null || value === "") return;
    const el = form.elements[name];
    if (!el || isScanFieldDirty(el)) return;
    el.value = value;
  }

  const INCOME_FORM_TO_CONFIRM = [
    ["payer", "income-confirm-entity"],
    ["date", "income-confirm-date"],
    ["type", "income-confirm-type"],
    ["grossTotal", "income-confirm-gross"],
    ["gstAmount", "income-confirm-gst"],
    ["netPay", "income-confirm-amount"],
    ["amount", "income-confirm-amount"],
    ["description", "income-confirm-description"],
  ];

  function syncIncomeConfirmFromForm() {
    const form = document.getElementById("income-form");
    if (!form) return;
    for (const [name, confirmId] of INCOME_FORM_TO_CONFIRM) {
      const src = name === "netPay" ? form.elements.netPay || document.getElementById("income-net-pay") : form.elements[name];
      const dest = document.getElementById(confirmId);
      if (!src || !dest || !isScanFieldDirty(src)) continue;
      if (src.value === "" || src.value == null) continue;
      dest.value = src.value;
      markScanFieldDirty(dest);
    }
    const net = form.elements.netPay || document.getElementById("income-net-pay");
    const hiddenAmount = form.elements.amount;
    if (net && hiddenAmount && isScanFieldDirty(net) && net.value !== "") {
      hiddenAmount.value = net.value;
    }
  }

  function syncIncomeFormFromConfirm() {
    const form = document.getElementById("income-form");
    if (!form) return;
    const map = [
      ["income-confirm-entity", "payer"],
      ["income-confirm-date", "date"],
      ["income-confirm-type", "type"],
      ["income-confirm-gross", "grossTotal"],
      ["income-confirm-gst", "gstAmount"],
      ["income-confirm-amount", "netPay"],
      ["income-confirm-amount", "amount"],
      ["income-confirm-description", "description"],
    ];
    for (const [confirmId, name] of map) {
      const src = document.getElementById(confirmId);
      const dest = name === "netPay" ? form.elements.netPay || document.getElementById("income-net-pay") : form.elements[name];
      if (!src || !dest || !isScanFieldDirty(src)) continue;
      dest.value = src.value;
    }
  }

  function bindScanEditGuards() {
    if (document.documentElement.dataset.scanEditGuards === "1") return;
    document.documentElement.dataset.scanEditGuards = "1";
    document.addEventListener("input", (e) => {
      const t = e.target;
      if (!t || (!t.id && !(t.form && t.form.id === "income-form"))) return;
      const confirmId = t.id && /^(income-confirm-|scan-confirm-)/.test(t.id);
      const onIncomeForm = t.form && t.form.id === "income-form";
      if (!confirmId && !onIncomeForm) return;
      markScanFieldDirty(t);
      if (onIncomeForm) syncIncomeConfirmFromForm();
      if (confirmId) syncIncomeFormFromConfirm();
    });
    document.addEventListener(
      "click",
      (e) => {
        if (e.target && e.target.closest("#income-confirm-yes, #income-save-btn")) {
          syncIncomeConfirmFromForm();
        }
      },
      true
    );
  }

  function applyDeferredScanOcr(data, purpose) {
    const o = (data && data.ocrResult) || {};
    const totals = (data && data.detectedTotals) || [];
    const primary = (totals.find((t) => t.primary) || totals[0] || {}).amount;
    if (purpose === "income") {
      setScanFieldValue("income-confirm-entity", o.issuer || o.entity || o.vendor);
      setScanFieldValue("income-confirm-billto", o.billTo || "");
      setScanFieldValue("income-confirm-gross", o.grossTotal);
      setScanFieldValue("income-confirm-taxable", o.taxableIncome ?? o.grossTotal);
      setScanFieldValue("income-confirm-gst", o.gstAmount ?? o.gst);
      setScanFieldValue("income-confirm-amount", primary || o.netPay || o.grossTotal);
      setScanFieldValue("income-confirm-description", o.description);
      setScanFieldValue("income-confirm-date", o.issueDate || o.date || "");
      const form = document.getElementById("income-form");
      if (form) {
        setFormFieldValue(form, "payer", o.entity || o.vendor);
        setFormFieldValue(form, "grossTotal", o.grossTotal);
        setFormFieldValue(form, "gstAmount", o.gstAmount ?? o.gst);
        setFormFieldValue(form, "netPay", primary || o.netPay || o.grossTotal);
        setFormFieldValue(form, "amount", primary || o.netPay || o.grossTotal);
        setFormFieldValue(form, "description", o.description);
        setFormFieldValue(form, "date", o.issueDate || o.date || "");
        setFormFieldValue(form, "gstAmount", o.gstAmount ?? o.gst ?? "");
      }
      const title = document.querySelector("#income-scan-result .income-mini-title");
      const entityEl = document.getElementById("income-confirm-entity");
      if (title && entityEl && !isScanFieldDirty(entityEl)) {
        title.textContent = o.entity || o.vendor || "Entity / company";
      }
      const mini = document.querySelectorAll("#income-scan-result .income-mini-row strong");
      if (mini[0] && o.grossTotal != null) mini[0].textContent = fmt(o.grossTotal);
      if (mini[1] && (primary || o.netPay)) mini[1].textContent = fmt(primary || o.netPay);
    } else {
      setScanFieldValue(
        "scan-confirm-vendor",
        o.vendor ||
          o.entity ||
          (o.abnEntityMatch && o.abnEntityMatch.entity) ||
          (o.vendorMatch && o.vendorMatch.name) ||
          ""
      );
      setScanFieldValue("scan-confirm-amount", primary || o.amount);
      setScanFieldValue("scan-confirm-description", o.description);
      setScanFieldValue("scan-confirm-abn", o.vendorAbn);
      setScanFieldValue("scan-confirm-pay", o.paymentMethod || "");
      setScanFieldValue("scan-confirm-receipt", o.receiptNumber || "");
      if (o.suggestedCategory) {
        const categoryId =
          typeof globalThis.haulageCanonicalCategory === "function"
            ? globalThis.haulageCanonicalCategory(o.suggestedCategory)
            : o.suggestedCategory;
        setScanFieldValue("scan-confirm-category", categoryId);
      }
      setScanFieldValue("scan-confirm-date", o.dateNeedsInput ? "" : o.date || "");
      const dateField = document.getElementById("scan-confirm-date");
      if (dateField && o.dateUnsure) {
        dateField.classList.add("enh-needs-input");
        dateField.setAttribute("aria-invalid", "true");
        if (!document.getElementById("enh-date-unsure")) {
          const warn = document.createElement("p");
          warn.id = "enh-date-unsure";
          warn.className = "tag warn";
          warn.textContent = "Date needs a check against the invoice and due date.";
          dateField.parentElement && dateField.parentElement.appendChild(warn);
        }
      }
      const printed = breakdownPrintedGst(data.componentBreakdown);
      const gstValue = printed != null ? printed : o.gstAmount ?? o.gst;
      setScanFieldValue("scan-confirm-gst", gstValue ?? "");
      const registered = document.getElementById("scan-confirm-gst-reg");
      if (registered && !isScanFieldDirty(registered) && Number(gstValue) > 0) registered.checked = true;
      const manualGst = document.querySelector('#manual-receipt-form [name="gstAmount"]');
      if (manualGst && !isScanFieldDirty(manualGst)) manualGst.value = gstValue ?? "";
    }
    if (data && data.componentBreakdown) {
      latest = {
        ...(latest || {}),
        breakdown: data.componentBreakdown || [],
        compliance: data.compliance || (latest && latest.compliance) || null,
        payPeriod: data.payPeriod || (latest && latest.payPeriod) || null,
        receiptId: (data.receipt && data.receipt.id) || (latest && latest.receiptId),
        purpose,
        gstSupplierBadge:
          (data.ocrResult && data.ocrResult.gstSupplierBadge) ||
          (latest && latest.gstSupplierBadge) ||
          null,
        gstAmount:
          (data.ocrResult && (data.ocrResult.gstAmount ?? data.ocrResult.gst)) ??
          (latest && latest.gstAmount) ??
          null,
        token: `${Date.now()}-${Math.random()}`,
      };
    }
    if (typeof window.toast === "function" && (primary || o.amount || o.grossTotal)) {
      window.toast("Scan totals updated");
    }
  }

  let deferredScanPollToken = 0;

  function stopDeferredScanPoll() {
    deferredScanPollToken += 1;
  }

  function scheduleDeferredScanPoll(receiptId, purpose) {
    if (!receiptId) return;
    const token = ++deferredScanPollToken;
    // The 30s quiet window only blocks refreshAll. That full reload freezes
    // Android. The reader fields follow the server without waiting for it.
    setTimeout(() => {
      if (token !== deferredScanPollToken) return;
      void pollDeferredScanOcr(receiptId, purpose, token);
    }, 700);
  }

  async function pollDeferredScanOcr(receiptId, purpose, token) {
    if (!receiptId) return;
    const mine = token == null ? deferredScanPollToken : token;
    for (let i = 0; i < 60; i += 1) {
      if (mine !== deferredScanPollToken) return;
      if (i > 0) await new Promise((resolve) => setTimeout(resolve, 2000));
      if (mine !== deferredScanPollToken) return;
      try {
        const res = await origFetch(`${haulageApiRoot()}/receipts/${encodeURIComponent(receiptId)}`, {
          credentials: "same-origin",
          cache: "no-store",
        });
        if (!res.ok) continue;
        const data = await res.json();
        if (!data || data.ocrPending) continue;
        if (mine !== deferredScanPollToken) return;
        if (purpose === "income") {
          const incomeBox = document.getElementById("income-scan-result");
          if (incomeBox) paintIncomePdfConfirm(incomeBox, data, (data.receipt && data.receipt.filename) || "");
        } else {
          applyDeferredScanOcr(data, purpose);
        }
        return;
      } catch {
        /* keep polling — raster may still be running */
      }
    }
  }

  function slimClientScanPayload(data) {
    if (!data || typeof data !== "object") return data || {};
    const ocr = data.ocrResult && typeof data.ocrResult === "object" ? data.ocrResult : {};
    const notes = typeof ocr.notes === "string" ? ocr.notes.slice(0, 240) : ocr.notes;
    const breakdown = Array.isArray(data.componentBreakdown)
      ? data.componentBreakdown.slice(0, 16)
      : data.componentBreakdown;
    const totals = Array.isArray(data.detectedTotals) ? data.detectedTotals.slice(0, 16) : data.detectedTotals;
    const compliance =
      data.compliance && typeof data.compliance === "object"
        ? {
            status: data.compliance.status || null,
            statusLabel: data.compliance.statusLabel || null,
            summary:
              typeof data.compliance.summary === "string" ? data.compliance.summary.slice(0, 240) : "",
            checks: Array.isArray(data.compliance.checks)
              ? data.compliance.checks.slice(0, 6).map((c) => ({
                  status: c.status,
                  name: c.name,
                  message: typeof c.message === "string" ? c.message.slice(0, 180) : "",
                }))
              : [],
          }
        : data.compliance;
    return {
      receipt: data.receipt,
      ocrPending: Boolean(data.ocrPending),
      possibleDuplicate: Boolean(data.possibleDuplicate),
      matches: Array.isArray(data.matches) ? data.matches.slice(0, 8) : data.matches,
      message: data.message,
      error: data.error,
      code: data.code,
      entitlements: data.entitlements,
      detectedTotals: totals,
      componentBreakdown: breakdown,
      breakdownKind: data.breakdownKind || null,
      compliance,
      payPeriod: data.payPeriod || null,
      ocrResult: {
        documentType: ocr.documentType,
        documentKind: ocr.documentKind,
        date: ocr.date || null,
        issueDate: ocr.issueDate || ocr.date || null,
        dueDate: ocr.dueDate || null,
        vendor: ocr.vendor || ocr.entity || (ocr.abnEntityMatch && ocr.abnEntityMatch.entity) || (ocr.vendorMatch && ocr.vendorMatch.name) || "",
        entity: ocr.entity || ocr.vendor || "",
        amount: ocr.amount ?? null,
        grossTotal: ocr.grossTotal ?? null,
        taxableIncome: ocr.taxableIncome ?? null,
        gst: ocr.gst ?? null,
        gstAmount: ocr.gstAmount ?? ocr.gst ?? null,
        netPay: ocr.netPay ?? null,
        payPeriod: ocr.payPeriod || "",
        description: ocr.description || "",
        suggestedIncomeType: ocr.suggestedIncomeType || null,
        suggestedCategory: ocr.suggestedCategory || null,
        suggested_ato_category: ocr.suggested_ato_category || ocr.suggestedCategory || ocr.suggestedIncomeType || null,
        suggestedCategoryLabel: ocr.suggestedCategoryLabel || "",
        vendorAbn: ocr.vendorAbn || null,
        issuer: ocr.issuer || "",
        payer: ocr.payer || "",
        billTo: ocr.billTo || "",
        invoiceNumber: ocr.invoiceNumber || "",
        gstRegistered: Boolean(ocr.gstRegistered),
        gstSupplierBadge: ocr.gstSupplierBadge || null,
        lineItems: Array.isArray(ocr.lineItems) ? ocr.lineItems.slice(0, 8) : [],
        lineItemsGstBasis: ocr.lineItemsGstBasis || "",
        lineItemsBasisLabel: ocr.lineItemsBasisLabel || "",
        dieselLitres: ocr.dieselLitres || null,
        fuelType: ocr.fuelType || "",
        paymentMethod: ocr.paymentMethod || "",
        receiptNumber: ocr.receiptNumber || "",
        fieldConfidence: ocr.fieldConfidence || null,
        dateUnsure: Boolean(ocr.dateUnsure),
        dateNeedsInput: Boolean(ocr.dateNeedsInput),
        amountNeedsCheck: Boolean(ocr.amountNeedsCheck),
        gstUnsure: Boolean(ocr.gstUnsure),
        gstTotalMismatch: Boolean(ocr.gstTotalMismatch),
        lineItemTotalMismatch: Boolean(ocr.lineItemTotalMismatch),
        lineItemMismatchWarning: ocr.lineItemMismatchWarning || "",
        lowConfidence: Boolean(ocr.lowConfidence),
        confidence: ocr.confidence || "",
        approveBlocked: Boolean(ocr.approveBlocked),
        approveBlockReason: ocr.approveBlockReason || "",
        fuelPriceOutOfRange: Boolean(ocr.fuelPriceOutOfRange),
        dieselPumpCheck: ocr.dieselPumpCheck || null,
        creditNote: Boolean(ocr.creditNote),
        vendorMatch: ocr.vendorMatch || null,
        abnEntityMatch: ocr.abnEntityMatch || null,
        offerAsIncome: Boolean(ocr.offerAsIncome),
        ocrError: ocr.ocrError || "",
        ocrSource: ocr.ocrSource || "",
        reshoot: Boolean(ocr.reshoot),
        travelAllowance: ocr.travelAllowance || null,
        notes: notes || "",
      },
    };
  }

  function refreshAllIsBlocked() {
    if (window.__haulageForceLiveRefresh) return false;
    return (
      Boolean(window.__haulageSkipNextRefreshAll) ||
      Number(window.__haulageBlockRefreshAll) > Date.now()
    );
  }

  function installQuietRefreshAll() {
    const current = window.refreshAll;
    if (typeof current !== "function" || current.__haulageQuietSkip) return;
    async function skipped() {
      if (window.__haulageForceLiveRefresh) return current.apply(this, arguments);
      if (Number(window.__haulageBlockRefreshAll) > Date.now()) return;
      if (window.__haulageSkipNextRefreshAll) {
        window.__haulageSkipNextRefreshAll = false;
        return;
      }
      return current.apply(this, arguments);
    }
    skipped.__haulageQuietSkip = true;
    window.refreshAll = skipped;
  }

  function isUsableSummary(s) {
    return Boolean(s && s.income && typeof s.income === "object" && s.expenses && s.taxEstimate);
  }

  function isUsableReport(r) {
    return Boolean(r && r.summary && isUsableSummary(r.summary));
  }

  function isUsableForecast(f) {
    return Boolean(
      f &&
        f.projected &&
        typeof f.projected === "object" &&
        typeof f.projected.income !== "undefined" &&
        Array.isArray(f.scenarios) &&
        f.yearProgress
    );
  }

  function isQuietWindowActive() {
    // Number(undefined) is NaN; NaN <= Date.now() is false, which would
    // leave the quiet stub on forever. Require a real future deadline.
    return Number(window.__haulageQuietUntil) > Date.now();
  }

  function scheduleTotalsSyncAfterQuiet() {
    const wait = Math.max(0, Number(window.__haulageQuietUntil) - Date.now()) + 250;
    clearTimeout(window.__haulageTotalsSyncTimer);
    window.__haulageTotalsSyncTimer = setTimeout(() => {
      if (typeof window.refreshEofyLive === "function") {
        void window.refreshEofyLive();
      }
    }, wait);
  }

  function quietUiAfterScanSave() {
    window.__haulageQuietUntil = Date.now() + 30000;
    window.__haulageBlockRefreshAll = Date.now() + 30000;
    // app.js always awaits refreshAll() after a scan. That refetch + gallery
    // rebuild freezes Android after "OCR finished" even though the file saved.
    window.__haulageSkipNextRefreshAll = true;
    installQuietRefreshAll();
    // Still refresh /summary and /forecast after the quiet window so dashboard
    // pies and Forecast projected totals / scenarios sync.
    scheduleTotalsSyncAfterQuiet();
  }

  function patchRenderStats() {
    const orig = window.renderStats;
    if (typeof orig !== "function" || orig.__haulageSummaryGuard) return;
    function guarded() {
      const s = window.state && window.state.summary;
      if (window.state && !isUsableSummary(s)) return;
      try {
        const result = orig.apply(this, arguments);
        if (typeof window.__haulageRenderDashboardAwaiting === "function") {
          window.__haulageRenderDashboardAwaiting();
        }
        return result;
      } catch (err) {
        if (typeof console !== "undefined") console.warn("renderStats skipped:", err);
      }
    }
    guarded.__haulageSummaryGuard = true;
    window.renderStats = guarded;
  }

  function patchRenderReport() {
    const orig = window.renderReport;
    if (typeof orig !== "function" || orig.__haulageSummaryGuard) return;
    function guarded() {
      const r = window.state && window.state.report;
      if (window.state && r && !isUsableReport(r)) return;
      try {
        return orig.apply(this, arguments);
      } catch (err) {
        if (typeof console !== "undefined") console.warn("renderReport skipped:", err);
      }
    }
    guarded.__haulageSummaryGuard = true;
    window.renderReport = guarded;
  }

  function patchRenderForecast() {
    const orig = window.renderForecast;
    if (typeof orig !== "function" || orig.__haulageForecastGuard) return;
    function guarded() {
      const f = window.state && window.state.forecast;
      // app.js keeps `state` in script scope (not window.state). Only skip
      // when we can see an unusable payload; otherwise call the original.
      if (window.state && !isUsableForecast(f)) return;
      try {
        return orig.apply(this, arguments);
      } catch (err) {
        if (typeof console !== "undefined") console.warn("renderForecast skipped:", err);
      }
    }
    guarded.__haulageForecastGuard = true;
    window.renderForecast = guarded;
  }

  function restoreForecast(prevForecast) {
    if (!window.state) return;
    if (isUsableForecast(window.state.forecast)) return;
    if (isUsableForecast(prevForecast)) {
      window.state.forecast = prevForecast;
    } else if (lastForecastBody) {
      try {
        window.state.forecast = JSON.parse(lastForecastBody);
      } catch {
        /* keep the incomplete payload */
      }
    }
    if (isUsableForecast(window.state.forecast) && typeof window.renderForecast === "function") {
      window.renderForecast();
    }
  }

  function patchLoadForecast() {
    const orig = window.loadForecast;
    if (typeof orig !== "function" || orig.__haulageForecastGuard) return;
    async function patched() {
      const prev = window.state && window.state.forecast;
      try {
        await orig.apply(this, arguments);
      } catch (err) {
        restoreForecast(prev);
        return;
      }
      restoreForecast(prev);
    }
    patched.__haulageForecastGuard = true;
    window.loadForecast = patched;
  }

  function patchRefreshEofyLive() {
    const orig = window.refreshEofyLive;
    if (typeof orig !== "function" || orig.__haulageSummaryGuard) return;
    async function patched() {
      const prevSummary = window.state && window.state.summary;
      const prevReport = window.state && window.state.report;
      const prevForecast = window.state && window.state.forecast;
      try {
        await orig.apply(this, arguments);
      } catch (err) {
        if (window.state) {
          if (!isUsableSummary(window.state.summary) && isUsableSummary(prevSummary)) {
            window.state.summary = prevSummary;
          }
          if (window.state.report && !isUsableReport(window.state.report) && isUsableReport(prevReport)) {
            window.state.report = prevReport;
          }
          if (window.state.forecast && !isUsableForecast(window.state.forecast) && isUsableForecast(prevForecast)) {
            window.state.forecast = prevForecast;
          }
        }
        restoreForecast(prevForecast);
        if (isUsableSummary(window.state && window.state.summary)) {
          if (typeof window.renderStats === "function") window.renderStats();
          return;
        }
        throw err;
      }
      if (window.state && !isUsableSummary(window.state.summary)) {
        if (isUsableSummary(prevSummary)) window.state.summary = prevSummary;
        else if (lastSummaryBody) {
          try {
            window.state.summary = JSON.parse(lastSummaryBody);
          } catch {
            /* keep the incomplete payload */
          }
        }
        if (isUsableSummary(window.state.summary) && typeof window.renderStats === "function") {
          window.renderStats();
        }
      }
      if (window.state && window.state.report && !isUsableReport(window.state.report) && isUsableReport(prevReport)) {
        window.state.report = prevReport;
      }
      restoreForecast(prevForecast);
    }
    patched.__haulageSummaryGuard = true;
    patched.__haulageQuietPatch = true;
    window.refreshEofyLive = patched;
  }

  function isQuietHeavyForecastGet(url, method) {
    if (!isQuietWindowActive()) return false;
    if (String(method || "GET").toUpperCase() !== "GET") return false;
    // Do not stub /summary or /forecast with { ok: true, quiet: true } —
    // that crashes renderStats (assessableTotal) and renderForecast
    // (projected.income / scenarios) and leaves the cards empty.
    return /\/api\/(?:haulage|suite)\/forecast(\?|$)/.test(String(url || ""));
  }

  function isSummaryGet(url, method) {
    return String(method || "GET").toUpperCase() === "GET" && /\/api\/(?:haulage|suite)\/summary(\?|$)/.test(String(url || ""));
  }

  function isReportGet(url, method) {
    return String(method || "GET").toUpperCase() === "GET" && /\/api\/(?:haulage|suite)\/report(\?|$)/.test(String(url || ""));
  }

  function isForecastGet(url, method) {
    const u = String(url || "");
    return String(method || "GET").toUpperCase() === "GET" && /\/api\/(?:haulage|suite)\/forecast(\?|$)/.test(u);
  }

  function cachedQuietForecastResponse(url) {
    const u = String(url || "");
    if (/\/report(\?|$)/.test(u) && lastReportBody) {
      return new Response(lastReportBody, {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (/\/api\/(?:haulage|suite)\/forecast(\?|$)/.test(u) && lastForecastBody) {
      return new Response(lastForecastBody, {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    // Never invent an empty { ok: true, quiet: true } body for totals APIs.
    return null;
  }

  let lastRecordsBody = null;
  let lastSummaryBody = null;
  let lastReportBody = null;
  let lastForecastBody = null;
  let recordsEpoch = 0;

  function isRecordsGet(url, method) {
    return String(method || "GET").toUpperCase() === "GET" && /\/api\/(?:haulage|suite)\/records(\?|$)/.test(String(url || ""));
  }

  function isLedgerMutation(url, method) {
    const m = String(method || "GET").toUpperCase();
    const u = String(url || "");
    if (m === "POST") {
      return /\/(?:receipts\/[^/]+\/confirm|receipts\/manual|expenses|income)(?:\?|$)/.test(u);
    }
    if (m === "PUT") return /\/(?:expenses|income)\/[^/]+(?:\?|$)/.test(u);
    if (m === "DELETE") return /\/(?:expenses|income|receipts)\/[^/]+(?:\?|$)/.test(u);
    return false;
  }

  function bumpRecordsEpoch() {
    recordsEpoch += 1;
    lastRecordsBody = null;
    window.__haulageRecordsEpoch = recordsEpoch;
  }

  function liveRecordsFetchOptions(options) {
    const opts = Object.assign({}, options || {});
    const headers = Object.assign({}, opts.headers || {});
    headers["X-Haulage-Live-Records"] = "1";
    opts.headers = headers;
    opts.cache = "no-store";
    opts.credentials = opts.credentials || "same-origin";
    return opts;
  }

  /**
   * Add receipt must see the file that was just saved. The quiet window after
   * a scan otherwise replays the previous /records body, so the gallery stays
   * empty until the app is restarted.
   */
  function recordsGetUsesLiveBody(url, method, options, liveFlag) {
    if (!isRecordsGet(url, method)) return false;
    if (liveFlag) return true;
    const headers = options && options.headers;
    if (!headers) return false;
    if (typeof headers.get === "function") {
      return headers.get("X-Haulage-Live-Records") === "1" || headers.get("x-haulage-live-records") === "1";
    }
    return headers["X-Haulage-Live-Records"] === "1" || headers["x-haulage-live-records"] === "1";
  }

  function quietRecordsResponse() {
    return new Response(
      lastRecordsBody ||
        JSON.stringify({
          profile: {},
          income: [],
          expenses: [],
          receipts: [],
          vendors: [],
        }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }

  let dupPromptPromise = null;
  let dupAckKey = "";

  function duplicatePromptKey(data) {
    const o = (data && data.ocrResult) || {};
    const matches = (data && data.matches) || [];
    const amount = o.amount ?? o.grossTotal ?? (matches[0] && matches[0].amount) ?? "";
    const date = o.date || (matches[0] && matches[0].date) || "";
    return `${date}|${amount}|${matches.map((m) => m.id).join(",")}`;
  }

  /** Modal: possible duplicate detected — Continue or Cancel. At most once per scan. */
  function promptDuplicateContinue(data) {
    const key = duplicatePromptKey(data);
    if (key && key === dupAckKey) return Promise.resolve(true);
    if (dupPromptPromise) return dupPromptPromise;
    dupPromptPromise = new Promise((resolve) => {
      const existing = document.getElementById("enh-dup-modal");
      if (existing) existing.remove();

      const matches = (data && data.matches) || [];
      const o = (data && data.ocrResult) || {};
      const matchRows = matches
        .slice(0, 5)
        .map(
          (m) =>
            `<li><strong>${esc(m.vendor || "—")}</strong> · ${esc(fmtDateShort(m.date))} · ${fmt(m.amount)} <span class="muted">(${esc(m.source)})</span></li>`
        )
        .join("");

      const modal = document.createElement("div");
      modal.id = "enh-dup-modal";
      modal.className = "enh-dup-modal";
      modal.__dupResolve = resolve;
      modal.innerHTML = `
        <div class="enh-dup-backdrop" data-dup-cancel></div>
        <div class="enh-dup-card" role="dialog" aria-modal="true" aria-labelledby="enh-dup-title">
          <h3 id="enh-dup-title">Possible duplicate detected</h3>
          <p>possible duplicate detected, do you wish to continue with the upload?</p>
          <p class="muted">A saved entry already has this amount on the same day. The shop name can differ. Continuing adds another copy.</p>
          <ul class="enh-dup-matches">${matchRows || "<li class='muted'>Same day and amount</li>"}</ul>
          <p class="enh-dup-scan muted">Scanned: <strong>${esc(o.vendor || o.entity || "—")}</strong> · ${esc(fmtDateShort(o.date))} · ${fmt(o.amount ?? o.grossTotal)}</p>
          <div class="enh-dup-actions">
            <button type="button" class="btn secondary" data-dup-cancel>Cancel upload</button>
            <button type="button" class="btn primary" data-dup-continue>Continue upload</button>
          </div>
        </div>`;
      document.body.appendChild(modal);

      const finish = (value) => {
        if (modal.__dupResolve !== resolve) return;
        modal.__dupResolve = null;
        modal.remove();
        if (value && key) dupAckKey = key;
        resolve(value);
      };
      modal.querySelectorAll("[data-dup-cancel]").forEach((el) => {
        el.addEventListener("click", () => finish(false));
      });
      modal.querySelector("[data-dup-continue]")?.addEventListener("click", () => finish(true));
    }).finally(() => {
      dupPromptPromise = null;
    });
    return dupPromptPromise;
  }

  function isLedgerSavePost(url, method) {
    if (String(method || "GET").toUpperCase() !== "POST") return false;
    const path = String(url || "").split("?")[0];
    return (
      /\/api\/(?:haulage|suite)\/expenses$/.test(path) ||
      /\/api\/(?:haulage|suite)\/income$/.test(path) ||
      /\/api\/(?:haulage|suite)\/receipts\/manual$/.test(path) ||
      /\/api\/(?:haulage|suite)\/receipts\/[^/]+\/confirm$/.test(path)
    );
  }

  /** Ask before a second ledger row is saved. Continue retries with forceDuplicate. */
  async function settleDuplicateSave(url, options, res) {
    let data = null;
    try {
      data = await res.clone().json();
    } catch {
      return res;
    }
    if (!data || !data.possibleDuplicate) return res;
    const proceed = await promptDuplicateContinue(data);
    if (!proceed) {
      const cancelBody = {
        error: "Not saved — that date and amount is already in the ledger.",
        possibleDuplicate: true,
        code: "POSSIBLE_DUPLICATE",
      };
      if (!/\/confirm(\?|$)/.test(String(url || "")) && typeof window.toast === "function") {
        window.toast(cancelBody.error);
      }
      return new Response(JSON.stringify(cancelBody), {
        status: 409,
        headers: { "Content-Type": "application/json" },
      });
    }
    let bodyObj = null;
    try {
      bodyObj = JSON.parse(options && options.body);
    } catch {
      return res;
    }
    bodyObj.forceDuplicate = true;
    return origFetch(url, {
      method: "POST",
      credentials: (options && options.credentials) || "same-origin",
      headers: {
        ...((options && options.headers) || {}),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(bodyObj),
    });
  }

  // --- Capture enriched scan responses by wrapping fetch ------------------
  // Also intercepts possible-duplicate responses and prompts before saving.
  // Network failures on /api/haulage get a clear message (hosted vs local) and
  // one short retry — app.js otherwise always says "npm start" / localhost.
  const origFetch = window.fetch;

  function isLocalDevHost() {
    const h = String(window.location.hostname || "");
    return h === "localhost" || h === "127.0.0.1" || h === "[::1]";
  }

  function isHaulageApiUrl(url) {
    return Boolean(url && /\/api\/haulage(?:\/|$|\?)/.test(String(url)));
  }

  function isAppApiUrl(url) {
    return Boolean(url && /\/api\/(?:haulage|suite)(?:\/|$|\?)/.test(String(url)));
  }

  /** GET /forecast fires when Forecast or EOFY opens — do not auto-modal. */
  function isBrowseSafePaymentGate(method, url) {
    const m = String(method || "GET").toUpperCase();
    if (m !== "GET") return false;
    const u = String(url || "");
    return /\/api\/(?:haulage|suite)\/forecast(?:\/|\?|$)/.test(u);
  }

  function fetchRequestMethod(args, options) {
    if (options && options.method) return String(options.method).toUpperCase();
    const req = args && args[0];
    if (req && typeof req === "object" && req.method) return String(req.method).toUpperCase();
    return "GET";
  }

  function networkErrorMessage() {
    if (window.location.protocol === "file:") {
      return "Open the app at http://localhost:3000/haulage/ — not as a local file.";
    }
    if (isLocalDevHost()) {
      return `Network error — start the server (npm start) and open http://localhost:${window.location.port || 3000}/haulage/`;
    }
    return "Network error — check your connection and try again. If the site was idle, wait a moment and retry (the server may be waking up).";
  }

  function networkErrorResponse() {
    return new Response(JSON.stringify({ error: networkErrorMessage() }), {
      status: 503,
      headers: { "Content-Type": "application/json" },
    });
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function haulageFetchWithRetry(run) {
    const waits = [0, 800, 1600];
    let lastErr = null;
    for (let attempt = 0; attempt < waits.length; attempt += 1) {
      if (waits[attempt]) {
        if (typeof setOcrProgressPhase === "function") setOcrProgressPhase("retrying");
        await sleep(waits[attempt]);
      }
      try {
        return await run();
      } catch (err) {
        if (err && err.name === "AbortError") throw err;
        lastErr = err;
      }
    }
    if (lastErr && lastErr.name === "AbortError") throw lastErr;
    return networkErrorResponse();
  }

  window.fetch = async function (...args) {
    if (typeof args[0] === "string") {
      const rewritten = rewriteSuiteApiUrl(args[0]);
      if (rewritten !== args[0]) args[0] = rewritten;
    }
    let url = typeof args[0] === "string" ? args[0] : args[0] && args[0].url;
    let options = withSuiteProductHeader(args[1] || {});
    if (args[0] !== url || args[1] !== options) {
      args = [args[0], options];
    }
    const fetchMethod = String(
      options.method || (args[0] && typeof args[0] === "object" && args[0].method) || "GET"
    ).toUpperCase();
    const isLedgerWrite =
      fetchMethod === "POST" &&
      url &&
      /\/(?:receipts\/[^/]+\/confirm|receipts\/manual|expenses|income)(?:\?|$)/.test(String(url));
    const isLedgerDelete =
      fetchMethod === "DELETE" &&
      url &&
      /\/(?:expenses|income|receipts)\/[^/]+(?:\?|$)/.test(String(url));
    const isLedgerEdit =
      fetchMethod === "PUT" &&
      url &&
      /\/(?:expenses|income)\/[^/]+(?:\?|$)/.test(String(url));
    const ledgerMutation = Boolean(isLedgerWrite || isLedgerDelete || isLedgerEdit || isLedgerMutation(url, fetchMethod));
    const recordsEpochAtStart = isRecordsGet(url, fetchMethod) ? recordsEpoch : null;
    if (ledgerMutation) {
      window.__haulageBlockRefreshAll = 0;
      window.__haulageSkipNextRefreshAll = false;
      window.__haulageQuietUntil = 0;
      window.__haulageForceLiveRefresh = true;
      window.__haulageLiveRecords = true;
    }
    if (isQuietHeavyForecastGet(url, fetchMethod)) {
      const cached = cachedQuietForecastResponse(url);
      if (cached) return cached;
    }
    if (
      refreshAllIsBlocked() &&
      isRecordsGet(url, fetchMethod) &&
      !recordsGetUsesLiveBody(url, fetchMethod, options, window.__haulageLiveRecords)
    ) {
      return quietRecordsResponse();
    }
    // Inject cash / no-receipt flags from the manual expense form (app.js
    // builds its own payload and does not read these checkboxes).
    // Also ensure Profile presets land on expense saves when forms still have
    // HTML defaults (work-use 100 / weak category).
    if (
      url &&
      (/\/receipts\/manual(\?|$)/.test(url) ||
        /\/receipts\/[^/]+\/confirm(\?|$)/.test(url) ||
        /\/expenses(\?|$)/.test(url)) &&
      String(options.method || "GET").toUpperCase() === "POST" &&
      typeof options.body === "string"
    ) {
      try {
        const bodyObj = JSON.parse(options.body);
        const isIncomeConfirm =
          /\/confirm(\?|$)/.test(url) && bodyObj.purpose === "income";
        if (!isIncomeConfirm) {
          const cashEl = document.querySelector(
            "#manual-receipt-form [name=cashTransaction], #manual-cash-transaction"
          );
          const noReceiptEl = document.querySelector(
            "#manual-receipt-form [name=noReceipt], #manual-no-receipt"
          );
          const vendingEl = document.querySelector(
            "#manual-receipt-form [name=vendingMachine], #manual-vending-machine"
          );
          if (/\/receipts\/manual(\?|$)/.test(url)) {
            if (cashEl) bodyObj.cashTransaction = Boolean(cashEl.checked);
            if (noReceiptEl) bodyObj.noReceipt = Boolean(noReceiptEl.checked);
            if (vendingEl) bodyObj.vendingMachine = Boolean(vendingEl.checked);
          }

          const presets = (window.__haulageUser && window.__haulageUser.presets) || {};
          const presetWork = Number(presets.defaultWorkUsePercent);
          const presetCat = String(presets.defaultCategory || "").trim();
          const carIds = new Set([
            "vehicle_car",
            "fuel",
            "repairs_maintenance",
            "tyres",
            "registration_insurance",
            "parking_tolls",
          ]);
          const cat = String(bodyObj.category || "").trim();
          if (!carIds.has(cat)) {
            const formWork =
              document.querySelector("#scan-confirm-work") ||
              document.querySelector("#manual-receipt-form [name=workUsePercent]");
            const fromPreset =
              formWork && formWork.dataset && formWork.dataset.fromProfilePreset === "1";
            if (
              Number.isFinite(presetWork) &&
              presetWork >= 0 &&
              presetWork <= 100 &&
              (fromPreset ||
                bodyObj.workUsePercent == null ||
                bodyObj.workUsePercent === "")
            ) {
              bodyObj.workUsePercent = Math.round(presetWork);
            }
            const weak = !cat || cat === "other_work" || cat === "other";
            if (weak && presetCat) {
              bodyObj.category = presetCat;
            }
          }
        }
        options = {
          ...options,
          body: JSON.stringify(bodyObj),
          headers: {
            "Content-Type": "application/json",
            ...(options.headers || {}),
          },
        };
        args = [url, options];
      } catch {
        /* leave body as-is */
      }
    }

    const runScanOrPassthrough = async () => {
      if (url && /\/receipts\/scan(\?|$)/.test(url)) {
        let bodyStr = typeof options.body === "string" ? options.body : "";
        if (bodyStr) {
          bodyStr = injectReceiptTypeIntoScanJson(bodyStr);
          options = { ...(options || {}), body: bodyStr };
        } else if (typeof FormData !== "undefined" && options && options.body instanceof FormData) {
          const receiptType = pendingCameraReceiptType();
          if (receiptType && !options.body.has("receiptType")) options.body.append("receiptType", receiptType);
        }
        let meta = peekScanJsonMeta(bodyStr);
        // Prefer FormData for PDFs (stashed File) or large JSON base64 bodies.
        let fetchOpts = { credentials: "same-origin", ...(options || {}) };
        const stashedPdf = pendingScanFile;
        let scanFileForRetry = null;
        if (stashedPdf) {
          try {
            scanFileForRetry = stashedPdf;
            fetchOpts = {
              ...fetchOpts,
              body: await buildScanFormDataFromFile(stashedPdf, meta),
            };
            if (fetchOpts.headers) {
              const headers = { ...(fetchOpts.headers || {}) };
              delete headers["Content-Type"];
              delete headers["content-type"];
              fetchOpts.headers = headers;
            }
            bodyStr = "";
            pendingScanFile = null;
          } catch {
            /* fall through to JSON / conversion */
          }
        } else if (bodyStr && bodyStr.length >= MULTIPART_SCAN_MIN) {
          try {
            const form = await jsonScanBodyToFormData(bodyStr);
            if (form) {
              fetchOpts = { ...fetchOpts, body: form };
              if (fetchOpts.headers) {
                const headers = { ...(fetchOpts.headers || {}) };
                delete headers["Content-Type"];
                delete headers["content-type"];
                fetchOpts.headers = headers;
              }
              bodyStr = "";
            }
          } catch {
            /* keep JSON body */
          }
        }

        const isolateStubRe = /JVBERi0xLjEKdHJhaWxlcjw8Pj4KJSVFT0YK/;
        const sendingStubJson =
          typeof fetchOpts.body === "string" && isolateStubRe.test(fetchOpts.body);
        if (sendingStubJson) {
          return new Response(
            JSON.stringify({
              error:
                "That PDF did not upload — the original remittance was not saved. Try Upload file again, or take a photo of the page.",
              code: "PDF_STUB",
            }),
            { status: 400, headers: { "Content-Type": "application/json" } }
          );
        }

        const purpose = meta.purpose;
        const initialPhase = meta.forceDuplicate ? "rereading" : "reading";
        // PDFs used to wait on raster OCR; they now save on the text layer first.
        const looksPdf =
          /application\/pdf/i.test(bodyStr) ||
          /\.pdf"/i.test(String(bodyStr).slice(-400)) ||
          (typeof FormData !== "undefined" && fetchOpts.body instanceof FormData);
        let scanTimeoutId = null;
        let scanProgressStopped = false;
        const previousAbort = ocrProgress.abortController;
        const controller = new AbortController();
        if (previousAbort && previousAbort !== controller) {
          try {
            previousAbort.abort();
          } catch {
            /* previous scan */
          }
        }
        ocrProgress.abortController = controller;
        const prevSignal = fetchOpts.signal;
        if (prevSignal && prevSignal !== controller.signal) {
          if (prevSignal.aborted) controller.abort();
          else prevSignal.addEventListener("abort", () => controller.abort(), { once: true });
        }
        fetchOpts.signal = controller.signal;
        ocrProgress.startedAt = null;
        latest = null;
        const timeoutMs = looksPdf ? PDF_SCAN_TIMEOUT_MS : 55000;

        try {
          scanTimeoutId = setTimeout(() => {
            try {
              controller.abort();
            } catch {
              /* ignore */
            }
          }, timeoutMs);

          startOcrProgress(purpose, initialPhase);
          // Let the first paint + spinner start before the upload work.
          await yieldToUi();
          paintOcrProgress();
          let res = await origFetch.call(this, url, fetchOpts);
          let status = res.status;
          let data = null;
          try {
            // Fully consume the body (no clone/tee) so a duplicate re-POST is
            // never blocked on an unread response stream.
            data = await res.json();
          } catch {
            stopOcrProgress();
            return new Response("{}", {
              status,
              headers: { "Content-Type": "application/json" },
            });
          }

          if (data && data.possibleDuplicate && !meta.forceDuplicate) {
            setOcrProgressPhase("awaiting-duplicate");
            const proceed = await promptDuplicateContinue(data);
            if (!proceed) {
              stopOcrProgress({ silent: true });
              return new Response(
                JSON.stringify({
                  error: "Upload cancelled — possible duplicate detected.",
                }),
                { status: 409, headers: { "Content-Type": "application/json" } }
              );
            }
            meta = { ...meta, forceDuplicate: true };
            setOcrProgressPhase("rereading");
            await yieldToUi();
            // Do not reuse apiWithTimeout's AbortSignal — time spent on the
            // duplicate modal would otherwise abort this second OCR pass.
            const retryController = new AbortController();
            ocrProgress.abortController = retryController;
            const retryTimeout = setTimeout(() => {
              try {
                retryController.abort();
              } catch {
                /* ignore */
              }
            }, PDF_SCAN_TIMEOUT_MS);
            try {
              let retryBody = fetchOpts.body;
              if (scanFileForRetry) {
                retryBody = await buildScanFormDataFromFile(scanFileForRetry, {
                  ...meta,
                  forceDuplicate: true,
                });
              } else if (retryBody && typeof FormData !== "undefined" && retryBody instanceof FormData) {
                const form = new FormData();
                for (const [k, v] of retryBody.entries()) {
                  if (k === "forceDuplicate") continue;
                  form.append(k, v);
                }
                form.append("forceDuplicate", "true");
                retryBody = form;
              } else if (typeof options.body === "string") {
                // Patch JSON without re-stringifying the multi-MB payload.
                const raw = options.body;
                if (/"forceDuplicate"\s*:/.test(raw)) {
                  retryBody = raw.replace(/"forceDuplicate"\s*:\s*(false|true)/, '"forceDuplicate":true');
                } else {
                  retryBody = raw.replace(/\}\s*$/, ',"forceDuplicate":true}');
                }
              }
              res = await origFetch(url, {
                method: "POST",
                credentials: fetchOpts.credentials || "same-origin",
                headers:
                  retryBody instanceof FormData
                    ? undefined
                    : {
                        "Content-Type": "application/json",
                        ...(fetchOpts.headers || {}),
                      },
                body: retryBody,
                signal: retryController.signal,
              });
              status = res.status;
              try {
                data = await res.json();
              } catch {
                data = null;
              }
            } finally {
              clearTimeout(retryTimeout);
            }
          }

          if (data && data.receipt) {
            const mimeType = (data.receipt && data.receipt.mimeType) || "";
            const ocr = data.ocrResult || {};
            latest = {
              breakdown: data.componentBreakdown || [],
              compliance: data.compliance || null,
              payPeriod: data.payPeriod || null,
              travelAllowance:
                (data.ocrResult && data.ocrResult.travelAllowance) || data.travelAllowance || null,
              vendorMatch: ocr.vendorMatch || null,
              categorySource: ocr.categorySource || null,
              suggestedCategory: ocr.suggestedCategory || null,
              vendorAbn: ocr.vendorAbn || null,
              vendor: ocr.vendor || ocr.entity || null,
              amount: ocr.amount ?? null,
              date: ocr.date || null,
              vendorNeedsInput: Boolean(ocr.vendorNeedsInput) || !(ocr.vendor || ocr.entity),
              dateNeedsInput: Boolean(ocr.dateNeedsInput) || !ocr.date,
              creditNote: Boolean(ocr.creditNote),
              documentKind: ocr.documentKind || "",
              gstRegistered: ocr.gstRegistered === true,
              gstRegistrationUnknown: ocr.gstRegistrationUnknown === true || ocr.gstRegistered == null,
              gstSupplierBadge: ocr.gstSupplierBadge || data.gstSupplierBadge || null,
              gstAmount: ocr.gstAmount ?? ocr.gst ?? null,
              suggestedCategoryLabel: ocr.suggestedCategoryLabel || "",
              fuelTaxCredit: ocr.fuelTaxCredit || null,
              fuelType: ocr.fuelType || "",
              dieselLitres: ocr.dieselLitres || null,
              dieselPumpCheck: ocr.dieselPumpCheck || null,
              approveBlocked: Boolean(ocr.approveBlocked),
              approveBlockReason: ocr.approveBlockReason || "",
              lowConfidence: Boolean(ocr.lowConfidence),
              lineItems: Array.isArray(ocr.lineItems) ? ocr.lineItems : [],
              vendorUnidentifiedMessage:
                ocr.vendorUnidentifiedMessage ||
                "Vendor name cannot be identified — can you add the name of the vendor/shop this receipt is from?",
              taxWithheld: Number(ocr.taxWithheld || ocr.paygWithheld) || null,
              purpose,
              receiptId: data.receipt && data.receipt.id,
              isPdf:
                /pdf/i.test(mimeType) || /\.pdf$/i.test(String((data.receipt && data.receipt.filename) || "")),
              token: `${Date.now()}-${Math.random()}`,
            };
            if (ocr.fuelTaxCredit && !document.body.classList.contains("gotax-suite")) {
              const box = document.getElementById(purpose === "income" ? "income-scan-result" : "scan-result");
              if (box && !box.querySelector("[data-ftc]") && typeof window.haulageRenderFuelTaxCredit === "function") {
                window.haulageRenderFuelTaxCredit(box, ocr.fuelTaxCredit);
              }
            }
            // After a successful upload, refresh entitlements so the halfway Pro prompt can fire once.
            quietUiAfterScanSave();
            if (typeof window.haulageRefreshBilling === "function") {
              setTimeout(() => {
                if (typeof window.haulageRefreshBilling === "function") {
                  void window.haulageRefreshBilling();
                }
              }, 1500);
            }
            if (data.ocrPending && data.receipt && data.receipt.id) {
              scheduleDeferredScanPoll(data.receipt.id, purpose);
            }
          }

          // Soft freemium gate: upload quota (402) — toast + upgrade hint, do not brick mid-OCR review.
          if (status === 402 && data && data.code === "UPLOAD_LIMIT") {
            const rem =
              data.entitlements && data.entitlements.uploadsRemaining != null
                ? data.entitlements.uploadsRemaining
                : 0;
            const msg =
              data.error ||
              `Free plan upload limit reached (${rem} left this month). Upgrade to Pro (${fallbackMonthlyPrice()} or ${fallbackYearlyPrice()}) for unlimited scans.`;
            if (typeof window.toast === "function") window.toast(msg);
            if (typeof window.haulagePromptUpgrade === "function") {
              window.haulagePromptUpgrade(data);
            }
          }
          const scanOcr = (data && data.ocrResult) || {};
          const hintedTotals = (data && data.detectedTotals) || [];
          const hintedPrimary = (hintedTotals.find((row) => row && row.primary) || hintedTotals[0] || {}).amount;
          const hintedValues = [hintedPrimary, scanOcr.amount, scanOcr.grossTotal, scanOcr.netPay];
          const hintedTotal = hintedValues.find((value) => {
            const n = Number(value);
            return Number.isFinite(n) && n !== 0;
          });
          const scanNotes = String(scanOcr.notes || scanOcr.ocrError || "");
          const complianceNotes = String((scanOcr.compliance && scanOcr.compliance.summary) || "");
          stopOcrProgress({
            amount: hintedTotal,
            pending: Boolean(data && data.ocrPending) || Boolean(scanOcr.ocrPending),
            reshoot:
              Boolean(scanOcr.reshoot) ||
              (scanOcr.ocrSource === "unreadable" &&
                /too blurry\/faded to read/i.test(`${scanNotes}\n${complianceNotes}`)),
            notes: `${scanNotes}\n${complianceNotes}`,
          });
          scanProgressStopped = true;
          await yieldToUi();
          await new Promise((resolve) => setTimeout(resolve, 40));
          return new Response(JSON.stringify(slimClientScanPayload(data == null ? {} : data)), {
            status,
            headers: { "Content-Type": "application/json" },
          });
        } finally {
          if (scanTimeoutId) clearTimeout(scanTimeoutId);
          pendingScanFile = null;
          scanFileForRetry = null;
          if (!scanProgressStopped) stopOcrProgress();
        }
      }

      // Soft gate for paid features. GET /forecast is browse-safe so opening
      // Forecast or EOFY (which refreshes forecast) does not pop the modal.
      const res = await origFetch.apply(this, args);
      if (res && res.ok && ledgerMutation) {
        bumpRecordsEpoch();
        window.__haulageBlockRefreshAll = 0;
        window.__haulageSkipNextRefreshAll = false;
        window.__haulageQuietUntil = 0;
        window.__haulageForceLiveRefresh = true;
        window.__haulageLiveRecords = true;
        if (typeof window.haulageRefreshAlerts === "function") {
          void window.haulageRefreshAlerts();
        }
        if (typeof window.__haulageRenderDashboardAwaiting === "function") {
          try {
            window.__haulageRenderDashboardAwaiting();
          } catch {
            /* banners refresh on the next paint */
          }
        }
      }
      if (res && res.ok && isLedgerWrite) {
        window.__haulageBlockRefreshAll = 0;
        window.__haulageSkipNextRefreshAll = false;
        const scanAmount = document.getElementById("scan-confirm-amount");
        if (scanAmount) scanAmount.value = "";
        const manual = document.getElementById("manual-receipt-form");
        if (manual && manual.elements && manual.elements.amount) manual.elements.amount.value = "";
        const expenseForm = document.getElementById("expense-form");
        if (expenseForm && expenseForm.elements && expenseForm.elements.amount) {
          expenseForm.elements.amount.value = "";
        }
      }
      if (
        recordsEpochAtStart != null &&
        recordsEpochAtStart !== recordsEpoch &&
        isRecordsGet(url, fetchMethod)
      ) {
        const liveRes = await origFetch.call(this, url, liveRecordsFetchOptions(options));
        if (liveRes && liveRes.ok) {
          try {
            lastRecordsBody = await liveRes.clone().text();
          } catch {
            /* keep going with the live body */
          }
        }
        return liveRes;
      }
      if (isLedgerSavePost(url, fetchMethod)) {
        const settled = await settleDuplicateSave(url, options, res);
        if (settled !== res) return settled;
      }
      if (res && res.ok && isRecordsGet(url, fetchMethod)) {
        try {
          lastRecordsBody = await res.clone().text();
        } catch {
          /* keep the previous cache */
        }
      }
      if (res && res.ok && isSummaryGet(url, fetchMethod)) {
        try {
          const text = await res.clone().text();
          const data = JSON.parse(text);
          if (isUsableSummary(data)) lastSummaryBody = text;
        } catch {
          /* keep the previous cache */
        }
      }
      if (res && res.ok && isReportGet(url, fetchMethod)) {
        try {
          const text = await res.clone().text();
          const data = JSON.parse(text);
          if (isUsableReport(data)) lastReportBody = text;
        } catch {
          /* keep the previous cache */
        }
      }
      if (res && res.ok && isForecastGet(url, fetchMethod)) {
        try {
          const text = await res.clone().text();
          const data = JSON.parse(text);
          if (isUsableForecast(data)) lastForecastBody = text;
        } catch {
          /* keep the previous cache */
        }
      }
      try {
        if (res.status === 402 && isAppApiUrl(url)) {
          const data = await res.clone().json();
          const method = fetchRequestMethod(args, options);
          if (window.__haulageTourActive) {
            /* first-run walkthrough — do not pop the Pro gate */
          } else if (isBrowseSafePaymentGate(method, url)) {
            /* let Free users look through the tab */
          } else if (
            data &&
            (data.code === "UPLOAD_LIMIT" || data.code === "PRO_REQUIRED" || data.code === "PRO_PLUS_REQUIRED")
          ) {
            if (typeof window.toast === "function") {
              window.toast(data.error || "Upgrade to Pro to continue.");
            }
            if (typeof window.haulagePromptUpgrade === "function") {
              window.haulagePromptUpgrade(data);
            }
          }
        }
      } catch {
        /* ignore */
      }
      return res;
    };

    if (isAppApiUrl(url)) {
      return haulageFetchWithRetry(() => runScanOrPassthrough.call(this));
    }
    return runScanOrPassthrough.call(this);
  };

  // --- Render the panel into a scan-review box ----------------------------
  function buildPanel(data) {
    const wrap = document.createElement("div");
    wrap.className = "enh-panel";
    wrap.id = "enh-panel";

    const suitePage = document.body && document.body.classList.contains("gotax-suite");
    const rows = (data.breakdown || [])
      .filter((c) => {
        if (!suitePage || !c || c.type !== "line") return true;
        const label = String(c.label || "");
        if (/\$\/|%\s*$|included\s*%|nebuded|%\d/i.test(label)) return false;
        const letters = (label.match(/[A-Za-z]/g) || []).length;
        const symbols = (label.match(/[^A-Za-z0-9\s]/g) || []).length;
        return letters >= 3 && symbols < 3;
      })
      .map((c) => {
        const badge = c.detected === false ? '<span class="enh-badge">estimate</span>' : "";
        const note = c.note ? `<div class="enh-note">${esc(c.note)}</div>` : "";
        return `<tr>
          <td>${esc(c.label)}${badge}${note}</td>
          <td class="enh-amt">${fmt(c.amount)}</td>
        </tr>`;
      })
      .join("");

    const breakdownHtml = rows
      ? `<div class="enh-section">
           <h4>Breakdown by type</h4>
           <table class="enh-breakdown"><tbody>${rows}</tbody></table>
         </div>`
      : "";

    let payPeriodHtml = "";
    const pp = data.payPeriod;
    if (pp && (pp.from || pp.paymentDate)) {
      const line = (labelText, value) =>
        value ? `<div class="enh-pp-row"><span>${labelText}</span><strong>${esc(value)}</strong></div>` : "";
      payPeriodHtml = `<div class="enh-section enh-payperiod">
          <h4>Pay period</h4>
          ${line("Payment date", pp.paymentDateLabel)}
          ${line("Period start", pp.fromLabel)}
          ${line("Period end", pp.toLabel)}
          ${line("Cycle", pp.cycleLabel)}
        </div>`;
    }

    let vendorHtml = "";
    if (data.vendorMatch || data.vendorAbn || data.categorySource) {
      const matchBits = [];
      const panelVendor = cleanScanVendorName(
        data.vendor ||
          (data.vendorMatch && data.vendorMatch.name) ||
          (data.abnEntityMatch && data.abnEntityMatch.entity) ||
          ""
      );
      if (data.vendorMatch) {
        matchBits.push(
          data.vendorMatch.source === "abn"
            ? `Matched known business by ABN (${esc(panelVendor || data.vendorMatch.name || data.vendor || "—")})`
            : `Matched known business by name (${esc(panelVendor || data.vendorMatch.name || data.vendor || "—")})`
        );
      } else if (panelVendor) {
        matchBits.push(`Vendor ${esc(panelVendor)}`);
      }
      if (data.vendorAbn) matchBits.push(`ABN ${esc(data.vendorAbn)}`);
      if (data.categorySource === "business_type") {
        matchBits.push("Category set from business type (ABN / business name)");
      } else if (data.categorySource === "vendor_memory") {
        matchBits.push("Category from previous saves for this business");
      } else if (data.categorySource === "text_heuristic") {
        matchBits.push("Category suggested from receipt wording");
      } else if (data.categorySource === "user_preset") {
        matchBits.push("Category from your Profile default expense category");
      } else if (data.categorySource === "vendor_content") {
        matchBits.push("Category from receipt line items");
      }
      vendorHtml = `<div class="enh-section enh-vendor-match">
          <h4>Business / ABN</h4>
          <p class="muted">${matchBits.join(" · ")}</p>
        </div>`;
    }

    let complianceHtml = "";
    const comp = data.compliance;
    if (comp && (comp.status === "unreadable" || data.ocrSource === "unreadable")) {
      const reshoot = /too blurry\/faded to read/i.test(String(data.notes || data.ocrError || ""));
      complianceHtml = `<div class="enh-section enh-compliance enh-status-breach">
          <h4>${reshoot ? "Photo needs a retake" : "Couldn't read this receipt"}</h4>
          <p>${reshoot ? "Photo is too blurry/faded to read — please retake in good light" : "Try again or enter the amount, date and vendor manually."}</p>
        </div>`;
    } else if (comp) {
      const checks = (comp.checks || [])
        .map(
          (c) =>
            `<li class="enh-check enh-${esc(c.status)}">
               <strong>${esc(c.name)}</strong> ${esc(c.message)}
             </li>`
        )
        .join("");
      const statusFriendly = {
        within_policy: "Within ATO policy",
        needs_review: "Needs review",
        review: "Needs review",
        breach: "Outside the allowance",
        within: "Within ATO policy",
      };
      const actionable = (comp.checks || []).filter(
        (check) => check && check.status && !/^within/.test(String(check.status))
      );
      const totalN = Number(data && data.amount);
      const fieldsReady =
        Number.isFinite(totalN) &&
        totalN !== 0 &&
        data &&
        data.date &&
        !data.dateNeedsInput &&
        (data.vendor || data.entity) &&
        !data.vendorNeedsInput;
      let statusKey = comp.status;
      let statusLabel = comp.statusLabel || statusFriendly[comp.status] || "Checked";
      if (!actionable.length && (fieldsReady || comp.status === "within_policy")) {
        statusKey = "within_policy";
        statusLabel = "Within ATO policy";
      }
      complianceHtml = `<div class="enh-section enh-compliance enh-status-${esc(statusKey)}">
          <h4>ATO compliance — ${esc(statusLabel)}</h4>
          ${checks ? `<ul class="enh-checks">${checks}</ul>` : '<p class="muted">No compliance flags.</p>'}
          <p class="enh-disclaimer">${
            document.body.classList.contains("gotax-suite")
              ? "Indicative check against general ATO individual and small-business standards — not tax advice."
              : "Indicative check against ATO transport-industry standards — not tax advice."
          }</p>
        </div>`;
    }

    let travelHtml = "";
    const ta = data.travelAllowance;
    if (ta && (ta.detected || Number(ta.amount) > 0 || Number(ta.overnightDays) > 0)) {
      const days =
        ta.overnightDays != null
          ? `${ta.overnightDays} day${Number(ta.overnightDays) === 1 ? "" : "s"} / hours`
          : "—";
      const src =
        ta.daysSource === "payslip_days"
          ? "from payslip day count"
          : ta.daysSource === "payslip_hours"
            ? "from payslip hours counter"
            : ta.daysSource === "amount_div_rate"
              ? `estimated ÷ $${Number(ta.ratePerDay || 0).toFixed(2)}/day ATO meal rate`
              : "";
      travelHtml = `<div class="enh-section enh-travel-allowance">
          <h4>Travel / LAFHA allowance</h4>
          <p class="muted"><strong>${esc(days)}</strong>${src ? ` · ${esc(src)}` : ""}</p>
          <p class="muted">Counter only (hours/days on the Travel/LAFHA line) — used on Dashboard and Forecast for LAFHA days claimed vs FY length.</p>
        </div>`;
    }

    const enlargeLabel = data.isPdf ? "Open scanned document" : "Enlarge scanned image";
    wrap.innerHTML = `${vendorHtml}${payPeriodHtml}${travelHtml}${breakdownHtml}${complianceHtml}
      <button type="button" class="btn secondary enh-enlarge">${enlargeLabel}</button>`;
    return wrap;
  }

  /** Inject ABN into income confirm (app.js has no income ABN field). */
  function ensureIncomeAbnField(box) {
    if (!box || latest?.purpose !== "income") return;
    const form = box.querySelector(".scan-confirm-form");
    const entityInput = box.querySelector("#income-confirm-entity");
    if (!form || !entityInput) return;

    let abnInput = box.querySelector("#income-confirm-abn");
    if (!abnInput) {
      const label = document.createElement("label");
      label.className = "enh-income-abn-label";
      label.innerHTML = `ABN (optional)<input type="text" id="income-confirm-abn" inputmode="numeric" placeholder="12 345 678 901" />`;
      const entityLabel = entityInput.closest("label");
      if (entityLabel && entityLabel.parentNode) {
        entityLabel.insertAdjacentElement("afterend", label);
      } else {
        form.insertBefore(label, form.firstChild);
      }
      abnInput = label.querySelector("input");
    }
    if (abnInput && !abnInput.value && latest.vendorAbn) {
      abnInput.value = latest.vendorAbn;
    }
    // Keep entity prefilled from ABN pairing when the confirm form is empty/junk.
    if (entityInput && latest.vendor && (!entityInput.value || /tax\s*invoice|invoice|receipt/i.test(entityInput.value))) {
      entityInput.value = latest.vendor;
    }
  }

  /** Travel / LAFHA allowance day fields on income scan confirm. */
  function ensureIncomeTravelFields(box) {
    if (!box || latest?.purpose !== "income") return;
    const form = box.querySelector(".scan-confirm-form");
    if (!form) return;
    let wrap = box.querySelector("#income-confirm-travel-wrap");
    if (!wrap) {
      wrap = document.createElement("div");
      wrap.id = "income-confirm-travel-wrap";
      wrap.className = "span-2 enh-travel-fields";
      wrap.innerHTML = `
        <label>Living Away from Home days (LAFHA)
          <input type="number" id="income-confirm-overnight-days" step="1" min="0" max="31" placeholder="e.g. 7" />
        </label>
        <p class="muted" style="margin:0">Hours or days on the payslip Travel/LAFHA line (counter only — not the $ paid). Used on Dashboard and Forecast for LAFHA days claimed.</p>`;
      form.appendChild(wrap);
    } else {
      // Migrate older confirm markup that still showed the $ travel field.
      const amtEl = wrap.querySelector("#income-confirm-travel-amount");
      if (amtEl) {
        const lab = amtEl.closest("label");
        if (lab) lab.remove();
      }
      const daysLab = wrap.querySelector("label");
      if (daysLab && !/living away|lafha|total allowances/i.test(daysLab.textContent || "")) {
        const input = wrap.querySelector("#income-confirm-overnight-days");
        const val = input ? input.value : "";
        wrap.innerHTML = `
          <label>Living Away from Home days (LAFHA)
            <input type="number" id="income-confirm-overnight-days" step="1" min="0" max="31" placeholder="e.g. 7" value="${esc(val)}" />
          </label>
          <p class="muted" style="margin:0">Hours or days on the payslip Travel/LAFHA line (counter only — not the $ paid). Used on Dashboard and Forecast for LAFHA days claimed.</p>`;
      } else if (daysLab && /overnight/i.test(daysLab.textContent || "")) {
        // Relabel legacy "overnight" wording without rebuilding the input.
        const input = wrap.querySelector("#income-confirm-overnight-days");
        if (input) {
          const val = input.value || "";
          wrap.innerHTML = `
            <label>Living Away from Home days (LAFHA)
              <input type="number" id="income-confirm-overnight-days" step="1" min="0" max="31" placeholder="e.g. 7" value="${esc(val)}" />
            </label>
            <p class="muted" style="margin:0">Hours or days on the payslip Travel/LAFHA line (counter only — not the $ paid). Used on Dashboard and Forecast for LAFHA days claimed.</p>`;
        }
      }
    }
    const ta = latest && latest.travelAllowance;
    const daysEl = wrap.querySelector("#income-confirm-overnight-days");
    if (ta && daysEl && !daysEl.value && Number(ta.overnightDays) > 0) {
      daysEl.value = String(ta.overnightDays);
    }
  }

  function assignTextIfChanged(node, text) {
    if (!node) return false;
    if (node.textContent === text) return false;
    node.textContent = text;
    return true;
  }

  /**
   * Declutter income scan confirm: keep Gross Pay, GST, Net Pay + LAFHA days.
   * Hide Taxable / Period clutter (and detected-total Taxable chips).
   * Writes are idempotent — rewriting the same label retriggered the observer
   * and froze the tab on "Saving remittance / payslip…".
   */
  function declutterIncomeConfirm(box) {
    if (!box || latest?.purpose !== "income") return;

    box.querySelectorAll(".income-mini-row").forEach((row) => {
      const span = row.querySelector("span");
      if (!span) return;
      const t = (span.textContent || "").trim();
      if (/^taxable/i.test(t) || /^period$/i.test(t)) {
        row.remove();
        return;
      }
      if (/^gross total$/i.test(t)) assignTextIfChanged(span, "Gross Pay");
      if (/^net pay$/i.test(t)) assignTextIfChanged(span, "Net Pay");
      if (/^gst$/i.test(t)) assignTextIfChanged(span, "GST");
    });

    const relabel = (inputId, text) => {
      const input = box.querySelector(`#${inputId}`);
      const label = input && input.closest("label");
      if (!label || !input) return;
      if (label.dataset.enhLabel === text) return;
      const nodes = Array.from(label.childNodes);
      for (const n of nodes) {
        if (n.nodeType === Node.TEXT_NODE && String(n.textContent || "").trim()) {
          assignTextIfChanged(n, text);
          label.dataset.enhLabel = text;
          return;
        }
      }
      label.insertBefore(document.createTextNode(text), input);
      label.dataset.enhLabel = text;
    };

    const hideInput = (inputId) => {
      const input = box.querySelector(`#${inputId}`);
      const label = input && input.closest("label");
      if (label && label.style.display !== "none") label.style.display = "none";
    };

    hideInput("income-confirm-taxable");
    relabel("income-confirm-gross", "Gross Pay ($)");
    relabel("income-confirm-gst", "GST ($)");
    relabel("income-confirm-amount", "Net Pay ($)");

    // Keep taxable in sync with gross for the approve payload (field is hidden).
    const grossEl = box.querySelector("#income-confirm-gross");
    const taxableEl = box.querySelector("#income-confirm-taxable");
    if (grossEl && taxableEl) {
      const syncTaxable = () => {
        taxableEl.value = grossEl.value;
      };
      if (!grossEl.__enhTaxableSync) {
        grossEl.addEventListener("input", syncTaxable);
        grossEl.__enhTaxableSync = true;
      }
      syncTaxable();
    }

    box.querySelectorAll(".detected-total-btn").forEach((btn) => {
      const label = (btn.querySelector("span") && btn.querySelector("span").textContent) || "";
      if (/taxable/i.test(label) || /^amount$/i.test(label.trim())) {
        const li = btn.closest("li");
        if (li) li.remove();
      }
      if (/^gross/i.test(label.trim())) {
        assignTextIfChanged(btn.querySelector("span"), "Gross Pay");
      }
      if (/^net/i.test(label.trim())) {
        assignTextIfChanged(btn.querySelector("span"), "Net Pay");
      }
    });
  }

  /** Keep expense confirm vendor/ABN in sync with tighter ABN pairing. */
  function looksLikeJunkVendorClient(name) {
    const s = String(name || "").trim();
    if (!s) return true;
    if (/^(bp|eg)$/i.test(s)) return false;
    if (/^(tax\s*invoice|invoice|receipt|abn\b|gst\b|total\b)/i.test(s)) return true;
    if (s.length <= 2) return true;
    const tokens = s.split(/\s+/).filter(Boolean);
    if (tokens.length >= 2) {
      const short = tokens.filter((t) => t.replace(/[^a-zA-Z]/g, "").length <= 2).length;
      if (short / tokens.length >= 0.5) return true;
    }
    const letters = s.replace(/[^a-zA-Z]/g, "");
    if (letters.length >= 4) {
      const vowels = (letters.match(/[aeiouAEIOU]/g) || []).length;
      if (vowels === 0) return true;
    }
    if (/[()[\]{}]/.test(s) && !/\([A-Za-z]{3,}\)/.test(s)) return true;
    if (/[A-Za-z]{7,}/.test(s) && /ii[bcdfghjklmnpqrstvwxyz]/i.test(s)) return true;
    return false;
  }

  function vendorNeedsWarning(name) {
    const s = String(name || "").trim();
    if (!s) return true;
    if (document.body && document.body.classList.contains("gotax-suite")) return false;
    return looksLikeJunkVendorClient(s);
  }

  function promptMissingVendor(box) {
    if (!box || latest?.purpose !== "expense") return;
    const shownVendor = (
      (box.querySelector("#scan-confirm-vendor") || {}).value ||
      latest.vendor ||
      ""
    ).trim();
    if (!vendorNeedsWarning(shownVendor)) {
      box.querySelector("#enh-vendor-missing")?.remove();
      latest.vendor = shownVendor || latest.vendor;
      latest.vendorNeedsInput = false;
      return;
    }
    if (!latest.vendorNeedsInput && !vendorNeedsWarning(latest.vendor)) return;
    if (box.__enhVendorPrompted === latest.token) return;
    box.__enhVendorPrompted = latest.token;

    const vendor = box.querySelector("#scan-confirm-vendor");
    if (vendor && looksLikeJunkVendorClient(vendor.value)) vendor.value = "";

    const msg =
      latest.vendorUnidentifiedMessage ||
      "Vendor name cannot be identified — can you add the name of the vendor/shop this receipt is from?";

    // Prefer a lightweight in-page banner; fall back to window.prompt so the
    // driver can type the shop name immediately.
    let banner = box.querySelector("#enh-vendor-missing");
    if (!banner) {
      banner = document.createElement("div");
      banner.id = "enh-vendor-missing";
      banner.className = "enh-vendor-missing banner";
      banner.setAttribute("role", "alert");
      const card = box.querySelector(".scan-confirm");
      if (card) card.insertBefore(banner, card.firstChild);
      else box.prepend(banner);
    }
    banner.innerHTML = `<strong>Vendor not recognised.</strong> ${esc(msg)}`;

    if (vendor) {
      try { vendor.focus({ preventScroll: true }); } catch { /* older webview */ }
      vendor.placeholder = "Type vendor / shop name";
      vendor.classList.add("input-needs-attention");
    }
  }

  function syncExpenseAbnFields(box) {
    if (!box || latest?.purpose !== "expense") return;
    const abn = box.querySelector("#scan-confirm-abn");
    const vendor = box.querySelector("#scan-confirm-vendor");
    if (abn && latest.vendorAbn && !abn.value) abn.value = latest.vendorAbn;
    if (vendor && latest.vendor && !latest.vendorNeedsInput) {
      if (!vendor.value || /tax\s*invoice|invoice|receipt/i.test(vendor.value) || looksLikeJunkVendorClient(vendor.value)) {
        vendor.value = latest.vendor;
      }
    } else if (vendor && latest.vendorNeedsInput) {
      if (looksLikeJunkVendorClient(vendor.value)) vendor.value = "";
    }
    const reviewing = Boolean(box.querySelector(".scan-confirm"));
    if (!reviewing) {
      const manualAbn = document.querySelector("#manual-receipt-form [name=vendorAbn]");
      const manualVendor = document.querySelector("#manual-receipt-form [name=vendor]");
      if (manualAbn && latest.vendorAbn && !manualAbn.value) manualAbn.value = latest.vendorAbn;
      if (manualVendor && latest.vendor && (!manualVendor.value || /tax\s*invoice|invoice|receipt/i.test(manualVendor.value))) {
        manualVendor.value = latest.vendor;
      }
    }
    promptMissingVendor(box);
    markMissingScanFields(box);
    prefillNegativeCredit(box);
  }

  function markMissingScanFields(box) {
    if (!box || !latest) return;
    const dateEl =
      box.querySelector("#scan-confirm-date") || box.querySelector("#income-confirm-date");
    const vendorEl =
      box.querySelector("#scan-confirm-vendor") || box.querySelector("#income-confirm-entity");
    if (latest.dateNeedsInput && dateEl) {
      dateEl.classList.add("enh-needs-input");
      dateEl.setAttribute("aria-invalid", "true");
      if (!dateEl.value) dateEl.placeholder = "Enter the date on the document";
      if (!box.querySelector("#enh-date-missing")) {
        const banner = document.createElement("p");
        banner.id = "enh-date-missing";
        banner.className = "enh-vendor-missing banner";
        banner.textContent = "Date was not read. Enter the date printed on the document.";
        dateEl.closest("label")?.insertAdjacentElement("afterend", banner) || box.appendChild(banner);
      }
    }
    if (latest.vendorNeedsInput && vendorEl && !String(vendorEl.value || "").trim()) {
      vendorEl.classList.add("enh-needs-input");
      vendorEl.setAttribute("aria-invalid", "true");
    }
  }

  function prefillNegativeCredit(box) {
    if (!box || !latest || !latest.creditNote) return;
    ["scan-confirm-amount", "enh-await-amount", "income-confirm-amount"].forEach((id) => {
      const el = box.querySelector(`#${id}`) || document.getElementById(id);
      const n = Number(el && el.value);
      if (el && Number.isFinite(n) && n > 0) el.value = String(-Math.abs(n));
    });
    ["scan-confirm-gst", "enh-await-gst", "income-confirm-gst"].forEach((id) => {
      const el = box.querySelector(`#${id}`) || document.getElementById(id);
      const n = Number(el && el.value);
      if (el && Number.isFinite(n) && n > 0) el.value = String(-Math.abs(n));
    });
  }

  function paintScanMealNote(box) {
    if (!box || document.body.classList.contains("gotax-suite") || box.querySelector("[data-meal-note]")) return;
    const cat = document.getElementById("scan-confirm-category");
    const category = (cat && cat.value) || (latest && latest.suggestedCategory) || "";
    const keyFor = {
      meals_breakfast: "breakfast",
      meals_lunch: "lunch",
      meals_dinner: "dinner",
      meals: "dinner",
    };
    const key = keyFor[category];
    if (!key) return;
    const allowances = typeof state !== "undefined" && state.summary && state.summary.allowances;
    const meal = allowances && allowances.truckDriverMealsDaily && allowances.truckDriverMealsDaily[key];
    const cap = meal && (meal.cap != null ? Number(meal.cap) : Number(meal));
    if (!(cap > 0)) return;
    const amountEl = document.getElementById("scan-confirm-amount");
    const amount = Number((amountEl && amountEl.value) || (latest && latest.amount) || 0);
    const within = !amount || amount <= cap;
    const note = document.createElement("p");
    note.setAttribute("data-meal-note", "1");
    note.textContent = `${(allowances && allowances.determination) || "TD 2026/4"} ${key} reasonable amount $${cap.toFixed(2)} — ${within ? "within" : "over"} the allowance`;
    const host = box.querySelector(".enh-compliance") || box.querySelector(".scan-confirm");
    if (host) host.appendChild(note);
  }

  function breakdownPrintedGst(rows) {
    const list = Array.isArray(rows) ? rows : [];
    const hits = list.filter((row) => {
      if (!row || row.type !== "gst") return false;
      const label = String(row.label || "").trim();
      if (/free|super|estimate|expected/i.test(label)) return false;
      return /^gst\b/i.test(label);
    });
    if (!hits.length) return null;
    const exact = hits.filter((row) => /^gst(?:\s*\([^)]*\))?$/i.test(String(row.label || "").trim()));
    const chosen = (exact.length ? exact : hits)[exact.length ? exact.length - 1 : hits.length - 1];
    const amount = Number(chosen.amount);
    return Number.isFinite(amount) ? amount : null;
  }

  function syncPrintedGstField(box) {
    if (!box || !latest || latest.purpose === "income") return;
    const printed = breakdownPrintedGst(latest.breakdown);
    if (printed == null) return;
    const gstEl = box.querySelector("#scan-confirm-gst");
    if (gstEl && !isScanFieldDirty(gstEl)) {
      const current = Number(gstEl.value);
      if (!Number.isFinite(current) || Math.abs(current - printed) > 0.009) {
        gstEl.value = String(printed);
      }
    }
    const registered = box.querySelector("#scan-confirm-gst-reg");
    if (registered && !isScanFieldDirty(registered) && printed > 0) registered.checked = true;
    paintGstRegistrationUnknown(box);
  }

  function paintGstRegistrationUnknown(box) {
    if (!box || document.body.classList.contains("gotax-suite") || !latest) return;
    const unknown = latest.gstRegistrationUnknown === true || latest.gstRegistered == null;
    const registered = box.querySelector("#scan-confirm-gst-reg");
    if (!registered) return;
    const label = registered.closest("label");
    if (!unknown) {
      if (label && label.dataset.gstUnknown === "1") {
        label.dataset.gstUnknown = "0";
        const text = label.querySelector("[data-gst-reg-label]");
        if (text) text.textContent = "GST registered";
      }
      return;
    }
    if (!isScanFieldDirty(registered)) registered.checked = false;
    registered.indeterminate = true;
    if (label) {
      label.dataset.gstUnknown = "1";
      let text = label.querySelector("[data-gst-reg-label]");
      if (!text) {
        const leftover = [...label.childNodes].find((node) => node.nodeType === 3 && /GST registered/i.test(node.textContent || ""));
        if (leftover) leftover.textContent = "";
        text = document.createElement("span");
        text.setAttribute("data-gst-reg-label", "1");
        label.appendChild(text);
      }
      text.textContent = "GST registration unknown — tick only if the receipt shows the supplier is registered";
    }
  }

  function paintDocumentKindLabel(box) {
    if (!box || !latest || latest.purpose === "income") return;
    const meta = box.querySelector(".scan-confirm-meta");
    if (!meta) return;
    const kind = String(latest.documentKind || "");
    const unregistered = latest.gstRegistered !== true;
    let label = "";
    if (kind === "invoice" || (kind === "tax_invoice" && unregistered)) label = "Invoice";
    else if (kind === "expense_receipt") label = "Expense receipt";
    else if (kind === "credit_note") label = "Credit note";
    if (!label) return;
    meta.querySelectorAll("span").forEach((span) => {
      if (!/Document kind:/i.test(span.textContent || "")) return;
      span.innerHTML = `<strong>Document kind:</strong> ${esc(label)}`;
    });
  }

  function enhanceBox(box) {
    if (!latest || !box) return;
    if (box.__enhToken === latest.token) {
      syncPrintedGstField(box);
      if (typeof window.haulageAskFuelTaxCredit === "function") window.haulageAskFuelTaxCredit(box);
      paintScanMealNote(box);
      paintGstMismatchBanner(box);
      paintApproveGate(box);
      paintDocumentKindLabel(box);
      paintGstRegistrationUnknown(box);
      ensureScanDateField(box);
      syncMissingDateApprove(box);
      return;
    }
    if (!box.querySelector(".scan-confirm")) return;
    box.__enhToken = latest.token;
    ensureIncomeAbnField(box);
    ensureIncomeTravelFields(box);
    declutterIncomeConfirm(box);
    if (latest.purpose === "income" && !box.querySelector(".enh-income-edit-hint")) {
      const form = box.querySelector(".scan-confirm-form");
      if (form) {
        const hint = document.createElement("p");
        hint.className = "muted small enh-income-edit-hint";
        hint.textContent = "Edit any field if the scan got it wrong — including the Add income manually form — then approve.";
        form.insertAdjacentElement("beforebegin", hint);
      }
    }
    syncExpenseAbnFields(box);
    syncPrintedGstField(box);
    if (typeof window.haulageAskFuelTaxCredit === "function") {
      window.haulageAskFuelTaxCredit(box);
    }
    if (latest.purpose === "expense" && typeof window.haulageApplyProfilePresets === "function") {
      window.haulageApplyProfilePresets({ forceWorkUse: false });
    }
    const existing = box.querySelector("#enh-panel");
    if (existing) existing.remove();
    box.appendChild(buildPanel(latest));
    paintScanMealNote(box);
    paintGstMismatchBanner(box);
    paintApproveGate(box);
    paintDocumentKindLabel(box);
    paintGstRegistrationUnknown(box);
    ensureScanDateField(box);
    gateExpenseConfirmVendor(box);
    gateMissingScanDate(box);
    syncMissingDateApprove(box);
    box.querySelectorAll(
      "#scan-confirm-amount, #scan-confirm-gst, #income-confirm-amount, #income-confirm-gross, #income-confirm-gst, #income-confirm-taxable"
    ).forEach((el) => el.removeAttribute("min"));
    allowNegativeCreditNote(box);
  }

  /**
   * app.js refuses amount <= 0, so a credit note never saves. Capture the
   * click first and save the negative total (and its negative GST) ourselves.
   */
  function allowNegativeCreditNote(box) {
    if (!box || box.dataset.negCredit) return;
    box.dataset.negCredit = "1";
    box.addEventListener(
      "click",
      (event) => {
        const btn = event.target && event.target.closest && event.target.closest(
          "#scan-confirm-yes, #scan-confirm-apply, #income-confirm-yes"
        );
        if (!btn || !box.contains(btn)) return;
        const isIncome = btn.id === "income-confirm-yes";
        const amount = Number(
          document.getElementById(isIncome ? "income-confirm-amount" : "scan-confirm-amount")?.value
        );
        if (!Number.isFinite(amount) || amount >= 0) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        void saveNegativeCreditNote(isIncome, btn.id === "scan-confirm-apply");
      },
      true
    );
  }

  async function saveNegativeCreditNote(isIncome, showDetails) {
    const pending = typeof pendingReceiptConfirm !== "undefined" ? pendingReceiptConfirm : null;
    if (!pending || typeof api !== "function") return;
    const payload = isIncome
      ? typeof readIncomeScanConfirmPayload === "function"
        ? readIncomeScanConfirmPayload()
        : null
      : typeof readScanConfirmPayload === "function"
        ? readScanConfirmPayload(showDetails)
        : null;
    if (!payload || !Number.isFinite(payload.amount) || payload.amount === 0) {
      if (typeof toast === "function") toast("Enter the credit note as a negative amount.");
      return;
    }
    const result = await api(`/receipts/${pending.receiptId}/confirm`, {
      method: "POST",
      body: JSON.stringify({
        confirmed: true,
        purpose: isIncome ? "income" : "expense",
        ...payload,
      }),
    });
    globalThis.pendingReceiptConfirm = null;
    const entry = result && result.entry;
    if (isIncome && typeof globalThis.afterIncomeSaved === "function") {
      await globalThis.afterIncomeSaved(entry, "Credit note saved");
      return;
    }
    if (typeof globalThis.afterExpenseSaved === "function") {
      await globalThis.afterExpenseSaved(entry, "Credit note saved");
    }
  }

  const RESHOOT_NOTE = "Photo is too blurry/faded to read — please retake in good light";

  let exifProbePromise = null;

  async function probeBrowserExif(exif) {
    const bytes = exif.probeJpegBytes();
    const blob = new Blob([bytes], { type: "image/jpeg" });
    try {
      const bmp = await createImageBitmap(blob, { imageOrientation: "none" });
      const applied = exif.browserAppliedProbe(bmp.width, bmp.height);
      if (bmp.close) bmp.close();
      return applied;
    } catch {
      return undefined;
    }
  }

  function exifBrowserAppliesDespiteNone() {
    const exif = globalThis.HaulageExif;
    if (!exif || typeof createImageBitmap !== "function") return Promise.resolve(undefined);
    if (!exifProbePromise) exifProbePromise = probeBrowserExif(exif);
    return exifProbePromise;
  }

  /**
   * Turn a JPEG once when the decoder left the stored pixels sideways.
   * Returns null when the browser already applied EXIF, so the later <img>
   * draw is the only rotation and the upload is not turned a second time.
   */
  async function uprightJpegFile(file) {
    const exif = globalThis.HaulageExif;
    if (!file || !exif || typeof createImageBitmap !== "function") return null;
    const name = String(file.name || "");
    const type = String(file.type || "");
    if (!/jpe?g$/i.test(name) && !/jpeg/.test(type)) return null;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const orientation = exif.jpegOrientation(bytes);
    if (orientation <= 1) return null;
    const frame = exif.jpegFrameSize(bytes);
    const blob = new Blob([bytes], { type: "image/jpeg" });
    let bitmap;
    try {
      bitmap = await createImageBitmap(blob, { imageOrientation: "none" });
    } catch {
      bitmap = await createImageBitmap(blob);
    }
    let browserApplies;
    try {
      browserApplies = await exifBrowserAppliesDespiteNone();
    } catch {
      browserApplies = undefined;
    }
    const plan = exif.rotationPlan({
      orientation,
      sofWidth: frame && frame.width,
      sofHeight: frame && frame.height,
      bitmapWidth: bitmap.width,
      bitmapHeight: bitmap.height,
      browserAppliesDespiteNone: browserApplies,
    });
    if (!plan.rotate) {
      if (bitmap.close) bitmap.close();
      return null;
    }
    const size = exif.orientedCanvasSize(orientation, bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d");
    exif.applyOrientationTransform(ctx, orientation, bitmap.width, bitmap.height);
    ctx.drawImage(bitmap, 0, 0);
    if (bitmap.close) bitmap.close();
    const out = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
    if (!out) return null;
    return new File([out], name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" });
  }

  function currentScanOcr() {
    const pending = typeof pendingReceiptConfirm !== "undefined" ? pendingReceiptConfirm : null;
    return (pending && pending.ocrResult) || latest || {};
  }

  function scanDateField() {
    return document.getElementById("scan-confirm-date") || document.getElementById("income-confirm-date");
  }

  function scanDateIsMissing() {
    const ocr = currentScanOcr();
    const typed = scanDateField() && String(scanDateField().value || "").trim();
    if (typed) return false;
    return Boolean(ocr.dateNeedsInput) || !ocr.date;
  }

  function scanTotalIsMissing() {
    const amountEl =
      document.getElementById("scan-confirm-amount") || document.getElementById("income-confirm-amount");
    const typed = amountEl && String(amountEl.value || "").trim();
    const n = Number(typed);
    if (typed && Number.isFinite(n) && n !== 0) return false;
    const ocr = currentScanOcr();
    return !Number.isFinite(Number(ocr.amount)) || Number(ocr.amount) === 0;
  }

  function ensureScanDateField(box) {
    if (!box || latest?.purpose === "income") return;
    if (box.querySelector("#scan-confirm-date")) return;
    const form = box.querySelector(".scan-confirm-form") || box.querySelector(".scan-confirm");
    if (!form) return;
    const ocr = currentScanOcr();
    const missing = Boolean(ocr.dateNeedsInput) || !ocr.date;
    const label = document.createElement("label");
    label.innerHTML = `Date<input type="date" id="scan-confirm-date" value="${missing ? "" : esc(ocr.date || "")}" />`;
    form.insertAdjacentElement("afterbegin", label);
    if (missing && !box.querySelector("#enh-date-missing")) {
      const banner = document.createElement("p");
      banner.id = "enh-date-missing";
      banner.className = "enh-vendor-missing banner";
      banner.textContent = "Date was not read. Enter the date printed on the document.";
      label.insertAdjacentElement("afterend", banner);
    }
    label.querySelector("input")?.addEventListener("input", () => syncMissingDateApprove(box));
    label.querySelector("input")?.addEventListener("change", () => syncMissingDateApprove(box));
  }

  function scanApproveNeedsAck(box) {
    const ocr = currentScanOcr();
    if (!ocr || !ocr.approveBlocked) return false;
    const ack = (box || document).querySelector("#enh-approve-ack");
    if (ack && ack.checked) return false;
    const amountEl = document.getElementById("scan-confirm-amount") || document.getElementById("income-confirm-amount");
    const gstEl = document.getElementById("scan-confirm-gst") || document.getElementById("income-confirm-gst");
    const amountEdited =
      amountEl && ocr.amount != null && Math.abs(Number(amountEl.value) - Number(ocr.amount)) > 0.009;
    const gstEdited =
      gstEl && ocr.gstAmount != null && Math.abs(Number(gstEl.value) - Number(ocr.gstAmount ?? ocr.gst)) > 0.009;
    return !(amountEdited || gstEdited);
  }

  function paintApproveGate(box) {
    if (!box || !latest || latest.purpose === "income") return;
    const ocr = currentScanOcr();
    if (!ocr || !ocr.approveBlocked) {
      box.querySelector("#enh-approve-gate")?.remove();
      return;
    }
    if (box.querySelector("#enh-approve-gate")) {
      syncMissingDateApprove(box);
      return;
    }
    const banner = document.createElement("div");
    banner.id = "enh-approve-gate";
    banner.className = "enh-vendor-missing banner";
    banner.innerHTML = `<p>${esc(ocr.approveBlockReason || "Check the total and GST before saving.")}</p>
      <label class="checkbox"><input type="checkbox" id="enh-approve-ack" /> I have checked the total and GST</label>`;
    const host = box.querySelector(".scan-confirm") || box;
    host.insertAdjacentElement("afterbegin", banner);
    banner.querySelector("#enh-approve-ack")?.addEventListener("change", () => syncMissingDateApprove(box));
    ["scan-confirm-amount", "scan-confirm-gst"].forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.classList.add("enh-needs-input");
      el.setAttribute("aria-invalid", "true");
      if (!el.__enhApproveGate) {
        el.__enhApproveGate = true;
        el.addEventListener("input", () => syncMissingDateApprove(box));
      }
    });
    syncMissingDateApprove(box);
  }

  function syncMissingDateApprove(box) {
    if (!box) return;
    const missing = scanDateIsMissing() || scanTotalIsMissing() || scanApproveNeedsAck(box);
    box.querySelectorAll("#scan-confirm-yes, #income-confirm-yes").forEach((btn) => {
      btn.disabled = missing;
      btn.setAttribute("aria-disabled", missing ? "true" : "false");
    });
    const amountEl = document.getElementById("scan-confirm-amount");
    if (amountEl && !amountEl.__enhApproveSync) {
      amountEl.__enhApproveSync = true;
      amountEl.addEventListener("input", () => syncMissingDateApprove(box));
    }
  }

  function paintGstMismatchBanner(box) {
    if (!box || !latest) return;
    if (box.querySelector("#enh-gst-mismatch")) return;
    const notes = String(latest.notes || "");
    const flagged =
      latest.gstTotalMismatch ||
      (latest.gstUnsure && /does not match the total/i.test(notes));
    if (!flagged) return;
    const banner = document.createElement("p");
    banner.id = "enh-gst-mismatch";
    banner.className = "enh-vendor-missing banner";
    banner.textContent =
      notes.match(/GST \$[\d.]+ does not match the total[^.]*\./)?.[0] ||
      "GST does not match the total. Check the amount and GST before saving.";
    const host = box.querySelector(".scan-confirm") || box;
    host.insertAdjacentElement("afterbegin", banner);
    ["scan-confirm-amount", "scan-confirm-gst"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) {
        el.classList.add("enh-needs-input");
        el.setAttribute("aria-invalid", "true");
      }
    });
  }

  /** Don't save a scan into the wrong quarter when the date was not read. */
  function gateMissingScanDate(box) {
    if (!box || box.__enhDateGate) return;
    box.__enhDateGate = true;
    box.addEventListener(
      "click",
      (ev) => {
        const btn = ev.target && ev.target.closest && ev.target.closest(
          "#scan-confirm-yes, #scan-confirm-apply, #income-confirm-yes, #income-confirm-apply"
        );
        if (!btn || !box.contains(btn)) return;
        const pending = typeof pendingReceiptConfirm !== "undefined" ? pendingReceiptConfirm : null;
        const ocr = (pending && pending.ocrResult) || {};
        if (ocr.reshoot || /too blurry\/faded to read/i.test(String(ocr.notes || ""))) {
          if (btn.id === "scan-confirm-yes" || btn.id === "income-confirm-yes") {
            ev.preventDefault();
            ev.stopImmediatePropagation();
            if (typeof toast === "function") toast(RESHOOT_NOTE);
          }
          return;
        }
        if (scanApproveNeedsAck(box) && (btn.id === "scan-confirm-yes" || btn.id === "scan-confirm-apply")) {
          ev.preventDefault();
          ev.stopImmediatePropagation();
          const ack = document.getElementById("enh-approve-ack");
          if (ack) ack.focus();
          if (typeof toast === "function") {
            toast(
              (latest && latest.approveBlockReason) ||
                "Check the total and GST, then tick the box or edit the flagged amounts before approving."
            );
          }
          return;
        }
        if (!scanDateIsMissing()) return;
        const dateEl = scanDateField();
        if (dateEl && String(dateEl.value || "").trim()) return;
        ev.preventDefault();
        ev.stopImmediatePropagation();
        const openDetails = globalThis.showScanConfirmDetails;
        if (btn.id === "scan-confirm-yes" && typeof openDetails === "function") {
          openDetails(box);
        }
        const field = document.getElementById("scan-confirm-date") || document.getElementById("income-confirm-date");
        if (field) {
          field.classList.add("enh-needs-input");
          field.setAttribute("aria-invalid", "true");
          field.focus();
        }
        if (typeof toast === "function") toast("Date was not read. Enter the date printed on the document.");
      },
      true
    );
  }

  /** Block Approve when expense vendor is still blank / OCR junk. */
  function gateExpenseConfirmVendor(box) {
    if (!box || latest?.purpose !== "expense") return;
    if (box.__enhVendorGate) return;
    box.__enhVendorGate = true;
    const yes = box.querySelector("#scan-confirm-yes");
    if (!yes) return;
    yes.addEventListener(
      "click",
      (ev) => {
        const vendorEl = box.querySelector("#scan-confirm-vendor");
        const value = vendorEl ? String(vendorEl.value || "").trim() : String(latest.vendor || "").trim();
        if (vendorNeedsWarning(value)) {
          ev.preventDefault();
          ev.stopImmediatePropagation();
          const msg =
            latest.vendorUnidentifiedMessage ||
            "Vendor name cannot be identified — can you add the name of the vendor/shop this receipt is from?";
          if (vendorEl) {
            vendorEl.focus();
            vendorEl.classList.add("input-needs-attention");
          }
          if (typeof globalThis.toast === "function") {
            globalThis.toast("Add the vendor/shop name before approving.");
          }
        }
      },
      true
    );
  }

  // Fold income confirm ABN + travel allowance into the approve payload (app.js omits them).
  function patchIncomeConfirmPayload() {
    const orig = window.readIncomeScanConfirmPayload;
    if (typeof orig !== "function" || orig.__enhAbnPatched) return;
    function wrapped() {
      syncIncomeConfirmFromForm();
      const payload = orig.apply(this, arguments) || {};
      const abnEl = document.getElementById("income-confirm-abn");
      const abn = (abnEl && abnEl.value) || (latest && latest.purpose === "income" && latest.vendorAbn) || "";
      if (abn) {
        payload.vendorAbn = abn;
        payload.abn = abn;
      }
      const form = document.getElementById("income-form");
      const netEl = document.getElementById("income-net-pay") || (form && form.elements.netPay);
      if (isScanFieldDirty(netEl) && netEl.value !== "") {
        const n = Number(netEl.value);
        if (Number.isFinite(n)) {
          payload.amount = n;
          payload.netPay = n;
        }
      }
      const payerEl = form && form.elements.payer;
      if (isScanFieldDirty(payerEl) && String(payerEl.value || "").trim()) {
        payload.entity = String(payerEl.value).trim();
        payload.vendor = payload.entity;
      }
      const confirmDate = document.getElementById("income-confirm-date");
      const dateEl = form && form.elements.date;
      if (confirmDate && confirmDate.value && dateEl && !isScanFieldDirty(dateEl)) {
        dateEl.value = confirmDate.value;
      }
      if (isScanFieldDirty(confirmDate) && confirmDate.value) payload.date = confirmDate.value;
      else if (isScanFieldDirty(dateEl) && dateEl.value) payload.date = dateEl.value;
      else if (confirmDate && confirmDate.value) {
        payload.date = confirmDate.value;
        if (dateEl) dateEl.value = confirmDate.value;
      }
      const confirmKind = document.getElementById("income-confirm-kind");
      if (confirmKind && confirmKind.value) payload.documentKind = confirmKind.value;
      const typeEl = form && form.elements.type;
      if (isScanFieldDirty(typeEl) && typeEl.value) payload.type = typeEl.value;
      const formGross = form && form.elements.grossTotal;
      if (isScanFieldDirty(formGross) && formGross.value !== "") {
        const g = Number(formGross.value);
        if (Number.isFinite(g)) {
          payload.grossTotal = g;
          payload.taxableIncome = g;
        }
      }
      const formGst = form && form.elements.gstAmount;
      if (isScanFieldDirty(formGst) && formGst.value !== "") {
        const g = Number(formGst.value);
        if (Number.isFinite(g)) payload.gstAmount = g;
      }
      const formDesc = form && form.elements.description;
      if (isScanFieldDirty(formDesc)) payload.description = formDesc.value || "";
      const overnightForm = form && form.elements.overnightDays;
      if (isScanFieldDirty(overnightForm) && overnightForm.value !== "") {
        const d = Number(overnightForm.value);
        if (Number.isFinite(d) && d >= 0) {
          payload.overnightDays = Math.round(d);
          payload.overnightDaysSource = "confirm";
        }
      }
      const travelAmtEl = document.getElementById("income-confirm-travel-amount");
      const overnightEl = document.getElementById("income-confirm-overnight-days");
      const travelAmt = travelAmtEl && travelAmtEl.value !== "" ? Number(travelAmtEl.value) : null;
      const overnightDays = overnightEl && overnightEl.value !== "" ? Number(overnightEl.value) : null;
      if (Number.isFinite(travelAmt) && travelAmt > 0) payload.travelAllowanceAmount = travelAmt;
      if (Number.isFinite(overnightDays) && overnightDays > 0) {
        payload.overnightDays = Math.round(overnightDays);
        payload.overnightDaysSource = "confirm";
      }
      // Hidden taxable mirrors gross pay for the approve payload.
      const grossEl = document.getElementById("income-confirm-gross");
      if (grossEl && grossEl.value !== "") {
        const g = Number(grossEl.value);
        if (Number.isFinite(g)) {
          payload.grossTotal = g;
          const gst = Number(payload.gstAmount) || 0;
          const business = /^(remittance_owner|business_income|services_income)$/.test(
            String(payload.type || "")
          );
          const suitePage = document.body && document.body.classList.contains("gotax-suite");
          if (!suitePage && business && gst > 0 && g > gst) {
            payload.taxableIncome = Math.round((g - gst) * 100) / 100;
          } else {
            payload.taxableIncome = g;
          }
        }
      }
      if (
        !payload.travelAllowanceAmount &&
        !payload.overnightDays &&
        latest &&
        latest.purpose === "income" &&
        latest.travelAllowance
      ) {
        const ta = latest.travelAllowance;
        if (Number(ta.amount) > 31) payload.travelAllowanceAmount = Number(ta.amount);
        if (Number(ta.overnightDays) > 0) {
          payload.overnightDays = Math.round(Number(ta.overnightDays));
          payload.overnightDaysSource = ta.daysSource || "ocr";
        }
      }
      // Persist PAYG / income tax withheld for the dashboard Gross vs Tax doughnut.
      if (!(Number(payload.taxWithheld) > 0) && latest && latest.purpose === "income") {
        let tax = Number(latest.taxWithheld) || 0;
        if (!(tax > 0) && Array.isArray(latest.breakdown)) {
          tax = latest.breakdown
            .filter(
              (c) =>
                c &&
                (c.type === "tax" ||
                  /\b(payg|paye|withhold|income\s*tax)\b/i.test(String(c.label || "")))
            )
            .reduce((a, c) => a + Math.abs(Number(c.amount) || 0), 0);
        }
        if (tax > 0) {
          payload.taxWithheld = Math.round(tax * 100) / 100;
          payload.paygWithheld = payload.taxWithheld;
        }
      }
      return payload;
    }
    wrapped.__enhAbnPatched = true;
    window.readIncomeScanConfirmPayload = wrapped;
  }

  /** Manual income form: Net Pay is primary; sync hidden amount/taxable + LAFHA days. */
  function patchManualIncomeForm() {
    const form = document.getElementById("income-form");
    if (!form || form.__enhManualIncomePatched) return;
    form.__enhManualIncomePatched = true;
    // Ensure fields verbatim app.js prefillIncomeForm writes still exist.
    for (const name of ["taxableIncome", "amount", "reference"]) {
      if (!form.elements[name]) {
        const hidden = document.createElement("input");
        hidden.type = "hidden";
        hidden.name = name;
        hidden.value = "";
        form.appendChild(hidden);
      }
    }
    form.addEventListener(
      "submit",
      () => {
        const net = form.elements.netPay;
        const amount = form.elements.amount;
        const gross = form.elements.grossTotal;
        const taxable = form.elements.taxableIncome;
        if (net && amount && String(net.value || "").trim() !== "") {
          amount.value = net.value;
        } else if (amount && gross && String(gross.value || "").trim() !== "") {
          amount.value = gross.value;
        }
        if (taxable) {
          taxable.value =
            (gross && gross.value) || (net && net.value) || (amount && amount.value) || "";
        }
      },
      true
    );
  }

  /**
   * Guard app.js prefillIncomeForm: simplified income form dropped visible
   * Reference / period, but app.js still assigns form.elements.reference.value
   * when OCR returns a pay period.
   */
  function patchPrefillIncomeForm() {
    const orig = globalThis.prefillIncomeForm;
    if (typeof orig !== "function" || orig.__enhRefSafe) return;
    function wrapped(ocr, overrides) {
      const form = document.getElementById("income-form");
      if (form && !form.elements.reference) {
        const hidden = document.createElement("input");
        hidden.type = "hidden";
        hidden.name = "reference";
        hidden.value = "";
        form.appendChild(hidden);
      }
      return orig(ocr, overrides);
    }
    wrapped.__enhRefSafe = true;
    globalThis.prefillIncomeForm = wrapped;
  }

  function observe(boxId, purpose) {
    const box = document.getElementById(boxId);
    if (!box) return;
    let scheduled = false;
    const mo = new MutationObserver(() => {
      if (scheduled) return;
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        if (!latest || latest.purpose !== purpose) return;
        if (box.__enhToken === latest.token) return;
        enhanceBox(box);
      });
    });
    mo.observe(box, { childList: true, subtree: true });
  }

  // --- Image lightbox -----------------------------------------------------
  function receiptViewerIsOpen() {
    const viewer = document.getElementById("receipt-viewer");
    return Boolean(viewer && !viewer.classList.contains("hidden"));
  }

  function forceCloseReceiptViewer() {
    const existing = document.querySelector(".enh-lightbox");
    if (existing) existing.remove();
    if (typeof window.closeReceiptViewer === "function") {
      try {
        window.closeReceiptViewer();
      } catch {
        /* fall through */
      }
    }
    const viewer = document.getElementById("receipt-viewer");
    if (viewer) viewer.classList.add("hidden");
    const body = document.getElementById("receipt-viewer-body");
    if (body) body.innerHTML = "";
    document.body.style.overflow = "";
  }

  function bindReceiptViewerClose() {
    if (document.documentElement.dataset.receiptViewerClose === "1") return;
    document.documentElement.dataset.receiptViewerClose = "1";
    document.addEventListener(
      "click",
      (e) => {
        if (!e.target.closest("#receipt-viewer-close, [data-close-viewer]")) return;
        e.preventDefault();
        forceCloseReceiptViewer();
      },
      true
    );
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Escape") return;
        if (document.querySelector(".enh-lightbox")) return;
        if (!receiptViewerIsOpen()) return;
        e.preventDefault();
        forceCloseReceiptViewer();
      },
      true
    );
  }

  function receiptFileHref(receiptId, download) {
    if (typeof window.receiptFileUrl === "function") return window.receiptFileUrl(receiptId, download);
    const q = download ? "?download=1" : "";
    return `${window.location.origin}/api/haulage/receipts/${encodeURIComponent(receiptId)}/file${q}`;
  }

  function resolveReceipt(receiptOrId) {
    if (!receiptOrId) return null;
    if (typeof receiptOrId === "object") return receiptOrId;
    if (typeof window.findReceipt === "function") return window.findReceipt(receiptOrId);
    return { id: receiptOrId };
  }

  function saveBlobAsFile(blob, filename) {
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = objectUrl;
    a.download = filename || "document";
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
  }

  async function fetchReceiptBlob(receiptId) {
    const res = await fetch(receiptFileHref(receiptId, true), { credentials: "same-origin" });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || "Could not load the file");
    }
    return res.blob();
  }

  async function tryShareReceipt(blob, filename) {
    if (typeof navigator.canShare !== "function") return false;
    const file = new File([blob], filename, { type: blob.type || "application/octet-stream" });
    if (!navigator.canShare({ files: [file] })) return false;
    await navigator.share({ files: [file], title: filename });
    return true;
  }

  async function openReceiptBlob(receiptOrId, { download = false, preferShare = false } = {}) {
    const receipt = resolveReceipt(receiptOrId);
    if (!receipt || !receipt.id) throw new Error("Receipt not found");
    const blob = await fetchReceiptBlob(receipt.id);
    const filename = receipt.filename || `receipt-${receipt.id}`;
    const typed =
      blob.type && blob.type !== "application/octet-stream"
        ? blob
        : new Blob([await blob.arrayBuffer()], {
            type: receipt.mimeType || (/\.pdf$/i.test(filename) ? "application/pdf" : blob.type || "application/octet-stream"),
          });
    if (download) {
      saveBlobAsFile(typed, filename);
      if (typeof toast === "function") toast("Download started");
      return "download";
    }
    if (preferShare) {
      try {
        if (await tryShareReceipt(typed, filename)) {
          if (typeof toast === "function") toast("Shared");
          return "share";
        }
      } catch (err) {
        if (err && err.name === "AbortError") return "abort";
      }
    }
    const objectUrl = URL.createObjectURL(typed);
    const opened = window.open(objectUrl, "_blank", "noopener");
    if (opened) {
      setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
      return "open";
    }
    URL.revokeObjectURL(objectUrl);
    try {
      if (await tryShareReceipt(typed, filename)) {
        if (typeof toast === "function") toast("Shared");
        return "share";
      }
    } catch (err) {
      if (err && err.name === "AbortError") return "abort";
    }
    saveBlobAsFile(typed, filename);
    if (typeof toast === "function") toast("Download started — open the file from Downloads");
    return "download";
  }

  function paintPdfViewerBody(body, receipt, receiptId, thumb) {
    if (!body) return;
    const preview = /^data:image\//i.test(thumb)
      ? `<img src="${esc(thumb)}" alt="${esc(receipt.filename || "PDF preview")}" />`
      : `<p class="muted">This PDF is saved. Opening it inside the app can freeze Android.</p>`;
    body.innerHTML = preview;
    const actions = document.querySelector("#receipt-viewer .modal-actions");
    if (!actions) return;
    let btn = actions.querySelector("[data-open-receipt-file]");
    if (!btn) {
      btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn primary";
      btn.textContent = "Open PDF";
      const download = actions.querySelector("#receipt-viewer-download");
      if (download) download.after(btn);
      else actions.prepend(btn);
    }
    btn.setAttribute("data-open-receipt-file", receiptId);
    btn.hidden = false;
  }

  function patchReceiptFileActions() {
    const origDownload = window.downloadReceiptFile;
    if (typeof origDownload === "function" && !origDownload.__haulageBlobDl) {
      function wrappedDownload(receiptOrId) {
        const receipt = resolveReceipt(receiptOrId);
        if (!receipt) return;
        void openReceiptBlob(receipt, { download: true }).catch((err) => {
          if (typeof toast === "function") toast(err.message || "Could not download");
        });
      }
      wrappedDownload.__haulageBlobDl = true;
      window.downloadReceiptFile = wrappedDownload;
    }
    const origShare = window.shareReceiptFile;
    if (typeof origShare === "function" && !origShare.__haulageBlobShare) {
      async function wrappedShare(receiptOrId) {
        const receipt = resolveReceipt(receiptOrId);
        if (!receipt) return;
        try {
          await openReceiptBlob(receipt, { preferShare: true });
        } catch (err) {
          if (err && err.name === "AbortError") return;
          if (typeof toast === "function") toast(err.message || "Could not share");
        }
      }
      wrappedShare.__haulageBlobShare = true;
      window.shareReceiptFile = wrappedShare;
    }
  }

  function openLightbox(src, isPdf, receiptId) {
    closeLightbox();
    const overlay = document.createElement("div");
    overlay.className = "enh-lightbox";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", "Scanned document");
    const openBtn = receiptId
      ? `<p><button type="button" class="btn primary" data-open-receipt-file="${esc(receiptId)}">Open PDF</button></p>`
      : "";
    const body =
      isPdf
        ? `${
            /^data:image\//i.test(src)
              ? `<img src="${esc(src)}" alt="PDF preview" />`
              : `<p class="muted">This PDF is saved. Opening it inside the app can freeze Android.</p>`
          }${openBtn}`
        : `<img src="${esc(src)}" alt="Scanned document (enlarged)" />`;
    overlay.innerHTML = `<div class="enh-lightbox-stage">${body}</div>
      <div class="enh-lightbox-bar">
        <button type="button" class="btn secondary enh-lightbox-done">Close</button>
        <button type="button" class="enh-lightbox-close" aria-label="Close photo">×</button>
      </div>`;
    const closePhoto = (ev) => {
      if (ev) {
        ev.preventDefault();
        ev.stopPropagation();
      }
      closeLightbox({ closeViewer: true });
    };
    overlay.querySelector(".enh-lightbox-close")?.addEventListener("click", closePhoto);
    overlay.querySelector(".enh-lightbox-done")?.addEventListener("click", closePhoto);
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay || e.target.classList.contains("enh-lightbox-stage")) {
        closeLightbox({ closeViewer: true });
      }
    });
    const img = overlay.querySelector("img");
    if (img) {
      img.addEventListener("click", (e) => {
        e.stopPropagation();
        img.classList.toggle("enh-zoomed");
      });
    }
    document.body.appendChild(overlay);
    document.body.style.overflow = "hidden";
  }

  function closeLightbox(opts) {
    const existing = document.querySelector(".enh-lightbox");
    if (existing) existing.remove();
    const closeViewer = opts && opts.closeViewer;
    if (closeViewer && receiptViewerIsOpen()) {
      if (typeof window.closeReceiptViewer === "function") window.closeReceiptViewer();
      else {
        document.getElementById("receipt-viewer")?.classList.add("hidden");
        document.body.style.overflow = "";
      }
      return;
    }
    if (!receiptViewerIsOpen()) document.body.style.overflow = "";
  }

  function currentPreviewImage() {
    const boxes = ["#income-preview img", "#receipt-preview img"];
    for (const sel of boxes) {
      const img = document.querySelector(sel);
      if (img && img.src) return img.src;
    }
    return null;
  }

  document.addEventListener("click", (e) => {
    const target = e.target;
    // Enlarge button inside the enhancement panel.
    if (target.classList && target.classList.contains("enh-enlarge")) {
      const src = currentPreviewImage();
      if (src) {
        openLightbox(src, false);
      } else if (latest && latest.receiptId) {
        openLightbox("", latest.isPdf, latest.receiptId);
      }
      return;
    }
    // Direct click on a scan preview or opened receipt/payslip photo.
    if (
      target.tagName === "IMG" &&
      target.closest("#receipt-preview, #income-preview, #receipt-viewer-body")
    ) {
      openLightbox(target.src, false);
    }
  });

  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape") return;
      if (!document.querySelector(".enh-lightbox")) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      closeLightbox({ closeViewer: true });
    },
    true
  );

  // Add a zoom affordance to preview images as they appear.
  const previewMo = new MutationObserver(() => {
    document.querySelectorAll("#receipt-preview img, #income-preview img").forEach((img) => {
      img.classList.add("enh-zoomable");
      img.title = "Click to enlarge";
    });
  });
  previewMo.observe(document.body, { childList: true, subtree: true });

  function patchPdfReceiptViewer() {
    const origOpen = window.openReceiptViewer;
    if (typeof origOpen === "function" && !origOpen.__haulagePdfSafe) {
      async function safeOpen(receiptId) {
        window.__haulageActiveReceiptId = receiptId;
        // Always run app.js first so `activeReceiptId` is set — Download / Share
        // / Delete in the viewer header close over that let, not window.
        const result = await origOpen.apply(this, arguments);
        const receipt = resolveReceipt(receiptId);
        const pdf = receipt && typeof window.isReceiptPdf === "function" && window.isReceiptPdf(receipt);
        const headerOpen = document.querySelector("#receipt-viewer [data-open-receipt-file]");
        const body = document.getElementById("receipt-viewer-body");
        const hasPreview =
          body &&
          (body.querySelector("img[src^='data:'], img[src^='blob:']") ||
            body.querySelector("iframe[src^='data:'], iframe[src^='blob:']"));
        if (!hasPreview && body) {
          try {
            const blob = await fetchReceiptBlob(receiptId);
            const objectUrl = URL.createObjectURL(blob);
            if (pdf || /pdf/i.test(blob.type || "")) {
              URL.revokeObjectURL(objectUrl);
              paintPdfViewerBody(body, receipt || { id: receiptId }, receiptId, "");
            } else {
              body.innerHTML = `<img src="${objectUrl}" alt="${esc((receipt && receipt.filename) || "Document")}" />`;
            }
          } catch (err) {
            body.innerHTML = `<p class="muted">${esc(
              (err && err.message) || "Photo file missing — re-upload this document on this app."
            )}</p>`;
          }
        }
        if (!pdf) {
          if (headerOpen) headerOpen.hidden = true;
          return result;
        }
        if (!body) return result;
        const iframe = body.querySelector("iframe");
        const img = body.querySelector("img");
        const thumb =
          (img && img.src) ||
          (iframe && /^data:image\//i.test(iframe.src) ? iframe.src : "") ||
          "";
        paintPdfViewerBody(body, receipt, receiptId, thumb);
        return result;
      }
      safeOpen.__haulagePdfSafe = true;
      window.openReceiptViewer = safeOpen;
    }
  }

  document.addEventListener(
    "click",
    (e) => {
      const viewerDownload = e.target.closest("#receipt-viewer-download");
      const viewerShare = e.target.closest("#receipt-viewer-share");
      if (viewerDownload || viewerShare) {
        const id = window.__haulageActiveReceiptId;
        if (!id) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        void openReceiptBlob(id, {
          download: Boolean(viewerDownload),
          preferShare: Boolean(viewerShare),
        }).catch((err) => {
          if (typeof toast === "function") toast(err.message || "Could not open the file");
        });
        return;
      }
      const openBtn = e.target.closest("[data-open-receipt-file]");
      if (openBtn) {
        e.preventDefault();
        e.stopPropagation();
        const id = openBtn.getAttribute("data-open-receipt-file");
        void openReceiptBlob(id, { download: false }).catch((err) => {
          if (typeof toast === "function") toast(err.message || "Could not open the file");
        });
        return;
      }
      const fileLink = e.target.closest('a[href*="/receipts/"][href*="/file"]');
      if (!fileLink) return;
      const href = fileLink.getAttribute("href") || "";
      const match = href.match(/\/receipts\/([^/?#]+)\/file/);
      if (!match) return;
      e.preventDefault();
      e.stopPropagation();
      const download = /[?&]download=1/.test(href) || /download/i.test(fileLink.textContent || "");
      void openReceiptBlob(decodeURIComponent(match[1]), { download }).catch((err) => {
        if (typeof toast === "function") toast(err.message || "Could not open the file");
      });
    },
    true
  );

  function todayIsoLocal() {
    try {
      return new Intl.DateTimeFormat("en-CA", {
        timeZone: "Australia/Brisbane",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date());
    } catch {
      const d = new Date();
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    }
  }

  function incomeTypeOptionsHtml(selected) {
    const form = document.getElementById("income-form");
    const sel = form && form.elements && form.elements.type;
    const want = selected || "salary_wages";
    if (sel && sel.options && sel.options.length) {
      return Array.from(sel.options)
        .map(
          (opt) =>
            `<option value="${esc(opt.value)}"${opt.value === want ? " selected" : ""}>${esc(opt.textContent)}</option>`
        )
        .join("");
    }
    return `<option value="salary_wages" selected>Salary / wages</option>`;
  }

  function paintIncomePdfConfirm(box, data, filename) {
    const o = (data && data.ocrResult) || {};
    const totals = Array.isArray(data.detectedTotals) ? data.detectedTotals.slice(0, 8) : [];
    const primary =
      (totals.find((t) => t.primary) || totals[0] || {}).amount ||
      o.netPay ||
      o.amount ||
      o.grossTotal ||
      "";
    const receiptId = data.receipt && data.receipt.id;
    if (data.ocrPending) {
      box.classList.remove("hidden");
      box.innerHTML = `<p class="muted" id="income-reading">Reading the document…</p>`;
      return;
    }
    const product = document.body.classList.contains("gotax-suite") ? "suite" : "haulage";
    const card = window.incomeReviewCard;
    const entity = card ? card.shownParty(o) : o.issuer || o.entity || o.vendor || "";
    const wantedType = card
      ? card.resolvedType(o, product)
      : o.suggestedIncomeType && o.suggestedIncomeType !== "salary_wages"
        ? o.suggestedIncomeType
        : product === "suite"
          ? "business_income"
          : "remittance_owner";
    const kindShown = card ? card.resolvedKind(o) : o.documentKind || "tax_invoice";
    box.classList.remove("hidden");
    if (card) {
      box.innerHTML = card.incomeReviewCardHtml(o, {
        product,
        filename: filename || "Document",
        primary,
      });
    } else box.innerHTML = `
      <div class="scan-confirm">
        <h3>${kindShown === "payslip" ? "Approve remittance / payslip?" : "Approve tax invoice?"}</h3>
        <p class="muted"><strong>${esc(filename || "Document")}</strong> scanned for income summary</p>
        <div class="income-mini-summary">
          <div class="income-mini-title">${esc(entity || "Entity / company")}</div>
          <div class="income-mini-row"><span>Gross total</span><strong>${fmt(o.grossTotal ?? o.amount ?? 0)}</strong></div>
          <div class="income-mini-row"><span>Amount / net</span><strong>${fmt(primary || 0)}</strong></div>
        </div>
        <div class="form-grid scan-confirm-form">
          <label>Entity / company<input type="text" id="income-confirm-entity" value="${esc(entity)}" /></label>
          <label>ABN<input type="text" id="income-confirm-abn" value="${esc(o.vendorAbn || o.abn || "")}" placeholder="11 222 333 444" /></label>
          <label>Date<input type="date" id="income-confirm-date" value="${esc(o.issueDate || o.date || "")}" /></label>
          <label>Document kind
            <select id="income-confirm-kind">
              <option value="">—</option>
              <option value="tax_invoice" ${kindShown === "tax_invoice" ? "selected" : ""}>Tax invoice</option>
              <option value="invoice" ${kindShown === "invoice" ? "selected" : ""}>Invoice</option>
              <option value="remittance" ${kindShown === "remittance" ? "selected" : ""}>Remittance</option>
              <option value="payslip" ${kindShown === "payslip" ? "selected" : ""}>Payslip</option>
            </select>
          </label>
          <label>Type<select id="income-confirm-type">${incomeTypeOptionsHtml(
            wantedType
          )}</select></label>
          <label>Gross ($)<input type="number" id="income-confirm-gross" step="0.01" min="0" value="${o.grossTotal ?? primary ?? ""}" /></label>
          <label>Taxable ($)<input type="number" id="income-confirm-taxable" step="0.01" min="0" value="${o.taxableIncome ?? ""}" /></label>
          <label>GST ($)<input type="number" id="income-confirm-gst" step="0.01" min="0" value="${o.gstAmount ?? o.gst ?? ""}" /></label>
          <label class="scan-confirm-amount-label">Net ($)
            <input type="number" id="income-confirm-amount" step="0.01" min="0" value="${o.netPay ?? primary ?? ""}" required />
          </label>
          <label>Description<input type="text" id="income-confirm-description" value="${esc(o.description || "")}" /></label>
        </div>
        <div class="scan-confirm-actions">
          <button type="button" class="btn primary" id="income-confirm-yes">Approve &amp; save</button>
          <button type="button" class="btn secondary" id="income-confirm-discard">Discard</button>
        </div>
      </div>`;
    const yes = document.getElementById("income-confirm-yes");
    const no = document.getElementById("income-confirm-discard");
    if (yes) yes.addEventListener("click", () => void confirmIncomePdfScan(receiptId, true));
    if (no) no.addEventListener("click", () => void confirmIncomePdfScan(receiptId, false));
  }

  async function confirmIncomePdfScan(receiptId, confirmed) {
    const box = document.getElementById("income-scan-result");
    stopDeferredScanPoll();
    window.__haulageBlockRefreshAll = 0;
    window.__haulageSkipNextRefreshAll = false;
    if (!confirmed) {
      try {
        if (receiptId) {
          await origFetch(`${haulageApiRoot()}/receipts/${encodeURIComponent(receiptId)}`, {
            method: "DELETE",
            credentials: "same-origin",
          });
        }
      } catch {
        /* already gone */
      }
      if (typeof window.haulageReleaseLedgerRefresh === "function") window.haulageReleaseLedgerRefresh();
      if (typeof window.haulageDropReceipt === "function") window.haulageDropReceipt(receiptId);
      if (box) {
        box.classList.add("hidden");
        box.innerHTML = "";
      }
      if (typeof window.clearIncomeFormFields === "function") window.clearIncomeFormFields();
      if (typeof window.renderIncomeList === "function") window.renderIncomeList();
      if (typeof window.renderExpenseList === "function") window.renderExpenseList();
      if (typeof window.renderExpenseTotals === "function") window.renderExpenseTotals();
      const preview = document.getElementById("income-preview");
      if (preview) {
        preview.classList.add("hidden");
        preview.innerHTML = "";
      }
      if (typeof window.toast === "function") window.toast("Upload discarded");
      return;
    }
    const amount = Number(document.getElementById("income-confirm-amount")?.value);
    if (!Number.isFinite(amount) || amount === 0) {
      if (typeof window.toast === "function") {
        window.toast("Enter the document total. Use a negative amount for a credit note.");
      }
      document.getElementById("income-confirm-amount")?.focus();
      return;
    }
    const entity = document.getElementById("income-confirm-entity")?.value || "";
    const gross = Number(document.getElementById("income-confirm-gross")?.value || amount);
    const gst = Number(document.getElementById("income-confirm-gst")?.value || 0);
    const taxableField = Number(document.getElementById("income-confirm-taxable")?.value);
    const payload = {
      confirmed: true,
      purpose: "income",
      amount,
      netPay: Number(document.getElementById("income-confirm-amount")?.value || amount),
      grossTotal: Number.isFinite(gross) ? gross : amount,
      gstAmount: Number.isFinite(gst) ? gst : 0,
      taxableIncome: Number.isFinite(taxableField)
        ? taxableField
        : Number.isFinite(gross)
          ? Math.round((gross - (Number.isFinite(gst) ? gst : 0)) * 100) / 100
          : amount,
      entity,
      vendor: entity,
      vendorAbn: document.getElementById("income-confirm-abn")?.value || "",
      documentKind: document.getElementById("income-confirm-kind")?.value || "",
      date: document.getElementById("income-confirm-date")?.value || "",
      type:
        document.getElementById("income-confirm-type")?.value ||
        (document.body.classList.contains("gotax-suite") ? "business_income" : "remittance_owner"),
      description: document.getElementById("income-confirm-description")?.value || "",
    };
    const controller = new AbortController();
    const timer = setTimeout(() => {
      try {
        controller.abort();
      } catch {
        /* already finished */
      }
    }, 20000);
    stopOcrProgress({ silent: true });
    try {
      let res = await origFetch(`${haulageApiRoot()}/receipts/${encodeURIComponent(receiptId)}/confirm`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      let data = await res.json().catch(() => ({}));
      if (data && data.possibleDuplicate && !payload.forceDuplicate) {
        const proceed = await promptDuplicateContinue(data);
        if (!proceed) {
          if (typeof window.toast === "function") {
            window.toast("Not saved — that date and amount is already in the ledger.");
          }
          return;
        }
        payload.forceDuplicate = true;
        res = await origFetch(`${haulageApiRoot()}/receipts/${encodeURIComponent(receiptId)}/confirm`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        data = await res.json().catch(() => ({}));
      }
      if (!res.ok) throw new Error(data.error || "Could not save totals");
      if (box) {
        box.classList.add("hidden");
        box.innerHTML = "";
      }
      if (typeof window.toast === "function") window.toast("Saved");
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (typeof window.haulageReleaseLedgerRefresh === "function") window.haulageReleaseLedgerRefresh();
      window.__haulageBlockRefreshAll = 0;
      window.__haulageSkipNextRefreshAll = false;
      window.__haulageQuietUntil = 0;
      window.__haulageForceLiveRefresh = true;
      if (typeof window.haulageApplyConfirmedReceipt === "function") {
        window.haulageApplyConfirmedReceipt("income", data && data.entry, receiptId);
      }
      if (typeof window.refreshAll === "function") await window.refreshAll();
    } catch (err) {
      const timedOut = err && err.name === "AbortError";
      const message = timedOut
        ? "Saving took too long. The document is still under Needs approval — open it from the gallery to finish."
        : (err && err.message) || "Could not save totals";
      if (box && !box.querySelector(".saving-error")) {
        box.insertAdjacentHTML("beforeend", `<p class="muted saving-error">${esc(message)}</p>`);
      }
      if (typeof window.toast === "function") window.toast(message);
    } finally {
      clearTimeout(timer);
      stopOcrProgress({ silent: true });
    }
  }

  async function scanPdfViaOrigFetch(blob, purpose, forceDuplicate) {
    const form = await buildScanFormDataFromFile(blob, {
      purpose,
      filename: blob.name,
      mimeType: "application/pdf",
      forceDuplicate: Boolean(forceDuplicate),
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PDF_SCAN_TIMEOUT_MS);
    try {
      const res = await origFetch(
        `${haulageApiRoot()}/receipts/scan`,
        withSuiteProductHeader({
          method: "POST",
          credentials: "same-origin",
          body: form,
          signal: controller.signal,
        })
      );
      const data = await res.json().catch(() => ({}));
      return { status: res.status, data };
    } catch (err) {
      if (err && err.name === "AbortError") {
        throw new Error(
          "Server is busy — your file may still have saved. Check Needs approval before re-uploading."
        );
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async function uploadIncomePdf(file) {
    const pickBtn = document.getElementById("pick-income");
    const cameraBtn = document.getElementById("pick-income-camera");
    const box = document.getElementById("income-scan-result");
    const preview = document.getElementById("income-preview");
    if (pickBtn) {
      pickBtn.disabled = true;
      pickBtn.textContent = "Scanning remittance / payslip…";
    }
    if (cameraBtn) cameraBtn.disabled = true;
    try {
      quietUiAfterScanSave();
      const blob = await copyPdfToMemory(file);
      pendingScanFile = blob;
      clearScanFileInputs();
      if (preview) {
        preview.classList.remove("hidden");
        preview.innerHTML = `<p class="muted pdf-preview-note">${esc(
          blob.name || file.name || "PDF"
        )} stays in the app. It is not downloaded to this device.</p>`;
      }
      if (box) {
        box.classList.remove("hidden");
        box.innerHTML = `<p class="muted">Reading the document…</p>`;
      }
      startOcrProgress("income", "reading");
      await yieldToUi();
      let { status, data } = await scanPdfViaOrigFetch(blob, "income", false);
      if (data && data.possibleDuplicate) {
        setOcrProgressPhase("awaiting-duplicate");
        const proceed = await promptDuplicateContinue(data);
        if (!proceed) {
          stopOcrProgress({ silent: true });
          if (box) {
            box.classList.remove("hidden");
            box.innerHTML = `<p class="muted">Upload cancelled — possible duplicate detected.</p>`;
          }
          return;
        }
        setOcrProgressPhase("rereading");
        await yieldToUi();
        ({ status, data } = await scanPdfViaOrigFetch(blob, "income", true));
      }
      if (status === 401 || status === 403) {
        throw new Error((data && data.error) || "Log in before uploading.");
      }
      if (!data || !data.receipt) {
        throw new Error((data && data.error) || "Scan failed");
      }
      const incomeOcr = (data && data.ocrResult) || {};
      const incomeTotals = (data && data.detectedTotals) || [];
      const incomePrimary = (incomeTotals.find((row) => row && row.primary) || incomeTotals[0] || {}).amount;
      const incomeHint = [incomePrimary, incomeOcr.amount, incomeOcr.grossTotal, incomeOcr.netPay].find((value) => {
        const n = Number(value);
        return Number.isFinite(n) && n !== 0;
      });
      stopOcrProgress({
        amount: incomeHint,
        pending: Boolean(data && data.ocrPending) || Boolean(incomeOcr.ocrPending),
      });
      latest = null;
      await yieldToUi();
      await new Promise((resolve) => setTimeout(resolve, 80));
      if (preview && data.receipt && data.receipt.id) {
        const title = blob.name || file.name || "PDF preview";
        preview.classList.remove("hidden");
        preview.innerHTML = `<p class="muted">Loading preview…</p>`;
        try {
          const shot = await origFetch(
            `${haulageApiRoot()}/receipts/${encodeURIComponent(data.receipt.id)}/image`,
            { credentials: "same-origin" }
          );
          const shotBody = await shot.json().catch(() => ({}));
          if (shotBody && shotBody.dataUrl && /^data:image\//i.test(String(shotBody.dataUrl))) {
            preview.innerHTML = `<img class="pdf-preview-img" alt="${esc(title)}" src="${shotBody.dataUrl}" />`;
          } else {
            preview.innerHTML = `<p class="muted pdf-preview-note">${esc(
              title
            )} is saved. The file is not downloaded.</p>`;
          }
        } catch {
          preview.innerHTML = `<p class="muted pdf-preview-note">${esc(
            title
          )} is saved. The file is not downloaded.</p>`;
        }
      }
      if (box) paintIncomePdfConfirm(box, data, blob.name || file.name);
      if (data.ocrPending && data.receipt && data.receipt.id) {
        scheduleDeferredScanPoll(data.receipt.id, "income");
      }
      if (typeof window.toast === "function") {
        window.toast("Income summary ready — approve before saving");
      }
    } catch (err) {
      stopOcrProgress({ silent: true });
      if (box) {
        box.classList.remove("hidden");
        box.innerHTML = `<h3>Could not upload file</h3><p class="muted">${esc(
          err && err.message ? err.message : "Scan failed"
        )}</p>`;
      }
      if (typeof window.toast === "function") window.toast(err.message || "Scan failed");
    } finally {
      pendingScanFile = null;
      if (pickBtn) {
        pickBtn.disabled = false;
        pickBtn.textContent = "Upload file";
      }
      if (cameraBtn) cameraBtn.disabled = false;
    }
  }

  function patchUploadSkipRefresh() {
    const origIncome = window.uploadIncomeFile;
    if (typeof origIncome === "function" && !origIncome.__haulagePdfIsolate) {
      async function patchedIncome(file) {
        if (isPdfFile(file)) return uploadIncomePdf(file);
        quietUiAfterScanSave();
        return origIncome.apply(this, arguments);
      }
      patchedIncome.__haulagePdfIsolate = true;
      window.uploadIncomeFile = patchedIncome;
    }
    const origExpense = window.uploadReceiptFile;
    if (typeof origExpense === "function" && !origExpense.__haulagePdfIsolate) {
      async function patchedExpense(file) {
        quietUiAfterScanSave();
        return origExpense.apply(this, arguments);
      }
      patchedExpense.__haulagePdfIsolate = true;
      window.uploadReceiptFile = patchedExpense;
    }
  }

  function init() {
    bindScanEditGuards();
    bindReceiptViewerClose();
    patchReceiptFileActions();
    patchIncomeConfirmPayload();
    patchManualIncomeForm();
    patchPrefillIncomeForm();
    patchPdfReceiptViewer();
    patchRenderStats();
    patchRenderReport();
    patchRenderForecast();
    patchRefreshEofyLive();
    patchLoadForecast();
    setTimeout(patchRenderStats, 0);
    setTimeout(patchRenderReport, 0);
    setTimeout(patchRenderForecast, 0);
    setTimeout(patchRefreshEofyLive, 0);
    setTimeout(patchLoadForecast, 0);
    installQuietRefreshAll();
    patchUploadSkipRefresh();
    setTimeout(installQuietRefreshAll, 0);
    setTimeout(patchUploadSkipRefresh, 0);
    setTimeout(installQuietRefreshAll, 500);
    setTimeout(patchUploadSkipRefresh, 500);
    setTimeout(patchReceiptFileActions, 0);
    setTimeout(patchReceiptFileActions, 500);
    observe("scan-result", "expense");
    observe("income-scan-result", "income");
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();

/*
 * Accounts + alerts layer.
 * Lets a first-time user create a profile (username/password) under the Profile
 * tab, logs existing users in, and shows a missing-data alert banner. On a
 * successful auth change the page reloads so app.js re-fetches the now
 * user-scoped data (receipts, income, EOFY projections, tax values).
 */
(function () {
  "use strict";

  const API = `${window.location.origin}/api/haulage`;

  /** Capacitor Play / App Store WebView — hide Stripe checkout (not store IAP). */
  function isNativeShell() {
    try {
      if (typeof navigator !== "undefined" && /\b(DriverHubApp|GoTaxationSuiteApp|GoDriverHubApp)\b/i.test(navigator.userAgent || "")) {
        return true;
      }
      const cap = window.Capacitor;
      if (cap && typeof cap.isNativePlatform === "function") {
        return Boolean(cap.isNativePlatform());
      }
      if (cap && typeof cap.getPlatform === "function") {
        const platform = cap.getPlatform();
        return platform === "ios" || platform === "android";
      }
    } catch {
      /* ignore */
    }
    return false;
  }
  window.haulageIsNativeShell = isNativeShell;

  /**
   * Go Taxation Suite and GoTaxation Hub iOS shells. Android WebViews
   * (DriverHubApp) and desktop/mobile browsers do not match, so their plan
   * buttons stay as they are.
   */
  function isIosShell() {
    try {
      const cap = window.Capacitor;
      if (cap && typeof cap.getPlatform === "function" && cap.getPlatform() === "ios") return true;
      const ua = String((typeof navigator !== "undefined" && navigator.userAgent) || "");
      if (!/iPhone|iPad|iPod/i.test(ua)) return false;
      if (/\bGoTaxationSuiteApp\b/i.test(ua)) return true;
      if (/\bGoDriverHubApp\b/i.test(ua)) return true;
    } catch {
      /* ignore */
    }
    return false;
  }
  window.haulageIsIosShell = isIosShell;

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  async function apiPost(path, body) {
    const res = await fetch(`${API}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(body || {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || "Request failed");
      err.data = data;
      throw err;
    }
    return data;
  }

  async function apiGet(path) {
    const res = await fetch(`${API}${path}`, { credentials: "same-origin" });
    return res.json().catch(() => ({}));
  }

  async function apiDelete(path) {
    const res = await fetch(`${API}${path}`, {
      method: "DELETE",
      credentials: "same-origin",
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Request failed");
    return data;
  }

  async function apiPut(path, body) {
    const res = await fetch(`${API}${path}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(body || {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Request failed");
    return data;
  }

  function byId(id) {
    return document.getElementById(id);
  }

  function setMessage(text, isError) {
    const el = byId("auth-message");
    if (!el) return;
    el.textContent = text || "";
    el.style.color = isError ? "var(--red)" : "var(--text-dim)";
  }

  function setTitleMessage(text, isError) {
    const el = byId("title-auth-message");
    if (!el) return;
    el.textContent = text || "";
    el.classList.toggle("is-error", Boolean(isError));
  }

  const HUB_APP_KEY = "driverhub-selected-app";

  function getSelectedHubApp() {
    try {
      let app = localStorage.getItem(HUB_APP_KEY) || "";
      // Migrate pre-rename Finance Hub and retired Fuel Hub selections
      if (app === "financehub" || app === "fuelhub") {
        app = "taxationhub";
        localStorage.setItem(HUB_APP_KEY, app);
      }
      return app;
    } catch {
      return "";
    }
  }

  function setSelectedHubApp(appId) {
    try {
      if (appId) localStorage.setItem(HUB_APP_KEY, appId);
      else localStorage.removeItem(HUB_APP_KEY);
    } catch {
      /* ignore */
    }
  }

  /**
   * GoTaxation Hub marketing CTAs use ?app=taxationhub.
   * Keep the allow-list in sync with lib/taxationhub-public-origin.js preferredHubApp.
   * Any other value is ignored so /haulage/ with no query is unchanged.
   */
  function preferredHubAppFromUrl() {
    try {
      const app = String(new URLSearchParams(window.location.search || "").get("app") || "")
        .trim()
        .toLowerCase();
      if (app === "taxationhub" || app === "financehub") return "taxationhub";
    } catch {
      /* ignore */
    }
    return "";
  }

  function unlockApp() {
    document.body.classList.remove("auth-locked");
    const screen = byId("title-screen");
    if (screen) screen.setAttribute("aria-hidden", "true");
  }

  function lockApp() {
    document.body.classList.add("auth-locked");
    const screen = byId("title-screen");
    if (screen) screen.setAttribute("aria-hidden", "false");
  }

  function isGoTaxSuite() {
    return Boolean(document.body && document.body.classList.contains("gotax-suite"));
  }

  function fallbackMonthlyPrice() {
    return isGoTaxSuite() ? "$10/month" : "$5/month";
  }

  function fallbackYearlyPrice() {
    return isGoTaxSuite() ? "$110/year" : "$60/year";
  }

  /** Show GoTaxation Hub login forms (signed out). */
  function showDriverHubLogin() {
    lockApp();
    byId("title-auth-panel")?.classList.remove("hidden");
    byId("title-hub-picker")?.classList.add("hidden");
    setSelectedHubApp("");
  }

  function openTaxationHub(user) {
    setSelectedHubApp("taxationhub");
    unlockApp();
    showAuthState(user || null);
    window.dispatchEvent(new CustomEvent("haulage:taxationhub-open"));
  }

  function readTitleCreds() {
    return {
      username: (byId("title-auth-username") || {}).value || "",
      password: (byId("title-auth-password") || {}).value || "",
      email: (byId("title-auth-email") || {}).value || "",
    };
  }

  async function refreshPasswordStrength(passwordElId, usernameElId, outElId) {
    const out = byId(outElId);
    const password = (byId(passwordElId) || {}).value || "";
    const userEl = byId(usernameElId);
    const username = userEl
      ? String(userEl.value != null && "value" in userEl ? userEl.value : userEl.textContent || "")
          .replace(/\s*\(primary mod\)\s*$/i, "")
          .trim()
      : "";
    if (!out) return;
    if (!password) {
      out.textContent = "";
      out.dataset.level = "";
      return;
    }
    try {
      const data = await apiPost("/auth/password-strength", { password, username });
      out.textContent = data.message || "";
      out.dataset.level = data.label || "weak";
      if (data.hints && data.hints.length && data.label !== "strong") {
        out.textContent = `${data.message} ${data.hints[0]}`;
      }
    } catch {
      /* ignore */
    }
  }

  function showTitleRegisterMode(isRegister) {
    const emailWrap = byId("title-auth-email-wrap");
    const hint = byId("title-password-hint");
    const strength = byId("title-password-strength");
    const pwd = byId("title-auth-password");
    const loginBtn = byId("title-auth-login");
    const registerBtn = byId("title-auth-register");
    const backLogin = byId("title-auth-back-login");
    const headline = document.querySelector("#title-auth-panel .title-screen-headline");
    const sub = document.querySelector("#title-auth-panel .title-screen-sub");
    const titleScreen = byId("title-screen");
    const suite = isGoTaxSuite();
    if (headline && headline.dataset.loginCopy == null) {
      headline.dataset.loginCopy = headline.textContent || "";
    }
    if (sub && sub.dataset.loginCopy == null) {
      sub.dataset.loginCopy = sub.textContent || "";
    }
    if (emailWrap) emailWrap.classList.toggle("hidden", !isRegister);
    if (hint) hint.classList.toggle("hidden", !isRegister);
    if (strength) strength.classList.toggle("hidden", !isRegister);
    if (pwd) {
      pwd.autocomplete = isRegister ? "new-password" : "current-password";
      pwd.placeholder = isRegister ? "Strong password (8+ chars)" : "Your password";
    }
    // Creating a profile: hide Log in and highlight Create so new users are not confused.
    if (loginBtn) {
      loginBtn.classList.toggle("hidden", Boolean(isRegister));
      loginBtn.classList.toggle("primary", !isRegister);
      loginBtn.classList.toggle("secondary", Boolean(isRegister));
    }
    if (registerBtn) {
      registerBtn.classList.toggle("primary", Boolean(isRegister));
      registerBtn.classList.toggle("secondary", !isRegister);
    }
    if (backLogin) backLogin.classList.toggle("hidden", !isRegister);
    if (titleScreen) titleScreen.classList.toggle("title-register-open", Boolean(isRegister));
    if (headline) {
      if (isRegister) {
        headline.textContent = suite
          ? "Create your Go Taxation Suite profile."
          : "Create your GoTaxation Hub profile.";
      } else {
        headline.textContent = suite
          ? headline.dataset.loginCopy || "Tax records for employees, sole traders and partnerships."
          : "One login for every driver app.";
      }
    }
    if (sub) {
      if (isRegister) {
        sub.textContent = suite
          ? "Choose a username, email and strong password. You’ll use this login for Go Taxation Suite."
          : "Choose a username, email and strong password. You’ll use this login for Taxation Hub.";
      } else {
        sub.textContent = suite
          ? sub.dataset.loginCopy ||
            "Sign in to compile PAYG salary, business income and deductible expenses into a live EOFY report."
          : "Sign in with your GoTaxation Hub account to open Taxation Hub.";
      }
    }
    const form = byId("title-auth-form");
    if (form) form.classList.toggle("title-register-mode", Boolean(isRegister));
    void refreshTrialHints({ highlightRegister: isRegister });
  }

  function trialHintText(offer, { highlightRegister } = {}) {
    if (!offer) return "";
    const price = offer.priceLabel || fallbackMonthlyPrice();
    const yearly = offer.priceYearlyLabel || fallbackYearlyPrice();
    const uploads = offer.freeUploadsPerMonth || 15;
    const reports = offer.freeOnscreenReports || 1;
    const plus = offer.trialLabel || "Pro+";
    if (offer.open) {
      const months = offer.trialMonths || 3;
      const base = `Every new profile includes ${months} months of ${plus} (full Pro access).`;
      if (highlightRegister) {
        return `${base} Create your profile to start — or subscribe to Pro (${price}) from day one.`;
      }
      return `${base} Subscribe to Pro (${price}) anytime, including from day one.`;
    }
    const base = `New profiles start on Free (${uploads} uploads/month + ${reports} on-screen EOFY report).`;
    if (highlightRegister) {
      return `${base} Upgrade to Pro (${price} or ${yearly}) anytime, or ask the primary mod for complimentary ${plus} — same full access.`;
    }
    return `${base} Pro (${price} or ${yearly}) is the paid plan. ${plus} is complimentary full Pro access from the primary mod.`;
  }

  async function refreshTrialHints(opts = {}) {
    try {
      let offer;
      try {
        offer = await apiGet("/billing/trial");
      } catch {
        offer = await apiGet("/billing/founding");
      }
      const text = trialHintText(offer, opts);
      for (const id of ["title-trial-hint", "auth-trial-hint", "title-founding-hint", "auth-founding-hint"]) {
        const el = byId(id);
        if (!el) continue;
        if (!text) {
          el.hidden = true;
          el.textContent = "";
          continue;
        }
        el.hidden = false;
        el.textContent = text;
        el.classList.add("trial-open");
        el.classList.remove("trial-closed", "founding-closed");
      }
    } catch {
      /* non-fatal */
    }
  }

  function showTitleRecoverMode(show) {
    const authForm = byId("title-auth-form");
    const recoverForm = byId("title-recover-form");
    if (authForm) authForm.classList.toggle("hidden", show);
    if (recoverForm) recoverForm.classList.toggle("hidden", !show);
    if (!show) {
      const linkBox = byId("title-recover-dev");
      if (linkBox) {
        linkBox.classList.add("hidden");
        linkBox.innerHTML = "";
      }
    }
  }

  /** Show same-origin recovery CTA when SMTP/email delivery is unavailable. */
  function showRecoveryLinkFallback(data) {
    const box = byId("title-recover-dev");
    if (!box) return;
    const url = data.recoveryUrl || data.devRecoveryUrl;
    if (!url) {
      box.classList.add("hidden");
      box.innerHTML = "";
      return;
    }
    box.classList.remove("hidden");
    box.innerHTML = `
      <p class="title-recover-fallback-msg">Continue below to reveal your username and choose a new password.</p>
      <a class="btn primary title-recover-continue" href="${esc(url)}">Continue to reset password</a>`;
  }

  function wireTitleScreen() {
    const form = byId("title-auth-form");
    const loginBtn = byId("title-auth-login");
    const registerBtn = byId("title-auth-register");
    const forgotBtn = byId("title-auth-forgot");
    const recoverForm = byId("title-recover-form");
    if (!form || form.dataset.wired) return;
    form.dataset.wired = "1";

    let registerMode = false;

    async function doLogin() {
      setTitleMessage(isGoTaxSuite() ? "Signing in…" : "Logging in to GoTaxation Hub…");
      try {
        await apiPost("/auth/login", readTitleCreds());
        resetReviewShown();
        // Empty string still clears to the picker. ?app=taxationhub keeps Taxation Hub.
        setSelectedHubApp(preferredHubAppFromUrl());
        window.location.reload();
      } catch (e) {
        setTitleMessage(e.message, true);
        if (/recover|failed sign-ins|Forgot/i.test(e.message || "")) {
          showTitleRecoverMode(true);
          const data = e.data || {};
          if (data.recoveryUrl || data.devRecoveryUrl) {
            setTitleMessage(
              e.message ||
                "Too many failed sign-ins. Continue below to reset your password.",
              true
            );
            showRecoveryLinkFallback(data);
          }
        }
      }
    }

    async function doRegister() {
      if (!registerMode) {
        registerMode = true;
        showTitleRegisterMode(true);
        setTitleMessage(
          isGoTaxSuite()
            ? "Choose a strong password and add your email so you can recover this Go Taxation Suite profile later."
            : "Choose a strong password and add your email so you can recover this GoTaxation Hub profile later.",
          false
        );
        byId("title-auth-email")?.focus();
        return;
      }
      setTitleMessage(
        isGoTaxSuite() ? "Creating your Go Taxation Suite profile…" : "Creating GoTaxation Hub profile…"
      );
      try {
        const creds = readTitleCreds();
        if (!creds.email) {
          setTitleMessage("Email is required when creating a profile.", true);
          return;
        }
        await apiPost("/auth/register", creds);
        resetReviewShown();
        setSelectedHubApp(preferredHubAppFromUrl());
        window.location.reload();
      } catch (e) {
        setTitleMessage(e.message, true);
      }
    }

    byId("hub-open-taxationhub")?.addEventListener("click", async () => {
      try {
        const me = await apiGet("/auth/me");
        if (!(me.user && me.user.username)) {
          showDriverHubLogin();
          setTitleMessage(isGoTaxSuite() ? "Sign in first." : "Sign in to GoTaxation Hub first.", true);
          return;
        }
        openTaxationHub(me.user);
        if (!reviewAlreadyShown()) {
          const alertData = await apiGet("/alerts");
          renderAlerts(alertData.alerts, alertData.user);
          markReviewShown();
        }
      } catch (err) {
        const hubMsg = byId("title-hub-message");
        if (hubMsg) {
          hubMsg.textContent = err.message || "Could not open Taxation Hub.";
          hubMsg.classList.add("is-error");
        }
      }
    });

    byId("title-hub-logout")?.addEventListener("click", async () => {
      try {
        await apiPost("/auth/logout", {});
      } catch {
        /* ignore */
      }
      window.dispatchEvent(new CustomEvent("haulage:auth-logout"));
      resetReviewShown();
      setSelectedHubApp("");
      window.location.reload();
    });


    byId("title-auth-password")?.addEventListener("input", () => {
      if (registerMode) {
        void refreshPasswordStrength(
          "title-auth-password",
          "title-auth-username",
          "title-password-strength"
        );
      }
    });

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (registerMode) void doRegister();
      else void doLogin();
    });
    if (loginBtn) {
      loginBtn.addEventListener("click", (e) => {
        e.preventDefault();
        registerMode = false;
        showTitleRegisterMode(false);
        void doLogin();
      });
    }
    if (registerBtn) {
      registerBtn.addEventListener("click", (e) => {
        e.preventDefault();
        void doRegister();
      });
    }
    byId("title-auth-back-login")?.addEventListener("click", (e) => {
      e.preventDefault();
      registerMode = false;
      showTitleRegisterMode(false);
      setTitleMessage("");
      byId("title-auth-username")?.focus();
    });
    if (forgotBtn) {
      forgotBtn.addEventListener("click", (e) => {
        e.preventDefault();
        showTitleRecoverMode(true);
        setTitleMessage("");
      });
    }
    byId("title-recover-back")?.addEventListener("click", () => {
      showTitleRecoverMode(false);
      setTitleMessage("");
    });
    if (recoverForm && !recoverForm.dataset.wired) {
      recoverForm.dataset.wired = "1";
      recoverForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        setTitleMessage("Sending recovery link…");
        const email = (byId("title-recover-email") || {}).value || "";
        try {
          const data = await apiPost("/auth/recover/request", { email });
          setTitleMessage(data.message || "Check your email for a recovery link.");
          if (data.recoveryUrl || data.devRecoveryUrl) {
            showRecoveryLinkFallback(data);
          } else {
            showRecoveryLinkFallback({});
          }
        } catch (err) {
          setTitleMessage(err.message, true);
        }
      });
    }
  }

  function updateBrandSignedIn(username) {
    const brand = document.querySelector(".sidebar-brand");
    if (!brand) return;
    let badge = brand.querySelector(".brand-signed-in");
    if (username) {
      if (!badge) {
        badge = document.createElement("span");
        badge.className = "brand-signed-in";
        brand.appendChild(badge);
      }
      badge.textContent = `(signed in as ${username})`;
      badge.hidden = false;
    } else if (badge) {
      badge.hidden = true;
      badge.textContent = "";
    }
  }

  function showAuthState(user) {
    updateBrandSignedIn(user && user.username ? user.username : null);
    window.__haulageUser = user && user.username ? user : null;
    const outEl = byId("auth-logged-out");
    const inEl = byId("auth-logged-in");
    if (!outEl || !inEl) return;
    if (user && user.username) {
      outEl.classList.add("hidden");
      inEl.classList.remove("hidden");
      const nameEl = byId("auth-current-user");
      if (nameEl) {
        nameEl.textContent = user.username;
        if (user.isAdmin) nameEl.textContent += " (primary mod)";
      }
      const emailEl = byId("auth-profile-email");
      if (emailEl) emailEl.value = user.email || "";
      const presets = user.presets || {};
      if (byId("preset-workuse")) byId("preset-workuse").value = presets.defaultWorkUsePercent ?? "";
      if (byId("preset-category")) byId("preset-category").value = presets.defaultCategory ?? "";
      applyProfilePresetsToExpenseForms({ forceWorkUse: true });
      byId("auth-delete-block")?.classList.toggle("hidden", Boolean(user.isAdmin));
      void refreshBillingPanel();
    } else {
      outEl.classList.remove("hidden");
      inEl.classList.add("hidden");
      clearBillingPanel();
    }
    const adminPanel = byId("admin-panel");
    if (adminPanel && !(user && user.isAdmin)) {
      adminPanel.classList.add("hidden");
      adminListRequested = false;
      const list = byId("admin-user-list");
      if (list) list.innerHTML = "";
    }
    ensureAdminOpenButton(Boolean(user && user.isAdmin));
  }

  /** Profile presets used by expense forms / scan confirm (not income; not car claims). */
  function readProfilePresets() {
    const presets = (window.__haulageUser && window.__haulageUser.presets) || {};
    const workRaw = Number(presets.defaultWorkUsePercent);
    const workUse =
      Number.isFinite(workRaw) && workRaw >= 0 && workRaw <= 100 ? Math.round(workRaw) : null;
    const category = String(presets.defaultCategory || "").trim() || null;
    return { workUse, category };
  }

  function isWeakExpenseCategory(id) {
    const v = String(id || "")
      .trim()
      .toLowerCase();
    return !v || v === "other_work" || v === "other";
  }

  function setSelectValueIfPresent(selectEl, value) {
    if (!selectEl || value == null || value === "") return false;
    const canonical =
      typeof globalThis.haulageCanonicalCategory === "function"
        ? globalThis.haulageCanonicalCategory(value)
        : value;
    let ok = [...selectEl.options].some((o) => o.value === canonical);
    if (!ok && typeof globalThis.haulageOfficialCategoryLabel === "function") {
      const label = globalThis.haulageOfficialCategoryLabel(canonical);
      if (label) {
        const opt = document.createElement("option");
        opt.value = canonical;
        opt.textContent = label;
        selectEl.appendChild(opt);
        ok = true;
      }
    }
    if (!ok) return false;
    selectEl.value = canonical;
    return true;
  }

  /**
   * Prefill general expense work-use % and category from Profile → Presets.
   * Does not touch Car Expenses claim forms (those use the active vehicle %).
   */
  function applyProfilePresetsToExpenseForms(opts = {}) {
    const { workUse, category } = readProfilePresets();
    const forceWorkUse = Boolean(opts.forceWorkUse);

    const markWorkField = (workField) => {
      if (!workField || workUse == null) return;
      const cur = Number(workField.value);
      if (forceWorkUse || !Number.isFinite(cur) || workField.value === "" || cur === 100) {
        workField.value = String(workUse);
        workField.dataset.fromProfilePreset = "1";
        workField.title = `From Profile presets (${workUse}% work use)`;
        if (!workField.__presetInputHook) {
          workField.__presetInputHook = true;
          workField.addEventListener("input", () => {
            delete workField.dataset.fromProfilePreset;
            workField.title = "";
          });
        }
      }
    };

    const manualForm = byId("manual-receipt-form");
    if (manualForm && manualForm.elements) {
      markWorkField(manualForm.elements.workUsePercent);
      const catField =
        byId("manual-receipt-category") || (manualForm.elements && manualForm.elements.category);
      if (catField && category && (forceWorkUse || isWeakExpenseCategory(catField.value))) {
        setSelectValueIfPresent(catField, category);
      }
    }

    markWorkField(byId("scan-confirm-work"));
    const scanCat = byId("scan-confirm-category");
    if (scanCat && category && (forceWorkUse || isWeakExpenseCategory(scanCat.value))) {
      setSelectValueIfPresent(scanCat, category);
    }

    // Keep awaiting-approve modal category in sync when still weak.
    const awaitCat = byId("enh-await-category");
    if (awaitCat && category && isWeakExpenseCategory(awaitCat.value)) {
      awaitCat.value = category;
    }
  }
  window.haulageApplyProfilePresets = applyProfilePresetsToExpenseForms;

  let cachedEntitlements = null;

  function clearBillingPanel() {
    cachedEntitlements = null;
    window.__haulageForecastAccess = null;
    window.__haulageEntitlements = null;
    const status = byId("billing-status");
    const uploads = byId("billing-uploads");
    const msg = byId("billing-message");
    if (status) status.textContent = "Sign in to see your plan.";
    if (uploads) uploads.textContent = "";
    if (msg) msg.textContent = "";
    byId("billing-upgrade")?.classList.add("hidden");
    byId("billing-upgrade-plus")?.classList.add("hidden");
    byId("billing-cancel")?.classList.add("hidden");
    byId("billing-resume")?.classList.add("hidden");
    byId("billing-manage")?.classList.add("hidden");
    byId("billing-price-hint")?.classList.add("hidden");
    byId("billing-store-note")?.classList.add("hidden");
    updatePlanBadges(null);
  }

  function setBillingMessage(text, isError) {
    const el = byId("billing-message");
    if (!el) return;
    el.textContent = text || "";
    el.style.color = isError ? "var(--red)" : "";
  }

  function formatTrialEnd(iso) {
    if (!iso) return "";
    try {
      return new Date(iso).toLocaleDateString("en-AU", {
        day: "numeric",
        month: "short",
        year: "numeric",
      });
    } catch {
      return String(iso);
    }
  }

  /** Free | Pro | Pro+ for hub badges. */
  function planBadgeLabel(ent) {
    if (!ent) return "";
    if (ent.displayPlan) return String(ent.displayPlan);
    if (ent.isAdmin) return "Pro";
    if (ent.planGrant === "pro_plus" || ent.status === "pro_plus") return ent.trialLabel || "Pro+";
    if (ent.status === "trialing") return ent.trialLabel || "Pro+";
    if (ent.isPro) return "Pro";
    return "Free";
  }

  function planBadgeClass(label) {
    const t = String(label || "").toLowerCase().replace(/\+/g, "-plus").replace(/\s+/g, "-");
    if (t === "pro-plus" || t === "pro+") return "plan-pro-plus";
    if (t === "pro") return "plan-pro";
    return "plan-free";
  }

  function setPlanBadgeEl(el, ent) {
    if (!el) return;
    const label = planBadgeLabel(ent);
    if (!label) {
      el.classList.add("hidden");
      el.textContent = "";
      el.classList.remove("plan-free", "plan-pro", "plan-pro-plus");
      return;
    }
    el.textContent = label;
    el.classList.remove("hidden", "plan-free", "plan-pro", "plan-pro-plus");
    el.classList.add(planBadgeClass(label));
    el.title = `Your account plan: ${label}`;
  }

  function updatePlanBadges(ent) {
    setPlanBadgeEl(byId("sidebar-plan-badge"), ent);
    setPlanBadgeEl(byId("title-hub-plan-badge"), ent);
  }

  function nativeIapReady() {
    return Boolean(window.haulageNativeIap && window.haulageNativeIap.isNativeIap());
  }

  function nativeIapPlatform() {
    return nativeIapReady() ? window.haulageNativeIap.platform() : null;
  }

  function hasCancelablePaidSub(ent) {
    if (!ent || ent.isAdmin) return false;
    if (nativeIapReady()) return false;
    if (!ent.hasStripeSubscription && !ent.hasStripeCustomer) return false;
    const st = String(ent.subscriptionStatus || "").toLowerCase();
    if (!["active", "trialing", "past_due"].includes(st)) return false;
    // Signup trial (no Stripe sub id) is not cancelable via Stripe.
    if (ent.status === "trialing" && !ent.hasStripeSubscription) return false;
    return !ent.cancelAtPeriodEnd;
  }

  function hasScheduledCancel(ent) {
    if (!ent || ent.isAdmin) return false;
    if (nativeIapReady()) return false;
    return Boolean(ent.cancelAtPeriodEnd && ent.hasStripeSubscription);
  }

  function renderBillingPanel(ent, stripeConfigured) {
    cachedEntitlements = ent || null;
    window.__haulageForecastAccess = Boolean(
      ent && (ent.isPro || ent.isAdmin || ent.canUseForecast)
    );
    window.__haulageEntitlements = ent || null;
    const statusEl = byId("billing-status");
    const uploadsEl = byId("billing-uploads");
    const upgradeBtn = byId("billing-upgrade");
    const cancelBtn = byId("billing-cancel");
    const resumeBtn = byId("billing-resume");
    const manageBtn = byId("billing-manage");
    if (!statusEl) return;

    if (!ent) {
      statusEl.textContent = "Could not load plan details.";
      updatePlanBadges(null);
      return;
    }

    updatePlanBadges(ent);

    const price = ent.priceLabel || fallbackMonthlyPrice();
    const trialLabel = ent.trialLabel || "Pro+";
    let statusText = "Free plan";
    if (ent.isAdmin) statusText = "Primary mod — Pro access";
    else if (ent.planGrant === "pro_plus" || ent.status === "pro_plus") {
      statusText = `${trialLabel} (admin grant) — accountant share, extra entity, BAS, cloud OCR, priority support`;
    } else if (ent.isProPlus) {
      statusText = `Pro+ (${ent.plusPriceLabel || "$18/month"})`;
    } else if (ent.status === "trialing" && !ent.hasStripeSubscription) {
      statusText = `${trialLabel} trial · ends ${formatTrialEnd(ent.trialEndsAt)} — Pro features only (Pro+ extras need a paid/granted Pro+)`;
    } else if (ent.isPro) {
      statusText = `Pro (${price})`;
      if (ent.cancelAtPeriodEnd && ent.currentPeriodEnd) {
        statusText += ` · cancels ${formatTrialEnd(ent.currentPeriodEnd)} (benefits stay until then)`;
      } else if (ent.currentPeriodEnd) {
        statusText += ` · renews ${formatTrialEnd(ent.currentPeriodEnd)}`;
      }
    } else if (ent.planGrant === "free") {
      statusText = `Free plan (set by admin) · ${ent.freeUploadsPerMonth || 15} uploads/month + ${ent.freeOnscreenReports || 1} on-screen report`;
    } else if (ent.trialExpired) {
      statusText = `Free plan · ${trialLabel} trial ended — ${ent.freeUploadsPerMonth || 15} uploads/month + ${ent.freeOnscreenReports || 1} on-screen report; upgrade to Pro (${price}) for unlimited + PDF`;
    } else {
      statusText = `Free plan · ${ent.freeUploadsPerMonth || 15} uploads/month + ${ent.freeOnscreenReports || 1} on-screen report · Pro (${price}) unlocks unlimited + PDF & forecast`;
    }
    statusEl.textContent = statusText;

    if (uploadsEl) {
      if (ent.isPro) {
        uploadsEl.textContent = "Uploads this month: unlimited";
      } else {
        const used = ent.uploadsUsed ?? 0;
        const limit = ent.uploadsLimit ?? 15;
        const left = ent.uploadsRemaining ?? Math.max(0, limit - used);
        uploadsEl.textContent = `Uploads this month: ${used} of ${limit} used · ${left} left`;
        if (ent.softWarning) {
          uploadsEl.textContent += " — halfway through free uploads this month";
        }
      }
    }

    const priceHint = byId("billing-price-hint");
    const yearly = ent.priceYearlyLabel || fallbackYearlyPrice();
    const plusPrice = ent.plusPriceLabel;
    const plusYearly = ent.plusPriceYearlyLabel;
    const iosShell = isIosShell();
    const nativeIap = nativeIapReady();
    if (nativeIap) document.documentElement.classList.add("native-iap");
    if (priceHint) {
      if (iosShell && !nativeIap) {
        priceHint.textContent = "";
        priceHint.classList.add("hidden");
      } else if (nativeIap) {
        priceHint.textContent =
          nativeIapPlatform() === "apple"
            ? "Prices come from the App Store. Restore purchases if you already subscribed on this Apple ID."
            : "Prices come from Google Play. Restore purchases if you already subscribed on this Google account.";
        priceHint.classList.remove("hidden");
      } else {
        priceHint.textContent = plusPrice
          ? `Pro is ${price} or ${yearly}. Pro+ is ${plusPrice} or ${plusYearly} and adds accountant share, extra entity, partnership seat, BAS/GST pack, cloud OCR and priority support.`
          : `Pro is the paid plan (${price} or ${yearly}). ${trialLabel} extras (share link, cloud OCR, multi-year pack, priority support) can be granted by the primary mod.`;
        priceHint.classList.toggle(
          "hidden",
          Boolean(ent.isAdmin || (ent.isProPlus && !ent.cancelAtPeriodEnd))
        );
      }
    }

    const nativeShell = isNativeShell();
    const storeNote = byId("billing-store-note");
    if (storeNote) {
      if (nativeIap) {
        storeNote.textContent =
          nativeIapPlatform() === "apple"
            ? "Subscriptions in this app are billed by Apple. Stripe checkout stays on the website."
            : "Subscriptions in this app are billed by Google Play. Stripe checkout stays on the website.";
        storeNote.classList.remove("hidden");
      } else if (iosShell) {
        storeNote.textContent = "";
        storeNote.classList.add("hidden");
      } else {
        storeNote.classList.toggle("hidden", !nativeShell);
      }
    }

    const paidLive =
      (ent.hasStripeSubscription || ent.hasAppleSubscription || ent.hasGoogleSubscription) &&
      ["active", "trialing", "past_due"].includes(String(ent.subscriptionStatus || ""));
    const otherProviderLock =
      nativeIap &&
      paidLive &&
      ent.billingProvider &&
      ent.billingProvider !== (nativeIapPlatform() === "apple" ? "apple" : "google");
    if (upgradeBtn) {
      // Paid Pro checkout — website uses Stripe. Native IAP shells sell through
      // Apple or Google. Older shells without the store bridge still hide upgrade.
      const hideUpgrade =
        (!nativeIap && (iosShell || nativeShell)) ||
        ent.isAdmin ||
        ent.planGrant === "pro_plus" ||
        ent.isProPlus ||
        paidLive ||
        otherProviderLock;
      if (hideUpgrade) {
        upgradeBtn.classList.add("hidden");
      } else {
        upgradeBtn.classList.remove("hidden");
        upgradeBtn.textContent = plusPrice ? "Start Pro" : "Upgrade to Pro";
      }
    }
    const plusBtn = byId("billing-upgrade-plus");
    if (plusBtn) {
      const canBuyPlus =
        Boolean(plusPrice) &&
        !ent.isAdmin &&
        !ent.isProPlus &&
        (nativeIap || (!nativeShell && !iosShell)) &&
        !otherProviderLock;
      plusBtn.classList.toggle("hidden", !canBuyPlus);
      plusBtn.textContent = paidLive ? "Upgrade to Pro+" : "Start Pro+";
    }
    const restoreBtn = byId("billing-restore");
    if (restoreBtn) restoreBtn.classList.toggle("hidden", !nativeIap);

    if (cancelBtn) {
      cancelBtn.classList.toggle("hidden", !hasCancelablePaidSub(ent));
    }
    if (resumeBtn) {
      resumeBtn.classList.toggle("hidden", !hasScheduledCancel(ent));
    }

    if (manageBtn) {
      if (stripeConfigured === false && !ent.isPro) {
        setBillingMessage(
          "Card payments are not configured on this server yet — trials and free quotas still apply.",
          false
        );
      }
      const likelyCustomer =
        ent.hasStripeCustomer ||
        ["active", "past_due", "canceled", "trialing"].includes(String(ent.subscriptionStatus || ""));
      if (nativeIap && (ent.hasAppleSubscription || ent.hasGoogleSubscription || paidLive)) {
        manageBtn.classList.remove("hidden");
      } else if (iosShell && !nativeIap) manageBtn.classList.add("hidden");
      else if (likelyCustomer && !ent.isAdmin && ent.hasStripeCustomer) manageBtn.classList.remove("hidden");
      else manageBtn.classList.add("hidden");
    }

    applyProExportGates(ent);
    applyProPlusGates(ent);
    maybeSoftWarnUploads(ent);
  }

  function applyProExportGates(ent) {
    const pdfBtn = byId("download-report-pdf");
    const jsonBtn = byId("export-report");
    const pro = ent && ent.isPro;
    const lockedTitle = isIosShell() && !nativeIapReady()
      ? "Not available in this version of the app."
      : `Pro feature — upgrade for ${fallbackMonthlyPrice()} or ${fallbackYearlyPrice()}`;
    // Keep locked actions clickable so Free users get the upgrade prompt.
    if (pdfBtn) {
      pdfBtn.disabled = false;
      pdfBtn.title = pro ? "Download accountant-ready PDF" : lockedTitle;
      pdfBtn.classList.toggle("billing-locked", !pro);
    }
    if (jsonBtn) {
      jsonBtn.disabled = false;
      jsonBtn.title = pro ? "Export JSON for your accountant" : lockedTitle;
      jsonBtn.classList.toggle("billing-locked", !pro);
    }
    document.querySelectorAll('.nav-btn[data-view="forecast"]').forEach((btn) => {
      btn.classList.toggle("billing-locked", !pro);
      btn.title = pro
        ? ""
        : isIosShell() && !nativeIapReady()
          ? "Not available in this version of the app."
          : `Forecast is free to browse. Live numbers unlock with Pro (${fallbackMonthlyPrice()} or ${fallbackYearlyPrice()})`;
    });
  }

  function applyProPlusGates(ent) {
    const plus = Boolean(ent && ent.isProPlus);
    const eofyPacks = Boolean(
      ent && (ent.canShareAccountant || ent.canBasPack || ent.canYearCompare || ent.isProPlus)
    );
    document.querySelectorAll("#eofy-pro-plus-tools .btn").forEach((btn) => {
      if (!btn) return;
      btn.classList.toggle("billing-locked", !eofyPacks);
      if (!eofyPacks) {
        btn.title =
          ent && ent.product === "suite"
            ? "Included with Pro+"
            : "Included with Pro on Taxation Hub";
      } else {
        btn.title = "";
      }
    });
    document.querySelectorAll("#extra-entity-save, #partner-seat-invite").forEach((btn) => {
      if (!btn) return;
      btn.classList.toggle("billing-locked", !plus);
      if (!plus) btn.title = "Included with Pro+";
    });
    const note = byId("support-priority-note");
    if (note) {
      note.textContent = plus
        ? "Your Pro+ messages are flagged as priority support."
        : "Pro+ sends this as priority support.";
    }
  }

  function softWarnStorageKey(ent) {
    const month =
      (typeof ent.uploadsMonthKey === "string" && ent.uploadsMonthKey) ||
      `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, "0")}`;
    const who = (window.__haulageUser && window.__haulageUser.username) || "guest";
    return `haulage-upload-soft-warn:${who}:${month}`;
  }

  function hasShownSoftWarn(ent) {
    try {
      return localStorage.getItem(softWarnStorageKey(ent)) === "1";
    } catch {
      return false;
    }
  }

  function markSoftWarnShown(ent) {
    try {
      localStorage.setItem(softWarnStorageKey(ent), "1");
    } catch {
      /* ignore */
    }
  }

  /** One Pro upgrade prompt per calendar month, only after halfway free uploads. */
  function maybeSoftWarnUploads(ent) {
    if (isIosShell() && !nativeIapReady()) return;
    if (!ent || ent.isPro || !ent.softWarning) return;
    if (hasShownSoftWarn(ent)) return;
    markSoftWarnShown(ent);
    const left = ent.uploadsRemaining;
    const used = ent.uploadsUsed;
    const limit = ent.freeUploadsPerMonth || 15;
    promptUpgrade({
      error: `You’ve used ${used} of ${limit} free uploads this month (${left} left). Upgrade to Pro for unlimited scans, PDF export and forecast.`,
      code: "SOFT_UPLOAD_WARN",
      entitlements: ent,
    });
  }

  async function refreshBillingPanel() {
    try {
      const data = await apiGet("/billing/entitlements");
      renderBillingPanel(data.entitlements, data.stripeConfigured);
      // Attach hasStripeCustomer from /auth/me if needed for manage button
      const me = await apiGet("/auth/me");
      if (me.user && me.user.username) window.__haulageUser = me.user;
      if (me.entitlements) {
        cachedEntitlements = { ...data.entitlements, ...me.entitlements };
        updatePlanBadges(cachedEntitlements);
      }
      const manageBtn = byId("billing-manage");
      if (manageBtn && me.user && !me.user.isAdmin && nativeIapReady()) {
        manageBtn.classList.remove("hidden");
      } else if (manageBtn && me.user && me.user.hasStripeCustomer && !me.user.isAdmin && !isIosShell()) {
        manageBtn.classList.remove("hidden");
      }
    } catch {
      clearBillingPanel();
      const status = byId("billing-status");
      if (status) status.textContent = "Sign in to see your plan.";
    }
  }
  window.haulageRefreshBilling = refreshBillingPanel;

  const BROWSE_LINGER_MS = 30000;
  const lingerPrompted = new Set();
  let lingerTimer = null;
  let lingerView = null;

  function activeBrowseView() {
    if (byId("view-forecast")?.classList.contains("active")) return "forecast";
    if (byId("view-report")?.classList.contains("active")) return "report";
    return null;
  }

  function cancelBrowseLinger() {
    if (lingerTimer) {
      clearTimeout(lingerTimer);
      lingerTimer = null;
    }
    lingerView = null;
  }

  function markBrowsePrompted(view) {
    const v = view || activeBrowseView();
    if (v) lingerPrompted.add(v);
    cancelBrowseLinger();
  }

  function promptPaidFeature(data) {
    markBrowsePrompted(data && data.view);
    promptUpgrade(data);
  }

  function startBrowseLinger(view) {
    cancelBrowseLinger();
    if (isIosShell() && !nativeIapReady()) return;
    if (window.__haulageTourActive) return;
    if (view !== "forecast" && view !== "report") return;
    if (cachedEntitlements && cachedEntitlements.isPro) return;
    if (lingerPrompted.has(view)) return;
    lingerView = view;
    lingerTimer = setTimeout(() => {
      lingerTimer = null;
      if (lingerPrompted.has(view)) return;
      if (activeBrowseView() !== view) return;
      lingerPrompted.add(view);
      promptUpgrade({
        error:
          view === "forecast"
            ? `You've been looking at Forecast. Live numbers unlock with Pro (${fallbackMonthlyPrice()} or ${fallbackYearlyPrice()}).`
            : `You've been looking at the EOFY report. PDF, JSON export and accountant packs unlock with Pro (${fallbackMonthlyPrice()} or ${fallbackYearlyPrice()}).`,
        code: "PRO_REQUIRED",
        plan: "pro",
        entitlements: cachedEntitlements,
      });
    }, BROWSE_LINGER_MS);
  }

  function fillForecastBrowseShell() {
    if (cachedEntitlements && cachedEntitlements.isPro) return;
    const progress = byId("forecast-progress");
    if (progress && !progress.querySelector(".progress-bar") && !progress.dataset.browseShell) {
      progress.dataset.browseShell = "1";
      progress.innerHTML =
        '<p class="muted">Live year progress unlocks with Pro. Browse the layout — Recalculate or stay on this tab for upgrade options.</p>';
    }
    const stats = byId("forecast-stats");
    if (stats && !stats.querySelector(".stat-card") && !stats.dataset.browseShell) {
      stats.dataset.browseShell = "1";
      stats.innerHTML = `
        <div class="stat-card income"><div class="label">Projected income</div><div class="value">—</div><div class="sub">Unlock with Pro</div></div>
        <div class="stat-card expense"><div class="label">Projected deductions</div><div class="value">—</div><div class="sub">Unlock with Pro</div></div>
        <div class="stat-card tax"><div class="label">Projected tax</div><div class="value">—</div><div class="sub">Unlock with Pro</div></div>
        <div class="stat-card income"><div class="label">Projected net (after tax)</div><div class="value">—</div><div class="sub">Unlock with Pro</div></div>`;
    }
    const scenes = byId("forecast-scenarios");
    if (scenes && !scenes.querySelector("table") && !scenes.dataset.browseShell) {
      scenes.dataset.browseShell = "1";
      scenes.innerHTML =
        '<p class="muted">Conservative, Baseline and Optimistic scenarios are included with Pro.</p>';
    }
  }

  function onBrowseViewChange(view) {
    if (view === "forecast" || view === "report") {
      startBrowseLinger(view);
      if (view === "forecast") setTimeout(fillForecastBrowseShell, 280);
    } else if (lingerView && lingerView !== view) {
      cancelBrowseLinger();
    }
  }

  function watchBrowseViews() {
    const pairs = [
      ["view-forecast", "forecast"],
      ["view-report", "report"],
    ];
    pairs.forEach(([id, view]) => {
      const el = byId(id);
      if (!el || el.dataset.browseWatch) return;
      el.dataset.browseWatch = "1";
      new MutationObserver(() => {
        if (el.classList.contains("active")) onBrowseViewChange(view);
        else if (lingerView === view) cancelBrowseLinger();
      }).observe(el, { attributes: true, attributeFilter: ["class"] });
      if (el.classList.contains("active")) onBrowseViewChange(view);
    });
  }

  function hasEofyPacks(ent) {
    return Boolean(
      ent && (ent.canShareAccountant || ent.canBasPack || ent.canYearCompare || ent.isProPlus)
    );
  }

  function upgradePlanForPacks(ent) {
    if (hasEofyPacks(ent)) return null;
    if (ent && ent.product === "suite") return "pro_plus";
    return "pro";
  }

  function storePriceLabel(plan, interval, fallback) {
    const rows = window.__haulageStoreProducts || [];
    const period = interval === "year" ? "year" : "month";
    if (nativeIapPlatform() === "apple") {
      const catalog = window.__haulageIapCatalog || {};
      const match = (catalog.apple || []).find((item) => item.plan === plan && item.interval === period);
      const priced = match && rows.find((row) => row.productId === match.productId);
      return (priced && priced.displayPrice) || fallback;
    }
    if (nativeIapPlatform() === "google") {
      const catalog = window.__haulageIapCatalog || {};
      const match = (catalog.google || []).find((item) => item.plan === plan && item.interval === period);
      const priced =
        match &&
        rows.find((row) => row.productId === match.productId && (!row.basePlanId || row.basePlanId === match.basePlanId));
      return (priced && priced.displayPrice) || fallback;
    }
    return fallback;
  }

  async function ensureStorePrices() {
    if (!nativeIapReady()) return;
    try {
      const catalog = await apiGet("/billing/iap/products");
      window.__haulageIapCatalog = catalog;
      window.__haulageStoreProducts = await window.haulageNativeIap.listProducts(catalog);
    } catch {
      /* keep fallback labels */
    }
  }

  function promptUpgrade(data) {
    if (window.__haulageTourActive) return;
    markBrowsePrompted(data && data.view);
    const existing = document.getElementById("enh-billing-modal");
    if (existing) existing.remove();
    if (nativeIapReady() && !window.__haulageStoreProducts) {
      void ensureStorePrices().then(() => promptUpgrade(data));
      return;
    }
    if (isIosShell() && !nativeIapReady()) {
      const msg = "This is not available in this version of the app.";
      if (window.toast) window.toast(msg);
      setBillingMessage(msg, false);
      return;
    }
    if (isNativeShell() && !nativeIapReady()) {
      const msg =
        (data && data.error ? `${data.error} ` : "") +
        "Subscribe on the website (Stripe). This app listing does not sell in-app purchases.";
      if (window.toast) window.toast(msg);
      setBillingMessage(msg, true);
      return;
    }
    const ent = (data && data.entitlements) || cachedEntitlements || {};
    const price = storePriceLabel("pro", "month", ent.priceLabel || fallbackMonthlyPrice());
    const yearly = storePriceLabel("pro", "year", ent.priceYearlyLabel || fallbackYearlyPrice());
    const trialLabel = ent.trialLabel || "Pro+";
    const plusPrice = ent.plusPriceLabel
      ? storePriceLabel("pro_plus", "month", ent.plusPriceLabel)
      : ent.plusPriceLabel;
    const plusYearly = ent.plusPriceYearlyLabel
      ? storePriceLabel("pro_plus", "year", ent.plusPriceYearlyLabel)
      : ent.plusPriceYearlyLabel;
    const wantPlus = data && data.plan === "pro_plus";
    const alreadyPro = Boolean(ent.isPro && !ent.isProPlus);
    const canPlus = Boolean(plusPrice);
    const showProButtons = !canPlus || !alreadyPro;
    const title = canPlus
      ? wantPlus && alreadyPro
        ? "Upgrade to Pro+"
        : "Choose Pro or Pro+"
      : "Upgrade to Pro";
    const defaultCopy = canPlus
      ? `Start on either plan — you do not need Pro first. Pro is ${price} or ${yearly} (unlimited uploads, PDF export and forecast). Pro+ is ${plusPrice} or ${plusYearly} and adds accountant share, lodgement brief, extra entity, BAS, cloud OCR and priority support.`
      : `Pro unlocks unlimited uploads, PDF export and forecast — ${price} or ${yearly} (same full access as a leftover ${trialLabel} trial).`;
    const proGroup = showProButtons
      ? `<div class="enh-billing-plan-group">
            <h4>Pro</h4>
            <p class="muted">Unlimited uploads, PDF export and forecast.</p>
            <div class="enh-billing-plan-actions">
              <button type="button" class="btn secondary" data-billing-upgrade="month" data-billing-plan="pro">Monthly — ${esc(price)}</button>
              <button type="button" class="btn ${canPlus ? "secondary" : "primary"}" data-billing-upgrade="year" data-billing-plan="pro">Yearly — ${esc(yearly)}</button>
            </div>
          </div>`
      : "";
    const plusGroup = canPlus
      ? `<div class="enh-billing-plan-group enh-billing-plan-plus">
            <h4>Pro+</h4>
            <p class="muted">${alreadyPro ? "Upgrade this subscription." : "Go straight to Pro+ — no Pro step."} Accountant share, lodgement brief, extra entity, BAS, cloud OCR and priority support.</p>
            <div class="enh-billing-plan-actions">
              <button type="button" class="btn secondary" data-billing-upgrade="month" data-billing-plan="pro_plus">Monthly — ${esc(plusPrice)}</button>
              <button type="button" class="btn primary" data-billing-upgrade="year" data-billing-plan="pro_plus">Yearly — ${esc(plusYearly)}</button>
            </div>
          </div>`
      : "";
    const modal = document.createElement("div");
    modal.id = "enh-billing-modal";
    modal.className = "enh-dup-modal";
    modal.innerHTML = `
      <div class="enh-dup-backdrop" data-billing-dismiss></div>
      <div class="enh-dup-card" role="dialog" aria-modal="true" aria-labelledby="enh-billing-title">
        <h3 id="enh-billing-title">${title}</h3>
        <p>${esc((data && data.error) || defaultCopy)}</p>
        <p class="muted">Free plan includes ${ent.freeUploadsPerMonth || 15} uploads per month and ${ent.freeOnscreenReports || 1} on-screen EOFY report. Local OCR stays on Free/Pro; cloud OCR is Pro+.</p>
        <div class="enh-billing-plan-groups">
          ${proGroup}
          ${plusGroup}
        </div>
        <div class="enh-dup-actions">
          <button type="button" class="btn secondary" data-billing-dismiss>Not now</button>
        </div>
      </div>`;
    document.body.appendChild(modal);
    const close = () => modal.remove();
    modal.querySelectorAll("[data-billing-dismiss]").forEach((el) => {
      el.addEventListener("click", close);
    });
    modal.querySelectorAll("[data-billing-upgrade]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const interval = btn.getAttribute("data-billing-upgrade") || "month";
        const plan = btn.getAttribute("data-billing-plan") || "pro";
        close();
        void startCheckout(interval, plan);
      });
    });
  }
  window.haulagePromptUpgrade = promptUpgrade;

  async function startNativePurchase(interval = "month", plan = "pro") {
    const period = interval === "year" ? "year" : "month";
    const tier = plan === "pro_plus" ? "pro_plus" : "pro";
    setBillingMessage("Loading store prices…");
    try {
      const catalog = await apiGet("/billing/iap/products");
      const tokenRes = await apiPost("/billing/iap/account-token", {});
      const storeProducts = await window.haulageNativeIap.listProducts(catalog);
      window.__haulageStoreProducts = storeProducts;
      let productId = "";
      let basePlanId = "";
      if (nativeIapPlatform() === "apple") {
        const row = (catalog.apple || []).find((item) => item.plan === tier && item.interval === period);
        productId = row && row.productId;
      } else {
        const row = (catalog.google || []).find((item) => item.plan === tier && item.interval === period);
        productId = row && row.productId;
        basePlanId = row && row.basePlanId;
      }
      if (!productId) throw new Error("That plan is not sold in this app.");
      setBillingMessage("Opening the store purchase sheet…");
      const bought = await window.haulageNativeIap.purchase({
        productId,
        basePlanId,
        appAccountToken: tokenRes.appAccountToken,
      });
      if (nativeIapPlatform() === "apple") {
        await apiPost("/billing/apple/verify", { signedTransaction: bought.signedTransaction });
      } else {
        const purchase = (bought.purchases && bought.purchases[0]) || bought;
        await apiPost("/billing/google/verify", {
          purchaseToken: purchase.purchaseToken,
          productId: purchase.productId || productId,
        });
      }
      await refreshBillingPanel();
      setBillingMessage("Pro is active on this profile.");
      if (window.toast) window.toast("Pro is active on this profile.");
    } catch (err) {
      const message = String((err && err.message) || err || "");
      if (/cancel/i.test(message)) {
        setBillingMessage("Purchase cancelled.");
        return;
      }
      setBillingMessage(message || "Could not complete the store purchase.", true);
      if (window.toast) window.toast(message || "Purchase failed");
    }
  }

  async function restoreNativePurchases() {
    setBillingMessage("Restoring purchases…");
    try {
      const restored = await window.haulageNativeIap.restore();
      if (nativeIapPlatform() === "apple") {
        await apiPost("/billing/apple/verify", {
          restore: true,
          signedTransactions: restored.signedTransactions || [],
        });
      } else {
        await apiPost("/billing/google/verify", {
          restore: true,
          purchases: restored.purchases || [],
        });
      }
      await refreshBillingPanel();
      setBillingMessage("Purchases restored.");
    } catch (err) {
      setBillingMessage(err.message || "Could not restore purchases.", true);
    }
  }

  async function startCheckout(interval = "month", plan = "pro") {
    if (nativeIapReady()) {
      await startNativePurchase(interval, plan);
      return;
    }
    if (isIosShell()) {
      setBillingMessage("This is not available in this version of the app.", false);
      return;
    }
    if (isNativeShell()) {
      setBillingMessage(
        "Subscribe on the website (Stripe). This app listing does not sell in-app purchases.",
        true
      );
      return;
    }
    const period = interval === "year" ? "year" : "month";
    const tier = plan === "pro_plus" ? "pro_plus" : "pro";
    setBillingMessage(
      period === "year" ? "Opening yearly checkout…" : "Opening monthly checkout…"
    );
    try {
      const data = await apiPost("/billing/checkout", { interval: period, plan: tier });
      if (data.url) {
        window.location.href = data.url;
        return;
      }
      setBillingMessage("Checkout did not return a URL.", true);
    } catch (err) {
      setBillingMessage(err.message || "Checkout failed.", true);
      if (window.toast) window.toast(err.message || "Checkout failed");
    }
  }

  async function openBillingPortal() {
    if (nativeIapReady()) {
      setBillingMessage("Opening store subscription settings…");
      try {
        const ent = cachedEntitlements || {};
        await window.haulageNativeIap.manage({ productId: ent.googleProductId || ent.appleProductId || "" });
        setBillingMessage("Manage or cancel the subscription in the store sheet.");
      } catch (err) {
        setBillingMessage(err.message || "Could not open subscription settings.", true);
      }
      return;
    }
    if (isIosShell()) return;
    setBillingMessage("Opening billing portal…");
    try {
      const data = await apiPost("/billing/portal", {});
      if (data.url) {
        window.location.href = data.url;
        return;
      }
      setBillingMessage("Portal did not return a URL.", true);
    } catch (err) {
      setBillingMessage(err.message || "Could not open billing portal.", true);
    }
  }

  async function cancelSubscription() {
    const ent = cachedEntitlements || {};
    const until = ent.currentPeriodEnd ? formatTrialEnd(ent.currentPeriodEnd) : "the end of your billing period";
    const ok = window.confirm(
      `Cancel Pro auto-renewal?\n\nYou’ll keep Pro benefits until ${until}. After that you’ll return to the Free plan. You can resume renewals any time before then.`
    );
    if (!ok) return;
    setBillingMessage("Cancelling auto-renewal…");
    try {
      const data = await apiPost("/billing/cancel", {});
      if (data.entitlements) renderBillingPanel(data.entitlements, true);
      setBillingMessage(data.message || "Subscription will not renew.");
      if (window.toast) window.toast(data.message || "Pro stays active until period end");
    } catch (err) {
      setBillingMessage(err.message || "Could not cancel subscription.", true);
      if (window.toast) window.toast(err.message || "Cancel failed");
    }
  }

  async function resumeSubscription() {
    setBillingMessage("Resuming auto-renewal…");
    try {
      const data = await apiPost("/billing/resume", {});
      if (data.entitlements) renderBillingPanel(data.entitlements, true);
      setBillingMessage(data.message || "Auto-renewal is back on.");
      if (window.toast) window.toast(data.message || "Pro will renew as usual");
    } catch (err) {
      setBillingMessage(err.message || "Could not resume subscription.", true);
      if (window.toast) window.toast(err.message || "Resume failed");
    }
  }

  function wireBilling() {
    byId("billing-upgrade")?.addEventListener("click", () => {
      promptUpgrade({ entitlements: cachedEntitlements, plan: "pro" });
    });
    byId("billing-upgrade-plus")?.addEventListener("click", () => {
      promptUpgrade({ entitlements: cachedEntitlements, plan: "pro_plus" });
    });
    byId("billing-manage")?.addEventListener("click", () => void openBillingPortal());
    byId("billing-restore")?.addEventListener("click", () => void restoreNativePurchases());
    byId("billing-cancel")?.addEventListener("click", () => void cancelSubscription());
    byId("billing-resume")?.addEventListener("click", () => void resumeSubscription());

    // JSON export is a Pro feature click — tab browse stays free.
    const jsonBtn = byId("export-report");
    if (jsonBtn && !jsonBtn.dataset.billingWired) {
      jsonBtn.dataset.billingWired = "1";
      jsonBtn.addEventListener(
        "click",
        (e) => {
          if (cachedEntitlements && cachedEntitlements.isPro) return;
          e.preventDefault();
          e.stopImmediatePropagation();
          promptPaidFeature({
            error: `JSON accountant export is included with Pro (${fallbackMonthlyPrice()} or ${fallbackYearlyPrice()}).`,
            code: "PRO_REQUIRED",
            entitlements: cachedEntitlements,
          });
        },
        true
      );
    }

    const manualForm = byId("manual-forecast-form");
    if (manualForm && !manualForm.dataset.billingWired) {
      manualForm.dataset.billingWired = "1";
      manualForm.addEventListener(
        "submit",
        (e) => {
          if (cachedEntitlements && cachedEntitlements.isPro) return;
          e.preventDefault();
          e.stopImmediatePropagation();
          promptPaidFeature({
            error: `Forecast recalculation is included with Pro (${fallbackMonthlyPrice()} or ${fallbackYearlyPrice()}).`,
            code: "PRO_REQUIRED",
            entitlements: cachedEntitlements,
          });
        },
        true
      );
    }

    const extraForm = byId("extra-entity-form");
    if (extraForm && !extraForm.dataset.billingWired) {
      extraForm.dataset.billingWired = "1";
      extraForm.addEventListener(
        "submit",
        (e) => {
          if (cachedEntitlements && cachedEntitlements.isProPlus) return;
          e.preventDefault();
          e.stopImmediatePropagation();
          promptPaidFeature({
            error: "An extra taxpayer entity is included with Pro+.",
            code: "PRO_PLUS_REQUIRED",
            plan: "pro_plus",
            entitlements: cachedEntitlements,
          });
        },
        true
      );
    }

    const partnerForm = byId("partnership-seat-form");
    if (partnerForm && !partnerForm.dataset.billingWired) {
      partnerForm.dataset.billingWired = "1";
      partnerForm.addEventListener(
        "submit",
        (e) => {
          if (cachedEntitlements && cachedEntitlements.isProPlus) return;
          e.preventDefault();
          e.stopImmediatePropagation();
          promptPaidFeature({
            error: "A partnership seat is included with Pro+.",
            code: "PRO_PLUS_REQUIRED",
            plan: "pro_plus",
            entitlements: cachedEntitlements,
          });
        },
        true
      );
    }
  }

  function moneyAud(n) {
    return new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(n) || 0);
  }

  function ensureEofyProPlusTools() {
    if (byId("eofy-pro-plus-tools")) return;
    const view = byId("view-report");
    if (!view) return;
    const panel = document.createElement("div");
    panel.className = "panel pro-plus-pack";
    panel.id = "eofy-pro-plus-tools";
    panel.innerHTML = `
      <div class="panel-header"><h2>Accountant packs (Pro+)</h2></div>
      <p class="muted">Taxpayer briefing mapped to individual-return labels, a lodgement brief on the EOFY statement, a read-only share link, a BAS/GST worksheet, and a multi-year tax pack. Share, BAS and year-compare are included with Pro on Taxation Hub — same price, no extra tier.</p>
      <div class="form-grid">
        <div class="span-2">
          <h3 class="profile-section-title">Taxpayer briefing for your tax agent</h3>
          <p class="muted small">Uses the Profile driver type (PAYG employee or owner-driver) and maps saved income and deductions to individual-return labels. Includes a still-needed checklist. Not a lodged return.</p>
          <div class="form-actions">
            <button type="button" class="btn primary" id="accountant-pack-load">Show briefing</button>
            <button type="button" class="btn secondary" id="accountant-pack-pdf">Download PDF</button>
            <button type="button" class="btn secondary" id="accountant-pack-json">Download JSON</button>
          </div>
          <div id="accountant-pack-result" class="pro-plus-result muted"></div>
        </div>
        <div class="span-2">
          <h3 class="profile-section-title">Accountant share link</h3>
          <div class="form-actions">
            <button type="button" class="btn primary" id="accountant-share-create">Create share link</button>
            <button type="button" class="btn secondary small" id="accountant-share-copy">Copy link</button>
          </div>
          <p class="muted" id="accountant-share-url"></p>
        </div>
        <div class="span-2">
          <h3 class="profile-section-title">BAS / GST activity statement</h3>
          <p class="muted small">ATO-box worksheet (G1, 1A, G11, 1B, 9) you can download and use when lodging on the ATO Business Portal. Not a lodged BAS.</p>
          <div class="form-actions">
            <select id="bas-quarter" aria-label="BAS quarter">
              <option value="q1">Q1 Jul–Sep</option>
              <option value="q2">Q2 Oct–Dec</option>
              <option value="q3">Q3 Jan–Mar</option>
              <option value="q4">Q4 Apr–Jun</option>
              <option value="">Full year</option>
            </select>
            <button type="button" class="btn secondary" id="bas-pack-load">Show worksheet</button>
            <button type="button" class="btn primary" id="bas-pack-pdf">Download PDF</button>
            <button type="button" class="btn secondary" id="bas-pack-xls">Download Excel</button>
          </div>
          <div id="bas-pack-result" class="pro-plus-result muted"></div>
        </div>
        <div class="span-2">
          <h3 class="profile-section-title">Multi-year tax pack</h3>
          <div class="form-actions">
            <button type="button" class="btn secondary" id="tax-pack-load">Compare recent years</button>
          </div>
          <div id="tax-pack-result" class="pro-plus-result muted"></div>
        </div>
      </div>`;
    const report = byId("report-content");
    view.insertBefore(panel, report || null);
  }

  function wireEofyProPlusTools() {
    ensureEofyProPlusTools();
    const create = byId("accountant-share-create");
    if (create && !create.dataset.wired) {
      create.dataset.wired = "1";
      create.addEventListener("click", async (e) => {
        const plan = upgradePlanForPacks(cachedEntitlements);
        if (plan) {
          e.preventDefault();
          promptPaidFeature({
            error:
              plan === "pro_plus"
                ? "Accountant share links are included with Pro+."
                : `Accountant share links are included with Pro (${fallbackMonthlyPrice()} or ${fallbackYearlyPrice()}).`,
            code: plan === "pro_plus" ? "PRO_PLUS_REQUIRED" : "PRO_REQUIRED",
            plan,
            entitlements: cachedEntitlements,
          });
          return;
        }
        try {
          const data = await apiPost("/accountant-share", {});
          const url = data.url ? `${window.location.origin}${data.url}` : "";
          const el = byId("accountant-share-url");
          if (el) el.textContent = url;
          if (window.toast) window.toast("Share link created");
        } catch (err) {
          if (window.haulagePromptUpgrade && err && err.code === "PRO_PLUS_REQUIRED") {
            window.haulagePromptUpgrade({
              error: err.message,
              entitlements: cachedEntitlements,
              plan: "pro_plus",
            });
          } else if (window.toast) window.toast(err.message || "Could not create share link");
        }
      });
    }
    const copy = byId("accountant-share-copy");
    if (copy && !copy.dataset.wired) {
      copy.dataset.wired = "1";
      copy.addEventListener("click", async () => {
        const text = (byId("accountant-share-url") || {}).textContent || "";
        if (!text) {
          if (window.toast) window.toast("Create a share link first");
          return;
        }
        try {
          await navigator.clipboard.writeText(text);
          if (window.toast) window.toast("Link copied");
        } catch {
          if (window.toast) window.toast(text);
        }
      });
    }
    function currentBasQuarterId() {
      const m = new Date().getMonth() + 1;
      if (m >= 7 && m <= 9) return "q1";
      if (m >= 10) return "q2";
      if (m <= 3) return "q3";
      return "q4";
    }

    const basQuarter = byId("bas-quarter");
    if (basQuarter && !basQuarter.dataset.defaulted) {
      basQuarter.dataset.defaulted = "1";
      basQuarter.value = currentBasQuarterId();
    }

    function basQueryString() {
      const q = (byId("bas-quarter") || {}).value || "";
      const fySel = byId("fy-select");
      const fy = fySel && fySel.value ? fySel.value : "";
      const params = new URLSearchParams();
      if (q) params.set("quarter", q);
      if (fy) params.set("financialYear", fy);
      const qs = params.toString();
      return qs ? `?${qs}` : "";
    }

    function promptBasUpgrade(e) {
      const plan = upgradePlanForPacks(cachedEntitlements);
      if (!plan) return false;
      if (e) e.preventDefault();
      promptPaidFeature({
        error:
          plan === "pro_plus"
            ? "BAS / GST activity statement worksheets are included with Pro+."
            : `BAS / GST activity statement worksheets are included with Pro (${fallbackMonthlyPrice()} or ${fallbackYearlyPrice()}).`,
        code: plan === "pro_plus" ? "PRO_PLUS_REQUIRED" : "PRO_REQUIRED",
        plan,
        entitlements: cachedEntitlements,
      });
      return true;
    }

    function renderBasWorksheet(pack) {
      const el = byId("bas-pack-result");
      if (!el) return;
      el.classList.remove("muted");
      const id = pack.identity || {};
      const period = pack.period || {};
      const boxes = Array.isArray(pack.boxes) ? pack.boxes : [];
      const notGstRegistered = pack.gstRegistered !== true;
      const boxRows = boxes
        .map((b) => {
          const oneBNote =
            b.id === "1B" && notGstRegistered
              ? `<div class="muted small bas-1b-not-registered">This profile is not marked GST registered. 1B can still show GST from stored purchase receipts; that is a worksheet figure, not a lodged refund. Confirm registration before claiming a GST credit.</div>`
              : "";
          return `<tr class="${b.id === "9" ? "bas-box-9" : ""}"><td>${esc(b.atoBox || b.id)}</td><td>${esc(b.label)}${oneBNote}</td><td>${esc(moneyAud(b.amount))}</td></tr>`;
        })
        .join("");
      const qRows = Array.isArray(pack.quarterly)
        ? pack.quarterly
            .map((q) => {
              const due = q.period && q.period.dueDateLabel ? q.period.dueDateLabel : "—";
              return `<tr><td>${esc(q.shortLabel || q.label)}</td><td>${esc(due)}</td><td>${esc(moneyAud(q.sales))}</td><td>${esc(moneyAud(q.gstOnSales))}</td><td>${esc(moneyAud(q.netGst))}</td></tr>`;
            })
            .join("")
        : "";
      const steps = ((pack.lodgement && pack.lodgement.howToLodge) || [])
        .map((step) => `<li>${esc(step)}</li>`)
        .join("");
      el.innerHTML = `
        <div class="bas-worksheet">
          <div class="bas-worksheet-banner">Not a lodged BAS. Copy these ATO boxes when you lodge on the ATO Business Portal or send the PDF/Excel file to your registered agent.</div>
          <div class="bas-worksheet-meta">
            <div><span>Entity</span><br>${esc(id.name || "—")}${id.tradingName ? ` · ${esc(id.tradingName)}` : ""}</div>
            <div><span>ABN</span><br>${esc(id.abnFormatted || id.abn || "—")}</div>
            <div><span>Period</span><br>${esc(pack.quarterLabel || "—")}${period.startLabel ? ` · ${esc(period.startLabel)}–${esc(period.endLabel)}` : ""}</div>
            <div><span>Lodge by</span><br>${esc(period.dueDateLabel || "See quarterly table")}</div>
          </div>
          <table class="bas-worksheet-table">
            <thead><tr><th>Box</th><th>Description</th><th>Amount</th></tr></thead>
            <tbody>${boxRows}</tbody>
          </table>
          ${
            qRows
              ? `<table class="bas-worksheet-table"><thead><tr><th>Quarter</th><th>Lodge by</th><th>G1</th><th>1A</th><th>9</th></tr></thead><tbody>${qRows}</tbody></table>`
              : ""
          }
          ${steps ? `<ol class="bas-worksheet-steps">${steps}</ol>` : ""}
          <p class="bas-worksheet-note">${esc(pack.note || "")}</p>
        </div>`;
    }

    async function downloadBasFile(path, fallbackName) {
      const url = `${API}${path}${basQueryString()}`;
      const res = await fetch(url, { credentials: "same-origin" });
      if (res.status === 402) {
        const data = await res.json().catch(() => ({}));
        promptPaidFeature({
          error: data.error || "BAS worksheets are included with a paid plan.",
          code: data.code,
          plan: data.plan || upgradePlanForPacks(cachedEntitlements) || "pro",
          entitlements: data.entitlements || cachedEntitlements,
        });
        return;
      }
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Download failed");
      }
      const blob = await res.blob();
      const match = /filename="([^"]+)"/i.exec(res.headers.get("content-disposition") || "");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = match ? match[1] : fallbackName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(a.href);
    }

    let basRequestSeq = 0;
    let basAbort = null;

    async function loadBasWorksheet() {
      const seq = ++basRequestSeq;
      const quarterAtRequest = (byId("bas-quarter") || {}).value || "";
      const fresh = `${basQueryString()}${basQueryString() ? "&" : "?"}fresh=${Date.now()}`;
      if (basAbort) {
        try {
          basAbort.abort();
        } catch {
          /* the previous quarter request is stale */
        }
      }
      basAbort = new AbortController();
      const signal = basAbort.signal;
      try {
        const res = await fetch(`${API}/bas${fresh}`, {
          credentials: "same-origin",
          cache: "no-store",
          headers: { "Cache-Control": "no-store" },
          signal,
        });
        const pack = await res.json().catch(() => ({}));
        if (seq !== basRequestSeq) return;
        if (((byId("bas-quarter") || {}).value || "") !== quarterAtRequest) return;
        if (res.status === 402) {
          promptPaidFeature({
            error: pack.error || "BAS worksheets are included with a paid plan.",
            code: pack.code,
            plan: pack.plan || upgradePlanForPacks(cachedEntitlements) || "pro",
            entitlements: pack.entitlements || cachedEntitlements,
          });
          return;
        }
        if (!res.ok || (pack && pack.error)) throw new Error((pack && pack.error) || "Could not load BAS worksheet");
        renderBasWorksheet(pack);
      } catch (err) {
        if (err && err.name === "AbortError") return;
        if (seq !== basRequestSeq) return;
        if (window.toast) window.toast(err.message || "Could not load BAS worksheet");
      }
    }

    const basQuarterSelect = byId("bas-quarter");
    if (basQuarterSelect && !basQuarterSelect.dataset.fetchWired) {
      basQuarterSelect.dataset.fetchWired = "1";
      basQuarterSelect.addEventListener("change", () => {
        const shown = byId("bas-pack-result");
        const alreadyShown = Boolean(shown && shown.querySelector(".bas-worksheet"));
        if (basQuarterSelect.dataset.loaded !== "1" && !alreadyShown) return;
        basQuarterSelect.dataset.loaded = "1";
        if (upgradePlanForPacks(cachedEntitlements)) {
          if (shown) {
            shown.innerHTML = "";
            shown.classList.add("muted");
          }
          return;
        }
        if (shown) {
          shown.classList.add("muted");
          shown.innerHTML = `<p class="muted">Loading ${esc((basQuarterSelect.options[basQuarterSelect.selectedIndex] || {}).text || "worksheet")}…</p>`;
        }
        void loadBasWorksheet();
      });
    }

    const basBtn = byId("bas-pack-load");
    if (basBtn && !basBtn.dataset.wired) {
      basBtn.dataset.wired = "1";
      basBtn.addEventListener("click", async (e) => {
        if (promptBasUpgrade(e)) return;
        if (basQuarterSelect) basQuarterSelect.dataset.loaded = "1";
        await loadBasWorksheet();
      });
    }
    const basPdfBtn = byId("bas-pack-pdf");
    if (basPdfBtn && !basPdfBtn.dataset.wired) {
      basPdfBtn.dataset.wired = "1";
      basPdfBtn.addEventListener("click", async (e) => {
        if (promptBasUpgrade(e)) return;
        if (window.toast) window.toast("Preparing BAS PDF…");
        try {
          await downloadBasFile("/bas.pdf", "bas-worksheet.pdf");
        } catch (err) {
          if (window.toast) window.toast(err.message || "BAS PDF download failed");
        }
      });
    }
    const basXlsBtn = byId("bas-pack-xls");
    if (basXlsBtn && !basXlsBtn.dataset.wired) {
      basXlsBtn.dataset.wired = "1";
      basXlsBtn.addEventListener("click", async (e) => {
        if (promptBasUpgrade(e)) return;
        if (window.toast) window.toast("Preparing BAS Excel…");
        try {
          await downloadBasFile("/bas.xls", "bas-worksheet.xls");
        } catch (err) {
          if (window.toast) window.toast(err.message || "BAS Excel download failed");
        }
      });
    }
    const taxBtn = byId("tax-pack-load");
    if (taxBtn && !taxBtn.dataset.wired) {
      taxBtn.dataset.wired = "1";
      taxBtn.addEventListener("click", async (e) => {
        const plan = upgradePlanForPacks(cachedEntitlements);
        if (plan) {
          e.preventDefault();
          promptPaidFeature({
            error:
              plan === "pro_plus"
                ? "Multi-year tax packs are included with Pro+."
                : `Multi-year tax packs are included with Pro (${fallbackMonthlyPrice()} or ${fallbackYearlyPrice()}).`,
            code: plan === "pro_plus" ? "PRO_PLUS_REQUIRED" : "PRO_REQUIRED",
            plan,
            entitlements: cachedEntitlements,
          });
          return;
        }
        try {
          const pack = await apiGet("/tax-pack?years=3");
          if (pack.error) throw new Error(pack.error);
          const el = byId("tax-pack-result");
          if (el) {
            el.innerHTML = (pack.rows || [])
              .map(
                (row) =>
                  `${row.financialYear}: income ${moneyAud(row.assessableIncome)}, deductions ${moneyAud(row.deductibleExpenses)}, tax ${moneyAud(row.estimatedTax)}`
              )
              .join("<br>");
          }
        } catch (err) {
          if (window.toast) window.toast(err.message || "Could not load tax pack");
        }
      });
    }

    function packQueryString() {
      const fySel = byId("fy-select");
      const fy = fySel && fySel.value ? fySel.value : "";
      return fy ? `?financialYear=${encodeURIComponent(fy)}` : "";
    }

    function promptPackUpgrade(e) {
      const plan = upgradePlanForPacks(cachedEntitlements);
      if (!plan) return false;
      if (e) e.preventDefault();
      promptPaidFeature({
        error:
          plan === "pro_plus"
            ? "The taxpayer briefing for your tax agent is included with Pro+."
            : `The taxpayer briefing for your tax agent is included with Pro (${fallbackMonthlyPrice()} or ${fallbackYearlyPrice()}).`,
        code: plan === "pro_plus" ? "PRO_PLUS_REQUIRED" : "PRO_REQUIRED",
        plan,
        entitlements: cachedEntitlements,
      });
      return true;
    }

    function renderAccountantBriefing(pack) {
      const el = byId("accountant-pack-result");
      if (!el) return;
      el.classList.remove("muted");
      const id = pack.identity || {};
      const reg = pack.registration || {};
      const income = pack.income || {};
      const deductions = pack.deductions || {};
      const totals = pack.totals || {};
      const payg = pack.payg || {};
      const travel = pack.travel || {};
      const checklist = pack.checklist || {};
      const payable =
        payg.direction === "refund"
          ? `Estimated refund ${moneyAud(payg.refundEstimate)}`
          : payg.direction === "pay"
            ? `Estimated tax payable ${moneyAud(totals.taxPayable)}`
            : `Tax payable ${moneyAud(totals.taxPayable)}`;
      const identityBits = [
        ["Registration", reg.label],
        ["Name", id.name],
        ["Occupation", id.occupation || reg.driverTypeLabel],
        reg.id === "employee" ? ["Employer", id.employer] : null,
        reg.id === "sole_trader" ? ["Trading name", id.tradingName || id.employer] : null,
        reg.id === "sole_trader" || reg.id === "partnership" ? ["ABN", id.abn] : null,
        reg.id === "partnership" ? ["Partnership", id.partnershipName] : null,
        reg.id === "partnership" ? ["Your share", id.partnerSharePercent != null ? `${id.partnerSharePercent}%` : ""] : null,
        id.gstRegistered ? ["GST", "Registered"] : null,
        id.licenceClass ? ["Licence", String(id.licenceClass).toUpperCase()] : null,
      ]
        .filter((row) => row && row[1])
        .map((row) => `<div><span>${esc(row[0])}</span><br>${esc(row[1])}</div>`)
        .join("");
      const incRows = (income.items || [])
        .map(
          (row) =>
            `<tr><td>Item ${esc(row.item)}</td><td>${esc(row.label)}</td><td>${esc(moneyAud(row.assessableTotal))}</td></tr>`
        )
        .join("");
      const dedRows = (deductions.schedules || [])
        .map(
          (row) =>
            `<tr><td>${esc(row.id)}</td><td>${esc(row.label)}</td><td>${esc(moneyAud(row.deductibleTotal))}</td></tr>`
        )
        .join("");
      const payerRows = (income.payers || [])
        .map(
          (row) =>
            `<tr><td>${esc(row.payer)}</td><td>${esc(moneyAud(row.assessableTotal))}</td><td>${esc(moneyAud(row.paygWithheld))}</td></tr>`
        )
        .join("");
      const checkRows = (checklist.items || [])
        .map((item) => {
          const status = item.status === "have" ? "Have" : item.status === "missing" ? "Missing" : "Ask";
          return `<tr class="briefing-status-${esc(item.status)}"><td>${esc(status)}</td><td>${esc(item.label)}</td><td>${esc(item.detail)}</td></tr>`;
        })
        .join("");
      const notes = (pack.agentNotes || []).map((n) => `<li>${esc(n)}</li>`).join("");
      const cars = (id.cars || [])
        .map(
          (c) =>
            `${[c.make, c.model, c.registration].filter(Boolean).join(" ")}${
              c.workUsePercent != null ? ` · ${c.workUsePercent}% work-use` : ""
            }${c.active ? " · Active" : ""}`
        )
        .filter(Boolean)
        .join("; ");
      el.innerHTML = `
        <div class="accountant-briefing">
          <div class="bas-worksheet-banner">${esc(pack.disclaimer || "Prepared for a registered tax agent. Not a lodged return.")}</div>
          <div class="bas-worksheet-meta">${identityBits}</div>
          ${cars ? `<p class="bas-worksheet-note">Work cars: ${esc(cars)}</p>` : ""}
          <div class="bas-worksheet-meta">
            <div><span>Assessable income</span><br>${esc(moneyAud(totals.assessableIncome))}</div>
            <div><span>Deductions</span><br>${esc(moneyAud(totals.deductibleExpenses))}</div>
            <div><span>Taxable income</span><br>${esc(moneyAud(totals.taxableIncome))}</div>
            ${
              reg.id === "employee"
                ? `<div><span>PAYG withheld</span><br>${esc(moneyAud(totals.paygWithheld))}</div>`
                : ""
            }
            <div><span>Estimated tax</span><br>${esc(moneyAud(totals.estimatedTax))}</div>
            <div><span>Balance</span><br>${esc(payable)}</div>
          </div>
          ${
            travel.daysClaimed
              ? `<p class="bas-worksheet-note">Work travel / LAFHA days: ${esc(String(travel.daysClaimed))}${
                  travel.determination ? ` · ${esc(travel.determination)}` : ""
                }</p>`
              : ""
          }
          <h4 class="profile-section-title">Income (individual-return labels)</h4>
          <table class="bas-worksheet-table">
            <thead><tr><th>Item</th><th>Label</th><th>Assessable</th></tr></thead>
            <tbody>${incRows || `<tr><td colspan="3">No income recorded for this year.</td></tr>`}</tbody>
          </table>
          ${income.note ? `<p class="bas-worksheet-note">${esc(income.note)}</p>` : ""}
          ${
            payerRows
              ? `<table class="bas-worksheet-table"><thead><tr><th>Payer</th><th>Assessable</th><th>PAYG</th></tr></thead><tbody>${payerRows}</tbody></table>`
              : ""
          }
          <h4 class="profile-section-title">Deductions (ATO schedule)</h4>
          <table class="bas-worksheet-table">
            <thead><tr><th>Schedule</th><th>Label</th><th>Deductible</th></tr></thead>
            <tbody>${dedRows || `<tr><td colspan="3">No deductions recorded for this year.</td></tr>`}</tbody>
          </table>
          ${deductions.note ? `<p class="bas-worksheet-note">${esc(deductions.note)}</p>` : ""}
          ${deductions.basisNote ? `<p class="bas-worksheet-note">${esc(deductions.basisNote)}</p>` : ""}
          <h4 class="profile-section-title">Still needed from the taxpayer</h4>
          <table class="bas-worksheet-table">
            <thead><tr><th>Status</th><th>Item</th><th>Detail</th></tr></thead>
            <tbody>${checkRows}</tbody>
          </table>
          ${notes ? `<ol class="bas-worksheet-steps">${notes}</ol>` : ""}
        </div>`;
    }

    async function downloadAccountantPackFile(path, fallbackName) {
      const url = `${API}${path}${packQueryString()}`;
      const res = await fetch(url, { credentials: "same-origin" });
      if (res.status === 402) {
        const data = await res.json().catch(() => ({}));
        promptPaidFeature({
          error: data.error || "The taxpayer briefing is included with a paid plan.",
          code: data.code,
          plan: data.plan || upgradePlanForPacks(cachedEntitlements) || "pro",
          entitlements: data.entitlements || cachedEntitlements,
        });
        return;
      }
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Download failed");
      }
      const blob = await res.blob();
      const match = /filename="([^"]+)"/i.exec(res.headers.get("content-disposition") || "");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = match ? match[1] : fallbackName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(a.href);
    }

    const packBtn = byId("accountant-pack-load");
    if (packBtn && !packBtn.dataset.wired) {
      packBtn.dataset.wired = "1";
      packBtn.addEventListener("click", async (e) => {
        if (promptPackUpgrade(e)) return;
        try {
          const pack = await apiGet(`/accountant-pack${packQueryString()}`);
          if (pack.error) throw new Error(pack.error);
          renderAccountantBriefing(pack);
          packBtn.dataset.loaded = "1";
        } catch (err) {
          if (window.toast) window.toast(err.message || "Could not load taxpayer briefing");
        }
      });
    }
    const packPdfBtn = byId("accountant-pack-pdf");
    if (packPdfBtn && !packPdfBtn.dataset.wired) {
      packPdfBtn.dataset.wired = "1";
      packPdfBtn.addEventListener("click", async (e) => {
        if (promptPackUpgrade(e)) return;
        if (window.toast) window.toast("Preparing taxpayer briefing PDF…");
        try {
          await downloadAccountantPackFile("/accountant-pack.pdf", "taxpayer-briefing.pdf");
        } catch (err) {
          if (window.toast) window.toast(err.message || "Briefing PDF download failed");
        }
      });
    }
    const packJsonBtn = byId("accountant-pack-json");
    if (packJsonBtn && !packJsonBtn.dataset.wired) {
      packJsonBtn.dataset.wired = "1";
      packJsonBtn.addEventListener("click", async (e) => {
        if (promptPackUpgrade(e)) return;
        if (window.toast) window.toast("Preparing taxpayer briefing JSON…");
        try {
          const qs = packQueryString();
          const join = qs ? "&" : "?";
          await downloadAccountantPackFile(`/accountant-pack${qs}${join}download=1`, "taxpayer-briefing.json");
        } catch (err) {
          if (window.toast) window.toast(err.message || "Briefing JSON download failed");
        }
      });
    }
  }

  function handleBillingReturnQuery() {
    try {
      const params = new URLSearchParams(window.location.search || "");
      const billing = params.get("billing");
      if (!billing) return;
      if (billing === "success" && window.toast) {
        window.toast("Welcome to Pro — unlimited uploads, PDF and forecast are unlocked.");
      } else if (billing === "cancel" && window.toast) {
        window.toast("Checkout cancelled — you can upgrade any time from Profile.");
      }
      params.delete("billing");
      const next = `${window.location.pathname}${params.toString() ? `?${params}` : ""}${window.location.hash || ""}`;
      window.history.replaceState({}, "", next);
    } catch {
      /* ignore */
    }
  }

  const fmt = (n) =>
    new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(n) || 0);

  function fmtDate(d) {
    if (!d) return "—";
    try {
      return new Date(d).toLocaleDateString("en-AU");
    } catch {
      return String(d);
    }
  }

  let adminSelected = null;

  function placeAdminPanel() {
    const panel = byId("admin-panel");
    if (!panel) return;
    if (!placeAdminPanel.home) {
      placeAdminPanel.home = byId("admin-panel-home") || panel.parentElement;
    }
    if (placeAdminPanel.home && panel.parentElement !== placeAdminPanel.home) {
      placeAdminPanel.home.appendChild(panel);
    }
  }
  window.__haulagePlaceAdminPanel = placeAdminPanel;

  function cloneSelectHtml(sourceId, selected) {
    const src = byId(sourceId);
    const options = src ? [...src.options] : [];
    if (!options.length) {
      const fallback =
        sourceId === "income-type"
          ? [
              ["salary_wages", "Salary & wages"],
              ["remittance_owner", "Owner-driver remittance"],
              ["allowance_travel", "Travel allowance"],
            ]
          : [
              ["other_work", "Other work-related expense"],
              ["fuel", "Fuel"],
              ["meals_dinner", "Meals – dinner"],
              ["accommodation", "Accommodation"],
              ["groceries_travel", "Groceries & travel food"],
            ];
      return fallback
        .map(([value, label]) => {
          const isSel = String(value) === String(selected || "") ? " selected" : "";
          return `<option value="${esc(value)}"${isSel}>${esc(label)}</option>`;
        })
        .join("");
    }
    return options
      .map((opt) => {
        const isSel = String(opt.value) === String(selected || "") ? " selected" : "";
        return `<option value="${esc(opt.value)}"${isSel}>${esc(opt.textContent)}</option>`;
      })
      .join("");
  }

  function setAdminCreateMessage(msg, isError) {
    const el = byId("admin-create-message");
    if (!el) return;
    el.textContent = msg || "";
    el.style.color = isError ? "var(--red)" : "";
  }

  async function deleteAdminUser(username) {
    const ok = window.confirm(
      `Delete profile "${username}"?\n\nTheir login, expenses, income, and scanned files will be permanently removed. This cannot be undone.`
    );
    if (!ok) return;
    try {
      await apiDelete(`/admin/users/${encodeURIComponent(username)}`);
      if (adminSelected === username) {
        adminSelected = null;
        renderAdminDetail(null);
      }
      if (window.toast) window.toast(`Deleted ${username}`);
      await loadAdminUsers();
    } catch (e) {
      if (window.toast) window.toast(e.message);
      else window.alert(e.message);
    }
  }

  function renderAdminList(users) {
    const list = byId("admin-user-list");
    if (!list) return;
    const all = users || [];
    const others = all.filter((u) => !u.isAdmin);
    const note = byId("admin-empty-note");

    if (!all.length) {
      list.innerHTML = `<p class="admin-empty">No profiles yet.</p>`;
      if (note) {
        note.textContent =
          "Create a driver profile above, or ask them to register on this same app URL.";
      }
      return;
    }

    if (note) {
        note.textContent = others.length
        ? `${others.length} driver profile${others.length === 1 ? "" : "s"} · open a row to add/remove/save Taxation Hub data, and to upgrade or downgrade their plan.`
        : "No other driver profiles yet. Create one above when someone requests access.";
    }

    // Show drivers first, then the admin account.
    const ordered = [...others, ...all.filter((u) => u.isAdmin)];
    list.innerHTML = ordered
      .map((u) => {
        const totals = u.totals || {};
        const counts = u.counts || {};
        const badge = u.isAdmin ? `<span class="admin-badge">primary mod</span>` : "";
        const planBadge = u.isAdmin
          ? ""
          : u.planGrant === "pro_plus" || u.isPro
            ? `<span class="admin-badge admin-plan-pro">${u.planGrant === "pro_plus" ? "Pro+" : "Pro"}</span>`
            : `<span class="admin-badge admin-plan-free">Free</span>`;
        const active = adminSelected === u.username ? " active" : "";
        const deleteBtn = u.isAdmin
          ? ""
          : `<button type="button" class="btn danger small" data-admin-del="${esc(u.username)}">Delete</button>`;
        return `<div class="admin-user-row${active}">
          <button type="button" class="admin-user-row-main" data-admin-user="${esc(u.username)}">
            <div>
              <div class="admin-user-name">${esc(u.username)}${badge}${planBadge}</div>
              <div class="admin-user-meta">${esc(u.profileName || "No driver name")} · ${esc(u.email || "no email")} · ${counts.expenses || 0} expenses · ${counts.income || 0} income · ${counts.receipts || 0} receipts · ${counts.fuelCards || 0} fuel cards · ${counts.fuelTrips || 0} trips · joined ${fmtDate(u.createdAt)}</div>
            </div>
            <div class="admin-user-totals">
              <div>Gross ${fmt(totals.grossIncome)}</div>
              <div class="muted">Taxable ${fmt(totals.netTaxableIncome)}</div>
            </div>
          </button>
          <div class="admin-user-row-actions">${deleteBtn}</div>
        </div>`;
      })
      .join("");

    list.querySelectorAll("[data-admin-user]").forEach((btn) => {
      btn.addEventListener("click", () => {
        void openAdminUser(btn.getAttribute("data-admin-user"));
      });
    });
    list.querySelectorAll("[data-admin-del]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        void deleteAdminUser(btn.getAttribute("data-admin-del"));
      });
    });
  }

  function adminLedgerRow(entry, kind) {
    const deleted = Boolean(entry.deletedAt);
    const reconciled = Boolean(entry.reconciled) && !deleted;
    const status = deleted
      ? `<span class="tag tag-deleted">Deleted</span>`
      : reconciled
        ? `<span class="tag tag-reconciled">Reconciled</span>`
        : `<span class="muted">Open</span>`;
    const label =
      kind === "expense"
        ? esc(entry.vendor || entry.description || "—")
        : esc(entry.entity || entry.payer || "—");
    const meta =
      kind === "expense" ? esc(entry.category || "") : esc(entry.type || "");
    const amount = kind === "expense" ? entry.amount : entry.grossTotal ?? entry.amount;
    return `<tr data-admin-entry="${esc(entry.id)}" data-admin-kind="${esc(kind)}" class="${deleted ? "admin-deleted-row" : ""} ${reconciled ? "admin-reconciled-row" : ""}">
      <td><input type="checkbox" class="admin-entry-check" data-admin-kind="${esc(kind)}" value="${esc(entry.id)}" aria-label="Select entry"></td>
      <td>${esc(fmtDate(entry.date))}</td>
      <td>${label}</td>
      <td>${meta}</td>
      <td class="amount">${fmt(amount)}</td>
      <td>${status} <button type="button" class="btn secondary small" data-admin-fill="${esc(entry.id)}" data-admin-kind="${esc(kind)}">Edit</button></td>
    </tr>`;
  }

  async function adminLedgerAction(username, kind, action, ids) {
    if (!ids.length) {
      if (window.toast) window.toast("Select one or more entries first");
      return null;
    }
    const type = kind === "income" ? "income" : "expenses";
    try {
      return await apiPost(
        `/admin/users/${encodeURIComponent(username)}/${type}/${action}`,
        { ids }
      );
    } catch (err) {
      if (window.toast) window.toast(err.message || "Admin action failed");
      return null;
    }
  }

  function selectedAdminIds(root, kind) {
    if (!root) return [];
    return [...root.querySelectorAll(`.admin-entry-check[data-admin-kind="${kind}"]:checked`)].map(
      (el) => el.value
    );
  }

  function fmtDateTime(d) {
    if (!d) return "—";
    try {
      return new Date(d).toLocaleString("en-AU");
    } catch {
      return String(d);
    }
  }

  async function adminAssistPost(username, action, body) {
    try {
      return await apiPost(
        `/admin/users/${encodeURIComponent(username)}/${action}`,
        body || {}
      );
    } catch (err) {
      if (window.toast) window.toast(err.message || "Admin assist failed");
      return null;
    }
  }

  function wireAdminAssistForms(detail, username, data) {
    const profile = data.profile || {};

    byId("admin-save-email")?.addEventListener("click", async () => {
      const email = byId("admin-assist-email")?.value || "";
      const result = await adminAssistPost(username, "email", { email });
      if (!result) return;
      if (window.toast) window.toast(`Email updated for ${username}`);
      await openAdminUser(username);
    });

    byId("admin-reset-password")?.addEventListener("click", async () => {
      const password = byId("admin-assist-password")?.value || "";
      if (!password) {
        if (window.toast) window.toast("Enter a temporary password first");
        return;
      }
      const ok = window.confirm(
        `Reset password for ${username}?\n\nThey will be signed out everywhere and must use the new password.`
      );
      if (!ok) return;
      const result = await adminAssistPost(username, "password", { password });
      if (!result) return;
      if (byId("admin-assist-password")) byId("admin-assist-password").value = "";
      if (window.toast) window.toast(`Password reset for ${username}`);
      await openAdminUser(username);
    });

    byId("admin-clear-failed")?.addEventListener("click", async () => {
      const result = await adminAssistPost(username, "clear-failed-logins", {});
      if (!result) return;
      if (window.toast) window.toast(`Cleared failed logins for ${username}`);
      await openAdminUser(username);
    });

    byId("admin-recover-link")?.addEventListener("click", async () => {
      const result = await adminAssistPost(username, "recover-link", {});
      if (!result) return;
      const box = byId("admin-recover-result");
      if (box) {
        box.classList.remove("hidden");
        box.innerHTML = `
          <p><strong>Username:</strong> ${esc(result.username)}</p>
          <p><strong>Email:</strong> ${esc(result.email || "—")} ${
            result.emailed ? "(recovery email sent)" : "(link below — SMTP not configured)"
          }</p>
          <p class="admin-recover-url"><a href="${esc(result.recoveryUrl)}" target="_blank" rel="noopener">${esc(
            result.recoveryUrl
          )}</a></p>
          <button type="button" class="btn secondary small" id="admin-copy-recover">Copy link</button>
        `;
        byId("admin-copy-recover")?.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText(result.recoveryUrl);
            if (window.toast) window.toast("Recovery link copied");
          } catch {
            if (window.toast) window.toast("Copy failed — select the link manually");
          }
        });
      }
      if (window.toast) {
        window.toast(result.emailed ? "Recovery email sent" : "Recovery link ready to copy");
      }
    });

    async function runAdminVendorRepair(dryRun) {
      const reOcr = Boolean(byId("admin-repair-vendors-reocr")?.checked);
      const result = await adminAssistPost(username, "repair-vendors", {
        dryRun,
        reOcr,
      });
      if (!result) return;
      const box = byId("admin-repair-vendors-result");
      const fixes = (result.details || []).filter((d) => d.ok);
      const lines = fixes
        .slice(0, 12)
        .map((d) => `${esc(d.from || "(blank)")} → <strong>${esc(d.to)}</strong>`)
        .join("<br>");
      if (box) {
        box.classList.remove("hidden");
        box.innerHTML = `
          <p><strong>${dryRun ? "Preview" : "Applied"}:</strong> ${result.updated || 0} fix(es)
            · ${result.eligible || 0} eligible · ${result.skipped || 0} skipped</p>
          ${lines ? `<p class="muted">${lines}${fixes.length > 12 ? "<br>…" : ""}</p>` : "<p class=\"muted\">No confident fixes from stored scans.</p>"}
        `;
      }
      if (window.toast) {
        window.toast(
          dryRun
            ? `Preview: ${result.updated || 0} vendor fix(es) available`
            : `Applied ${result.updated || 0} vendor fix(es)`
        );
      }
      if (!dryRun && result.updated) await openAdminUser(username);
    }

    byId("admin-repair-vendors-preview")?.addEventListener("click", () => runAdminVendorRepair(true));
    byId("admin-repair-vendors-apply")?.addEventListener("click", async () => {
      const ok = window.confirm(
        `Apply vendor repairs for ${username}?\n\nOnly empty or junk names will change. Preview first if unsure.`
      );
      if (!ok) return;
      await runAdminVendorRepair(false);
    });

    byId("admin-save-profile")?.addEventListener("click", async () => {
      const body = {
        name: byId("admin-profile-name")?.value || "",
        employer: byId("admin-profile-employer")?.value || "",
        driverType: byId("admin-profile-driver-type")?.value || profile.driverType,
        workCombination: byId("admin-profile-work-combination")?.value || profile.workCombination,
        annualSalary: byId("admin-profile-salary")?.value || "",
        licenceClass: byId("admin-profile-licence")?.value || "",
        financialYear: byId("admin-profile-fy")?.value || profile.financialYear,
        tfnSupplied: Boolean(byId("admin-profile-tfn")?.checked),
      };
      try {
        await apiPut(`/admin/users/${encodeURIComponent(username)}/profile`, body);
        if (window.toast) window.toast(`Profile updated for ${username}`);
        await openAdminUser(username);
      } catch (err) {
        if (window.toast) window.toast(err.message || "Profile update failed");
      }
    });

    detail.querySelectorAll("[data-history-restore]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.getAttribute("data-history-restore");
        const when = btn.getAttribute("data-history-when") || id;
        const ok = window.confirm(
          `Restore ${username}'s full records to the snapshot from ${when}?\n\nA safety snapshot of the current data is kept first.`
        );
        if (!ok) return;
        try {
          const result = await apiPost(
            `/admin/users/${encodeURIComponent(username)}/history/${encodeURIComponent(id)}/restore`,
            {}
          );
          if (window.toast) {
            window.toast(
              `Restored ${username} · ${result.counts?.expenses || 0} expenses · ${
                result.counts?.income || 0
              } income`
            );
          }
          await openAdminUser(username);
        } catch (err) {
          if (window.toast) window.toast(err.message || "History restore failed");
        }
      });
    });
  }

  function renderAdminDetail(data) {
    const detail = byId("admin-user-detail");
    if (!detail) return;
    if (!data) {
      detail.classList.add("hidden");
      detail.innerHTML = "";
      return;
    }
    const s = data.summary || {};
    const profile = data.profile || {};
    const account = data.account || data.user || {};
    const activeExpenses = (data.expenses || []).filter((e) => !e.deletedAt);
    const activeIncome = (data.income || []).filter((i) => !i.deletedAt);
    const expenses = activeExpenses.slice(0, 60);
    const income = activeIncome.slice(0, 60);
    const deletedExpenses = (data.deletedExpenses || []).slice(0, 40);
    const deletedIncome = (data.deletedIncome || []).slice(0, 40);
    const receipts = data.receipts || [];
    const history = data.history || [];
    const username = data.user.username;
    const licence = profile.licenceClass || "hc";
    const duty = profile.driverType || "long_haul";
    const workCombo =
      profile.workCombination ||
      (licence === "lr_mr" || licence === "hr"
        ? "rigid"
        : licence === "mc"
          ? duty === "local"
            ? "semi"
            : "b_double"
          : licence === "hc" && (duty === "long_haul" || duty === "owner_driver")
            ? "b_double"
            : "semi");

    const expenseRows = expenses.map((e) => adminLedgerRow(e, "expense")).join("");
    const incomeRows = income.map((i) => adminLedgerRow(i, "income")).join("");
    const deletedExpenseRows = deletedExpenses.map((e) => adminLedgerRow(e, "expense")).join("");
    const deletedIncomeRows = deletedIncome.map((i) => adminLedgerRow(i, "income")).join("");
    const receiptRows = receipts
      .map((r) => {
        const link = r.hasImage
          ? `<a href="${API}/admin/users/${encodeURIComponent(username)}/receipts/${r.id}/file?download=1" target="_blank" rel="noopener">Download</a>`
          : "—";
        return `<tr><td>${esc(r.filename || r.id)}</td><td>${esc(r.mimeType || "")}</td><td>${esc(fmtDate(r.createdAt))}</td><td>${link} <button type="button" class="btn danger small" data-admin-del-receipt="${esc(r.id)}">Remove</button></td></tr>`;
      })
      .join("");

    const historyRows = history
      .map((h) => {
        const counts = h.counts || {};
        return `<tr>
          <td>${esc(fmtDateTime(h.savedAt))}</td>
          <td>${esc(h.reason || "auto")}</td>
          <td>${esc(h.actor || "—")}</td>
          <td>${counts.expenses || 0} exp · ${counts.income || 0} inc · ${counts.receipts || 0} rx</td>
          <td><button type="button" class="btn secondary small" data-history-restore="${esc(
            h.id
          )}" data-history-when="${esc(fmtDateTime(h.savedAt))}">Restore</button></td>
        </tr>`;
      })
      .join("");

    const lockBadge = account.needsRecovery
      ? `<span class="tag tag-deleted">Login locked (${account.failedLoginCount || 0} fails)</span>`
      : account.failedLoginCount
        ? `<span class="muted">${account.failedLoginCount} failed login(s)</span>`
        : `<span class="muted">Login OK</span>`;

    const canDelete = data.user && !data.user.isAdmin;
    const ent = data.entitlements || {};
    const planGrant = data.user.planGrant || ent.planGrant || null;
    let planLabel = "Free";
    if (data.user.isAdmin) planLabel = "Primary mod (always Pro)";
    else if (planGrant === "pro_plus") planLabel = "Pro+ (admin grant)";
    else if (ent.status === "trialing") planLabel = `Pro+ trial · ends ${formatTrialEnd(ent.trialEndsAt)}`;
    else if (ent.isPro) planLabel = "Pro (paid / active)";
    else if (planGrant === "free") planLabel = "Free (set by admin)";
    const planActions = data.user.isAdmin
      ? ""
      : `<div class="span-2 form-actions">
            <button type="button" class="btn primary" id="admin-plan-pro-plus"${
              planGrant === "pro_plus" ? " disabled" : ""
            }>Upgrade to Pro+</button>
            <button type="button" class="btn secondary" id="admin-plan-free"${
              planGrant === "free" && !ent.isPro ? " disabled" : ""
            }>Downgrade to Free</button>
          </div>
          <p class="muted span-2">Plan is the account plan. New profiles start on Free. Pro unlocks unlimited uploads, PDF export and forecast. Pro+ adds accountant share, extra entity, partnership seat, BAS/GST pack, cloud OCR and priority support (paid on Go Taxation Suite, or granted here). Free restores the 15 uploads/month + 1 on-screen report limits.</p>`;

    detail.classList.remove("hidden");
    detail.innerHTML = `
      <div class="admin-detail-head">
        <h3>${esc(username)}${data.user.isAdmin ? ' <span class="admin-badge">primary mod</span>' : ""}</h3>
        ${canDelete ? `<button type="button" class="btn danger" id="admin-detail-delete">Delete profile</button>` : ""}
        <button type="button" class="btn secondary" id="admin-detail-close">Close</button>
      </div>
      <p class="muted">${esc(profile.name || "Unnamed driver")} · ${esc(profile.driverType || "—")} · ${esc(profile.employer || "No employer")} · FY ${esc(profile.financialYear || "—")}</p>
      <p class="muted">Username (tell the driver if forgotten): <strong>${esc(username)}</strong> · ${lockBadge}</p>
      <p class="muted admin-override-hint">Primary mod: add, edit and remove Taxation Hub data for this driver, reset login, upgrade or downgrade their plan, and restore earlier snapshots. Your own session stays signed in as primary mod.</p>

      <div class="admin-section admin-assist-section">
        <h4>Plan (Free / Pro+)</h4>
        <div class="form-grid admin-assist-form">
          <p class="span-2"><strong id="admin-plan-status">${esc(planLabel)}</strong></p>
          ${planActions}
        </div>
      </div>

      <div class="admin-section admin-assist-section">
        <h4>Login &amp; account recovery</h4>
        <div class="form-grid admin-assist-form">
          <label>Account email
            <input type="email" id="admin-assist-email" value="${esc(account.email || "")}" placeholder="driver@example.com" autocomplete="off" />
          </label>
          <div class="form-actions">
            <button type="button" class="btn secondary" id="admin-save-email">Save email</button>
            <button type="button" class="btn secondary" id="admin-clear-failed">Clear failed logins</button>
            <button type="button" class="btn" id="admin-recover-link">Create recovery link</button>
          </div>
          <label class="span-2">Temporary password
            <input type="text" id="admin-assist-password" autocomplete="new-password" placeholder="Strong temp password (8+ chars)" />
          </label>
          <div class="span-2 form-actions">
            <button type="button" class="btn primary" id="admin-reset-password">Reset password</button>
          </div>
        </div>
        <div id="admin-recover-result" class="admin-recover-result hidden"></div>
      </div>

      <div class="admin-section admin-assist-section">
        <h4>Repair vendor names from receipt scans</h4>
        <p class="muted span-2">Re-reads attached receipt OCR (and optionally re-scans images) to replace empty or junk vendor names. Good trading names are left alone. Preview first, then apply.</p>
        <div class="form-grid admin-assist-form">
          <label class="checkbox span-2"><input type="checkbox" id="admin-repair-vendors-reocr" /> Re-OCR images when stored text is missing or weak (slower)</label>
          <div class="span-2 form-actions">
            <button type="button" class="btn secondary" id="admin-repair-vendors-preview">Preview fixes</button>
            <button type="button" class="btn primary" id="admin-repair-vendors-apply">Apply fixes</button>
          </div>
          <div id="admin-repair-vendors-result" class="admin-recover-result hidden span-2"></div>
        </div>
      </div>

      <div class="admin-section admin-assist-section">
        <h4>Override driver profile</h4>
        <div class="form-grid admin-assist-form">
          <label>Name<input type="text" id="admin-profile-name" value="${esc(profile.name || "")}" /></label>
          <label>Employer<input type="text" id="admin-profile-employer" value="${esc(profile.employer || "")}" /></label>
          <label>Driver type
            <select id="admin-profile-driver-type">
              <option value="local" ${profile.driverType === "local" ? "selected" : ""}>Local driver</option>
              <option value="short_haul" ${profile.driverType === "short_haul" ? "selected" : ""}>Short-haul driver</option>
              <option value="" ${!profile.driverType ? "selected" : ""}>Unchanged</option>
              <option value="long_haul" ${profile.driverType === "long_haul" ? "selected" : ""}>Linehaul driver</option>
              <option value="owner_driver" ${profile.driverType === "owner_driver" ? "selected" : ""}>Owner-driver / contractor</option>
            </select>
          </label>
          <label>Annual salary ($)<input type="number" id="admin-profile-salary" min="0" step="0.01" value="${esc(
            profile.annualSalary ?? ""
          )}" /></label>
          <label>Licence class
            <select id="admin-profile-licence">
              <option value="lr_mr" ${profile.licenceClass === "lr_mr" ? "selected" : ""}>LR/MR</option>
              <option value="hr" ${profile.licenceClass === "hr" ? "selected" : ""}>HR</option>
              <option value="hc" ${profile.licenceClass === "hc" || !profile.licenceClass ? "selected" : ""}>HC</option>
              <option value="mc" ${profile.licenceClass === "mc" ? "selected" : ""}>MC</option>
            </select>
          </label>
          <label>Work vehicle
            <select id="admin-profile-work-combination">
              <option value="rigid" ${workCombo === "rigid" ? "selected" : ""}>Heavy rigid</option>
              <option value="semi" ${workCombo === "semi" ? "selected" : ""}>Prime mover + semi</option>
              <option value="b_double" ${workCombo === "b_double" ? "selected" : ""}>B-double</option>
              <option value="b_triple" ${workCombo === "b_triple" ? "selected" : ""}>B-triple</option>
              <option value="road_train_t1" ${workCombo === "road_train_t1" ? "selected" : ""}>Type 1 road train</option>
              <option value="road_train_t2" ${workCombo === "road_train_t2" ? "selected" : ""}>Type 2 road train</option>
            </select>
          </label>
          <label>Financial year<input type="text" id="admin-profile-fy" value="${esc(
            profile.financialYear || ""
          )}" placeholder="2025-26" /></label>
          <label class="checkbox span-2"><input type="checkbox" id="admin-profile-tfn" ${
            profile.tfnSupplied ? "checked" : ""
          } /> TFN supplied to employer</label>
          <div class="span-2 form-actions">
            <button type="button" class="btn primary" id="admin-save-profile">Save profile override</button>
          </div>
        </div>
      </div>

      <div class="admin-stat-row">
        <div class="admin-stat"><div class="label">Net income (income in hand)</div><div class="value">${fmt(s.income && s.income.assessableTotal)}</div></div>
        <div class="admin-stat"><div class="label">Deductible expenses</div><div class="value">${fmt(s.expenses && s.expenses.deductibleTotal)}</div></div>
        <div class="admin-stat"><div class="label">Net taxable income minus expenses</div><div class="value">${fmt(s.taxEstimate && s.taxEstimate.taxableIncome)}</div></div>
        <div class="admin-stat"><div class="label">Est. tax</div><div class="value">${fmt(s.taxEstimate && s.taxEstimate.totalTax)}</div></div>
      </div>

      <div class="admin-section">
        <div class="admin-section-head">
          <h4>Data history / restore points (${history.length})</h4>
        </div>
        <p class="muted small">Automatic snapshots are kept when data changes (last ${history.length || 0} shown). Restoring replaces the driver’s current expenses, income, receipts metadata and profile with that earlier version.</p>
        <div class="admin-table-wrap">${
          historyRows
            ? `<table class="admin-table"><thead><tr><th>When</th><th>Reason</th><th>By</th><th>Counts</th><th></th></tr></thead><tbody>${historyRows}</tbody></table>`
            : `<p class="admin-empty">No snapshots yet — they appear after this driver (or you) saves changes.</p>`
        }</div>
      </div>

      <div class="admin-section admin-assist-section">
        <h4>Add or save Taxation Hub ledger</h4>
        <p class="muted small">Add a new row, or click Edit on a row to load it, change fields, then Save. Reconciled rows are unlocked automatically when you save.</p>
        <div class="form-grid admin-assist-form">
          <label>Kind
            <select id="admin-ledger-kind">
              <option value="expense">Expense</option>
              <option value="income">Income</option>
            </select>
          </label>
          <label>Entry id (blank = add new)<input type="text" id="admin-ledger-id" placeholder="Leave blank to add" autocomplete="off" /></label>
          <label>Date<input type="date" id="admin-ledger-date" /></label>
          <label>Amount ($)<input type="number" id="admin-ledger-amount" step="0.01" min="0" /></label>
          <label>Vendor / entity<input type="text" id="admin-ledger-party" placeholder="BP / employer" /></label>
          <label>Category / type
            <select id="admin-ledger-meta">${cloneSelectHtml("manual-receipt-category", "other_work")}</select>
          </label>
          <label class="span-2">Description<input type="text" id="admin-ledger-description" /></label>
          <div class="span-2 form-actions">
            <button type="button" class="btn primary" id="admin-ledger-save">Save ledger row</button>
            <button type="button" class="btn secondary" id="admin-ledger-clear">Clear form</button>
          </div>
        </div>
      </div>

      <div class="admin-section" data-admin-ledger="income">
        <div class="admin-section-head">
          <h4>Income (${income.length}${activeIncome.length > income.length ? "+" : ""})</h4>
          <div class="admin-ledger-actions">
            <button type="button" class="btn secondary small" data-admin-action="reconcile" data-admin-kind="income">Reconcile selected</button>
            <button type="button" class="btn secondary small" data-admin-action="unreconcile" data-admin-kind="income">Unlock selected</button>
            <button type="button" class="btn secondary small" data-admin-action="move" data-admin-kind="income">Move to expenses</button>
            <button type="button" class="btn danger small" data-admin-action="soft-delete" data-admin-kind="income">Force remove</button>
          </div>
        </div>
        <div class="admin-table-wrap">${
          incomeRows
            ? `<table class="admin-table"><thead><tr><th></th><th>Date</th><th>Entity</th><th>Type</th><th>Gross</th><th>Status</th></tr></thead><tbody>${incomeRows}</tbody></table>`
            : `<p class="admin-empty">No income entries.</p>`
        }</div>
      </div>
      <div class="admin-section" data-admin-ledger="expense">
        <div class="admin-section-head">
          <h4>Expenses (${expenses.length}${activeExpenses.length > expenses.length ? "+" : ""})</h4>
          <div class="admin-ledger-actions">
            <button type="button" class="btn secondary small" data-admin-action="reconcile" data-admin-kind="expense">Reconcile selected</button>
            <button type="button" class="btn secondary small" data-admin-action="unreconcile" data-admin-kind="expense">Unlock selected</button>
            <button type="button" class="btn secondary small" data-admin-action="move" data-admin-kind="expense">Move to income</button>
            <button type="button" class="btn danger small" data-admin-action="soft-delete" data-admin-kind="expense">Force remove</button>
          </div>
        </div>
        <div class="admin-table-wrap">${
          expenseRows
            ? `<table class="admin-table"><thead><tr><th></th><th>Date</th><th>Vendor</th><th>Category</th><th>Amount</th><th>Status</th></tr></thead><tbody>${expenseRows}</tbody></table>`
            : `<p class="admin-empty">No expense entries.</p>`
        }</div>
      </div>
      <div class="admin-section" data-admin-ledger="deleted">
        <div class="admin-section-head">
          <h4>Soft-deleted (${deletedExpenses.length + deletedIncome.length})</h4>
          <div class="admin-ledger-actions">
            <button type="button" class="btn small" data-admin-action="restore" data-admin-kind="expense">Restore expenses</button>
            <button type="button" class="btn small" data-admin-action="restore" data-admin-kind="income">Restore income</button>
          </div>
        </div>
        <div class="admin-table-wrap">${
          deletedExpenseRows || deletedIncomeRows
            ? `<table class="admin-table"><thead><tr><th></th><th>Date</th><th>Detail</th><th>Type / category</th><th>Amount</th><th>Status</th></tr></thead><tbody>${deletedIncomeRows}${deletedExpenseRows}</tbody></table>`
            : `<p class="admin-empty">No soft-deleted ledger entries.</p>`
        }</div>
      </div>
      <div class="admin-section">
        <h4>Taxation Hub receipts (${receipts.length})</h4>
        <div class="admin-table-wrap">${
          receiptRows
            ? `<table class="admin-table"><thead><tr><th>File</th><th>Type</th><th>Added</th><th></th></tr></thead><tbody>${receiptRows}</tbody></table>`
            : `<p class="admin-empty">No scanned files.</p>`
        }</div>
      </div>

      <div class="admin-section">
        <h4>Car trips (ATO D1) (${(data.carTrips || []).length})</h4>
        <div class="admin-table-wrap">${
          (data.carTrips || []).length
            ? `<table class="admin-table"><thead><tr><th>Date</th><th>Method</th><th>Route</th><th>Km</th><th>Status</th><th></th></tr></thead><tbody>${(
                data.carTrips || []
              )
                .map((t) => {
                  const route =
                    t.method === "logbook" && Array.isArray(t.destinations) && t.destinations.length
                      ? t.destinations.map((d) => d.name).filter(Boolean).join(" → ")
                      : `${t.origin || "—"} → ${t.destination || "—"}`;
                  const deleted = t.deletedAt
                    ? `<button type="button" class="btn secondary small" data-admin-car-trip="restore" data-id="${esc(t.id)}">Restore</button>`
                    : `<button type="button" class="btn danger small" data-admin-car-trip="delete" data-id="${esc(t.id)}">Delete</button>`;
                  const unlock = t.reconciled
                    ? `<button type="button" class="btn secondary small" data-admin-car-trip="unreconcile" data-id="${esc(t.id)}">Unlock</button>`
                    : "";
                  return `<tr class="${t.deletedAt ? "admin-deleted-row" : ""} ${t.reconciled ? "admin-reconciled-row" : ""}">
                    <td>${esc(t.date || "")}</td>
                    <td>${esc(t.method || "")}</td>
                    <td>${esc(route)}</td>
                    <td>${t.kilometres != null ? esc(t.kilometres) : "—"}</td>
                    <td>${esc(t.status || "")}${t.reconciled ? " · reconciled" : ""}${t.deletedAt ? " · deleted" : ""}</td>
                    <td>${unlock} ${deleted}</td>
                  </tr>`;
                })
                .join("")}</tbody></table>`
            : `<p class="admin-empty">No car trips.</p>`
        }</div>
      </div>`;

    byId("admin-detail-close")?.addEventListener("click", () => {
      adminSelected = null;
      renderAdminDetail(null);
      const list = byId("admin-user-list");
      list?.querySelectorAll(".admin-user-row.active").forEach((el) => el.classList.remove("active"));
    });
    byId("admin-detail-delete")?.addEventListener("click", () => {
      void deleteAdminUser(username);
    });

    const setAdminPlan = async (plan) => {
      const label = plan === "pro_plus" ? "Pro+" : "Free";
      const ok = window.confirm(
        plan === "pro_plus"
          ? `Upgrade ${username} to Pro+ now? They get full Pro access until you downgrade them.`
          : `Downgrade ${username} to Free now? Upload quotas and Pro feature gates will apply immediately.`
      );
      if (!ok) return;
      try {
        const result = await apiPost(`/admin/users/${encodeURIComponent(username)}/plan`, { plan });
        if (window.toast) window.toast(result.message || `Plan set to ${label}`);
        await loadAdminUsers();
        await openAdminUser(username);
      } catch (err) {
        if (window.toast) window.toast(err.message || "Could not update plan");
      }
    };
    byId("admin-plan-pro-plus")?.addEventListener("click", () => void setAdminPlan("pro_plus"));
    byId("admin-plan-free")?.addEventListener("click", () => void setAdminPlan("free"));

    wireAdminAssistForms(detail, username, data);
    wireAdminDataForms(detail, username, data);

    detail.querySelectorAll("[data-admin-action]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const action = btn.getAttribute("data-admin-action");
        const kind = btn.getAttribute("data-admin-kind");
        const ids = selectedAdminIds(detail, kind);
        if (action === "soft-delete") {
          const ok = window.confirm(
            `Force-remove ${ids.length} ${kind} entr${ids.length === 1 ? "y" : "ies"} for ${username}? They can be restored from Soft-deleted.`
          );
          if (!ok) return;
        }
        if (action === "move") {
          const dest = kind === "expense" ? "income" : "expenses";
          const ok = window.confirm(
            `Move ${ids.length} ${kind} entr${ids.length === 1 ? "y" : "ies"} to ${dest} for ${username}?\n\nThe original row is soft-deleted (restorable). Linked receipts switch purpose.`
          );
          if (!ok) return;
        }
        const result = await adminLedgerAction(username, kind, action, ids);
        if (!result) return;
        if (window.toast) {
          if (action === "unreconcile") {
            window.toast(`Unlocked ${result.updated || 0} ${kind} entr${(result.updated || 0) === 1 ? "y" : "ies"}`);
          } else if (action === "reconcile") {
            window.toast(`Reconciled ${result.updated || 0} ${kind} entr${(result.updated || 0) === 1 ? "y" : "ies"}`);
          } else if (action === "restore") {
            window.toast(`Restored ${result.restored || 0} ${kind} entr${(result.restored || 0) === 1 ? "y" : "ies"}`);
          } else if (action === "soft-delete") {
            window.toast(`Removed ${result.deleted || 0} ${kind} entr${(result.deleted || 0) === 1 ? "y" : "ies"}`);
          } else if (action === "move") {
            const n = result.moved || 0;
            const dest = result.toType === "income" ? "income" : "expenses";
            window.toast(`Moved ${n} entr${n === 1 ? "y" : "ies"} to ${dest}`);
          }
        }
        await openAdminUser(username);
      });
    });
  }

  function fillAdminLedgerForm(kind, entry) {
    const kindEl = byId("admin-ledger-kind");
    const idEl = byId("admin-ledger-id");
    const dateEl = byId("admin-ledger-date");
    const amountEl = byId("admin-ledger-amount");
    const partyEl = byId("admin-ledger-party");
    const metaEl = byId("admin-ledger-meta");
    const descEl = byId("admin-ledger-description");
    if (!kindEl || !entry) return;
    kindEl.value = kind === "income" ? "income" : "expense";
    syncAdminLedgerMetaSelect();
    if (idEl) idEl.value = entry.id || "";
    if (dateEl) dateEl.value = String(entry.date || "").slice(0, 10);
    const amount = kind === "income" ? entry.grossTotal ?? entry.amount : entry.amount;
    if (amountEl) amountEl.value = amount != null ? amount : "";
    if (partyEl) partyEl.value = kind === "income" ? entry.entity || entry.payer || "" : entry.vendor || "";
    if (metaEl) metaEl.value = kind === "income" ? entry.type || "" : entry.category || "";
    if (descEl) descEl.value = entry.description || "";
  }

  function syncAdminLedgerMetaSelect() {
    const kindEl = byId("admin-ledger-kind");
    const metaEl = byId("admin-ledger-meta");
    if (!kindEl || !metaEl) return;
    const selected = metaEl.value;
    const sourceId = kindEl.value === "income" ? "income-type" : "manual-receipt-category";
    metaEl.innerHTML = cloneSelectHtml(sourceId, selected);
    if (selected && ![...metaEl.options].some((o) => o.value === selected)) {
      const opt = document.createElement("option");
      opt.value = selected;
      opt.textContent = selected;
      opt.selected = true;
      metaEl.appendChild(opt);
    }
  }

  function clearAdminLedgerForm() {
    ["admin-ledger-id", "admin-ledger-date", "admin-ledger-amount", "admin-ledger-party", "admin-ledger-description"].forEach(
      (id) => {
        const el = byId(id);
        if (el) el.value = "";
      }
    );
  }

  function wireAdminDataForms(detail, username, data) {
    const expenses = data.expenses || [];
    const income = data.income || [];
    syncAdminLedgerMetaSelect();
    byId("admin-ledger-kind")?.addEventListener("change", syncAdminLedgerMetaSelect);
    byId("admin-ledger-clear")?.addEventListener("click", clearAdminLedgerForm);

    byId("admin-ledger-save")?.addEventListener("click", async () => {
      const kind = byId("admin-ledger-kind")?.value === "income" ? "income" : "expense";
      const id = String(byId("admin-ledger-id")?.value || "").trim();
      const party = byId("admin-ledger-party")?.value || "";
      const body = {
        date: byId("admin-ledger-date")?.value || "",
        description: byId("admin-ledger-description")?.value || "",
      };
      if (kind === "income") {
        body.entity = party;
        body.payer = party;
        body.type = byId("admin-ledger-meta")?.value || "salary_wages";
        body.grossTotal = byId("admin-ledger-amount")?.value;
        body.amount = body.grossTotal;
        body.netPay = byId("admin-ledger-amount")?.value;
      } else {
        body.vendor = party;
        body.category = byId("admin-ledger-meta")?.value || "other_work";
        body.amount = byId("admin-ledger-amount")?.value;
      }
      try {
        const type = kind === "income" ? "income" : "expenses";
        if (id) {
          await apiPut(`/admin/users/${encodeURIComponent(username)}/${type}/${encodeURIComponent(id)}`, body);
          if (window.toast) window.toast(`Saved ${kind} row`);
        } else {
          await apiPost(`/admin/users/${encodeURIComponent(username)}/${type}`, body);
          if (window.toast) window.toast(`Added ${kind} row`);
        }
        await openAdminUser(username);
      } catch (err) {
        if (window.toast) window.toast(err.message || "Could not save ledger row");
      }
    });

    detail.querySelectorAll("[data-admin-fill]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const kind = btn.getAttribute("data-admin-kind");
        const id = btn.getAttribute("data-admin-fill");
        const list = kind === "income" ? income : expenses;
        const entry = list.find((row) => row.id === id);
        if (!entry) {
          if (window.toast) window.toast("Entry not found on this list");
          return;
        }
        fillAdminLedgerForm(kind, entry);
        byId("admin-ledger-save")?.scrollIntoView({ block: "nearest" });
      });
    });

    detail.querySelectorAll("[data-admin-del-receipt]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.getAttribute("data-admin-del-receipt");
        const ok = window.confirm(`Remove Taxation Hub receipt ${id} for ${username}?`);
        if (!ok) return;
        try {
          await apiDelete(`/admin/users/${encodeURIComponent(username)}/receipts/${encodeURIComponent(id)}`);
          if (window.toast) window.toast("Receipt removed");
          await openAdminUser(username);
        } catch (err) {
          if (window.toast) window.toast(err.message || "Could not remove receipt");
        }
      });
    });

    detail.querySelectorAll("[data-admin-car-trip]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const action = btn.getAttribute("data-admin-car-trip");
        const id = btn.getAttribute("data-id");
        try {
          if (action === "delete") {
            const ok = window.confirm(`Soft-delete car trip for ${username}?`);
            if (!ok) return;
            await apiPost(
              `/admin/users/${encodeURIComponent(username)}/car-trips/${encodeURIComponent(id)}/soft-delete`,
              {}
            );
            if (window.toast) window.toast("Car trip deleted");
          } else if (action === "restore") {
            await apiPost(
              `/admin/users/${encodeURIComponent(username)}/car-trips/${encodeURIComponent(id)}/restore`,
              {}
            );
            if (window.toast) window.toast("Car trip restored");
          } else if (action === "unreconcile") {
            await apiPost(`/admin/users/${encodeURIComponent(username)}/car-trips/unreconcile`, {
              ids: [id],
            });
            if (window.toast) window.toast("Car trip unlocked");
          }
          await openAdminUser(username);
        } catch (err) {
          if (window.toast) window.toast(err.message || "Car trip action failed");
        }
      });
    });
  }

  function fmtBytes(n) {
    const v = Number(n) || 0;
    if (v < 1024) return `${v} B`;
    if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
    return `${(v / (1024 * 1024)).toFixed(2)} MB`;
  }

  function setAdminBackupMessage(msg, isError) {
    const el = byId("admin-backup-message");
    if (!el) return;
    el.textContent = msg || "";
    el.style.color = isError ? "var(--red)" : "";
  }

  let adminBackupPollTimer = null;

  function maybeAutoDownloadDailyBackup() {
    // Backups stay on the server (and optional off-site storage). Never pull a
    // haulage-backup archive into the browser — that downloaded a multi-hundred
    // MB file during an admin save and locked the tab.
    return;
  }

  function renderAdminBackups(payload) {
    const statusEl = byId("admin-backup-status");
    const listEl = byId("admin-backup-list");
    if (!listEl) return;
    const status = (payload && payload.status) || {};
    if (statusEl) {
      const bits = [
        status.enabled === false
          ? "Scheduler off"
          : `Daily ${status.scheduleAt || "17:00"} ${status.timezone || "Australia/Sydney"}`,
        status.nextRunLabel ? `next: ${status.nextRunLabel}` : null,
        `keep ${status.keep || 7}`,
        status.s3Bucket ? `S3: ${status.s3Bucket}` : "S3 not set",
        status.offsiteDir ? "off-site dir set" : null,
      ].filter(Boolean);
      statusEl.textContent = bits.join(" · ");
    }
    const rows = (payload && payload.backups) || [];
    if (!rows.length) {
      listEl.innerHTML = `<p class="muted small">No backups yet — click “Back up now” or wait for the 5pm daily run.</p>`;
      return;
    }
    listEl.innerHTML = rows
      .map((b) => {
        const when = fmtDate(b.createdAt);
        const href = `${API}/admin/backups/${encodeURIComponent(b.id)}/download`;
        return `<div class="admin-backup-row" data-backup-id="${esc(b.id)}">
          <div>
            <strong>${esc(when)}</strong>
            <span class="muted small"> · ${esc(fmtBytes(b.bytes))}</span>
            <div class="muted small">${esc(b.id)}</div>
          </div>
          <div class="admin-backup-actions">
            <a class="btn secondary" href="${href}">Download</a>
            <button type="button" class="btn danger admin-backup-restore" data-backup-id="${esc(b.id)}">Restore</button>
          </div>
        </div>`;
      })
      .join("");
    listEl.querySelectorAll(".admin-backup-restore").forEach((btn) => {
      btn.addEventListener("click", () => {
        void restoreAdminBackup(btn.getAttribute("data-backup-id"));
      });
    });
    maybeAutoDownloadDailyBackup(rows);
  }

  async function loadAdminSupportInbox() {
    const listEl = byId("admin-support-list");
    const statusEl = byId("admin-support-status");
    if (!listEl) return;
    try {
      const data = await apiGet("/admin/support-messages");
      if (data.error) throw new Error(data.error);
      const mailOn = Boolean(data.mailConfigured);
      if (statusEl) {
        statusEl.textContent = mailOn
          ? `Inbox ${data.email || "support@gotaxationhub.com"} · SMTP/Resend configured — new forms email this address`
          : `Inbox ${data.email || "support@gotaxationhub.com"} · SMTP/Resend not set on this host — forms are saved here only until you copy SMTP from GoTaxation Hub or add Resend`;
      }
      const rows = data.messages || [];
      if (!rows.length) {
        listEl.innerHTML = `<p class="muted small">No support forms saved yet.</p>`;
        return;
      }
      listEl.innerHTML = rows
        .map((m) => {
          const when = fmtDate(m.createdAt);
          const who = [m.name, m.email].filter(Boolean).join(" · ");
          const preview = String(m.message || "").replace(/\s+/g, " ").slice(0, 220);
          return `<div class="admin-backup-row">
            <div>
              <strong>${esc(who || "Unknown")}</strong>
              <span class="muted small"> · ${esc(when)}${m.priority ? " · priority" : ""}</span>
              <div class="muted small">${esc(preview)}${preview.length >= 220 ? "…" : ""}</div>
            </div>
            <div class="admin-backup-actions">
              <a class="btn secondary" href="mailto:${esc(m.email || "")}">Reply</a>
            </div>
          </div>`;
        })
        .join("");
    } catch (err) {
      if (statusEl) statusEl.textContent = err.message || "Could not load support inbox";
    }
  }

  async function loadAdminBackups() {
    const panel = byId("admin-panel");
    if (!panel || panel.classList.contains("hidden")) return;
    if (!byId("admin-backup-list")) return;
    try {
      const data = await apiGet("/admin/backups");
      if (data.error) {
        setAdminBackupMessage(data.error, true);
        return;
      }
      renderAdminBackups(data);
    } catch (err) {
      setAdminBackupMessage(err.message || "Could not load backups", true);
    }
  }

  function startAdminBackupPoll() {
    if (adminBackupPollTimer) return;
    adminBackupPollTimer = setInterval(() => {
      const panel = byId("admin-panel");
      if (!panel || panel.classList.contains("hidden")) return;
      void loadAdminBackups();
    }, 60_000);
  }

  async function runAdminBackupNow() {
    setAdminBackupMessage("Creating backup…");
    try {
      const data = await apiPost("/admin/backups", {});
      if (data.error) throw new Error(data.error);
      setAdminBackupMessage(`Backup saved: ${data.backup && data.backup.id}`);
      if (window.toast) window.toast("Backup created");
      await loadAdminBackups();
    } catch (err) {
      setAdminBackupMessage(err.message || "Backup failed", true);
      if (window.toast) window.toast(err.message);
    }
  }

  async function restoreAdminBackup(id) {
    if (!id) return;
    const ok = window.confirm(
      `Restore backup "${id}"?\n\nThis overwrites all live accounts, ledgers and receipt files with that snapshot. A safety backup is taken first. Everyone may need to sign in again.`
    );
    if (!ok) return;
    const typed = window.prompt('Type RESTORE to confirm full data restore:');
    if (typed !== "RESTORE") {
      if (window.toast) window.toast("Restore cancelled");
      return;
    }
    setAdminBackupMessage("Restoring backup…");
    try {
      const data = await apiPost(`/admin/backups/${encodeURIComponent(id)}/restore`, {
        confirm: "RESTORE",
      });
      if (data.error) throw new Error(data.error);
      setAdminBackupMessage(
        `Restored ${data.restored}. Safety backup: ${data.safetyBackupId || "—"}. Reloading…`
      );
      if (window.toast) window.toast("Backup restored — reloading");
      setTimeout(() => window.location.reload(), 900);
    } catch (err) {
      setAdminBackupMessage(err.message || "Restore failed", true);
      if (window.toast) window.toast(err.message);
    }
  }

  let adminListRequested = false;

  function ensureAdminOpenButton(show) {
    const home = byId("admin-panel-home");
    if (!home) return;
    let btn = byId("admin-open");
    if (!show) {
      if (btn) btn.remove();
      return;
    }
    if (btn) return;
    btn = document.createElement("button");
    btn.type = "button";
    btn.id = "admin-open";
    btn.className = "btn secondary";
    btn.textContent = "Open primary mod";
    btn.addEventListener("click", () => {
      void openAdminPanel();
    });
    home.insertBefore(btn, home.firstChild);
  }

  function openAdminPanel() {
    adminListRequested = true;
    const panel = byId("admin-panel");
    if (panel) {
      panel.classList.remove("hidden");
      placeAdminPanel();
    }
    const btn = byId("admin-open");
    if (btn) btn.classList.add("hidden");
    return loadAdminUsers();
  }

  async function loadAdminUsers() {
    if (!adminListRequested) return;
    const panel = byId("admin-panel");
    if (!panel || panel.classList.contains("hidden")) return;
    const data = await apiGet("/admin/users");
    if (data.error) {
      byId("admin-user-list").innerHTML = `<p class="admin-empty">${esc(data.error)}</p>`;
      return;
    }
    renderAdminList(data.users || []);
    await loadAdminSupportInbox();
    await loadAdminBackups();
  }

  async function openAdminUser(username) {
    adminSelected = username;
    byId("admin-user-list")
      ?.querySelectorAll(".admin-user-row")
      .forEach((el) => {
        el.classList.toggle("active", el.getAttribute("data-admin-user") === username);
      });
    const detail = byId("admin-user-detail");
    if (detail) {
      detail.classList.remove("hidden");
      detail.innerHTML = `<p class="muted">Loading ${esc(username)}…</p>`;
    }
    const data = await apiGet(
      `/admin/users/${encodeURIComponent(username)}?includeDeleted=1`
    );
    if (data.error) {
      detail.innerHTML = `<p class="admin-empty">${esc(data.error)}</p>`;
      return;
    }
    renderAdminDetail(data);
  }

  function renderAlerts(alerts, user) {
    const main = document.querySelector(".main");
    if (!main) return;
    let bar = byId("enh-alerts");
    if (bar) bar.remove();
    if (!alerts || !alerts.length) return;
    // /alerts may return a public user object or a bare username string.
    bar = document.createElement("div");
    bar.id = "enh-alerts";
    bar.className = "enh-alerts";
    const items = alerts
      .map((a) => {
        const code = a.code || "";
        const goProfile =
          code === "missing_email" ||
          code === "password_age" ||
          code === "trial_ended" ||
          code === "trial_ending"
            ? ` <button type="button" class="btn link enh-alert-go-profile" data-alert-code="${esc(code)}">Open Profile</button>`
            : "";
        return `<li class="enh-alert enh-alert-${esc(a.level || "info")}">${esc(a.message)}${goProfile}</li>`;
      })
      .join("");
    const whoName = user && typeof user === "object" ? user.username : user;
    const who = whoName
      ? `Signed in as ${esc(whoName)}`
      : "Guest (create a profile to save your data)";
    bar.innerHTML = `
      <div class="enh-alerts-head">
        <strong>Review needed</strong>
        <span class="muted">${who}</span>
        <button type="button" class="enh-alerts-close" aria-label="Dismiss">×</button>
      </div>
      <ul class="enh-alerts-list">${items}</ul>`;
    bar.querySelector(".enh-alerts-close").addEventListener("click", () => bar.remove());
    bar.querySelectorAll(".enh-alert-go-profile").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nav = document.querySelector('.nav-btn[data-view="profile"]');
        if (nav) nav.click();
        else if (typeof window.setView === "function") window.setView("profile");
        byId("auth-profile-email")?.focus();
      });
    });
    const topbar = main.querySelector(".topbar");
    if (topbar && topbar.nextSibling) main.insertBefore(bar, topbar.nextSibling);
    else main.insertBefore(bar, main.firstChild);
  }

  function readCreds() {
    return {
      username: (byId("auth-username") || {}).value || "",
      password: (byId("auth-password") || {}).value || "",
      email: (byId("auth-email") || {}).value || "",
    };
  }

  function wire() {
    const register = byId("auth-register");
    const login = byId("auth-login");
    const logout = byId("auth-logout");
    const savePresets = byId("auth-save-presets");
    const saveEmail = byId("auth-save-email");
    const changePassword = byId("auth-change-password");

    byId("auth-password")?.addEventListener("input", () => {
      void refreshPasswordStrength("auth-password", "auth-username", "auth-password-strength");
    });
    byId("auth-new-password")?.addEventListener("input", () => {
      void refreshPasswordStrength(
        "auth-new-password",
        "auth-current-user",
        "auth-new-password-strength"
      );
    });

    if (register) {
      register.addEventListener("click", async () => {
        setMessage("Creating profile… Use a strong password and include your email.");
        try {
          const creds = readCreds();
          if (!creds.email) {
            setMessage("Email is required when creating a profile.", true);
            return;
          }
          await apiPost("/auth/register", creds);
          resetReviewShown();
          window.location.reload();
        } catch (e) {
          setMessage(e.message, true);
        }
      });
    }
    if (login) {
      login.addEventListener("click", async () => {
        setMessage("Logging in…");
        try {
          await apiPost("/auth/login", readCreds());
          resetReviewShown();
          window.location.reload();
        } catch (e) {
          setMessage(e.message, true);
        }
      });
    }
    if (logout) {
      logout.addEventListener("click", async () => {
        try {
          await apiPost("/auth/logout", {});
        } catch {
          /* ignore */
        }
        window.dispatchEvent(new CustomEvent("haulage:auth-logout"));
        resetReviewShown();
        setSelectedHubApp("");
        window.location.reload();
      });
    }
    if (saveEmail) {
      saveEmail.addEventListener("click", async () => {
        try {
          const data = await apiPost("/auth/email", {
            email: (byId("auth-profile-email") || {}).value || "",
          });
          showAuthState(data.user);
          if (window.toast) window.toast("Email saved");
          const alertData = await apiGet("/alerts");
          renderAlerts(alertData.alerts, alertData.user);
        } catch (e) {
          if (window.toast) window.toast(e.message);
        }
      });
    }
    const deleteAccount = byId("auth-delete-account");
    if (deleteAccount) {
      deleteAccount.addEventListener("click", async () => {
        const password = (byId("auth-delete-password") || {}).value || "";
        const confirmWord = (byId("auth-delete-confirm") || {}).value || "";
        const msg = byId("auth-delete-message");
        if (String(confirmWord).trim().toUpperCase() !== "DELETE") {
          if (msg) msg.textContent = "Type DELETE to confirm.";
          if (window.toast) window.toast("Type DELETE to confirm account deletion");
          return;
        }
        const ok = window.confirm(
          "Delete this account permanently?\n\nYour login, ledgers, receipts and website subscription will be removed. This cannot be undone."
        );
        if (!ok) return;
        if (msg) msg.textContent = "Deleting account…";
        try {
          await apiPost("/auth/account/delete", { password, confirm: confirmWord });
          resetReviewShown();
          setSelectedHubApp("");
          window.location.reload();
        } catch (e) {
          if (msg) msg.textContent = e.message || "Could not delete account.";
          if (window.toast) window.toast(e.message || "Could not delete account");
        }
      });
    }
    if (changePassword) {
      changePassword.addEventListener("click", async () => {
        try {
          const data = await apiPost("/auth/change-password", {
            currentPassword: (byId("auth-current-password") || {}).value || "",
            newPassword: (byId("auth-new-password") || {}).value || "",
          });
          showAuthState(data.user);
          if (byId("auth-current-password")) byId("auth-current-password").value = "";
          if (byId("auth-new-password")) byId("auth-new-password").value = "";
          if (window.toast) window.toast("Password updated");
          const alertData = await apiGet("/alerts");
          renderAlerts(alertData.alerts, alertData.user);
        } catch (e) {
          if (window.toast) window.toast(e.message);
        }
      });
    }
    if (savePresets) {
      savePresets.addEventListener("click", async () => {
        const presets = {
          defaultWorkUsePercent: Number((byId("preset-workuse") || {}).value) || undefined,
          defaultCategory: (byId("preset-category") || {}).value || undefined,
        };
        try {
          const data = await apiPost("/auth/presets", presets);
          if (data && data.user) {
            window.__haulageUser = data.user;
            showAuthState(data.user);
          } else if (window.__haulageUser) {
            window.__haulageUser.presets = {
              ...(window.__haulageUser.presets || {}),
              ...presets,
            };
            applyProfilePresetsToExpenseForms({ forceWorkUse: true });
          }
          if (window.toast) window.toast("Presets saved — applied to expense forms");
        } catch (e) {
          if (window.toast) window.toast(e.message);
        }
      });
    }

    // After app.js clears manual/expense forms (work-use → 100, category empty), re-apply presets.
    const reapplyPresetsSoon = () => {
      setTimeout(() => applyProfilePresetsToExpenseForms({ forceWorkUse: true }), 0);
    };
    byId("manual-receipt-form")?.addEventListener("submit", reapplyPresetsSoon);
    // Scan confirm "Edit details" injects #scan-confirm-work — watch scan-result for it.
    const scanBox = byId("scan-result");
    if (scanBox && !scanBox.__presetMo) {
      scanBox.__presetMo = new MutationObserver(() => {
        if (byId("scan-confirm-work") || byId("scan-confirm-category")) {
          applyProfilePresetsToExpenseForms({ forceWorkUse: false });
        }
      });
      scanBox.__presetMo.observe(scanBox, { childList: true, subtree: true });
    }

    const adminRefresh = byId("admin-refresh");
    if (adminRefresh) {
      adminRefresh.addEventListener("click", () => {
        void loadAdminUsers();
      });
    }

    const supportRefresh = byId("admin-support-refresh");
    if (supportRefresh && !supportRefresh.dataset.wired) {
      supportRefresh.dataset.wired = "1";
      supportRefresh.addEventListener("click", () => {
        void loadAdminSupportInbox();
      });
    }

    const backupNow = byId("admin-backup-now");
    if (backupNow && !backupNow.dataset.wired) {
      backupNow.dataset.wired = "1";
      backupNow.addEventListener("click", () => {
        void runAdminBackupNow();
      });
    }
    startAdminBackupPoll();

    const createForm = byId("admin-create-user-form");
    if (createForm) {
      createForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const username = (byId("admin-new-username") || {}).value || "";
        const password = (byId("admin-new-password") || {}).value || "";
        const email = (byId("admin-new-email") || {}).value || "";
        setAdminCreateMessage("Creating profile…");
        try {
          const data = await apiPost("/admin/users", { username, password, email });
          setAdminCreateMessage(
            `Created ${data.user.username}. Share the username and temporary password so they can log in and change it if needed.`
          );
          createForm.reset();
          if (window.toast) window.toast(`Created profile ${data.user.username}`);
          await loadAdminUsers();
        } catch (err) {
          setAdminCreateMessage(err.message, true);
        }
      });
    }
  }

  function wirePdfDownload() {
    const btn = byId("download-report-pdf");
    if (!btn || btn.dataset.wired) return;
    btn.dataset.wired = "1";
    btn.addEventListener("click", async (e) => {
      if (cachedEntitlements && !cachedEntitlements.isPro) {
        e.preventDefault();
        promptPaidFeature({
          error: `PDF export is included with Pro (${fallbackMonthlyPrice()} or ${fallbackYearlyPrice()}).`,
          code: "PRO_REQUIRED",
          entitlements: cachedEntitlements,
        });
        return;
      }
      const fySel = byId("fy-select");
      const fy = fySel && fySel.value ? fySel.value : "";
      const pdfRoot = document.body.classList.contains("gotax-suite")
        ? `${window.location.origin}/api/suite`
        : API;
      const url = `${pdfRoot}/report.pdf${fy ? `?financialYear=${encodeURIComponent(fy)}` : ""}`;
      if (window.toast) window.toast("Preparing EOFY PDF…");
      try {
        const res = await fetch(url, { credentials: "same-origin" });
        if (res.status === 402) {
          const data = await res.json().catch(() => ({}));
          promptUpgrade(data);
          return;
        }
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          if (window.toast) window.toast(data.error || "PDF download failed");
          return;
        }
        const blob = await res.blob();
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        const suitePdf = document.body.classList.contains("gotax-suite");
        a.download = `${suitePdf ? "suite" : "haulage"}-eofy-${fy || "report"}.pdf`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(a.href);
      } catch (err) {
        if (window.toast) window.toast(err.message || "PDF download failed");
      }
    });
  }

  // "Review needed" is shown once per login session (not re-shown as the user
  // updates their expense/income uploads). The flag lives in sessionStorage and
  // is reset on any auth change so the next login shows it again once.
  const REVIEW_FLAG = "enh-review-shown";
  function reviewAlreadyShown() {
    try {
      return sessionStorage.getItem(REVIEW_FLAG) === "1";
    } catch {
      return false;
    }
  }
  function markReviewShown() {
    try {
      sessionStorage.setItem(REVIEW_FLAG, "1");
    } catch {
      /* ignore */
    }
  }
  function resetReviewShown() {
    try {
      sessionStorage.removeItem(REVIEW_FLAG);
    } catch {
      /* ignore */
    }
  }

  async function start() {
    wire();
    wireTitleScreen();
    wireBilling();
    wireEofyProPlusTools();
    wirePdfDownload();
    watchBrowseViews();
    handleBillingReturnQuery();
    void refreshTrialHints();
    try {
      const me = await apiGet("/auth/me");
      if (me.user && me.user.username) {
        showAuthState(me.user);
        if (me.entitlements) {
          cachedEntitlements = me.entitlements;
          applyProExportGates(me.entitlements);
        }
        // GoTaxation Hub: signed-in users open Taxation Hub.
        // ?app=taxationhub (GoTaxation Hub marketing site) still lands here.
        const preferred = preferredHubAppFromUrl();
        if (preferred) setSelectedHubApp(preferred);
        else getSelectedHubApp();
        openTaxationHub(me.user);
        // Only fetch/show the review banner the first time this session — once on
        // opening Taxation Hub — so it does not keep reappearing as uploads change.
        if (!reviewAlreadyShown()) {
          const alertData = await apiGet("/alerts");
          renderAlerts(alertData.alerts, alertData.user);
          markReviewShown();
        }
        window.haulageRefreshAlerts = async function haulageRefreshAlerts() {
          try {
            const alertData = await apiGet("/alerts");
            renderAlerts(alertData.alerts, alertData.user);
          } catch {
            /* the banner can stay until the next login */
          }
        };
      } else {
        showDriverHubLogin();
        showAuthState(null);
        byId("title-auth-username")?.focus();
      }
    } catch {
      showDriverHubLogin();
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();

/*
 * Dashboard charts:
 *  1) Snapshot pie — Net income (income in hand) / Deductible expenses /
 *     Net taxable income minus expenses, with colour legend + live totals
 *     from /summary.
 *  2) Total Spend vs Net Income pie — blue income, red spend; centre % =
 *     spend as a share of net income. Also replaces the 4th stat card
 *     (“Est. tax…”) with the same percentage readout.
 *  3) Gross Income vs Income Tax — teal gross / rust PAYG from uploaded
 *     remittances (summary.payslipTaxVisual). Purely visual; does not feed
 *     tax maths. Disclaimer under the chart points drivers to Net Income.
 * Charts sit side-by-side and scale larger for visual impact.
 */
(function () {
  "use strict";

  let latest = null;

  const LABEL_NET_IN_HAND = "Net income (income in hand)";
  const LABEL_NET_TAXABLE_MINUS = "Net taxable income minus expenses";

  const origFetch = window.fetch;
  window.fetch = async function (...args) {
    const res = await origFetch.apply(this, args);
    try {
      const url = typeof args[0] === "string" ? args[0] : args[0] && args[0].url;
      if (url && /\/summary(\?|$)/.test(url)) {
        const data = await res.clone().json();
        if (data && data.income && data.expenses) {
          latest = data;
          renderAll({ force: true });
        }
      }
    } catch {
      /* non-fatal */
    }
    return res;
  };

  const fmt = (n) =>
    new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(n) || 0);

  const fmtPct = (n) => {
    const v = Number(n);
    if (!Number.isFinite(v)) return "—";
    return `${v.toFixed(v >= 10 || v === 0 ? 0 : 1)}%`;
  };

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function numbersFromSummary(s) {
    const grossIncome = Number(s.income && s.income.assessableTotal) || 0;
    const deductible = Number(s.expenses && s.expenses.deductibleTotal) || 0;
    const grossSpend = Number(s.expenses && s.expenses.grossTotal) || 0;
    const netTaxable = grossIncome - deductible;
    const netIncome = grossIncome;
    return { grossIncome, deductible, grossSpend, netTaxable, netIncome };
  }

  /** Build a conic-gradient from [{color, value}, ...] (skips non-positive). */
  function conicFromSlices(slices) {
    const positive = slices.filter((x) => Number(x.value) > 0);
    const sum = positive.reduce((a, x) => a + Number(x.value), 0);
    if (sum <= 0) return null;
    let cursor = 0;
    const stops = [];
    positive.forEach((x, i) => {
      const start = cursor;
      const end = i === positive.length - 1 ? 100 : cursor + (Number(x.value) / sum) * 100;
      cursor = end;
      stops.push(`${x.color} ${start}% ${end}%`);
    });
    return `conic-gradient(${stops.join(", ")})`;
  }

  function spendOfIncomePct(spend, income) {
    if (!(income > 0)) return null;
    return Math.round((spend / income) * 1000) / 10;
  }

  /**
   * app.js writes Gross Income / Net Taxable Income verbatim — rewrite the
   * visible labels without editing app.js.
   */
  function relabelIncomeStatCards() {
    const grid = document.getElementById("stat-grid");
    if (!grid) return;
    grid.querySelectorAll(".stat-card .label").forEach((el) => {
      const t = (el.textContent || "").trim();
      if (/^gross income$/i.test(t)) el.textContent = LABEL_NET_IN_HAND;
      else if (/^net taxable income$/i.test(t)) el.textContent = LABEL_NET_TAXABLE_MINUS;
    });
  }

  function renderSpendStatCard(nums) {
    const grid = document.getElementById("stat-grid");
    if (!grid) return;
    const cards = grid.querySelectorAll(".stat-card");
    // app.js writes 4 cards; replace the last (Est. tax) with spend-vs-income %.
    if (cards.length < 4) return;
    const pct = spendOfIncomePct(nums.grossSpend, nums.netIncome);
    const card = cards[3];
    card.className = "stat-card tax enh-spend-vs-income-stat";
    const emptyIncome = !(nums.netIncome > 0) && nums.grossSpend > 0;
    card.innerHTML = `
      <div class="label">Total Spend vs Net Income</div>
      <div class="value">${emptyIncome ? "No income yet" : pct == null ? "—" : fmtPct(pct)}</div>
      <div class="sub">${
        emptyIncome
          ? `Spend ${fmt(nums.grossSpend)} · add income to compare`
          : `Spend ${fmt(nums.grossSpend)} · Net income ${fmt(nums.netIncome)}`
      }</div>`;
    relabelIncomeStatCards();
    const taxableCard = [...cards].find((cardEl) =>
      /net taxable income minus expenses/i.test((cardEl.querySelector(".label") || {}).textContent || "")
    );
    if (taxableCard && !(nums.grossIncome > 0) && nums.deductible > 0) {
      const value = taxableCard.querySelector(".value");
      if (value) value.textContent = fmt(nums.netTaxable);
      const sub = taxableCard.querySelector(".sub");
      if (sub) sub.textContent = "No income recorded yet — expenses still count";
    }
  }

  function renderSnapshot(nums, host, extras) {
    if (!host) return;
    const slices = [
      { color: "var(--green)", value: nums.grossIncome, label: LABEL_NET_IN_HAND, cls: "enh-dot-green" },
      { color: "var(--accent)", value: nums.deductible, label: "Deductible expenses", cls: "enh-dot-accent" },
      { color: "var(--blue)", value: nums.netTaxable, label: LABEL_NET_TAXABLE_MINUS, cls: "enh-dot-blue" },
    ];
    const gradient = conicFromSlices(slices);
    const legend = slices
      .map(
        (s) =>
          `<li><span class="enh-dot ${s.cls}"></span><span class="enh-pie-legend-text">${esc(s.label)}</span> <strong>${fmt(s.value)}</strong></li>`
      )
      .join("");

    let chart;
    if (!gradient) {
      chart = `<div class="enh-snapshot enh-snapshot-empty">
          <div class="enh-pie-wrap enh-pie-lg"><div class="enh-pie enh-pie-empty"></div>
            <div class="enh-pie-center"><span class="enh-pie-net-label">Snapshot</span><span class="enh-pie-net">${fmt(0)}</span></div>
          </div>
          <div class="enh-pie-side">
            <ul class="enh-pie-legend">${legend}</ul>
            <p class="muted">Add income or expenses to fill the chart.</p>
          </div>
        </div>`;
    } else {
      chart = `<div class="enh-snapshot">
          <div class="enh-pie-wrap enh-pie-lg">
            <div class="enh-pie" style="background: ${gradient}"></div>
            <div class="enh-pie-center">
              <span class="enh-pie-net-label"><span class="enh-pie-net-label-line">After</span><span class="enh-pie-net-label-line">expenses</span></span>
              <span class="enh-pie-net">${fmt(nums.netTaxable)}</span>
            </div>
          </div>
          <div class="enh-pie-side">
            <ul class="enh-pie-legend">${legend}</ul>
          </div>
        </div>`;
    }

    host.innerHTML = `${chart}${extras.msg ? `<p class="muted">${esc(extras.msg)}</p>` : ""}${extras.warn || ""}`;
  }

  function renderSpendIncome(nums, host) {
    if (!host) return;
    const income = nums.netIncome;
    const spend = nums.grossSpend;
    const pct = spendOfIncomePct(spend, income);
    const slices = [
      { color: "var(--blue)", value: income, label: "Net income", cls: "enh-dot-blue" },
      { color: "var(--red)", value: spend, label: "Total spend", cls: "enh-dot-red" },
    ];
    const gradient = conicFromSlices(slices);
    const legend = slices
      .map(
        (s) =>
          `<li><span class="enh-dot ${s.cls}"></span><span class="enh-pie-legend-text">${esc(s.label)}</span> <strong>${fmt(s.value)}</strong></li>`
      )
      .join("");

    let chart;
    if (!gradient) {
      chart = `<div class="enh-snapshot enh-snapshot-empty">
          <div class="enh-pie-wrap enh-pie-lg"><div class="enh-pie enh-pie-empty"></div>
            <div class="enh-pie-center"><span class="enh-pie-net-label">Spend / income</span><span class="enh-pie-net">—</span></div>
          </div>
          <div class="enh-pie-side">
            <ul class="enh-pie-legend">${legend}</ul>
            <p class="muted">${
              spend > 0 && !(income > 0)
                ? `Spend ${fmt(spend)} with no income recorded yet.`
                : "Log income and spending to compare."
            }</p>
          </div>
        </div>`;
    } else {
      chart = `<div class="enh-snapshot">
          <div class="enh-pie-wrap enh-pie-lg">
            <div class="enh-pie" style="background: ${gradient}"></div>
            <div class="enh-pie-center">
              <span class="enh-pie-net-label">Spend of income</span>
              <span class="enh-pie-net ${pct != null && pct > 100 ? "neg" : "pos"}">${pct == null ? "—" : fmtPct(pct)}</span>
            </div>
          </div>
          <div class="enh-pie-side">
            <ul class="enh-pie-legend">
              ${legend}
              <li class="enh-pie-net-row">Total Spend vs Net Income <strong>${pct == null ? "—" : fmtPct(pct)}</strong></li>
            </ul>
          </div>
        </div>`;
    }
    host.innerHTML = chart;
  }

  /** Teal gross / rust PAYG — distinct from Snapshot + Spend pies. */
  const GROSS_TAX_COLORS = {
    gross: "#0d9488",
    tax: "#c2410c",
  };

  function payslipVisualFromSummary(summary) {
    const v = (summary && summary.payslipTaxVisual) || {};
    const gross = Number(v.grossIncome) || 0;
    const tax = Number(v.incomeTax) || 0;
    const pct =
      v.taxOfGrossPct != null && Number.isFinite(Number(v.taxOfGrossPct))
        ? Number(v.taxOfGrossPct)
        : gross > 0
          ? Math.round((tax / gross) * 1000) / 10
          : null;
    return { gross, tax, pct };
  }

  function renderGrossTax(summary, host) {
    if (!host) return;
    const { gross, tax, pct } = payslipVisualFromSummary(summary);
    const slices = [
      { color: GROSS_TAX_COLORS.gross, value: gross, label: "Gross income", cls: "enh-dot-gross" },
      { color: GROSS_TAX_COLORS.tax, value: tax, label: "Income tax", cls: "enh-dot-tax" },
    ];
    const gradient = conicFromSlices(slices);
    const legend = slices
      .map(
        (s) =>
          `<li><span class="enh-dot ${s.cls}"></span><span class="enh-pie-legend-text">${esc(s.label)}</span> <strong>${fmt(s.value)}</strong></li>`
      )
      .join("");

    let chart;
    if (!gradient) {
      chart = `<div class="enh-snapshot enh-snapshot-empty">
          <div class="enh-pie-wrap enh-pie-lg"><div class="enh-pie enh-pie-empty"></div>
            <div class="enh-pie-center"><span class="enh-pie-net-label">Gross / tax</span><span class="enh-pie-net">—</span></div>
          </div>
          <div class="enh-pie-side">
            <ul class="enh-pie-legend">${legend}</ul>
            <p class="muted">Upload a remittance or payslip to compare gross pay and tax withheld.</p>
          </div>
        </div>`;
    } else {
      chart = `<div class="enh-snapshot">
          <div class="enh-pie-wrap enh-pie-lg">
            <div class="enh-pie" style="background: ${gradient}"></div>
            <div class="enh-pie-center">
              <span class="enh-pie-net-label">Tax of gross</span>
              <span class="enh-pie-net">${pct == null ? "—" : fmtPct(pct)}</span>
            </div>
          </div>
          <div class="enh-pie-side">
            <ul class="enh-pie-legend">
              ${legend}
              <li class="enh-pie-net-row">Income tax of gross <strong>${pct == null ? "—" : fmtPct(pct)}</strong></li>
            </ul>
          </div>
        </div>`;
    }
    host.innerHTML = `${chart}<p class="muted enh-gross-tax-note">Always refer to Net Income when factoring financial decisions.</p>`;
  }

  function extractSnapshotExtras(host) {
    const msg = (host.querySelector("p.muted") && host.querySelector("p.muted").textContent) || "";
    const warnList = host.querySelector(".warning-list");
    let warn = "";
    if (warnList) {
      const kept = [...warnList.querySelectorAll("li")].filter(
        (li) => !/unknown\s+expense\s+categor/i.test(li.textContent || "")
      );
      if (kept.length) {
        warn = `<ul class="warning-list">${kept.map((li) => li.outerHTML).join("")}</ul>`;
      }
    }
    return { msg, warn };
  }

  function renderAll(opts) {
    if (!latest) return;
    const force = Boolean(opts && opts.force);
    const nums = numbersFromSummary(latest);
    renderSpendStatCard(nums);
    relabelIncomeStatCards();

    const snapHost = document.getElementById("snapshot-content");
    const spendHost = document.getElementById("spend-income-chart");
    const grossTaxHost = document.getElementById("gross-tax-chart");
    if (snapHost && (force || !snapHost.querySelector(".enh-snapshot"))) {
      renderSnapshot(nums, snapHost, extractSnapshotExtras(snapHost));
    }
    if (spendHost && (force || !spendHost.querySelector(".enh-snapshot"))) {
      renderSpendIncome(nums, spendHost);
    }
    if (grossTaxHost && (force || !grossTaxHost.querySelector(".enh-snapshot"))) {
      renderGrossTax(latest, grossTaxHost);
    }
  }

  const observer = new MutationObserver(() => {
    relabelIncomeStatCards();
    if (!latest) return;
    const snapHost = document.getElementById("snapshot-content");
    const grid = document.getElementById("stat-grid");
    const needsSnap = snapHost && !snapHost.querySelector(".enh-snapshot");
    const needsStat =
      grid &&
      grid.querySelectorAll(".stat-card").length >= 4 &&
      !grid.querySelector(".enh-spend-vs-income-stat");
    const needsSpend =
      document.getElementById("spend-income-chart") &&
      !document.getElementById("spend-income-chart").querySelector(".enh-snapshot");
    const needsGrossTax =
      document.getElementById("gross-tax-chart") &&
      !document.getElementById("gross-tax-chart").querySelector(".enh-snapshot");
    if (needsSnap || needsStat || needsSpend || needsGrossTax) renderAll();
  });

  function start() {
    const snapHost = document.getElementById("snapshot-content");
    const grid = document.getElementById("stat-grid");
    const spendHost = document.getElementById("spend-income-chart");
    const grossTaxHost = document.getElementById("gross-tax-chart");
    if (snapHost) observer.observe(snapHost, { childList: true });
    if (grid) observer.observe(grid, { childList: true });
    if (spendHost) observer.observe(spendHost, { childList: true });
    if (grossTaxHost) observer.observe(grossTaxHost, { childList: true });
    renderAll({ force: true });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();

/* --- PDF gallery thumbs: first page instead of a blank PDF tile ---------- */
(function () {
  "use strict";

  function patchCardHtml() {
    const orig = window.receiptGalleryCardHtml;
    if (typeof orig !== "function" || orig.__haulagePdfThumb) return;
    function patched(r, title) {
      const html = orig.call(this, r, title);
      const pdf =
        typeof window.isReceiptPdf === "function"
          ? window.isReceiptPdf(r)
          : /pdf/i.test((r && (r.mimeType || r.filename || r.imagePath)) || "");
      if (!pdf || !r || !r.id) return html;
      return String(html).replace(
        /<span class="receipt-pdf-icon">PDF<\/span>/,
        `<img data-receipt-thumb="${r.id}" alt="" loading="lazy" class="receipt-pdf-thumb" />`
      );
    }
    patched.__haulagePdfThumb = true;
    window.receiptGalleryCardHtml = patched;
  }

  function restorePdfIcon(imgEl) {
    if (!imgEl || !imgEl.parentNode) return;
    const thumb = imgEl.closest(".receipt-card-thumb");
    const icon = document.createElement("span");
    icon.className = "receipt-pdf-icon";
    icon.textContent = "PDF";
    imgEl.replaceWith(icon);
    if (thumb) thumb.classList.add("is-pdf");
  }

  function markMissingReceiptCard(imgEl) {
    const card = imgEl && imgEl.closest ? imgEl.closest(".receipt-card") : null;
    if (!card) return;
    card.classList.add("is-file-missing");
    const thumb = imgEl.closest(".receipt-card-thumb");
    if (thumb && !thumb.querySelector(".receipt-file-missing")) {
      const note = document.createElement("p");
      note.className = "receipt-file-missing";
      note.textContent = "Photo file missing — re-upload this document";
      thumb.appendChild(note);
    }
  }

  function patchLoadReceiptThumbnail() {
    const origFetch = window.fetchReceiptImageDataUrl;
    if (typeof origFetch === "function" && !origFetch.__suiteThumbFallback) {
      async function wrappedFetch(receiptId) {
        const dataUrl = await origFetch.call(this, receiptId);
        if (!dataUrl || dataUrl === "null") {
          const err = new Error("Could not load thumbnail");
          err.kind = "empty";
          throw err;
        }
        return dataUrl;
      }
      wrappedFetch.__suiteThumbFallback = true;
      window.fetchReceiptImageDataUrl = wrappedFetch;
    }
    const orig = window.loadReceiptThumbnail;
    if (typeof orig !== "function" || orig.__suiteThumbFallback) return;
    async function wrapped(receiptId, imgEl) {
      if (!imgEl) return;
      try {
        await orig.call(this, receiptId, imgEl);
        if (imgEl.getAttribute("src") && imgEl.getAttribute("src") !== "null") return;
      } catch {
        /* fall through to file / PDF tile */
      }
      const receipt = typeof window.findReceipt === "function" ? window.findReceipt(receiptId) : null;
      const pdf =
        receipt && typeof window.isReceiptPdf === "function" ? window.isReceiptPdf(receipt) : false;
      try {
        const href =
          typeof window.receiptFileUrl === "function"
            ? window.receiptFileUrl(receiptId, true)
            : `${window.location.origin}/api/haulage/receipts/${encodeURIComponent(receiptId)}/file?download=1`;
        const res = await fetch(href, { credentials: "same-origin" });
        if (res.ok) {
          const blob = await res.blob();
          if (/^image\//i.test(blob.type)) {
            imgEl.src = URL.createObjectURL(blob);
            imgEl.alt = "";
            return;
          }
          if (pdf || /pdf/i.test(blob.type || "")) {
            restorePdfIcon(imgEl);
            return;
          }
        }
        const data = await res.json().catch(() => ({}));
        imgEl.alt = data.missingFile
          ? "Photo file missing — re-upload this document"
          : "Could not load thumbnail";
        if (data.missingFile) markMissingReceiptCard(imgEl);
      } catch {
        if (pdf) restorePdfIcon(imgEl);
        else imgEl.alt = "Could not load thumbnail";
      }
    }
    wrapped.__suiteThumbFallback = true;
    window.loadReceiptThumbnail = wrapped;
  }

  function swapPdfIcons(root) {
    if (!root) return;
    root.querySelectorAll(".receipt-pdf-icon").forEach((icon) => {
      const card = icon.closest("[data-receipt-card], [data-receipt-id]");
      const id = card && (card.dataset.receiptCard || card.dataset.receiptId);
      if (!id) return;
      const img = document.createElement("img");
      img.setAttribute("data-receipt-thumb", id);
      img.className = "receipt-pdf-thumb";
      img.alt = "";
      img.loading = "lazy";
      icon.replaceWith(img);
      if (typeof window.loadReceiptThumbnail === "function") {
        void window.loadReceiptThumbnail(id, img);
      }
    });
  }

  function start() {
    patchCardHtml();
    patchLoadReceiptThumbnail();
    setTimeout(patchCardHtml, 0);
    setTimeout(patchLoadReceiptThumbnail, 0);
    setTimeout(patchCardHtml, 500);
    setTimeout(patchLoadReceiptThumbnail, 500);
    ["receipt-gallery", "income-gallery", "car-receipt-gallery"].forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      const mo = new MutationObserver(() => swapPdfIcons(el));
      mo.observe(el, { childList: true, subtree: true });
      swapPdfIcons(el);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();

/* --- Receipt gallery: show labeled filename (DD.MM.YY AUD$…) ------------- */
(function () {
  "use strict";
  /* global state */

  const LABEL_RE = /^\d{2}\.\d{2}\.\d{2}\s+AUD\$/;

  function findReceipt(id) {
    try {
      const receipts = state && state.records && state.records.receipts ? state.records.receipts : [];
      return receipts.find((r) => r.id === id);
    } catch {
      return null;
    }
  }

  function labelGalleryCards() {
    const gallery = document.getElementById("receipt-gallery");
    if (!gallery) return;
    gallery.querySelectorAll(".receipt-card[data-receipt-card], .receipt-card[data-receipt-id]").forEach((card) => {
      if (card.dataset.enhLabeled === "1") return;
      const receiptId = card.dataset.receiptCard || card.dataset.receiptId;
      const receipt = findReceipt(receiptId);
      if (!receipt || !receipt.filename) return;
      const name = String(receipt.filename);
      if (!LABEL_RE.test(name) && name === "manual-entry") return;
      const strong = card.querySelector(".receipt-card-meta strong");
      if (strong) {
        strong.textContent = name.replace(/\.[a-z0-9]+$/i, "");
        strong.title = name;
      }
      const openBtn = card.querySelector(".receipt-card-open") || card;
      openBtn.setAttribute("aria-label", `View ${name}`);
      card.dataset.enhLabeled = "1";
    });
  }

  function start() {
    const gallery = document.getElementById("receipt-gallery");
    if (!gallery) return;
    const mo = new MutationObserver(() => labelGalleryCards());
    mo.observe(gallery, { childList: true, subtree: true });
    labelGalleryCards();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();

/* --- Shared Mon–Sun week helpers (expense ledger + galleries + Monday roll) */
(function () {
  "use strict";

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function toIsoLocal(dt) {
    return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
  }

  function weekStartMonday(dateStr) {
    const m = String(dateStr || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return null;
    const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (Number.isNaN(dt.getTime())) return null;
    const day = dt.getDay();
    const diff = day === 0 ? -6 : 1 - day;
    dt.setDate(dt.getDate() + diff);
    return toIsoLocal(dt);
  }

  function weekEndSunday(startIso) {
    const m = String(startIso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    dt.setDate(dt.getDate() + 6);
    return toIsoLocal(dt);
  }

  function weekLabel(startIso, endIso) {
    const a = String(startIso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const b = String(endIso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!a || !b) return startIso || "";
    const left = `${a[3]}/${a[2]}`;
    const right = `${b[3]}/${b[2]}`;
    if (a[1] !== b[1]) return `${left}/${a[1].slice(-2)} – ${right}/${b[1].slice(-2)}`;
    return `${left} – ${right}`;
  }

  function currentWeekStart(now = new Date()) {
    return weekStartMonday(toIsoLocal(now));
  }

  const STARTED_KEY = "haulage-started-weeks";
  const ACTIVE_KEY = "haulage-active-week-start";

  function listStartedWeeks() {
    try {
      const raw = JSON.parse(localStorage.getItem(STARTED_KEY) || "[]");
      return Array.isArray(raw) ? raw.filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s)) : [];
    } catch {
      return [];
    }
  }

  /** Persist a week slot the driver can open even before any receipt is saved. */
  function registerStartedWeek(startIso) {
    if (!startIso || !/^\d{4}-\d{2}-\d{2}$/.test(startIso)) return;
    const list = [...new Set([...listStartedWeeks(), startIso])].sort();
    try {
      localStorage.setItem(STARTED_KEY, JSON.stringify(list));
    } catch {
      /* ignore */
    }
  }

  function getActiveWeekStart() {
    try {
      return localStorage.getItem(ACTIVE_KEY);
    } catch {
      return null;
    }
  }

  function setActiveWeekStart(startIso) {
    if (!startIso || !/^\d{4}-\d{2}-\d{2}$/.test(startIso)) return;
    try {
      localStorage.setItem(ACTIVE_KEY, startIso);
    } catch {
      /* ignore */
    }
  }

  function fyForDate(dateStr) {
    const m = String(dateStr || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return null;
    const year = Number(m[1]);
    const month = Number(m[2]) - 1;
    const startYear = month >= 6 ? year : year - 1;
    return `${startYear}-${String(startYear + 1).slice(-2)}`;
  }

  function addDaysIso(iso, days) {
    const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    dt.setDate(dt.getDate() + days);
    return toIsoLocal(dt);
  }

  /** Every Mon–Sun slot that has already started in this FY (empty weeks included). */
  function weeksElapsedInFinancialYear(fy, now = new Date()) {
    const shared = globalThis.HaulageWeekSlots;
    if (shared && typeof shared.weeksElapsedInFinancialYear === "function") {
      return shared.weeksElapsedInFinancialYear(fy, now);
    }
    const startYear = Number(String(fy || "").slice(0, 4));
    if (!Number.isFinite(startYear) || startYear < 2000) return [];
    const fyStart = `${startYear}-07-01`;
    const fyEnd = `${startYear + 1}-06-30`;
    const todayDt = now instanceof Date ? now : new Date(now);
    if (Number.isNaN(todayDt.getTime())) return [];
    const today = toIsoLocal(todayDt);
    const currentStart = weekStartMonday(today);
    const first = weekStartMonday(fyStart);
    const lastOfFy = weekStartMonday(fyEnd);
    if (!first || !lastOfFy) return [];
    if (today < fyStart) {
      const overlaps =
        currentStart &&
        (fyForDate(currentStart) === fy || fyForDate(weekEndSunday(currentStart)) === fy);
      return overlaps ? [{ start: currentStart, end: weekEndSunday(currentStart) }] : [];
    }
    const last = today > fyEnd ? lastOfFy : currentStart;
    const out = [];
    let cursor = first;
    while (cursor && last && cursor <= last) {
      out.push({ start: cursor, end: weekEndSunday(cursor) });
      cursor = addDaysIso(cursor, 7);
    }
    return out;
  }

  globalThis.HaulageWeeks = {
    pad2,
    toIsoLocal,
    weekStartMonday,
    weekEndSunday,
    weekLabel,
    currentWeekStart,
    listStartedWeeks,
    registerStartedWeek,
    getActiveWeekStart,
    setActiveWeekStart,
    fyForDate,
    addDaysIso,
    weeksElapsedInFinancialYear,
    ACTIVE_KEY,
    STARTED_KEY,
  };
})();

/* --- Per-financial-year (+ week) selector on the document photo galleries -
 * Segments "Expense receipt photos" and "Income document photos" by Australian
 * financial year. Expense receipts also get a Mon–Sun week dropdown
 * (e.g. 27/07 – 02/08) beside the FY picker so large galleries stay scannable.
 */
(function () {
  "use strict";
  /* global getReceiptsWithImages, receiptSummary, formatFinancialYearLabel, getCurrentFinancialYear, HaulageWeeks */

  // Keep in sync with lib/expense-menu.js CAR_CLAIM_CATEGORY_IDS.
  const CAR_CLAIM_IDS = new Set([
    "vehicle_car",
    "fuel",
    "repairs_maintenance",
    "tyres",
    "registration_insurance",
    "parking_tolls",
  ]);

  const GALLERIES = [
    {
      containerId: "receipt-gallery",
      purpose: "expense",
      key: "expense",
      weekFilter: true,
      categoryScope: "general",
    },
    {
      containerId: "car-receipt-gallery",
      purpose: "expense",
      key: "car-expense",
      weekFilter: true,
      categoryScope: "car",
    },
    { containerId: "income-gallery", purpose: "income", key: "income", weekFilter: false },
  ];

  // Remembers each gallery's chosen FY ("all" or e.g. "2025-26"); null = not set.
  const chosenFy = { expense: null, "car-expense": null, income: null };
  const chosenWeek = { expense: null, "car-expense": null, income: null };

  const {
    toIsoLocal,
    weekStartMonday,
    weekEndSunday,
    weekLabel,
    listStartedWeeks,
    registerStartedWeek,
    weeksElapsedInFinancialYear,
  } = HaulageWeeks;

  function weekStorageKey(key) {
    return `haulage-gallery-week-${key}`;
  }

  function getStoredWeek(key) {
    try {
      // null = never chosen (default to All weeks so older photos stay visible).
      return localStorage.getItem(weekStorageKey(key));
    } catch {
      return null;
    }
  }

  function setStoredWeek(key, value) {
    try {
      if (!value) localStorage.removeItem(weekStorageKey(key));
      else localStorage.setItem(weekStorageKey(key), value);
    } catch {
      /* ignore */
    }
  }

  /** Australian FY for a date (1 Jul – 30 Jun), mirroring the server. */
  function fyForDate(dateStr) {
    const raw = String(dateStr || "").trim();
    const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
    let year;
    let month; // 0-based
    if (m) {
      year = Number(m[1]);
      month = Number(m[2]) - 1;
    } else {
      const d = new Date(dateStr);
      if (Number.isNaN(d.getTime())) return null;
      year = d.getFullYear();
      month = d.getMonth();
    }
    const startYear = month >= 6 ? year : year - 1;
    return `${startYear}-${String(startYear + 1).slice(-2)}`;
  }

  function findReceipt(id) {
    try {
      return (state.records.receipts || []).find((r) => r.id === id) || null;
    } catch {
      return null;
    }
  }

  /** Document date of a receipt, using the same date app.js shows on the card. */
  function receiptDate(receipt) {
    if (!receipt) return null;
    let date = null;
    try {
      if (typeof receiptSummary === "function") date = receiptSummary(receipt).date;
    } catch {
      date = null;
    }
    if (!date) date = (receipt.ocrResult && receipt.ocrResult.date) || receipt.createdAt || null;
    const m = String(date || "").match(/^(\d{4}-\d{2}-\d{2})/);
    return m ? m[1] : null;
  }

  /** FY of a receipt, using the same date app.js shows on the card. */
  function receiptFy(receipt) {
    return fyForDate(receiptDate(receipt));
  }

  function fyLabel(fy) {
    try {
      if (typeof formatFinancialYearLabel === "function") return formatFinancialYearLabel(fy);
    } catch {
      /* fall through */
    }
    return `FY ${fy}`;
  }

  function linkedExpenseCategory(receipt) {
    if (!receipt) return null;
    try {
      const expenses = (state.records && state.records.expenses) || [];
      const hit =
        expenses.find((e) => e.id && e.id === receipt.linkedExpenseId) ||
        expenses.find((e) => e.receiptId && e.receiptId === receipt.id);
      return hit && hit.category ? hit.category : null;
    } catch {
      return null;
    }
  }

  function receiptMatchesCategoryScope(receipt, scope) {
    if (!scope || scope === "all") return true;
    const cat = linkedExpenseCategory(receipt);
    const isCar = Boolean(cat && CAR_CLAIM_IDS.has(cat));
    // Receipts with no linked expense stay on the general gallery.
    if (scope === "car") return isCar;
    // General Expenses shows every saved receipt, including fuel and car claims.
    if (scope === "general") return true;
    return true;
  }

  /** Options: "All", then FYs in the 6-past/3-future window in this gallery. */
  function optionsHtml(purpose, selected, categoryScope) {
    const set = new Set();
    let list = [];
    try {
      if (typeof getReceiptsWithImages === "function") list = getReceiptsWithImages(purpose) || [];
    } catch {
      list = [];
    }

    // Same window as the top-bar FY picker (lib/fy-window.js / override below).
    let allowed = null;
    try {
      const top = document.getElementById("fy-select");
      if (top && top.options && top.options.length) {
        allowed = new Set(
          [...top.options].map((o) => o.value).filter((v) => v && v !== "all")
        );
      }
    } catch {
      allowed = null;
    }

    for (const r of list) {
      if (!receiptMatchesCategoryScope(r, categoryScope)) continue;
      const fy = receiptFy(r);
      if (!fy) continue;
      if (allowed && !allowed.has(fy)) continue;
      set.add(fy);
    }
    try {
      if (typeof getCurrentFinancialYear === "function") {
        const cur = getCurrentFinancialYear();
        if (!allowed || allowed.has(cur)) set.add(cur);
      }
    } catch {
      /* ignore */
    }
    if (state && state.financialYear) {
      if (!allowed || allowed.has(state.financialYear)) set.add(state.financialYear);
    }
    if (selected && selected !== "all") set.add(selected);

    const years = [...set].sort(
      (a, b) => Number(b.split("-")[0]) - Number(a.split("-")[0])
    );
    return [`<option value="all">All financial years</option>`]
      .concat(years.map((y) => `<option value="${y}">${fyLabel(y)}</option>`))
      .join("");
  }

  function ensureSelector(cfg) {
    const container = document.getElementById(cfg.containerId);
    if (!container) return null;
    const panel = container.closest(".panel");
    const header = panel && panel.querySelector(".panel-header");
    if (!header) return null;

    let actions = header.querySelector(".gallery-header-actions");
    if (!actions) {
      actions = document.createElement("div");
      actions.className = "ledger-header-actions gallery-header-actions";
      header.appendChild(actions);
    }

    // Move any legacy FY picker that was appended directly on the header.
    header.querySelectorAll(":scope > .gallery-fy-picker").forEach((el) => {
      actions.appendChild(el);
    });

    let picker = actions.querySelector(".gallery-fy-picker");
    if (!picker) {
      picker = document.createElement("div");
      picker.className = "fy-picker gallery-fy-picker";
      picker.innerHTML =
        `<label for="gallery-fy-${cfg.key}">Financial year</label>` +
        `<select id="gallery-fy-${cfg.key}" class="gallery-fy-select" aria-label="Filter document photos by financial year"></select>`;
      actions.appendChild(picker);
      const select = picker.querySelector("select");
      select.addEventListener("change", () => {
        chosenFy[cfg.key] = select.value;
        // Changing FY resets week to the current week in that year (or all).
        if (cfg.weekFilter) {
          chosenWeek[cfg.key] = null;
          setStoredWeek(cfg.key, null);
        }
        applyFilter(cfg);
      });
    }

    if (cfg.weekFilter && !actions.querySelector(".gallery-week-picker")) {
      const weekPicker = document.createElement("div");
      weekPicker.className = "fy-picker gallery-fy-picker gallery-week-picker";
      weekPicker.innerHTML =
        `<label for="gallery-week-${cfg.key}">Week</label>` +
        `<select id="gallery-week-${cfg.key}" class="gallery-week-select" aria-label="Filter expense receipts by week"></select>`;
      actions.appendChild(weekPicker);
      weekPicker.querySelector("select").addEventListener("change", (e) => {
        chosenWeek[cfg.key] = e.target.value;
        setStoredWeek(cfg.key, e.target.value);
        if (e.target.value && e.target.value !== "all") {
          registerStartedWeek(e.target.value);
        }
        applyFilter(cfg);
      });
    }

    if (!panel.querySelector(".gallery-fy-empty")) {
      const note = document.createElement("p");
      note.className = "muted gallery-fy-empty hidden";
      container.insertAdjacentElement("afterend", note);
    }
    // Drop leftover car-gallery filters that were cloned onto another panel.
    if (cfg.key !== "car-expense") {
      document.querySelectorAll("#gallery-fy-car-expense, #gallery-week-car-expense").forEach((el) => {
        const host = el.closest(".panel");
        const carHost = document.getElementById("car-receipt-gallery");
        const carPanel = carHost && carHost.closest(".panel");
        if (host && carPanel && host !== carPanel) {
          const picker = el.closest(".gallery-fy-picker, .gallery-week-picker");
          if (picker) picker.remove();
          else el.remove();
        }
      });
    }
    return {
      fySelect: picker.querySelector("select"),
      weekSelect: actions.querySelector(".gallery-week-select"),
    };
  }

  function collectExpenseWeeks(fy, categoryScope) {
    const map = new Map();
    const now = new Date();
    const slotFy = fy && fy !== "all" ? fy : fyForDate(toIsoLocal(now));
    if (slotFy && typeof weeksElapsedInFinancialYear === "function") {
      for (const w of weeksElapsedInFinancialYear(slotFy, now)) {
        if (w && w.start) map.set(w.start, w);
      }
    }
    let list = [];
    try {
      if (typeof getReceiptsWithImages === "function") list = getReceiptsWithImages("expense") || [];
    } catch {
      list = [];
    }
    for (const r of list) {
      if (!receiptMatchesCategoryScope(r, categoryScope)) continue;
      const date = receiptDate(r);
      if (!date || (fy && fy !== "all" && fyForDate(date) !== fy)) continue;
      const start = weekStartMonday(date);
      if (!start) continue;
      if (!map.has(start)) map.set(start, { start, end: weekEndSunday(start) });
    }
    // Weeks the app has opened for the driver (including empty new Mondays).
    for (const start of listStartedWeeks()) {
      if (fy && fy !== "all" && fyForDate(start) !== fy && fyForDate(weekEndSunday(start)) !== fy) {
        continue;
      }
      if (!map.has(start)) map.set(start, { start, end: weekEndSunday(start) });
    }
    // Always offer the current week when it falls in the selected FY.
    const today = toIsoLocal(new Date());
    const curStart = weekStartMonday(today);
    if (curStart && (!fy || fy === "all" || fyForDate(curStart) === fy || fyForDate(weekEndSunday(curStart)) === fy)) {
      if (!map.has(curStart)) map.set(curStart, { start: curStart, end: weekEndSunday(curStart) });
      registerStartedWeek(curStart);
    }
    return [...map.values()].sort((a, b) => b.start.localeCompare(a.start));
  }

  function syncGalleryWeekOptions(cfg, weekSelect, fy) {
    if (!weekSelect) return "all";
    const weeks = collectExpenseWeeks(fy, cfg.categoryScope);
    const stored = chosenWeek[cfg.key] != null ? chosenWeek[cfg.key] : getStoredWeek(cfg.key);
    const todayStart = weekStartMonday(toIsoLocal(new Date()));
    let chosen = stored;
    if (chosen == null) {
      // Default: All weeks. A current-week default hid older receipt photos.
      chosen = "all";
    }
    if (chosen !== "all" && !weeks.some((w) => w.start === chosen)) {
      chosen = weeks.some((w) => w.start === todayStart) ? todayStart : "all";
    }
    chosenWeek[cfg.key] = chosen;

    const opts = [`<option value="all">All weeks</option>`].concat(
      weeks.map((w) => {
        const label = weekLabel(w.start, w.end);
        const isCurrent = w.start === todayStart ? " (this week)" : "";
        return `<option value="${w.start}">${label}${isCurrent}</option>`;
      })
    );
    const html = opts.join("");
    if (weekSelect.innerHTML !== html) weekSelect.innerHTML = html;
    if (weekSelect.value !== chosen) weekSelect.value = chosen;
    return weekSelect.value || "all";
  }

  function applyFilter(cfg) {
    const container = document.getElementById(cfg.containerId);
    if (!container) return;
    const sels = ensureSelector(cfg);
    if (!sels || !sels.fySelect) return;
    const select = sels.fySelect;

    // Default to the top-of-screen FY once it is known; until then show all.
    if (chosenFy[cfg.key] == null && state && state.financialYear) {
      chosenFy[cfg.key] = state.financialYear;
    }
    const chosen = chosenFy[cfg.key] || "all";

    // Only rebuild options when they actually change, so an open dropdown is
    // not clobbered by the initial settle poll.
    const nextOptions = optionsHtml(cfg.purpose, chosen, cfg.categoryScope);
    if (select.innerHTML !== nextOptions) select.innerHTML = nextOptions;
    if (select.value !== chosen) select.value = chosen;
    if (select.value !== chosen) {
      select.value = "all";
      chosenFy[cfg.key] = "all";
    }
    const active = select.value;
    const week =
      cfg.weekFilter && sels.weekSelect
        ? syncGalleryWeekOptions(cfg, sels.weekSelect, active)
        : "all";

    const cards = container.querySelectorAll(
      ".receipt-card[data-receipt-card], .receipt-card[data-receipt-id]"
    );
    let total = 0;
    let shown = 0;
    cards.forEach((card) => {
      const id = card.dataset.receiptCard || card.dataset.receiptId;
      const receipt = findReceipt(id);
      if (!receiptMatchesCategoryScope(receipt, cfg.categoryScope)) {
        card.style.display = "none";
        return;
      }
      total += 1;
      const fy = receiptFy(receipt);
      let match = active === "all" || fy === active;
      if (match && week !== "all") {
        const date = receiptDate(receipt);
        match = Boolean(date) && weekStartMonday(date) === week;
      }
      card.style.display = match ? "" : "none";
      if (match) shown += 1;
    });

    const panel = container.closest(".panel");
    const note = panel && panel.querySelector(".gallery-fy-empty");
    if (note) {
      const kind =
        cfg.purpose === "income"
          ? "income documents"
          : cfg.categoryScope === "car"
            ? "car receipt photos"
            : "expense receipts";
      let where = active === "all" ? "any financial year" : `FY ${active.replace("-", "–")}`;
      if (week !== "all") {
        const end = weekEndSunday(week);
        where += `, week ${weekLabel(week, end)}`;
      }
      if (total > 0 && shown === 0) {
        note.textContent = `No ${kind} for ${where}. Switch the week or financial year above to see others.`;
        note.classList.remove("hidden");
      } else if (total > 0 && (week !== "all" || active !== "all")) {
        note.textContent = `Showing ${shown} of ${total} ${kind} for ${where}. Choose “All weeks” to see older photos.`;
        note.classList.remove("hidden");
      } else {
        note.classList.add("hidden");
      }
    }
  }

  /** Mirror car-linked receipt cards into the Car Expenses gallery. */
  function syncCarReceiptGallery() {
    const source = document.getElementById("receipt-gallery");
    const host = document.getElementById("car-receipt-gallery");
    if (!source || !host) return;
    const cards = [
      ...source.querySelectorAll(".receipt-card[data-receipt-card], .receipt-card[data-receipt-id]"),
    ].filter((card) => {
      const id = card.dataset.receiptCard || card.dataset.receiptId;
      return receiptMatchesCategoryScope(findReceipt(id), "car");
    });
    if (!cards.length) {
      if (!host.querySelector(".muted") || host.querySelector(".receipt-card")) {
        host.innerHTML = `<p class="muted">No car receipt photos yet — save a car claim with a linked receipt, or upload a receipt and categorise it as a car expense.</p>`;
      }
      return;
    }
    const html = cards.map((c) => c.outerHTML).join("");
    if (host.dataset.syncHtml === html) return;
    host.dataset.syncHtml = html;
    host.innerHTML = html;
    // Re-bind open/delete using the shared gallery binder when available.
    const binder = globalThis.bindReceiptViewer || globalThis.bindReceiptGallery;
    if (typeof binder === "function") {
      try {
        binder(host);
        return;
      } catch {
        /* fall through to manual bind */
      }
    }
    host.querySelectorAll("[data-del-receipt]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const base =
            typeof API !== "undefined" && API ? API : `${window.location.origin}/api/haulage`;
          await fetch(`${base}/receipts/${btn.dataset.delReceipt}`, {
            method: "DELETE",
            credentials: "same-origin",
          });
          if (typeof window.haulageDropReceipt === "function") {
            window.haulageDropReceipt(btn.dataset.delReceipt);
          }
          if (typeof renderReceiptGallery === "function") renderReceiptGallery();
          if (typeof renderIncomeGallery === "function") renderIncomeGallery();
          document.querySelectorAll(".gallery-week-select, .gallery-fy-select").forEach((el) => {
            el.dispatchEvent(new Event("change"));
          });
          if (typeof refreshAll === "function") await refreshAll();
        } catch (err) {
          if (typeof toast === "function") toast(err.message || "Delete failed");
        }
      });
    });
    host.querySelectorAll("[data-receipt-card], [data-receipt-id]").forEach((card) => {
      const id = card.dataset.receiptCard || card.dataset.receiptId;
      card.addEventListener("click", (e) => {
        if (e.target.closest("[data-del-receipt]")) return;
        const open = globalThis.openReceiptViewer;
        if (typeof open === "function") open(id);
      });
    });
  }

  function haulageRevealReceiptPhoto(receiptId) {
    const id = String(receiptId || "");
    if (!id) return null;
    const receipt = findReceipt(id);
    const date = receiptDate(receipt);
    const purpose =
      (receipt && receipt.purpose) ||
      (receipt && receipt.linkedIncomeId ? "income" : "expense");
    const keys = purpose === "income" ? ["income"] : ["expense", "car-expense"];
    if (date) {
      const fy = fyForDate(date);
      for (const key of keys) {
        if (fy) chosenFy[key] = fy;
        // Keep the driver's gallery week (default All weeks). Jumping to the
        // scanned receipt's week hid older photos and persisted after reload.
      }
    }
    for (const cfg of GALLERIES) applyFilter(cfg);
    const cards = [...document.querySelectorAll(".receipt-card")].filter((card) => {
      const cid = card.dataset.receiptCard || card.dataset.receiptId;
      return cid === id && card.style.display !== "none";
    });
    const card = cards[0];
    if (!card) return id;
    if (document.querySelector("#income-scan-result .scan-confirm, #income-reading, #scan-result .scan-confirm")) {
      return id;
    }
    card.classList.add("just-added");
    try {
      card.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch {
      card.scrollIntoView();
    }
    return id;
  }
  window.haulageRevealReceiptPhoto = haulageRevealReceiptPhoto;

  function start() {
    let bound = false;
    for (const cfg of GALLERIES) {
      const container = document.getElementById(cfg.containerId);
      if (!container) continue;
      bound = true;
      const mo = new MutationObserver(() => {
        if (cfg.key === "expense") syncCarReceiptGallery();
        applyFilter(cfg);
        if (cfg.key === "expense") {
          const carCfg = GALLERIES.find((g) => g.key === "car-expense");
          if (carCfg) applyFilter(carCfg);
        }
      });
      mo.observe(container, { childList: true });
      if (cfg.key === "expense") syncCarReceiptGallery();
      applyFilter(cfg);
    }
    // The top FY picker re-renders the galleries, but a light poll lets the
    // selectors also settle once initial data has loaded.
    if (bound) {
      let ticks = 0;
      const iv = setInterval(() => {
        ticks += 1;
        for (const cfg of GALLERIES) applyFilter(cfg);
        if (ticks >= 10) clearInterval(iv);
      }, 400);
    }

    // Monday rollover: keep the photo gallery on All weeks so older slips stay visible.
    window.addEventListener("haulage:new-week", () => {
      chosenWeek.expense = "all";
      chosenWeek["car-expense"] = "all";
      setStoredWeek("expense", "all");
      setStoredWeek("car-expense", "all");
      applyFilter(GALLERIES[0]);
      applyFilter(GALLERIES[1]);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();

/* --- Ledger refresh, FY/month filters, and row edit ----------------------
 * Layered on app.js (kept verbatim) by post-processing the rendered tables:
 * refresh invoice dates, FY picker, month dropdown (to shorten long lists),
 * hide outside-period tags, and Edit next to Delete (PUT /expenses|/income).
 */
(function () {
  "use strict";
  /* global API, api, toast, refreshAll, applyFinancialYear, buildCategorySelectOptions, renderReceiptGallery, renderIncomeGallery, renderExpenseList, renderIncomeList */

  // Keep in sync with lib/expense-menu.js CAR_CLAIM_CATEGORY_IDS.
  const CAR_CLAIM_IDS = new Set([
    "vehicle_car",
    "fuel",
    "repairs_maintenance",
    "tyres",
    "registration_insurance",
    "parking_tolls",
  ]);

  const LEDGERS = [
    {
      listId: "income-list",
      tableSel: "table.income-ledger",
      idAttr: "data-income-id",
      type: "income",
      key: "income",
    },
    {
      listId: "expense-list",
      tableSel: "table.expense-ledger",
      idAttr: "data-expense-id",
      type: "expense",
      key: "expense",
      categoryScope: "general",
    },
    {
      listId: "car-expense-list",
      tableSel: "table.expense-ledger",
      idAttr: "data-expense-id",
      type: "expense",
      key: "car-expense",
      categoryScope: "car",
    },
  ];

  const MONTH_NAMES = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];

  const fmtCurrency = (n) =>
    new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(n) || 0);

  function esc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function apiBase() {
    return typeof API !== "undefined" && API ? API : `${window.location.origin}/api/haulage`;
  }

  /** Australian FY for a date (1 Jul – 30 Jun), mirroring the server. */
  function fyForDate(dateStr) {
    const raw = String(dateStr || "").trim();
    const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
    let year;
    let month;
    if (m) {
      year = Number(m[1]);
      month = Number(m[2]) - 1;
    } else {
      const d = new Date(dateStr);
      if (Number.isNaN(d.getTime())) return null;
      year = d.getFullYear();
      month = d.getMonth();
    }
    const startYear = month >= 6 ? year : year - 1;
    return `${startYear}-${String(startYear + 1).slice(-2)}`;
  }

  function currentFy() {
    try {
      if (state && state.financialYear) return state.financialYear;
    } catch {
      /* ignore */
    }
    const top = document.getElementById("fy-select");
    return top ? top.value : null;
  }

  function findEntry(type, id) {
    try {
      const arr = type === "income" ? state.records.income : state.records.expenses;
      return (arr || []).find((e) => e.id === id) || null;
    } catch {
      return null;
    }
  }

  function ledgerKey(cfgOrKey) {
    if (cfgOrKey && typeof cfgOrKey === "object") {
      return cfgOrKey.key || cfgOrKey.type || "expense";
    }
    return cfgOrKey || "expense";
  }

  function periodStorageKey(cfgOrKey) {
    return `haulage-ledger-month-${ledgerKey(cfgOrKey)}`;
  }

  function weekLedgerStorageKey(cfgOrKey) {
    return `haulage-ledger-week-${ledgerKey(cfgOrKey)}`;
  }

  function getMonthFilter(cfgOrKey) {
    try {
      return localStorage.getItem(periodStorageKey(cfgOrKey)) || "all";
    } catch {
      return "all";
    }
  }

  function setMonthFilter(cfgOrKey, value) {
    try {
      localStorage.setItem(periodStorageKey(cfgOrKey), value || "all");
    } catch {
      /* ignore */
    }
  }

  function getWeekFilter(cfgOrKey) {
    try {
      // null = never chosen (default to All weeks). Persist "all" so All weeks sticks
      // across re-renders — previously removing the key made sync snap back to this week.
      return localStorage.getItem(weekLedgerStorageKey(cfgOrKey));
    } catch {
      return null;
    }
  }

  function setWeekFilter(cfgOrKey, value) {
    try {
      if (!value) localStorage.removeItem(weekLedgerStorageKey(cfgOrKey));
      else localStorage.setItem(weekLedgerStorageKey(cfgOrKey), value);
    } catch {
      /* ignore */
    }
  }

  function entryMatchesCategoryScope(entry, scope) {
    if (!scope || scope === "all") return true;
    const cat = entry && entry.category;
    const isCar = Boolean(cat && CAR_CLAIM_IDS.has(cat));
    if (scope === "car") return isCar;
    // General Expenses shows every saved row, including fuel and car claims.
    if (scope === "general") return true;
    return true;
  }

  const {
    toIsoLocal,
    weekStartMonday,
    weekEndSunday,
    weekLabel,
    listStartedWeeks,
    registerStartedWeek,
    weeksElapsedInFinancialYear,
  } = HaulageWeeks;

  /** Jul–Jun month options for an Australian financial year id like 2025-26. */
  function monthsForFy(fy) {
    const startYear = Number(String(fy || "").slice(0, 4));
    if (!Number.isFinite(startYear)) return [];
    const out = [];
    for (let m = 7; m <= 12; m += 1) {
      out.push({
        value: `${startYear}-${String(m).padStart(2, "0")}`,
        label: `${MONTH_NAMES[m - 1]} ${startYear}`,
      });
    }
    for (let m = 1; m <= 6; m += 1) {
      const y = startYear + 1;
      out.push({
        value: `${y}-${String(m).padStart(2, "0")}`,
        label: `${MONTH_NAMES[m - 1]} ${y}`,
      });
    }
    return out;
  }

  function entryMonthKey(dateStr) {
    const m = String(dateStr || "").match(/^(\d{4})-(\d{2})/);
    return m ? `${m[1]}-${m[2]}` : null;
  }

  /** Shared top-right actions container in a ledger panel header. */
  function ledgerActions(header) {
    let box = header.querySelector(".ledger-header-actions");
    if (!box) {
      box = document.createElement("div");
      box.className = "ledger-header-actions";
      header.appendChild(box);
    }
    return box;
  }

  function ensureRefreshButton(cfg) {
    const list = document.getElementById(cfg.listId);
    if (!list) return;
    const panel = list.closest(".panel");
    const header = panel && panel.querySelector(".panel-header");
    if (!header || header.querySelector(".refresh-invoice-dates-btn")) return;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn secondary small refresh-invoice-dates-btn";
    btn.textContent = "Refresh invoice dates";
    btn.title =
      "Re-scan uploaded documents and set each row's date to the invoice date, not the upload date.";
    btn.addEventListener("click", () => runRefresh(btn));
    ledgerActions(header).appendChild(btn);
  }

  function ensureRepairVendorsButton(cfg) {
    if (cfg.type !== "expense") return;
    const list = document.getElementById(cfg.listId);
    if (!list) return;
    const panel = list.closest(".panel");
    const header = panel && panel.querySelector(".panel-header");
    if (!header || header.querySelector(".repair-vendors-btn")) return;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn secondary small repair-vendors-btn";
    btn.textContent = "Fix vendor names";
    btn.title =
      "Re-read attached receipt scans and replace junk/empty vendor names with the shop name from the docket (when it can be identified).";
    btn.addEventListener("click", () => runVendorRepair(btn));
    ledgerActions(header).appendChild(btn);
  }

  // FY dropdown (same style as the photo galleries) that drives the app's
  // financial year, so the ledger, its totals and the dashboard all move
  // together when it changes.
  function ensureFyPicker(cfg) {
    const list = document.getElementById(cfg.listId);
    if (!list) return;
    const panel = list.closest(".panel");
    const header = panel && panel.querySelector(".panel-header");
    if (!header) return;
    const box = ledgerActions(header);
    if (box.querySelector(".ledger-fy-picker")) return;

    const picker = document.createElement("div");
    picker.className = "fy-picker gallery-fy-picker ledger-fy-picker";
    const key = ledgerKey(cfg);
    picker.innerHTML =
      `<label for="ledger-fy-${key}">Financial year</label>` +
      `<select id="ledger-fy-${key}" class="ledger-fy-select" aria-label="Show ledger for financial year"></select>`;
    box.appendChild(picker);
    const select = picker.querySelector("select");
    select.addEventListener("change", () => {
      const fy = select.value;
      if (typeof applyFinancialYear === "function") {
        applyFinancialYear(fy);
      } else {
        try {
          state.financialYear = fy;
        } catch {
          /* ignore */
        }
        applyLedgerFilters(cfg);
      }
    });
  }

  /** Month dropdown for income ledger (expense uses week-by-week instead). */
  function ensureMonthPicker(cfg) {
    if (cfg.type === "expense") return;
    const list = document.getElementById(cfg.listId);
    if (!list) return;
    const panel = list.closest(".panel");
    const header = panel && panel.querySelector(".panel-header");
    if (!header) return;
    const box = ledgerActions(header);
    if (box.querySelector(".ledger-month-picker")) return;

    const key = ledgerKey(cfg);
    const picker = document.createElement("div");
    picker.className = "fy-picker gallery-fy-picker ledger-month-picker";
    picker.innerHTML =
      `<label for="ledger-month-${key}">Show</label>` +
      `<select id="ledger-month-${key}" class="ledger-month-select" aria-label="Filter ledger by month"></select>`;
    box.appendChild(picker);
    const select = picker.querySelector("select");
    select.addEventListener("change", () => {
      setMonthFilter(cfg, select.value);
      applyLedgerFilters(cfg);
      updateReconcileButton(cfg);
    });
  }

  /** Mon–Sun week dropdown for the expense ledger (e.g. 27/07 – 02/08). */
  function ensureWeekPicker(cfg) {
    if (cfg.type !== "expense") return;
    const list = document.getElementById(cfg.listId);
    if (!list) return;
    const panel = list.closest(".panel");
    const header = panel && panel.querySelector(".panel-header");
    if (!header) return;
    const box = ledgerActions(header);
    // Prefer week over the older month picker on expenses.
    const oldMonth = box.querySelector(".ledger-month-picker");
    if (oldMonth) oldMonth.remove();
    if (box.querySelector(".ledger-week-picker")) return;

    const key = ledgerKey(cfg);
    const picker = document.createElement("div");
    picker.className = "fy-picker gallery-fy-picker ledger-week-picker";
    picker.innerHTML =
      `<label for="ledger-week-${key}">Week</label>` +
      `<select id="ledger-week-${key}" class="ledger-week-select" aria-label="Filter expense ledger by week"></select>`;
    box.appendChild(picker);
    picker.querySelector("select").addEventListener("change", (e) => {
      setWeekFilter(cfg, e.target.value);
      if (e.target.value && e.target.value !== "all") {
        registerStartedWeek(e.target.value);
      }
      applyLedgerFilters(cfg);
      updateReconcileButton(cfg);
    });
  }

  function collectLedgerWeeks(fy, categoryScope) {
    const map = new Map();
    if (fy && typeof weeksElapsedInFinancialYear === "function") {
      for (const w of weeksElapsedInFinancialYear(fy, new Date())) {
        if (w && w.start) map.set(w.start, w);
      }
    }
    let expenses = [];
    try {
      expenses = (state.records && state.records.expenses) || [];
    } catch {
      expenses = [];
    }
    for (const e of expenses) {
      if (!entryMatchesCategoryScope(e, categoryScope)) continue;
      const date = String(e.date || "").slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      if (fy && fyForDate(date) !== fy) continue;
      const start = weekStartMonday(date);
      if (!start) continue;
      if (!map.has(start)) map.set(start, { start, end: weekEndSunday(start) });
    }
    for (const start of listStartedWeeks()) {
      if (fy && fyForDate(start) !== fy && fyForDate(weekEndSunday(start)) !== fy) continue;
      if (!map.has(start)) map.set(start, { start, end: weekEndSunday(start) });
    }
    const todayStart = weekStartMonday(toIsoLocal(new Date()));
    if (
      todayStart &&
      (!fy || fyForDate(todayStart) === fy || fyForDate(weekEndSunday(todayStart)) === fy)
    ) {
      if (!map.has(todayStart)) {
        map.set(todayStart, { start: todayStart, end: weekEndSunday(todayStart) });
      }
      registerStartedWeek(todayStart);
    }
    return [...map.values()].sort((a, b) => b.start.localeCompare(a.start));
  }

  function savedExpenseRows(fy, categoryScope) {
    const rows = (typeof state !== "undefined" && state.records && state.records.expenses) || [];
    return rows.filter((entry) => {
      if (!entry || entry.deletedAt) return false;
      if (fy && fyForDate(entry.date) !== fy) return false;
      return entryMatchesCategoryScope(entry, categoryScope);
    });
  }

  function fyHasSavedEntries(fy, categoryScope) {
    return savedExpenseRows(fy, categoryScope).length > 0;
  }

  function weekHasSavedEntries(fy, weekStart, categoryScope) {
    if (!weekStart) return false;
    return savedExpenseRows(fy, categoryScope).some(
      (entry) => weekStartMonday(entry.date) === weekStart
    );
  }

  function syncWeekOptions(cfg, select) {
    if (!select) return "all";
    const fy = currentFy();
    const weeks = collectLedgerWeeks(fy, cfg.categoryScope);
    const todayStart = weekStartMonday(toIsoLocal(new Date()));
    const suiteLedger = document.body && document.body.classList.contains("gotax-suite");
    let chosen = getWeekFilter(cfg);
    if (chosen == null) {
      chosen = suiteLedger ? "all" : weeks.some((w) => w.start === todayStart) ? todayStart : "all";
      setWeekFilter(cfg, chosen);
    }
    if (chosen !== "all" && !weeks.some((w) => w.start === chosen)) {
      chosen = weeks.some((w) => w.start === todayStart) ? todayStart : "all";
      setWeekFilter(cfg, chosen);
    }
    // An empty week must not hide saved rows from another week in this FY.
    if (chosen !== "all" && !weekHasSavedEntries(fy, chosen, cfg.categoryScope)) {
      if (fyHasSavedEntries(fy, cfg.categoryScope)) {
        chosen = "all";
        setWeekFilter(cfg, chosen);
      }
    }

    const opts = [`<option value="all">All weeks</option>`].concat(
      weeks.map((w) => {
        const label = weekLabel(w.start, w.end);
        const isCurrent = w.start === todayStart ? " (this week)" : "";
        return `<option value="${esc(w.start)}">${esc(label)}${esc(isCurrent)}</option>`;
      })
    );
    const html = opts.join("");
    if (select.innerHTML !== html) select.innerHTML = html;
    if (select.value !== chosen) select.value = chosen;
    return select.value || "all";
  }

  function syncMonthOptions(cfg, select) {
    if (!select) return;
    const fy = currentFy();
    const months = monthsForFy(fy);
    const prev = getMonthFilter(cfg);
    const valid = prev === "all" || months.some((m) => m.value === prev);
    const chosen = valid ? prev : "all";
    if (!valid) setMonthFilter(cfg, "all");

    const opts = [`<option value="all">All year</option>`].concat(
      months.map((m) => `<option value="${esc(m.value)}">${esc(m.label)}</option>`)
    );
    const html = opts.join("");
    if (select.innerHTML !== html) select.innerHTML = html;
    if (select.value !== chosen) select.value = chosen;
  }

  function fallbackFyOptionsHtml(selected) {
    const now = new Date();
    const start = now.getMonth() >= 6 ? now.getFullYear() : now.getFullYear() - 1;
    const years = [];
    for (let y = start + 3; y >= start - 6; y -= 1) {
      years.push(`${y}-${String(y + 1).slice(-2)}`);
    }
    if (selected && !years.includes(selected)) {
      years.push(selected);
      years.sort((a, b) => Number(b.split("-")[0]) - Number(a.split("-")[0]));
    }
    return years
      .map((y) => `<option value="${esc(y)}">FY ${esc(String(y).replace("-", "–"))}</option>`)
      .join("");
  }

  /** Mirror the top FY picker's options and select the active year. */
  function syncFyOptions(select) {
    if (!select) return;
    const top = document.getElementById("fy-select");
    if (top && top.options && top.options.length) {
      if (select.innerHTML !== top.innerHTML) select.innerHTML = top.innerHTML;
    } else if (!select.options.length) {
      select.innerHTML = fallbackFyOptionsHtml(currentFy());
    }
    const fy = currentFy();
    if (fy && select.value !== fy) {
      if (![...select.options].some((opt) => opt.value === fy)) {
        select.insertAdjacentHTML(
          "afterbegin",
          `<option value="${esc(fy)}">FY ${esc(String(fy).replace("-", "–"))}</option>`
        );
      }
      select.value = fy;
      if (select.value !== fy) {
        requestAnimationFrame(() => {
          select.value = fy;
        });
      }
    }
  }

  /** Show only the selected FY (+ week for expenses / month for income). */
  function applyLedgerFilters(cfg) {
    const list = document.getElementById(cfg.listId);
    if (!list) return;
    const panel = list.closest(".panel");
    const fySelect = panel && panel.querySelector(".ledger-fy-select");
    const monthSelect = panel && panel.querySelector(".ledger-month-select");
    const weekSelect = panel && panel.querySelector(".ledger-week-select");
    if (fySelect) syncFyOptions(fySelect);

    const fy = currentFy();
    if (!fy) return;

    let period = "all";
    let periodKind = "all";
    if (cfg.type === "expense") {
      period = syncWeekOptions(cfg, weekSelect);
      periodKind = "week";
    } else if (monthSelect) {
      syncMonthOptions(cfg, monthSelect);
      period = getMonthFilter(cfg);
      periodKind = "month";
    }

    const table = list.querySelector(cfg.tableSel);
    if (!table) {
      updateEmptyNote(cfg, panel, fy, period, periodKind, 0, 0);
      return;
    }

    let sum = 0;
    let shown = 0;
    let total = 0;
    table.querySelectorAll(`tbody tr[${cfg.idAttr}]`).forEach((tr) => {
      const id = tr.getAttribute(cfg.idAttr);
      const isDraft = id === "__draft__" || tr.classList.contains("draft-row");
      const entry = findEntry(cfg.type, id);
      let categoryOk = true;
      if (cfg.categoryScope) {
        if (isDraft) {
          // Draft rows inherit the active form category when present.
          let draftCat = null;
          try {
            draftCat =
              (document.getElementById("expense-category") || {}).value ||
              (document.querySelector("#manual-receipt-form [name=category]") || {}).value ||
              null;
          } catch {
            draftCat = null;
          }
          categoryOk = entryMatchesCategoryScope({ category: draftCat }, cfg.categoryScope);
        } else {
          categoryOk = entryMatchesCategoryScope(entry, cfg.categoryScope);
        }
      }
      if (!categoryOk) {
        tr.style.display = "none";
        return;
      }
      total += 1;
      let match = isDraft || (entry && fyForDate(entry.date) === fy);
      if (match && !isDraft && period !== "all" && entry) {
        if (periodKind === "week") {
          match = weekStartMonday(entry.date) === period;
        } else {
          match = entryMonthKey(entry.date) === period;
        }
      }
      tr.style.display = match ? "" : "none";
      if (match) {
        shown += 1;
        if (entry) sum += Number(entry.amount) || 0;
      }
    });

    updateLedgerTotal(cfg, table, fy, period, periodKind, sum);
    updateEmptyNote(cfg, panel, fy, period, periodKind, shown, total);
    if (cfg.type === "expense") paintMealAllowanceNotes(list);
  }

  function paintMealAllowanceNotes(list) {
    if (!list || (document.body && document.body.classList.contains("gotax-suite"))) return;
    const allowances = typeof state !== "undefined" && state.summary && state.summary.allowances;
    const meals = allowances && allowances.truckDriverMealsDaily;
    if (!meals) return;
    const determination = allowances.determination || "TD 2026/4";
    const keyFor = {
      meals_breakfast: "breakfast",
      meals_lunch: "lunch",
      meals_dinner: "dinner",
      meals: "dinner",
    };
    list.querySelectorAll("tr[data-expense-id]").forEach((tr) => {
      const key = keyFor[tr.getAttribute("data-category") || ""];
      const cap = key && meals[key] && Number(meals[key].cap);
      let note = tr.querySelector(".enh-meal-allowance");
      if (!(cap > 0)) {
        if (note) note.remove();
        return;
      }
      const amount = Number(tr.getAttribute("data-amount")) || 0;
      const within = amount <= cap;
      const text = `${determination} ${key} reasonable amount $${cap.toFixed(2)} — ${within ? "within" : "over"} the allowance`;
      if (!note) {
        note = document.createElement("div");
        note.className = "muted enh-meal-allowance";
        const cell = tr.querySelector("td:nth-child(3)") || tr.lastElementChild;
        if (cell) cell.appendChild(note);
      }
      if (note.textContent !== text) note.textContent = text;
    });
  }

  function periodTotalLabel(fy, period, periodKind) {
    if (!period || period === "all") {
      return `Financial year total (FY ${String(fy).replace("-", "–")})`;
    }
    if (periodKind === "week") {
      return `${weekLabel(period, weekEndSunday(period))} total`;
    }
    const hit = monthsForFy(fy).find((m) => m.value === period);
    return hit ? `${hit.label} total` : `Month total (${period})`;
  }

  function updateLedgerTotal(cfg, table, fy, period, periodKind, sum) {
    const label = periodTotalLabel(fy, period, periodKind);
    if (cfg.type === "expense") {
      const row = table.querySelector("tfoot tr.running-total-row");
      if (!row) return;
      const labelCell = row.querySelector("td");
      const amountCell = row.querySelector("td.amount");
      if (labelCell) labelCell.innerHTML = `<strong>${esc(label)}</strong>`;
      if (amountCell) amountCell.innerHTML = `<strong>${fmtCurrency(sum)}</strong>`;
      return;
    }
    let tfoot = table.querySelector("tfoot.ledger-fy-foot");
    if (!tfoot) {
      const cols = table.querySelectorAll("thead th").length || 6;
      const labelSpan = Math.max(1, cols - 2);
      tfoot = document.createElement("tfoot");
      tfoot.className = "ledger-fy-foot";
      tfoot.innerHTML = `<tr><td colspan="${labelSpan}"><strong></strong></td><td class="amount"><strong></strong></td><td></td></tr>`;
      table.appendChild(tfoot);
    }
    const tr = tfoot.querySelector("tr");
    tr.querySelector("td").innerHTML = `<strong>${esc(label)}</strong>`;
    tr.querySelector("td.amount").innerHTML = `<strong>${fmtCurrency(sum)}</strong>`;
  }

  function updateEmptyNote(cfg, panel, fy, period, periodKind, shown, total) {
    if (!panel) return;
    let note = panel.querySelector(".ledger-fy-empty");
    if (total > 0 && shown === 0) {
      if (!note) {
        note = document.createElement("p");
        note.className = "muted ledger-fy-empty";
        const list = panel.querySelector(`#${cfg.listId}`);
        (list || panel).insertAdjacentElement("afterend", note);
      }
      const kind =
        cfg.type === "income"
          ? "income"
          : cfg.categoryScope === "car"
            ? "car expenses"
            : "expenses";
      if (period && period !== "all" && periodKind === "week") {
        note.textContent = `No ${kind} for week ${weekLabel(period, weekEndSunday(period))}. Choose “All weeks” or another week.`;
      } else if (period && period !== "all") {
        const hit = monthsForFy(fy).find((m) => m.value === period);
        note.textContent = `No ${kind} for ${hit ? hit.label : period}. Choose “All year” or another month.`;
      } else {
        note.textContent = `No ${kind} recorded for FY ${String(fy).replace("-", "–")}. Switch the financial year above to see other years.`;
      }
      note.hidden = false;
    } else if (note) {
      note.hidden = true;
    }
  }

  async function runRefresh(btn) {
    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Refreshing…";
    try {
      const res = await fetch(`${apiBase()}/maintenance/refresh-invoice-dates`, {
        method: "POST",
        headers: { "content-type": "application/json" },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not refresh invoice dates.");
      const msg = data.updated
        ? `Invoice dates refreshed — ${data.updated} row(s) updated${data.scanned ? ` (${data.scanned} re-scanned)` : ""}.`
        : "All rows already use the invoice date — nothing to change.";
      if (typeof toast === "function") toast(msg);
      if (typeof refreshAll === "function") await refreshAll();
    } catch (err) {
      if (typeof toast === "function") toast(err.message);
      else window.alert(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = original;
    }
  }

  async function runVendorRepair(btn) {
    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Checking…";
    try {
      const previewRes = await fetch(`${apiBase()}/maintenance/repair-vendors`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ dryRun: true }),
      });
      const preview = await previewRes.json().catch(() => ({}));
      if (!previewRes.ok) throw new Error(preview.error || "Could not check vendors.");
      if (!preview.updated) {
        if (typeof toast === "function") {
          toast("No junk vendor names found that the receipt scans can fix.");
        }
        return;
      }
      const sample = (preview.details || [])
        .filter((d) => d.ok)
        .slice(0, 5)
        .map((d) => `• ${d.from || "(blank)"} → ${d.to}`)
        .join("\n");
      const ok = window.confirm(
        `Fix ${preview.updated} vendor name(s) from attached receipt scans?\n\n${sample}${
          preview.updated > 5 ? "\n…" : ""
        }\n\nOnly empty or unreadable names are changed.`
      );
      if (!ok) return;
      btn.textContent = "Fixing…";
      const res = await fetch(`${apiBase()}/maintenance/repair-vendors`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ dryRun: false }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not repair vendors.");
      const msg = data.updated
        ? `Vendor names fixed — ${data.updated} row(s) updated.`
        : "No vendor names needed fixing.";
      if (typeof toast === "function") toast(msg);
      if (typeof refreshAll === "function") await refreshAll();
    } catch (err) {
      if (typeof toast === "function") toast(err.message);
      else window.alert(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = original;
    }
  }

  /**
   * app.js still marks out-of-range expense rows (`out-of-period` class) and
   * excludes them from period totals. Hide the visual "outside period" tag for
   * a cleaner ledger — the period rule itself is unchanged.
   */
  function hideOutsidePeriodTags(cfg) {
    if (cfg.type !== "expense") return;
    const list = document.getElementById(cfg.listId);
    if (!list) return;
    list.querySelectorAll("table.expense-ledger span.tag").forEach((tag) => {
      if (/outside\s+(selected\s+)?period/i.test(tag.textContent || "")) {
        tag.remove();
      }
    });
  }

  /** Show Cash / No receipt / Vending machine tags on expense ledger rows. */
  function injectCashTags(cfg) {
    if (cfg.type !== "expense") return;
    const list = document.getElementById(cfg.listId);
    if (!list) return;
    const expenses =
      (typeof state !== "undefined" && state.records && state.records.expenses) || [];
    list.querySelectorAll("tbody tr[data-expense-id]").forEach((tr) => {
      const id = tr.getAttribute("data-expense-id");
      if (!id || id === "__draft__") return;
      const entry = expenses.find((e) => e && e.id === id);
      if (!entry) return;
      const detailCell = tr.querySelector("td:nth-child(3)");
      if (!detailCell) return;
      tr.classList.toggle("vending-machine-row", Boolean(entry.vendingMachine));
      if (entry.cashTransaction && !detailCell.querySelector(".tag-cash")) {
        const tag = document.createElement("span");
        tag.className = "tag tag-cash";
        tag.textContent = "Cash";
        tag.title = "Cash transaction (Paid cash check for claim)";
        detailCell.appendChild(document.createTextNode(" "));
        detailCell.appendChild(tag);
      }
      if (entry.noReceipt && !detailCell.querySelector(".tag-no-receipt")) {
        const tag = document.createElement("span");
        tag.className = "tag tag-no-receipt";
        tag.textContent = "No receipt";
        tag.title = "No receipt kept for this expense";
        detailCell.appendChild(document.createTextNode(" "));
        detailCell.appendChild(tag);
      }
      if (entry.vendingMachine && !detailCell.querySelector(".tag-vending")) {
        const tag = document.createElement("span");
        tag.className = "tag tag-vending";
        tag.textContent = "Vending";
        tag.title = "Vending machine purchase (often no printed receipt)";
        detailCell.appendChild(document.createTextNode(" "));
        detailCell.appendChild(tag);
      }
    });
  }

  /** Inject Edit beside Delete on each saved ledger row. */
  function injectEditButtons(cfg) {
    const list = document.getElementById(cfg.listId);
    if (!list) return;
    const attr = `data-edit-${cfg.type}`;
    list.querySelectorAll(`tbody tr[${cfg.idAttr}]`).forEach((tr) => {
      const id = tr.getAttribute(cfg.idAttr);
      if (!id || id === "__draft__" || tr.classList.contains("draft-row")) return;
      const actions = tr.querySelector(".row-actions");
      if (!actions || actions.querySelector(`[${attr}]`)) return;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn secondary small";
      btn.textContent = "Edit";
      btn.setAttribute(attr, id);
      btn.title = `Edit this ${cfg.type} entry`;
      const del = actions.querySelector(`[data-del-${cfg.type}]`);
      if (del) actions.insertBefore(btn, del);
      else actions.appendChild(btn);
    });
  }

  function receiptHasImage(receiptId) {
    if (!receiptId) return false;
    const receipts =
      (typeof state !== "undefined" && state.records && state.records.receipts) || [];
    const r = receipts.find((x) => x && x.id === receiptId);
    return Boolean(r && (r.imagePath || r.hasImage));
  }

  /**
   * Unreconciled rows without a real photo get "Add receipt" so drivers can
   * attach evidence later (e.g. after finding a vending / lost slip).
   */
  function injectAttachReceiptButtons(cfg) {
    const list = document.getElementById(cfg.listId);
    if (!list) return;
    const attr = `data-attach-${cfg.type}`;
    list.querySelectorAll(`tbody tr[${cfg.idAttr}]`).forEach((tr) => {
      const id = tr.getAttribute(cfg.idAttr);
      if (!id || id === "__draft__" || tr.classList.contains("draft-row")) return;
      const entry = findEntry(cfg.type, id);
      if (!entry || entry.reconciled) {
        tr.querySelector(`[${attr}]`)?.remove();
        return;
      }
      const hasPhoto = receiptHasImage(entry.receiptId);
      const photoBtn = tr.querySelector("[data-view-receipt]");
      if (hasPhoto) {
        tr.querySelector(`[${attr}]`)?.remove();
        return;
      }
      // Photo on a stub receipt is useless — swap for Add receipt.
      if (photoBtn) photoBtn.remove();

      const actions = tr.querySelector(".row-actions");
      if (!actions) return;
      if (actions.querySelector(`[${attr}]`)) return;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn secondary small";
      btn.textContent = "Add receipt";
      btn.setAttribute(attr, id);
      btn.title =
        cfg.type === "income"
          ? "Attach a payslip or income document photo"
          : "Attach a receipt photo (e.g. if you found one later)";
      const edit = actions.querySelector(`[data-edit-${cfg.type}]`);
      const del = actions.querySelector(`[data-del-${cfg.type}]`);
      if (edit) actions.insertBefore(btn, edit);
      else if (del) actions.insertBefore(btn, del);
      else actions.appendChild(btn);
    });
  }

  function mergeAttachedReceipt(records, entry, receipt, previousReceiptId, ledgerType) {
    const next = { ...(records || {}) };
    // Income rows use type values such as "invoice" or "salary_wages", not "income".
    const kind =
      ledgerType === "income" || (receipt && receipt.purpose === "income") ? "income" : "expense";
    const saved = {
      ...(receipt || {}),
      hasImage: true,
      purpose: kind,
    };
    if (entry && entry.id) {
      if (kind === "income") {
        saved.linkedIncomeId = entry.id;
        delete saved.linkedExpenseId;
      } else {
        saved.linkedExpenseId = entry.id;
        delete saved.linkedIncomeId;
      }
    }
    if (!saved.id) return next;
    const drop = new Set(
      [previousReceiptId && previousReceiptId !== saved.id ? previousReceiptId : null].filter(Boolean)
    );
    const receipts = (Array.isArray(next.receipts) ? next.receipts : []).filter(
      (row) => row && row.id !== saved.id && !drop.has(row.id)
    );
    next.receipts = [saved, ...receipts];
    const bucket = kind === "income" ? "income" : "expenses";
    if (entry && entry.id && Array.isArray(next[bucket])) {
      next[bucket] = next[bucket].map((row) =>
        row && row.id === entry.id ? { ...row, receiptId: saved.id, noReceipt: false } : row
      );
    }
    return next;
  }

  /**
   * Expense ledgers filter by week; income (invoices and revenue) filter by month.
   * Move that filter onto the document date so the new photo's row is on screen.
   */
  function attachedPeriodUpdate(ledgerType, dateIso, weekStartMonday) {
    const date = String(dateIso || "");
    if (!date) return null;
    if (ledgerType === "income") {
      const month = date.match(/^(\d{4})-(\d{2})/);
      return month ? { kind: "month", value: `${month[1]}-${month[2]}` } : null;
    }
    if (typeof weekStartMonday !== "function") return null;
    const start = weekStartMonday(date);
    return start ? { kind: "week", value: start } : null;
  }

  function alignAttachedLedgerPeriod(cfg, entry) {
    const update = attachedPeriodUpdate(
      cfg && cfg.type,
      entry && entry.date,
      HaulageWeeks && HaulageWeeks.weekStartMonday
    );
    if (!update || !cfg) return;
    if (update.kind === "month") setMonthFilter(cfg, update.value);
    else setWeekFilter(cfg, update.value);
  }

  function paintReceiptSurfaces() {
    if (typeof renderReceiptGallery === "function") renderReceiptGallery();
    if (typeof renderIncomeGallery === "function") renderIncomeGallery();
    if (typeof renderExpenseList === "function") renderExpenseList();
    if (typeof renderIncomeList === "function") renderIncomeList();
  }

  async function loadLiveRecords() {
    window.__haulageLiveRecords = true;
    try {
      if (typeof api !== "function") return null;
      return await api("/records", {
        cache: "no-store",
        headers: { "X-Haulage-Live-Records": "1" },
      });
    } catch {
      return null;
    } finally {
      window.__haulageLiveRecords = false;
    }
  }

  async function showAttachedReceipt(cfg, previousReceiptId, data, prepared) {
    const receipt = data && data.receipt;
    const entry = data && data.entry;
    if (!receipt || !receipt.id || typeof state === "undefined" || !state.records) return;
    const imageData = prepared && (prepared.dataUrl || prepared.imageBase64);
    if (typeof receiptImageCache !== "undefined" && receiptImageCache && /^data:image\//i.test(String(imageData || ""))) {
      receiptImageCache.set(receipt.id, imageData);
    }
    state.records = mergeAttachedReceipt(
      state.records,
      entry,
      receipt,
      previousReceiptId,
      cfg && cfg.type
    );
    alignAttachedLedgerPeriod(cfg, entry);
    paintReceiptSurfaces();
    if (typeof window.haulageRevealReceiptPhoto === "function") {
      window.haulageRevealReceiptPhoto(receipt.id);
    }
    const live = await loadLiveRecords();
    const liveHasIt =
      live &&
      Array.isArray(live.receipts) &&
      live.receipts.some((row) => row && row.id === receipt.id && (row.hasImage || row.imagePath));
    if (!liveHasIt) return;
    state.records = live;
    const liveRows = cfg && cfg.type === "income" ? live.income : live.expenses;
    const liveEntry =
      (Array.isArray(liveRows) && liveRows.find((row) => row && entry && row.id === entry.id)) || entry;
    alignAttachedLedgerPeriod(cfg, liveEntry);
    paintReceiptSurfaces();
    if (typeof window.haulageRevealReceiptPhoto === "function") {
      window.haulageRevealReceiptPhoto(receipt.id);
    }
  }

  async function attachReceiptFile(cfg, entryId, file) {
    if (!file) return;
    const prepare = globalThis.prepareImageForUpload;
    if (typeof prepare !== "function") {
      if (typeof toast === "function") toast("Upload helper unavailable — refresh the page.");
      return;
    }
    let prepared;
    try {
      prepared = await prepare(file);
    } catch (err) {
      if (typeof toast === "function") toast(err.message || "Could not read that file.");
      return;
    }
    const path =
      cfg.type === "income"
        ? `/income/${encodeURIComponent(entryId)}/attach-receipt`
        : `/expenses/${encodeURIComponent(entryId)}/attach-receipt`;
    try {
      const pdf = /\.pdf$/i.test(file.name || "") || /pdf/i.test(file.type || prepared.mimeType || "");
      const stub =
        /JVBERi0xLjEKdHJhaWxlcjw8Pj4KJSVFT0YK/.test(String(prepared.dataUrl || prepared.imageBase64 || ""));
      let res;
      if (pdf) {
        const form = new FormData();
        form.append("file", file, file.name || "document.pdf");
        form.append("mimeType", "application/pdf");
        form.append("filename", file.name || "document.pdf");
        form.append("purpose", cfg.type === "income" ? "income" : "expense");
        res = await fetch(`${apiBase()}${path}`, {
          method: "POST",
          credentials: "same-origin",
          body: form,
        });
      } else {
        if (stub) {
          throw new Error("That PDF did not upload — try again, or take a photo of the page.");
        }
        res = await fetch(`${apiBase()}${path}`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            imageBase64: prepared.dataUrl || prepared.imageBase64,
            mimeType: prepared.mimeType || file.type,
            filename: prepared.filename || file.name,
          }),
        });
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not attach receipt.");
      if (typeof toast === "function") toast("Receipt attached");
      const previous = findEntry(cfg.type, entryId);
      await showAttachedReceipt(cfg, previous && previous.receiptId, data, prepared);
    } catch (err) {
      if (typeof toast === "function") toast(err.message || "Attach failed");
    }
  }

  function bindAttachReceiptClicks(cfg) {
    const list = document.getElementById(cfg.listId);
    if (!list || list.dataset.attachBound === "1") return;
    list.dataset.attachBound = "1";
    list.addEventListener("click", (ev) => {
      const btn = ev.target.closest(`[data-attach-${cfg.type}]`);
      if (!btn || btn.disabled) return;
      ev.preventDefault();
      const entryId = btn.getAttribute(`data-attach-${cfg.type}`);
      if (!entryId) return;
      let input = document.getElementById("enh-attach-receipt-input");
      if (!input) {
        input = document.createElement("input");
        input.type = "file";
        input.id = "enh-attach-receipt-input";
        input.accept = "image/*,application/pdf,.pdf";
        input.className = "hidden";
        input.setAttribute("aria-hidden", "true");
        document.body.appendChild(input);
      }
      input.value = "";
      input.onchange = () => {
        const file = input.files && input.files[0];
        input.onchange = null;
        void attachReceiptFile(cfg, entryId, file);
      };
      input.click();
    });
  }

  function reconcileApiPath(cfg) {
    return cfg.type === "income" ? "/income/reconcile" : "/expenses/reconcile";
  }

  function selectedLedgerIds(cfg) {
    const list = document.getElementById(cfg.listId);
    if (!list) return [];
    const ids = [];
    list.querySelectorAll(`tbody tr[${cfg.idAttr}]`).forEach((tr) => {
      if (tr.style.display === "none") return;
      const cb = tr.querySelector(".ledger-row-check");
      if (!cb || !cb.checked || cb.disabled) return;
      const id = tr.getAttribute(cfg.idAttr);
      if (id && id !== "__draft__") ids.push(id);
    });
    return ids;
  }

  function syncSelectAllState(cfg) {
    const list = document.getElementById(cfg.listId);
    if (!list) return;
    const all = list.querySelector(".ledger-select-all");
    if (!all) return;
    const boxes = [];
    list.querySelectorAll(`tbody tr[${cfg.idAttr}]`).forEach((tr) => {
      if (tr.style.display === "none") return;
      const cb = tr.querySelector(".ledger-row-check");
      if (cb && !cb.disabled) boxes.push(cb);
    });
    if (!boxes.length) {
      all.checked = false;
      all.indeterminate = false;
      all.disabled = true;
      return;
    }
    all.disabled = false;
    const checked = boxes.filter((b) => b.checked).length;
    all.checked = checked === boxes.length;
    all.indeterminate = checked > 0 && checked < boxes.length;
  }

  function updateReconcileButton(cfg) {
    const list = document.getElementById(cfg.listId);
    if (!list) return;
    const panel = list.closest(".panel");
    const header = panel && panel.querySelector(".panel-header");
    if (!header) return;
    const btn = ledgerActions(header).querySelector(".ledger-reconcile-btn");
    if (!btn) return;
    const n = selectedLedgerIds(cfg).length;
    btn.hidden = n === 0;
    btn.textContent = n === 1 ? "Reconcile entries (1)" : `Reconcile entries (${n})`;
    syncSelectAllState(cfg);
  }

  function ensureReconcileButton(cfg) {
    const list = document.getElementById(cfg.listId);
    if (!list) return;
    const panel = list.closest(".panel");
    const header = panel && panel.querySelector(".panel-header");
    if (!header) return;
    const box = ledgerActions(header);
    if (box.querySelector(".ledger-reconcile-btn")) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn ledger-reconcile-btn";
    btn.hidden = true;
    btn.textContent = "Reconcile entries";
    btn.title = "Lock selected ledger rows so they cannot be edited or deleted";
    btn.addEventListener("click", () => {
      void runReconcile(cfg, btn);
    });
    box.insertBefore(btn, box.firstChild);
  }

  async function runReconcile(cfg, btn) {
    const ids = selectedLedgerIds(cfg);
    if (!ids.length) return;
    const noun = cfg.type === "income" ? "income" : "expense";
    const ok = window.confirm(
      `Reconcile ${ids.length} ${noun} entr${ids.length === 1 ? "y" : "ies"}?\n\n` +
        "Reconciled rows are locked — they cannot be edited or deleted. " +
        "Ask Haulage_Admin if you need one unlocked later."
    );
    if (!ok) return;
    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Reconciling…";
    try {
      const res = await fetch(`${apiBase()}${reconcileApiPath(cfg)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ ids }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not reconcile entries.");
      const n = data.updated || 0;
      if (typeof toast === "function") {
        toast(n ? `Reconciled ${n} ${noun} entr${n === 1 ? "y" : "ies"}` : "No entries updated");
      }
      if (typeof refreshAll === "function") await refreshAll();
    } catch (err) {
      if (typeof toast === "function") toast(err.message || "Reconcile failed");
    } finally {
      btn.disabled = false;
      btn.textContent = original;
      updateReconcileButton(cfg);
    }
  }

  /** First-column select-all / per-row checkboxes for reconciliation. */
  function injectReconcileColumn(cfg) {
    const list = document.getElementById(cfg.listId);
    if (!list) return;
    const table = list.querySelector(cfg.tableSel);
    if (!table) return;

    const theadRow = table.querySelector("thead tr");
    if (theadRow && !theadRow.querySelector(".ledger-check-col")) {
      const th = document.createElement("th");
      th.className = "ledger-check-col";
      th.innerHTML =
        `<input type="checkbox" class="ledger-select-all" aria-label="Select all entries" title="Select all">`;
      theadRow.insertBefore(th, theadRow.firstChild);
      table.querySelectorAll("tfoot td[colspan]").forEach((td) => {
        const n = Number(td.getAttribute("colspan") || 1);
        if (Number.isFinite(n)) td.setAttribute("colspan", String(n + 1));
      });
    }

    table.querySelectorAll(`tbody tr[${cfg.idAttr}]`).forEach((tr) => {
      if (tr.querySelector("td.ledger-check-col")) return;
      const id = tr.getAttribute(cfg.idAttr);
      const isDraft = id === "__draft__" || tr.classList.contains("draft-row");
      const entry = isDraft ? null : findEntry(cfg.type, id);
      const locked = Boolean(entry && entry.reconciled);
      const td = document.createElement("td");
      td.className = "ledger-check-col";
      if (isDraft || locked) {
        td.innerHTML = `<input type="checkbox" class="ledger-row-check" disabled aria-label="Not selectable">`;
      } else {
        td.innerHTML = `<input type="checkbox" class="ledger-row-check" aria-label="Select entry for reconcile">`;
      }
      tr.insertBefore(td, tr.firstChild);
    });
  }

  function bindReconcileEvents(cfg) {
    const list = document.getElementById(cfg.listId);
    if (!list || list.dataset.reconcileBound === "1") return;
    list.dataset.reconcileBound = "1";
    list.addEventListener("change", (e) => {
      const t = e.target;
      if (!(t instanceof HTMLInputElement)) return;
      if (t.classList.contains("ledger-select-all")) {
        const checked = t.checked;
        list.querySelectorAll(`tbody tr[${cfg.idAttr}]`).forEach((tr) => {
          if (tr.style.display === "none") return;
          const cb = tr.querySelector(".ledger-row-check");
          if (cb && !cb.disabled) cb.checked = checked;
        });
        updateReconcileButton(cfg);
        return;
      }
      if (t.classList.contains("ledger-row-check")) {
        updateReconcileButton(cfg);
      }
    });
  }

  /** Badge + lock Edit/Delete on reconciled rows. */
  function decorateReconciledRows(cfg) {
    const list = document.getElementById(cfg.listId);
    if (!list) return;
    list.querySelectorAll(`tbody tr[${cfg.idAttr}]`).forEach((tr) => {
      const id = tr.getAttribute(cfg.idAttr);
      if (!id || id === "__draft__") return;
      const entry = findEntry(cfg.type, id);
      const locked = Boolean(entry && entry.reconciled);
      tr.classList.toggle("reconciled-row", locked);
      if (!locked) return;

      const detailCell =
        tr.querySelector("td:nth-child(4)") ||
        tr.querySelector("td:nth-child(3)") ||
        tr.children[2];
      if (detailCell && !detailCell.querySelector(".tag-reconciled")) {
        const tag = document.createElement("span");
        tag.className = "tag tag-reconciled";
        tag.textContent = "Reconciled";
        tag.title = entry.reconciledAt
          ? `Reconciled ${entry.reconciledAt}${entry.reconciledBy ? ` by ${entry.reconciledBy}` : ""}`
          : "Reconciled — locked";
        detailCell.appendChild(document.createTextNode(" "));
        detailCell.appendChild(tag);
      }

      const actions = tr.querySelector(".row-actions");
      if (actions) {
        actions
          .querySelectorAll(
            `[data-del-${cfg.type}], [data-edit-${cfg.type}], [data-attach-${cfg.type}]`
          )
          .forEach((btn) => {
          btn.disabled = true;
          btn.setAttribute("aria-disabled", "true");
          btn.classList.add("is-locked");
          btn.title = "Reconciled — ask Haulage_Admin to unlock if this was a mistake";
        });
      }
      const cb = tr.querySelector(".ledger-row-check");
      if (cb) {
        cb.checked = false;
        cb.disabled = true;
      }
    });
  }

  function categoryOptionsHtml(selected) {
    try {
      const isCar = selected && CAR_CLAIM_IDS.has(selected);
      let cats;
      let groups;
      if (isCar) {
        // Car claim edit: ATO car allowlist (same as Car Expenses form).
        cats = (state.standards && state.standards.specialClaimCategories) || [];
        groups = [];
        if (!cats.length) {
          cats = CAR_CLAIM_IDS
            ? [...CAR_CLAIM_IDS].map((id) => ({ id, label: id.replace(/_/g, " "), group: "Car" }))
            : [];
        }
      } else {
        cats = (state.standards && state.standards.categories) || [];
        groups = (state.standards && state.standards.categoryGroups) || [];
      }
      if (typeof buildCategorySelectOptions === "function" && cats.length) {
        let html = buildCategorySelectOptions(cats, groups);
        if (selected) {
          html = html.replace(`value="${selected}"`, `value="${selected}" selected`);
        }
        return html;
      }
    } catch {
      /* fall through */
    }
    return `<option value="${esc(selected || "")}">${esc(selected || "Choose…")}</option>`;
  }

  function incomeTypeOptionsHtml(selected) {
    let types = [];
    try {
      types = (state.standards && state.standards.incomeTypes) || [];
    } catch {
      types = [];
    }
    if (!types.length) {
      return `<option value="${esc(selected || "")}">${esc(selected || "Choose…")}</option>`;
    }
    return types
      .map((t) => {
        const id = t.id || t;
        const label = t.label || String(id).replace(/_/g, " ");
        const sel = id === selected ? " selected" : "";
        return `<option value="${esc(id)}"${sel}>${esc(label)}</option>`;
      })
      .join("");
  }

  let editModalKeyHandler = null;

  function closeEditModal() {
    if (editModalKeyHandler) {
      document.removeEventListener("keydown", editModalKeyHandler);
      editModalKeyHandler = null;
    }
    document.getElementById("enh-ledger-edit-modal")?.remove();
  }

  function isGoTaxSuiteUi() {
    return Boolean(document.body && document.body.classList.contains("gotax-suite"));
  }

  function travelFieldLabels() {
    if (isGoTaxSuiteUi()) {
      return {
        overnightDays: "Work travel nights",
        travelAllowanceAmount: "Travel allowance amount (AUD)",
      };
    }
    return {
      overnightDays: "Living Away from Home days (LAFHA)",
      travelAllowanceAmount: "Travel / LAFHA amount (AUD)",
    };
  }

  function lookupMenuLabel(list, id) {
    if (!id) return "";
    const canonical =
      typeof globalThis.haulageCanonicalCategory === "function"
        ? globalThis.haulageCanonicalCategory(id)
        : id;
    const found = (list || []).find((item) => (item && item.id ? item.id : item) === canonical);
    if (found && found.label) return found.label;
    if (typeof globalThis.haulageOfficialCategoryLabel === "function") {
      const official = globalThis.haulageOfficialCategoryLabel(canonical);
      if (official) return official;
    }
    if (!found) return String(canonical || id).replace(/_/g, " ");
    return found.label || String(found.id || canonical).replace(/_/g, " ");
  }

  function categoryLabel(id) {
    try {
      const cats = (state.standards && state.standards.categories) || [];
      const special = (state.standards && state.standards.specialClaimCategories) || [];
      return lookupMenuLabel(cats.concat(special), id);
    } catch {
      return String(id || "").replace(/_/g, " ");
    }
  }

  function incomeTypeLabel(id) {
    try {
      return lookupMenuLabel((state.standards && state.standards.incomeTypes) || [], id);
    } catch {
      return String(id || "").replace(/_/g, " ");
    }
  }

  function expenseFieldDefs() {
    const fields = [
      { key: "date", label: "Date", kind: "date", required: true },
      { key: "category", label: "Category", kind: "category", required: true },
      { key: "amount", label: "Amount (AUD)", kind: "money", required: true, step: "0.01" },
      { key: "gstAmount", label: "GST (AUD)", kind: "money", step: "0.01" },
      { key: "vendor", label: "Vendor / business", kind: "text" },
      { key: "vendorAbn", label: "ABN", kind: "text", inputmode: "numeric" },
      { key: "description", label: "Description", kind: "text", wide: true },
      { key: "workUsePercent", label: "Work-use %", kind: "number", min: "0", max: "100", step: "1" },
      { key: "reimbursed", label: "Reimbursed", kind: "checkbox" },
      {
        key: "cashTransaction",
        label: "Cash transaction (Paid cash check for claim)",
        kind: "checkbox",
      },
      { key: "noReceipt", label: "No receipt", kind: "checkbox" },
      { key: "vendingMachine", label: "Vending machine", kind: "checkbox" },
      { key: "notes", label: "Notes", kind: "textarea", wide: true },
    ];
    if (!document.body.classList.contains("gotax-suite")) {
      fields.push(
        {
          key: "dieselLitres",
          label: "Diesel litres (fuel tax credit)",
          kind: "number",
          min: "0",
          step: "0.01",
        },
        {
          key: "fuelTaxCreditUse",
          label: "On-road or off-road (on_road / off_road)",
          kind: "text",
          placeholder: "on_road",
        }
      );
    }
    return fields;
  }

  function incomeFieldDefs() {
    const travel = travelFieldLabels();
    return [
      { key: "date", label: "Date", kind: "date", required: true },
      { key: "type", label: "Type", kind: "incomeType", required: true },
      { key: "amount", label: "Amount (AUD)", kind: "money", required: true, step: "0.01" },
      { key: "entity", label: "Entity / payer", kind: "text" },
      { key: "grossTotal", label: "Gross total", kind: "money", step: "0.01" },
      { key: "taxableIncome", label: "Taxable income", kind: "money", step: "0.01" },
      { key: "gstAmount", label: "GST", kind: "money", step: "0.01" },
      { key: "netPay", label: "Net pay", kind: "money", step: "0.01" },
      { key: "payPeriod", label: "Pay period", kind: "text", wide: true },
      {
        key: "overnightDays",
        label: travel.overnightDays,
        kind: "number",
        step: "1",
        min: "0",
        max: "31",
        placeholder: "e.g. 3",
      },
      {
        key: "travelAllowanceAmount",
        label: travel.travelAllowanceAmount,
        kind: "money",
        step: "0.01",
        min: "0",
        placeholder: "optional",
      },
      { key: "description", label: "Description", kind: "text", wide: true },
      { key: "summaryNotes", label: "Notes", kind: "textarea", wide: true },
    ];
  }

  function entryFieldValue(entry, field) {
    if (field.key === "entity") return entry.entity || entry.payer || "";
    if (field.key === "grossTotal") return entry.grossTotal ?? entry.amount ?? "";
    if (field.key === "taxableIncome") return entry.taxableIncome ?? entry.amount ?? "";
    if (field.key === "gstAmount") return entry.gstAmount ?? entry.gst ?? 0;
    if (field.key === "netPay") return entry.netPay ?? "";
    if (field.key === "workUsePercent") return entry.workUsePercent ?? 100;
    if (field.key === "overnightDays") return entry.overnightDays ?? "";
    if (field.key === "travelAllowanceAmount") return entry.travelAllowanceAmount ?? "";
    if (field.key === "dieselLitres") return entry.dieselLitres ?? (entry.fuelTaxCredit && entry.fuelTaxCredit.litres) ?? "";
    if (field.key === "fuelTaxCreditUse") {
      return entry.fuelTaxCreditUse || (entry.fuelTaxCredit && entry.fuelTaxCredit.use) || "";
    }
    if (field.kind === "checkbox") return Boolean(entry[field.key]);
    return entry[field.key] ?? "";
  }

  function previewFieldValue(entry, field) {
    const raw = entryFieldValue(entry, field);
    if (field.kind === "checkbox") return raw ? "Yes" : "No";
    if (raw === "" || raw == null) return "—";
    if (field.kind === "money") return fmtCurrency(raw);
    if (field.kind === "category") return categoryLabel(raw) || "—";
    if (field.kind === "incomeType") return incomeTypeLabel(raw) || "—";
    if (field.kind === "date") {
      const m = String(raw).match(/^(\d{4})-(\d{2})-(\d{2})/);
      if (m) return `${m[3]}/${m[2]}/${m[1]}`;
    }
    return String(raw);
  }

  function fieldControlHtml(field, value) {
    const req = field.required ? " required" : "";
    if (field.kind === "category") {
      return `<select name="${esc(field.key)}"${req}>${categoryOptionsHtml(value)}</select>`;
    }
    if (field.kind === "incomeType") {
      return `<select name="${esc(field.key)}"${req}>${incomeTypeOptionsHtml(value)}</select>`;
    }
    if (field.kind === "checkbox") {
      return `<input name="${esc(field.key)}" type="checkbox"${value ? " checked" : ""}>`;
    }
    if (field.kind === "textarea") {
      return `<textarea name="${esc(field.key)}" rows="3">${esc(value)}</textarea>`;
    }
    const type = field.kind === "date" ? "date" : field.kind === "money" || field.kind === "number" ? "number" : "text";
    const extra = [
      field.step ? `step="${field.step}"` : "",
      field.min != null ? `min="${field.min}"` : "",
      field.max != null ? `max="${field.max}"` : "",
      field.inputmode ? `inputmode="${field.inputmode}"` : "",
      field.placeholder ? `placeholder="${esc(field.placeholder)}"` : "",
    ]
      .filter(Boolean)
      .join(" ");
    return `<input name="${esc(field.key)}" type="${type}" ${extra}${req} value="${esc(value)}">`;
  }

  function selectedLedgerPayload(isExpense, form, selectedKeys) {
    const keys = new Set(selectedKeys);
    const payload = {};
    const el = (name) => form.querySelector(`[name="${name}"]`);
    const takeText = (name) => {
      if (!keys.has(name)) return;
      payload[name] = el(name)?.value ?? "";
    };
    const takeNumber = (name, emptyValue) => {
      if (!keys.has(name)) return;
      const raw = el(name)?.value;
      payload[name] = raw === "" || raw == null ? emptyValue : Number(raw);
    };
    const takeCheck = (name) => {
      if (!keys.has(name)) return;
      payload[name] = Boolean(el(name)?.checked);
    };

    if (isExpense) {
      takeText("date");
      takeText("category");
      takeNumber("amount", 0);
      takeNumber("gstAmount", 0);
      takeNumber("dieselLitres", null);
      takeText("fuelTaxCreditUse");
      takeText("vendor");
      takeText("vendorAbn");
      takeText("description");
      takeNumber("workUsePercent", 100);
      takeCheck("reimbursed");
      takeCheck("cashTransaction");
      takeCheck("noReceipt");
      takeCheck("vendingMachine");
      takeText("notes");
      return payload;
    }

    takeText("date");
    takeText("type");
    takeNumber("amount", 0);
    takeText("entity");
    if (keys.has("entity")) payload.payer = payload.entity;
    takeNumber("grossTotal", null);
    takeNumber("taxableIncome", null);
    takeNumber("gstAmount", 0);
    takeNumber("netPay", null);
    takeText("payPeriod");
    if (keys.has("overnightDays")) {
      const raw = el("overnightDays")?.value;
      if (raw === "" || raw == null) {
        payload.overnightDays = null;
      } else {
        payload.overnightDays = Math.round(Number(raw));
        payload.overnightDaysSource = "manual_edit";
      }
    }
    takeNumber("travelAllowanceAmount", null);
    takeText("description");
    takeText("summaryNotes");
    return payload;
  }

  function openEditModal(type, id, opts) {
    const entry = findEntry(type, id);
    if (!entry) {
      if (typeof toast === "function") toast("Entry not found — refresh and try again.");
      return;
    }
    if (entry.reconciled) {
      if (typeof toast === "function") {
        toast("This entry is reconciled and locked. Ask [REDACTED] to unlock it first.");
      }
      return;
    }
    closeEditModal();

    const isExpense = type === "expense";
    const title = isExpense ? "Edit expense" : "Edit income";
    const fieldDefs = isExpense ? expenseFieldDefs() : incomeFieldDefs();
    const preselect = Array.isArray(opts && opts.preselect) ? opts.preselect.filter(Boolean) : [];
    const selected = new Set(preselect);
    const drafts = {};
    let step = preselect.length ? "edit" : "pick";

    const modal = document.createElement("div");
    modal.id = "enh-ledger-edit-modal";
    modal.className = "enh-dup-modal enh-ledger-edit-modal";
    document.body.appendChild(modal);

    function selectedFields() {
      return fieldDefs.filter((field) => selected.has(field.key));
    }

    function currentValue(field) {
      if (Object.prototype.hasOwnProperty.call(drafts, field.key)) return drafts[field.key];
      return entryFieldValue(entry, field);
    }

    function captureDrafts() {
      const form = modal.querySelector("#enh-ledger-edit-form");
      if (!form) return;
      fieldDefs.forEach((field) => {
        const input = form.querySelector(`[name="${field.key}"]`);
        if (!input) return;
        drafts[field.key] = field.kind === "checkbox" ? input.checked : input.value;
      });
    }

    function originalControlValue(field) {
      const raw = entryFieldValue(entry, field);
      if (field.kind === "checkbox") return Boolean(raw);
      return String(raw ?? "");
    }

    function formControlValue(form, field) {
      const input = form.querySelector(`[name="${field.key}"]`);
      if (!input) return originalControlValue(field);
      if (field.kind === "checkbox") return Boolean(input.checked);
      return String(input.value ?? "");
    }

    function isEditorDirty() {
      const form = modal.querySelector("#enh-ledger-edit-form");
      if (!form) return false;
      return selectedFields().some((field) => formControlValue(form, field) !== originalControlValue(field));
    }

    function syncSaveBtn() {
      const btn = modal.querySelector("[data-edit-save]");
      if (!btn) return;
      const dirty = isEditorDirty();
      btn.disabled = !dirty;
      btn.classList.toggle("is-ready", dirty);
      btn.setAttribute("aria-disabled", dirty ? "false" : "true");
    }

    function syncPickerUi() {
      modal.querySelectorAll("[data-edit-field]").forEach((box) => {
        const row = box.closest(".enh-ledger-edit-pick");
        if (row) row.classList.toggle("is-on", box.checked);
      });
      const n = selected.size;
      const count = modal.querySelector("[data-edit-count]");
      if (count) {
        count.textContent = n
          ? `${n} field${n === 1 ? "" : "s"} selected`
          : "Select at least one field to continue";
      }
      const go = modal.querySelector("[data-edit-continue]");
      if (go) go.disabled = n === 0;
    }

    function paint() {
      const chosen = selectedFields();
      const cardClass = `enh-dup-card enh-ledger-edit-card${
        step === "edit" && chosen.length === 1 ? " is-single" : ""
      }`;
      if (step === "pick") {
        modal.innerHTML = `
          <div class="enh-dup-backdrop" data-edit-close></div>
          <div class="${cardClass}" role="dialog" aria-modal="true" aria-labelledby="enh-ledger-edit-title">
            <div class="enh-ledger-edit-head">
              <h3 id="enh-ledger-edit-title">${esc(title)}</h3>
              <p class="muted">Tick the fields you want to change. Current values stay on the rest.</p>
            </div>
            <div class="enh-ledger-edit-body">
              <div class="enh-ledger-edit-toolbar">
                <button type="button" class="btn secondary small" data-edit-select-all>Select all</button>
                <button type="button" class="btn secondary small" data-edit-select-none>Clear</button>
              </div>
              <div class="enh-ledger-edit-picker" role="group" aria-label="Fields to edit">
                ${fieldDefs
                  .map((field) => {
                    const on = selected.has(field.key);
                    return `<label class="enh-ledger-edit-pick${on ? " is-on" : ""}">
                      <input type="checkbox" data-edit-field="${esc(field.key)}"${on ? " checked" : ""}>
                      <span>
                        <strong>${esc(field.label)}</strong>
                        <em>${esc(previewFieldValue(entry, field))}</em>
                      </span>
                    </label>`;
                  })
                  .join("")}
              </div>
            </div>
            <div class="enh-ledger-edit-foot">
              <p class="muted small enh-ledger-edit-count" data-edit-count></p>
              <div class="enh-dup-actions">
                <button type="button" class="btn secondary" data-edit-close>Cancel</button>
                <button type="button" class="btn ledger-edit-continue" data-edit-continue>Continue</button>
              </div>
            </div>
          </div>
        `;
        syncPickerUi();
        const first = modal.querySelector("[data-edit-field]");
        if (first) first.focus();
        return;
      }

      const fieldsHtml = chosen
        .map((field) => {
          const value = currentValue(field);
          const cls = [
            field.kind === "checkbox" ? "enh-edit-check" : "",
            field.wide ? "enh-edit-wide" : "",
          ]
            .filter(Boolean)
            .join(" ");
          const control = fieldControlHtml(field, value);
          if (field.kind === "checkbox") {
            return `<label class="${cls}">${control} ${esc(field.label)}</label>`;
          }
          return `<label class="${cls}">${esc(field.label)}${control}</label>`;
        })
        .join("");

      modal.innerHTML = `
        <div class="enh-dup-backdrop" data-edit-close></div>
        <div class="${cardClass}" role="dialog" aria-modal="true" aria-labelledby="enh-ledger-edit-title">
          <div class="enh-ledger-edit-head">
            <h3 id="enh-ledger-edit-title">${esc(title)}</h3>
            <p class="muted">Editing ${chosen.length} field${chosen.length === 1 ? "" : "s"}. Photo links stay attached.</p>
          </div>
          <form id="enh-ledger-edit-form" class="enh-ledger-edit-body">
            <div class="enh-ledger-edit-form" data-count="${chosen.length}">${fieldsHtml}</div>
          </form>
          <div class="enh-ledger-edit-foot">
            <p class="enh-edit-error muted" hidden></p>
            <div class="enh-dup-actions">
              <button type="button" class="btn secondary" data-edit-back>Change fields</button>
              <button type="button" class="btn secondary" data-edit-close>Cancel</button>
              <button type="submit" class="btn ledger-edit-save-btn" data-edit-save form="enh-ledger-edit-form" disabled>Save changes</button>
            </div>
          </div>
        </div>
      `;
      syncSaveBtn();
      const firstInput = modal.querySelector("#enh-ledger-edit-form input, #enh-ledger-edit-form select, #enh-ledger-edit-form textarea");
      if (firstInput) firstInput.focus();
    }

    modal.addEventListener("click", (ev) => {
      if (ev.target.closest("[data-edit-close]")) {
        closeEditModal();
        return;
      }
      if (ev.target.closest("[data-edit-select-all]")) {
        fieldDefs.forEach((field) => selected.add(field.key));
        modal.querySelectorAll("[data-edit-field]").forEach((box) => {
          box.checked = true;
        });
        syncPickerUi();
        return;
      }
      if (ev.target.closest("[data-edit-select-none]")) {
        selected.clear();
        modal.querySelectorAll("[data-edit-field]").forEach((box) => {
          box.checked = false;
        });
        syncPickerUi();
        return;
      }
      if (ev.target.closest("[data-edit-continue]")) {
        if (!selected.size) return;
        step = "edit";
        paint();
        return;
      }
      if (ev.target.closest("[data-edit-back]")) {
        captureDrafts();
        step = "pick";
        paint();
      }
    });

    modal.addEventListener("input", (ev) => {
      if (ev.target.closest("#enh-ledger-edit-form")) syncSaveBtn();
    });

    modal.addEventListener("change", (ev) => {
      const box = ev.target.closest("[data-edit-field]");
      if (box) {
        const key = box.getAttribute("data-edit-field");
        if (box.checked) selected.add(key);
        else selected.delete(key);
        syncPickerUi();
        return;
      }
      if (ev.target.closest("#enh-ledger-edit-form")) syncSaveBtn();
    });

    modal.addEventListener("submit", async (ev) => {
      if (ev.target.id !== "enh-ledger-edit-form") return;
      ev.preventDefault();
      if (!isEditorDirty()) {
        syncSaveBtn();
        return;
      }
      const form = ev.target;
      const payload = selectedLedgerPayload(isExpense, form, selected);
      const submitBtn = modal.querySelector("[data-edit-save]");
      const errEl = modal.querySelector(".enh-edit-error");
      if (submitBtn) submitBtn.disabled = true;
      if (errEl) {
        errEl.hidden = true;
        errEl.textContent = "";
      }
      try {
        const res = await fetch(`${apiBase()}/${isExpense ? "expenses" : "income"}/${id}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Could not save changes.");
        closeEditModal();
        if (typeof toast === "function") toast(isExpense ? "Expense updated" : "Income updated");
        if (typeof window.haulageReleaseLedgerRefresh === "function") window.haulageReleaseLedgerRefresh();
        window.__haulageForceLiveRefresh = true;
        window.__haulageLiveRecords = true;
        if (typeof refreshAll === "function") await refreshAll();
        if (typeof window.haulageRefreshOvernightDays === "function") {
          void window.haulageRefreshOvernightDays();
        }
      } catch (err) {
        if (errEl) {
          errEl.textContent = err.message || "Save failed.";
          errEl.hidden = false;
        } else if (typeof toast === "function") toast(err.message);
      } finally {
        syncSaveBtn();
      }
    });

    editModalKeyHandler = (ev) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      closeEditModal();
    };
    document.addEventListener("keydown", editModalKeyHandler);
    paint();
  }

  function syncCarExpenseLedgerFromMain() {
    const source = document.getElementById("expense-list");
    const host = document.getElementById("car-expense-list");
    const summary = document.getElementById("car-expense-list-summary");
    if (!source || !host) return;

    const table = source.querySelector("table.expense-ledger");
    if (!table) {
      const empty = `<p class="muted">No car expenses yet — save a car claim above.</p>`;
      if (host.innerHTML !== empty) host.innerHTML = empty;
      if (summary) summary.textContent = "0 car claims";
      return;
    }

    const clone = table.cloneNode(true);
    let carCount = 0;
    let carSum = 0;
    let carDeductible = 0;
    clone.querySelectorAll("tbody tr[data-expense-id]").forEach((tr) => {
      const id = tr.getAttribute("data-expense-id");
      const isDraft = id === "__draft__" || tr.classList.contains("draft-row");
      if (isDraft) {
        const draftCat = (document.getElementById("expense-category") || {}).value || "";
        if (!CAR_CLAIM_IDS.has(draftCat)) tr.remove();
        return;
      }
      const entry = findEntry("expense", id);
      if (!entryMatchesCategoryScope(entry, "car")) {
        tr.remove();
        return;
      }
      carCount += 1;
      const amount = Number(entry.amount) || 0;
      carSum += amount;
      if (entry.category === "vehicle_car" && entry.method === "cents_per_km") {
        carDeductible += amount;
      } else {
        const pct =
          entry.workUsePercent != null
            ? Math.min(100, Math.max(0, Number(entry.workUsePercent)))
            : 100;
        carDeductible += amount * (pct / 100);
      }
    });

    // Drop the period-total row; FY/week filter updates the running-total row.
    const periodRow = clone.querySelector("tfoot tr:not(.running-total-row)");
    if (periodRow) periodRow.remove();

    if (!clone.querySelector("tbody tr[data-expense-id]")) {
      const empty = `<p class="muted">No car expenses yet — save a car claim above.</p>`;
      if (host.innerHTML !== empty) host.innerHTML = empty;
      if (summary) summary.textContent = "0 car claims";
      return;
    }

    const html = clone.outerHTML;
    if (host.dataset.syncHtml !== html) {
      host.dataset.syncHtml = html;
      host.innerHTML = html;
      host.querySelectorAll("[data-del-expense]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          try {
            const res = await fetch(`${apiBase()}/expenses/${btn.dataset.delExpense}`, {
              method: "DELETE",
              credentials: "same-origin",
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || "Could not delete expense.");
            if (typeof toast === "function") toast("Expense deleted");
            if (typeof refreshAll === "function") await refreshAll();
          } catch (err) {
            if (typeof toast === "function") toast(err.message || "Delete failed");
          }
        });
      });
      host.querySelectorAll("[data-view-receipt]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const open = globalThis.openReceiptViewer;
          if (typeof open === "function") open(btn.dataset.viewReceipt);
        });
      });
    }
    if (summary) {
      const dedLabel = fmtCurrency(Math.round(carDeductible * 100) / 100);
      summary.textContent =
        carCount === 0
          ? "0 car claims"
          : `${carCount} car claim${carCount === 1 ? "" : "s"} · ${fmtCurrency(carSum)} gross · ~${dedLabel} deductible (work use)`;
    }
  }

  function enhance(cfg) {
    if (cfg.key === "car-expense") syncCarExpenseLedgerFromMain();
    bindReconcileEvents(cfg);
    injectReconcileColumn(cfg);
    ensureReconcileButton(cfg);
    ensureRefreshButton(cfg);
    ensureRepairVendorsButton(cfg);
    ensureFyPicker(cfg);
    ensureMonthPicker(cfg);
    ensureWeekPicker(cfg);
    applyLedgerFilters(cfg);
    hideOutsidePeriodTags(cfg);
    injectCashTags(cfg);
    injectEditButtons(cfg);
    injectAttachReceiptButtons(cfg);
    bindAttachReceiptClicks(cfg);
    decorateReconciledRows(cfg);
    updateReconcileButton(cfg);
  }

  function start() {
    let bound = false;
    for (const cfg of LEDGERS) {
      const list = document.getElementById(cfg.listId);
      if (!list) continue;
      bound = true;
      const mo = new MutationObserver(() => {
        if (cfg.key === "expense") {
          syncCarExpenseLedgerFromMain();
          const car = LEDGERS.find((c) => c.key === "car-expense");
          if (car) enhance(car);
        }
        enhance(cfg);
      });
      mo.observe(list, { childList: true });
      enhance(cfg);
    }
    if (bound) {
      let ticks = 0;
      const iv = setInterval(() => {
        ticks += 1;
        syncCarExpenseLedgerFromMain();
        for (const cfg of LEDGERS) enhance(cfg);
        if (ticks >= 10) clearInterval(iv);
      }, 400);
    }

    document.addEventListener("click", (e) => {
      const locked = e.target.closest(".is-locked[data-edit-expense], .is-locked[data-edit-income], .is-locked[data-del-expense], .is-locked[data-del-income]");
      if (locked) {
        e.preventDefault();
        e.stopPropagation();
        if (typeof toast === "function") {
          toast("This entry is reconciled and locked. Ask Haulage_Admin to unlock it first.");
        }
        return;
      }
      const exp = e.target.closest("[data-edit-expense]");
      if (exp) {
        e.preventDefault();
        openEditModal("expense", exp.getAttribute("data-edit-expense"));
        return;
      }
      const inc = e.target.closest("[data-edit-income]");
      if (inc) {
        e.preventDefault();
        const preselect = inc.classList.contains("overnight-edit-btn")
          ? ["overnightDays", "travelAllowanceAmount"]
          : null;
        openEditModal("income", inc.getAttribute("data-edit-income"), { preselect });
      }
    });

    // Serialize ledger deletes so rapid clicks cannot hit a reflowed row or
    // let an older /records response put a deleted line back on screen.
    let ledgerDeleteChain = Promise.resolve();
    const ledgerDeletesQueued = new Set();

    async function refreshLedgerFromServer() {
      if (typeof window.haulageReleaseLedgerRefresh === "function") {
        window.haulageReleaseLedgerRefresh();
      }
      window.__haulageBlockRefreshAll = 0;
      window.__haulageSkipNextRefreshAll = false;
      window.__haulageQuietUntil = 0;
      window.__haulageForceLiveRefresh = true;
      window.__haulageLiveRecords = true;
      if (typeof renderExpenseList === "function") {
        try {
          renderExpenseList();
        } catch {
          /* full refresh still runs */
        }
      }
      if (typeof renderIncomeList === "function") {
        try {
          renderIncomeList();
        } catch {
          /* full refresh still runs */
        }
      }
      if (typeof renderReceiptGallery === "function") {
        try {
          renderReceiptGallery();
        } catch {
          /* gallery counts refresh with records */
        }
      }
      if (typeof refreshAll === "function") await refreshAll();
      else if (typeof window.refreshAll === "function") await window.refreshAll();
    }

    async function runSerializedLedgerDelete(kind, id, button) {
      const path = kind === "income" ? "income" : "expenses";
      try {
        if (typeof window.haulageReleaseLedgerRefresh === "function") {
          window.haulageReleaseLedgerRefresh();
        }
        const res = await fetch(`${apiBase()}/${path}/${encodeURIComponent(id)}`, {
          method: "DELETE",
          credentials: "same-origin",
        });
        const data = await res.json().catch(() => ({}));
        const gone =
          res.ok ||
          data.alreadyDeleted ||
          res.status === 404 ||
          /already deleted/i.test(String(data.error || ""));
        if (!gone) throw new Error(data.error || "Could not delete");
        if (typeof window.haulageDropLedgerRow === "function") {
          window.haulageDropLedgerRow(kind, id);
        }
        if (typeof toast === "function") {
          toast(kind === "income" ? "Income deleted" : "Expense deleted");
        }
        await refreshLedgerFromServer();
      } catch (err) {
        if (button) {
          button.disabled = false;
          button.removeAttribute("aria-busy");
        }
        const row = button && button.closest ? button.closest("tr") : null;
        if (row) row.classList.remove("is-deleting");
        if (typeof toast === "function") toast((err && err.message) || "Could not delete");
        try {
          await refreshLedgerFromServer();
        } catch {
          /* keep the error toast */
        }
      } finally {
        ledgerDeletesQueued.delete(`${kind}:${id}`);
      }
    }

    document.addEventListener(
      "click",
      (e) => {
        const del = e.target.closest("[data-del-expense], [data-del-income]");
        if (!del || del.classList.contains("is-locked")) return;
        const isExpense = del.hasAttribute("data-del-expense");
        const id = isExpense ? del.getAttribute("data-del-expense") : del.getAttribute("data-del-income");
        if (!id) return;
        const kind = isExpense ? "expense" : "income";
        const entry = findEntry(kind, id);
        if (entry && entry.reconciled) {
          e.preventDefault();
          e.stopImmediatePropagation();
          if (typeof toast === "function") {
            toast("This entry is reconciled and cannot be deleted. Ask Haulage_Admin to unlock it first.");
          }
          return;
        }
        e.preventDefault();
        e.stopImmediatePropagation();
        const key = `${kind}:${id}`;
        if (del.disabled || ledgerDeletesQueued.has(key)) return;
        del.disabled = true;
        del.setAttribute("aria-busy", "true");
        const row = del.closest("tr");
        if (row) row.classList.add("is-deleting");
        ledgerDeletesQueued.add(key);
        ledgerDeleteChain = ledgerDeleteChain
          .then(() => runSerializedLedgerDelete(kind, id, del))
          .catch(() => {});
      },
      true
    );

    // Monday rollover: switch expense ledger onto the new week entry.
    window.addEventListener("haulage:new-week", (ev) => {
      const startIso = ev.detail && ev.detail.weekStart;
      if (!startIso) return;
      setWeekFilter("expense", startIso);
      const expenseCfg = LEDGERS.find((c) => c.type === "expense");
      if (expenseCfg) enhance(expenseCfg);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();

/* --- Monday week rollover -------------------------------------------------
 * When the local calendar advances to a new Monday, open an empty week slot
 * (haulage-started-weeks) and point expense ledger + gallery filters there.
 * Does not invent blank expense rows — the "entry" is the week dropdown slot.
 */
(function () {
  "use strict";

  const weeks = globalThis.HaulageWeeks;
  if (!weeks) return;

  const {
    currentWeekStart,
    weekEndSunday,
    weekLabel,
    registerStartedWeek,
    getActiveWeekStart,
    setActiveWeekStart,
    fyForDate,
    weeksElapsedInFinancialYear,
  } = weeks;

  function announce(startIso) {
    const label = weekLabel(startIso, weekEndSunday(startIso));
    const msg = `New week started (${label}). Expense views are set to this week — add your first entry when ready.`;
    if (typeof window.toast === "function") window.toast(msg);
  }

  function seedElapsedWeeks(now = new Date()) {
    const fy = typeof fyForDate === "function" ? fyForDate(weeks.toIsoLocal(now)) : null;
    if (!fy || typeof weeksElapsedInFinancialYear !== "function") return;
    for (const slot of weeksElapsedInFinancialYear(fy, now)) {
      if (slot && slot.start) registerStartedWeek(slot.start);
    }
  }

  function checkRollover() {
    if (document.body && document.body.classList.contains("gotax-suite")) {
      try {
        if (!localStorage.getItem("haulage-ledger-week-expense")) {
          localStorage.setItem("haulage-ledger-week-expense", "all");
        }
      } catch {
        /* ignore */
      }
      return;
    }
    const thisMon = currentWeekStart();
    if (!thisMon) return;
    const prev = getActiveWeekStart();
    seedElapsedWeeks();
    registerStartedWeek(thisMon);
    if (prev === thisMon) return;

    const rolledFromPriorWeek = Boolean(prev);
    setActiveWeekStart(thisMon);

    try {
      localStorage.setItem("haulage-ledger-week-expense", thisMon);
      // Keep the photo gallery on All weeks so older receipts stay visible.
      localStorage.setItem("haulage-gallery-week-expense", "all");
    } catch {
      /* ignore */
    }

    window.dispatchEvent(
      new CustomEvent("haulage:new-week", { detail: { weekStart: thisMon } })
    );

    if (rolledFromPriorWeek) announce(thisMon);
  }

  function start() {
    checkRollover();
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") checkRollover();
    });
    window.addEventListener("focus", () => checkRollover());
    setInterval(checkRollover, 60_000);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();

/* --- Allowance caps: segmented ATO tallies + day/week/month (AEST) ---------
 * Replaces the static list in #allowance-caps. Caps follow the selected FY via
 * summary.allowances (TD 2021/6 … TD 2026/4). Taxation Hub band-1 example for
 * 2025-26 (TD 2025/4 Table 5): meals $128 + overtime meal $38.65 +
 * accommodation $138 + incidentals $24.25 = $328.90. Go Taxation Suite uses
 * Tables 1–3 capital-city amounts (Melbourne representative) and does not mix
 * in the truck-driver table or overtime into the overnight daily total.
 * Shows roaming spend per segment under the grand total, with day / week /
 * month period views and per-day breakdowns.
 * Logic: lib/allowance-tally.js (loaded via /api when unavailable in browser —
 * duplicated thin client helpers below call the same shapes).
 */
(function () {
  "use strict";

  const AEST_TZ = "Australia/Sydney";
  const PERIOD_KEY = "haulage-allowance-period";
  const DAY_KEY = "haulage-allowance-day";
  const WEEK_KEY = "haulage-allowance-week";
  const MONTH_KEY = "haulage-allowance-month";

  // In-browser copy of lib/allowance-tally.js (no bundler). Keep in sync.
  function num(n) {
    const x = Number(n);
    return Number.isFinite(x) ? x : 0;
  }
  function round2(n) {
    return Math.round(num(n) * 100) / 100;
  }
  function buildSegments(allowances) {
    const meals =
      (allowances && (allowances.workTravelMealsDaily || allowances.truckDriverMealsDaily)) || {};
    const travel = (allowances && allowances.domesticTravelCaps) || {};
    const breakfast = num(meals.breakfast && meals.breakfast.cap);
    const lunch = num(meals.lunch && meals.lunch.cap);
    const dinner = num(meals.dinner && meals.dinner.cap);
    const mealsCombined = round2(breakfast + lunch + dinner);
    const ordinary =
      (allowances && allowances.travelKind === "ordinary_employee") ||
      (allowances && allowances.dailyTravelTotal != null) ||
      Boolean(allowances && allowances.workTravelMealsDaily);
    return [
      { id: "breakfast", label: "Breakfast", group: "meals", cap: breakfast, spendIds: ["meals_breakfast"] },
      { id: "lunch", label: "Lunch", group: "meals", cap: lunch, spendIds: ["meals_lunch"] },
      { id: "dinner", label: "Dinner", group: "meals", cap: dinner, spendIds: ["meals_dinner"] },
      {
        id: "meals_combined",
        label: "Food/meals (Daily)",
        group: "meals",
        cap: mealsCombined,
        spendIds: ["meals"],
        sharesMealPool: true,
      },
      {
        id: "overtime_meals",
        label: ordinary ? "Overtime meal (separate)" : "Overtime meal",
        group: ordinary ? "overtime" : "other",
        excludeFromDaily: ordinary,
        cap: num(allowances && allowances.overtimeMealCap),
        spendIds: ["overtime_meals"],
      },
      {
        id: "accommodation",
        label: "Accommodation",
        group: "other",
        cap: num(travel.accommodation),
        spendIds: ["accommodation"],
      },
      {
        id: "incidentals",
        label: "Incidentals",
        group: "other",
        cap: num(travel.incidentals),
        spendIds: ["incidentals"],
      },
    ];
  }
  function dailyAllowanceTotal(allowances) {
    if (allowances && allowances.dailyTravelTotal != null && Number.isFinite(Number(allowances.dailyTravelTotal))) {
      return round2(Number(allowances.dailyTravelTotal));
    }
    const segments = buildSegments(allowances);
    const mealsCap = (segments.find((s) => s.id === "meals_combined") || {}).cap || 0;
    const other = segments
      .filter((s) => s.group === "other")
      .reduce((sum, s) => sum + num(s.cap), 0);
    return round2(mealsCap + other);
  }
  function spendForIds(expenses, spendIds, dateIso) {
    const ids = new Set(spendIds);
    return round2(
      (expenses || [])
        .filter((e) => ids.has(e.category) && String(e.date || "").slice(0, 10) === dateIso)
        .reduce((sum, e) => sum + num(e.amount), 0)
    );
  }
  function tallyDay(expenses, allowances, dateIso) {
    const segments = buildSegments(allowances);
    const dailyAllow = dailyAllowanceTotal(allowances);
    const mealPoolCap = (segments.find((s) => s.id === "meals_combined") || {}).cap || 0;
    const rows = segments.map((seg) => {
      const spend = spendForIds(expenses, seg.spendIds, dateIso);
      return {
        id: seg.id,
        label: seg.label,
        group: seg.group,
        sharesMealPool: Boolean(seg.sharesMealPool),
        excludeFromDaily: Boolean(seg.excludeFromDaily),
        cap: seg.cap,
        spend,
        remaining: round2(seg.cap - spend),
        over: spend > seg.cap && seg.cap > 0,
      };
    });
    const mealPoolSpend = round2(
      rows.filter((r) => r.group === "meals").reduce((s, r) => s + r.spend, 0)
    );
    const spend = round2(
      rows.filter((r) => !r.excludeFromDaily).reduce((s, r) => s + r.spend, 0)
    );
    return {
      date: dateIso,
      dailyAllow,
      spend,
      remaining: round2(dailyAllow - spend),
      over: spend > dailyAllow,
      mealPoolCap,
      mealPoolSpend,
      mealPoolOver: mealPoolSpend > mealPoolCap && mealPoolCap > 0,
      segments: rows,
    };
  }
  function eachIsoDate(startIso, endIso) {
    const out = [];
    if (!startIso || !endIso) return out;
    const [ys, ms, ds] = startIso.split("-").map(Number);
    const [ye, me, de] = endIso.split("-").map(Number);
    const cur = new Date(Date.UTC(ys, ms - 1, ds));
    const end = new Date(Date.UTC(ye, me - 1, de));
    while (cur <= end) {
      out.push(cur.toISOString().slice(0, 10));
      cur.setUTCDate(cur.getUTCDate() + 1);
    }
    return out;
  }
  function monthBounds(yearMonth) {
    const [y, m] = String(yearMonth || "")
      .split("-")
      .map(Number);
    if (!y || !m) return null;
    const start = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-01`;
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const end = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(last).padStart(2, "0")}`;
    return { start, end };
  }
  function tallyPeriod(expenses, allowances, dates) {
    const days = (dates || []).map((d) => tallyDay(expenses, allowances, d));
    const dailyAllow = days[0] ? days[0].dailyAllow : dailyAllowanceTotal(allowances);
    const periodAllow = round2(dailyAllow * days.length);
    const spend = round2(days.reduce((s, d) => s + d.spend, 0));
    const segmentMap = new Map();
    for (const day of days) {
      for (const seg of day.segments) {
        const prev = segmentMap.get(seg.id) || {
          id: seg.id,
          label: seg.label,
          group: seg.group,
          sharesMealPool: seg.sharesMealPool,
          excludeFromDaily: seg.excludeFromDaily,
          dailyCap: seg.cap,
          spend: 0,
        };
        prev.spend = round2(prev.spend + seg.spend);
        segmentMap.set(seg.id, prev);
      }
    }
    return {
      dates,
      dayCount: days.length,
      dailyAllow,
      periodAllow,
      spend,
      remaining: round2(periodAllow - spend),
      over: spend > periodAllow,
      segments: [...segmentMap.values()],
      days,
    };
  }

  let midnightTimer = null;
  let lastSignature = "";
  let ui = {
    period: localStorage.getItem(PERIOD_KEY) || "day",
    day: localStorage.getItem(DAY_KEY) || "",
    week: localStorage.getItem(WEEK_KEY) || "",
    month: localStorage.getItem(MONTH_KEY) || "",
  };

  const money = (n) =>
    new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(n) || 0);

  function aestParts(date = new Date()) {
    const fmt = new Intl.DateTimeFormat("en-AU", {
      timeZone: AEST_TZ,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    const out = {};
    for (const p of fmt.formatToParts(date)) {
      if (p.type !== "literal") out[p.type] = p.value;
    }
    return out;
  }

  function aestIsoOf(date = new Date()) {
    const p = aestParts(date);
    return `${p.year}-${p.month}-${p.day}`;
  }

  function msUntilNextAestMidnight() {
    const today = aestIsoOf();
    let lo = 0;
    let hi = 26 * 60 * 60 * 1000;
    const now = Date.now();
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (aestIsoOf(new Date(now + mid)) === today) lo = mid + 1;
      else hi = mid;
    }
    return Math.max(lo, 1000);
  }

  function fmtDayLabel(iso) {
    if (!iso) return "—";
    const [y, m, d] = iso.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return new Intl.DateTimeFormat("en-AU", {
      timeZone: "UTC",
      weekday: "short",
      day: "2-digit",
      month: "short",
    }).format(dt);
  }

  function weekStartMonday(iso) {
    if (globalThis.HaulageWeeks && typeof globalThis.HaulageWeeks.weekStartMonday === "function") {
      return globalThis.HaulageWeeks.weekStartMonday(iso);
    }
    const [y, m, d] = String(iso).split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    const day = dt.getUTCDay(); // 0 Sun
    const diff = day === 0 ? -6 : 1 - day;
    dt.setUTCDate(dt.getUTCDate() + diff);
    return dt.toISOString().slice(0, 10);
  }

  function addDaysIso(iso, n) {
    const [y, m, d] = iso.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    dt.setUTCDate(dt.getUTCDate() + n);
    return dt.toISOString().slice(0, 10);
  }

  function records() {
    try {
      return {
        expenses: (state.records && state.records.expenses) || [],
        allowances: (state.summary && state.summary.allowances) || {},
      };
    } catch {
      return { expenses: [], allowances: {} };
    }
  }

  function dataSignature() {
    const { expenses, allowances } = records();
    return JSON.stringify({
      period: ui.period,
      day: ui.day,
      week: ui.week,
      month: ui.month,
      today: aestIsoOf(),
      n: expenses.length,
      last: expenses[0] && (expenses[0].id || expenses[0].amount || expenses[0].date),
      allow: dailyAllowanceTotal(allowances),
    });
  }

  function recentDays(n = 45) {
    const today = aestIsoOf();
    const out = [];
    for (let i = 0; i < n; i += 1) out.push(addDaysIso(today, -i));
    return out;
  }

  function recentWeeks(n = 16) {
    const today = aestIsoOf();
    let start = weekStartMonday(today);
    const out = [];
    for (let i = 0; i < n; i += 1) {
      out.push(start);
      start = addDaysIso(start, -7);
    }
    return out;
  }

  function recentMonths(n = 12) {
    const today = aestIsoOf();
    let [y, m] = today.split("-").map(Number);
    const out = [];
    for (let i = 0; i < n; i += 1) {
      out.push(`${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}`);
      m -= 1;
      if (m < 1) {
        m = 12;
        y -= 1;
      }
    }
    return out;
  }

  function selectedDates() {
    const today = aestIsoOf();
    if (ui.period === "week") {
      const start = ui.week || weekStartMonday(today);
      return eachIsoDate(start, addDaysIso(start, 6));
    }
    if (ui.period === "month") {
      const ym = ui.month || today.slice(0, 7);
      const bounds = monthBounds(ym);
      return bounds ? eachIsoDate(bounds.start, bounds.end) : [today];
    }
    return [ui.day || today];
  }

  function statusTag(over, spend) {
    if (over) return ' <span class="tag amber">over</span>';
    if (spend > 0) return ' <span class="tag green">within</span>';
    return "";
  }

  function segmentRowsHtml(segments) {
    return segments
      .map((seg) => {
        const over = Boolean(seg.over);
        return `<div class="cap-row allowance-segment${over ? " is-over" : ""}">
          <span>${esc(seg.label)}</span>
          <span class="${over ? "amount-over" : ""}">${money(seg.spend)} <small class="muted">/ ${money(seg.cap)}</small></span>
        </div>`;
      })
      .join("");
  }

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function dayBreakdownHtml(days) {
    const withSpend = days.filter((d) => d.spend > 0);
    const list = withSpend.length ? withSpend : days.slice(0, 1);
    return list
      .map((day) => {
        const tag = statusTag(day.over, day.spend);
        const segs = day.segments
          .filter((s) => s.spend > 0)
          .map(
            (s) =>
              `<div class="cap-row allowance-segment nested">
                <span>${esc(s.label)}</span>
                <span>${money(s.spend)} <small class="muted">/ ${money(s.cap)}</small></span>
              </div>`
          )
          .join("");
        return `<details class="allowance-day" ${day.spend > 0 ? "open" : ""}>
          <summary>
            <span>${esc(fmtDayLabel(day.date))} <small class="muted">${esc(day.date)}</small></span>
            <span>${money(day.spend)} / ${money(day.dailyAllow)}${tag}</span>
          </summary>
          <div class="allowance-day-body">
            ${segs || `<p class="muted">No allowance-category spend this day.</p>`}
            <div class="cap-row">
              <span>${day.over ? "Over" : "Remaining"}</span>
              <span class="${day.over ? "amount-over" : "amount-under"}">${money(Math.abs(day.remaining))}</span>
            </div>
          </div>
        </details>`;
      })
      .join("");
  }

  function controlsHtml(today) {
    const period = ui.period || "day";
    const dayOpts = recentDays()
      .map((d) => {
        const sel = (ui.day || today) === d ? " selected" : "";
        const label = d === today ? `${fmtDayLabel(d)} (today)` : fmtDayLabel(d);
        return `<option value="${esc(d)}"${sel}>${esc(label)}</option>`;
      })
      .join("");
    const weekOpts = recentWeeks()
      .map((w) => {
        const end = addDaysIso(w, 6);
        const sel = (ui.week || weekStartMonday(today)) === w ? " selected" : "";
        return `<option value="${esc(w)}"${sel}>${esc(fmtDayLabel(w))} – ${esc(fmtDayLabel(end))}</option>`;
      })
      .join("");
    const monthOpts = recentMonths()
      .map((ym) => {
        const sel = (ui.month || today.slice(0, 7)) === ym ? " selected" : "";
        const [y, m] = ym.split("-");
        const label = new Intl.DateTimeFormat("en-AU", {
          month: "long",
          year: "numeric",
          timeZone: "UTC",
        }).format(new Date(Date.UTC(Number(y), Number(m) - 1, 1)));
        return `<option value="${esc(ym)}"${sel}>${esc(label)}</option>`;
      })
      .join("");

    const second =
      period === "week"
        ? `<label class="allowance-scope">Week
            <select id="allowance-week-select" aria-label="Allowance week">${weekOpts}</select>
          </label>`
        : period === "month"
          ? `<label class="allowance-scope">Month
              <select id="allowance-month-select" aria-label="Allowance month">${monthOpts}</select>
            </label>`
          : `<label class="allowance-scope">Day
              <select id="allowance-day-select" aria-label="Allowance day">${dayOpts}</select>
            </label>`;

    return `<div class="allowance-period-row">
      <label class="allowance-scope">Show
        <select id="allowance-period-select" aria-label="Allowance period">
          <option value="day"${period === "day" ? " selected" : ""}>Day</option>
          <option value="week"${period === "week" ? " selected" : ""}>Week</option>
          <option value="month"${period === "month" ? " selected" : ""}>Month</option>
        </select>
      </label>
      ${second}
    </div>`;
  }

  function scheduleMidnightReset(container) {
    if (midnightTimer) {
      clearTimeout(midnightTimer);
      midnightTimer = null;
    }
    midnightTimer = setTimeout(() => {
      midnightTimer = null;
      if (container.isConnected) {
        lastSignature = "";
        render(container, true);
        scheduleMidnightReset(container);
      }
    }, msUntilNextAestMidnight());
  }

  function wireControls(container) {
    const periodEl = container.querySelector("#allowance-period-select");
    const dayEl = container.querySelector("#allowance-day-select");
    const weekEl = container.querySelector("#allowance-week-select");
    const monthEl = container.querySelector("#allowance-month-select");
    periodEl?.addEventListener("change", () => {
      ui.period = periodEl.value || "day";
      localStorage.setItem(PERIOD_KEY, ui.period);
      lastSignature = "";
      render(container, true);
    });
    dayEl?.addEventListener("change", () => {
      ui.day = dayEl.value || "";
      localStorage.setItem(DAY_KEY, ui.day);
      lastSignature = "";
      render(container, true);
    });
    weekEl?.addEventListener("change", () => {
      ui.week = weekEl.value || "";
      localStorage.setItem(WEEK_KEY, ui.week);
      lastSignature = "";
      render(container, true);
    });
    monthEl?.addEventListener("change", () => {
      ui.month = monthEl.value || "";
      localStorage.setItem(MONTH_KEY, ui.month);
      lastSignature = "";
      render(container, true);
    });
  }

  function renderWorkSnapshot(container, allowances) {
    const snap = (allowances && allowances.workSnapshot) || {};
    const occ = snap.occupation && (snap.occupation.label || snap.occupation.name);
    const cats = Array.isArray(snap.topCategories) ? snap.topCategories : [];
    const hints = Array.isArray(snap.deductionHints) ? snap.deductionHints : [];
    container.closest(".gotax-allowance-panel")?.querySelector(".panel-header h2") &&
      (container.closest(".gotax-allowance-panel").querySelector(".panel-header h2").textContent =
        "Work-related claims");
    container.innerHTML = `
      <div class="gotax-work-snapshot cap-list">
        <div class="cap-row allowance-total">
          <span><strong>Deductible claims YTD</strong> <small class="muted">${esc(occ || "Set occupation on Profile")}</small></span>
          <span><strong>${money(snap.deductibleTotal)}</strong></span>
        </div>
        <div class="cap-row">
          <span>PAYG withheld</span>
          <span>${money(snap.paygWithheld)}</span>
        </div>
        <div class="cap-row">
          <span>Home office hours</span>
          <span>${snap.homeOfficeHours || 0}</span>
        </div>
        ${
          cats.length
            ? `<h4 class="allowance-subhead">Top categories</h4>${cats
                .map(
                  (c) =>
                    `<div class="cap-row"><span>${esc(c.label)}</span><span>${money(c.deductibleTotal)}</span></div>`
                )
                .join("")}`
            : `<p class="muted allowance-hint">${esc(snap.emptyHint || "No claims recorded yet.")}</p>`
        }
        ${
          hints.length
            ? `<h4 class="allowance-subhead">ATO occupation hints</h4><ul class="gotax-occ-hints">${hints
                .map((h) => `<li>${esc(h)}</li>`)
                .join("")}</ul>`
            : ""
        }
        <p class="muted allowance-hint">${esc(snap.note || "")}</p>
      </div>`;
  }

  function render(container, force) {
    const { allowances: allowCheck } = records();
    if (
      document.body.classList.contains("gotax-suite") &&
      allowCheck &&
      allowCheck.enabled === false
    ) {
      const snapSig = dataSignature();
      if (!force && snapSig === lastSignature && container.querySelector(".gotax-work-snapshot")) {
        return;
      }
      lastSignature = snapSig;
      renderWorkSnapshot(container, allowCheck);
      return;
    }

    const sig = dataSignature();
    if (!force && sig === lastSignature && container.querySelector(".allowance-vs-spend")) return;
    lastSignature = sig;

    const today = aestIsoOf();
    if (!ui.day) ui.day = today;
    if (!ui.week) ui.week = weekStartMonday(today);
    if (!ui.month) ui.month = today.slice(0, 7);

    const { expenses, allowances } = records();
    const dates = selectedDates();
    const period = tallyPeriod(expenses, allowances, dates);
    const isDay = ui.period === "day";
    const day = isDay ? period.days[0] : null;

    const allowLabel = isDay ? "Daily allowance" : ui.period === "week" ? "Week allowance" : "Month allowance";
    const spendLabel = isDay ? "Spend" : "Total spend";
    const allowAmt = isDay ? period.dailyAllow : period.periodAllow;
    const remainLabel = period.over ? "Over allowance" : isDay ? "Remaining" : "Remaining in period";
    const tag = statusTag(period.over, period.spend);

    const segmentsHtml = isDay
      ? segmentRowsHtml(day.segments)
      : period.segments
          .map((seg) => {
            const periodCap = round2(num(seg.dailyCap) * period.dayCount);
            const over = seg.spend > periodCap && periodCap > 0;
            return `<div class="cap-row allowance-segment${over ? " is-over" : ""}">
              <span>${esc(seg.label)}</span>
              <span class="${over ? "amount-over" : ""}">${money(seg.spend)} <small class="muted">/ ${money(periodCap)}</small></span>
            </div>`;
          })
          .join("");

    const mealNote =
      day && day.mealPoolOver
        ? `<p class="muted allowance-warn">Meal claims (${money(day.mealPoolSpend)}) exceed the combined ATO meal cap (${money(day.mealPoolCap)}) for this day.</p>`
        : "";

    const perDayHtml =
      isDay
        ? ""
        : `<div class="allowance-day-list">
            <h4 class="allowance-subhead">Per day</h4>
            ${dayBreakdownHtml(period.days)}
          </div>`;

    container.innerHTML = `
      <div class="allowance-vs-spend cap-list">
        ${controlsHtml(today)}
        <div class="cap-row allowance-total">
          <span><strong>${esc(allowLabel)}</strong> <small class="muted">ATO ${(state.summary && state.summary.allowances && state.summary.allowances.determination) || "TD"} · AEST</small></span>
          <span><strong>${money(allowAmt)}</strong></span>
        </div>
        <div class="cap-row allowance-total">
          <span><strong>${esc(spendLabel)}</strong>${isDay ? ' <small class="muted">resets 00:00 AEST</small>' : ` <small class="muted">${period.dayCount} days</small>`}</span>
          <span><strong>${money(period.spend)}</strong>${tag}</span>
        </div>
        <div class="cap-row allowance-total">
          <span>${esc(remainLabel)}</span>
          <span class="${period.over ? "amount-over" : "amount-under"}">${money(Math.abs(period.remaining))}</span>
        </div>
        <div class="allowance-divider"></div>
        <h4 class="allowance-subhead">Segments</h4>
        ${segmentsHtml}
        ${mealNote}
        ${perDayHtml}
        <p class="muted allowance-hint">
          ${
            allowances.travelKind === "ordinary_employee" || allowances.dailyTravelTotal != null
              ? `Daily stack (salary band, ${esc(allowances.representativePlace || "Melbourne")} capital city) = food/meals (breakfast + lunch + dinner) + accommodation + incidentals
          — currently <strong>${money(period.dailyAllow)}</strong>/day for this band and FY (${esc((state.summary && state.summary.allowances && state.summary.allowances.determination) || "TD")} Tables 1–3).
          Overtime meal is a separate 900-60 amount, not part of overnight travel. Employee truck driver Table 5 is not used.
          Breakfast/lunch/dinner and daily food/meals share the one meal pot; accommodation and incidentals tally separately.
          Spend uses matching expense categories; daily figures reset at midnight AEST.`
              : `Daily stack (salary band) = food/meals (breakfast + lunch + dinner) + overtime meal + accommodation + incidentals
          — currently <strong>${money(allowAmt)}</strong>/day for this band and FY. Breakfast/lunch/dinner and daily food/meals share the one meal pot;
          accommodation and other segments tally separately. Spend uses matching expense categories; daily figures reset at midnight AEST.
          ATO reasonable amounts update each income year (Taxation Determination), not every January/July.`
          }
        </p>
      </div>
    `;
    wireControls(container);
    scheduleMidnightReset(container);
  }

  function maybeRender(force) {
    const container = document.getElementById("allowance-caps");
    if (!container) return;
    if (!force && container.querySelector(".allowance-vs-spend") && dataSignature() === lastSignature) {
      return;
    }
    // Wait until app.js has written something (or we already own the panel).
    if (!container.children.length && !force) return;
    render(container, Boolean(force));
  }

  function start() {
    const container = document.getElementById("allowance-caps");
    if (!container) return;
    new MutationObserver(() => maybeRender(false)).observe(container, { childList: true });
    maybeRender(false);
    let ticks = 0;
    const iv = setInterval(() => {
      ticks += 1;
      maybeRender(true);
      if (ticks >= 15) clearInterval(iv);
    }, 400);
    // Refresh when ledgers/expenses change (refreshAll / saves).
    document.addEventListener("haulage:new-week", () => maybeRender(true));
    setInterval(() => maybeRender(false), 5000);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();

/* --- Travel allowance days vs FY (Dashboard + Forecast) --------------------
 * Accumulates days from scanned payslips (Travel/LAFHA $ ÷ rate or explicit
 * day/hour counts) and shows claimed vs days in the financial year. Rendered
 * on both #dashboard-overnight-box and #forecast-overnight-box.
 */
(function () {
  "use strict";

  const API = `${window.location.origin}/api/haulage`;
  const BOX_IDS = ["dashboard-overnight-box", "forecast-overnight-box"];

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function money(n) {
    return new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(n) || 0);
  }

  function selectedFy() {
    try {
      const sel = document.getElementById("fy-select");
      if (sel && sel.value) return sel.value;
      if (typeof state !== "undefined" && state.financialYear) return state.financialYear;
    } catch {
      /* ignore */
    }
    return "";
  }

  function isOrdinaryTravel(data) {
    return Boolean(data && (data.travelKind === "ordinary_employee" || data.product === "gotax"));
  }

  function countedSources(entries, ordinary) {
    const counts = { payslip: 0, meal_receipt: 0, csv_allowance: 0 };
    for (const entry of entries || []) {
      const kind =
        entry.kind ||
        (entry.source === "overnight_meal_receipt"
          ? "meal_receipt"
          : entry.source === "csv_allowance" || entry.source === "csv_import"
            ? "csv_allowance"
            : "payslip");
      counts[kind] = (counts[kind] || 0) + 1;
    }
    const bits = [];
    if (counts.payslip) bits.push(`${counts.payslip} payslip${counts.payslip === 1 ? "" : "s"}`);
    if (counts.meal_receipt) {
      bits.push(`${counts.meal_receipt} meal receipt${counts.meal_receipt === 1 ? "" : "s"}`);
    }
    if (counts.csv_allowance) {
      bits.push(`${counts.csv_allowance} CSV allowance row${counts.csv_allowance === 1 ? "" : "s"}`);
    }
    const what = ordinary ? "work travel" : "Travel/LAFHA";
    return `${bits.join(" and ") || "0 items"} with ${what}`;
  }

  function boxHtml(data) {
    const ordinary = isOrdinaryTravel(data);
    const claimed = Number(data.daysClaimed) || 0;
    const total = Number(data.daysInFy) || 365;
    const elapsed = Number(data.daysElapsed) || 0;
    const projected = Number(data.projectedYearEndDays) || claimed;
    const pct = total > 0 ? Math.min(100, (claimed / total) * 100) : 0;
    const barPct = Math.max(pct, claimed > 0 ? 2 : 0);
    const entries = Array.isArray(data.entries) ? data.entries : [];
    const title = data.title || (ordinary ? "Work travel nights" : "Travel allowance days");
    const rateLabel = data.rateLabel || (ordinary ? "meals + incidentals" : "meal rate");
    const claimedLabel = ordinary ? "Work travel nights claimed YTD" : "Travel / LAFHA days claimed YTD";
    const projectedLabel = ordinary
      ? "projected EOFY work travel nights"
      : "projected EOFY Travel / LAFHA days";
    const editLabel = data.editButtonLabel || (ordinary ? "Edit nights" : "Edit LAFHA");
    const barAria = ordinary
      ? `${claimed} of ${total} financial-year days claimed as work travel nights`
      : `${claimed} of ${total} financial-year days claimed as Travel / Living Away from Home (LAFHA) allowance`;
    const emptyHint =
      data.emptyHint ||
      (ordinary
        ? "Scan payslips that list a travel allowance — nights are taken from the hours/days counter when present, otherwise estimated from travel $ ÷ ATO Tables 1–3 meals + incidentals (not the truck-driver table)."
        : "Scan payslips that list Travel or Living Away from Home (LAFHA) allowance — days are estimated from the amount ÷ ATO truck-driver meal rate, or from an explicit day/hour count.");
    const noneHint = ordinary
      ? "No work travel nights on income yet. After upload, set Work travel nights on Approve, or Edit an income row."
      : "No Travel/LAFHA days on income yet. After upload, set Living Away from Home days on Approve, or Edit an income row.";
    const entryRows = entries
      .slice()
      .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")))
      .map((e) => {
        const days = Number(e.days) || 0;
        const amt = e.amount != null ? money(e.amount) : "—";
        const when = e.date
          ? new Date(`${e.date}T00:00:00`).toLocaleDateString("en-AU")
          : "—";
        return `<li class="overnight-entry">
          <div class="overnight-entry-copy">
            <strong>${esc(e.label || "Payslip")}</strong>
            <span class="muted">${esc(when)} · ${days} day${days === 1 ? "" : "s"}${e.amount != null ? ` · ${amt}` : ""}</span>
          </div>
          ${
            e.id
              ? `<button type="button" class="btn secondary overnight-edit-btn" data-edit-income="${esc(e.id)}">${esc(editLabel)}</button>`
              : ""
          }
        </li>`;
      })
      .join("");

    return `
      <div class="overnight-card">
        <h3 class="overnight-title">${esc(title)}</h3>
        <div class="overnight-hero">
          <div class="overnight-ratio">${claimed} <span>of ${total} FY days</span></div>
          <p class="overnight-meta">${esc(data.determination || "ATO")} · ${money(data.ratePerDay)}/day ${esc(rateLabel)} · FY ${esc(data.financialYear || "—")}</p>
        </div>
        <div class="overnight-bar" role="img" aria-label="${esc(barAria)}">
          <i style="width:${barPct.toFixed(2)}%"></i>
        </div>
        <div class="overnight-stats">
          <div class="overnight-stat"><strong>${elapsed}</strong> FY days elapsed</div>
          <div class="overnight-stat"><strong>${claimed}</strong> ${esc(claimedLabel)}</div>
          <div class="overnight-stat"><strong>~${projected}</strong> ${esc(projectedLabel)}</div>
        </div>
        <p class="overnight-hint">${
          data.entryCount ? `${countedSources(entries, ordinary)} · ${money(data.amountPaid)} paid` : emptyHint
        }</p>
        ${
          entryRows
            ? `<details class="overnight-entries">
                <summary>Counted (${entries.length}) — ${ordinary ? "edit nights" : "edit each source"} if a day was missed</summary>
                <ul class="overnight-entry-list">${entryRows}</ul>
              </details>`
            : `<p class="overnight-hint muted">${esc(noneHint)}</p>`
        }
        <p class="overnight-hint">${esc(data.note || "")}</p>
      </div>`;
  }

  function replacementHtml(data) {
    const snap = data && data.replacement ? data.replacement : data || {};
    const occ = snap.occupation && (snap.occupation.label || snap.occupation.name);
    const cats = Array.isArray(snap.topCategories) ? snap.topCategories : [];
    const hints = Array.isArray(snap.deductionHints) ? snap.deductionHints : [];
    const catRows = cats
      .map(
        (c) =>
          `<li class="overnight-entry"><div class="overnight-entry-copy"><strong>${esc(c.label)}</strong><span class="muted">${c.count} claim${c.count === 1 ? "" : "s"}</span></div><span>${money(c.deductibleTotal)}</span></li>`
      )
      .join("");
    const hintRows = hints.map((h) => `<li>${esc(h)}</li>`).join("");
    return `
      <div class="overnight-card gotax-work-snapshot">
        <h3 class="overnight-title">${esc(snap.title || "Work-related claims")}</h3>
        <div class="overnight-hero">
          <div class="overnight-ratio">${money(snap.deductibleTotal)} <span>deductible YTD</span></div>
          <p class="overnight-meta">${esc(occ || "Add an occupation on Profile")} · FY ${esc(snap.financialYear || "—")}</p>
        </div>
        <div class="overnight-stats">
          <div class="overnight-stat"><strong>${money(snap.incomeTotal)}</strong> income recorded</div>
          <div class="overnight-stat"><strong>${money(snap.paygWithheld)}</strong> PAYG withheld</div>
          <div class="overnight-stat"><strong>${snap.homeOfficeHours || 0}</strong> home-office hours</div>
        </div>
        ${
          catRows
            ? `<ul class="overnight-entry-list">${catRows}</ul>`
            : `<p class="overnight-hint muted">${esc(snap.emptyHint || "No work-related claims yet.")}</p>`
        }
        ${hintRows ? `<h4 class="allowance-subhead">Typical claims for this occupation</h4><ul class="gotax-occ-hints">${hintRows}</ul>` : ""}
        <p class="overnight-hint">${esc(snap.note || "")}</p>
      </div>`;
  }

  function setTravelPanelHeaders(showTravel) {
    document.querySelectorAll(".gotax-allowance-panel .panel-header h2").forEach((h) => {
      h.textContent = showTravel ? "Allowance caps" : "Work-related claims";
    });
  }

  function renderOvernightBoxes(data) {
    if (!data) return;
    const showTravel = data.enabled !== false;
    setTravelPanelHeaders(showTravel);
    const html = showTravel ? boxHtml(data) : replacementHtml(data);
    for (const id of BOX_IDS) {
      const el = document.getElementById(id);
      if (el) el.innerHTML = html;
    }
  }

  function renderOvernightError(message) {
    const html = `<p class="muted">${esc(message || "Could not load travel nights.")}</p>`;
    for (const id of BOX_IDS) {
      const el = document.getElementById(id);
      if (el) el.innerHTML = html;
    }
  }

  async function refreshFromApi() {
    if (!BOX_IDS.some((id) => document.getElementById(id))) return;
    try {
      const fy = selectedFy();
      const q = fy ? `?fy=${encodeURIComponent(fy)}` : "";
      const res = await fetch(`${API}/overnight-days${q}`, { credentials: "same-origin" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not load Travel allowance days");
      renderOvernightBoxes(data);
    } catch (err) {
      renderOvernightError(err.message || "Could not load Travel allowance days.");
    }
  }

  function patchForecastFetch() {
    const orig = window.fetch;
    if (!orig || orig.__enhOvernightPatched) return;
    function wrapped(...args) {
      return orig.apply(this, args).then((res) => {
        try {
          const url = typeof args[0] === "string" ? args[0] : (args[0] && args[0].url) || "";
          if (/\/api\/haulage\/forecast\b/.test(String(url)) && res.ok) {
            res
              .clone()
              .json()
              .then((data) => {
                if (data && data.overnightDays) renderOvernightBoxes(data.overnightDays);
              })
              .catch(() => {});
          }
        } catch {
          /* ignore */
        }
        return res;
      });
    }
    wrapped.__enhOvernightPatched = true;
    window.fetch = wrapped;
  }

  function start() {
    if (!BOX_IDS.some((id) => document.getElementById(id))) return;
    patchForecastFetch();
    window.haulageRefreshOvernightDays = refreshFromApi;
    void refreshFromApi();
    document.getElementById("fy-select")?.addEventListener("change", () => void refreshFromApi());
    document.querySelectorAll('.nav-btn[data-view="forecast"], .nav-btn[data-view="dashboard"]').forEach((btn) => {
      btn.addEventListener("click", () => setTimeout(() => void refreshFromApi(), 200));
    });
    // After income saves, app.js reloads lists — poll lightly while on income/dashboard.
    setInterval(() => {
      const dash = document.getElementById("view-dashboard");
      const inc = document.getElementById("view-income");
      const forecast = document.getElementById("view-forecast");
      if (
        (dash && dash.classList.contains("active")) ||
        (inc && inc.classList.contains("active")) ||
        (forecast && forecast.classList.contains("active"))
      ) {
        void refreshFromApi();
      }
    }, 8000);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();

/* --- Title-case a few dynamic headings rendered by app.js ------------------
 * app.js is kept verbatim, so the page title (#page-title) and the EOFY report
 * section headings are corrected here after each render. Also injects an
 * expense-detail ledger so vending-machine rows keep their slate-teal colour
 * in the on-screen EOFY report (PDF uses the same tint via report-pdf.js).
 */
(function () {
  "use strict";

  const TITLE_MAP = {
    "Income & remittances": "Income & Remittances",
    "Driver profile": "Driver Profile",
    "Financial forecast": "Financial Forecast",
    support: "Support",
    Support: "Support",
  };
  const REPORT_MAP = {
    "Income & remittances": "Income (individual return items)",
    "Income & Remittances": "Income (individual return items)",
    "Expense deductions (ATO schedules)": "Deductions (individual return labels)",
    "Expense Deductions (ATO schedules)": "Deductions (individual return labels)",
    "Tax estimate": "Tax Estimate",
  };

  function esc(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function money(n) {
    const v = Number(n) || 0;
    return (v < 0 ? "-$" : "$") + Math.abs(v).toLocaleString("en-AU", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }

  function clientFy(dateStr) {
    const m = String(dateStr || "").match(/^(\d{4})-(\d{2})/);
    if (!m) return "";
    const year = Number(m[1]);
    const month = Number(m[2]) - 1;
    const start = month >= 6 ? year : year - 1;
    return `${start}-${String(start + 1).slice(2)}`;
  }

  function categoryName(id) {
    if (typeof categoryLabel === "function") return categoryLabel(id);
    return String(id || "").replace(/_/g, " ");
  }

  function fixPageTitle() {
    const el = document.getElementById("page-title");
    if (!el) return;
    const next = TITLE_MAP[el.textContent.trim()];
    if (next && el.textContent !== next) el.textContent = next;
  }

  function fixReportHeadings() {
    const el = document.getElementById("report-content");
    if (!el) return;
    el.querySelectorAll("h3").forEach((h) => {
      const next = REPORT_MAP[h.textContent.trim()];
      if (next && h.textContent !== next) h.textContent = next;
    });
    const notes = {
      "Income (individual return items)":
        "These names are the individual return items. Business amounts are gross; item 15 on the return is the net. Working paper only — this app does not lodge a return.",
      "Deductions (individual return labels)":
        "Each row uses one return label: D1 car, D2 travel (overnight meals, accommodation and incidentals), D3 clothing, D4 self-education, D5 other work-related, D9 gifts, D10 tax affairs, D12 personal super, D15 other deductions, or a business-schedule line.",
    };
    el.querySelectorAll("h3").forEach((h) => {
      const note = notes[h.textContent.trim()];
      if (!note) return;
      const next = h.nextElementSibling;
      if (next && next.classList.contains("ato-return-note")) return;
      const p = document.createElement("p");
      p.className = "muted ato-return-note";
      p.textContent = note;
      h.insertAdjacentElement("afterend", p);
    });
    const tables = el.querySelectorAll(":scope > .report-section table");
    const incomeHead = tables[0] && tables[0].querySelector("thead th");
    if (incomeHead && incomeHead.textContent.trim() === "Type") incomeHead.textContent = "Return item";
    const scheduleHead = tables[1] && tables[1].querySelectorAll("thead th")[1];
    if (scheduleHead && scheduleHead.textContent.trim() === "Schedule") {
      scheduleHead.textContent = "Return label";
    }
  }

  /** Append FY expense detail with vending-machine row colour after report render. */
  function injectReportExpenseLedger() {
    const el = document.getElementById("report-content");
    if (!el) return;
    if (el.querySelector(".report-expense-ledger")) return;
    const report = typeof state !== "undefined" && state.report;
    const fy = report && report.summary && report.summary.financialYear;
    const expenses =
      (typeof state !== "undefined" && state.records && state.records.expenses) || [];
    if (!fy) return;

    const rows = expenses
      .filter((e) => e && !e.deletedAt && clientFy(e.date) === fy)
      .slice()
      .sort((a, b) => String(a.date).localeCompare(String(b.date)));

    const body = rows.length
      ? rows
          .map((e) => {
            const flags = [];
            if (e.vendingMachine) flags.push('<span class="tag tag-vending">Vending</span>');
            if (e.cashTransaction) flags.push('<span class="tag tag-cash">Cash</span>');
            if (e.noReceipt) flags.push('<span class="tag tag-no-receipt">No receipt</span>');
            const cls = e.vendingMachine ? "vending-machine-row" : "";
            return `<tr class="${cls}">
              <td>${esc(e.date || "")}</td>
              <td>${esc(e.vendor || "—")}</td>
              <td>${esc(categoryName(e.category))}</td>
              <td class="amount">${money(e.amount)}</td>
              <td>${flags.join(" ") || "—"}</td>
            </tr>`;
          })
          .join("")
      : `<tr><td colspan="5" class="muted">No expenses recorded for this FY.</td></tr>`;

    const section = document.createElement("div");
    section.className = "report-section report-expense-ledger";
    section.innerHTML = `
      <h3>Expense Ledger (Detail)</h3>
      <p class="muted">Vending machine purchases are shaded soft slate-teal for reconciliation (often no printed receipt).</p>
      <table class="data">
        <thead><tr><th>Date</th><th>Vendor</th><th>Category</th><th>Amount</th><th>Flags</th></tr></thead>
        <tbody>${body}</tbody>
      </table>
    `;
    const taxSection = [...el.querySelectorAll(".report-section")].find((s) =>
      /tax estimate/i.test(s.querySelector("h3")?.textContent || "")
    );
    if (taxSection) el.insertBefore(section, taxSection);
    else el.appendChild(section);
  }

  function injectLodgementBrief() {
    const el = document.getElementById("report-content");
    if (!el) return;
    const existing = el.querySelector(".report-lodgement-brief");
    const report = typeof state !== "undefined" && state.report;
    const brief = report && report.lodgementBrief;
    if (!brief) {
      existing?.remove();
      return;
    }
    const posNow = brief.taxPosition || {};
    const stamp = [posNow.assessable, posNow.deductions, posNow.estimatedTax, posNow.taxPayable, brief.generatedAt]
      .map((v) => String(v ?? ""))
      .join("|");
    const packEl = document.getElementById("accountant-pack-result");
    if (packEl && packEl.dataset.stamp && packEl.dataset.stamp !== stamp) {
      packEl.dataset.stamp = stamp;
      packEl.innerHTML = "";
      const reload = document.getElementById("accountant-pack-load");
      if (reload && reload.dataset.loaded === "1") reload.click();
    } else if (packEl && !packEl.dataset.stamp) {
      packEl.dataset.stamp = stamp;
    }
    if (existing && existing.dataset.stamp === stamp) return;
    const ident = brief.identity || {};
    const pos = brief.taxPosition || {};
    const payerRows = (brief.payers || [])
      .map(
        (p) =>
          `<tr><td>${esc(p.payer)}</td><td>${esc(p.abn || "—")}</td><td>${p.count}</td><td class="amount">${money(
            p.assessable
          )}</td><td class="amount">${money(p.paygWithheld)}</td></tr>`
      )
      .join("");
    const incomeRows = (brief.incomeLabels || [])
      .map(
        (r) =>
          `<tr><td>${esc(r.returnItem)}</td><td>${esc(r.returnLabel)}</td><td class="amount">${money(r.assessable)}</td></tr>`
      )
      .join("");
    const basisNote = [
      report.summary && report.summary.expenses && report.summary.expenses.deductionBasisNote,
      report.summary && report.summary.expenses && report.summary.expenses.assetTreatmentNote,
    ]
      .filter(Boolean)
      .join(" ");
    const dedRows = (brief.deductionLabels || [])
        .map(
          (r) =>
            `<tr><td>${esc(r.label)}${
              (r.categories || []).length
                ? `<div class="muted small">${esc((r.categories || []).join(" · "))}</div>`
                : ""
            }</td><td class="amount">${money(r.deductible)}</td><td>${r.count}</td></tr>`
        )
        .join("");
    const points = ((brief.entitySpecific && brief.entitySpecific.points) || [])
      .concat(brief.extraEntities || [])
      .map((p) => `<li>${esc(p)}</li>`)
      .join("");
    const asks = (brief.gaps || [])
      .map((g) => `<li><strong>Gap:</strong> ${esc(g.message)}</li>`)
      .concat((brief.questions || []).map((q) => `<li>${esc(q)}</li>`))
      .join("");
    const section = document.createElement("div");
    section.className = "report-section report-lodgement-brief";
    section.innerHTML = `
      <h3>Lodgement brief for your tax agent</h3>
      <p class="muted">${esc(brief.returnTitle || "")} · ${esc(brief.entityLabel || "")}${
        ident.occupation ? ` · ${esc(ident.occupation)}` : ""
      }</p>
      <p>${esc(brief.purpose || "")}</p>
      <div class="cap-list">
        <div class="cap-row"><span>Tax position</span><span>${esc(pos.outcomeLabel || "—")}</span></div>
        <div class="cap-row"><span>PAYG withheld</span><span>${money(pos.paygWithheld)}</span></div>
        <div class="cap-row"><span>Estimated tax</span><span>${money(pos.estimatedTax)}</span></div>
        ${ident.abn ? `<div class="cap-row"><span>ABN</span><span>${esc(ident.abn)}</span></div>` : ""}
        ${
          brief.entityType === "partnership"
            ? `<div class="cap-row"><span>Partner share</span><span>${esc(String(ident.partnerSharePercent))}%</span></div>`
            : ""
        }
        ${
          brief.entityType !== "employee"
            ? `<div class="cap-row"><span>GST registered</span><span>${ident.gstRegistered ? "Yes" : "No"}</span></div>`
            : ""
        }
      </div>
      ${points ? `<ul class="lodgement-points">${points}</ul>` : ""}
      ${
        payerRows
          ? `<h3>Payers / income statements</h3>
      <table class="data"><thead><tr><th>Payer</th><th>ABN</th><th>Rows</th><th>Assessable</th><th>PAYG</th></tr></thead>
      <tbody>${payerRows}</tbody></table>`
          : ""
      }
      ${
        incomeRows
          ? `<h3>Suggested income labels</h3>
      <table class="data"><thead><tr><th>Return item</th><th>Label</th><th>Assessable</th></tr></thead>
      <tbody>${incomeRows}</tbody></table>`
          : ""
      }
      ${
        dedRows
          ? `<h3>Suggested deduction labels</h3>
      <table class="data"><thead><tr><th>Schedule</th><th>Deductible</th><th>Items</th></tr></thead>
      <tbody>${dedRows}</tbody></table>
      ${
        (brief.deductionCategories || []).length
          ? `<table class="data"><thead><tr><th>Category</th><th>Return label</th><th>Deductible</th></tr></thead><tbody>${(
              brief.deductionCategories || []
            )
              .map(
                (r) =>
                  `<tr><td>${esc(r.label)}</td><td>${esc(r.returnLabel)}</td><td class="amount">${money(r.deductible)}</td></tr>`
              )
              .join("")}</tbody></table>`
          : ""
      }
      ${basisNote ? `<p class="muted">${esc(basisNote)}</p>` : ""}`
          : ""
      }
      ${asks ? `<h3>Ask the taxpayer</h3><ul class="lodgement-points">${asks}</ul>` : ""}
      <p class="muted">${esc(brief.disclaimer || "")}</p>
    `;
    section.dataset.stamp = stamp;
    if (existing) existing.replaceWith(section);
    else el.appendChild(section);
  }

  function reportRoleLabel(id) {
    const labels = {
      sole_trader: "Sole trader",
      partnership: "Partnership",
      employee: "Employee (PAYG)",
      owner_driver: "Owner-driver",
      long_haul: "Linehaul driver",
      short_haul: "Short-haul driver",
      local: "Local driver",
    };
    const key = String(id || "").trim().toLowerCase();
    return labels[key] || key.replace(/_/g, " ");
  }

  function syncReportProfile() {
    const el = document.getElementById("report-content");
    if (!el || typeof state === "undefined" || !state.report || !state.report.driver) return;
    const report = state.report;
    const driver = report.driver;
    const brief = report.lodgementBrief || {};
    const ident = brief.identity || {};
    const profile = (state.records && state.records.profile) || {};
    const suite = document.body.classList.contains("gotax-suite");
    const entity = brief.entityType || driver.driverType || profile.entityType || profile.driverType || "";
    const header = el.querySelector(".report-section");
    if (!header) return;
    let facts = header.querySelector(".report-profile-facts");
    if (!facts) {
      const driverP = [...header.querySelectorAll("p")].find((p) =>
        /^\s*Driver:/i.test((p.textContent || "").trim())
      );
      facts = document.createElement("div");
      facts.className = "report-profile-facts cap-list";
      if (driverP) driverP.replaceWith(facts);
      else header.appendChild(facts);
    }
    const rows = [];
    const add = (label, value) => {
      if (value == null || value === "") return;
      rows.push(`<div class="cap-row"><span>${esc(label)}</span><span>${esc(value)}</span></div>`);
    };
    add("Name", ident.name || driver.name || profile.name);
    add(suite ? "Registration" : "Driver type", driver.driverTypeLabel || reportRoleLabel(entity));
    add(suite ? "Employer / trading name" : "Employer", ident.employer || driver.employer || profile.employer);
    add("Occupation", ident.occupation || driver.occupation || profile.occupation);
    add("ABN", ident.abn || driver.abn || profile.abn);
    if (!suite) {
      const licence = { lr_mr: "LR/MR", hr: "HR", hc: "HC", mc: "MC" }[
        String(driver.licenceClass || profile.licenceClass || "").toLowerCase()
      ];
      const vehicle = {
        rigid: "Heavy rigid",
        semi: "Prime mover + semi",
        b_double: "B-double",
        b_triple: "B-triple",
        road_train_t1: "Type 1 road train",
        road_train_t2: "Type 2 road train",
      }[String(driver.workCombination || profile.workCombination || "").toLowerCase()];
      add("Licence class", licence);
      add("Work vehicle", vehicle);
    }
    const total = Number(ident.annualSalary || driver.annualSalary || profile.annualSalary) || 0;
    if (total > 0) {
      const expected = ["sole_trader", "partnership", "owner_driver"].includes(String(entity));
      add(expected ? "Expected income" : "Annual salary", money(total));
    }
    const band = report.summary && report.summary.profile && report.summary.profile.salaryBand;
    if (!suite && band) add("Salary band", String(band).replace("band", "Band "));
    if (suite && String(entity) === "partnership") {
      const share = ident.partnerSharePercent != null ? ident.partnerSharePercent : profile.partnerSharePercent;
      const partnership = ident.partnershipName || driver.partnershipName || profile.partnershipName;
      add("Partnership", partnership);
      if (share != null && share !== "") add("Your share", `${share}%`);
    }
    if (suite && (entity === "sole_trader" || entity === "partnership")) {
      const gst = ident.gstRegistered != null ? ident.gstRegistered : driver.gstRegistered || profile.gstRegistered;
      add("GST registered", gst ? "Yes" : "No");
    }
    if (suite) {
      const travel = ident.travelsForWork != null ? ident.travelsForWork : profile.travelsForWork;
      const overnight = ident.overnightAllowance != null ? ident.overnightAllowance : profile.overnightAllowance;
      add("Travel for work", travel ? (overnight ? "Yes, including overnight stays" : "Yes") : "No");
    }
    const tfn = ident.tfnSupplied != null ? ident.tfnSupplied : driver.tfnSupplied || profile.tfnSupplied;
    add("TFN supplied", tfn ? "Yes" : "No");
    const html = rows.join("");
    if (facts.innerHTML !== html) facts.innerHTML = html;
  }

  function enhanceReport() {
    fixReportHeadings();
    syncReportProfile();
    injectReportExpenseLedger();
    injectLodgementBrief();
  }

  function start() {
    const title = document.getElementById("page-title");
    if (title) {
      new MutationObserver(fixPageTitle).observe(title, {
        childList: true,
        characterData: true,
        subtree: true,
      });
      fixPageTitle();
    }
    const report = document.getElementById("report-content");
    if (report) {
      const observer = new MutationObserver(() => {
        observer.disconnect();
        try {
          enhanceReport();
        } finally {
          observer.observe(report, { childList: true, subtree: true });
        }
      });
      observer.observe(report, { childList: true, subtree: true });
      enhanceReport();
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();

/* --- Category menus: car claims vs general expense / profile --------------
 * app.js fills selects from state.standards.categories (including on every
 * setView("expenses")). This layer re-applies afterwards:
 *   - #expense-category (Car Expenses/Claims) → specialClaimCategories (ATO car)
 *   - manual receipt + Profile default → filtered general expense menu
 */
(function () {
  "use strict";
  /* global populateCategorySelects, populateSelects, setView, categoryLabel */

  // Keep in sync with lib/expense-menu.js CAR_CLAIM_CATEGORY_IDS.
  const CAR_CLAIM_IDS = [
    "vehicle_car",
    "fuel",
    "repairs_maintenance",
    "tyres",
    "registration_insurance",
    "parking_tolls",
  ];

  function fillSelect(sel, html, { allowEmptyLabel } = {}) {
    if (!sel) return;
    const prev = sel.value;
    const body = allowEmptyLabel
      ? html.replace(/^<option value="">Choose category…<\/option>/, '<option value="">None</option>')
      : html;
    if (sel.innerHTML === body) {
      if (prev && [...sel.options].some((o) => o.value === prev)) sel.value = prev;
      return;
    }
    sel.innerHTML = body;
    if (prev && [...sel.options].some((o) => o.value === prev)) sel.value = prev;
  }

  function carClaimCategories() {
    // `state` is a top-level const in app.js (global lexical) — not on window.
    const fromApi = (state && state.standards && state.standards.specialClaimCategories) || [];
    const allow = new Set(CAR_CLAIM_IDS);
    const filtered = fromApi.filter((c) => allow.has(c.id));
    if (filtered.length) return filtered;
    const all = (state && state.standards && state.standards.categories) || [];
    return CAR_CLAIM_IDS.map((id) => {
      const hit = all.find((c) => c.id === id) || {
        id,
        label: id.replace(/_/g, " "),
        group: "Car expenses",
      };
      return { ...hit, id, group: "Car expenses (ATO work-related)" };
    });
  }

  /** True when #expense-category still has the general (non-car) menu. */
  function expenseSelectNeedsCarFilter() {
    const sel = document.getElementById("expense-category");
    if (!sel) return false;
    const allow = new Set(CAR_CLAIM_IDS);
    return [...sel.options].some((o) => o.value && !allow.has(o.value));
  }

  function applyFilteredCategoryMenus() {
    if (!state || !state.standards || typeof buildCategorySelectOptions !== "function") return;

    const menuCats = state.standards.categories || [];
    if (!menuCats.length) return;

    const menuHtml = buildCategorySelectOptions(menuCats, state.standards.categoryGroups);
    const carHtml = buildCategorySelectOptions(carClaimCategories(), []);

    // Car Expenses/Claims — always the ATO car allowlist (never the full menu).
    fillSelect(document.getElementById("expense-category"), carHtml);

    // Manual expense entry (general work expenses)
    fillSelect(document.getElementById("manual-receipt-category"), menuHtml);

    // Profile default category
    fillSelect(document.getElementById("preset-category"), menuHtml, { allowEmptyLabel: true });
    // Re-apply saved defaults after menus are rebuilt (options were wiped).
    if (typeof window.haulageApplyProfilePresets === "function") {
      window.haulageApplyProfilePresets({ forceWorkUse: true });
    }
    try {
      const presetCat = document.getElementById("preset-category");
      const saved =
        window.__haulageUser &&
        window.__haulageUser.presets &&
        window.__haulageUser.presets.defaultCategory;
      if (presetCat && saved) presetCat.value = saved;
    } catch {
      /* ignore */
    }
  }

  function afterPopulate(fn) {
    if (typeof fn !== "function") return fn;
    return function patchedPopulate() {
      const result = fn.apply(this, arguments);
      applyFilteredCategoryMenus();
      return result;
    };
  }

  function patchPopulate() {
    // Patch window bindings used by nav/refresh. Also patch setView so a visit
    // to Expenses re-applies the car allowlist after app.js re-fills selects.
    if (typeof populateCategorySelects === "function") {
      globalThis.populateCategorySelects = afterPopulate(populateCategorySelects);
    }
    if (typeof populateSelects === "function") {
      globalThis.populateSelects = afterPopulate(populateSelects);
    }
    if (typeof setView === "function") {
      const origSetView = setView;
      globalThis.setView = function patchedSetView() {
        const result = origSetView.apply(this, arguments);
        applyFilteredCategoryMenus();
        return result;
      };
    }
  }

  /** Ledger / totals: resolve labels for car-claim ids hidden from the general menu. */
  function patchCategoryLabel() {
    if (typeof categoryLabel !== "function") return;
    const orig = categoryLabel;
    globalThis.categoryLabel =   function patchedCategoryLabel(id) {
      try {
        const cats = (state && state.standards && state.standards.categories) || [];
        const general = cats.find((c) => c && c.id === id);
        if (general && general.label) return general.label;
        const car =
          state &&
          state.standards &&
          state.standards.specialClaimCategories &&
          state.standards.specialClaimCategories.find((c) => c.id === id);
        if (car && car.label) return car.label;
      } catch {
        /* fall through */
      }
      return orig.apply(this, arguments);
    };
  }

  function start() {
    patchPopulate();
    patchCategoryLabel();
    applyFilteredCategoryMenus();

    document.addEventListener(
      "mousedown",
      (e) => {
        if (e.target && e.target.id === "expense-category" && expenseSelectNeedsCarFilter()) {
          applyFilteredCategoryMenus();
        }
      },
      true
    );

    const sel = document.getElementById("expense-category");
    if (sel) {
      const mo = new MutationObserver(() => {
        if (expenseSelectNeedsCarFilter()) applyFilteredCategoryMenus();
      });
      mo.observe(sel, { childList: true });
    }
    setInterval(() => {
      if (expenseSelectNeedsCarFilter()) applyFilteredCategoryMenus();
    }, 500);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();

/* --- Profile licence class from annual salary -----------------------------
 * Replaces Band 1/2/3 with LR/MR → HR → HC → MC. When the driver enters
 * annual salary (especially on first use), the licence class select follows
 * progressive dollar floors. ATO travel "salary bands" stay separate (derived
 * in the tax calculator from salary, not this UI field).
 */
(function () {
  "use strict";

  const FLOORS = [
    { id: "mc", min: 110000, label: "MC" },
    { id: "hc", min: 79000, label: "HC" },
    { id: "hr", min: 70000, label: "HR" },
    { id: "lr_mr", min: 0, label: "LR/MR" },
  ];

  const HINTS = {
    lr_mr: "LR/MR — typically $58k–$75k (local couriers, light distribution).",
    hr: "HR — typically $70k–$88k (local freight, bus, waste).",
    hc: "HC — typically $79k–$110k (semi-trailers / B-doubles).",
    mc: "MC — typically $110k–$160k+ (road trains, interstate linehaul).",
  };

  function licenceFromSalary(salary) {
    const n = Number(salary);
    const amount = Number.isFinite(n) && n > 0 ? n : 0;
    for (const row of FLOORS) {
      if (amount >= row.min) return row.id;
    }
    return "lr_mr";
  }

  function setHint(id) {
    const hint = document.getElementById("licence-class-hint");
    if (!hint) return;
    hint.textContent =
      HINTS[id] ||
      "Licence class updates from annual salary (LR/MR → HR → HC → MC).";
  }

  function syncLicenceFromSalary() {
    const salaryInput =
      document.getElementById("profile-annual-salary") ||
      document.querySelector('#profile-form input[name="annualSalary"]');
    const select = document.getElementById("profile-licence-class");
    if (!salaryInput || !select) return;
    const next = licenceFromSalary(salaryInput.value);
    if (select.value !== next) select.value = next;
    setHint(next);
  }

  function combinationFromProfile(licence, driverType) {
    const duty = String(driverType || "long_haul");
    if (licence === "lr_mr" || licence === "hr") return "rigid";
    if (licence === "mc") return duty === "local" ? "semi" : "b_double";
    if (licence === "hc" && (duty === "long_haul" || duty === "owner_driver")) return "b_double";
    return "semi";
  }

  function syncWorkVehicleFromProfile() {
    const combo = document.getElementById("profile-work-combination");
    const typeSelect = document.getElementById("driver-type");
    const licenceSelect = document.getElementById("profile-licence-class");
    const hint = document.getElementById("work-combination-hint");
    if (!combo) return;
    if (combo.dataset.userSet === "1" && combo.value) {
      if (hint) {
        hint.textContent =
          "Work vehicle is saved on your GoTaxation Hub profile for EOFY and accountant papers.";
      }
      return;
    }
    const next = combinationFromProfile(licenceSelect?.value, typeSelect?.value);
    if (combo.value !== next) combo.value = next;
    if (hint) {
      const dutyLabel =
        typeSelect?.value === "long_haul"
          ? "linehaul highway running"
          : typeSelect?.value === "local"
            ? "local stop-start running"
            : "your driver type";
      const label = combo.options[combo.selectedIndex] ? combo.options[combo.selectedIndex].text : next;
      hint.textContent = `${label} is suggested from ${dutyLabel}. Save profile to apply.`;
    }
  }

  function start() {
    const salaryInput =
      document.getElementById("profile-annual-salary") ||
      document.querySelector('#profile-form input[name="annualSalary"]');
    const select = document.getElementById("profile-licence-class");
    if (!salaryInput || !select) return;

    // Salary drives the class (first use and later edits). Manual tweaks are
    // allowed, but typing a new salary re-applies the threshold rule.
    salaryInput.addEventListener("input", syncLicenceFromSalary);
    salaryInput.addEventListener("change", syncLicenceFromSalary);
    select.addEventListener("change", () => {
      setHint(select.value);
      syncWorkVehicleFromProfile();
    });
    document.getElementById("driver-type")?.addEventListener("change", (ev) => {
      if (ev && ev.isTrusted) {
        ev.target.dataset.userSet = "1";
        ev.target.dataset.touched = "1";
      }
      syncWorkVehicleFromProfile();
    });
    document.getElementById("profile-work-combination")?.addEventListener("change", () => {
      const el = document.getElementById("profile-work-combination");
      if (el) el.dataset.userSet = "1";
    });

    async function hydrateWorkVehicleFromProfile() {
      const combo = document.getElementById("profile-work-combination");
      try {
        const res = await fetch(`${window.location.origin}/api/haulage/records`, {
          credentials: "same-origin",
        });
        const data = await res.json().catch(() => ({}));
        const saved = data.profile && data.profile.workCombination;
        if (combo && saved) {
          combo.value = saved;
          const suggested = combinationFromProfile(
            data.profile.licenceClass,
            data.profile.driverType
          );
          if (saved !== suggested) combo.dataset.userSet = "1";
        }
      } catch {
        /* ignore */
      }
      syncWorkVehicleFromProfile();
    }

    // After app.js populates the form from saved profile, align class to salary.
    syncLicenceFromSalary();
    void hydrateWorkVehicleFromProfile();
    let ticks = 0;
    let lastSalary = salaryInput.value;
    const iv = setInterval(() => {
      ticks += 1;
      if (salaryInput.value !== lastSalary || ticks <= 3) {
        lastSalary = salaryInput.value;
        syncLicenceFromSalary();
      }
      if (ticks === 4 || ticks === 8) void hydrateWorkVehicleFromProfile();
      if (ticks >= 20) clearInterval(iv);
    }, 300);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();

/* --- Support tab: contact form + how-to blurbs for each main tab --------- */
(function () {
  "use strict";

  const HELP = {
    dashboard: {
      title: "Dashboard",
      body: [
        "The Dashboard is your home screen for the selected financial year. Top stats show Net income (income in hand), Deductible expenses, Net taxable income minus expenses, and Total Spend vs Net Income as a percentage. Two large pie charts sit underneath: Snapshot (net income in hand / deductible / net taxable minus expenses with colour legend totals) and Total Spend vs Net Income (blue income, red spend).",
        "Travel allowance days shows how many Travel / Living Away from Home (LAFHA) days you’ve claimed so far versus days in the financial year — the same snapshot as Financial Forecast. Days come from payslip Travel/LAFHA counters (or amount ÷ rate). Open the payslip list on the card and use Edit LAFHA if OCR missed days on a slip.",
        "Allowance caps track common work allowances (meals, overtime meals, and similar ATO bands) against what you’ve claimed so far for the day, week or month. Use this to stay under the published rates before EOFY. Change the financial year in the top bar and both the Travel allowance days card and allowance caps refresh for that year’s Taxation Determination.",
      ],
    },
    expenses: {
      title: "Expenses",
      body: [
        "Expenses is for general work receipts (meals, accommodation, tools, and similar). Before uploading, open Recommended best way to scan your receipts, or tap Scan with camera for a live amber frame so you can fit the top of the slip and the date. Upload a photo or PDF with Upload file — you must be signed in. Approve the overall total before it’s saved; other line amounts are informational only.",
        "Manual entry covers cash claims and “no receipt” ticks. Import bank statement (CSV) reads Date / Description / Amount (or Debit and Credit) from CommBank, NAB, ANZ, Westpac, ING and similar exports. Review each line — flip income vs expense, pick a category, and leave personal transfers unticked — then Import selected. CSV lines do not use a monthly scan credit and are saved as no-receipt entries. The expense ledger and receipt gallery filter by financial year and week so large lists stay scannable. Vehicle & fuel / ATO car claims live under the separate Car Expenses item in the sidebar (under Income).",
      ],
    },
    income: {
      title: "Income & remittances",
      body: [
        "Use Income to record payslips, remittances and other earnings for the selected financial year. Tap Scan with camera for a live amber frame so you can fit the top of the payslip and the date, or upload a photo or PDF with Upload file — OCR pulls gross, net and related fields when it can, then you approve before save. Manual entry is available when you prefer to type amounts yourself. You can also import a bank .csv: credits land as income (pays, remittances) and you can flip a debit to expenses after review.",
        "Choose an income type from the menu, keep descriptions clear, and use the ledger to edit or remove rows. Edit asks which fields to change so the form stays readable — pick one or several. On a payslip row you can set Living Away from Home (LAFHA) days and Travel/LAFHA $ if a scan missed them — the Dashboard Travel allowance days total updates from those fields.",
        "The income gallery only shows documents saved as income, so expense receipts won’t block a payslip upload. After a scan, tap Approve & save — photos can sit in the gallery before they appear in the ledger; if a photo says Needs approval, use Finish approval. When you scan a remittance or invoice, the approve amount prefers net income / net pay when that wording appears; otherwise it uses the largest pay figure (not GST or PAYG). Sign in before uploading so everything lands in your profile, not the shared guest store.",
      ],
    },
    "car-expenses": {
      title: "Car Expenses and Claims",
      body: [
        "Choose your ATO D1 claim method: Cents per kilometre (start → end work trips, rate × km up to 5,000 km/year) or Logbook (12-week diary with destinations, then actual expenses × business-use %). Compact work-vehicle presets still sit at the top — mark a car Active for work-use %.",
        "Cents/km ledger is your trips. Logbook lets you add destinations through the day, then Close out trip (with confirmation). Reconcile closed trips to lock them. The primary mod can adjust, delete and restore trips from the admin panel. Keep ATO written evidence for logbook running costs.",
      ],
    },
    report: {
      title: "EOFY Report",
      body: [
        "The EOFY performance statement rolls up the selected financial year’s income, expense deductions (by ATO-style schedules) and a tax estimate from your saved profile and ledgers. It updates as you add or change records — use it as a live working paper for you or your accountant, not as a lodged return.",
        "Download FY report builds a PDF of the current statement; Export JSON is for backups or importing elsewhere. Pro includes a BAS/GST activity statement worksheet (G1, 1A, G11, 1B, 9) you can download as PDF or Excel and use when lodging with the ATO. Check that your Profile salary, driver type and TFN flag look right before you share the report, and switch financial year in the top bar if you’re reviewing a prior year.",
      ],
    },
    forecast: {
      title: "Financial Forecast",
      body: [
        "Financial Forecast projects where the year is heading from what you’ve already logged. Real-time mode uses your current income and deductions and extrapolates toward EOFY; Manual mode lets you type projected income and deductions and recalculate on demand.",
        "Projected totals can be viewed monthly, quarterly or yearly so you can plan cash flow and tax set-asides. Scenario cards show alternate paths (for example higher deductions or different income) without changing your ledgers — useful before you commit to a claim pattern for the rest of the year.",
        "Travel allowance days are snapshotted from each payslip or remittance scan when Travel or LAFHA appears. The same card also appears on the Dashboard. The bar shows days claimed so far versus days in the financial year so you can plan EOFY travel claims with prior knowledge of how many Travel / LAFHA days you’ve already been paid for.",
      ],
    },
    profile: {
      title: "Profile",
      body: [
        "You sign in once on GoTaxation Hub, then Taxation Hub opens. Profile is where you set your display name, employer, annual salary, licence class, driver type and work vehicle (rigid / B-double / road train), and tick whether your TFN is with your employer. Start typing an employer (e.g. “Lindsay”) to pick from known transport fleets — we’ll then ask your driver type and fill a standard salary, licence class and vehicle you can still edit before saving.",
        "Account tools cover email on file, password changes, and optional presets so new expenses start closer to how you work. New profiles start on Free (15 uploads/month + 1 on-screen EOFY report). Pro is the paid plan with unlimited scans, PDF/JSON export and forecast. Pro+ adds accountant share, extra entity, partnership seat, BAS/GST pack, cloud OCR and priority support. After login or logout the page reloads so every tab shows your data only.",
        "Primary mod can create or delete driver profiles, upgrade or downgrade Free ↔ Pro+, and add, edit or remove that driver’s Taxation Hub ledger. Opening another user does not switch your signed-in session. Guests can browse read-only; uploads and ledger changes need a signed-in GoTaxation Hub profile.",
      ],
    },
  };

  const SUITE_HELP = {
    dashboard: {
      title: "Dashboard",
      body: [
        "The Dashboard is your home screen for the selected financial year. Top stats show Net income (income in hand), Deductible expenses, Net taxable income minus expenses, and Total Spend vs Net Income as a percentage. Two large pie charts sit underneath: Snapshot (net income in hand / deductible / net taxable minus expenses with colour legend totals) and Total Spend vs Net Income (blue income, red spend).",
        "Work travel nights shows how many overnight work-travel days you’ve claimed so far versus days in the financial year — the same snapshot as Financial Forecast. Days come from payslip travel-allowance counters (or amount ÷ Tables 1–3 meals + incidentals). This is not the employee truck driver meal table. Living-away-from-home for sales, marketing and similar occupations uses the FBT weekly food component (for example TD 2025/2 $341/week for one adult), not a truck daily stack. Open the payslip list on the card and use Edit nights if OCR missed days on a slip.",
        "Allowance caps use the ATO reasonable amounts for ordinary employees (TD Tables 1–3, Melbourne as the representative capital city): meals + accommodation + incidentals for the salary band. Overtime meal is listed separately and is not mixed into the overnight travel total. Change the financial year in the top bar and both cards refresh for that year’s Taxation Determination.",
      ],
    },
    income: {
      title: "Income & remittances",
      body: [
        "Use Income to record payslips, remittances and other earnings for the selected financial year. Tap Scan with camera for a live amber frame so you can fit the top of the payslip and the date, or upload a photo or PDF with Upload file — OCR pulls gross, net and related fields when it can, then you approve before save. Manual entry is available when you prefer to type amounts yourself. You can also import a bank .csv: credits land as income (pays, remittances) and you can flip a debit to expenses after review.",
        "Choose an income type from the menu, keep descriptions clear, and use the ledger to edit or remove rows. Edit asks which fields to change so the form stays readable — pick one or several. On a payslip row you can set Work travel nights and travel-allowance $ if a scan missed them — the Dashboard Work travel nights total updates from those fields.",
        "The income gallery only shows documents saved as income, so expense receipts won’t block a payslip upload. After a scan, tap Approve & save — photos can sit in the gallery before they appear in the ledger; if a photo says Needs approval, use Finish approval. When you scan a remittance or invoice, the approve amount prefers net income / net pay when that wording appears; otherwise it uses the largest pay figure (not GST or PAYG). Sign in before uploading so everything lands in your profile, not the shared guest store.",
      ],
    },
    forecast: {
      title: "Financial Forecast",
      body: [
        "Financial Forecast projects where the year is heading from what you’ve already logged. Real-time mode uses your current income and deductions and extrapolates toward EOFY; Manual mode lets you type projected income and deductions and recalculate on demand.",
        "Projected totals can be viewed monthly, quarterly or yearly so you can plan cash flow and tax set-asides. Scenario cards show alternate paths (for example higher deductions or different income) without changing your ledgers — useful before you commit to a claim pattern for the rest of the year.",
        "Work travel nights are snapshotted from each payslip or remittance scan when a travel allowance appears. The same card also appears on the Dashboard. Nights use ordinary-employee Tables 1–3 (not truck-driver Table 5). The bar shows nights claimed so far versus days in the financial year so you can plan EOFY travel claims.",
      ],
    },
    report: {
      title: "EOFY Report",
      body: [
        "The EOFY performance statement summarises income, deductions and estimated tax for the selected year. Pro downloads the PDF/JSON pack. Pro+ adds a read-only accountant share link with a lodgement brief (payers, return labels, refund or payable, and gaps for PAYG, sole trader or partnership), a BAS/GST activity statement worksheet (G1, 1A, G11, 1B, 9) you can download as PDF or Excel and use when lodging with the ATO, and a multi-year comparison for your agent.",
      ],
    },
    profile: {
      title: "Profile",
      body: [
        "Taxpayer profile sets your registration type (employee, sole trader or partnership), occupation, ABN and GST. Pro+ can add one extra entity on this login (for example PAYG plus a side sole trader) and seat the other partner on a partnership ledger. Plan is Free, Pro ($10/month or $110/year) or Pro+ ($18/month or $190/year).",
      ],
    },
  };

  function helpEntry(topic) {
    const base = HELP[topic] || HELP.dashboard;
    if (typeof document !== "undefined" && document.body && document.body.classList.contains("gotax-suite")) {
      return SUITE_HELP[topic] || base;
    }
    return base;
  }

  function renderHelp(topic) {
    const entry = helpEntry(topic);
    const titleEl = document.getElementById("support-help-title");
    const bodyEl = document.getElementById("support-help-body");
    if (titleEl) titleEl.textContent = entry.title;
    if (bodyEl) {
      bodyEl.innerHTML = entry.body.map((p) => `<p>${p}</p>`).join("");
    }
    document.querySelectorAll(".support-help-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.helpTopic === topic);
    });
  }

  function setStatus(msg, { isError, isSuccess } = {}) {
    const el = document.getElementById("support-contact-status");
    if (!el) return;
    el.textContent = "";
    el.classList.remove("banner", "support-status-success", "support-status-error");
    if (isError) el.classList.add("banner", "support-status-error");
    if (isSuccess) el.classList.add("support-status-success");
    if (!msg) return;
    if (typeof msg === "string") {
      el.textContent = msg;
      return;
    }
    el.appendChild(msg);
  }

  function showDeliveryConfirmation({
    supportEmail,
    userEmail,
    confirmationSent,
    emailed,
    mailto,
    error,
  }) {
    const inbox =
      supportEmail ||
      (document.body && document.body.classList.contains("gotax-suite")
        ? "support@gotaxationsuite.com"
        : "support@gotaxationhub.com");
    const wrap = document.createElement("div");
    wrap.className = "support-confirm-notice";

    const title = document.createElement("p");
    title.className = "support-confirm-title";
    title.textContent = emailed ? "Support request sent" : "Could not email support";
    wrap.appendChild(title);

    const line1 = document.createElement("p");
    line1.textContent = emailed
      ? `Your message has been sent to the developer (${inbox}).`
      : `Your message was saved on the server, but it was not emailed to ${inbox}. Use the link below so the request reaches the inbox.`;
    wrap.appendChild(line1);
    if (!emailed && error) {
      const errLine = document.createElement("p");
      errLine.className = "muted";
      errLine.textContent = error;
      wrap.appendChild(errLine);
    }

    const line2 = document.createElement("p");
    if (confirmationSent) {
      line2.textContent = `A confirmation notice was also sent to ${userEmail}. Check your inbox (and spam) for “we received your support request”.`;
    } else if (emailed) {
      line2.textContent = `We’ll reply to ${userEmail}. If you want a copy in your own sent mail, use the link below.`;
    } else {
      line2.textContent = `Tap Email ${inbox} now so the developer receives this request.`;
    }
    wrap.appendChild(line2);

    if (mailto) {
      const line3 = document.createElement("p");
      line3.className = "muted";
      const a = document.createElement("a");
      a.href = mailto;
      a.textContent = emailed ? "Open a copy in your email app" : `Email ${inbox} now`;
      line3.appendChild(a);
      wrap.appendChild(line3);
    }

    setStatus(wrap, { isSuccess: Boolean(emailed), isError: !emailed });
  }

  async function onSubmit(e) {
    e.preventDefault();
    const form = e.target;
    const name = form.name.value.trim();
    const email = form.email.value.trim();
    const phone = form.phone.value.trim();
    const message = form.message.value.trim();
    const btn = document.getElementById("support-send");
    if (btn) btn.disabled = true;
    setStatus("Sending your support request…");

    try {
      // API is declared in app.js (same page) and listed for ESLint earlier in this file.
      const base = API || `${window.location.origin}/api/haulage`;
      const res = await fetch(`${base}/support/contact`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ name, email, phone, message }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setStatus(data.error || "Could not send your message.", { isError: true });
        return;
      }

      const emailed = Boolean(data.emailed);
      const confirmationSent = Boolean(data.confirmationSent);
      const supportEmail =
        data.supportEmail ||
        (document.body && document.body.classList.contains("gotax-suite")
          ? "support@gotaxationsuite.com"
          : "support@gotaxationhub.com");

      // The request is already saved on the server. Never show FormSubmit
      // activation (or a failed inbox) as an error — offer mailto as a copy.
      showDeliveryConfirmation({
        supportEmail,
        userEmail: email,
        confirmationSent,
        emailed,
        mailto: data.mailto || `mailto:${supportEmail}`,
        error: data.error || "",
      });
      form.reset();
    } catch {
      setStatus(
        "Network error — please try again or email support@gotaxationhub.com.",
        {
          isError: true,
        }
      );
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function wrapSetView() {
    if (typeof globalThis.setView !== "function") return;
    if (globalThis.setView.__haulageSupportWrapped) return;
    const prev = globalThis.setView;
    function supportAwareSetView(name) {
      const result = prev.apply(this, arguments);
      if (name === "support") {
        const title = document.getElementById("page-title");
        if (title) title.textContent = "Support";
      }
      return result;
    }
    supportAwareSetView.__haulageSupportWrapped = true;
    globalThis.setView = supportAwareSetView;
  }

  function start() {
    const form = document.getElementById("support-contact-form");
    if (form) form.addEventListener("submit", onSubmit);

    document.querySelectorAll(".support-help-btn").forEach((btn) => {
      btn.addEventListener("click", () => renderHelp(btn.dataset.helpTopic));
    });
    renderHelp("dashboard");

    // Wrap after other enhancement patches (category menus) have run.
    wrapSetView();
    setTimeout(wrapSetView, 0);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();

/* --- Car Expenses: work-vehicle presets on profile ----------------------- */
(function () {
  "use strict";

  const API = `${window.location.origin}/api/haulage`;
  let cars = [];
  let editingId = null;

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function byId(id) {
    return document.getElementById(id);
  }

  const ATO_EXAMPLE_WORK_USE = 63;
  const CAR_CLAIM_CATEGORIES = new Set([
    "vehicle_car",
    "fuel",
    "repairs_maintenance",
    "tyres",
    "registration_insurance",
    "parking_tolls",
  ]);

  function formatCarLine(car) {
    if (!car) return "";
    const bits = [];
    if (car.make || car.model) bits.push([car.make, car.model].filter(Boolean).join(" "));
    if (car.registration) bits.push(`Rego ${car.registration}`);
    if (car.engineSize) bits.push(`Engine ${car.engineSize}`);
    if (car.odometerReading) bits.push(`Odometer ${car.odometerReading}`);
    if (car.estimatedWorkUsePercent != null) bits.push(`Work use ${car.estimatedWorkUsePercent}%`);
    return bits.join(" · ");
  }

  function compileActiveText(list) {
    const active = (list || []).filter((c) => c.active);
    if (!active.length) {
      return "No active work cars on file. Add a vehicle below and mark it Active for ATO work-use claims.";
    }
    return [
      "Active work vehicle(s) for ATO car expense claims:",
      ...active.map((c, i) => `${i + 1}. ${formatCarLine(c)}`),
    ].join("\n");
  }

  function primaryActiveCar() {
    return cars.find((c) => c.active) || null;
  }

  function syncWorkUseSliderDisplay() {
    const slider = byId("car-vehicle-workuse");
    const display = byId("car-vehicle-workuse-display");
    if (!slider || !display) return;
    display.textContent = String(slider.value);
    slider.setAttribute("aria-valuenow", slider.value);
  }

  /** Prefill Car Expenses claim form work-use % from the active vehicle. */
  function applyActiveCarWorkUseToClaimForm() {
    const form = byId("expense-form");
    const field = form && form.elements && form.elements.workUsePercent;
    if (!field) return;
    const car = primaryActiveCar();
    if (!car || car.estimatedWorkUsePercent == null) return;
    const pct = Math.min(100, Math.max(0, Number(car.estimatedWorkUsePercent) || 0));
    field.value = String(pct);
    field.dataset.fromCarProfile = "1";
    field.title = `From active work vehicle (${formatCarLine(car)})`;
    // Nudge the live deduction preview used by app.js.
    try {
      field.dispatchEvent(new Event("input", { bubbles: true }));
    } catch {
      /* ignore */
    }
  }
  window.haulageApplyCarWorkUse = applyActiveCarWorkUseToClaimForm;

  function setMessage(msg, isError) {
    const el = byId("car-vehicles-message");
    if (!el) return;
    el.textContent = msg || "";
    el.dataset.error = isError ? "1" : "";
  }

  function readCarsFromState() {
    try {
      if (typeof state !== "undefined" && state.records && state.records.profile) {
        return Array.isArray(state.records.profile.cars)
          ? state.records.profile.cars.map((c) => ({ ...c }))
          : [];
      }
    } catch {
      /* ignore */
    }
    return cars.slice();
  }

  function writeCarsToState(next) {
    cars = next.map((c) => ({ ...c }));
    try {
      if (typeof state !== "undefined" && state.records) {
        state.records.profile = state.records.profile || {};
        state.records.profile.cars = cars.map((c) => ({ ...c }));
      }
    } catch {
      /* ignore */
    }
  }

  function render() {
    const listEl = byId("car-vehicles-list");
    const compiled = byId("car-vehicles-compiled");
    const status = byId("car-vehicles-status");
    if (!listEl) return;

    const list = cars;
    const activeCount = list.filter((c) => c.active).length;
    if (compiled) compiled.value = compileActiveText(list);
    if (status) {
      if (!list.length) {
        status.textContent = "No vehicles saved";
        status.classList.remove("has-active");
      } else if (activeCount) {
        status.textContent = `${activeCount} active · ${list.length} on file`;
        status.classList.add("has-active");
      } else {
        status.textContent = `${list.length} on file · none active`;
        status.classList.remove("has-active");
      }
    }

    if (!list.length) {
      listEl.innerHTML = `<p class="muted small">No work vehicles yet — open “Add or edit” below.</p>`;
      return;
    }

    listEl.innerHTML = list
      .map((car) => {
        const title = [car.make, car.model].filter(Boolean).join(" ") || "Work vehicle";
        const detail = [
          car.registration ? `Rego ${esc(car.registration)}` : "",
          car.engineSize ? `Engine ${esc(car.engineSize)}` : "",
          car.odometerReading ? `Odo ${esc(car.odometerReading)}` : "",
          car.estimatedWorkUsePercent != null ? `${esc(car.estimatedWorkUsePercent)}% work use` : "",
        ]
          .filter(Boolean)
          .join(" · ");
        const activeClass = car.active ? " is-active" : "";
        const badge = car.active ? `<span class="car-vehicle-badge">Active</span>` : "";
        return `<article class="car-vehicle-card${activeClass}" data-car-id="${esc(car.id)}">
          <span class="car-vehicle-light" aria-hidden="true" title="${car.active ? "Active" : "Inactive"}"></span>
          <div class="car-vehicle-meta">
            <strong>${esc(title)}</strong>
            <p class="muted">${detail || "—"}</p>
            ${badge}
          </div>
          <div class="car-vehicle-actions">
            <button type="button" class="btn secondary small" data-car-toggle="${esc(car.id)}">${
              car.active ? "Deactivate" : "Activate"
            }</button>
            <button type="button" class="btn secondary small" data-car-edit="${esc(car.id)}">Edit</button>
            <button type="button" class="btn danger small" data-car-remove="${esc(car.id)}">Remove</button>
          </div>
        </article>`;
      })
      .join("");

    applyActiveCarWorkUseToClaimForm();
  }

  function resetForm() {
    editingId = null;
    const form = byId("car-vehicle-form");
    if (form) form.reset();
    if (byId("car-vehicle-id")) byId("car-vehicle-id").value = "";
    if (byId("car-vehicle-active")) byId("car-vehicle-active").checked = true;
    if (byId("car-vehicle-workuse")) byId("car-vehicle-workuse").value = String(ATO_EXAMPLE_WORK_USE);
    if (byId("car-vehicle-odometer")) byId("car-vehicle-odometer").value = "";
    syncWorkUseSliderDisplay();
    const cancel = byId("car-vehicle-cancel");
    if (cancel) cancel.hidden = true;
    const save = byId("car-vehicle-save");
    if (save) save.textContent = "Save vehicle to profile";
  }

  function fillForm(car) {
    editingId = car.id;
    byId("car-vehicle-id").value = car.id || "";
    byId("car-vehicle-make").value = car.make || "";
    byId("car-vehicle-model").value = car.model || "";
    byId("car-vehicle-rego").value = car.registration || "";
    byId("car-vehicle-engine").value = car.engineSize || "";
    if (byId("car-vehicle-odometer")) {
      byId("car-vehicle-odometer").value = car.odometerReading || "";
    }
    if (byId("car-vehicle-workuse")) {
      byId("car-vehicle-workuse").value = String(
        car.estimatedWorkUsePercent != null ? car.estimatedWorkUsePercent : ATO_EXAMPLE_WORK_USE
      );
      syncWorkUseSliderDisplay();
    }
    byId("car-vehicle-active").checked = Boolean(car.active);
    const cancel = byId("car-vehicle-cancel");
    if (cancel) cancel.hidden = false;
    const save = byId("car-vehicle-save");
    if (save) save.textContent = "Update vehicle";
    byId("car-vehicle-make")?.focus();
  }

  async function persistCars(next, okMsg) {
    const res = await fetch(`${API}/profile`, {
      method: "PUT",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cars: next }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || "Could not save vehicles.");
    }
    writeCarsToState(Array.isArray(data.profile && data.profile.cars) ? data.profile.cars : next);
    render();
    setMessage(okMsg || "Vehicles saved to your profile.");
    if (typeof window.toast === "function") window.toast(okMsg || "Work vehicles saved");
  }

  function syncFromRecords() {
    writeCarsToState(readCarsFromState());
    render();
  }

  function wire() {
    const box = byId("car-vehicles-box");
    if (!box || box.dataset.wired) return;
    box.dataset.wired = "1";

    const form = byId("car-vehicle-form");
    byId("car-vehicle-workuse")?.addEventListener("input", syncWorkUseSliderDisplay);

    form?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const make = (byId("car-vehicle-make")?.value || "").trim();
      const model = (byId("car-vehicle-model")?.value || "").trim();
      const registration = (byId("car-vehicle-rego")?.value || "").trim();
      const engineSize = (byId("car-vehicle-engine")?.value || "").trim();
      const odometerReading = (byId("car-vehicle-odometer")?.value || "").trim();
      const estimatedWorkUsePercent = Number(byId("car-vehicle-workuse")?.value ?? ATO_EXAMPLE_WORK_USE);
      const active = Boolean(byId("car-vehicle-active")?.checked);
      if (!make && !model && !registration) {
        setMessage("Enter at least a make, model or registration.", true);
        return;
      }
      const now = new Date().toISOString();
      const id = editingId || (byId("car-vehicle-id")?.value || "") || null;
      const patch = {
        make,
        model,
        registration,
        engineSize,
        odometerReading,
        estimatedWorkUsePercent,
        active,
        updatedAt: now,
      };
      let next = cars.map((c) => ({ ...c }));
      if (id && next.some((c) => c.id === id)) {
        next = next.map((c) => (c.id === id ? { ...c, ...patch } : c));
      } else {
        if (next.length >= 10) {
          setMessage("You can save up to 10 work vehicles.", true);
          return;
        }
        next.push({
          id:
            (typeof crypto !== "undefined" && crypto.randomUUID && crypto.randomUUID()) ||
            `car-${Date.now()}`,
          ...patch,
          createdAt: now,
        });
      }
      setMessage("Saving…");
      try {
        await persistCars(next, active ? "Vehicle saved and marked Active" : "Vehicle saved");
        resetForm();
      } catch (err) {
        setMessage(err.message || "Save failed — sign in on Profile first.", true);
      }
    });

    byId("car-vehicle-cancel")?.addEventListener("click", () => {
      resetForm();
      setMessage("");
    });

    byId("car-vehicles-list")?.addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-car-toggle], [data-car-edit], [data-car-remove]");
      if (!btn) return;
      const toggleId = btn.getAttribute("data-car-toggle");
      const editId = btn.getAttribute("data-car-edit");
      const removeId = btn.getAttribute("data-car-remove");
      if (editId) {
        const car = cars.find((c) => c.id === editId);
        if (car) fillForm(car);
        return;
      }
      if (toggleId) {
        const next = cars.map((c) =>
          c.id === toggleId
            ? { ...c, active: !c.active, updatedAt: new Date().toISOString() }
            : c
        );
        try {
          await persistCars(
            next,
            next.find((c) => c.id === toggleId)?.active
              ? "Vehicle activated"
              : "Vehicle deactivated"
          );
        } catch (err) {
          setMessage(err.message || "Could not update vehicle.", true);
        }
        return;
      }
      if (removeId) {
        const car = cars.find((c) => c.id === removeId);
        const label = car ? formatCarLine(car) || "this vehicle" : "this vehicle";
        if (!window.confirm(`Remove ${label} from your profile?`)) return;
        const next = cars.filter((c) => c.id !== removeId);
        try {
          await persistCars(next, "Vehicle removed");
          if (editingId === removeId) resetForm();
        } catch (err) {
          setMessage(err.message || "Could not remove vehicle.", true);
        }
      }
    });
  }

  function enrichCarPreviewNote(body) {
    const box = byId("expense-preview");
    if (!box || box.classList.contains("hidden")) return;
    const pct = Number(body.workUsePercent);
    if (!Number.isFinite(pct)) return;
    let note = box.querySelector(".car-workuse-preview-note");
    if (!note) {
      note = document.createElement("p");
      note.className = "muted small car-workuse-preview-note";
      box.appendChild(note);
    }
    const active = primaryActiveCar();
    const fromProfile =
      body.workUseFromCarProfile ||
      (active && pct === Number(active.estimatedWorkUsePercent));
    note.textContent =
      body.category === "vehicle_car" && body.method === "cents_per_km"
        ? `Work kilometres should already be work-only (cents/km). Active vehicle estimate on file: ${pct}%.`
        : `Deductible uses ${pct}% work use${
            fromProfile ? " from your active vehicle profile" : ""
          }.`;
  }

  // Refresh when app.js reloads /records; enrich car deduction previews.
  const origFetch = window.fetch;
  window.fetch = async function (...args) {
    const res = await origFetch.apply(this, args);
    try {
      const url = typeof args[0] === "string" ? args[0] : args[0] && args[0].url;
      const options = args[1] || {};
      if (url && /\/records(\?|$)/.test(String(url))) {
        res
          .clone()
          .json()
          .then((data) => {
            if (data && data.profile) {
              writeCarsToState(Array.isArray(data.profile.cars) ? data.profile.cars : []);
              render();
            }
          })
          .catch(() => {});
      }
      if (
        url &&
        /\/expenses\/preview(\?|$)/.test(String(url)) &&
        String(options.method || "GET").toUpperCase() === "POST"
      ) {
        let body = {};
        try {
          body = options.body ? JSON.parse(options.body) : {};
        } catch {
          body = {};
        }
        if (CAR_CLAIM_CATEGORIES.has(body.category)) {
          // Wait a tick so app.js can paint #expense-preview first.
          setTimeout(() => enrichCarPreviewNote(body), 0);
        }
      }
    } catch {
      /* ignore */
    }
    return res;
  };

  // After app.js resets work-use to 100 on save, restore the active car %.
  const expenseForm = byId("expense-form");
  if (expenseForm && !expenseForm.dataset.carWorkUseWired) {
    expenseForm.dataset.carWorkUseWired = "1";
    expenseForm.addEventListener("submit", () => {
      setTimeout(() => applyActiveCarWorkUseToClaimForm(), 0);
    });
    expenseForm.addEventListener("change", (e) => {
      if (e.target && e.target.name === "category" && CAR_CLAIM_CATEGORIES.has(e.target.value)) {
        applyActiveCarWorkUseToClaimForm();
      }
    });
  }

  function start() {
    wire();
    syncFromRecords();
    syncWorkUseSliderDisplay();
    applyActiveCarWorkUseToClaimForm();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();

/* --- Car Expenses sidebar view (under Income) ----------------------------
 * Formerly an Expenses sub-tab. Own nav item + #view-car-expenses; setView
 * title + work-use prefill live here. Car claim saves return to this view.
 */
(function () {
  "use strict";

  const CAR_CLAIM_IDS = new Set([
    "vehicle_car",
    "fuel",
    "repairs_maintenance",
    "tyres",
    "registration_insurance",
    "parking_tolls",
  ]);

  const TITLE = "Car Expenses and Claims";

  function onCarExpensesView() {
    const title = document.getElementById("page-title");
    if (title) title.textContent = TITLE;
    if (typeof window.haulageApplyCarWorkUse === "function") {
      window.haulageApplyCarWorkUse();
    }
  }

  function wrapSetView() {
    if (typeof globalThis.setView !== "function") return;
    if (globalThis.setView.__haulageCarExpensesWrapped) return;
    const prev = globalThis.setView;
    function carExpensesSetView(name) {
      const result = prev.apply(this, arguments);
      if (name === "car-expenses") onCarExpensesView();
      return result;
    }
    carExpensesSetView.__haulageCarExpensesWrapped = true;
    if (prev.__haulageSupportWrapped) carExpensesSetView.__haulageSupportWrapped = true;
    if (prev.__haulageExpensesPaneWrapped) carExpensesSetView.__haulageExpensesPaneWrapped = true;
    if (prev.__haulageAwaitingWrapped) carExpensesSetView.__haulageAwaitingWrapped = true;
    globalThis.setView = carExpensesSetView;
  }

  function shouldReturnToCarExpenses(ctx) {
    // Hub stays on Expenses. Suite returns to Car Expenses only when that view was already open.
    if (!ctx || !ctx.suite) return false;
    if (!ctx.startedOnCar) return false;
    return CAR_CLAIM_IDS.has(ctx.category);
  }

  function revealSavedExpense(entry) {
    window.__haulageBlockRefreshAll = 0;
    window.__haulageSkipNextRefreshAll = false;
    if (!entry || !entry.date) return;
    const start =
      globalThis.HaulageWeeks && typeof globalThis.HaulageWeeks.weekStartMonday === "function"
        ? globalThis.HaulageWeeks.weekStartMonday(entry.date)
        : null;
    const todayStart =
      globalThis.HaulageWeeks && typeof globalThis.HaulageWeeks.weekStartMonday === "function"
        ? globalThis.HaulageWeeks.weekStartMonday(
            `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, "0")}-${String(
              new Date().getDate()
            ).padStart(2, "0")}`
          )
        : null;
    function revealWeek(key) {
      try {
        const chosen = localStorage.getItem(key);
        if (chosen === "all") return;
        const visible = chosen || todayStart;
        if (start && visible && start !== visible) localStorage.setItem(key, "all");
      } catch {
        /* ignore */
      }
    }
    revealWeek("haulage-ledger-week-expense");
    revealWeek("haulage-gallery-week-expense");
  }

  function wrapAfterExpenseSaved() {
    if (typeof globalThis.afterExpenseSaved !== "function") return;
    if (globalThis.afterExpenseSaved.__haulageCarExpensesWrapped) return;
    const prev = globalThis.afterExpenseSaved;
    async function wrapped(entry, _message) {
      const suite = Boolean(document.body && document.body.classList.contains("gotax-suite"));
      const carView = document.getElementById("view-car-expenses");
      const startedOnCar = Boolean(carView && carView.classList.contains("active"));
      revealSavedExpense(entry);
      await prev.apply(this, arguments);
      if (entry && entry.receiptId && typeof window.haulageRevealReceiptPhoto === "function") {
        window.haulageRevealReceiptPhoto(entry.receiptId);
      }
      if (
        shouldReturnToCarExpenses({
          suite,
          startedOnCar,
          category: entry && entry.category,
        }) &&
        typeof globalThis.setView === "function"
      ) {
        globalThis.setView("car-expenses");
      }
    }
    wrapped.__haulageCarExpensesWrapped = true;
    globalThis.afterExpenseSaved = wrapped;
  }

  function start() {
    wrapSetView();
    wrapAfterExpenseSaved();
    setTimeout(wrapSetView, 0);
    setTimeout(wrapAfterExpenseSaved, 0);
    setTimeout(wrapSetView, 500);
    setTimeout(wrapAfterExpenseSaved, 500);
    // One-time migrate: users who last left Expenses on the car sub-tab.
    try {
      if (localStorage.getItem("haulage-expenses-pane") === "car") {
        localStorage.removeItem("haulage-expenses-pane");
      }
    } catch {
      /* ignore */
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();

/* --- Narrow FY picker (app.js still builds ±15/20 by default) ------------ */
(function () {
  "use strict";

  /** Keep in sync with lib/fy-window.js */
  const FY_YEARS_BACK = 6;
  const FY_YEARS_FORWARD = 3;

  function globalFn(name) {
    try {
      const fn = globalThis[name];
      return typeof fn === "function" ? fn : null;
    } catch {
      return null;
    }
  }

  function formatFy(startYear) {
    const fn = globalFn("formatFinancialYearValue");
    if (fn) return fn(startYear);
    const y = Math.floor(Number(startYear));
    return `${y}-${String(y + 1).slice(-2)}`;
  }

  function formatFyLabel(fy) {
    const fn = globalFn("formatFinancialYearLabel");
    if (fn) return fn(fy);
    return `FY ${String(fy).replace("-", "–")}`;
  }

  function currentFy() {
    const fn = globalFn("getCurrentFinancialYear");
    if (fn) return fn();
    const now = new Date();
    const startYear = now.getMonth() >= 6 ? now.getFullYear() : now.getFullYear() - 1;
    return formatFy(startYear);
  }

  function buildWindow(yearsBack, yearsForward) {
    const currentStart = Number(currentFy().split("-")[0]);
    const years = [];
    for (let y = currentStart + yearsForward; y >= currentStart - yearsBack; y -= 1) {
      years.push(formatFy(y));
    }
    return years;
  }

  /**
   * Replacement for app.js populateFinancialYearSelect — same DOM contract,
   * 6 past + 3 future. Slides automatically each 1 July via currentFy().
   */
  function populateFinancialYearSelectNarrow(selectedFy) {
    const sel = document.getElementById("fy-select");
    const profileSel = document.getElementById("profile-financial-year");
    const targets = [sel, profileSel].filter(Boolean);
    if (!targets.length) return;

    const current = currentFy();
    const currentStart = Number(current.split("-")[0]);
    const years = buildWindow(FY_YEARS_BACK, FY_YEARS_FORWARD);
    let fy = selectedFy;
    try {
      const appState = globalThis.state;
      if (!fy && appState && appState.financialYear) fy = appState.financialYear;
    } catch {
      /* ignore */
    }
    fy = fy || current;

    if (!years.includes(fy)) {
      years.push(fy);
      years.sort((a, b) => Number(b.split("-")[0]) - Number(a.split("-")[0]));
    }

    const future = years.filter((y) => Number(y.split("-")[0]) > currentStart);
    const present = years.filter((y) => y === current || Number(y.split("-")[0]) === currentStart);
    const past = years.filter((y) => Number(y.split("-")[0]) < currentStart);

    const optionHtml = (list) =>
      list.map((y) => `<option value="${y}">${formatFyLabel(y)}</option>`).join("");

    const html = [
      future.length
        ? `<optgroup label="Future (up to +${FY_YEARS_FORWARD} years)">${optionHtml(future)}</optgroup>`
        : "",
      present.length ? `<optgroup label="Current">${optionHtml(present)}</optgroup>` : "",
      past.length ? `<optgroup label="Past">${optionHtml(past)}</optgroup>` : "",
    ].join("");

    for (const target of targets) {
      target.innerHTML = html;
      target.value = fy;
      if (target.value !== fy) {
        requestAnimationFrame(() => {
          target.value = fy;
        });
      }
    }

    try {
      const appState = globalThis.state;
      if (appState) appState.financialYear = fy;
    } catch {
      /* ignore */
    }
    const fyLabelEl = document.getElementById("fy-label");
    if (fyLabelEl) fyLabelEl.textContent = String(fy).replace("-", "–");
  }

  // Override the verbatim app.js function so refreshAll / align / init re-use this window.
  globalThis.populateFinancialYearSelect = populateFinancialYearSelectNarrow;

  function clampNow() {
    let selected = null;
    try {
      const appState = globalThis.state;
      if (appState && appState.financialYear) selected = appState.financialYear;
    } catch {
      /* ignore */
    }
    const top = document.getElementById("fy-select");
    if (!selected && top && top.value) selected = top.value;
    populateFinancialYearSelectNarrow(selected || currentFy());
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", clampNow);
  } else {
    clampNow();
  }
})();

/* --- App version label (PR-count based; shown under Support) ------------- */
(function () {
  "use strict";

  async function loadVersionLabels() {
    const nodes = document.querySelectorAll("[data-app-version]");
    try {
      const base =
        typeof API !== "undefined" && API
          ? API
          : `${window.location.origin}/api/haulage`;
      const res = await fetch(`${base}/version`, { credentials: "same-origin" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return;
      if (data.label) {
        nodes.forEach((el) => {
          el.textContent = data.label;
          if (data.prNumber != null) el.title = `PR #${data.prNumber}`;
        });
      }
    } catch {
      /* keep static fallback in HTML */
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      void loadVersionLabels();
    });
  } else {
    void loadVersionLabels();
  }
})();

/* --- Live version + delete a photo or PDF whose file is already gone -----
 * An open app keeps the page it loaded. Ask the server which build is live
 * and reload when that number changes, unless a scan, camera, or form is in
 * use. Gallery Delete uses an in-page confirm so a missing file can still
 * be removed when the phone does not show window.confirm.
 */
(function () {
  "use strict";
  /* global closeReceiptViewer, receiptImageCache */

  const RELOAD_KEY = "haulage-live-reloaded-for";
  let toldToReopen = false;
  let deletePrompt = null;
  let receiptWrite = 0;

  function pageBuild() {
    const meta = document.querySelector('meta[name="haulage-build"]');
    return meta ? Number(meta.getAttribute("content")) : 0;
  }

  function apiBase() {
    if (typeof API !== "undefined" && API) return API;
    return `${window.location.origin}/api/haulage`;
  }

  function readReloadedFor() {
    try {
      return sessionStorage.getItem(RELOAD_KEY) || "";
    } catch {
      return "";
    }
  }

  function writeReloadedFor(value) {
    try {
      sessionStorage.setItem(RELOAD_KEY, String(value));
    } catch {
      /* private mode */
    }
  }

  function pageIsBusy() {
    if (receiptWrite > 0) return true;
    const camera = document.getElementById("receipt-camera-modal");
    if (camera && !camera.hidden) return true;
    const ocr = document.getElementById("ocr-progress");
    if (ocr && !ocr.hidden && !ocr.classList.contains("hidden")) return true;
    if (document.querySelector(".scan-confirm")) return true;
    if (document.getElementById("enh-dup-modal")) return true;
    const viewer = document.getElementById("receipt-viewer");
    if (viewer && !viewer.classList.contains("hidden")) return true;
    if (document.getElementById("enh-delete-receipt")) return true;
    const active = document.activeElement;
    if (!active || active === document.body || active === document.documentElement) return false;
    const tag = active.tagName;
    if (tag === "TEXTAREA" || tag === "SELECT") return true;
    if (tag === "INPUT") {
      const type = String(active.type || "text").toLowerCase();
      if (!["button", "submit", "reset", "checkbox", "radio", "file", "hidden"].includes(type)) {
        return true;
      }
    }
    return false;
  }

  function decide(serverPr) {
    const api = globalThis.HaulageLiveReload;
    if (!api || typeof api.decideLiveReload !== "function") {
      return { reload: false, reason: "missing" };
    }
    return api.decideLiveReload({
      pagePr: pageBuild(),
      serverPr: serverPr,
      busy: pageIsBusy(),
      alreadyReloadedFor: readReloadedFor(),
    });
  }

  async function checkLiveVersion() {
    if (!pageBuild()) return;
    try {
      const res = await fetch(`${apiBase()}/version?t=${Date.now()}`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = await res.json().catch(() => ({}));
      const decision = decide(data && data.prNumber);
      if (decision.reload) {
        writeReloadedFor(decision.serverPr);
        window.location.reload();
        return;
      }
      if (decision.reason === "already-reloaded" && !toldToReopen) {
        toldToReopen = true;
        if (typeof toast === "function") {
          toast("A new version is ready. Close the app and open it again to finish updating.");
        }
      }
    } catch {
      /* the next check will try again */
    }
  }

  function startLiveVersion() {
    setTimeout(() => void checkLiveVersion(), 4000);
    setInterval(() => void checkLiveVersion(), 60000);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") void checkLiveVersion();
    });
    window.addEventListener("focus", () => void checkLiveVersion());
  }

  function receiptLabel(receiptId) {
    let receipt = null;
    try {
      if (typeof findReceipt === "function") receipt = findReceipt(receiptId);
    } catch {
      receipt = null;
    }
    return (receipt && receipt.filename) || "this photo or PDF";
  }

  function forgetReceipt(receiptId) {
    try {
      if (typeof state !== "undefined" && state.records && Array.isArray(state.records.receipts)) {
        state.records.receipts = state.records.receipts.filter((row) => row && row.id !== receiptId);
      }
    } catch {
      /* records not loaded yet */
    }
    try {
      if (typeof receiptImageCache !== "undefined" && receiptImageCache && receiptImageCache.delete) {
        receiptImageCache.delete(receiptId);
      }
    } catch {
      /* cache is local to the page */
    }
    document.querySelectorAll(".receipt-card").forEach((card) => {
      const id = card.dataset.receiptCard || card.dataset.receiptId;
      if (id === receiptId) card.remove();
    });
  }

  function closeDeletePrompt(result) {
    const pending = deletePrompt;
    deletePrompt = null;
    if (pending && pending.overlay) pending.overlay.remove();
    if (pending) pending.resolve(Boolean(result));
  }

  function askDelete(label) {
    if (deletePrompt) return Promise.resolve(false);
    return new Promise((resolve) => {
      const overlay = document.createElement("div");
      overlay.id = "enh-delete-receipt";
      overlay.className = "enh-delete-receipt";
      overlay.innerHTML = `
        <div class="enh-delete-receipt-card" role="dialog" aria-modal="true" aria-labelledby="enh-delete-receipt-title">
          <h3 id="enh-delete-receipt-title">Delete photo only?</h3>
          <p>${String(label)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")}</p>
          <p class="muted">The file is removed. The amount stays in the ledger. This still works when the photo is already missing.</p>
          <div class="enh-delete-receipt-actions">
            <button type="button" class="btn secondary" data-enh-delete-cancel>Cancel</button>
            <button type="button" class="btn danger" data-enh-delete-confirm>Delete photo only</button>
          </div>
        </div>`;
      deletePrompt = { overlay, resolve };
      overlay.addEventListener("click", (event) => {
        if (event.target === overlay || event.target.closest("[data-enh-delete-cancel]")) {
          closeDeletePrompt(false);
          return;
        }
        if (event.target.closest("[data-enh-delete-confirm]")) closeDeletePrompt(true);
      });
      document.body.appendChild(overlay);
      const cancel = overlay.querySelector("[data-enh-delete-cancel]");
      if (cancel) cancel.focus();
    });
  }

  async function deleteStoredReceipt(receiptId) {
    if (!receiptId) return false;
    const ok = await askDelete(receiptLabel(receiptId));
    if (!ok) return false;
    receiptWrite += 1;
    let res;
    try {
      res = await fetch(`${apiBase()}/receipts/${encodeURIComponent(receiptId)}`, {
        method: "DELETE",
        credentials: "same-origin",
        cache: "no-store",
      });
    } catch {
      if (typeof toast === "function") toast("Could not delete photo");
      return false;
    } finally {
      receiptWrite = Math.max(0, receiptWrite - 1);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok && res.status !== 404) {
      if (typeof toast === "function") toast(data.error || "Could not delete photo");
      return false;
    }
    forgetReceipt(receiptId);
    try {
      if (typeof closeReceiptViewer === "function") closeReceiptViewer();
    } catch {
      /* viewer already closed */
    }
    if (typeof toast === "function") {
      toast(res.status === 404 ? "Removed the missing photo" : "Scanned photo deleted");
    }
    try {
      if (typeof refreshAll === "function") await refreshAll();
    } catch {
      /* the card is already gone locally */
    }
    return true;
  }

  function receiptIdFromDeleteClick(target) {
    const galleryBtn = target && target.closest ? target.closest("[data-del-receipt]") : null;
    if (galleryBtn) return galleryBtn.getAttribute("data-del-receipt") || "";
    const viewerBtn = target && target.closest ? target.closest("#receipt-viewer-delete") : null;
    if (!viewerBtn) return "";
    return globalThis.__haulageActiveReceiptId || "";
  }

  function bindDelete() {
    document.addEventListener(
      "click",
      (event) => {
        const id = receiptIdFromDeleteClick(event.target);
        if (!id) return;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        void deleteStoredReceipt(id);
      },
      true
    );
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !deletePrompt) return;
      event.preventDefault();
      closeDeletePrompt(false);
    });
  }

  function start() {
    bindDelete();
    startLiveVersion();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();

/* --- Profile employer predictive text + driver-type salary defaults ------
 * Typeahead against GET /employers. Picking a known fleet asks for driver
 * type, then fills annual salary + licence class from market defaults.
 */
(function () {
  "use strict";

  const API = `${window.location.origin}/api/haulage`;
  let debounceTimer = null;
  let activeIndex = -1;
  let latestQuery = "";
  let defaultsCache = null;

  function esc(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function employerInput() {
    return (
      document.getElementById("profile-employer") ||
      document.querySelector('#profile-form input[name="employer"]')
    );
  }

  function suggestionsEl() {
    return document.getElementById("profile-employer-suggestions");
  }

  function hideSuggestions() {
    const list = suggestionsEl();
    if (!list) return;
    list.hidden = true;
    list.innerHTML = "";
    activeIndex = -1;
  }

  function setActive(list, index) {
    const buttons = [...list.querySelectorAll("button[data-employer]")];
    activeIndex = index;
    buttons.forEach((btn, i) => {
      btn.setAttribute("aria-selected", i === index ? "true" : "false");
    });
    buttons[index]?.scrollIntoView({ block: "nearest" });
  }

  async function loadDefaults() {
    if (defaultsCache) return defaultsCache;
    try {
      const res = await fetch(`${API}/driver-role-defaults`, {
        credentials: "same-origin",
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(data.defaults)) {
        defaultsCache = data.defaults;
        return defaultsCache;
      }
    } catch {
      /* fall through */
    }
    defaultsCache = [];
    return defaultsCache;
  }

  function applyRoleDefaults(role) {
    if (!role) return;
    const form = document.getElementById("profile-form");
    const typeSelect =
      document.getElementById("driver-type") ||
      form?.elements?.driverType;
    const salaryInput =
      document.getElementById("profile-annual-salary") ||
      form?.elements?.annualSalary;
    const licenceSelect = document.getElementById("profile-licence-class");

    const comboSelect = document.getElementById("profile-work-combination");
    if (comboSelect) comboSelect.dataset.userSet = "";
    if (typeSelect && role.driverType) {
      typeSelect.value = role.driverType;
      typeSelect.dataset.userSet = "1";
    }
    if (salaryInput && role.annualSalary != null) {
      salaryInput.value = String(role.annualSalary);
      salaryInput.dispatchEvent(new Event("input", { bubbles: true }));
      salaryInput.dispatchEvent(new Event("change", { bubbles: true }));
    }
    if (licenceSelect && role.licenceClass) {
      licenceSelect.value = role.licenceClass;
    }
    typeSelect?.dispatchEvent(new Event("change", { bubbles: true }));
    licenceSelect?.dispatchEvent(new Event("change", { bubbles: true }));

    const label = role.label || role.driverType;
    const money = Number(role.annualSalary).toLocaleString("en-AU");
    if (typeof window.toast === "function") {
      window.toast(
        `${label}: salary set to $${money} (${role.licenceClass || "licence"}). Review and Save profile.`
      );
    }
  }

  async function askDriverType(employerName) {
    const defaults = await loadDefaults();
    if (!defaults.length) return;

    document.getElementById("enh-driver-type-modal")?.remove();

    return new Promise((resolve) => {
      const modal = document.createElement("div");
      modal.id = "enh-driver-type-modal";
      modal.className = "enh-dup-modal";
      const options = defaults
        .map(
          (d) => `
          <button type="button" data-role="${esc(d.id)}">
            <strong>${esc(d.label)}</strong>
            <span>${esc(d.description || "")}</span>
            <span>Guide salary $${Number(d.annualSalary).toLocaleString("en-AU")} · ${esc(
              d.licenceLabel || d.licenceClass || ""
            )}</span>
          </button>`
        )
        .join("");
      modal.innerHTML = `
        <div class="enh-dup-backdrop" data-role-close></div>
        <div class="enh-dup-card" role="dialog" aria-modal="true" aria-labelledby="enh-driver-type-title">
          <h3 id="enh-driver-type-title">Driver type at ${esc(employerName)}</h3>
          <p>Pick the role that best matches your work so we can set a standard annual salary and licence class. You can still edit either before saving.</p>
          <div class="enh-driver-type-options">${options}</div>
          <div class="enh-dup-actions">
            <button type="button" class="btn" data-role-close>Skip</button>
          </div>
        </div>
      `;
      document.body.appendChild(modal);

      const finish = (roleId) => {
        modal.remove();
        resolve(roleId || null);
      };
      modal.querySelectorAll("[data-role-close]").forEach((el) => {
        el.addEventListener("click", () => finish(null));
      });
      modal.querySelectorAll("button[data-role]").forEach((btn) => {
        btn.addEventListener("click", () => finish(btn.getAttribute("data-role")));
      });
    });
  }

  async function onEmployerPicked(name) {
    const input = employerInput();
    if (!input || !name) return;
    input.value = name;
    hideSuggestions();
    input.dispatchEvent(new Event("change", { bubbles: true }));

    if (document.body.classList.contains("gotax-suite")) return;

    const roleId = await askDriverType(name);
    if (!roleId) return;
    try {
      const res = await fetch(
        `${API}/driver-role-defaults?driverType=${encodeURIComponent(roleId)}`,
        { credentials: "same-origin" }
      );
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.default) applyRoleDefaults(data.default);
    } catch {
      const defaults = await loadDefaults();
      const row = defaults.find((d) => d.id === roleId);
      if (row) {
        applyRoleDefaults({
          driverType: row.id,
          label: row.label,
          annualSalary: row.annualSalary,
          licenceClass: row.licenceClass,
        });
      }
    }
  }

  async function fetchSuggestions(q) {
    latestQuery = q;
    if (q.trim().length < 2) {
      hideSuggestions();
      return;
    }
    try {
      const res = await fetch(
        `${API}/employers?q=${encodeURIComponent(q.trim())}&limit=10`,
        { credentials: "same-origin" }
      );
      const data = await res.json().catch(() => ({}));
      if (q !== latestQuery) return;
      const list = suggestionsEl();
      const input = employerInput();
      if (!list || !input) return;
      const rows = Array.isArray(data.employers) ? data.employers : [];
      if (!rows.length) {
        hideSuggestions();
        return;
      }
      list.innerHTML = rows
        .map(
          (e) =>
            `<li role="option"><button type="button" data-employer="${esc(e.name)}">${esc(
              e.name
            )}</button></li>`
        )
        .join("");
      list.hidden = false;
      activeIndex = -1;
      list.querySelectorAll("button[data-employer]").forEach((btn) => {
        btn.addEventListener("mousedown", (ev) => {
          ev.preventDefault();
          void onEmployerPicked(btn.getAttribute("data-employer"));
        });
      });
    } catch {
      hideSuggestions();
    }
  }

  function start() {
    const input = employerInput();
    const list = suggestionsEl();
    if (!input || !list) return;

    // Keep the suggestions list under an input wrap for absolute positioning.
    if (!input.parentElement?.classList?.contains("profile-employer-input-wrap")) {
      const wrap = document.createElement("span");
      wrap.className = "profile-employer-input-wrap";
      input.replaceWith(wrap);
      wrap.appendChild(input);
      wrap.appendChild(list);
    } else if (list.parentElement !== input.parentElement) {
      input.parentElement.appendChild(list);
    }

    input.setAttribute("autocomplete", "organization");
    input.addEventListener("input", () => {
      clearTimeout(debounceTimer);
      const q = input.value;
      debounceTimer = setTimeout(() => {
        void fetchSuggestions(q);
      }, 180);
    });
    input.addEventListener("keydown", (ev) => {
      if (list.hidden) return;
      const buttons = [...list.querySelectorAll("button[data-employer]")];
      if (!buttons.length) return;
      if (ev.key === "ArrowDown") {
        ev.preventDefault();
        setActive(list, Math.min(buttons.length - 1, activeIndex + 1));
      } else if (ev.key === "ArrowUp") {
        ev.preventDefault();
        setActive(list, Math.max(0, activeIndex - 1));
      } else if (ev.key === "Enter" && activeIndex >= 0) {
        ev.preventDefault();
        void onEmployerPicked(buttons[activeIndex].getAttribute("data-employer"));
      } else if (ev.key === "Escape") {
        hideSuggestions();
      }
    });
    input.addEventListener("blur", () => {
      setTimeout(hideSuggestions, 150);
    });

    void loadDefaults();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();

/* --- Unconfirmed income/expense scans (gallery photo, no ledger row) -----
 * /receipts/scan saves the image immediately; the ledger row is only created
 * when the user clicks Approve. Navigating away leaves orphans in the gallery.
 * Soft-deleted ledger rows can leave the same symptom (linked id, no active row).
 */
(function () {
  "use strict";
  /* global findReceipt, getDetectedTotalsClient */

  const fmt = (n) =>
    new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(n) || 0);

  function esc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function apiBase() {
    return typeof API !== "undefined" && API ? API : `${window.location.origin}/api/haulage`;
  }

  function notify(msg) {
    if (typeof toast === "function") toast(msg);
  }

  function receipts() {
    return (typeof state !== "undefined" && state && state.records && state.records.receipts) || [];
  }

  function activeIncome() {
    return (typeof state !== "undefined" && state && state.records && state.records.income) || [];
  }

  function activeExpenses() {
    return (typeof state !== "undefined" && state && state.records && state.records.expenses) || [];
  }

  function purposeOf(r) {
    if (!r) return null;
    if (r.purpose === "income" || r.purpose === "expense") return r.purpose;
    if (r.linkedIncomeId) return "income";
    if (r.linkedExpenseId) return "expense";
    if (r.ocrResult && r.ocrResult.documentType === "income") return "income";
    return "expense";
  }

  function isAwaiting(r, purpose) {
    if (!r || !(r.hasImage || r.imagePath)) return false;
    if (r.linkedIncomeId || r.linkedExpenseId) return false;
    if (r.awaitingConfirm === true) return !purpose || purposeOf(r) === purpose;
    if (r.awaitingConfirm === false) return false;
    const p = purposeOf(r);
    if (purpose && p !== purpose) return false;
    return p === "income" || p === "expense";
  }

  function isMissingLink(r, purpose) {
    if (!r || !(r.hasImage || r.imagePath)) return false;
    // Only the server flag. Inferring from a lagging expense list flashes
    // "Not in ledger" on a photo that was just approved.
    if (r.missingLinkedLedger === true) return !purpose || purposeOf(r) === purpose;
    return false;
  }

  function listAwaiting(purpose) {
    return receipts().filter((r) => isAwaiting(r, purpose));
  }

  function listMissing(purpose) {
    return receipts().filter((r) => isMissingLink(r, purpose));
  }

  function awaitingFuelNeeded(category, ocr) {
    if (document.body.classList.contains("gotax-suite")) return false;
    if (category === "fuel" || category === "adblue_fluids") return true;
    return Number(ocr && ocr.dieselLitres) > 0 || /\b(diesel|distillate)\b/i.test(String((ocr && (ocr.fuelType || ocr.description)) || ""));
  }

  function bindAwaitingFuelFields(modal, ocr, purpose) {
    if (!modal || purpose === "income" || document.body.classList.contains("gotax-suite")) return;
    const select = modal.querySelector("#enh-await-category");
    const sync = () => {
      const category = (select && select.value) || (ocr && ocr.suggestedCategory) || "";
      const needed = awaitingFuelNeeded(category, ocr);
      let litres = modal.querySelector("#enh-await-litres");
      if (!needed) {
        modal.querySelectorAll("[data-await-fuel]").forEach((el) => el.remove());
        return;
      }
      if (litres) return;
      const grid = modal.querySelector(".scan-confirm-form");
      if (!grid) return;
      const wrap = document.createElement("div");
      wrap.setAttribute("data-await-fuel", "1");
      wrap.className = "span-2";
      wrap.innerHTML = `<label>Diesel litres<input type="number" id="enh-await-litres" min="0" step="0.01" value="${esc(
        (ocr && (ocr.dieselLitres || (ocr.fuelTaxCredit && ocr.fuelTaxCredit.litres))) || ""
      )}" /></label>
        <label class="checkbox"><input type="radio" name="enh-await-ftc-use" value="on_road" ${
          ocr && ocr.fuelTaxCredit && ocr.fuelTaxCredit.use === "off_road" ? "" : "checked"
        } /> On public roads</label>
        <label class="checkbox"><input type="radio" name="enh-await-ftc-use" value="off_road" ${
          ocr && ocr.fuelTaxCredit && ocr.fuelTaxCredit.use === "off_road" ? "checked" : ""
        } /> Off-road or auxiliary (higher rate)</label>`;
      const desc = modal.querySelector("#enh-await-desc");
      if (desc && desc.closest("label")) desc.closest("label").insertAdjacentElement("beforebegin", wrap);
      else grid.appendChild(wrap);
    };
    if (select && !select.dataset.awaitFuelWatch) {
      select.dataset.awaitFuelWatch = "1";
      select.addEventListener("change", sync);
    }
    sync();
  }

  function ensureBanner(viewId, bannerId) {
    const view = document.getElementById(viewId);
    if (!view) return null;
    let banner = document.getElementById(bannerId);
    if (banner) return banner;
    banner = document.createElement("div");
    banner.id = bannerId;
    banner.className = "enh-awaiting-banner hidden";
    banner.setAttribute("role", "status");
    view.insertBefore(banner, view.firstChild);
    return banner;
  }

  function rebuildDetectedTotals(ocr) {
    if (typeof getDetectedTotalsClient === "function") {
      try {
        const t = getDetectedTotalsClient(ocr || {});
        if (Array.isArray(t)) return t;
      } catch {
        /* fall through */
      }
    }
    const amount = Number(ocr && (ocr.grossTotal ?? ocr.amount));
    if (Number.isFinite(amount) && amount > 0) {
      return [{ label: "Amount", amount, primary: true }];
    }
    return [];
  }

  function primaryAmount(ocr, totals) {
    if (ocr && (ocr.creditNote || Number(ocr.amount) < 0)) {
      const signed = Number(ocr.amount);
      if (Number.isFinite(signed) && signed !== 0) return signed;
    }
    const fromTotals = (totals || []).find((t) => t.primary)?.amount ?? (totals || [])[0]?.amount;
    const n = Number(fromTotals ?? ocr?.grossTotal ?? ocr?.amount ?? ocr?.netPay);
    return Number.isFinite(n) && n !== 0 ? n : "";
  }

  function canonicalScanCategory(id) {
    const key = String(id || "")
      .trim()
      .toLowerCase()
      .replace(/[_-]+/g, " ")
      .replace(/\s+/g, " ");
    if (
      key === "parking" ||
      key === "tolls" ||
      key === "tolls & road user charges" ||
      key === "parking tolls & road charges" ||
      key === "parking, tolls & road charges" ||
      key === "parking, tolls & road charges (work)"
    ) {
      return "parking_tolls";
    }
    if (key === "insurance business" || key === "business insurance") return "insurance_business";
    if (!/\s/.test(String(id || "").trim())) return String(id || "").trim();
    return String(id || "").trim();
  }
  globalThis.haulageCanonicalCategory = canonicalScanCategory;

  function officialScanCategoryLabel(id) {
    const canonical = canonicalScanCategory(id);
    const suite = Boolean(document.body && document.body.classList.contains("gotax-suite"));
    if (canonical === "insurance_business" && suite) return "Business insurance";
    if (canonical === "tax_affairs") return "Cost of managing tax affairs";
    if (canonical === "parking_tolls") {
      return suite ? "Parking, tolls & road charges (work)" : "Parking tolls & road charges";
    }
    if (!suite) {
      const hub = {
        fuel: "Truck fuel & AdBlue",
        meals: "Overnight travel meals",
        meals_breakfast: "Breakfast",
        meals_lunch: "Lunch",
        meals_dinner: "Dinner",
        repairs_maintenance: "Repairs & maintenance",
        tyres: "Tyres",
        registration_insurance: "Registration, insurance & NHVR",
        weighbridge: "Weighbridge & NHVR compliance",
        cleaning_supplies: "Truck cleaning (truck washing)",
        office_admin: "Stationery, logbook & work diary",
      };
      if (hub[canonical]) return hub[canonical];
    }
    return "";
  }
  globalThis.haulageOfficialCategoryLabel = officialScanCategoryLabel;

  function installOfficialCategoryLabels() {
    if (typeof globalThis.categoryLabel !== "function" || globalThis.categoryLabel.__official) return;
    const orig = globalThis.categoryLabel;
    function wrapped(id) {
      const canonical = canonicalScanCategory(id);
      const official = officialScanCategoryLabel(canonical);
      let fromMenu = "";
      try {
        fromMenu = orig(canonical) || "";
      } catch {
        fromMenu = "";
      }
      const rawSlug = String(canonical || "").replace(/_/g, " ");
      const rawInput = String(id || "").replace(/_/g, " ");
      if (official && (!fromMenu || fromMenu === rawSlug || fromMenu === rawInput || fromMenu === canonical)) {
        return official;
      }
      return fromMenu || official || rawSlug;
    }
    wrapped.__official = true;
    globalThis.categoryLabel = wrapped;
  }

  function categoryOptionHtml(selected) {
    const id = canonicalScanCategory(selected || "other_work");
    const cats =
      (typeof state !== "undefined" && state.standards && state.standards.categories) || [];
    const official = officialScanCategoryLabel(id);
    if (!cats.length) {
      const label = official || id;
      return `<option value="${esc(id)}" selected>${esc(label)}</option>`;
    }
    const known = cats.some((row) => row.id === id);
    const options = cats
      .map(
        (row) =>
          `<option value="${esc(row.id)}"${row.id === id ? " selected" : ""}>${esc(row.label)}</option>`
      )
      .join("");
    if (known) return options;
    const fallback = official || id;
    return `<option value="${esc(id)}" selected>${esc(fallback)}</option>${options}`;
  }

  function gstFieldValue(ocr) {
    const source = ocr || {};
    const raw = source.gstAmount != null && source.gstAmount !== "" ? source.gstAmount : source.gst;
    const n = Number(raw);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
  }

  function readAwaitingGst(ocr) {
    const el = document.getElementById("enh-await-gst");
    if (el && el.value !== "") {
      const n = Number(el.value);
      if (Number.isFinite(n)) return Math.round(n * 100) / 100;
    }
    return gstFieldValue(ocr);
  }

  async function postConfirm(receiptId, purpose, payload) {
    const res = await fetch(`${apiBase()}/receipts/${encodeURIComponent(receiptId)}/confirm`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmed: true, purpose, ...payload }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Could not save to ledger");
    return data;
  }

  /** Self-contained approve modal — does not rely on app.js pendingReceiptConfirm. */
  function openApproveModal(receipt, purpose) {
    document.getElementById("enh-awaiting-modal")?.remove();
    const o = receipt.ocrResult || {};
    const totals = rebuildDetectedTotals(o);
    const amount = primaryAmount(o, totals);
    const entity = o.entity || o.vendor || o.payer || "";
    const dateMissing = Boolean(o.dateNeedsInput) || !o.date;
    const date = dateMissing ? "" : o.date;
    const vendorMissing = Boolean(o.vendorNeedsInput) || !entity;

    const modal = document.createElement("div");
    modal.id = "enh-awaiting-modal";
    modal.className = "enh-dup-modal";
    const incomeTypes =
      (typeof state !== "undefined" && state.standards && state.standards.incomeTypes) || [];
    const suggestedType = o.suggestedIncomeType || o.type || "";
    const incomeTypeField = incomeTypes.length
      ? `<label>Income type
          <select id="enh-await-type" required>
            <option value="">Choose income type…</option>
            ${incomeTypes
              .map(
                (t) =>
                  `<option value="${esc(t.id)}"${t.id === suggestedType ? " selected" : ""}>${esc(t.label)}</option>`
              )
              .join("")}
          </select>
        </label>`
      : `<label>Income type<input type="text" id="enh-await-type" value="${esc(suggestedType)}" required /></label>`;
    const fyNote = o.fyWarning
      ? `<p class="tag warn">${esc(o.fyWarning)}</p>
         <label class="checkbox"><input type="checkbox" id="enh-await-fy-ok" /> Save this date even though it is outside the selected financial year</label>`
      : "";
    const descValue = o.description || (Array.isArray(o.lineItems) && o.lineItems[0]) || "";
    const incomeFields =
      purpose === "income"
        ? `
          <label>Entity / company<input type="text" id="enh-await-entity" value="${esc(entity)}" /></label>
          ${incomeTypeField}
          <label>Gross Pay ($)<input type="number" id="enh-await-gross" step="0.01" value="${esc(
            o.grossTotal ?? amount
          )}" /></label>
          <label>GST ($)<input type="number" id="enh-await-gst" step="0.01" value="${esc(
            gstFieldValue(o)
          )}" /></label>
          <label>Living Away from Home days (LAFHA)<input type="number" id="enh-await-overnight-days" step="1" min="0" max="31" value="${esc(
            (o.travelAllowance && o.travelAllowance.overnightDays) || ""
          )}" /></label>`
        : `
          <label>Vendor<input type="text" id="enh-await-entity" class="${vendorMissing ? "enh-needs-input" : ""}" value="${esc(vendorMissing ? "" : entity)}" /></label>
          <label>Category<select id="enh-await-category">${categoryOptionHtml(o.suggestedCategory)}</select></label>
          <label>GST ($)<input type="number" id="enh-await-gst" step="0.01" value="${esc(
            gstFieldValue(o)
          )}" /></label>`;

    modal.innerHTML = `
      <div class="enh-dup-backdrop" data-enh-await-cancel></div>
      <div class="enh-dup-card" role="dialog" aria-modal="true" aria-labelledby="enh-await-title">
        <h3 id="enh-await-title">Approve &amp; add to ${purpose === "income" ? "income" : "expense"} ledger</h3>
        <p class="muted"><strong>${esc(receipt.filename || "Document")}</strong> was scanned but never approved — that is why the photo shows in the gallery with no ledger row.</p>
        <div class="form-grid scan-confirm-form">
          <label>Date<input type="date" id="enh-await-date" class="${dateMissing ? "enh-needs-input" : ""}" value="${esc(date)}" /></label>
          ${dateMissing ? '<p class="enh-vendor-missing banner">Date was not read. Enter the date printed on the document.</p>' : ""}
          ${vendorMissing ? '<p class="enh-vendor-missing banner">Vendor was not read. Enter the business on the document.</p>' : ""}
          ${incomeFields}
          <label>${purpose === "income" ? "Net Pay ($)" : "Amount ($)"}<input type="number" id="enh-await-amount" step="0.01" value="${esc(
            purpose === "income" ? o.netPay ?? amount : amount
          )}" required /></label>
          ${
            purpose !== "income" &&
            !document.body.classList.contains("gotax-suite") &&
            (Number(o.dieselLitres) > 0 || /\b(diesel|distillate)\b/i.test(String(o.fuelType || o.description || "")))
              ? `<label>Diesel litres<input type="number" id="enh-await-litres" min="0" step="0.01" value="${esc(
                  o.dieselLitres || (o.fuelTaxCredit && o.fuelTaxCredit.litres) || ""
                )}" /></label>
          <label class="checkbox"><input type="radio" name="enh-await-ftc-use" value="on_road" ${
            (o.fuelTaxCredit && o.fuelTaxCredit.use) === "off_road" ? "" : "checked"
          } /> On public roads</label>
          <label class="checkbox"><input type="radio" name="enh-await-ftc-use" value="off_road" ${
            (o.fuelTaxCredit && o.fuelTaxCredit.use) === "off_road" ? "checked" : ""
          } /> Off-road or auxiliary (higher rate)</label>`
              : ""
          }
          <label class="span-2">Description<input type="text" id="enh-await-desc" value="${esc(
            descValue
          )}" /></label>
          ${fyNote}
        </div>
        <div class="enh-dup-actions">
          <button type="button" class="btn secondary" data-enh-await-cancel>Cancel</button>
          <button type="button" class="btn primary" data-enh-await-save>Approve &amp; save</button>
        </div>
      </div>`;
    document.body.appendChild(modal);
    bindAwaitingFuelFields(modal, o, purpose);

    const close = () => modal.remove();
    modal.querySelectorAll("[data-enh-await-cancel]").forEach((el) => {
      el.addEventListener("click", close);
    });
    modal.querySelector("[data-enh-await-save]")?.addEventListener("click", () => {
      void (async () => {
        const amt = Number(document.getElementById("enh-await-amount")?.value);
        if (!Number.isFinite(amt) || amt === 0) {
          notify("Enter the document total. Use a negative amount for a credit note.");
          document.getElementById("enh-await-amount")?.focus();
          return;
        }
        const awaitDate = String(document.getElementById("enh-await-date")?.value || "").trim();
        if (!awaitDate) {
          notify("Date was not read. Enter the date printed on the document.");
          document.getElementById("enh-await-date")?.focus();
          return;
        }
        const grossVal = Number(document.getElementById("enh-await-gross")?.value) || amt;
        const chosenType = document.getElementById("enh-await-type")?.value || "";
        if (purpose === "income" && !chosenType) {
          notify("Choose an income type before saving");
          document.getElementById("enh-await-type")?.focus();
          return;
        }
        if (o.fyWarning && !document.getElementById("enh-await-fy-ok")?.checked) {
          notify("This date is outside the selected financial year — tick the box to save it anyway");
          return;
        }
        const payload =
          purpose === "income"
            ? {
                date: document.getElementById("enh-await-date")?.value || date,
                entity: document.getElementById("enh-await-entity")?.value || entity,
                payer: document.getElementById("enh-await-entity")?.value || entity,
                amount: amt,
                grossTotal: grossVal,
                taxableIncome: grossVal,
                gstAmount: readAwaitingGst(o),
                netPay: amt,
                type: chosenType,
                acknowledgeOutsideFy: Boolean(o.fyWarning),
                description: document.getElementById("enh-await-desc")?.value || o.description || "",
                travelAllowanceAmount: (() => {
                  const taAmt = o.travelAllowance && Number(o.travelAllowance.amount);
                  return Number.isFinite(taAmt) && taAmt > 31 ? taAmt : undefined;
                })(),
                overnightDays: (() => {
                  const n = Number(document.getElementById("enh-await-overnight-days")?.value);
                  return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
                })(),
                overnightDaysSource: "confirm",
              }
            : {
                date: document.getElementById("enh-await-date")?.value || date,
                vendor: document.getElementById("enh-await-entity")?.value || entity,
                category: document.getElementById("enh-await-category")?.value || "other_work",
                amount: amt,
                gstAmount: readAwaitingGst(o),
                description: document.getElementById("enh-await-desc")?.value || o.description || "",
                workUsePercent: 100,
                fuelType: o.fuelType || "",
                dieselLitres: (() => {
                  const typed = Number(document.getElementById("enh-await-litres")?.value);
                  if (typed > 0) return typed;
                  const scanned = Number(o.dieselLitres || (o.fuelTaxCredit && o.fuelTaxCredit.litres));
                  return scanned > 0 ? scanned : undefined;
                })(),
                fuelTaxCreditUse:
                  document.querySelector('input[name="enh-await-ftc-use"]:checked')?.value ||
                  (o.fuelTaxCredit && o.fuelTaxCredit.use) ||
                  (Number(o.dieselLitres) > 0 ? "on_road" : undefined),
              };
        try {
          const btn = modal.querySelector("[data-enh-await-save]");
          if (btn) {
            btn.disabled = true;
            btn.textContent = "Saving…";
          }
          const saved = await postConfirm(receipt.id, purpose, payload);
          close();
          notify(
            purpose === "income"
              ? `${fmt(amt)} added to Income`
              : `${fmt(amt)} added to Expenses`
          );
          if (typeof setView === "function") setView(purpose === "income" ? "income" : "expenses");
          if (typeof window.haulageReleaseLedgerRefresh === "function") window.haulageReleaseLedgerRefresh();
          if (typeof window.haulageClearApproveSurfaces === "function") window.haulageClearApproveSurfaces();
          if (typeof window.haulageApplyConfirmedReceipt === "function") {
            window.haulageApplyConfirmedReceipt(purpose, saved && saved.entry, receipt.id);
          }
          if (typeof refreshAll === "function") await refreshAll();
          else scheduleRefreshUi();
          if (typeof window.haulageRefreshAlerts === "function") {
            try {
              await window.haulageRefreshAlerts();
            } catch {
              /* banner can wait */
            }
          }
          if (saved && saved.entry && saved.entry.receiptId && typeof window.haulageRevealReceiptPhoto === "function") {
            window.haulageRevealReceiptPhoto(saved.entry.receiptId);
          } else if (typeof globalThis.renderReceiptGallery === "function") {
            globalThis.renderReceiptGallery();
          }
        } catch (err) {
          notify(err.message || "Save failed");
          const btn = modal.querySelector("[data-enh-await-save]");
          if (btn) {
            btn.disabled = false;
            btn.textContent = "Approve & save";
          }
        }
      })();
    });

    if (typeof setView === "function") setView(purpose === "income" ? "income" : "expenses");
  }

  function resumeApproval(receipt, purpose) {
    openApproveModal(receipt, purpose);
  }

  async function discardReceipt(receiptId) {
    const res = await fetch(`${apiBase()}/receipts/${encodeURIComponent(receiptId)}`, {
      method: "DELETE",
      credentials: "same-origin",
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Could not discard upload");
    return data;
  }

  async function restoreLedger(purpose, entryId) {
    const path = purpose === "income" ? "income" : "expenses";
    const res = await fetch(`${apiBase()}/${path}/${encodeURIComponent(entryId)}/restore`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Could not restore ledger entry");
    return data;
  }

  function renderBanner(purpose) {
    const viewId = purpose === "income" ? "view-income" : "view-expenses";
    const bannerId = purpose === "income" ? "enh-income-awaiting" : "enh-expense-awaiting";
    const banner = ensureBanner(viewId, bannerId);
    if (!banner) return;

    const awaiting = listAwaiting(purpose);
    const missing = listMissing(purpose);
    if (!awaiting.length && !missing.length) {
      banner.classList.add("hidden");
      banner.innerHTML = "";
      return;
    }

    const noun = purpose === "income" ? "income" : "expense";
    const parts = [];
    if (awaiting.length) {
      parts.push(
        `<strong>${awaiting.length}</strong> scanned ${noun} document${
          awaiting.length === 1 ? "" : "s"
        } still need approval before ${
          awaiting.length === 1 ? "it appears" : "they appear"
        } in the ledger.`
      );
    }
    if (missing.length) {
      parts.push(
        `<strong>${missing.length}</strong> ${noun} photo${
          missing.length === 1 ? "" : "s"
        } link to ${noun} removed from the ledger — restore to bring ${
          missing.length === 1 ? "it" : "them"
        } back.`
      );
    }

    const firstAwait = awaiting[0];
    const firstMissing = missing[0];
    const actions = [];
    if (firstAwait) {
      actions.push(
        `<button type="button" class="btn primary" data-enh-resume="${esc(
          firstAwait.id
        )}" data-purpose="${purpose}">Finish approval</button>`
      );
      actions.push(
        `<button type="button" class="btn secondary" data-enh-discard="${esc(
          firstAwait.id
        )}">Discard scan</button>`
      );
    }
    if (firstMissing) {
      const linkId =
        purpose === "income" ? firstMissing.linkedIncomeId : firstMissing.linkedExpenseId;
      if (linkId) {
        actions.push(
          `<button type="button" class="btn primary" data-enh-restore="${esc(
            linkId
          )}" data-purpose="${purpose}">Restore to ledger</button>`
        );
      }
    }

    banner.classList.remove("hidden");
    banner.innerHTML = `
      <div class="enh-awaiting-copy">
        <p>${parts.join(" ")}</p>
        <p class="muted">Photos can appear in the gallery as soon as you upload — the ledger only updates after you approve (or restore).</p>
      </div>
      <div class="enh-awaiting-actions">${actions.join("")}</div>`;
  }

  let refreshScheduled = false;
  function scheduleRefreshUi() {
    if (refreshScheduled) return;
    refreshScheduled = true;
    requestAnimationFrame(() => {
      refreshScheduled = false;
      refreshUi();
    });
  }

  function decorateGalleryCards(purpose) {
    const galleryId = purpose === "income" ? "income-gallery" : "receipt-gallery";
    const gallery = document.getElementById(galleryId);
    if (!gallery) return;
    const awaitingIds = new Set(listAwaiting(purpose).map((r) => r.id));
    const missingIds = new Set(listMissing(purpose).map((r) => r.id));

    gallery.querySelectorAll(".receipt-card[data-receipt-card]").forEach((card) => {
      const id = card.getAttribute("data-receipt-card");
      if (!id) return;
      let badge = card.querySelector(".enh-awaiting-badge");
      const needsApprove = awaitingIds.has(id);
      const needsRestore = missingIds.has(id);
      if (!needsApprove && !needsRestore) {
        if (badge) badge.remove();
        card.querySelector(".enh-awaiting-card-actions")?.remove();
        return;
      }
      const badgeText = needsApprove ? "Needs approval" : "Not in ledger";
      if (!badge) {
        badge = document.createElement("span");
        badge.className = "enh-awaiting-badge";
        card.appendChild(badge);
      }
      if (badge.textContent !== badgeText) badge.textContent = badgeText;

      let actions = card.querySelector(".enh-awaiting-card-actions");
      let desiredHtml = "";
      if (needsApprove) {
        desiredHtml = `
            <button type="button" class="btn primary small" data-enh-resume="${esc(
              id
            )}" data-purpose="${purpose}">Finish approval</button>
            <button type="button" class="btn secondary small" data-enh-discard="${esc(
              id
            )}">Discard</button>`;
      } else if (needsRestore) {
        const r = receipts().find((x) => x.id === id);
        const linkId = purpose === "income" ? r?.linkedIncomeId : r?.linkedExpenseId;
        desiredHtml = linkId
          ? `<button type="button" class="btn primary small" data-enh-restore="${esc(
              linkId
            )}" data-purpose="${purpose}">Restore</button>`
          : "";
      }
      if (!desiredHtml) {
        if (actions) actions.remove();
        return;
      }
      if (!actions) {
        actions = document.createElement("div");
        actions.className = "enh-awaiting-card-actions";
        card.appendChild(actions);
      }
      if (actions.dataset.enhHtml !== desiredHtml) {
        actions.innerHTML = desiredHtml;
        actions.dataset.enhHtml = desiredHtml;
      }
    });
  }

  function renderDashboardAwaiting() {
    const host = document.getElementById("view-dashboard");
    if (!host) return;
    let banner = document.getElementById("enh-dashboard-awaiting");
    if (!banner) {
      banner = document.createElement("div");
      banner.id = "enh-dashboard-awaiting";
      banner.className = "enh-awaiting-banner";
      banner.setAttribute("role", "status");
      host.insertBefore(banner, host.firstChild);
    }
    const count = listAwaiting("income").length + listAwaiting("expense").length;
    if (!count) {
      banner.classList.add("hidden");
      banner.innerHTML = "";
      return;
    }
    banner.classList.remove("hidden");
    banner.innerHTML = `<p><strong>${count} item${count === 1 ? "" : "s"} awaiting approval.</strong> Scanned photos stay in the gallery until you approve them onto the ledger.</p>`;
  }
  window.__haulageRenderDashboardAwaiting = renderDashboardAwaiting;

  function refreshUi() {
    renderBanner("income");
    renderBanner("expense");
    renderDashboardAwaiting();
    decorateGalleryCards("income");
    decorateGalleryCards("expense");
  }

  async function onClick(e) {
    const resume = e.target.closest("[data-enh-resume]");
    if (resume) {
      e.preventDefault();
      e.stopPropagation();
      const id = resume.getAttribute("data-enh-resume");
      const purpose = resume.getAttribute("data-purpose") || "income";
      const receipt =
        (typeof findReceipt === "function" && findReceipt(id)) ||
        receipts().find((r) => r.id === id);
      if (!receipt) {
        notify("Could not find that scan");
        return;
      }
      resumeApproval(receipt, purpose);
      return;
    }

    const discardBtn = e.target.closest("[data-enh-discard]");
    if (discardBtn) {
      e.preventDefault();
      e.stopPropagation();
      const id = discardBtn.getAttribute("data-enh-discard");
      if (!id || discardBtn.disabled) return;
      if (!window.confirm("Discard this scanned upload? The photo will be removed.")) return;
      discardBtn.disabled = true;
      try {
        if (typeof window.haulageReleaseLedgerRefresh === "function") window.haulageReleaseLedgerRefresh();
        if (typeof window.haulageDropReceipt === "function") window.haulageDropReceipt(id);
        await discardReceipt(id);
        if (typeof window.haulageClearApproveSurfaces === "function") window.haulageClearApproveSurfaces();
        const gallery = discardBtn.closest("#income-gallery, #receipt-gallery");
        if (gallery && gallery.id === "income-gallery" && typeof window.clearIncomeFormFields === "function") {
          window.clearIncomeFormFields();
          const incomeBox = document.getElementById("income-scan-result");
          if (incomeBox) {
            incomeBox.classList.add("hidden");
            incomeBox.innerHTML = "";
          }
          const incomePreview = document.getElementById("income-preview");
          if (incomePreview) {
            incomePreview.classList.add("hidden");
            incomePreview.innerHTML = "";
          }
        }
        if (gallery && gallery.id === "receipt-gallery" && typeof window.clearManualReceiptFields === "function") {
          const expenseBox = document.getElementById("scan-result");
          if (expenseBox && !expenseBox.classList.contains("hidden")) window.clearManualReceiptFields();
        }
        notify("Upload discarded");
        if (typeof refreshAll === "function") await refreshAll();
        else scheduleRefreshUi();
      } catch (err) {
        notify(err.message || "Discard failed");
      }
      return;
    }

    const restoreBtn = e.target.closest("[data-enh-restore]");
    if (restoreBtn) {
      e.preventDefault();
      e.stopPropagation();
      const id = restoreBtn.getAttribute("data-enh-restore");
      const purpose = restoreBtn.getAttribute("data-purpose") || "income";
      if (!id) return;
      try {
        restoreBtn.disabled = true;
        if (typeof window.haulageReleaseLedgerRefresh === "function") window.haulageReleaseLedgerRefresh();
        await restoreLedger(purpose, id);
        notify("Restored to ledger");
      } catch (err) {
        notify(err.message || "Restore failed");
      } finally {
        // Always refresh — clears a stale banner when the row was already active.
        try {
          if (typeof refreshAll === "function") await refreshAll();
          else scheduleRefreshUi();
        } catch {
          scheduleRefreshUi();
        }
        restoreBtn.disabled = false;
      }
    }
  }

  function wrapRefreshAll() {
    if (typeof globalThis.refreshAll !== "function") return;
    if (globalThis.refreshAll.__haulageAwaitingWrapped) return;
    const prevRefresh = globalThis.refreshAll;
    const quietSkip = Boolean(prevRefresh.__haulageQuietSkip);
    let refreshSeq = 0;
    async function wrappedRefresh() {
      if (!window.__haulageForceLiveRefresh) {
        if (Number(window.__haulageBlockRefreshAll) > Date.now()) return;
        if (window.__haulageSkipNextRefreshAll) {
          window.__haulageSkipNextRefreshAll = false;
          return;
        }
      }
      const seq = ++refreshSeq;
      const result = await prevRefresh.apply(this, arguments);
      if (seq !== refreshSeq) return result;
      refreshUi();
      return result;
    }
    wrappedRefresh.__haulageAwaitingWrapped = true;
    if (quietSkip) wrappedRefresh.__haulageQuietSkip = true;
    globalThis.refreshAll = wrappedRefresh;
  }

  function start() {
    installOfficialCategoryLabels();
    document.addEventListener("click", onClick, true);

    const observe = (id) => {
      const el = document.getElementById(id);
      if (!el) return;
      new MutationObserver(() => scheduleRefreshUi()).observe(el, { childList: true, subtree: true });
    };
    observe("income-gallery");
    observe("receipt-gallery");
    observe("income-list");
    observe("expense-list");
    observe("car-expense-list");
    observe("car-receipt-gallery");

    const wrapSetView = () => {
      if (typeof globalThis.setView !== "function") return;
      if (globalThis.setView.__haulageAwaitingWrapped) return;
      const prev = globalThis.setView;
      function awaitingAwareSetView(name) {
        const result = prev.apply(this, arguments);
        if (name === "income" || name === "expenses" || name === "receipts") {
          if (name === "income" && typeof renderIncomeList === "function") {
            try {
              renderIncomeList();
            } catch {
              /* list paints again after refresh */
            }
          }
          requestAnimationFrame(scheduleRefreshUi);
        }
        return result;
      }
      awaitingAwareSetView.__haulageAwaitingWrapped = true;
      if (prev.__haulageSupportWrapped) awaitingAwareSetView.__haulageSupportWrapped = true;
      globalThis.setView = awaitingAwareSetView;
    };
    wrapSetView();
    wrapRefreshAll();
    const origEofy = globalThis.refreshEofyLive;
    if (typeof origEofy === "function" && !origEofy.__haulageQuietPatch && !origEofy.__haulageSummaryGuard) {
      async function guardedEofy() {
        return origEofy.apply(this, arguments);
      }
      guardedEofy.__haulageQuietPatch = true;
      guardedEofy.__haulageSummaryGuard = true;
      globalThis.refreshEofyLive = guardedEofy;
    }
    setTimeout(wrapSetView, 0);
    setTimeout(wrapRefreshAll, 0);
    setTimeout(wrapSetView, 500);
    setTimeout(wrapRefreshAll, 500);

    scheduleRefreshUi();
    let ticks = 0;
    const iv = setInterval(() => {
      ticks += 1;
      wrapSetView();
      wrapRefreshAll();
      scheduleRefreshUi();
      if (ticks >= 15) clearInterval(iv);
    }, 400);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();

/* --- Live receipt / payslip camera with scan-frame guide -----------------
 * Opens rear camera, shows a tall receipt frame overlay (safeguard), captures
 * the framed region, then hands a File to uploadReceiptFile or uploadIncomeFile.
 */
(function () {
  "use strict";
  /* global uploadReceiptFile, uploadIncomeFile */

  let stream = null;
  let modal = null;
  let cameraPurpose = "expense";

  function notify(msg) {
    if (typeof toast === "function") toast(msg);
  }

  function cameraIsOpen() {
    return Boolean(modal && !modal.hidden);
  }

  function forceCloseCamera() {
    const bridge = nativePreviewBridge();
    if (bridge && typeof bridge.stopLivePreview === "function") {
      try {
        bridge.stopLivePreview();
      } catch {
        /* the native viewfinder is already gone */
      }
    }
    document.body.classList.remove("receipt-native-preview");
    cameraZoomRangeHeld = null;
    cameraZoomValue = 1;
    cameraDiagDevices = [];
    cameraPortraitHeld = null;
    syncCameraZoomUi();
    syncCameraDiagnostics();
    stopStream();
    const video = document.getElementById("receipt-camera-video");
    if (video) video.srcObject = null;
    if (modal) modal.hidden = true;
    document.body.style.overflow = "";
  }

  function bindCameraClose() {
    if (document.documentElement.dataset.receiptCameraClose === "1") return;
    document.documentElement.dataset.receiptCameraClose = "1";
    document.addEventListener(
      "click",
      (e) => {
        if (!e.target.closest("#receipt-camera-cancel, #receipt-camera-cancel-top, .receipt-camera-close")) {
          return;
        }
        e.preventDefault();
        forceCloseCamera();
      },
      true
    );
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Escape" || !cameraIsOpen()) return;
        e.preventDefault();
        forceCloseCamera();
      },
      true
    );
  }

  /* A4 portrait is ISO 216: 210mm × 297mm. Receipt is a till slip.
     Long is a taller roll so more of a long docket stays inside the frame. */
  const CAMERA_FRAMES = {
    a4: {
      label: "A4 invoice",
      hint: "Fit the whole A4 page inside the amber frame. Tap the page if it looks soft.",
      status: "A4 invoice",
    },
    receipt: {
      label: "Receipt",
      hint: "Include the <strong>top of the slip</strong> and the <strong>date</strong> inside the amber frame.",
      status: "Receipt",
    },
    long: {
      label: "Long receipt",
      hint: "Keep the top and the total inside the amber edges.",
      status: "Long receipt",
    },
  };
  const CAMERA_FRAME_KEY = "haulage-camera-frame";

  function savedCameraFrame() {
    try {
      const saved = sessionStorage.getItem(CAMERA_FRAME_KEY);
      if (CAMERA_FRAMES[saved]) return saved;
    } catch {
      /* private mode */
    }
    return "a4";
  }

  function applyCameraFrame(mode) {
    const key = CAMERA_FRAMES[mode] ? mode : "a4";
    try {
      sessionStorage.setItem(CAMERA_FRAME_KEY, key);
    } catch {
      /* ignore */
    }
    const frame = document.getElementById("receipt-camera-frame");
    if (frame) frame.dataset.frame = key;
    if (modal) {
      modal.querySelectorAll("[data-camera-frame]").forEach((btn) => {
        const on = btn.getAttribute("data-camera-frame") === key;
        btn.classList.toggle("is-on", on);
        btn.setAttribute("aria-pressed", on ? "true" : "false");
      });
      const hint = modal.querySelector(".receipt-camera-hint");
      if (hint) hint.innerHTML = CAMERA_FRAMES[key].hint;
    }
    const status = document.getElementById("receipt-camera-status");
    if (status) status.textContent = CAMERA_FRAMES[key].status;
    layoutCameraViewfinder();
    return key;
  }

  function purposeCopy() {
    return cameraPurpose === "income"
      ? {
          label: "Scan payslip with camera",
          shutter: "Capture payslip",
          fallbackId: "income-file",
          filename: () => `payslip-scan-${Date.now()}.jpg`,
        }
      : {
          label: "Scan receipt with camera",
          shutter: "Capture receipt",
          fallbackId: "receipt-file",
          filename: () => `receipt-scan-${Date.now()}.jpg`,
        };
  }

  function syncCameraCopy() {
    if (!modal) return;
    const copy = purposeCopy();
    modal.setAttribute("aria-label", copy.label);
    const shutter = document.getElementById("receipt-camera-shutter");
    if (shutter) shutter.setAttribute("aria-label", copy.shutter);
    applyCameraFrame(savedCameraFrame());
  }

  function ensureModal() {
    if (modal) return modal;
    modal = document.createElement("div");
    modal.id = "receipt-camera-modal";
    modal.className = "receipt-camera-modal";
    modal.hidden = true;
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-label", "Scan receipt with camera");
    modal.innerHTML = `
      <div class="receipt-camera-bar">
        <button type="button" class="btn secondary" id="receipt-camera-cancel-top">Cancel</button>
        <button type="button" class="receipt-camera-close" aria-label="Close camera">×</button>
      </div>
      <div class="receipt-camera-stage">
        <video class="receipt-camera-video" id="receipt-camera-video" playsinline muted autoplay></video>
        <div class="receipt-camera-overlay" aria-hidden="true">
          <div class="receipt-camera-frame" id="receipt-camera-frame" data-frame="a4">
            <span class="receipt-camera-corner tl"></span>
            <span class="receipt-camera-corner tr"></span>
            <span class="receipt-camera-corner bl"></span>
            <span class="receipt-camera-corner br"></span>
          </div>
          <p class="receipt-camera-hint">
            Fit the whole A4 page inside the amber frame.
          </p>
        </div>
        <div class="receipt-camera-status" id="receipt-camera-status">A4 invoice</div>
        <div class="receipt-camera-zoom" id="receipt-camera-zoom" hidden>
          <span class="receipt-camera-zoom-level" id="receipt-camera-zoom-level">1.0×</span>
          <div class="receipt-camera-zoom-pills" role="group" aria-label="Camera zoom">
            <button type="button" data-camera-zoom="1">1×</button>
            <button type="button" data-camera-zoom="1.5">1.5×</button>
            <button type="button" data-camera-zoom="2">2×</button>
          </div>
          <input type="range" id="receipt-camera-zoom-slider" min="1" max="4" step="0.1" value="1" aria-label="Zoom level" />
        </div>
        <div class="receipt-camera-modes" role="group" aria-label="Frame size">
          <button type="button" class="is-on" data-camera-frame="a4" aria-pressed="true">A4 invoice</button>
          <button type="button" data-camera-frame="receipt" aria-pressed="false">Receipt</button>
          <button type="button" data-camera-frame="long" aria-pressed="false">Long receipt</button>
        </div>
        <button type="button" class="btn secondary receipt-camera-phone" id="receipt-camera-phone">Use phone camera</button>
        <input type="file" id="receipt-camera-phone-file" accept="image/*" capture="environment" hidden />
        <p class="receipt-camera-diag" id="receipt-camera-diag" hidden></p>
        <div class="receipt-camera-toolbar">
          <button type="button" class="btn secondary" id="receipt-camera-cancel">Cancel</button>
          <button type="button" class="receipt-camera-capture" id="receipt-camera-shutter" aria-label="Capture receipt"></button>
          <button type="button" class="btn secondary" id="receipt-camera-flip" hidden>Flip</button>
        </div>
      </div>`;
    document.body.appendChild(modal);
    bindCameraClose();
    modal.querySelector("#receipt-camera-shutter")?.addEventListener("click", () => {
      void captureAndUpload();
    });
    modal.querySelectorAll("[data-camera-frame]").forEach((btn) => {
      btn.addEventListener("click", () => {
        applyCameraFrame(btn.getAttribute("data-camera-frame"));
        const bridge = nativePreviewBridge();
        if (bridge && typeof bridge.setPreviewFrame === "function") {
          try {
            bridge.setPreviewFrame(btn.getAttribute("data-camera-frame"));
          } catch {
            /* the HTML frame still changed */
          }
        }
      });
    });
    modal.querySelector(".receipt-camera-stage")?.addEventListener("pointerdown", (e) => {
      if (e.target.closest("button, a, input, select, textarea")) return;
      void refocusLiveView(focusPointFromClient(e.clientX, e.clientY), e.clientX, e.clientY);
    });
    modal.querySelectorAll("[data-camera-zoom]").forEach((btn) => {
      btn.addEventListener("click", () => {
        void setCameraZoom(Number(btn.getAttribute("data-camera-zoom")));
      });
    });
    modal.querySelector("#receipt-camera-zoom-slider")?.addEventListener("input", (e) => {
      void setCameraZoom(Number(e.target && e.target.value));
    });
    const video = modal.querySelector("#receipt-camera-video");
    video?.addEventListener("loadedmetadata", () => layoutCameraViewfinder());
    window.addEventListener("resize", () => {
      if (cameraIsOpen()) {
        layoutCameraViewfinder();
        void reacquireCameraForOrientation();
      }
    });
    window.addEventListener("orientationchange", () => {
      if (cameraIsOpen()) void reacquireCameraForOrientation();
    });
    modal.querySelector("#receipt-camera-phone")?.addEventListener("click", () => {
      openPhoneCameraPicker();
    });
    modal.querySelector("#receipt-camera-phone-file")?.addEventListener("change", (event) => {
      void takePhoneCameraPhoto(event);
    });
    return modal;
  }

  function clamp01(n) {
    const x = Number(n);
    if (!Number.isFinite(x)) return 0.5;
    if (x < 0) return 0;
    if (x > 1) return 1;
    return x;
  }

  /**
   * Focus only. The live stream stays at the size it was opened with
   * (1920×1080). Putting a 4K width on this call made the phone re-encode
   * the preview and the viewfinder lagged. A4 and long receipts are a CSS
   * frame; the still is cropped and capped when the shutter is pressed.
   */
  function livePreviewConstraints(_viewPxWidth, _viewPxHeight, point) {
    const spot = {
      x: clamp01(point && point.x != null ? point.x : 0.5),
      y: clamp01(point && point.y != null ? point.y : 0.46),
    };
    return {
      advanced: [{ focusMode: "continuous", pointsOfInterest: [spot] }],
    };
  }

  async function applyLivePreviewToTrack(track, point, viewPxWidth, viewPxHeight) {
    if (!track || typeof track.applyConstraints !== "function") return false;
    const constraints = livePreviewConstraints(viewPxWidth, viewPxHeight, point);
    const attempts = [constraints, { advanced: constraints.advanced }, constraints.advanced[0]];
    for (const attempt of attempts) {
      try {
        await track.applyConstraints(attempt);
        return true;
      } catch {
        /* a smaller set still carries the focus point when the size is refused */
      }
    }
    return false;
  }

  function nativePreviewBridge() {
    try {
      const bridge = window.HubScanCamera;
      if (bridge && typeof bridge.startLivePreview === "function") return bridge;
    } catch {
      /* current Play build has no live preview method until the next APK */
    }
    return null;
  }

  async function refocusLiveView(point, clientX, clientY) {
    if (clientX != null && clientY != null) showFocusRing(clientX, clientY);
    else showFocusRingAtFrame();
    const status = document.getElementById("receipt-camera-status");
    if (status) status.textContent = "Focusing…";
    const aim = point || currentFocusPoint();
    const bridge = nativePreviewBridge();
    if (bridge && typeof bridge.refocusPreview === "function") {
      try {
        bridge.refocusPreview(aim.x, aim.y);
      } catch {
        /* the web track can still refocus */
      }
    }
    const track = stream && stream.getVideoTracks && stream.getVideoTracks()[0];
    if (track) await applyLivePreviewToTrack(track, aim, 0, 0);
    await focusCamera("single-shot", aim);
    if (cameraIsOpen() && !document.body.classList.contains("receipt-native-preview")) {
      applyCameraFrame(savedCameraFrame());
    }
  }

  /**
   * Map a screen rectangle into video pixels under object-fit: contain.
   * The full 1080p frame stays visible; letterbox bars are not cropped in.
   * stage and frame are { left, top, width, height }.
   */
  function containMappedRect(videoWidth, videoHeight, stage, frame) {
    const vw = Number(videoWidth);
    const vh = Number(videoHeight);
    if (!(vw > 0 && vh > 0) || !stage || !frame) return null;
    const stageW = Number(stage.width);
    const stageH = Number(stage.height);
    if (!(stageW > 0 && stageH > 0)) return null;

    const scale = Math.min(stageW / vw, stageH / vh);
    const drawnW = vw * scale;
    const drawnH = vh * scale;
    const offsetX = (stageW - drawnW) / 2;
    const offsetY = (stageH - drawnH) / 2;

    const scaleX = vw / drawnW;
    const scaleY = vh / drawnH;
    const left = (Number(frame.left) - Number(stage.left) - offsetX) * scaleX;
    const top = (Number(frame.top) - Number(stage.top) - offsetY) * scaleY;
    const width = Number(frame.width) * scaleX;
    const height = Number(frame.height) * scaleY;
    const sx = Math.max(0, Math.min(vw, Math.round(left)));
    const sy = Math.max(0, Math.min(vh, Math.round(top)));
    const sw = Math.max(1, Math.min(vw - sx, Math.round(width)));
    const sh = Math.max(1, Math.min(vh - sy, Math.round(height)));
    return { sx, sy, sw, sh };
  }

  function videoContainBox(videoWidth, videoHeight, stage) {
    const vw = Number(videoWidth);
    const vh = Number(videoHeight);
    const stageW = Number(stage && stage.width);
    const stageH = Number(stage && stage.height);
    if (!(vw > 0 && vh > 0 && stageW > 0 && stageH > 0)) return null;
    const scale = Math.min(stageW / vw, stageH / vh);
    const width = vw * scale;
    const height = vh * scale;
    return {
      left: (stageW - width) / 2,
      top: (stageH - height) / 2,
      width,
      height,
    };
  }

  /**
   * Map a screen rectangle into video pixels under object-fit: cover.
   * Kept for the older crop tests; the live viewfinder uses contain.
   * stage and frame are { left, top, width, height }.
   */
  function coverMappedRect(videoWidth, videoHeight, stage, frame) {
    const vw = Number(videoWidth);
    const vh = Number(videoHeight);
    if (!(vw > 0 && vh > 0) || !stage || !frame) return null;
    const stageW = Number(stage.width);
    const stageH = Number(stage.height);
    if (!(stageW > 0 && stageH > 0)) return null;

    const videoAspect = vw / vh;
    const stageAspect = stageW / stageH;
    let drawnW;
    let drawnH;
    let offsetX;
    let offsetY;
    if (videoAspect > stageAspect) {
      drawnH = stageH;
      drawnW = stageH * videoAspect;
      offsetX = (stageW - drawnW) / 2;
      offsetY = 0;
    } else {
      drawnW = stageW;
      drawnH = stageW / videoAspect;
      offsetX = 0;
      offsetY = (stageH - drawnH) / 2;
    }

    const scaleX = vw / drawnW;
    const scaleY = vh / drawnH;
    const left = (Number(frame.left) - Number(stage.left) - offsetX) * scaleX;
    const top = (Number(frame.top) - Number(stage.top) - offsetY) * scaleY;
    const width = Number(frame.width) * scaleX;
    const height = Number(frame.height) * scaleY;
    const sx = Math.max(0, Math.min(vw, Math.round(left)));
    const sy = Math.max(0, Math.min(vh, Math.round(top)));
    const sw = Math.max(1, Math.min(vw - sx, Math.round(width)));
    const sh = Math.max(1, Math.min(vh - sy, Math.round(height)));
    return { sx, sy, sw, sh };
  }

  /** Lens aim point in the camera image, 0–1 from the top left. */
  function cameraFocusPoint(videoWidth, videoHeight, stage, frame) {
    const crop = containMappedRect(videoWidth, videoHeight, stage, frame);
    const vw = Number(videoWidth);
    const vh = Number(videoHeight);
    if (!crop || !(vw > 0) || !(vh > 0)) return { x: 0.5, y: 0.5 };
    return {
      x: clamp01((crop.sx + crop.sw / 2) / vw),
      y: clamp01((crop.sy + crop.sh / 2) / vh),
    };
  }

  /**
   * Focus constraints only when the camera actually lists a focus mode.
   * Android WebView usually returns an empty capability object. Sending a
   * focus or a guessed focus distance anyway restarts the preview at a
   * tiny size, or locks the lens metres away, and the receipt goes soft.
   */
  function cameraFocusConstraints(caps, point, intent) {
    const modes = caps && Array.isArray(caps.focusMode) ? caps.focusMode : [];
    const spot = {
      x: clamp01(point && point.x != null ? point.x : 0.5),
      y: clamp01(point && point.y != null ? point.y : 0.5),
    };
    let mode = null;
    if (intent === "single-shot" && modes.includes("single-shot")) mode = "single-shot";
    else if (modes.includes("continuous")) mode = "continuous";
    else if (modes.includes("single-shot")) mode = "single-shot";
    const canPoint = Boolean(caps && caps.pointsOfInterest);
    if (!mode && !canPoint) return null;
    const direct = {};
    if (mode) direct.focusMode = mode;
    if (canPoint) direct.pointsOfInterest = [spot];
    return { direct, mode, point: spot };
  }

  function cameraClarityConstraints(caps) {
    const out = {};
    const exposure = caps && Array.isArray(caps.exposureMode) ? caps.exposureMode : [];
    const whiteBalance = caps && Array.isArray(caps.whiteBalanceMode) ? caps.whiteBalanceMode : [];
    if (exposure.includes("continuous")) out.exposureMode = "continuous";
    if (whiteBalance.includes("continuous")) out.whiteBalanceMode = "continuous";
    return Object.keys(out).length ? out : null;
  }

  function cameraFocusSettleMs(mode) {
    if (mode === "single-shot") return 550;
    if (mode === "continuous") return 220;
    return 0;
  }

  function trackSettings(track) {
    try {
      return (track && typeof track.getSettings === "function" && track.getSettings()) || {};
    } catch {
      return {};
    }
  }

  /** Keep the current picture size while a focus change is applied. */
  function cameraFocusHold(settings, direct) {
    const width = Number(settings && settings.width);
    const height = Number(settings && settings.height);
    const focus = direct && typeof direct === "object" ? direct : {};
    if (!(width >= 2 && height >= 2)) return Object.assign({}, focus);
    return Object.assign({ width: { exact: width }, height: { exact: height } }, focus);
  }

  function previewWentSoft(before, after) {
    const beforeLong = Math.max(Number(before && before.width) || 0, Number(before && before.height) || 0);
    const afterLong = Math.max(Number(after && after.width) || 0, Number(after && after.height) || 0);
    if (beforeLong < 640) return false;
    return !(afterLong >= beforeLong * 0.75);
  }

  function stopStream() {
    if (!stream) return;
    stream.getTracks().forEach((t) => {
      try {
        t.stop();
      } catch {
        /* ignore */
      }
    });
    stream = null;
  }

  function closeCamera() {
    forceCloseCamera();
  }

  /**
   * Map the on-screen frame rect into video source pixels (object-fit: contain).
   */
  function frameCropInVideo(video, frameEl) {
    if (!video || !frameEl) return null;
    const stage = video.parentElement;
    if (!stage) return null;
    return containMappedRect(
      video.videoWidth,
      video.videoHeight,
      stage.getBoundingClientRect(),
      frameEl.getBoundingClientRect()
    );
  }

  function currentFocusPoint() {
    const video = document.getElementById("receipt-camera-video");
    const frame = document.getElementById("receipt-camera-frame");
    if (!video || !frame || !video.parentElement) return { x: 0.5, y: 0.5 };
    return cameraFocusPoint(
      video.videoWidth,
      video.videoHeight,
      video.parentElement.getBoundingClientRect(),
      frame.getBoundingClientRect()
    );
  }

  function focusPointFromClient(clientX, clientY) {
    const video = document.getElementById("receipt-camera-video");
    if (!video || !video.parentElement) return { x: 0.5, y: 0.5 };
    const stage = video.parentElement.getBoundingClientRect();
    return cameraFocusPoint(video.videoWidth, video.videoHeight, stage, {
      left: clientX,
      top: clientY,
      width: 0,
      height: 0,
    });
  }

  function showFocusRing(clientX, clientY) {
    const stage = document.querySelector("#receipt-camera-modal .receipt-camera-stage");
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    let ring = stage.querySelector(".receipt-camera-focus-ring");
    if (!ring) {
      ring = document.createElement("div");
      ring.className = "receipt-camera-focus-ring";
      stage.appendChild(ring);
    }
    ring.style.left = `${clientX - rect.left}px`;
    ring.style.top = `${clientY - rect.top}px`;
    ring.classList.remove("is-on");
    void ring.offsetWidth;
    ring.classList.add("is-on");
  }

  function showFocusRingAtFrame() {
    const frame = document.getElementById("receipt-camera-frame");
    if (!frame) return;
    const rect = frame.getBoundingClientRect();
    showFocusRing(rect.left + rect.width / 2, rect.top + rect.height / 2);
  }

  function readTrackCaps(track) {
    if (!track || typeof track.getCapabilities !== "function") return {};
    try {
      return track.getCapabilities() || {};
    } catch {
      return {};
    }
  }

  function lensAcceptedFocus(track) {
    try {
      if (!track || typeof track.getSettings !== "function") return false;
      const settings = track.getSettings() || {};
      return settings.focusMode === "continuous" || settings.focusMode === "single-shot";
    } catch {
      return false;
    }
  }

  async function applyCameraFocus(track, point, intent) {
    if (!track || typeof track.applyConstraints !== "function") return null;
    const caps = readTrackCaps(track);
    const plan = cameraFocusConstraints(caps, point, intent);
    if (!plan) return null;
    const before = trackSettings(track);
    try {
      await track.applyConstraints(cameraFocusHold(before, plan.direct));
    } catch {
      return null;
    }
    const after = trackSettings(track);
    if (previewWentSoft(before, after)) {
      try {
        await track.applyConstraints(cameraFocusHold(before, {}));
      } catch {
        /* the previous picture size could not be put back */
      }
      return null;
    }
    const clarity = cameraClarityConstraints(caps);
    if (clarity) {
      try {
        await track.applyConstraints(cameraFocusHold(trackSettings(track), clarity));
      } catch {
        /* exposure stays on the camera default */
      }
    }
    return plan;
  }

  async function focusCamera(intent, point) {
    const track = stream && stream.getVideoTracks && stream.getVideoTracks()[0];
    const aim = point || currentFocusPoint();
    const plan = await applyCameraFocus(track, aim, intent);
    const wait = cameraFocusSettleMs(plan && plan.mode);
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    return plan;
  }

  function hubScanCameraBridge() {
    try {
      const bridge = window.HubScanCamera;
      if (bridge && typeof bridge.captureFocusedJpeg === "function") return bridge;
    } catch {
      /* desktop and Suite have no GoTaxation Hub camera bridge */
    }
    return null;
  }

  function aspectClose(a, b) {
    if (!(a > 0 && b > 0)) return false;
    return Math.abs(a - b) / b <= 0.08;
  }

  function bitmapSize(bmp) {
    return {
      width: (bmp && (bmp.width || bmp.naturalWidth)) || 0,
      height: (bmp && (bmp.height || bmp.naturalHeight)) || 0,
    };
  }

  function closeBitmap(bmp) {
    try {
      if (bmp && typeof bmp.close === "function") bmp.close();
    } catch {
      /* ignore */
    }
  }

  async function bitmapFromBlob(blob) {
    if (!blob) return null;
    const create = globalThis.createImageBitmap;
    if (typeof create === "function") {
      try {
        return await create(blob);
      } catch {
        /* fall through */
      }
    }
    return new Promise((resolve) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(null);
      };
      img.src = url;
    });
  }

  async function bitmapFromBase64Jpeg(encoded) {
    if (!encoded) return null;
    try {
      const binary = atob(encoded);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return bitmapFromBlob(new Blob([bytes], { type: "image/jpeg" }));
    } catch {
      return null;
    }
  }

  function canvasFromCrop(source, sourceWidth, sourceHeight, crop) {
    const canvas = document.createElement("canvas");
    if (crop && crop.sw > 0 && crop.sh > 0 && sourceWidth > 0 && sourceHeight > 0) {
      const sx = Math.max(0, Math.min(sourceWidth - 1, crop.sx));
      const sy = Math.max(0, Math.min(sourceHeight - 1, crop.sy));
      const sw = Math.max(1, Math.min(sourceWidth - sx, crop.sw));
      const sh = Math.max(1, Math.min(sourceHeight - sy, crop.sh));
      canvas.width = sw;
      canvas.height = sh;
      canvas.getContext("2d").drawImage(source, sx, sy, sw, sh, 0, 0, sw, sh);
      return canvas;
    }
    const width = Math.max(1, sourceWidth);
    const height = Math.max(1, sourceHeight);
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d").drawImage(source, 0, 0, width, height);
    return canvas;
  }

  const CAMERA_LONG_EDGE = 1920;
  const CROPPED_LONG_EDGE = 1920;

  /**
   * 1080p in the orientation the phone is actually held. A landscape
   * 1920×1080 stream on a portrait screen is cropped by object-fit: cover,
   * which left a till slip only a few hundred pixels wide.
   */
  function cameraZoomRange(caps) {
    const zoom = caps && caps.zoom;
    if (zoom == null) return null;
    if (typeof zoom === "number") {
      if (!(zoom > 0)) return null;
      return { min: zoom, max: zoom, step: 0.1 };
    }
    const min = Number(zoom.min);
    const max = Number(zoom.max);
    if (!Number.isFinite(min) || !Number.isFinite(max) || !(max > 0) || max < min) return null;
    if (!(max > min) && min !== 1) return null;
    return { min, max, step: Number(zoom.step) > 0 ? Number(zoom.step) : 0.1 };
  }

  function clampCameraZoom(value, range) {
    const n = Number(value);
    const target = Number.isFinite(n) ? n : 1;
    if (!range) return target;
    return Math.min(range.max, Math.max(range.min, target));
  }

  function defaultCameraZoom(range) {
    return clampCameraZoom(1, range);
  }

  function cameraZoomConstraints(zoom) {
    return { advanced: [{ zoom: Number(zoom) }] };
  }

  function formatCameraZoom(zoom) {
    const n = Number(zoom);
    if (!Number.isFinite(n)) return "1.0×";
    const rounded = Math.round(n * 10) / 10;
    return `${rounded.toFixed(1)}×`;
  }

  let cameraZoomRangeHeld = null;
  let cameraZoomValue = 1;
  let cameraDiagDevices = [];
  let cameraPortraitHeld = null;
  let cameraOrientationBusy = false;

  function syncCameraZoomUi() {
    const box = document.getElementById("receipt-camera-zoom");
    if (!box) return;
    const native = document.body.classList.contains("receipt-native-preview");
    if (!cameraZoomRangeHeld || native) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    const label = document.getElementById("receipt-camera-zoom-level");
    if (label) label.textContent = formatCameraZoom(cameraZoomValue);
    const slider = document.getElementById("receipt-camera-zoom-slider");
    if (slider) {
      slider.min = String(cameraZoomRangeHeld.min);
      slider.max = String(cameraZoomRangeHeld.max);
      slider.step = String(cameraZoomRangeHeld.step || 0.1);
      slider.value = String(cameraZoomValue);
    }
    box.querySelectorAll("[data-camera-zoom]").forEach((btn) => {
      const wanted = Number(btn.getAttribute("data-camera-zoom"));
      const inRange = wanted >= cameraZoomRangeHeld.min - 0.001 && wanted <= cameraZoomRangeHeld.max + 0.001;
      btn.hidden = !inRange;
      const on = Math.abs(cameraZoomValue - wanted) < 0.05;
      btn.classList.toggle("is-on", on);
    });
  }

  async function applyCameraZoom(track, zoom) {
    if (!track || typeof track.applyConstraints !== "function") return false;
    const range = cameraZoomRange(readTrackCaps(track));
    if (!range) return false;
    const next = clampCameraZoom(zoom, range);
    const attempts = [cameraZoomConstraints(next), { zoom: next }, { advanced: [{ zoom: next }] }];
    for (const attempt of attempts) {
      try {
        await track.applyConstraints(attempt);
        cameraZoomValue = next;
        return true;
      } catch {
        /* a smaller constraint set still carries zoom when advanced is refused */
      }
    }
    return false;
  }

  async function setCameraZoom(zoom) {
    const track = stream && stream.getVideoTracks && stream.getVideoTracks()[0];
    const ok = await applyCameraZoom(track, zoom);
    if (ok) syncCameraZoomUi();
    return ok;
  }

  async function resetCameraZoom(mediaStream) {
    const track = mediaStream && mediaStream.getVideoTracks && mediaStream.getVideoTracks()[0];
    cameraZoomRangeHeld = cameraZoomRange(readTrackCaps(track));
    cameraZoomValue = defaultCameraZoom(cameraZoomRangeHeld);
    if (cameraZoomRangeHeld) await applyCameraZoom(track, cameraZoomValue);
    syncCameraZoomUi();
  }

  function cameraFrameSize(mode, view) {
    const viewW = Number(view && view.width) || 0;
    const viewH = Number(view && view.height) || 0;
    if (!(viewW > 0 && viewH > 0)) return null;
    if (mode === "receipt") {
      const width = Math.min(viewW * 0.72, 280, (viewH - 8) / 2.2);
      return { width, height: width * 2.2 };
    }
    if (mode === "long") {
      const width = Math.min(viewW * 0.58, 220, (viewH - 8) / 3.5);
      return { width, height: width * 3.5 };
    }
    const width = Math.min(viewW * 0.9, 640, (viewH - 8) * (210 / 297));
    return { width, height: width * (297 / 210) };
  }

  function cameraSafeView(stage, box) {
    const stageW = Number(stage && stage.width) || 0;
    const stageH = Number(stage && stage.height) || 0;
    if (!box || !(stageW > 0 && stageH > 0)) return box;
    const top = Math.max(box.top, 156);
    const bottom = Math.min(box.top + box.height, stageH - 214);
    const height = Math.max(120, bottom - top);
    return {
      left: box.left,
      top,
      width: box.width,
      height,
    };
  }

  function applyCameraPreviewLayout(video, box) {
    if (!video || !box) return;
    video.style.position = "absolute";
    video.style.right = "auto";
    video.style.bottom = "auto";
    video.style.objectFit = "fill";
    video.style.transform = "none";
    video.style.width = `${Math.round(box.width)}px`;
    video.style.height = `${Math.round(box.height)}px`;
    video.style.left = `${Math.round(box.left)}px`;
    video.style.top = `${Math.round(box.top)}px`;
  }

  function abbreviateCameraLabel(label) {
    const raw = String(label || "").trim();
    if (!raw) return "?";
    return raw
      .replace(/camera2?\s*/i, "c")
      .replace(/facing\s*/i, "")
      .replace(/telephoto/i, "tele")
      .replace(/ultra[\s-]*wide/i, "uw")
      .slice(0, 16);
  }

  function formatCameraDiagnostics(info) {
    const data = info || {};
    const backs = Array.isArray(data.backLabels) ? data.backLabels : [];
    const chosen = data.chosenLabel
      ? abbreviateCameraLabel(data.chosenLabel)
      : data.deviceSuffix
        ? `id…${String(data.deviceSuffix).slice(-6)}`
        : "none";
    const backText = backs.length
      ? backs.map((label) => abbreviateCameraLabel(label)).join(",")
      : "none";
    const size =
      Number(data.width) > 0 && Number(data.height) > 0
        ? `${Math.round(data.width)}x${Math.round(data.height)}`
        : "?x?";
    const zoomNow = Number.isFinite(Number(data.zoom)) ? Number(data.zoom).toFixed(1) : "?";
    const zoomRange =
      Number.isFinite(Number(data.zoomMin)) && Number.isFinite(Number(data.zoomMax))
        ? `${Number(data.zoomMin)}-${Number(data.zoomMax)}`
        : "none";
    const facing = data.facingMode ? String(data.facingMode) : "?";
    const labels = data.labelsAvailable ? "yes" : "no";
    const orient = data.orientation === "landscape" ? "landscape" : "portrait";
    return `cam ${chosen} | backs ${backs.length}:${backText} | ${size} | z ${zoomNow} (${zoomRange}) | ${facing} | labels ${labels} | ${orient}`;
  }

  function readCameraDiagnostics(mediaStream) {
    const track = mediaStream && mediaStream.getVideoTracks && mediaStream.getVideoTracks()[0];
    const settings = trackSettings(track);
    const caps = readTrackCaps(track);
    const zoomCap = caps && caps.zoom;
    const devices = Array.isArray(cameraDiagDevices) ? cameraDiagDevices : [];
    const videoInputs = devices.filter(isVideoInputDevice);
    const labelsAvailable = videoInputs.some((device) => cameraDeviceLabel(device));
    const backLabels = videoInputs
      .filter((device) => isBackCameraLabel(cameraDeviceLabel(device)))
      .map((device) => device.label || "");
    const chosenId = String(settings.deviceId || "");
    const chosen = videoInputs.find((device) => String(device.deviceId || "") === chosenId);
    return {
      chosenLabel: (chosen && chosen.label) || (track && track.label) || "",
      deviceSuffix: chosenId,
      backLabels,
      width: settings.width,
      height: settings.height,
      zoom: settings.zoom,
      zoomMin: zoomCap && typeof zoomCap === "object" ? zoomCap.min : zoomCap,
      zoomMax: zoomCap && typeof zoomCap === "object" ? zoomCap.max : zoomCap,
      facingMode: settings.facingMode || (caps && caps.facingMode && caps.facingMode[0]) || "",
      labelsAvailable,
      orientation: cameraPrefersPortrait() ? "portrait" : "landscape",
    };
  }

  function syncCameraDiagnostics(mediaStream) {
    const line = document.getElementById("receipt-camera-diag");
    if (!line) return;
    const native = document.body.classList.contains("receipt-native-preview");
    if (native || !cameraIsOpen()) {
      line.hidden = true;
      line.textContent = "";
      return;
    }
    line.hidden = false;
    line.textContent = formatCameraDiagnostics(readCameraDiagnostics(mediaStream || stream));
  }

  function layoutCameraViewfinder() {
    const video = document.getElementById("receipt-camera-video");
    const stage = video && video.parentElement;
    const frame = document.getElementById("receipt-camera-frame");
    if (!video || !stage || !frame) return;
    const stageRect = { width: stage.clientWidth, height: stage.clientHeight };
    const box = videoContainBox(video.videoWidth, video.videoHeight, stageRect);
    if (!box) return;
    applyCameraPreviewLayout(video, box);
    stage.style.setProperty("--camera-view-w", `${Math.round(box.width)}px`);
    stage.style.setProperty("--camera-view-h", `${Math.round(box.height)}px`);
    const safe = cameraSafeView(stageRect, box);
    const size = cameraFrameSize(frame.dataset.frame || savedCameraFrame(), safe);
    if (!size) return;
    frame.style.width = `${Math.max(48, Math.round(size.width))}px`;
    frame.style.height = `${Math.max(48, Math.round(size.height))}px`;
    frame.style.left = `${Math.round(safe.left + safe.width / 2)}px`;
    frame.style.top = `${Math.round(safe.top + safe.height / 2)}px`;
  }

  function cameraPrefersPortrait() {
    try {
      const w = Number(window.innerWidth) || 0;
      const h = Number(window.innerHeight) || 0;
      if (w > 0 && h > 0) return h >= w;
    } catch {
      /* default to the phone portrait viewfinder */
    }
    return true;
  }

  function cameraDeviceLabel(device) {
    return String((device && (device.label || device.name)) || "")
      .trim()
      .toLowerCase();
  }

  function isVideoInputDevice(device) {
    if (!device) return false;
    const kind = String(device.kind || "videoinput");
    return kind === "videoinput" || kind === "video";
  }

  function isFrontCameraLabel(label) {
    return /facing\s*front/.test(label) || /\b(front|user|facetime|selfie)\b/.test(label);
  }

  function isBackCameraLabel(label) {
    if (!label || isFrontCameraLabel(label)) return false;
    return (
      /facing\s*back/.test(label) ||
      /\b(back|rear|environment)\b/.test(label) ||
      /camera2?\s*\d+/.test(label)
    );
  }

  function isAuxiliaryBackCameraLabel(label) {
    return /(telephoto|periscope|\btele\b|ultra[\s-]*wide|ultrawide|\buw\b|\bdepth\b|infrared|\bmacro\b)/.test(
      label
    );
  }

  function camera2Index(label) {
    const match = String(label || "").match(/camera2?\s*(\d+)/i);
    return match ? Number(match[1]) : null;
  }

  function backCameraScore(device) {
    const label = cameraDeviceLabel(device);
    if (!label) return -1;
    let score = 0;
    if (isFrontCameraLabel(label)) return -1000;
    if (isBackCameraLabel(label)) score += 20;
    if (isAuxiliaryBackCameraLabel(label)) score -= 100;
    if (/camera2\s*0\b/.test(label) && /facing\s*back|\bback\b|\brear\b/.test(label)) score += 50;
    if (/\b(main|primary)\b/.test(label)) score += 40;
    if (/\bwide\b/.test(label) && !/ultra/.test(label)) score += 8;
    const index = camera2Index(label);
    if (index != null) score += Math.max(0, 16 - index);
    return score;
  }

  /**
   * After permission, Android Chrome labels the main back lens
   * "camera2 0, facing back". Telephoto and ultrawide stay unused when
   * that main lens is listed.
   */
  function pickMainBackCamera(devices) {
    const list = Array.isArray(devices) ? devices.filter(isVideoInputDevice) : [];
    const labeled = list.filter((device) => cameraDeviceLabel(device) && device.deviceId);
    if (!labeled.length) return "";
    const ranked = labeled
      .map((device) => ({ device, score: backCameraScore(device) }))
      .filter((row) => row.score > 0)
      .sort((a, b) => b.score - a.score);
    if (!ranked.length) return "";
    return String(ranked[0].device.deviceId || "");
  }

  function camera1080pVideo(portrait, deviceId) {
    const video = portrait
      ? {
          width: { ideal: 1080 },
          height: { ideal: 1920 },
        }
      : {
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        };
    if (deviceId) video.deviceId = { exact: String(deviceId) };
    video.facingMode = { ideal: "environment" };
    return video;
  }

  function cameraBareVideo(deviceId) {
    const video = { facingMode: { ideal: "environment" } };
    if (deviceId) video.deviceId = { exact: String(deviceId) };
    return video;
  }

  function trackIsLandscape(track) {
    const settings = trackSettings(track);
    return Number(settings.width) > Number(settings.height);
  }

  function phoneCameraPickerMissing() {
    try {
      const ua = String(navigator.userAgent || "");
      return /\bDriverHubApp\b/.test(ua) && !window.Capacitor && /Android/i.test(ua);
    } catch {
      return false;
    }
  }

  /**
   * Map the amber-frame crop from the live preview onto a still of the same
   * 1080p frame. Returns null when the shapes differ, so the caller keeps
   * the preview crop instead of slicing the wrong region.
   */
  function stillCropFromPreview(previewWidth, previewHeight, stillWidth, stillHeight, previewCrop) {
    const pw = Number(previewWidth);
    const ph = Number(previewHeight);
    const sw = Number(stillWidth);
    const sh = Number(stillHeight);
    if (!previewCrop || !(pw > 0 && ph > 0 && sw > 0 && sh > 0)) return null;
    const previewAspect = pw / ph;
    const stillAspect = sw / sh;
    if (Math.abs(previewAspect - stillAspect) / previewAspect > 0.08) return null;
    const sx = Math.max(0, Math.min(sw - 1, Math.round((previewCrop.sx / pw) * sw)));
    const sy = Math.max(0, Math.min(sh - 1, Math.round((previewCrop.sy / ph) * sh)));
    const cropW = Math.max(1, Math.min(sw - sx, Math.round((previewCrop.sw / pw) * sw)));
    const cropH = Math.max(1, Math.min(sh - sy, Math.round((previewCrop.sh / ph) * sh)));
    return { sx, sy, sw: cropW, sh: cropH };
  }

  function limitCanvasLongEdge(canvas, maxLong) {
    const long = Math.max(canvas.width, canvas.height);
    if (!(long > maxLong)) return canvas;
    const scale = maxLong / long;
    const next = document.createElement("canvas");
    next.width = Math.max(1, Math.round(canvas.width * scale));
    next.height = Math.max(1, Math.round(canvas.height * scale));
    next.getContext("2d").drawImage(canvas, 0, 0, next.width, next.height);
    return next;
  }

  async function canvasFromHighResStill(video, track, crop) {
    // Stay on the focused 1080p frame the driver already lined up. Asking
    // for a 4K still, or bumping the track to 3840, restarted autofocus and
    // the receipt went soft. File uploads never take this path.
    void track;
    const frame = document.getElementById("receipt-camera-frame");
    const grabbedCrop = frameCropInVideo(video, frame) || crop;
    const canvas = canvasFromCrop(video, video.videoWidth, video.videoHeight, grabbedCrop);
    return limitCanvasLongEdge(canvas, CAMERA_LONG_EDGE);
  }

  async function captureAndUpload() {
    if (document.body.classList.contains("receipt-native-preview")) return;
    const video = document.getElementById("receipt-camera-video");
    const frame = document.getElementById("receipt-camera-frame");
    const shutter = document.getElementById("receipt-camera-shutter");
    const status = document.getElementById("receipt-camera-status");
    if (!video || !frame || !(video.videoWidth > 0)) {
      notify("Camera is still starting — try again in a moment");
      return;
    }
    if (shutter) shutter.disabled = true;
    if (status) status.textContent = "Focusing…";
    const copy = purposeCopy();
    showFocusRingAtFrame();

    try {
      await focusCamera("single-shot");
      if (!cameraIsOpen()) return;
      if (status) status.textContent = "Capturing…";
      const videoWidth = video.videoWidth;
      const videoHeight = video.videoHeight;
      const crop = frameCropInVideo(video, frame);
      const track = stream && stream.getVideoTracks && stream.getVideoTracks()[0];
      let canvas = await canvasFromHighResStill(video, track, crop, videoWidth, videoHeight);
      const stillLong = Math.max(canvas.width, canvas.height);
      if (track && stillLong < 1200 && !lensAcceptedFocus(track) && hubScanCameraBridge()) {
        const point = currentFocusPoint();
        stopStream();
        video.srcObject = null;
        let encoded = "";
        try {
          encoded = String(hubScanCameraBridge().captureFocusedJpeg(point.x, point.y, videoWidth | 0, videoHeight | 0) || "");
        } catch {
          encoded = "";
        }
        const nativeBmp = await bitmapFromBase64Jpeg(encoded);
        if (nativeBmp) {
          const size = bitmapSize(nativeBmp);
          const sameShape = aspectClose(size.width / size.height, videoWidth / videoHeight);
          const sharpEnough = Math.max(size.width, size.height) >= Math.max(videoWidth, videoHeight);
          if (sameShape && sharpEnough && crop) {
            const scaled = {
              sx: Math.round(crop.sx * (size.width / videoWidth)),
              sy: Math.round(crop.sy * (size.height / videoHeight)),
              sw: Math.round(crop.sw * (size.width / videoWidth)),
              sh: Math.round(crop.sh * (size.height / videoHeight)),
            };
            canvas = canvasFromCrop(nativeBmp, size.width, size.height, scaled);
          }
          closeBitmap(nativeBmp);
        }
      }

      if (!canvas) canvas = canvasFromCrop(video, videoWidth, videoHeight, crop);
      canvas = limitCanvasLongEdge(canvas, CROPPED_LONG_EDGE);
      const blob = await new Promise((resolve, reject) => {
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not capture photo"))), "image/jpeg", 0.92);
      });
      const file = new File([blob], copy.filename(), {
        type: "image/jpeg",
        lastModified: Date.now(),
      });

      const receiptType = savedCameraFrame();
      closeCamera();
      window.__haulagePendingReceiptType = receiptType;
      const upload =
        cameraPurpose === "income"
          ? typeof uploadIncomeFile === "function"
            ? uploadIncomeFile
            : null
          : typeof uploadReceiptFile === "function"
            ? uploadReceiptFile
            : null;
      try {
        if (upload) {
          await upload(file);
        } else {
          notify("Could not start upload — refresh and try again");
        }
      } finally {
        window.__haulagePendingReceiptType = "";
      }
    } catch (err) {
      notify(err.message || "Capture failed");
      if (cameraIsOpen()) applyCameraFrame(savedCameraFrame());
      if (shutter) shutter.disabled = false;
    }
  }

  /**
   * Whether Scan with camera should cancel and show "camera permission blocked".
   *
   * Android WebView's Permissions API often reports camera as "denied" before
   * getUserMedia has asked the user. That is still a prompt. Only a confirmed
   * denial cancels: Capacitor's native "denied", or a browser Permissions API
   * "denied" after getUserMedia on a normal browser.
   *
   * "prompt", "prompt-with-rationale", "granted", and a missing Permissions API
   * (null / "unavailable") always request the camera.
   */
  function cameraScanPermissionDecision(input) {
    const phase = input && input.phase === "after-getUserMedia" ? "after-getUserMedia" : "before-getUserMedia";
    const webState = input && input.webState;
    const nativeState = input && input.nativeState;
    const androidWebView = Boolean(input && input.androidWebView);
    if (nativeState === "denied") return "blocked";
    if (
      nativeState === "prompt" ||
      nativeState === "prompt-with-rationale" ||
      nativeState === "granted"
    ) {
      return "request";
    }
    if (webState == null || webState === "unavailable") return "request";
    if (phase !== "after-getUserMedia") return "request";
    if (webState === "prompt" || webState === "granted") return "request";
    if (webState === "denied" && androidWebView) return "request";
    if (webState === "denied") return "blocked";
    return "request";
  }

  function cameraFlowShouldCancel(input) {
    return cameraScanPermissionDecision(input) === "blocked";
  }

  function isCameraPermissionRejection(err) {
    const name = err && err.name ? String(err.name) : "";
    return name === "NotAllowedError" || name === "PermissionDeniedError";
  }

  function cameraBlockedMessage(env) {
    if (env && env.native) {
      return "Camera permission blocked. Open your phone Settings, choose Apps, choose this app, then Permissions, and turn Camera on. Then tap Scan with camera again. Or use Upload file.";
    }
    return "Camera permission blocked. Open the lock or site settings in the address bar and set Camera to Allow. Then tap Scan with camera again. Or use Upload file.";
  }

  function cameraPermissionOutcome(input) {
    if (!cameraFlowShouldCancel(input)) return { action: "request", message: "" };
    return {
      action: "blocked",
      message: cameraBlockedMessage({
        native: Boolean(input && (input.nativeShell || input.androidWebView)),
      }),
    };
  }

  function isAndroidCameraWebView() {
    try {
      const ua = String(navigator.userAgent || "");
      if (/\b(DriverHubApp|GoTaxationSuiteApp|GoDriverHubApp)\b/i.test(ua)) return true;
      const cap = window.Capacitor;
      if (cap && typeof cap.getPlatform === "function" && cap.getPlatform() === "android") return true;
      return /Android/i.test(ua) && /\bwv\b/.test(ua);
    } catch {
      return false;
    }
  }

  function isNativeCameraShell() {
    try {
      if (typeof window.haulageIsNativeShell === "function" && window.haulageIsNativeShell()) return true;
    } catch {
      /* ignore */
    }
    return isAndroidCameraWebView();
  }

  function capacitorCameraPlugin() {
    try {
      const cap = window.Capacitor;
      if (!cap || !cap.Plugins || !cap.Plugins.Camera) return null;
      return cap.Plugins.Camera;
    } catch {
      return null;
    }
  }

  function nativeCameraState(status) {
    const state = status && status.camera;
    if (
      state === "granted" ||
      state === "denied" ||
      state === "prompt" ||
      state === "prompt-with-rationale"
    ) {
      return state;
    }
    return null;
  }

  async function readWebCameraState() {
    try {
      const perms = navigator.permissions;
      if (!perms || typeof perms.query !== "function") return null;
      const status = await perms.query({ name: "camera" });
      const state = status && status.state;
      if (state === "granted" || state === "denied" || state === "prompt") return state;
      return null;
    } catch {
      return null;
    }
  }

  async function readNativeCameraState() {
    const camera = capacitorCameraPlugin();
    if (!camera || typeof camera.checkPermissions !== "function") return null;
    try {
      return nativeCameraState(await camera.checkPermissions());
    } catch {
      return null;
    }
  }

  async function requestNativeCamera() {
    const camera = capacitorCameraPlugin();
    if (!camera || typeof camera.requestPermissions !== "function") return null;
    try {
      return nativeCameraState(await camera.requestPermissions({ permissions: ["camera"] }));
    } catch {
      return null;
    }
  }

  function permissionSnapshot(phase, webState, nativeState, androidWebView) {
    return {
      phase: phase,
      webState: webState,
      nativeState: nativeState,
      androidWebView: androidWebView,
      nativeShell: isNativeCameraShell(),
    };
  }

  async function upgradeSoftPreview(mediaStream) {
    const track = mediaStream && mediaStream.getVideoTracks && mediaStream.getVideoTracks()[0];
    const settings = trackSettings(track);
    const longSide = Math.max(Number(settings.width) || 0, Number(settings.height) || 0);
    if (longSide >= 1280) return mediaStream;
    const deviceId = settings && settings.deviceId ? String(settings.deviceId) : "";
    const video = camera1080pVideo(cameraPrefersPortrait(), deviceId);
    try {
      const sharper = await navigator.mediaDevices.getUserMedia({ audio: false, video: video });
      const next = trackSettings(sharper.getVideoTracks && sharper.getVideoTracks()[0]);
      const nextLong = Math.max(Number(next.width) || 0, Number(next.height) || 0);
      if (nextLong > longSide) {
        mediaStream.getTracks().forEach((t) => {
          try {
            t.stop();
          } catch {
            /* ignore */
          }
        });
        return sharper;
      }
      sharper.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          /* ignore */
        }
      });
    } catch (err) {
      if (isCameraPermissionRejection(err)) throw err;
    }
    return mediaStream;
  }

  async function switchToMainBackCamera(mediaStream) {
    if (!mediaStream || !navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== "function") {
      return mediaStream;
    }
    let devices = [];
    try {
      devices = await navigator.mediaDevices.enumerateDevices();
    } catch {
      return mediaStream;
    }
    cameraDiagDevices = devices;
    const mainId = pickMainBackCamera(devices);
    if (!mainId) return mediaStream;
    const track = mediaStream.getVideoTracks && mediaStream.getVideoTracks()[0];
    const currentId = String((trackSettings(track) || {}).deviceId || "");
    if (currentId && currentId === mainId) return mediaStream;
    const currentLabel = cameraDeviceLabel({ label: track && track.label });
    const mainDevice = devices.find((device) => String(device.deviceId || "") === mainId);
    if (currentLabel && mainDevice && currentLabel === cameraDeviceLabel(mainDevice)) return mediaStream;
    try {
      const next = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: camera1080pVideo(cameraPrefersPortrait(), mainId),
      });
      mediaStream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          /* ignore */
        }
      });
      return next;
    } catch (err) {
      if (isCameraPermissionRejection(err)) throw err;
      return mediaStream;
    }
  }

  async function relaxPortraitLandscapeStream(mediaStream) {
    if (!mediaStream || !cameraPrefersPortrait()) return mediaStream;
    const track = mediaStream.getVideoTracks && mediaStream.getVideoTracks()[0];
    if (!trackIsLandscape(track)) return mediaStream;
    const settings = trackSettings(track);
    const deviceId = settings && settings.deviceId ? String(settings.deviceId) : "";
    try {
      const next = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: cameraBareVideo(deviceId),
      });
      mediaStream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          /* ignore */
        }
      });
      return next;
    } catch (err) {
      if (isCameraPermissionRejection(err)) throw err;
      return mediaStream;
    }
  }

  async function openCameraStream() {
    // Preview and shutter both stay at 1080p. A 4K still restarted autofocus
    // and the receipt went soft; file uploads never take that path.
    const hd = {
      audio: false,
      video: camera1080pVideo(cameraPrefersPortrait()),
    };
    const bare = {
      audio: false,
      video: { facingMode: { ideal: "environment" } },
    };
    let mediaStream = null;
    try {
      mediaStream = await navigator.mediaDevices.getUserMedia(hd);
    } catch (err) {
      if (isCameraPermissionRejection(err)) throw err;
    }
    if (!mediaStream) mediaStream = await navigator.mediaDevices.getUserMedia(bare);
    mediaStream = await switchToMainBackCamera(mediaStream);
    mediaStream = await upgradeSoftPreview(mediaStream);
    return relaxPortraitLandscapeStream(mediaStream);
  }

  async function attachCameraStream(mediaStream) {
    const video = document.getElementById("receipt-camera-video");
    const shutter = document.getElementById("receipt-camera-shutter");
    applyCameraFrame(savedCameraFrame());
    if (shutter) shutter.disabled = false;
    if (video) {
      video.srcObject = mediaStream;
      await video.play().catch(() => {});
    }
    layoutCameraViewfinder();
    await resetCameraZoom(mediaStream);
    if (!cameraZoomRangeHeld) {
      await new Promise((resolve) => setTimeout(resolve, 180));
      await resetCameraZoom(mediaStream);
      layoutCameraViewfinder();
    }
    syncCameraDiagnostics(mediaStream);
    showFocusRingAtFrame();
    void focusCamera("continuous");
  }

  async function reacquireCameraForOrientation() {
    if (!cameraIsOpen() || cameraOrientationBusy) return;
    if (document.body.classList.contains("receipt-native-preview")) return;
    const portrait = cameraPrefersPortrait();
    if (cameraPortraitHeld === portrait) return;
    cameraOrientationBusy = true;
    cameraPortraitHeld = portrait;
    try {
      stopStream();
      const video = document.getElementById("receipt-camera-video");
      if (video) video.srcObject = null;
      stream = await openCameraStream();
      if (!cameraIsOpen()) {
        stopStream();
        return;
      }
      await attachCameraStream(stream);
    } catch (err) {
      if (cameraIsOpen()) notify(err && err.message ? err.message : "Could not restart the camera");
    } finally {
      cameraOrientationBusy = false;
    }
  }

  function openPhoneCameraPicker() {
    if (phoneCameraPickerMissing()) {
      notify("This app cannot open the phone camera picker. Use Scan with camera or Upload file.");
      return;
    }
    const input = document.getElementById("receipt-camera-phone-file");
    if (!input) {
      notify("Phone camera is not available — use Upload file instead");
      return;
    }
    input.value = "";
    try {
      input.click();
    } catch {
      notify("Could not open the phone camera — use Upload file instead");
    }
  }

  async function downscalePhonePhoto(file) {
    const bitmap = await bitmapFromBlob(file);
    const size = bitmapSize(bitmap);
    const long = Math.max(size.width, size.height);
    if (!(long > 0)) return file;
    const scale = long > CAMERA_LONG_EDGE ? CAMERA_LONG_EDGE / long : 1;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(size.width * scale));
    canvas.height = Math.max(1, Math.round(size.height * scale));
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    closeBitmap(bitmap);
    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not prepare photo"))), "image/jpeg", 0.92);
    });
    return new File([blob], file.name || `phone-camera-${Date.now()}.jpg`, {
      type: "image/jpeg",
      lastModified: Date.now(),
    });
  }

  async function takePhoneCameraPhoto(event) {
    const input = event && event.target;
    const file = input && input.files && input.files[0];
    if (!file) return;
    const receiptType = savedCameraFrame();
    const purpose = cameraPurpose;
    closeCamera();
    window.__haulagePendingReceiptType = receiptType;
    const upload =
      purpose === "income"
        ? typeof uploadIncomeFile === "function"
          ? uploadIncomeFile
          : null
        : typeof uploadReceiptFile === "function"
          ? uploadReceiptFile
          : null;
    try {
      const prepared = await downscalePhonePhoto(file);
      if (upload) await upload(prepared);
      else notify("Could not start upload — refresh and try again");
    } catch (err) {
      notify(err && err.message ? err.message : "Could not use that photo");
    } finally {
      window.__haulagePendingReceiptType = "";
      if (input) input.value = "";
    }
  }

  function showCameraBlocked(message) {
    closeCamera();
    notify(message || cameraBlockedMessage({ native: isNativeCameraShell() }));
  }

  function keepCameraAwaitingPrompt() {
    const shutter = document.getElementById("receipt-camera-shutter");
    const status = document.getElementById("receipt-camera-status");
    if (shutter) shutter.disabled = true;
    if (status) status.textContent = "Allow camera to scan";
    notify(
      "Allow the camera request to continue the scan. If no prompt appeared, tap Cancel and then Scan with camera again. Or use Upload file."
    );
  }

  /**
   * Ask for the camera after the amber frame is on screen. A pre-request
   * "denied" from the Permissions API does not cancel. A permission rejection
   * is not followed by another getUserMedia while that prompt may still be up.
   */
  async function acquireCameraStream() {
    const androidWebView = isAndroidCameraWebView();
    let webState = await readWebCameraState();
    let nativeState = await readNativeCameraState();
    let outcome = cameraPermissionOutcome(permissionSnapshot("before-getUserMedia", webState, nativeState, androidWebView));
    if (outcome.action === "blocked") return outcome;

    if (nativeState === "prompt" || nativeState === "prompt-with-rationale") {
      const requested = await requestNativeCamera();
      if (requested) nativeState = requested;
      outcome = cameraPermissionOutcome(permissionSnapshot("before-getUserMedia", webState, nativeState, androidWebView));
      if (outcome.action === "blocked") return outcome;
    }

    try {
      stream = await openCameraStream();
      return { action: "ok", message: "" };
    } catch (err) {
      if (!isCameraPermissionRejection(err)) return { action: "failed", message: "" };
      webState = await readWebCameraState();
      nativeState = (await readNativeCameraState()) || nativeState;
      outcome = cameraPermissionOutcome(
        permissionSnapshot("after-getUserMedia", webState, nativeState, androidWebView)
      );
      if (outcome.action === "blocked") return outcome;
      if (nativeState === "granted") {
        try {
          stream = await openCameraStream();
          return { action: "ok", message: "" };
        } catch (err2) {
          if (!isCameraPermissionRejection(err2)) return { action: "failed", message: "" };
          return { action: "prompt", message: "" };
        }
      }
      if (nativeState === "prompt" || nativeState === "prompt-with-rationale") {
        const requested = await requestNativeCamera();
        if (requested) nativeState = requested;
        outcome = cameraPermissionOutcome(
          permissionSnapshot("before-getUserMedia", webState, nativeState, androidWebView)
        );
        if (outcome.action === "blocked") return outcome;
        if (nativeState === "granted") {
          try {
            stream = await openCameraStream();
            return { action: "ok", message: "" };
          } catch (err2) {
            if (!isCameraPermissionRejection(err2)) return { action: "failed", message: "" };
            return { action: "prompt", message: "" };
          }
        }
      }
      return { action: "prompt", message: "" };
    }
  }

  async function openCamera(purpose) {
    cameraPurpose = purpose === "income" ? "income" : "expense";
    const copy = purposeCopy();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      notify("Camera not available in this browser — use Upload file instead");
      document.getElementById(copy.fallbackId)?.click();
      return;
    }

    const early = cameraPermissionOutcome(
      permissionSnapshot(
        "before-getUserMedia",
        await readWebCameraState(),
        await readNativeCameraState(),
        isAndroidCameraWebView()
      )
    );
    if (early.action === "blocked") {
      notify(early.message);
      return;
    }

    ensureModal();
    syncCameraCopy();
    const shutter = document.getElementById("receipt-camera-shutter");
    const status = document.getElementById("receipt-camera-status");
    if (shutter) shutter.disabled = true;
    if (status) status.textContent = "Starting camera…";
    modal.hidden = false;
    document.body.style.overflow = "hidden";
    const phoneBtn = document.getElementById("receipt-camera-phone");
    if (phoneBtn) phoneBtn.hidden = phoneCameraPickerMissing();
    cameraPortraitHeld = cameraPrefersPortrait();

    stopStream();
    if (await tryNativeLivePreview()) return;
    const outcome = await acquireCameraStream();
    if (outcome.action === "blocked") {
      showCameraBlocked(outcome.message);
      return;
    }
    if (outcome.action === "failed") {
      closeCamera();
      notify("Could not open camera — use Upload file instead");
      document.getElementById(copy.fallbackId)?.click();
      return;
    }
    if (outcome.action === "prompt") {
      keepCameraAwaitingPrompt();
      return;
    }
    if (nativePreviewBridge()) {
      stopStream();
      const video = document.getElementById("receipt-camera-video");
      if (video) video.srcObject = null;
      if (await tryNativeLivePreview()) return;
      const again = await acquireCameraStream();
      if (again.action === "ok") {
        await attachCameraStream(stream);
        return;
      }
      if (again.action === "blocked") {
        showCameraBlocked(again.message);
        return;
      }
      if (again.action === "prompt") {
        keepCameraAwaitingPrompt();
        return;
      }
      notify("Could not open camera — use Upload file instead");
      return;
    }
    await attachCameraStream(stream);
  }

  async function tryNativeLivePreview() {
    const bridge = nativePreviewBridge();
    if (!bridge) return false;
    const point = currentFocusPoint();
    let started = "";
    try {
      started = String(bridge.startLivePreview(point.x, point.y, savedCameraFrame()) || "");
    } catch {
      started = "";
    }
    if (started !== "ok") return false;
    document.body.classList.add("receipt-native-preview");
    syncCameraZoomUi();
    stopStream();
    const video = document.getElementById("receipt-camera-video");
    if (video) video.srcObject = null;
    const shutter = document.getElementById("receipt-camera-shutter");
    if (shutter) shutter.disabled = true;
    showFocusRingAtFrame();
    const status = document.getElementById("receipt-camera-status");
    if (status && CAMERA_FRAMES[savedCameraFrame()]) status.textContent = CAMERA_FRAMES[savedCameraFrame()].status;
    return true;
  }

  async function deliverNativePreview() {
    const bridge = nativePreviewBridge();
    let encoded = "";
    try {
      encoded = bridge && typeof bridge.takePreviewJpeg === "function" ? String(bridge.takePreviewJpeg() || "") : "";
    } catch {
      encoded = "";
    }
    if (!encoded) {
      if (cameraIsOpen()) {
        const status = document.getElementById("receipt-camera-status");
        if (status) status.textContent = "Tap the receipt, then try the shutter again";
      }
      return;
    }
    const copy = purposeCopy();
    const binary = atob(encoded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const file = new File([bytes], copy.filename(), { type: "image/jpeg", lastModified: Date.now() });
    const receiptType = savedCameraFrame();
    closeCamera();
    window.__haulagePendingReceiptType = receiptType;
    const upload =
      cameraPurpose === "income"
        ? typeof uploadIncomeFile === "function"
          ? uploadIncomeFile
          : null
        : typeof uploadReceiptFile === "function"
          ? uploadReceiptFile
          : null;
    try {
      if (upload) await upload(file);
      else notify("Could not start upload — refresh and try again");
    } finally {
      window.__haulagePendingReceiptType = "";
    }
  }

  window.haulageNativePreview = {
    cancel() {
      forceCloseCamera();
    },
    deliver() {
      void deliverNativePreview();
    },
  };

  window.haulageCameraPermission = {
    cameraScanPermissionDecision: cameraScanPermissionDecision,
    cameraFlowShouldCancel: cameraFlowShouldCancel,
    isCameraPermissionRejection: isCameraPermissionRejection,
    cameraBlockedMessage: cameraBlockedMessage,
    cameraPermissionOutcome: cameraPermissionOutcome,
  };

  function start() {
    bindCameraClose();
    const expenseBtn = document.getElementById("pick-receipt-camera");
    if (expenseBtn) {
      expenseBtn.addEventListener("click", () => {
        void openCamera("expense");
      });
    }
    const incomeBtn = document.getElementById("pick-income-camera");
    if (incomeBtn) {
      incomeBtn.addEventListener("click", () => {
        void openCamera("income");
      });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();

/* --- Highlight selected detected-total on multi-total scan confirm -------
 * app.js updates pending.detectedTotals.primary and the amount field on
 * click, but leaves the old .detected-total-primary class on the first row.
 * Re-apply highlight + "Selected" tag so the choice is obvious.
 */
(function () {
  "use strict";

  function ensureSelectedTag(btn) {
    if (!btn || btn.querySelector(".detected-total-selected-tag")) return;
    const tag = document.createElement("span");
    tag.className = "detected-total-selected-tag";
    tag.textContent = "Selected";
    // Place before the amount <strong> when present.
    const amount = btn.querySelector("strong");
    if (amount) btn.insertBefore(tag, amount);
    else btn.appendChild(tag);
  }

  function highlightSelected(list, selectedBtn) {
    if (!list) return;
    list.querySelectorAll("[data-total-idx]").forEach((btn) => {
      ensureSelectedTag(btn);
      const on = btn === selectedBtn;
      btn.classList.toggle("detected-total-primary", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  function syncList(list) {
    if (!list) return;
    const buttons = [...list.querySelectorAll("[data-total-idx]")];
    if (!buttons.length) return;
    buttons.forEach(ensureSelectedTag);
    let selected =
      list.querySelector("[data-total-idx].detected-total-primary") ||
      list.querySelector('[data-total-idx][aria-pressed="true"]');
    if (!selected) selected = buttons[0];
    highlightSelected(list, selected);
  }

  function onClick(e) {
    const btn = e.target.closest("[data-total-idx]");
    if (!btn) return;
    const list = btn.closest(".detected-totals");
    if (!list) return;
    // Run after app.js's own click handler updates pending + amount.
    requestAnimationFrame(() => highlightSelected(list, btn));
  }

  function start() {
    document.addEventListener("click", onClick, false);

    ["income-scan-result", "scan-result"].forEach((id) => {
      const box = document.getElementById(id);
      if (!box) return;
      const mo = new MutationObserver(() => {
        box.querySelectorAll("ul.detected-totals").forEach(syncList);
      });
      mo.observe(box, { childList: true, subtree: true });
      box.querySelectorAll("ul.detected-totals").forEach(syncList);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();

/* --- Recent activity removed from Dashboard --------------------------------
 * Keep #recent-activity as a hidden sink in index.html so verbatim app.js
 * renderRecentActivity() does not throw. No UI panel is shown.
 */
(function () {
  "use strict";

  function noopRecent() {
    const el = document.getElementById("recent-activity");
    if (el) el.innerHTML = "";
  }

  function start() {
    globalThis.renderRecentActivity = noopRecent;
    setTimeout(() => {
      globalThis.renderRecentActivity = noopRecent;
      noopRecent();
    }, 0);
    setTimeout(() => {
      globalThis.renderRecentActivity = noopRecent;
      noopRecent();
    }, 400);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();

/* --- Vending machine checkbox: suggest No receipt when ticked ------------ */
(function () {
  "use strict";

  function bindVendingHint(vendingEl, noReceiptEl) {
    if (!vendingEl || vendingEl.dataset.vendingBound === "1") return;
    vendingEl.dataset.vendingBound = "1";
    vendingEl.addEventListener("change", () => {
      if (vendingEl.checked && noReceiptEl && !noReceiptEl.checked) {
        noReceiptEl.checked = true;
      }
    });
  }

  function bindManualForm() {
    bindVendingHint(
      document.getElementById("manual-vending-machine"),
      document.getElementById("manual-no-receipt")
    );
  }

  function start() {
    bindManualForm();
    const form = document.getElementById("manual-receipt-form");
    if (form) {
      new MutationObserver(bindManualForm).observe(form, { childList: true, subtree: true });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();

/* --- First-run coach-mark tour (self-register, one session) -------------- */
(function () {
  "use strict";

  const API = `${window.location.origin}/api/haulage`;
  let steps = [];
  let index = 0;
  let root = null;
  let spot = null;
  let card = null;
  let username = "";
  let reconcileBtn = null;
  let reconcileWasHidden = true;

  function sessionKey(name) {
    return `haulage-first-run-tour:${name || "anon"}`;
  }

  function readSession(name) {
    try {
      const raw = sessionStorage.getItem(sessionKey(name));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.index === "number") return parsed;
    } catch {
      /* ignore */
    }
    return null;
  }

  function writeSession(name, idx) {
    try {
      sessionStorage.setItem(sessionKey(name), JSON.stringify({ index: idx }));
    } catch {
      /* ignore */
    }
  }

  function clearSession(name) {
    try {
      if (name) sessionStorage.removeItem(sessionKey(name));
      Object.keys(sessionStorage)
        .filter((k) => k.startsWith("haulage-first-run-tour:"))
        .forEach((k) => sessionStorage.removeItem(k));
    } catch {
      /* ignore */
    }
  }

  async function fetchSteps() {
    try {
      const res = await fetch(`${API}/first-run-tour`, { credentials: "same-origin" });
      const data = await res.json();
      return Array.isArray(data.steps) ? data.steps : [];
    } catch {
      return [];
    }
  }

  function resolveSteps(all) {
    return (all || []).filter((step) => !step.optional || document.querySelector(step.target));
  }

  function ensureDom() {
    if (root) return;
    root = document.createElement("div");
    root.id = "first-run-tour";
    root.className = "first-run-tour";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-labelledby", "first-run-tour-title");
    root.innerHTML = `
      <div class="first-run-tour-spot" aria-hidden="true"></div>
      <div class="first-run-tour-card" id="first-run-tour-card">
        <p class="first-run-tour-kicker" id="first-run-tour-kicker"></p>
        <h3 id="first-run-tour-title"></h3>
        <p id="first-run-tour-body"></p>
        <div class="form-actions">
          <button type="button" class="btn primary" id="first-run-tour-next">Next</button>
        </div>
      </div>`;
    document.body.appendChild(root);
    spot = root.querySelector(".first-run-tour-spot");
    card = root.querySelector(".first-run-tour-card");
    root.querySelector("#first-run-tour-next").addEventListener("click", () => next());
    root.addEventListener("keydown", (e) => {
      if (e.key === "Escape") e.preventDefault();
      if (e.key === "Tab") {
        e.preventDefault();
        root.querySelector("#first-run-tour-next")?.focus();
      }
    });
  }

  let demoBox = null;
  let targetEl = null;

  function cleanupPrepare() {
    targetEl = null;
    if (reconcileBtn) {
      reconcileBtn.classList.remove("tour-preview");
      if (reconcileBtn.dataset.tourCreated === "1") reconcileBtn.remove();
      else reconcileBtn.hidden = reconcileWasHidden;
      reconcileBtn = null;
    }
    if (demoBox) {
      const demo = demoBox.querySelector(".first-run-tour-demo");
      if (demo) {
        demo.remove();
        demoBox.classList.add("hidden");
      }
      demoBox.classList.remove("tour-preview");
      demoBox = null;
    }
  }

  function showScanDemo(boxId, html) {
    const box = document.getElementById(boxId);
    if (!box) return;
    demoBox = box;
    box.classList.remove("hidden");
    box.classList.add("tour-preview");
    if (!box.querySelector(".scan-confirm")) {
      box.insertAdjacentHTML("beforeend", html);
    }
  }

  function showReconcile(listId) {
    const list = document.getElementById(listId);
    const panel = list && list.closest(".panel");
    const header = panel && panel.querySelector(".panel-header");
    if (!header) return;
    let btn = header.querySelector(".ledger-reconcile-btn");
    if (!btn) {
      btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn ledger-reconcile-btn";
      btn.textContent = "Reconcile entries";
      btn.dataset.tourCreated = "1";
      const actions = header.querySelector(".ledger-header-actions");
      if (actions) actions.insertBefore(btn, actions.firstChild);
      else header.appendChild(btn);
    }
    reconcileBtn = btn;
    reconcileWasHidden = btn.hidden;
    btn.hidden = false;
    btn.classList.add("tour-preview", "first-run-tour-press");
    btn.dataset.tourAdvance = "1";
  }

  function prepare(step) {
    cleanupPrepare();
    if (step.view && typeof globalThis.setView === "function") {
      globalThis.setView(step.view);
    }
    if (step.prepare === "open-guide") {
      const guide = document.querySelector(".receipt-photo-guide");
      if (guide) guide.open = true;
    }
    if (step.prepare === "show-reconcile") {
      const listId = step.view === "income" ? "income-list" : "expense-list";
      showReconcile(listId);
      const list = document.getElementById(listId);
      targetEl = (list && list.closest(".panel")) || list;
    }
    if (step.prepare === "show-scan-confirm") {
      showScanDemo(
        "scan-result",
        `<div class="scan-confirm first-run-tour-demo">
          <h3>Approve scanned total?</h3>
          <p class="muted">Check the overall total, then approve. Line items are only for checking.</p>
          <label class="scan-confirm-amount-label">Total amount ($)
            <input type="number" value="42.50" readonly tabindex="-1" />
          </label>
          <div class="scan-confirm-actions">
            <button type="button" class="btn primary first-run-tour-press" data-tour-advance="1">Yes — approve &amp; save</button>
            <button type="button" class="btn secondary" tabindex="-1">Edit details first</button>
            <button type="button" class="btn secondary" tabindex="-1">Discard</button>
          </div>
        </div>`
      );
    }
    if (step.prepare === "show-income-confirm") {
      showScanDemo(
        "income-scan-result",
        `<div class="scan-confirm first-run-tour-demo">
          <h3>Approve remittance / payslip?</h3>
          <p class="muted">Net pay is the figure we save. Tap a detected total if the reader picked the wrong one.</p>
          <label class="scan-confirm-amount-label">Amount / net ($)
            <input type="number" value="1840.00" readonly tabindex="-1" />
          </label>
          <div class="scan-confirm-actions">
            <button type="button" class="btn primary first-run-tour-press" data-tour-advance="1">Approve &amp; save</button>
            <button type="button" class="btn secondary" tabindex="-1">Discard</button>
          </div>
        </div>`
      );
    }
  }

  function place() {
    const step = steps[index];
    if (!step || !spot || !card) return;
    let target = targetEl || document.querySelector(step.target);
    let r = target ? target.getBoundingClientRect() : null;
    if (!target || !r || r.width < 8 || r.height < 8) {
      target = document.querySelector("#page-title");
      r = target.getBoundingClientRect();
    }
    const pad = 8;
    const top = Math.max(8, r.top - pad);
    const left = Math.max(8, r.left - pad);
    const width = Math.min(window.innerWidth - left - 8, r.width + pad * 2);
    const height = Math.min(window.innerHeight - top - 8, r.height + pad * 2);
    spot.style.top = `${top}px`;
    spot.style.left = `${left}px`;
    spot.style.width = `${Math.max(40, width)}px`;
    spot.style.height = `${Math.max(32, height)}px`;

    const cardW = Math.min(340, window.innerWidth - 24);
    const spaceRight = window.innerWidth - (left + width);
    let cardLeft;
    let cardTop;
    if (spaceRight > cardW + 20 && height > 80) {
      cardLeft = Math.min(left + width + 12, window.innerWidth - cardW - 12);
      cardTop = Math.max(12, top);
    } else {
      cardTop = top + height + 12;
      cardLeft = left;
      if (cardTop + 180 > window.innerHeight) cardTop = Math.max(12, top - 188);
      if (cardLeft + cardW > window.innerWidth - 12) cardLeft = Math.max(12, window.innerWidth - cardW - 12);
    }
    card.style.top = `${cardTop}px`;
    card.style.left = `${cardLeft}px`;
    card.style.width = `${cardW}px`;

    target.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  function paint() {
    const step = steps[index];
    if (!step) {
      finish();
      return;
    }
    prepare(step);
    const kicker = root.querySelector("#first-run-tour-kicker");
    const title = root.querySelector("#first-run-tour-title");
    const body = root.querySelector("#first-run-tour-body");
    const nextBtn = root.querySelector("#first-run-tour-next");
    const last = index >= steps.length - 1;
    kicker.textContent = `First look · ${index + 1} of ${steps.length}`;
    title.textContent = step.title;
    body.textContent = step.body;
    nextBtn.textContent = last ? "Start using the app" : step.press ? "Or tap Next" : "Next";
    nextBtn.focus();
    requestAnimationFrame(() => {
      place();
      requestAnimationFrame(place);
      setTimeout(place, 80);
    });
  }

  function next() {
    if (index >= steps.length - 1) {
      finish();
      return;
    }
    index += 1;
    writeSession(username, index);
    paint();
  }

  function finish() {
    cleanupPrepare();
    window.__haulageTourActive = false;
    document.body.classList.remove("first-run-tour-active");
    clearSession(username);
    if (root) root.remove();
    root = null;
    spot = null;
    card = null;
    document.removeEventListener("click", onDocClick, true);
    if (typeof globalThis.setView === "function") globalThis.setView("dashboard");
  }

  function currentTarget() {
    const step = steps[index];
    if (!step) return null;
    return targetEl || document.querySelector(step.target);
  }

  function isTourPressEl(el) {
    return Boolean(el && el.closest && el.closest("[data-tour-advance='1'], .first-run-tour-press"));
  }

  function onDocClick(e) {
    if (!window.__haulageTourActive) return;
    if (e.target.closest && e.target.closest(".first-run-tour-card, #first-run-tour-next")) return;
    const step = steps[index];
    const target = currentTarget();
    const inTarget = target && (target === e.target || target.contains(e.target));
    if (inTarget || isTourPressEl(e.target)) {
      const demo = Boolean(
        step &&
          (step.prepare === "show-scan-confirm" ||
            step.prepare === "show-income-confirm" ||
            step.prepare === "show-reconcile" ||
            isTourPressEl(e.target))
      );
      if (demo) {
        e.preventDefault();
        e.stopPropagation();
        next();
        return;
      }
      if (step && step.press) {
        setTimeout(() => {
          if (window.__haulageTourActive) next();
        }, 40);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      next();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
  }

  async function markDoneOnServer() {
    try {
      const res = await fetch(`${API}/auth/first-run-tour`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "done" }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.user) window.__haulageUser = data.user;
    } catch {
      /* still run locally */
    }
  }

  async function begin(user) {
    if (window.__haulageTourActive) return;
    username = (user && user.username) || "";
    steps = resolveSteps(await fetchSteps());
    if (!steps.length) return;
    const saved = readSession(username);
    index = saved && saved.index < steps.length ? saved.index : 0;
    writeSession(username, index);
    window.__haulageTourActive = true;
    document.body.classList.add("first-run-tour-active");
    ensureDom();
    document.removeEventListener("click", onDocClick, true);
    document.addEventListener("click", onDocClick, true);
    if (!saved) void markDoneOnServer();
    paint();
  }

  function maybeStart() {
    const user = window.__haulageUser;
    const locked = document.body.classList.contains("auth-locked");
    const saved = user ? readSession(user.username) : null;
    const ok = Boolean(
      !locked &&
        ((user && user.needsFirstRunTour) || saved)
    );
    if (!ok) return;
    void begin(user);
  }

  function onResize() {
    if (window.__haulageTourActive) place();
  }

  function beaconDone() {
    try {
      const body = new Blob([JSON.stringify({ status: "done" })], { type: "application/json" });
      if (navigator.sendBeacon) navigator.sendBeacon(`${API}/auth/first-run-tour`, body);
      else void markDoneOnServer();
    } catch {
      void markDoneOnServer();
    }
  }

  function start() {
    window.addEventListener("haulage:taxationhub-open", () => setTimeout(maybeStart, 80));
    window.addEventListener("haulage:auth-logout", () => {
      beaconDone();
      clearSession(username);
      window.__haulageTourActive = false;
      document.body.classList.remove("first-run-tour-active");
      document.removeEventListener("click", onDocClick, true);
      if (root) root.remove();
      root = null;
    });
    window.addEventListener("pagehide", () => {
      if (window.__haulageTourActive || readSession(username)) beaconDone();
    });
    window.addEventListener("resize", onResize);
    setTimeout(maybeStart, 200);
    setTimeout(maybeStart, 800);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();

/* --- Recurring fixed-cost expenses (manual ledger) ----------------------- */
(function () {
  "use strict";

  const API = `${window.location.origin}/api/haulage`;
  let lastExpenseCount = 0;
  let pollTimer = null;
  let midnightTimer = null;

  function esc(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function money(n) {
    return new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(
      Number(n) || 0
    );
  }

  function fmtDate(d) {
    if (!d) return "—";
    if (typeof window.fmtDate === "function") return window.fmtDate(d);
    return new Date(`${d}T12:00:00`).toLocaleDateString("en-AU", {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  }

  function localToday() {
    if (typeof window.localToday === "function") return window.localToday();
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
      now.getDate()
    ).padStart(2, "0")}`;
  }

  function categoryName(id) {
    if (typeof window.categoryLabel === "function") return window.categoryLabel(id);
    return String(id || "").replace(/_/g, " ");
  }

  function recBox() {
    return document.getElementById("manual-recurring-box");
  }
  function recCheck() {
    return document.getElementById("manual-recurring");
  }
  function recFields() {
    return document.getElementById("manual-recurring-fields");
  }
  function recStart() {
    return document.getElementById("manual-recurring-start");
  }
  function recFreq() {
    return document.getElementById("manual-recurring-frequency");
  }

  function syncRecurringFields() {
    const checked = Boolean(recCheck() && recCheck().checked);
    const fields = recFields();
    if (fields) fields.classList.toggle("hidden", !checked);
    if (!checked) return;
    const start = recStart();
    const dateEl = document.querySelector("#manual-receipt-form [name=date]");
    if (start && !start.value) {
      start.value = (dateEl && dateEl.value) || localToday();
    }
    const noReceipt = document.getElementById("manual-no-receipt");
    if (noReceipt && !noReceipt.checked) noReceipt.checked = true;
  }

  function bindRecurringForm() {
    const check = recCheck();
    if (!check || check.dataset.recurringBound === "1") return;
    check.dataset.recurringBound = "1";
    check.addEventListener("change", syncRecurringFields);
    const form = document.getElementById("manual-receipt-form");
    if (form && !form.dataset.recurringResetBound) {
      form.dataset.recurringResetBound = "1";
      form.addEventListener("reset", () => {
        setTimeout(() => {
          if (recCheck()) recCheck().checked = false;
          if (recFreq()) recFreq().value = "weekly";
          if (recStart()) recStart().value = "";
          syncRecurringFields();
        }, 0);
      });
    }
    syncRecurringFields();
  }

  function wrapApprovalState() {
    if (typeof globalThis.setManualFormApprovalState !== "function") return;
    if (globalThis.setManualFormApprovalState.__haulageRecurringWrapped) return;
    const prev = globalThis.setManualFormApprovalState;
    function wrapped(pending) {
      const result = prev.apply(this, arguments);
      const box = recBox();
      if (box) box.classList.toggle("hidden", Boolean(pending));
      if (pending && recCheck()) {
        recCheck().checked = false;
        syncRecurringFields();
      }
      return result;
    }
    wrapped.__haulageRecurringWrapped = true;
    globalThis.setManualFormApprovalState = wrapped;
  }

  function wrapAfterExpenseSaved() {
    if (typeof globalThis.afterExpenseSaved !== "function") return;
    if (globalThis.afterExpenseSaved.__haulageRecurringWrapped) return;
    const prev = globalThis.afterExpenseSaved;
    async function wrapped(entry, message) {
      const rec = globalThis.__haulageLastRecurringSave;
      const pending = globalThis.__haulagePendingRecurring;
      globalThis.__haulageLastRecurringSave = null;
      globalThis.__haulagePendingRecurring = null;
      const t = (rec && rec.recurring) || pending;
      if (t) {
        const freq = t.frequencyLabel || t.frequency || "recurring";
        const start = t.startDate;
        if ((rec && rec.deferred) || !entry) {
          message = `Fixed cost scheduled — first ${String(freq).toLowerCase()} post on ${fmtDate(
            start
          )}`;
        } else {
          message = `Fixed cost saved — ${String(freq).toLowerCase()} from ${fmtDate(start)}`;
        }
      }
      await prev.call(this, entry, message);
      renderFromState();
    }
    wrapped.__haulageRecurringWrapped = true;
    globalThis.afterExpenseSaved = wrapped;
  }

  function renderList(items) {
    const el = document.getElementById("recurring-expenses-list");
    if (!el) return;
    const list = Array.isArray(items) ? items.filter((t) => t && t.active !== false) : [];
    if (!list.length) {
      el.innerHTML =
        '<p class="muted">No recurring fixed costs yet. Tick <strong>Recurring fixed cost</strong> when you save a manual expense.</p>';
      return;
    }
    el.innerHTML = `<div class="recurring-fixed-list">${list
      .map((t) => {
        const title = esc(t.description || t.vendor || categoryName(t.category) || "Fixed cost");
        const vendor = t.vendor ? ` · ${esc(t.vendor)}` : "";
        const due = t.awaitingFirst
          ? `First post ${fmtDate(t.nextDue || t.startDate)}`
          : `Next ${fmtDate(t.nextDue)}`;
        const last = t.lastPostedDate ? ` · Last posted ${fmtDate(t.lastPostedDate)}` : "";
        return `<div class="recurring-fixed-item" data-recurring-id="${esc(t.id)}">
          <div>
            <strong>${title}</strong>${vendor}
            <p class="recurring-fixed-meta">${money(t.amount)} · ${esc(
              t.frequencyLabel || t.frequency
            )} · ${due}${last}</p>
          </div>
          <button type="button" class="btn secondary small" data-stop-recurring="${esc(
            t.id
          )}">Stop</button>
        </div>`;
      })
      .join("")}</div>`;
    el.querySelectorAll("[data-stop-recurring]").forEach((btn) => {
      btn.addEventListener("click", () => stopTemplate(btn.getAttribute("data-stop-recurring")));
    });
  }

  function renderFromState() {
    const records = typeof state !== "undefined" ? state.records : null;
    renderList((records && records.recurringExpenses) || []);
  }

  async function stopTemplate(id) {
    if (!id) return;
    try {
      const res = await fetch(`${API}/recurring-expenses/${encodeURIComponent(id)}/stop`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not stop this fixed cost.");
      if (typeof window.toast === "function") window.toast("Stopped — no further automatic posts");
      if (typeof window.refreshAll === "function") await window.refreshAll();
      else renderFromState();
    } catch (err) {
      if (typeof window.toast === "function") {
        window.toast(err.message || "Could not stop this fixed cost.");
      }
    }
  }

  async function pollCatchup() {
    try {
      const res = await fetch(`${API}/records`, { credentials: "same-origin" });
      if (!res.ok) return;
      const data = await res.json();
      const next = (data && data.expenses) || [];
      const grew = next.length > lastExpenseCount && lastExpenseCount > 0;
      lastExpenseCount = next.length;
      if (typeof state !== "undefined" && state.records) {
        state.records.recurringExpenses = data.recurringExpenses || [];
      }
      renderList(data.recurringExpenses || []);
      if (grew && typeof window.refreshAll === "function") {
        await window.refreshAll();
      } else if (grew) {
        if (typeof state !== "undefined") state.records = data;
        if (typeof window.renderExpenseList === "function") window.renderExpenseList();
        if (typeof window.renderExpenseTotals === "function") window.renderExpenseTotals();
      }
    } catch {
      /* ignore polling errors */
    }
  }

  function msUntilNextSydneyMidnight() {
    try {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Australia/Sydney",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
      }).formatToParts(new Date());
      const grab = (t) => Number(parts.find((p) => p.type === t)?.value || 0);
      const h = grab("hour");
      const m = grab("minute");
      const s = grab("second");
      const elapsed = ((h * 60 + m) * 60 + s) * 1000;
      return 24 * 60 * 60 * 1000 - elapsed + 1500;
    } catch {
      return 60 * 60 * 1000;
    }
  }

  function scheduleMidnightPoll() {
    if (midnightTimer) clearTimeout(midnightTimer);
    midnightTimer = setTimeout(() => {
      midnightTimer = null;
      void pollCatchup();
      scheduleMidnightPoll();
    }, msUntilNextSydneyMidnight());
  }

  function wrapFetch() {
    if (window.fetch.__haulageRecurringWrapped) return;
    const orig = window.fetch;
    window.fetch = async function (...args) {
      const res = await orig.apply(this, args);
      try {
        const url = typeof args[0] === "string" ? args[0] : args[0] && args[0].url;
        const options = args[1] || {};
        const method = String(options.method || "GET").toUpperCase();
        if (
          url &&
          method === "POST" &&
          (/\/receipts\/manual(\?|$)/.test(String(url)) || /\/expenses(\?|$)/.test(String(url)))
        ) {
          res
            .clone()
            .json()
            .then((data) => {
              if (data && data.recurring) globalThis.__haulageLastRecurringSave = data;
            })
            .catch(() => {});
        }
        if (url && /\/records(\?|$)/.test(String(url))) {
          res
            .clone()
            .json()
            .then((data) => {
              if (!data) return;
              lastExpenseCount = Array.isArray(data.expenses)
                ? data.expenses.length
                : lastExpenseCount;
              if (Array.isArray(data.recurringExpenses)) renderList(data.recurringExpenses);
            })
            .catch(() => {});
        }
      } catch {
        /* ignore */
      }
      return res;
    };
    window.fetch.__haulageRecurringWrapped = true;
  }

  function start() {
    bindRecurringForm();
    wrapApprovalState();
    wrapAfterExpenseSaved();
    wrapFetch();
    renderFromState();
    scheduleMidnightPoll();
    if (!pollTimer) {
      pollTimer = setInterval(() => {
        if (document.visibilityState === "hidden") return;
        void pollCatchup();
      }, 60_000);
    }
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") void pollCatchup();
    });
    window.addEventListener("haulage:new-week", () => void pollCatchup());
    const form = document.getElementById("manual-receipt-form");
    if (form) {
      new MutationObserver(bindRecurringForm).observe(form, { childList: true, subtree: true });
    }
    setTimeout(wrapAfterExpenseSaved, 0);
    setTimeout(wrapAfterExpenseSaved, 500);
    setTimeout(wrapApprovalState, 0);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();

/* --- Bank statement CSV import (review, then income / expenses) ---------- */
(function () {
  "use strict";

  const API = `${window.location.origin}/api/haulage`;
  const state = new WeakMap();

  function csvEsc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function optionList(items, selected) {
    return (items || [])
      .map((item) => {
        const id = item.id || item;
        const label = item.label || item.id || item;
        const sel = id === selected ? " selected" : "";
        return `<option value="${csvEsc(id)}"${sel}>${csvEsc(label)}</option>`;
      })
      .join("");
  }

  function setStatus(panel, msg, isError) {
    const el = panel.querySelector("[data-csv-status]");
    if (!el) return;
    el.textContent = msg || "";
    el.classList.toggle("hidden", !msg);
    el.style.color = isError ? "var(--red)" : "";
  }

  function collectRows(panel) {
    const st = state.get(panel);
    if (!st) return [];
    const body = panel.querySelector("[data-csv-tbody]");
    if (!body) return [];
    return [...body.querySelectorAll("tr")].map((tr, i) => {
      const src = st.rows[i] || {};
      const purpose = tr.querySelector("[data-csv-purpose]")?.value || src.purpose;
      return {
        include: Boolean(tr.querySelector("[data-csv-include]")?.checked),
        purpose,
        date: tr.querySelector("[data-csv-date]")?.value || src.date,
        amount: tr.querySelector("[data-csv-amount]")?.value || src.amount,
        vendor: tr.querySelector("[data-csv-vendor]")?.value || src.vendor,
        description: tr.querySelector("[data-csv-desc]")?.value || src.description,
        category: tr.querySelector("[data-csv-category]")?.value || src.category,
        type: tr.querySelector("[data-csv-type]")?.value || src.type,
        workUsePercent: 100,
        noReceipt: true,
        duplicate: Boolean(src.duplicate),
        forceDuplicate: Boolean(tr.querySelector("[data-csv-force]")?.checked),
      };
    });
  }

  function renderReview(panel, preview) {
    const host = panel.querySelector("[data-csv-review]");
    if (!host) return;
    const cats = preview.expenseCategories || [];
    const types = preview.incomeTypes || [];
    const rows = preview.rows || [];
    state.set(panel, { rows, cats, types });
    const warn = (preview.warnings || []).map((w) => `<p class="muted small">${csvEsc(w)}</p>`).join("");
    host.innerHTML = `
      <div class="csv-import-toolbar">
        <button type="button" class="btn secondary small" data-csv-all>Select all</button>
        <button type="button" class="btn secondary small" data-csv-none>Select none</button>
        <button type="button" class="btn secondary small" data-csv-work>Select non-duplicates</button>
        <span class="muted small">${rows.length} line${rows.length === 1 ? "" : "s"} · ${
          preview.counts?.expenses || 0
        } expense · ${preview.counts?.income || 0} income${
          preview.counts?.duplicates ? ` · ${preview.counts.duplicates} possible duplicate` : ""
        }</span>
      </div>
      ${warn}
      <div class="csv-import-table-wrap">
        <table class="csv-import-table">
          <thead>
            <tr>
              <th>Include</th>
              <th>Date</th>
              <th>Payee / vendor</th>
              <th>Amount</th>
              <th>Income or expense</th>
              <th>Category / type</th>
              <th>Bank line</th>
            </tr>
          </thead>
          <tbody data-csv-tbody>
            ${rows
              .map((row, i) => {
                const expenseOpts = optionList(cats, row.category);
                const incomeOpts = optionList(types, row.type);
                return `<tr class="${row.include ? "" : "csv-import-row--skip"}" data-csv-index="${i}">
                  <td>
                    <input type="checkbox" data-csv-include${row.include ? " checked" : ""} />
                    ${
                      row.duplicate
                        ? `<label class="csv-import-dup"><input type="checkbox" data-csv-force /> Import anyway</label>`
                        : ""
                    }
                  </td>
                  <td><input type="date" data-csv-date value="${csvEsc(row.date || "")}" /></td>
                  <td><input type="text" data-csv-vendor value="${csvEsc(row.vendor || "")}" /></td>
                  <td><input type="number" min="0" step="0.01" data-csv-amount value="${csvEsc(row.amount)}" /></td>
                  <td>
                    <select data-csv-purpose>
                      <option value="expense"${row.purpose === "expense" ? " selected" : ""}>Expense</option>
                      <option value="income"${row.purpose === "income" ? " selected" : ""}>Income</option>
                    </select>
                  </td>
                  <td>
                    <select data-csv-category${row.purpose === "income" ? " hidden" : ""}>${expenseOpts}</select>
                    <select data-csv-type${row.purpose === "expense" ? " hidden" : ""}>${incomeOpts}</select>
                  </td>
                  <td>
                    <input type="text" data-csv-desc value="${csvEsc(row.description || "")}" />
                    ${row.warning ? `<span class="csv-import-warn">${csvEsc(row.warning)}</span>` : ""}
                  </td>
                </tr>`;
              })
              .join("")}
          </tbody>
        </table>
      </div>
      <div class="csv-import-actions form-actions">
        <button type="button" class="btn primary" data-csv-import>Import selected</button>
      </div>`;
    host.classList.remove("hidden");
  }

  function bindRowChrome(panel) {
    const host = panel.querySelector("[data-csv-review]");
    if (!host) return;
    host.addEventListener("change", (ev) => {
      const tr = ev.target.closest("tr");
      if (!tr) return;
      if (ev.target.matches("[data-csv-purpose]")) {
        const income = ev.target.value === "income";
        const cat = tr.querySelector("[data-csv-category]");
        const typ = tr.querySelector("[data-csv-type]");
        if (cat) cat.hidden = income;
        if (typ) typ.hidden = !income;
      }
      if (ev.target.matches("[data-csv-include]")) {
        tr.classList.toggle("csv-import-row--skip", !ev.target.checked);
      }
    });
    host.addEventListener("click", (ev) => {
      const tbody = host.querySelector("[data-csv-tbody]");
      if (!tbody) return;
      if (ev.target.closest("[data-csv-all]")) {
        tbody.querySelectorAll("[data-csv-include]").forEach((box) => {
          box.checked = true;
          box.closest("tr")?.classList.remove("csv-import-row--skip");
        });
      }
      if (ev.target.closest("[data-csv-none]")) {
        tbody.querySelectorAll("[data-csv-include]").forEach((box) => {
          box.checked = false;
          box.closest("tr")?.classList.add("csv-import-row--skip");
        });
      }
      if (ev.target.closest("[data-csv-work]")) {
        tbody.querySelectorAll("tr").forEach((tr) => {
          const box = tr.querySelector("[data-csv-include]");
          const force = tr.querySelector("[data-csv-force]");
          const on = !force;
          if (box) box.checked = on;
          tr.classList.toggle("csv-import-row--skip", !on);
        });
      }
    });
  }

  async function previewFile(panel, file) {
    if (!file) return;
    setStatus(panel, "Reading CSV…");
    const body = new FormData();
    body.append("file", file, file.name || "statement.csv");
    try {
      const res = await fetch(`${API}/csv/preview`, {
        method: "POST",
        credentials: "include",
        body,
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 403 || res.status === 401) {
        setStatus(panel, data.error || "Sign in on the Profile tab before importing a statement.", true);
        return;
      }
      if (!res.ok || !data.ok) {
        setStatus(panel, data.error || "Could not read that CSV.", true);
        return;
      }
      renderReview(panel, data);
      setStatus(
        panel,
        `${data.filename || file.name}: ${data.counts.total} lines ready to review. Untick personal spend, then import selected.`
      );
    } catch (err) {
      setStatus(panel, (err && err.message) || "Could not reach the server.", true);
    }
  }

  async function importSelected(panel) {
    const rows = collectRows(panel);
    const selected = rows.filter((r) => r.include);
    if (!selected.length) {
      setStatus(panel, "Tick at least one line to import.", true);
      return;
    }
    setStatus(panel, `Importing ${selected.length} line${selected.length === 1 ? "" : "s"}…`);
    try {
      const res = await fetch(`${API}/csv/import`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rows }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 403 || res.status === 401) {
        setStatus(panel, data.error || "Sign in on the Profile tab before importing a statement.", true);
        return;
      }
      if (!res.ok || !data.ok) {
        setStatus(panel, data.error || "Import failed.", true);
        return;
      }
      const n = (data.imported?.expenses || 0) + (data.imported?.income || 0);
      setStatus(
        panel,
        `Imported ${data.imported?.expenses || 0} expense${
          data.imported?.expenses === 1 ? "" : "s"
        } and ${data.imported?.income || 0} income line${data.imported?.income === 1 ? "" : "s"}.`
      );
      if (n > 0) {
        const activeView = document.querySelector(".view.active");
        const stayOn = activeView && activeView.id ? activeView.id.replace(/^view-/, "") : "";
        try {
          localStorage.setItem("haulage-ledger-week-expense", "all");
          localStorage.setItem("haulage-gallery-week-expense", "all");
        } catch {
          /* ignore quota / private mode */
        }
        window.__haulageBlockRefreshAll = 0;
        window.__haulageSkipNextRefreshAll = false;
        if (typeof window.refreshAll === "function") {
          await window.refreshAll();
        }
        if (stayOn && typeof window.setView === "function") window.setView(stayOn);
        const review = panel.querySelector("[data-csv-review]");
        if (review) review.innerHTML = "";
        const details = panel.closest("details");
        if (details) details.open = false;
      }
    } catch (err) {
      setStatus(panel, (err && err.message) || "Import failed.", true);
    }
  }

  function bindPanel(panel) {
    const pick = panel.querySelector("[data-csv-pick]");
    const input = panel.querySelector("[data-csv-file]");
    const drop = panel.querySelector("[data-csv-drop]");
    pick?.addEventListener("click", () => input?.click());
    input?.addEventListener("change", () => {
      const file = input.files && input.files[0];
      void previewFile(panel, file);
      input.value = "";
    });
    ["dragenter", "dragover"].forEach((name) => {
      drop?.addEventListener(name, (ev) => {
        ev.preventDefault();
        drop.classList.add("drag-over");
      });
    });
    ["dragleave", "drop"].forEach((name) => {
      drop?.addEventListener(name, (ev) => {
        ev.preventDefault();
        drop.classList.remove("drag-over");
      });
    });
    drop?.addEventListener("drop", (ev) => {
      const file = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
      void previewFile(panel, file);
    });
    panel.addEventListener("click", (ev) => {
      if (ev.target.closest("[data-csv-import]")) void importSelected(panel);
    });
    bindRowChrome(panel);
  }

  function start() {
    document.querySelectorAll(".csv-import-panel").forEach(bindPanel);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();

/* --- Profile target: dashboard + forecast pace, live as the form changes -- */
(function () {
  "use strict";

  const API = `${window.location.origin}/api/haulage`;
  let saveTimer = null;
  let lastPayload = "";
  let ready = false;
  let dirty = false;
  let lastEntity = "";

  function money(n) {
    return new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(n) || 0);
  }

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function givenName(profile) {
    const parts = String((profile && profile.name) || "")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    return parts[0] || "";
  }

  function situationLabel(profile) {
    const entity = String((profile && (profile.entityType || profile.driverType)) || "")
      .trim()
      .toLowerCase();
    const labels = {
      sole_trader: "Sole trader",
      partnership: "Partnership",
      employee: "Employee (PAYG)",
      owner_driver: "Owner-driver",
      long_haul: "Linehaul driver",
      short_haul: "Short-haul driver",
      local: "Local driver",
    };
    if (labels[entity]) return labels[entity];
    if (!entity) return "";
    return entity.replace(/_/g, " ");
  }

  function targetLabel(profile) {
    const entity = String((profile && (profile.entityType || profile.driverType)) || "")
      .trim()
      .toLowerCase();
    if (entity === "sole_trader" || entity === "partnership" || entity === "owner_driver") {
      return "Income target";
    }
    try {
      const business =
        typeof state !== "undefined" &&
        state.summary &&
        state.summary.income &&
        Number(state.summary.income.businessAssessable) > 0;
      if (business && !document.body.classList.contains("gotax-suite")) return "Income target";
    } catch {
      /* ignore */
    }
    return "Annual salary";
  }

  function paceFrom(profile, actualIncome) {
    const target = Math.round((Number(profile && profile.annualSalary) || 0) * 100) / 100;
    const actual = Math.round((Number(actualIncome) || 0) * 100) / 100;
    const hasTarget = target > 0;
    const percent = hasTarget ? Math.round((actual / target) * 10000) / 100 : null;
    const remaining = hasTarget ? Math.round(Math.max(0, target - actual) * 100) / 100 : null;
    const overBy = hasTarget && actual > target ? Math.round((actual - target) * 100) / 100 : 0;
    const employer = String((profile && (profile.employer || profile.tradingName)) || "").trim();
    const situation = situationLabel(profile);
    const name = givenName(profile);
    return {
      situation,
      employer,
      name,
      who: [name, situation, employer].filter(Boolean).join(" · "),
      targetLabel: targetLabel(profile),
      target,
      actual,
      remaining,
      overBy,
      percent,
      barPercent: hasTarget ? Math.min(100, Math.max(0, percent || 0)) : 0,
      hasTarget,
      ahead: overBy > 0,
    };
  }

  function formProfile() {
    const saved =
      typeof state !== "undefined" && state.records && state.records.profile ? state.records.profile : {};
    const salaryEl = document.getElementById("profile-annual-salary");
    const employerEl = document.getElementById("profile-employer");
    const typeEl = document.getElementById("driver-type");
    const type =
      typeEl && (typeEl.dataset.touched === "1" || typeEl.dataset.userSet === "1") && typeEl.value
        ? typeEl.value
        : saved.driverType || saved.entityType || "";
    const salaryTouched = salaryEl && salaryEl.dataset.touched === "1";
    const employerTouched = employerEl && employerEl.dataset.touched === "1";
    const nameEl = document.querySelector('#profile-form input[name="name"]');
    const liveText = (el, savedValue) => {
      if (!el) return savedValue || "";
      if (el.dataset.touched === "1") return el.value;
      return el.value !== "" ? el.value : savedValue || "";
    };
    const liveCheck = (el, savedValue) => {
      if (!el) return Boolean(savedValue);
      if (el.dataset.touched === "1") return el.checked;
      return el.checked ? true : Boolean(savedValue);
    };
    const licenceEl = document.getElementById("profile-licence-class");
    const vehicleEl = document.getElementById("profile-work-combination");
    const shareEl = document.getElementById("profile-partner-share");
    return {
      ...saved,
      name: liveText(nameEl, saved.name),
      annualSalary: salaryTouched
        ? salaryEl.value
        : salaryEl && salaryEl.value !== ""
          ? salaryEl.value
          : saved.annualSalary,
      employer: employerTouched
        ? employerEl.value
        : employerEl && employerEl.value !== ""
          ? employerEl.value
          : saved.employer,
      driverType: type,
      entityType: type,
      licenceClass: licenceEl && licenceEl.value ? licenceEl.value : saved.licenceClass,
      workCombination: vehicleEl && vehicleEl.value ? vehicleEl.value : saved.workCombination,
      occupation: liveText(document.getElementById("profile-occupation"), saved.occupation),
      abn: liveText(document.getElementById("profile-abn"), saved.abn),
      partnershipName: liveText(document.getElementById("profile-partnership-name"), saved.partnershipName),
      partnerSharePercent:
        shareEl && (shareEl.dataset.touched === "1" || shareEl.value !== "")
          ? shareEl.value
          : saved.partnerSharePercent,
      tfnSupplied: liveCheck(document.querySelector('#profile-form input[name="tfnSupplied"]'), saved.tfnSupplied),
      gstRegistered: liveCheck(document.getElementById("profile-gst-registered"), saved.gstRegistered),
      travelsForWork: liveCheck(document.getElementById("profile-travels-for-work"), saved.travelsForWork),
      overnightAllowance: liveCheck(
        document.getElementById("profile-overnight-allowance"),
        saved.overnightAllowance
      ),
    };
  }

  function savedProfile() {
    return typeof state !== "undefined" && state.records && state.records.profile ? state.records.profile : {};
  }

  function fieldConfirmations(profile) {
    const suite = document.body.classList.contains("gotax-suite");
    const on = (value) => value === true || value === "true" || value === "on" || value === 1 || value === "1";
    const lines = [];
    const add = (key, choice) => {
      const text = String(choice || "").trim();
      if (!text) return;
      lines.push({ key, text: `${text} is active on your profile.` });
    };
    add("name", profile && profile.name);
    add("driverType", situationLabel(profile));
    add("employer", profile && (profile.employer || profile.tradingName));
    if (suite) add("occupation", profile && profile.occupation);
    const salary = Math.round((Number(profile && profile.annualSalary) || 0) * 100) / 100;
    if (salary > 0) add("annualSalary", `${money(salary)} ${targetLabel(profile).toLowerCase()}`);
    if (!suite) {
      const licence = { lr_mr: "LR/MR", hr: "HR", hc: "HC", mc: "MC" }[
        String((profile && profile.licenceClass) || "").toLowerCase()
      ];
      if (licence) add("licenceClass", `${licence} licence`);
      const vehicle = {
        rigid: "heavy rigid",
        semi: "prime mover and semi",
        b_double: "B-double",
        b_triple: "B-triple",
        road_train_t1: "Type 1 road train",
        road_train_t2: "Type 2 road train",
      }[String((profile && profile.workCombination) || "").toLowerCase()];
      if (vehicle) add("workCombination", `${vehicle.charAt(0).toUpperCase()}${vehicle.slice(1)}`);
    }
    if (suite) {
      const digits = String((profile && profile.abn) || "").replace(/\D/g, "");
      const abn =
        digits.length === 11
          ? `${digits.slice(0, 2)} ${digits.slice(2, 5)} ${digits.slice(5, 8)} ${digits.slice(8)}`
          : String((profile && profile.abn) || "").trim();
      if (abn) add("abn", `ABN ${abn}`);
      if (String((profile && (profile.entityType || profile.driverType)) || "") === "partnership") {
        add("partnershipName", profile.partnershipName);
        const share = Number(profile.partnerSharePercent);
        if (Number.isFinite(share) && share > 0) add("partnerShare", `${share}% partnership share`);
      }
      if (on(profile && profile.gstRegistered)) add("gstRegistered", "GST registered");
      if (on(profile && profile.travelsForWork)) add("travelsForWork", "Travel for work");
      if (on(profile && profile.travelsForWork) && on(profile && profile.overnightAllowance)) {
        add("overnightAllowance", "Overnight travel allowance");
      }
    }
    const fy = String((profile && profile.financialYear) || "").trim();
    if (fy) add("financialYear", `Financial year ${fy}`);
    if (on(profile && profile.tfnSupplied)) add("tfnSupplied", "TFN supplied");
    return lines;
  }

  function controlFor(form, key) {
    const map = {
      name: 'input[name="name"]',
      driverType: "#driver-type",
      employer: "#profile-employer",
      occupation: "#profile-occupation",
      annualSalary: "#profile-annual-salary",
      abn: "#profile-abn",
      partnershipName: "#profile-partnership-name",
      partnerShare: "#profile-partner-share",
      licenceClass: "#profile-licence-class",
      workCombination: "#profile-work-combination",
      financialYear: "#profile-financial-year",
      gstRegistered: "#profile-gst-registered",
      travelsForWork: "#profile-travels-for-work",
      overnightAllowance: "#profile-overnight-allowance",
      tfnSupplied: 'input[name="tfnSupplied"]',
    };
    return form.querySelector(map[key] || "x-none");
  }

  function paintFieldActive(profile) {
    document.getElementById("profile-portrait")?.remove();
    const form = document.getElementById("profile-form");
    if (!form) return;
    form.querySelectorAll(".profile-field-active").forEach((note) => note.remove());
    for (const line of fieldConfirmations(profile || {})) {
      const control = controlFor(form, line.key);
      const label = control && control.closest("label");
      if (!label) continue;
      const note = document.createElement("span");
      note.className = "profile-field-active";
      note.textContent = line.text;
      const hint = [...label.children].find((child) => child.classList && child.classList.contains("muted"));
      if (hint) label.insertBefore(note, hint);
      else label.appendChild(note);
    }
  }

  function incomeSplit() {
    try {
      const inc = typeof state !== "undefined" && state.summary && state.summary.income;
      if (!inc) return { salary: 0, business: 0 };
      if (inc.salaryAssessable != null || inc.businessAssessable != null) {
        return {
          salary: Number(inc.salaryAssessable) || 0,
          business: Number(inc.businessAssessable) || 0,
        };
      }
      return { salary: Number(inc.assessableTotal) || 0, business: 0 };
    } catch {
      return { salary: 0, business: 0 };
    }
  }

  function actualIncome() {
    return incomeSplit().salary;
  }

  function paceHtml(pace) {
    const who = pace.who ? `<p class="muted small profile-pace-who">${esc(pace.who)}</p>` : "";
    if (!pace.hasTarget) {
      return `
        <div class="profile-pace-top"><h2>Profile target</h2>${who}</div>
        <p class="muted">Add ${document.body.classList.contains("gotax-suite") ? "expected income" : "an annual salary"} on Profile. Dashboard and Forecast then show how close this year is.</p>`;
    }
    const pct = pace.percent == null ? "" : `${pace.percent}%`;
    const detail = pace.ahead
      ? `${money(pace.overBy)} past the profile total`
      : `${money(pace.remaining)} still to record this financial year`;
    return `
      <div class="profile-pace-top"><h2>Profile target</h2>${who}</div>
      <p class="profile-pace-figure"><strong>${money(pace.actual)}</strong> recorded of <strong>${money(pace.target)}</strong> ${esc(pace.targetLabel.toLowerCase())}</p>
      <div class="progress-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(pace.barPercent)}">
        <span class="${pace.ahead ? "is-ahead" : ""}" style="width:${pace.barPercent}%"></span>
      </div>
      <p class="muted small">${esc(detail)}${pct ? ` · ${esc(pct)} of the profile total` : ""}</p>
      ${
        Number(pace.businessIncome) > 0
          ? `<p class="muted small">Business income ${money(pace.businessIncome)} is separate and is not part of this salary target.</p>`
          : ""
      }`;
  }

  function paint() {
    paintFieldActive(savedProfile());
    const profile = formProfile();
    const split = incomeSplit();
    const pace = paceFrom(profile, split.salary);
    pace.businessIncome = split.business;
    const dash = document.getElementById("stat-grid");
    if (dash) {
      let host = document.getElementById("profile-pace");
      if (!host) {
        host = document.createElement("section");
        host.id = "profile-pace";
        host.className = "profile-pace";
        host.setAttribute("aria-live", "polite");
        dash.insertAdjacentElement("beforebegin", host);
      }
      host.innerHTML = paceHtml(pace);
    }
    const progress = document.getElementById("forecast-progress");
    if (progress) {
      let host = document.getElementById("profile-pace-forecast");
      if (!host) {
        host = document.createElement("section");
        host.id = "profile-pace-forecast";
        host.className = "profile-pace";
        host.setAttribute("aria-live", "polite");
        progress.insertAdjacentElement("afterend", host);
      }
      host.innerHTML = paceHtml(pace);
    }
    const hint = document.getElementById("profile-pace-hint");
    if (hint) {
      hint.textContent = pace.hasTarget
        ? `${money(pace.actual)} of ${money(pace.target)} is on the dashboard and Forecast.`
        : "This amount is the profile total Dashboard and Forecast measure the year against.";
    }
  }

  function ensureHint() {
    if (document.getElementById("profile-pace-hint")) return;
    const input = document.getElementById("profile-annual-salary");
    const label = input && input.closest("label");
    if (!label) return;
    const p = document.createElement("p");
    p.id = "profile-pace-hint";
    p.className = "muted small span-2";
    label.insertAdjacentElement("afterend", p);
  }

  function syncSuiteFlags(form) {
    const gst = document.getElementById("profile-gst-registered");
    if (gst) {
      let hidden = form.querySelector('input[name="gstRegistered"][type="hidden"]');
      if (!hidden) {
        hidden = document.createElement("input");
        hidden.type = "hidden";
        hidden.name = "gstRegistered";
        form.appendChild(hidden);
      }
      hidden.value = gst.checked ? "true" : "false";
    }
    const travel = document.getElementById("profile-travels-for-work");
    const nights = document.getElementById("profile-overnight-allowance");
    if (travel) {
      const setFlag = (name, on) => {
        let hidden = form.querySelector(`input[name="${name}"][type="hidden"]`);
        if (!hidden) {
          hidden = document.createElement("input");
          hidden.type = "hidden";
          hidden.name = name;
          form.appendChild(hidden);
        }
        hidden.value = on ? "true" : "false";
      };
      setFlag("travelsForWork", travel.checked);
      setFlag("overnightAllowance", Boolean(travel.checked && nights && nights.checked));
    }
  }

  async function reloadSuiteMenus(entity) {
    if (!document.body.classList.contains("gotax-suite")) return;
    if (!entity || entity === lastEntity) return;
    try {
      const res = await fetch(`${API}/standards?entityType=${encodeURIComponent(entity)}`, {
        credentials: "same-origin",
      });
      if (!res.ok || typeof state === "undefined" || !state.standards) return;
      const data = await res.json();
      state.standards = { ...state.standards, ...data };
      const income = document.getElementById("income-type");
      if (income && Array.isArray(data.incomeTypes)) {
        const prev = income.value;
        income.innerHTML = data.incomeTypes
          .map((t) => `<option value="${esc(t.id)}">${esc(t.label)}</option>`)
          .join("");
        if ([...income.options].some((opt) => opt.value === prev)) income.value = prev;
      }
      if (typeof globalThis.populateCategorySelects === "function") globalThis.populateCategorySelects();
      lastEntity = entity;
    } catch {
      /* menus refresh on the next full load */
    }
  }

  async function pushProfile() {
    if (!dirty) return;
    if (!ready) {
      scheduleSave();
      return;
    }
    if (document.body.classList.contains("auth-locked")) return;
    const form = document.getElementById("profile-form");
    if (!form) return;
    syncSuiteFlags(form);
    const fd = new FormData(form);
    const payload = Object.fromEntries(fd.entries());
    payload.annualSalary = payload.annualSalary === "" ? 0 : Number(payload.annualSalary);
    payload.tfnSupplied = fd.has("tfnSupplied");
    const driverTypeEl = document.getElementById("driver-type");
    if (driverTypeEl && driverTypeEl.dataset.userSet !== "1") {
      const savedType =
        (typeof state !== "undefined" && state.records && state.records.profile && state.records.profile.driverType) ||
        "";
      if (savedType) payload.driverType = savedType;
      else delete payload.driverType;
    }
    if (document.body.classList.contains("gotax-suite")) {
      const type = document.getElementById("driver-type");
      if (type && type.value) {
        payload.driverType = type.value;
        payload.entityType = type.value;
      }
    }
    const gst = document.getElementById("profile-gst-registered");
    if (gst) payload.gstRegistered = gst.checked;
    const body = JSON.stringify(payload);
    if (body === lastPayload) {
      dirty = false;
      return;
    }
    lastPayload = body;
    dirty = false;
    try {
      const res = await fetch(`${API}/profile`, {
        method: "PUT",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body,
      });
      if (res.status === 401 || res.status === 403) return;
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        lastPayload = "";
        dirty = true;
        scheduleSave();
        return;
      }
      if (typeof state !== "undefined" && state.records && data.profile) {
        state.records.profile = data.profile;
      }
      if (typeof globalThis.refreshEofyLive === "function") {
        try {
          await globalThis.refreshEofyLive();
        } catch {
          /* last good EOFY report stays on screen */
        }
      }
      if (typeof globalThis.haulageRefreshOvernightDays === "function") {
        try {
          await globalThis.haulageRefreshOvernightDays();
        } catch {
          /* travel card keeps the last figures */
        }
      }
      await reloadSuiteMenus(payload.driverType || payload.entityType);
    } catch {
      lastPayload = "";
      dirty = true;
      scheduleSave();
    }
    paint();
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      void pushProfile();
    }, 700);
  }

  function onProfileEdit(ev) {
    const t = ev.target;
    if (!t || !t.closest || !t.closest("#profile-form")) return;
    if (t.dataset) t.dataset.touched = "1";
    dirty = true;
    paint();
    if (
      (t.id === "driver-type" || t.name === "driverType") &&
      document.body.classList.contains("gotax-suite")
    ) {
      void reloadSuiteMenus(t.value);
    }
    scheduleSave();
  }

  function wrapForecast() {
    const orig = globalThis.renderForecast;
    if (typeof orig !== "function" || orig.__profilePace) return;
    function wrapped() {
      const result = orig.apply(this, arguments);
      paint();
      return result;
    }
    wrapped.__profilePace = true;
    globalThis.renderForecast = wrapped;
  }

  function start() {
    ensureHint();
    wrapForecast();
    paint();
    const grid = document.getElementById("stat-grid");
    if (grid) {
      new MutationObserver(() => paint()).observe(grid, { childList: true });
    }
    document.addEventListener("input", onProfileEdit);
    document.addEventListener("change", onProfileEdit);
    document.getElementById("profile-form")?.addEventListener("submit", () => {
      [500, 1400].forEach((ms) => setTimeout(() => paint(), ms));
    });
    setTimeout(() => {
      ready = true;
      if (!lastEntity) {
        const saved =
          typeof state !== "undefined" && state.records && state.records.profile
            ? state.records.profile
            : null;
        lastEntity = String((saved && (saved.entityType || saved.driverType)) || "");
      }
      if (dirty) scheduleSave();
      paint();
    }, 1600);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();

/** Forecast shows the same individual-return lines as the EOFY report. */
(function forecastAtoReturn() {
  let latest = null;

  function money(n) {
    return new Intl.NumberFormat("en-AU", {
      style: "currency",
      currency: "AUD",
    }).format(Number(n) || 0);
  }

  function esc(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function paint() {
    const scenes = document.getElementById("forecast-scenarios");
    const anchor = scenes && scenes.closest(".panel");
    if (!anchor || !anchor.parentNode) return;
    let box = document.getElementById("forecast-ato-return");
    if (!box) {
      box = document.createElement("div");
      box.id = "forecast-ato-return";
      box.className = "panel";
      anchor.insertAdjacentElement("afterend", box);
    }
    const data = latest;
    if (!data || ((!data.income || !data.income.length) && (!data.deductions || !data.deductions.length))) {
      box.hidden = true;
      box.innerHTML = "";
      return;
    }
    box.hidden = false;
    const incomeRows = (data.income || [])
      .map(
        (row) =>
          `<div class="ato-return-line"><div>${esc(row.label)}</div><div class="ato-return-amt">Gross ${money(row.gross)} · Assessable ${money(row.assessable)}</div></div>`
      )
      .join("");
    const deductionRows = (data.deductions || [])
      .map(
        (row) =>
          `<div class="ato-return-line"><div>${esc(row.label)}</div><div class="ato-return-amt">${row.count || 0} ${Number(row.count) === 1 ? "item" : "items"} · Deductible ${money(row.deductible)}</div></div>`
      )
      .join("");
    box.innerHTML = `
      <div class="panel-header"><h2>ATO return lines</h2></div>
      <p class="muted">${esc(data.note || "Working paper only. These labels match the EOFY report.")}</p>
      <h3>Income</h3>
      ${incomeRows || '<p class="muted">No income recorded this year.</p>'}
      <h3>Deductions</h3>
      ${deductionRows || '<p class="muted">No deductions recorded this year.</p>'}`;
  }

  function remember(payload) {
    if (!payload || !payload.atoReturn) return;
    latest = payload.atoReturn;
    paint();
  }

  function wrapFetch() {
    const orig = globalThis.fetch;
    if (typeof orig !== "function" || orig.__atoReturn) return;
    function wrapped(input, init) {
      return orig.call(this, input, init).then((res) => {
        try {
          const url = typeof input === "string" ? input : (input && input.url) || "";
          if (
            res.ok &&
            String((init && init.method) || "GET").toUpperCase() === "GET" &&
            /\/api\/haulage\/forecast(\?|$)/.test(url)
          ) {
            res
              .clone()
              .json()
              .then(remember)
              .catch(() => {});
          }
        } catch {
          /* leave the forecast response untouched */
        }
        return res;
      });
    }
    wrapped.__atoReturn = true;
    globalThis.fetch = wrapped;
  }

  function wrapRender() {
    const orig = globalThis.renderForecast;
    if (typeof orig !== "function" || orig.__atoReturn) return;
    function wrapped() {
      const result = orig.apply(this, arguments);
      paint();
      return result;
    }
    wrapped.__atoReturn = true;
    globalThis.renderForecast = wrapped;
  }

  function start() {
    wrapFetch();
    wrapRender();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();

/* Save the category shown on the scan card. Suite EOFY indicators. Hub fuel-tax-credit note. Hide the car tab on Hub. */
(function () {
  "use strict";
  /* global readScanConfirmPayload, pendingReceiptConfirm, readIncomeScanConfirmPayload, renderReport */

  function outsideFyChecked() {
    const input = document.querySelector(
      "#scan-result [data-fy-ack] input, #income-scan-result [data-fy-ack] input, #enh-awaiting-modal [data-fy-ack] input, #enh-await-fy-ok"
    );
    return Boolean(input && input.checked);
  }

  function applyOutsideFyAck(payload, pending) {
    const warning = pending && pending.ocrResult && pending.ocrResult.fyWarning;
    if (!warning) return;
    payload.acknowledgeOutsideFy = outsideFyChecked();
  }

  function applySelectedFuelTaxUse(credit) {
    const picked = document.querySelector('input[name="enh-ftc-use"]:checked');
    const use = picked && picked.value ? picked.value : credit.use || "on_road";
    const opt = (credit.options || []).find((row) => row.id === use);
    if (!opt) return { use, credit };
    return {
      use,
      credit: {
        ...credit,
        use: opt.id,
        centsPerLitre: opt.centsPerLitre,
        amount: opt.amount,
        note: `${opt.label}: ${credit.litres} L × ${opt.centsPerLitre}c = $${Number(opt.amount).toFixed(2)}. BAS label 7D estimate. Not a lodged claim.`,
      },
    };
  }

  function mountOutsideFyAck() {
    const pending = typeof pendingReceiptConfirm !== "undefined" ? pendingReceiptConfirm : null;
    const warning = pending && pending.ocrResult && pending.ocrResult.fyWarning;
    if (!warning) return;
    ["scan-result", "income-scan-result"].forEach((id) => {
      const box = document.getElementById(id);
      if (!box || !box.querySelector(".scan-confirm") || box.querySelector("[data-fy-ack]")) return;
      const actions = box.querySelector(".scan-confirm-actions");
      const label = document.createElement("label");
      label.className = "checkbox enh-fy-ack";
      label.setAttribute("data-fy-ack", "1");
      const input = document.createElement("input");
      input.type = "checkbox";
      const text = document.createElement("span");
      text.textContent = `${warning} Tick this box to save it anyway.`;
      label.appendChild(input);
      label.appendChild(text);
      if (actions && actions.parentElement) actions.parentElement.insertBefore(label, actions);
      else box.appendChild(label);
    });
  }

  function blockUnacknowledgedOutsideFy(event) {
    const btn = event.target && event.target.closest && event.target.closest(
      "#scan-confirm-yes, #scan-confirm-apply, #income-confirm-yes"
    );
    if (!btn) return;
    const root = btn.closest("#scan-result, #income-scan-result, .scan-confirm");
    const input = root && root.querySelector("[data-fy-ack] input");
    if (!input || input.checked) return;
    event.preventDefault();
    event.stopPropagation();
    if (typeof window.toast === "function") {
      window.toast("Tick the box to save a date outside the selected financial year");
    }
    input.focus();
  }

  window.haulageAskFuelTaxCredit = function haulageAskFuelTaxCredit(box) {
    if (!box || document.body.classList.contains("gotax-suite")) return;
    if (box.querySelector("[data-ftc-ask]")) return;
    const cat = document.getElementById("scan-confirm-category");
    if (cat && !cat.dataset.ftcWatch) {
      cat.dataset.ftcWatch = "1";
      cat.addEventListener("change", () => window.haulageAskFuelTaxCredit(box));
    }
    const remembered = typeof latest !== "undefined" ? latest : null;
    const suggested = (remembered && remembered.suggestedCategory) || "";
    const category = (cat && cat.value) || suggested || "";
    const fuelType = String(
      (remembered && remembered.fuelType) || document.getElementById("scan-confirm-fuel")?.value || ""
    );
    if (/\b(unleaded|petrol|\bulp\b|\be10\b|ad[\s-]*blue)\b/i.test(fuelType)) return;
    const diesel = /\b(diesel|distillate)\b/i.test(fuelType);
    if (!diesel && category !== "fuel") return;
    const field = document.createElement("fieldset");
    field.className = "enh-ftc";
    field.setAttribute("data-ftc-ask", "1");
    const legend = document.createElement("legend");
    legend.textContent = "Fuel tax credit (BAS 7D)";
    field.appendChild(legend);
    const litresLabel = document.createElement("label");
    litresLabel.textContent = "Diesel litres";
    const litres = document.createElement("input");
    litres.type = "number";
    litres.id = "enh-ftc-litres";
    litres.min = "0";
    litres.step = "0.01";
    litres.placeholder = "Litres of diesel";
    const previewLitres =
      diesel && remembered && remembered.fuelTaxCredit && Number(remembered.fuelTaxCredit.litres) > 0
        ? String(remembered.fuelTaxCredit.litres)
        : "";
    const fromText = diesel
      ? String(box.textContent || "").match(/(\d+(?:\.\d+)?)\s*(?:l|litres)\b/i)
      : null;
    if (previewLitres) litres.value = previewLitres;
    else if (fromText) litres.value = fromText[1];
    litresLabel.appendChild(litres);
    field.appendChild(litresLabel);
    [
      ["on_road", "On public roads"],
      ["off_road", "Off-road or auxiliary (higher rate)"],
    ].forEach(([id, text], index) => {
      const label = document.createElement("label");
      label.className = "checkbox";
      const input = document.createElement("input");
      input.type = "radio";
      input.name = "enh-ftc-use";
      input.value = id;
      if (index === 0) input.checked = true;
      const span = document.createElement("span");
      span.textContent = text;
      label.appendChild(input);
      label.appendChild(span);
      field.appendChild(label);
    });
    const note = document.createElement("p");
    note.className = "muted";
    note.textContent = "Enter the diesel litres. The ATO rate for that date is applied when you approve. BAS label 7D. Not a lodged claim.";
    field.appendChild(note);
    box.appendChild(field);
  };

  window.haulageRenderFuelTaxCredit = function haulageRenderFuelTaxCredit(box, credit) {
    if (!box || !credit || box.querySelector("[data-ftc]")) return;
    const field = document.createElement("fieldset");
    field.className = "enh-ftc";
    field.setAttribute("data-ftc", "1");
    const legend = document.createElement("legend");
    legend.textContent = `Fuel tax credit (BAS 7D) from ${credit.litres} L`;
    field.appendChild(legend);
    const options = credit.options && credit.options.length
      ? credit.options
      : [{ id: credit.use || "on_road", label: "Heavy vehicle on public roads", centsPerLitre: credit.centsPerLitre, amount: credit.amount }];
    options.forEach((opt) => {
      const label = document.createElement("label");
      label.className = "checkbox";
      const input = document.createElement("input");
      input.type = "radio";
      input.name = "enh-ftc-use";
      input.value = opt.id;
      if (opt.id === (credit.use || "on_road")) input.checked = true;
      const text = document.createElement("span");
      text.textContent = `${opt.label} — ${opt.centsPerLitre}c/L = $${Number(opt.amount).toFixed(2)}`;
      label.appendChild(input);
      label.appendChild(text);
      field.appendChild(label);
    });
    const note = document.createElement("p");
    note.className = "muted";
    note.textContent = "Rates are the ATO fuel tax credit table for the purchase date. Not a lodged claim.";
    field.appendChild(note);
    box.appendChild(field);
  };

  function pinCategory(select, id) {
    if (!select || !id) return;
    const canonical =
      typeof globalThis.haulageCanonicalCategory === "function" ? globalThis.haulageCanonicalCategory(id) : id;
    if (![...select.options].some((opt) => opt.value === canonical)) {
      const official =
        typeof globalThis.haulageOfficialCategoryLabel === "function"
          ? globalThis.haulageOfficialCategoryLabel(canonical)
          : "";
      const label =
        official ||
        (typeof globalThis.categoryLabel === "function" ? globalThis.categoryLabel(canonical) : canonical);
      const opt = document.createElement("option");
      opt.value = canonical;
      opt.textContent = label;
      select.appendChild(opt);
    }
    select.value = canonical;
  }

  function installSaveShownCategory() {
    if (typeof readScanConfirmPayload !== "function" || readScanConfirmPayload.__shownCategory) return;
    const orig = readScanConfirmPayload;
    function wrapped(showDetails) {
      const payload = orig(showDetails);
      const pending = typeof pendingReceiptConfirm !== "undefined" ? pendingReceiptConfirm : null;
      applyOutsideFyAck(payload, pending);
      const ocr = (pending && pending.ocrResult) || {};
      const typedDate = String(document.getElementById("scan-confirm-date")?.value || "").trim();
      if (typedDate) payload.date = typedDate;
      else if (ocr.dateNeedsInput || !ocr.date) payload.date = "";
      const suggested = pending && pending.ocrResult && pending.ocrResult.suggestedCategory;
      const select = document.getElementById("scan-confirm-category");
      if (suggested) {
        if (showDetails && select) pinCategory(select, select.value || suggested);
        const chosen = select && select.value;
        if (!showDetails || !chosen) payload.category = suggested;
        else payload.category = chosen;
      }
      const litresEl = document.getElementById("enh-ftc-litres") || document.getElementById("scan-confirm-litres");
      let litres = litresEl && litresEl.value !== "" ? Number(litresEl.value) : Number(payload.dieselLitres);
      if (!(litres > 0)) {
        litres = Number(
          ocr.dieselLitres || (ocr.fuelTaxCredit && ocr.fuelTaxCredit.litres)
        );
      }
      const useEl = document.querySelector('input[name="enh-ftc-use"]:checked');
      const fuelType = String(
        payload.fuelType || ocr.fuelType || document.getElementById("scan-confirm-fuel")?.value || ""
      );
      if (fuelType) payload.fuelType = fuelType;
      if (Number.isFinite(litres) && litres > 0) {
        payload.dieselLitres = litres;
        payload.fuelTaxCreditUse = (useEl && useEl.value) || payload.fuelTaxCreditUse || "on_road";
      } else if (!(Number(payload.dieselLitres) > 0)) {
        delete payload.fuelTaxCredit;
        delete payload.dieselLitres;
        delete payload.fuelTaxCreditUse;
      }
      const ack = document.getElementById("enh-approve-ack");
      if (ack && ack.checked) payload.acknowledgeScanCheck = true;
      const gstReg = document.getElementById("scan-confirm-gst-reg");
      if (
        !document.body.classList.contains("gotax-suite") &&
        (ocr.gstRegistrationUnknown || ocr.gstRegistered == null) &&
        gstReg &&
        !gstReg.checked
      ) {
        payload.gstRegistered = null;
      }
      return payload;
    }
    wrapped.__shownCategory = true;
    globalThis.readScanConfirmPayload = wrapped;
  }

  function installIncomeTypeRequired() {
    if (typeof readIncomeScanConfirmPayload !== "function" || readIncomeScanConfirmPayload.__typeRequired) return;
    const orig = readIncomeScanConfirmPayload;
    function wrapped() {
      const payload = orig();
      const pending = typeof pendingReceiptConfirm !== "undefined" ? pendingReceiptConfirm : null;
      const o = (pending && pending.ocrResult) || {};
      const select = document.getElementById("income-confirm-type");
      if (select && o.suggestedIncomeType) pinCategory(select, o.suggestedIncomeType);
      if (select && select.value) payload.type = select.value;
      else if (!payload.type && o.suggestedIncomeType) payload.type = o.suggestedIncomeType;
      applyOutsideFyAck(payload, pending);
      return payload;
    }
    wrapped.__typeRequired = true;
    globalThis.readIncomeScanConfirmPayload = wrapped;
  }

  function appendHubGstTracker() {
    if (document.body.classList.contains("gotax-suite")) return;
    const report = typeof state !== "undefined" && state.report;
    const gst = report && report.hubGstRegistration;
    const el = document.getElementById("report-content");
    if (!gst || !el || el.querySelector("[data-hub-gst]")) return;
    const host = document.createElement("div");
    host.className = "report-section";
    host.setAttribute("data-hub-gst", "1");
    const aud = (n) =>
      "$" +
      Number(n || 0).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    host.innerHTML = `<h3>GST registration tracker</h3><p><strong>${aud(gst.recorded)}</strong> of business income recorded ex-GST (${Number(gst.percent || 0).toFixed(0)}% of ${aud(gst.threshold)}). ${gst.overThreshold ? "Over the registration threshold." : `${aud(gst.remaining)} still under it.`} Salary, wages and allowances are not counted.</p><p class="muted">${gst.note || ""}</p>`;
    el.appendChild(host);
  }

  function appendEofyIndicators() {
    if (!document.body.classList.contains("gotax-suite")) return;
    const report = typeof state !== "undefined" && state.report && state.report.summary;
    const el = document.getElementById("report-content");
    if (!report || !el || el.querySelector("[data-eofy-indicators]")) return;
    const gst = report.gstTurnover;
    const tax = report.taxEstimate || {};
    const iawo = report.instantAssetWriteOffFlag;
    if (!gst && !tax.brackets && !iawo) return;
    const host = document.createElement("div");
    host.className = "report-section";
    host.setAttribute("data-eofy-indicators", "1");
    const bracketRows = (tax.brackets || [])
      .map((b) => `<div class="cap-row"><span>${b.label}</span><span>${Math.round(b.rate * 1000) / 10}%</span></div>`)
      .join("");
    host.innerHTML = `
      <h3>GST, brackets and instant asset write-off</h3>
      ${
        gst
          ? `<p><strong>GST $75,000 turnover:</strong> $${Number(gst.recorded || 0).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} recorded ex-GST (${Number(gst.percent || 0).toFixed(0)}% of $${Number(gst.threshold).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}). ${gst.overThreshold ? "Over the registration threshold." : `$${Number(gst.remaining || 0).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} still under it.`}</p>`
          : ""
      }
      ${
        tax.marginalRateLabel
          ? `<p><strong>Marginal rate:</strong> ${tax.marginalRateLabel} on ${tax.bracketLabel || "the current bracket"}.</p><div class="cap-list">${bracketRows}</div>`
          : ""
      }
      ${iawo ? `<p><strong>Instant asset write-off:</strong> ${iawo.note}</p>` : ""}
      <p class="muted">${(report.substantiation && report.substantiation.message) || ""}</p>`;
    el.appendChild(host);
  }

  function hideHubCarTab() {
    if (document.body.classList.contains("gotax-suite")) return;
    document.querySelectorAll('[data-view="car-expenses"]').forEach((btn) => {
      btn.hidden = true;
    });
    const view = document.getElementById("view-car-expenses");
    if (view) view.hidden = true;
  }

  function start() {
    installSaveShownCategory();
    if (typeof globalThis.showScanConfirmDetails === "function" && !globalThis.showScanConfirmDetails.__officialCategory) {
      const origDetails = globalThis.showScanConfirmDetails;
      function wrappedDetails(box) {
        const pending = typeof pendingReceiptConfirm !== "undefined" ? pendingReceiptConfirm : null;
        const suggested = pending && pending.ocrResult && pending.ocrResult.suggestedCategory;
        const canonical =
          typeof globalThis.haulageCanonicalCategory === "function"
            ? globalThis.haulageCanonicalCategory(suggested)
            : suggested;
        if (canonical && pending.ocrResult) pending.ocrResult.suggestedCategory = canonical;
        origDetails(box);
        const select = document.getElementById("scan-confirm-category");
        if (select && canonical) pinCategory(select, canonical);
      }
      wrappedDetails.__officialCategory = true;
      globalThis.showScanConfirmDetails = wrappedDetails;
    }
    installIncomeTypeRequired();
    hideHubCarTab();
    if (!document.documentElement.dataset.fyAckBound) {
      document.documentElement.dataset.fyAckBound = "1";
      document.addEventListener("click", blockUnacknowledgedOutsideFy, true);
      const watch = new MutationObserver(() => mountOutsideFyAck());
      ["scan-result", "income-scan-result"].forEach((id) => {
        const el = document.getElementById(id);
        if (el) watch.observe(el, { childList: true, subtree: true });
      });
    }
    mountOutsideFyAck();
    if (typeof renderReport === "function" && !renderReport.__eofyIndicators) {
      const orig = renderReport;
      function wrapped() {
        const result = orig.apply(this, arguments);
        appendEofyIndicators();
        appendHubGstTracker();
        return result;
      }
      wrapped.__eofyIndicators = true;
      globalThis.renderReport = wrapped;
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
  setTimeout(start, 800);
})();

/**
 * P1 reporting: keep an open scan out of totals, show stored line GST
 * (including $0 and credit notes), and label the one deductible figure.
 */
(function reportingCorrectness() {
  function money(n) {
    return new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(n) || 0);
  }

  function profileRegistered() {
    const profile = typeof state !== "undefined" && state.records && state.records.profile;
    const flag = profile && profile.gstRegistered;
    return flag === true || flag === "true" || flag === 1 || flag === "1";
  }

  function excludeOpenScanFromTotals() {
    const orig = globalThis.getDraftExpenseFromForms;
    if (typeof orig !== "function" || orig.__p1Scan) return;
    function wrapped() {
      const pending = typeof pendingReceiptConfirm !== "undefined" ? pendingReceiptConfirm : null;
      if (pending && pending.purpose !== "income") return null;
      return orig.apply(this, arguments);
    }
    wrapped.__p1Scan = true;
    globalThis.getDraftExpenseFromForms = wrapped;
  }

  function annotateStoredGst() {
    const expenses = (typeof state !== "undefined" && state.records && state.records.expenses) || [];
    document.querySelectorAll("#expense-list tr[data-expense-id]").forEach((tr) => {
      const id = tr.getAttribute("data-expense-id");
      const entry = expenses.find((row) => row && row.id === id);
      if (!entry) return;
      const raw = entry.gstAmount != null && entry.gstAmount !== "" ? entry.gstAmount : entry.gst;
      if (raw == null || raw === "") return;
      const gst = Number(raw);
      if (!Number.isFinite(gst)) return;
      const cell = tr.children[2];
      if (cell && entry.vendor && entry.description) {
        const vendor = String(entry.vendor).trim();
        const description = String(entry.description).trim();
        if (vendor && description && vendor.toLowerCase() === description.toLowerCase()) {
          const gstBit = cell.querySelector(".enh-line-gst");
          cell.textContent = vendor;
          if (gstBit) cell.appendChild(gstBit);
        }
      }
      if (!cell || cell.querySelector(".enh-line-gst")) return;
      if (gst > 0 && /GST/.test(cell.textContent || "")) return;
      const span = document.createElement("span");
      span.className = "enh-line-gst";
      span.textContent = ` · GST ${money(gst)}`;
      cell.appendChild(span);
    });
  }

  function deductionCopy() {
    const expenses =
      typeof state !== "undefined" && state.summary && state.summary.expenses ? state.summary.expenses : null;
    if (!expenses) {
      return profileRegistered()
        ? "Ex-GST, before ATO caps. GST is claimed on the BAS, not again here."
        : "GST-inclusive, before ATO caps. This profile is not GST registered, so GST stays in the cost.";
    }
    return [expenses.deductionBasisNote, expenses.assetTreatmentNote].filter(Boolean).join(" ");
  }

  function suiteLiveExpenseIds() {
    const rows = (typeof state !== "undefined" && state.records && state.records.expenses) || [];
    return new Set(rows.filter((row) => row && row.id).map((row) => String(row.id)));
  }

  function suiteLivePeriodDeductible(range) {
    const rows = (typeof state !== "undefined" && state.records && state.records.expenses) || [];
    let sum = 0;
    for (const item of rows) {
      if (!item) continue;
      if (range && item.date && (item.date < range.start || item.date > range.end)) continue;
      const n = Number(item.deductibleAmount != null ? item.deductibleAmount : item.amount);
      if (!Number.isFinite(n)) continue;
      sum = Math.round((sum + n) * 100) / 100;
    }
    return sum;
  }

  function suitePeriodDeductible() {
    if (!document.body || !document.body.classList.contains("gotax-suite")) return null;
    const expenses =
      typeof state !== "undefined" && state.summary && state.summary.expenses ? state.summary.expenses : null;
    const period = (typeof state !== "undefined" && state.expenseTotalPeriod) || "yearly";
    const periodRange = globalThis.getExpensePeriodRange;
    const range = typeof periodRange === "function" ? periodRange(period) : null;
    const liveIds = suiteLiveExpenseIds();
    if (!expenses) return suiteLivePeriodDeductible(range);
    const buckets = Array.isArray(expenses.breakdown) ? expenses.breakdown : [];
    let sum = 0;
    let saw = false;
    let anyItem = false;
    let stale = false;
    const summaryIds = new Set();
    for (const bucket of buckets) {
      const items = bucket && Array.isArray(bucket.items) ? bucket.items : [];
      for (const item of items) {
        if (!item) continue;
        anyItem = true;
        if (item.id) summaryIds.add(String(item.id));
        if (item.id && liveIds.size && !liveIds.has(String(item.id))) {
          stale = true;
          continue;
        }
        if (range && item.date && (item.date < range.start || item.date > range.end)) continue;
        const n = Number(item.deductibleAmount);
        if (!Number.isFinite(n)) continue;
        sum = Math.round((sum + n) * 100) / 100;
        saw = true;
      }
    }
    for (const id of liveIds) {
      if (!summaryIds.has(id)) stale = true;
    }
    if (stale || (liveIds.size && !anyItem) || (!liveIds.size && anyItem)) {
      return suiteLivePeriodDeductible(range);
    }
    if (saw) return sum;
    if (anyItem) return 0;
    if (!liveIds.size) return 0;
    if (expenses.deductibleTotal != null && expenses.deductibleTotal !== "") return Number(expenses.deductibleTotal);
    return suiteLivePeriodDeductible(range);
  }

  function paintSuiteDeductible() {
    const ded = suitePeriodDeductible();
    if (ded == null || !Number.isFinite(Number(ded))) return;
    const text = money(ded);
    document
      .querySelectorAll("#expense-totals .stat-card, #dashboard-expense-totals .stat-card, #receipt-expense-totals .stat-card")
      .forEach((card) => {
        const label = card.querySelector(".label");
        if (!label || !/est\.?\s*deductible/i.test(label.textContent || "")) return;
        const value = card.querySelector(".value");
        if (value) value.textContent = text;
      });
  }

  function labelExpenseDeductible() {
    const note = deductionCopy();
    document.querySelectorAll("#expense-totals .sub, #dashboard-expense-totals .sub").forEach((el) => {
      if (!/before ATO caps|Ex-GST|GST-inclusive|GST registered|decline in value/i.test(el.textContent || "")) return;
      if (/before ATO caps/i.test(el.textContent || "") || el.dataset.p1Ded === "1") {
        el.textContent = note || el.textContent;
        el.dataset.p1Ded = "1";
      }
    });
    const host = document.getElementById("expense-totals");
    if (!host) return;
    let extra = host.parentElement && host.parentElement.querySelector(".enh-deduction-basis");
    if (!note) {
      if (extra) extra.remove();
      return;
    }
    if (!extra && host.parentElement) {
      extra = document.createElement("p");
      extra.className = "muted small enh-deduction-basis";
      host.insertAdjacentElement("afterend", extra);
    }
    if (extra) extra.textContent = note;
    paintSuiteDeductible();
  }

  function showGrossIncome(summary) {
    const grid = document.getElementById("stat-grid");
    if (!grid || !summary || !summary.income) return;
    const card = grid.querySelector(".stat-card.income");
    const sub = card && card.querySelector(".sub");
    if (!sub) return;
    const gross =
      summary.income.gstInclusiveTotal != null ? summary.income.gstInclusiveTotal : summary.income.grossTotal;
    sub.textContent = `Gross income (incl. GST) ${money(gross)}`;
  }

  function noteOnEofy() {
    const el = document.getElementById("report-content");
    if (!el) return;
    const summary = typeof state !== "undefined" && state.report && state.report.summary;
    const expenses = summary && summary.expenses;
    const text = expenses
      ? [expenses.deductionBasisNote, expenses.assetTreatmentNote].filter(Boolean).join(" ")
      : "";
    let note = el.querySelector(".enh-eofy-deduction-basis");
    if (!text) {
      if (note) note.remove();
      return;
    }
    if (!note) {
      note = document.createElement("p");
      note.className = "muted enh-eofy-deduction-basis";
      const section = [...el.querySelectorAll(".report-section")].find((s) =>
        /deduction/i.test(s.querySelector("h3")?.textContent || "")
      );
      if (section) section.appendChild(note);
      else el.appendChild(note);
    }
    note.textContent = text;
  }

  function wrapRender(name, after) {
    const orig = globalThis[name];
    if (typeof orig !== "function" || orig.__p1Report) return;
    function wrapped() {
      const result = orig.apply(this, arguments);
      try {
        after();
      } catch {
        /* leave the screen as app.js drew it */
      }
      return result;
    }
    wrapped.__p1Report = true;
    globalThis[name] = wrapped;
  }

  function injectManualFormGst() {
    const orig = globalThis.fetch;
    if (typeof orig !== "function" || orig.__p1ManualGst) return;
    function wrapped(input, init) {
      try {
        const url = typeof input === "string" ? input : (input && input.url) || "";
        if (init && typeof init.body === "string" && /\/receipts\/manual(\?|$)/.test(url)) {
          const payload = JSON.parse(init.body);
          const gstEl = document.querySelector('#manual-receipt-form [name="gstAmount"]');
          if (gstEl) {
            const raw = gstEl.value;
            const gst = raw === "" || raw == null ? 0 : Number(raw);
            if (Number.isFinite(gst)) payload.gstAmount = Math.round(gst * 100) / 100;
          }
          init = { ...init, body: JSON.stringify(payload) };
        }
      } catch {
        /* leave the request unchanged */
      }
      return orig.call(this, input, init);
    }
    wrapped.__p1ManualGst = true;
    globalThis.fetch = wrapped;
  }

  function start() {
    excludeOpenScanFromTotals();
    injectManualFormGst();
    wrapRender("renderExpenseList", annotateStoredGst);
    wrapRender("renderExpenseTotals", labelExpenseDeductible);
    wrapRender("renderReport", noteOnEofy);
    wrapRender("renderStats", () => {
      if (typeof state !== "undefined" && state.summary) showGrossIncome(state.summary);
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
  setTimeout(start, 900);
})();

/* Suite + Hub: Approve must save, lists must refresh, stale /records cannot rewind. */
(function haulageSuiteLedgerReliability() {
  "use strict";

  function toastMsg(msg) {
    if (typeof toast === "function") toast(msg);
    else if (typeof window.toast === "function") window.toast(msg);
  }

  function applyConfirmedReceipt(purpose, entry, receiptId) {
    if (typeof state === "undefined" || !state.records) return;
    const id = receiptId || (entry && entry.receiptId);
    if (purpose === "income" && entry) {
      state.records.income = state.records.income || [];
      if (!state.records.income.some((row) => row && row.id === entry.id)) {
        state.records.income.unshift(entry);
      }
    }
    if (purpose !== "income" && entry) {
      state.records.expenses = state.records.expenses || [];
      const idx = state.records.expenses.findIndex((row) => row && row.id === entry.id);
      if (idx >= 0) state.records.expenses[idx] = { ...state.records.expenses[idx], ...entry };
      else state.records.expenses.unshift(entry);
    }
    state.records.receipts = state.records.receipts || [];
    let receipt = state.records.receipts.find((row) => row && String(row.id) === String(id));
    if (!receipt && id) {
      receipt = {
        id,
        hasImage: true,
        purpose: purpose === "income" ? "income" : "expense",
        filename: (entry && (entry.filename || entry.vendor || entry.entity)) || "Receipt",
      };
      state.records.receipts.unshift(receipt);
    }
    if (receipt) {
      receipt.hasImage = receipt.hasImage || Boolean(receipt.imagePath) || true;
      if (purpose === "income") receipt.linkedIncomeId = (entry && entry.id) || receipt.linkedIncomeId;
      else receipt.linkedExpenseId = (entry && entry.id) || receipt.linkedExpenseId;
      receipt.awaitingConfirm = false;
      receipt.missingLinkedLedger = false;
    }
    if (purpose === "income") {
      revealSavedIncome(entry);
      if (typeof globalThis.renderIncomeList === "function") globalThis.renderIncomeList();
    } else {
      if (typeof globalThis.renderExpenseList === "function") globalThis.renderExpenseList();
      if (typeof globalThis.renderExpenseTotals === "function") globalThis.renderExpenseTotals();
    }
    if (purpose === "income") {
      if (typeof globalThis.renderIncomeGallery === "function") globalThis.renderIncomeGallery();
    } else if (typeof globalThis.renderReceiptGallery === "function") {
      globalThis.renderReceiptGallery();
    }
  }
  window.haulageApplyConfirmedReceipt = applyConfirmedReceipt;

  function revealSavedIncome(entry) {
    if (!entry || !entry.date) return;
    try {
      const key = "haulage-ledger-month-income";
      const chosen = localStorage.getItem(key);
      if (!chosen || chosen === "all") return;
      const month = String(entry.date).slice(0, 7);
      if (month && month !== chosen) localStorage.setItem(key, "all");
    } catch {
      /* ignore */
    }
  }

  function pendingScan() {
    try {
      return typeof pendingReceiptConfirm !== "undefined" ? pendingReceiptConfirm : null;
    } catch {
      return null;
    }
  }

  function wrapFinalizeScannedTotals() {
    if (typeof globalThis.finalizeScannedTotals !== "function") return;
    if (globalThis.finalizeScannedTotals.__haulageSuiteApproveWrapped) return;
    const orig = globalThis.finalizeScannedTotals;
    async function wrapped(opts) {
      const confirmed = !opts || opts.confirmed !== false;
      const pending = pendingScan();
      if (confirmed && !pending) {
        toastMsg(
          "This scan is no longer open for approval. If the gallery still says Needs approval, use Finish approval."
        );
        return;
      }
      if (wrapped.__busy) {
        toastMsg("Still saving the previous approval…");
        return;
      }
      wrapped.__busy = true;
      try {
        await orig.apply(this, arguments);
        document.querySelectorAll("#scan-confirm-yes, #income-confirm-yes").forEach((btn) => {
          if (btn.getAttribute("aria-busy") === "true") {
            btn.disabled = false;
            btn.removeAttribute("aria-busy");
            btn.textContent = "Yes — approve & save";
          }
        });
        if (confirmed) {
          const stillPending = pendingScan();
          const sameReceipt =
            stillPending && pending && String(stillPending.receiptId || "") === String(pending.receiptId || "");
          const boxId = pending && pending.purpose === "income" ? "income-scan-result" : "scan-result";
          const box = document.getElementById(boxId);
          const cardOpen = Boolean(box && box.querySelector(".scan-confirm"));
          if (!sameReceipt || !cardOpen) {
            document.querySelectorAll(".saving-error").forEach((el) => el.remove());
          }
          if (sameReceipt && cardOpen) {
            const err = box.querySelector(".saving-error");
            if (!err) {
              const note = document.createElement("p");
              note.className = "muted saving-error";
              note.textContent = "Approve did not save. Check the totals and try again.";
              box.appendChild(note);
              toastMsg(note.textContent);
            }
          }
        }
      } catch (err) {
        toastMsg((err && err.message) || "Could not save totals");
        throw err;
      } finally {
        wrapped.__busy = false;
      }
    }
    wrapped.__haulageSuiteApproveWrapped = true;
    globalThis.finalizeScannedTotals = wrapped;
  }

  function wrapAfterIncomeSaved() {
    if (typeof globalThis.afterIncomeSaved !== "function") return;
    if (globalThis.afterIncomeSaved.__haulageSuiteIncomeWrapped) return;
    const orig = globalThis.afterIncomeSaved;
    async function wrapped(entry, _message) {
      const hub = !(document.body && document.body.classList.contains("gotax-suite"));
      if (hub) {
        if (typeof window.haulageReleaseLedgerRefresh === "function") window.haulageReleaseLedgerRefresh();
        window.__haulageBlockRefreshAll = 0;
        window.__haulageSkipNextRefreshAll = false;
        window.__haulageQuietUntil = 0;
        window.__haulageForceLiveRefresh = true;
        window.__haulageLiveRecords = true;
      }
      applyConfirmedReceipt("income", entry, entry && entry.receiptId);
      const result = await orig.apply(this, arguments);
      if (hub) {
        applyConfirmedReceipt("income", entry, entry && entry.receiptId);
        if (entry && typeof state !== "undefined" && state.records) {
          state.records.income = state.records.income || [];
          if (!state.records.income.some((row) => row && row.id === entry.id)) {
            state.records.income.unshift(entry);
          }
        }
        if (typeof globalThis.renderIncomeList === "function") globalThis.renderIncomeList();
        if (typeof globalThis.renderStats === "function") {
          try {
            globalThis.renderStats();
          } catch {
            /* dashboard totals refresh is best-effort */
          }
        }
        if (typeof window.haulageRefreshAlerts === "function") void window.haulageRefreshAlerts();
      }
      return result;
    }
    wrapped.__haulageSuiteIncomeWrapped = true;
    globalThis.afterIncomeSaved = wrapped;
  }

  function wrapAfterExpenseSavedReliable() {
    if (typeof globalThis.afterExpenseSaved !== "function") return;
    if (globalThis.afterExpenseSaved.__haulageExpenseRefreshWrapped) return;
    const orig = globalThis.afterExpenseSaved;
    async function wrapped(entry, message) {
      if (typeof window.haulageReleaseLedgerRefresh === "function") window.haulageReleaseLedgerRefresh();
      window.__haulageForceLiveRefresh = true;
      window.__haulageLiveRecords = true;
      applyConfirmedReceipt("expense", entry, entry && entry.receiptId);
      const result = await orig.apply(this, arguments);
      applyConfirmedReceipt("expense", entry, entry && entry.receiptId);
      if (entry && typeof state !== "undefined" && state.records) {
        const present = (state.records.expenses || []).some((row) => row && row.id === entry.id);
        if (!present) {
          state.records.expenses = state.records.expenses || [];
          state.records.expenses.unshift(entry);
        }
      }
      if (typeof globalThis.renderExpenseList === "function") globalThis.renderExpenseList();
      if (typeof globalThis.renderExpenseTotals === "function") globalThis.renderExpenseTotals();
      if (typeof globalThis.renderStats === "function") {
        try {
          globalThis.renderStats();
        } catch {
          /* dashboard totals refresh is best-effort */
        }
      }
      if (
        entry &&
        entry.date &&
        typeof window.haulageHubPaidTier === "function" &&
        window.haulageHubPaidTier() &&
        typeof window.haulageOfferReceiptWeekJump === "function" &&
        globalThis.HaulageWeeks &&
        typeof globalThis.HaulageWeeks.weekStartMonday === "function"
      ) {
        const start = globalThis.HaulageWeeks.weekStartMonday(entry.date);
        const today = new Date();
        const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(
          today.getDate()
        ).padStart(2, "0")}`;
        const todayStart = globalThis.HaulageWeeks.weekStartMonday(todayIso);
        setTimeout(() => window.haulageOfferReceiptWeekJump(entry, start, todayStart), 3400);
      }
      return result;
    }
    wrapped.__haulageExpenseRefreshWrapped = true;
    if (orig.__haulageCarExpensesWrapped) wrapped.__haulageCarExpensesWrapped = true;
    if (orig.__haulageRecurringWrapped) wrapped.__haulageRecurringWrapped = true;
    globalThis.afterExpenseSaved = wrapped;
  }

  const APPROVE_BUTTON_SEL =
    "#scan-confirm-yes, #scan-confirm-apply, #income-confirm-yes, #income-confirm-apply";

  function approveButtonFromEvent(event) {
    return event && event.target && event.target.closest && event.target.closest(APPROVE_BUTTON_SEL);
  }

  /**
   * First press must save. PR #281 called preventDefault on pointerdown so a
   * focused field would not swallow the click, then only recovered when
   * pointerup landed on the same button. A slight finger drift dropped the
   * click with no request and no error. Keep the native click, recover from
   * pointerup even if the lift is slightly off the button, and always surface
   * a blocked save on the approve card.
   */
  function bindReliableApprovePress() {
    if (document.documentElement.dataset.haulageApprovePress === "1") return;
    document.documentElement.dataset.haulageApprovePress = "1";
    let armed = null;
    let armedX = 0;
    let armedY = 0;
    let lastClickAt = 0;
    let saving = false;

    function approveButtons() {
      return Array.from(document.querySelectorAll(APPROVE_BUTTON_SEL));
    }

    function clearApproveErrors() {
      document.querySelectorAll(".saving-error").forEach((el) => el.remove());
    }

    function showApproveError(message) {
      const box =
        document.getElementById("scan-result") || document.getElementById("income-scan-result");
      if (box) {
        let err = box.querySelector(".saving-error");
        if (!err) {
          err = document.createElement("p");
          err.className = "muted saving-error";
          box.appendChild(err);
        }
        err.textContent = message;
      }
      toastMsg(message);
    }

    function markApproveSaving(btn) {
      saving = true;
      approveButtons().forEach((el) => {
        el.disabled = true;
        el.setAttribute("aria-busy", "true");
        if (el === btn || el.id === (btn && btn.id)) el.textContent = "Saving…";
      });
    }

    function clearApproveSaving() {
      saving = false;
      approveButtons().forEach((el) => {
        el.disabled = false;
        el.removeAttribute("aria-busy");
        if (el.id === "scan-confirm-yes" || el.id === "income-confirm-yes") {
          el.textContent = "Yes — approve & save";
        }
      });
    }

    function liveApproveButton(btn) {
      if (btn && document.contains(btn)) return btn;
      const id = btn && btn.id;
      return (id && document.getElementById(id)) || btn;
    }

    document.addEventListener(
      "pointerdown",
      (event) => {
        const btn = approveButtonFromEvent(event);
        if (!btn || btn.disabled) return;
        if (saving) {
          const box = btn.closest("#scan-result, #income-scan-result");
          if (box && box.querySelector(".scan-confirm") && btn.getAttribute("aria-busy") !== "true") {
            clearApproveSaving();
          } else {
            return;
          }
        }
        armed = btn;
        armedX = event.clientX;
        armedY = event.clientY;
        try {
          btn.focus({ preventScroll: true });
        } catch {
          /* focus is best-effort */
        }
      },
      true
    );

    document.addEventListener(
      "click",
      (event) => {
        const btn = approveButtonFromEvent(event);
        if (!btn) return;
        lastClickAt = Date.now();
        armed = null;
        if (saving) {
          event.preventDefault();
          event.stopImmediatePropagation();
          return;
        }
        if (btn.disabled) {
          showApproveError("Approve is waiting for a required field. Check the date, total and GST, then try again.");
          return;
        }
        clearApproveErrors();
        markApproveSaving(btn);
        setTimeout(() => {
          clearApproveSaving();
        }, 2500);
      },
      true
    );

    document.addEventListener(
      "pointerup",
      (event) => {
        const btn = armed;
        armed = null;
        if (!btn || btn.disabled || saving) return;
        const dx = event.clientX - armedX;
        const dy = event.clientY - armedY;
        if (dx * dx + dy * dy > 48 * 48) return;
        setTimeout(() => {
          if (saving || Date.now() - lastClickAt < 160) return;
          const live = liveApproveButton(btn);
          if (!live || live.disabled) {
            showApproveError("Approve did not save. Check the date, total and GST, then try again.");
            return;
          }
          live.click();
        }, 40);
      },
      true
    );
  }

  function bindClearStaleApproveErrors() {
    if (document.documentElement.dataset.haulageClearApproveError === "1") return;
    document.documentElement.dataset.haulageClearApproveError = "1";
    const clear = () => {
      document.querySelectorAll(".saving-error").forEach((el) => el.remove());
    };
    document.addEventListener(
      "click",
      (event) => {
        const edit =
          event.target &&
          event.target.closest &&
          event.target.closest("#scan-confirm-edit, #income-confirm-edit");
        if (edit) clear();
      },
      true
    );
    document.addEventListener(
      "input",
      (event) => {
        const field = event.target;
        if (!field || !field.closest) return;
        if (field.closest("#scan-result, #income-scan-result, #scan-confirm-details")) clear();
      },
      true
    );
  }

  function bindDisabledApproveHint() {
    if (document.documentElement.dataset.suiteApproveHint === "1") return;
    document.documentElement.dataset.suiteApproveHint = "1";
    document.addEventListener(
      "pointerdown",
      (event) => {
        const btn =
          event.target &&
          event.target.closest &&
          event.target.closest("#scan-confirm-yes, #income-confirm-yes, #scan-confirm-apply");
        if (!btn || !btn.disabled) return;
        const dateEl = document.getElementById("scan-confirm-date") || document.getElementById("income-confirm-date");
        const amountEl =
          document.getElementById("scan-confirm-amount") || document.getElementById("income-confirm-amount");
        const dateMissing = dateEl && !String(dateEl.value || "").trim();
        const amount = Number(amountEl && amountEl.value);
        if (dateMissing) {
          toastMsg("Date was not read. Enter the date printed on the document.");
          dateEl.focus();
          return;
        }
        if (!Number.isFinite(amount) || amount === 0) {
          toastMsg("Enter the document total before approving.");
          if (amountEl) amountEl.focus();
          return;
        }
        toastMsg("Approve is waiting for a required field. Check the date and total, then try again.");
      },
      true
    );
  }

  function start() {
    wrapFinalizeScannedTotals();
    wrapAfterIncomeSaved();
    wrapAfterExpenseSavedReliable();
    bindReliableApprovePress();
    bindClearStaleApproveErrors();
    bindDisabledApproveHint();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
  setTimeout(start, 0);
  setTimeout(start, 800);
  setTimeout(start, 1600);
})();

/* GoTaxation Hub — 24 Dec audit: credit-note lines, Pro BAS 7D check, week jump. */
(function haulageHubDec24Audit() {
  "use strict";

  function isSuite() {
    return Boolean(document.body && document.body.classList.contains("gotax-suite"));
  }

  function hubPaidTier() {
    if (isSuite()) return false;
    const ent = window.__haulageEntitlements || {};
    const user = window.__haulageUser || {};
    return Boolean(ent.isPro || ent.isAdmin || ent.isProPlus || user.isPro || user.isAdmin || user.isProPlus);
  }
  window.haulageHubPaidTier = hubPaidTier;

  function money(n) {
    return new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(n) || 0);
  }

  function pendingOcr() {
    try {
      return typeof pendingReceiptConfirm !== "undefined" && pendingReceiptConfirm
        ? pendingReceiptConfirm.ocrResult || {}
        : {};
    } catch {
      return {};
    }
  }

  function paintCreditNoteLines(box, ocr) {
    if (!box || !ocr) return;
    const items = Array.isArray(ocr.lineItems) ? ocr.lineItems.filter((row) => row && (row.description || row.label)) : [];
    if (!items.length) return;
    let list = box.querySelector(".detected-totals");
    if (!list) {
      list = document.createElement("ul");
      list.className = "detected-totals";
      const form = box.querySelector(".scan-confirm-form");
      if (form) form.insertAdjacentElement("beforebegin", list);
      else box.appendChild(list);
    }
    const html = items
      .slice(0, 8)
      .map((row) => {
        const amount = Number(row.amount);
        const shown = Number.isFinite(amount) && amount !== 0 ? `<strong>${money(amount)}</strong>` : "";
        return `<li><span>${String(row.description || row.label || "Item")
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")}</span>${shown}</li>`;
      })
      .join("");
    if (list.innerHTML !== html) list.innerHTML = html;
  }

  function paintStationeryCategory(box, ocr) {
    if (!box || !ocr || !ocr.suggestedCategoryLabel) return;
    box.querySelectorAll(".scan-confirm-meta span").forEach((span) => {
      if (!/Category:/i.test(span.textContent || "")) return;
      const next = `<strong>Category:</strong> ${String(ocr.suggestedCategoryLabel)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")}`;
      if (span.innerHTML !== next) span.innerHTML = next;
    });
    const select = document.getElementById("scan-confirm-category");
    if (select && ocr.suggestedCategory === "office_admin") {
      const opt = [...select.options].find((row) => row.value === "office_admin");
      if (opt) opt.textContent = ocr.suggestedCategoryLabel;
    }
  }

  function dieselCheckFromCard(ocr) {
    const litresEl = document.getElementById("enh-ftc-litres") || document.getElementById("scan-confirm-litres");
    const amountEl = document.getElementById("scan-confirm-amount");
    const litres = Number((litresEl && litresEl.value) || (ocr && ocr.dieselLitres));
    const total = Math.abs(Number((amountEl && amountEl.value) || (ocr && ocr.amount)));
    const fuelType = String((ocr && ocr.fuelType) || document.getElementById("scan-confirm-fuel")?.value || "");
    const diesel = /\b(diesel|distillate)\b/i.test(fuelType) || (ocr && ocr.suggestedCategory === "fuel" && litres > 0);
    if (!diesel || !(litres > 0) || !(total > 0)) return null;
    const unitPrice = Math.round((total / litres) * 100) / 100;
    const outside = unitPrice < 1.3 || unitPrice > 3.2;
    return {
      litres,
      total,
      unitPrice,
      outside,
      warning: outside
        ? `Diesel pump price looks wrong: $${total.toFixed(2)} ÷ ${litres} L = $${unitPrice.toFixed(2)}/L. Australian diesel is usually $1.30–$3.20/L. Check the litres before saving so BAS 7D is not distorted.`
        : "",
    };
  }

  function paintDieselBandWarning(box, ocr) {
    if (!box || isSuite() || !hubPaidTier()) return;
    const check = dieselCheckFromCard(ocr);
    let banner = box.querySelector("[data-diesel-band-warn]");
    if (!check || !check.outside) {
      if (banner) banner.remove();
      return;
    }
    if (!banner) {
      banner = document.createElement("p");
      banner.className = "enh-diesel-band-warn";
      banner.setAttribute("data-diesel-band-warn", "1");
      const actions = box.querySelector(".scan-confirm-actions");
      if (actions) actions.insertAdjacentElement("beforebegin", banner);
      else box.appendChild(banner);
    }
    const html = `<strong>Check diesel litres before BAS 7D.</strong> ${check.warning}`;
    if (banner.innerHTML !== html) banner.innerHTML = html;
  }

  function enhanceApproveCard() {
    if (isSuite()) return;
    const box = document.getElementById("scan-result");
    if (!box || !box.querySelector(".scan-confirm")) return;
    const ocr = pendingOcr();
    paintCreditNoteLines(box, ocr);
    paintStationeryCategory(box, ocr);
    paintDieselBandWarning(box, ocr);
  }

  function weekLabel(start) {
    if (!start) return "";
    const endDate = new Date(`${start}T00:00:00`);
    endDate.setDate(endDate.getDate() + 6);
    const end = `${endDate.getFullYear()}-${String(endDate.getMonth() + 1).padStart(2, "0")}-${String(
      endDate.getDate()
    ).padStart(2, "0")}`;
    const fmt = (iso) => {
      const [, m, d] = String(iso).split("-");
      return `${d}/${m}`;
    };
    return `${fmt(start)} – ${fmt(end)}`;
  }

  function jumpToReceiptWeek(entry, start) {
    try {
      localStorage.setItem("haulage-ledger-week-expense", start);
      localStorage.setItem("haulage-gallery-week-expense", start);
    } catch {
      /* ignore */
    }
    const ledger = document.getElementById("ledger-week-expense");
    if (ledger) ledger.value = start;
    const gallery = document.getElementById("gallery-week-expense");
    if (gallery) gallery.value = start;
    if (typeof globalThis.renderExpenseList === "function") globalThis.renderExpenseList();
    if (typeof globalThis.renderExpenseTotals === "function") globalThis.renderExpenseTotals();
    if (typeof globalThis.renderReceiptGallery === "function") globalThis.renderReceiptGallery();
    if (entry && entry.id && typeof globalThis.highlightExpenseInList === "function") {
      globalThis.highlightExpenseInList(entry.id);
    }
  }

  function toastWithAction(message, actionLabel, onClick) {
    const el = document.getElementById("toast");
    if (!el) {
      if (typeof toast === "function") toast(message);
      return;
    }
    el.classList.add("toast-with-action");
    el.innerHTML = "";
    const text = document.createElement("span");
    text.textContent = message;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "toast-action";
    btn.textContent = actionLabel;
    btn.addEventListener("click", () => {
      onClick();
      el.classList.add("hidden");
      el.classList.remove("toast-with-action");
    });
    el.appendChild(text);
    el.appendChild(btn);
    el.classList.remove("hidden");
    clearTimeout(window.__haulageWeekToastTimer);
    window.__haulageWeekToastTimer = setTimeout(() => {
      el.classList.add("hidden");
      el.classList.remove("toast-with-action");
    }, 12000);
  }

  window.haulageOfferReceiptWeekJump = function haulageOfferReceiptWeekJump(entry, start, todayStart) {
    if (!hubPaidTier() || !entry || !start) return false;
    let chosen = null;
    try {
      chosen = localStorage.getItem("haulage-ledger-week-expense");
    } catch {
      chosen = null;
    }
    const visible = chosen || todayStart;
    if (!visible || visible === "all" || visible === start) return false;
    toastWithAction(
      `Saved to week ${weekLabel(start)}, which is outside the week you are viewing.`,
      "Jump to receipt week",
      () => jumpToReceiptWeek(entry, start)
    );
    return true;
  };

  function start() {
    enhanceApproveCard();
    const box = document.getElementById("scan-result");
    if (box && !box.dataset.hubDec24Watch) {
      box.dataset.hubDec24Watch = "1";
      new MutationObserver(() => enhanceApproveCard()).observe(box, { childList: true });
      box.addEventListener("input", (event) => {
        const id = event.target && event.target.id;
        if (id === "enh-ftc-litres" || id === "scan-confirm-litres" || id === "scan-confirm-amount") {
          paintDieselBandWarning(box, pendingOcr());
        }
      });
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
  setTimeout(start, 400);
  setTimeout(start, 1200);
})();

/* GoTaxation Hub — Pro EOFY pre-lodgement receipt audit (read-only). */
(function haulageHubEofyReceiptAudit() {
  "use strict";

  const API = `${window.location.origin}/api/haulage`;

  function isSuite() {
    return Boolean(document.body && document.body.classList.contains("gotax-suite"));
  }

  function hubPaidTier() {
    if (typeof window.haulageHubPaidTier === "function") return window.haulageHubPaidTier();
    if (isSuite()) return false;
    const ent = window.__haulageEntitlements || {};
    const user = window.__haulageUser || {};
    return Boolean(
      ent.isPro ||
        ent.isAdmin ||
        ent.isProPlus ||
        ent.canEofyAudit ||
        user.isPro ||
        user.isAdmin ||
        user.isProPlus
    );
  }

  function entitlementsReady() {
    return Boolean(window.__haulageEntitlements);
  }

  function money(n) {
    return new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(n) || 0);
  }

  function esc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function selectedFy() {
    const sel = document.getElementById("fy-select");
    return (sel && sel.value) || "";
  }

  function ensurePanel() {
    if (isSuite()) return null;
    const view = document.getElementById("view-report");
    if (!view) return null;
    let panel = document.getElementById("hub-eofy-audit");
    if (panel) return panel;
    panel = document.createElement("div");
    panel.className = "panel hub-eofy-audit";
    panel.id = "hub-eofy-audit";
    panel.innerHTML = `
      <div class="panel-header">
        <h2>Pre-Lodgement Receipt Audit</h2>
        <span class="muted" id="hub-eofy-audit-tier">Pro</span>
      </div>
      <p class="muted">Read-only check of this year’s saved expenses before 30 June and the accountant pack. Flags claims over $300 without a stored receipt, scan mismatches, possible duplicates, diesel rows that would drop BAS 7D fuel tax credit, and possible heavy-vehicle toll double-claims. The quarter-close check also matches each diesel receipt to the ATO rate table and litres × unit price. Nothing is changed until you edit a row. Toll flags are never deleted automatically.</p>
      <div class="form-actions">
        <select id="hub-eofy-audit-quarter" aria-label="BAS quarter for fuel tax credit close">
          <option value="q1">Q1 Jul–Sep</option>
          <option value="q2">Q2 Oct–Dec</option>
          <option value="q3">Q3 Jan–Mar</option>
          <option value="q4">Q4 Apr–Jun</option>
          <option value="all">Full year</option>
        </select>
        <button type="button" class="btn primary" id="hub-eofy-audit-run">Run receipt audit</button>
        <button type="button" class="btn secondary hidden" id="hub-eofy-audit-upgrade">Upgrade to Pro</button>
      </div>
      <div id="hub-eofy-audit-result" class="muted" aria-live="polite"></div>`;
    const report = document.getElementById("report-content");
    view.insertBefore(panel, report || null);
    return panel;
  }

  function paintTeaser(result) {
    const upgrade = document.getElementById("hub-eofy-audit-upgrade");
    const run = document.getElementById("hub-eofy-audit-run");
    if (run) run.classList.add("hidden");
    if (upgrade) upgrade.classList.remove("hidden");
    if (result && result.dataset.ran !== "1") {
      result.innerHTML =
        `<p>Pro unlocks the EOFY Pre-Lodgement Receipt Audit: claims over $300 missing a receipt, scan mismatches, duplicate expenses, diesel litres / road-use for BAS 7D, a Fuel Tax Credit quarter-close check, a Heavy-Vehicle Toll &amp; Road-Charge Deduplicator, and a readiness score before you export the accountant pack.</p>`;
    }
  }

  function paintPaidControls() {
    const upgrade = document.getElementById("hub-eofy-audit-upgrade");
    const run = document.getElementById("hub-eofy-audit-run");
    const result = document.getElementById("hub-eofy-audit-result");
    if (run) run.classList.remove("hidden");
    if (upgrade) upgrade.classList.add("hidden");
    if (result && result.dataset.ran !== "1" && /Pro unlocks the EOFY|Checking plan/.test(result.textContent || "")) {
      result.textContent = "";
    }
  }

  function syncPlanUi() {
    const run = document.getElementById("hub-eofy-audit-run");
    const upgrade = document.getElementById("hub-eofy-audit-upgrade");
    const result = document.getElementById("hub-eofy-audit-result");
    if (!run || !upgrade) return;
    if (!entitlementsReady()) {
      run.classList.add("hidden");
      upgrade.classList.add("hidden");
      if (result && result.dataset.ran !== "1") result.textContent = "Checking plan…";
      return;
    }
    if (hubPaidTier()) paintPaidControls();
    else paintTeaser(result);
  }

  function isFtcFlag(flag) {
    return Boolean(flag && String(flag.code || "").startsWith("ftc_"));
  }

  function currentAuditQuarterId() {
    const m = new Date().getMonth() + 1;
    if (m >= 7 && m <= 9) return "q1";
    if (m >= 10) return "q2";
    if (m <= 3) return "q3";
    return "q4";
  }

  function selectedAuditQuarter() {
    const sel = document.getElementById("hub-eofy-audit-quarter");
    return (sel && sel.value) || currentAuditQuarterId();
  }

  function paintAuditRow(row) {
    const flags = (row.flags || [])
      .map((flag) => `<li>${esc(flag.message)}</li>`)
      .join("");
    const editLabel = row.jump && row.jump.canEdit === false ? "View row" : "Edit row";
    const ftc = (row.flags || []).some(isFtcFlag);
    return `<article class="hub-eofy-audit-row is-flagged${ftc ? " is-ftc" : ""}" data-audit-expense="${esc(row.id)}">
          <header>
            <strong>${esc(row.vendor || row.description || "Expense")} · ${esc(row.date || "—")} · ${esc(money(row.amount))}</strong>
            <span>${esc(row.statusLabel)} · ${esc(String(row.score))}%</span>
          </header>
          <ul class="hub-eofy-audit-flags">${flags}</ul>
          <div class="form-actions">
            <button type="button" class="btn hub-eofy-audit-jump" data-audit-jump="${esc(row.id)}">${editLabel}</button>
          </div>
        </article>`;
  }

  function paintQuarterCloseRow(row) {
    const flags = (row.flags || [])
      .map((flag) => `<li>${esc(flag.message)}</li>`)
      .join("");
    const editLabel = row.jump && row.jump.canEdit === false ? "View row" : "Edit row";
    const litres = row.dieselLitres != null ? `${row.dieselLitres} L` : "litres missing";
    const use = row.fuelTaxCreditUse || "road-use missing";
    const unit = row.unitPrice != null ? `$${Number(row.unitPrice).toFixed(3)}/L` : "unit price not printed";
    const computed = row.computedTotal != null ? money(row.computedTotal) : "—";
    const rate = row.rate
      ? `${row.rate.centsPerLitre}c/L from ${row.rate.acquiredFrom} (${row.rate.use === "off_road" ? "off-road / auxiliary" : "on-road"})`
      : "rate not resolved";
    const credit = row.expectedCredit != null ? money(row.expectedCredit) : "—";
    const flagged = (row.flags || []).length > 0;
    return `<article class="hub-eofy-audit-row${flagged ? " is-flagged is-ftc" : ""}" data-audit-expense="${esc(row.id)}">
          <header>
            <strong>${esc(row.vendor || row.description || "Diesel")} · ${esc(row.date || "—")} · ${esc(money(row.amount))}</strong>
            <span>${flagged ? "Needs attention" : "Ready"}</span>
          </header>
          <p class="muted small">${esc(litres)} · ${esc(use)} · ${esc(unit)} · litres × unit price ${esc(computed)} · ATO ${esc(rate)} · expected 7D ${esc(credit)}</p>
          ${flagged ? `<ul class="hub-eofy-audit-flags">${flags}</ul>` : ""}
          <div class="form-actions">
            <button type="button" class="btn hub-eofy-audit-jump" data-audit-jump="${esc(row.id)}">${editLabel}</button>
          </div>
        </article>`;
  }

  function paintAudit(result, data) {
    if (!result || !data || !data.overall) return;
    const overall = data.overall;
    const ready = overall.status === "ready";
    const flagged = Array.isArray(data.flagged) ? data.flagged : [];
    const ftcCheck = data.fuelTaxCreditCheck || {};
    const ftcFlagged = Array.isArray(ftcCheck.flagged) ? ftcCheck.flagged : flagged.filter((row) => (row.flags || []).some(isFtcFlag));
    const ftcCount = Number(overall.fuelTaxCreditFlags != null ? overall.fuelTaxCreditFlags : ftcFlagged.length) || 0;
    const otherFlagged = flagged.filter((row) => !(row.flags || []).some(isFtcFlag));
    const rowsHtml = otherFlagged.map(paintAuditRow).join("");
    const ftcHtml = ftcFlagged.map(paintAuditRow).join("");
    const quarterClose = data.fuelTaxCreditQuarterClose || {};
    const quarterRows = Array.isArray(quarterClose.rows) ? quarterClose.rows : [];
    const quarterReady = Boolean(quarterClose.ready);
    const quarterHtml = quarterRows.map(paintQuarterCloseRow).join("");
    const tollDedup = data.tollDedup || {};
    const tollFlags = Array.isArray(tollDedup.flags) ? tollDedup.flags : [];
    const tollOpen = tollFlags.filter((flag) => !flag.reviewed);
    const tollHtml = tollFlags
      .map((flag) => {
        const reviewed = Boolean(flag.reviewed);
        return `<article class="hub-eofy-audit-row${reviewed ? "" : " is-flagged"}" data-toll-flag="${esc(flag.id)}">
          <header>
            <strong>${esc(flag.message)}</strong>
            <span>${reviewed ? "Reviewed" : "Needs review"}</span>
          </header>
          <p class="muted small">${esc(flag.date || "—")}${flag.amount != null ? ` · ${esc(money(flag.amount))}` : ""}${flag.gantry ? ` · ${esc(flag.gantry)}` : ""}</p>
          ${
            reviewed
              ? ""
              : `<div class="form-actions"><button type="button" class="btn secondary hub-toll-dedup-review" data-toll-review="${esc(flag.id)}">Mark reviewed</button></div>`
          }
        </article>`;
      })
      .join("");
    result.innerHTML = `
      <div class="hub-eofy-audit-score">
        <div class="hub-eofy-audit-meter">
          <span class="muted small">Readiness</span>
          <strong>${esc(String(overall.score))}%</strong>
        </div>
        <div>
          <p class="${ready ? "hub-eofy-audit-ready" : "hub-eofy-audit-review"}">${esc(overall.label)}</p>
          <p class="muted small">${esc(String(overall.expenseCount))} expense${overall.expenseCount === 1 ? "" : "s"} in FY ${esc(data.financialYear || "")}. ${esc(String(overall.flaggedCount))} to review · ${esc(String(overall.missingReceiptOver300))} over $300 without a receipt · ${esc(String(overall.mismatches))} scan mismatch${overall.mismatches === 1 ? "" : "es"} · ${esc(String(overall.duplicates))} possible duplicate${overall.duplicates === 1 ? "" : "s"} · ${esc(String(ftcCount))} fuel tax credit (BAS 7D) flag${ftcCount === 1 ? "" : "s"}.</p>
        </div>
      </div>
      <section class="hub-eofy-audit-ftc" aria-label="Fuel Tax Credit BAS 7D Check">
        <h3>Fuel Tax Credit (BAS 7D) Check</h3>
        <p class="muted small">Financial-year diesel rows. The quarter selector below only filters the quarter-close list.</p>
        <p class="${ftcCount ? "hub-eofy-audit-review" : "hub-eofy-audit-ready"}">${esc(ftcCheck.note || (ftcCount ? "Diesel rows need litres and road-use before BAS 7D." : "Diesel rows have litres and road-use for BAS 7D."))}</p>
        ${ftcCount ? `<div class="hub-eofy-audit-list">${ftcHtml}</div>` : ""}
      </section>
      <section class="hub-eofy-audit-ftc hub-eofy-audit-quarter" aria-label="Fuel Tax Credit Quarter-Close Check">
        <h3>Fuel Tax Credit Quarter-Close Check</h3>
        <p class="${quarterReady ? "hub-eofy-audit-ready" : "hub-eofy-audit-review"}">${esc(quarterClose.note || "Select a BAS quarter and run the audit to close BAS 7D.")}</p>
        <p class="muted small">${esc(quarterClose.quarterLabel || "Full financial year")} · FY ${esc(data.financialYear || "")} · ${esc(String(quarterClose.dieselRowCount || 0))} diesel receipt${Number(quarterClose.dieselRowCount) === 1 ? "" : "s"} · estimated 7D ${esc(money(quarterClose.estimatedCredit || 0))} from ${esc(String(quarterClose.estimatedLitres || 0))} L. Accuracy first — this is not a lodged claim.</p>
        ${quarterRows.length ? `<div class="hub-eofy-audit-list">${quarterHtml}</div>` : ""}
      </section>
      <section class="hub-eofy-audit-ftc hub-eofy-audit-toll" aria-label="Heavy-Vehicle Toll and Road-Charge Deduplicator">
        <h3>Heavy-Vehicle Toll &amp; Road-Charge Deduplicator</h3>
        <p class="${tollOpen.length ? "hub-eofy-audit-review" : "hub-eofy-audit-ready"}">${esc(tollDedup.note || "Run the audit to cross-check toll statements against standalone receipts.")}</p>
        <p class="muted small">${esc(String(tollDedup.statementCount || 0))} statement${Number(tollDedup.statementCount) === 1 ? "" : "s"} · ${esc(String(tollDedup.tripCount || 0))} parsed trip${Number(tollDedup.tripCount) === 1 ? "" : "s"} · ${esc(String(tollDedup.standaloneCount || 0))} standalone toll receipt${Number(tollDedup.standaloneCount) === 1 ? "" : "s"}. Accuracy first — flags are never deleted automatically.</p>
        ${tollFlags.length ? `<div class="hub-eofy-audit-list">${tollHtml}</div>` : ""}
      </section>
      ${
        otherFlagged.length
          ? `<section class="hub-eofy-audit-other" aria-label="Other financial-year receipt flags"><h3>Other financial-year receipt flags</h3><div class="hub-eofy-audit-list">${rowsHtml}</div></section>`
          : flagged.length
            ? ""
            : `<p class="hub-eofy-audit-ready">No receipt, mismatch, duplicate or BAS 7D flags on the saved FY ledger. You can export the accountant pack.</p>`
      }`;
  }

  async function jumpToExpense(id) {
    if (!id) return;
    try {
      localStorage.setItem("haulage-ledger-week-expense", "all");
    } catch {
      /* ignore */
    }
    if (typeof window.setView === "function") window.setView("expenses");
    else if (typeof setView === "function") setView("expenses");
    for (let i = 0; i < 24; i += 1) {
      const btn = document.querySelector(`[data-edit-expense="${CSS.escape(id)}"]`);
      if (btn) {
        btn.click();
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    if (window.toast) window.toast("Open Expenses and tap Edit on the flagged row.");
  }

  async function markTollFlagReviewed(flagId) {
    if (!flagId) return;
    try {
      const res = await fetch(`${API}/toll-dedup/review`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ flagId, financialYear: selectedFy() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not mark that toll flag as reviewed.");
      const result = document.getElementById("hub-eofy-audit-result");
      if (result && result.dataset.ran === "1") await runAudit();
    } catch (err) {
      if (window.toast) window.toast(err.message || "Could not mark that toll flag as reviewed.");
    }
  }

  async function runAudit() {
    const result = document.getElementById("hub-eofy-audit-result");
    if (!result) return;
    if (!hubPaidTier()) {
      paintTeaser(result);
      return;
    }
    result.textContent = "Checking saved FY receipts…";
    const fy = selectedFy();
    const quarter = selectedAuditQuarter();
    const params = new URLSearchParams();
    if (fy) params.set("financialYear", fy);
    if (quarter) params.set("quarter", quarter);
    const qs = params.toString() ? `?${params.toString()}` : "";
    try {
      const res = await fetch(`${API}/eofy-audit${qs}`, { credentials: "same-origin" });
      const data = await res.json().catch(() => ({}));
      if (res.status === 402) {
        paintTeaser(result);
        if (window.toast) window.toast(data.error || "Upgrade to Pro to run the receipt audit.");
        return;
      }
      if (!res.ok) throw new Error(data.error || "Could not run the receipt audit.");
      result.dataset.ran = "1";
      paintAudit(result, data);
    } catch (err) {
      result.textContent = err.message || "Could not run the receipt audit.";
    }
  }

  function wire() {
    if (isSuite()) return;
    const panel = ensurePanel();
    if (!panel) return;
    if (!panel.dataset.wired) {
      panel.dataset.wired = "1";
      const run = document.getElementById("hub-eofy-audit-run");
      const upgrade = document.getElementById("hub-eofy-audit-upgrade");
      const quarterSel = document.getElementById("hub-eofy-audit-quarter");
      if (quarterSel && !quarterSel.dataset.defaulted) {
        quarterSel.dataset.defaulted = "1";
        quarterSel.value = currentAuditQuarterId();
      }
      if (run) run.addEventListener("click", () => runAudit());
      if (quarterSel) {
        quarterSel.addEventListener("change", () => {
          const result = document.getElementById("hub-eofy-audit-result");
          if (result && result.dataset.ran === "1") runAudit();
        });
      }
      if (upgrade) {
        upgrade.addEventListener("click", () => {
          const billing = document.getElementById("billing-upgrade");
          if (typeof window.setView === "function") window.setView("profile");
          if (billing) billing.click();
        });
      }
      panel.addEventListener("click", (event) => {
        const reviewBtn = event.target.closest("[data-toll-review]");
        if (reviewBtn) {
          event.preventDefault();
          void markTollFlagReviewed(reviewBtn.getAttribute("data-toll-review"));
          return;
        }
        const btn = event.target.closest("[data-audit-jump]");
        if (!btn) return;
        event.preventDefault();
        jumpToExpense(btn.getAttribute("data-audit-jump"));
      });
    }
    syncPlanUi();
  }

  function start() {
    if (isSuite()) return;
    wire();
    const view = document.getElementById("view-report");
    if (view && !view.dataset.hubEofyAuditWatch) {
      view.dataset.hubEofyAuditWatch = "1";
      new MutationObserver(() => {
        if (view.classList.contains("active")) wire();
      }).observe(view, { attributes: true, attributeFilter: ["class"] });
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
  setTimeout(start, 500);
  setTimeout(start, 1400);
  setTimeout(start, 2800);
  let planTries = 0;
  const planTimer = setInterval(() => {
    planTries += 1;
    start();
    if (entitlementsReady() || planTries >= 24) {
      clearInterval(planTimer);
    }
  }, 250);
})();

/* GoTaxation Hub — 30 Dec audit: approve-card category sync, BAS refresh, rescan coach. */
(function haulageHubDec30Audit() {
  "use strict";

  function isSuite() {
    return Boolean(document.body && document.body.classList.contains("gotax-suite"));
  }

  function paid() {
    return typeof window.haulageHubPaidTier === "function" && window.haulageHubPaidTier();
  }

  function pending() {
    try {
      return typeof pendingReceiptConfirm !== "undefined" ? pendingReceiptConfirm : null;
    } catch {
      return null;
    }
  }

  function categoryText(id) {
    if (!id) return "";
    if (typeof globalThis.categoryLabel === "function") return globalThis.categoryLabel(id);
    return String(id).replace(/_/g, " ");
  }

  function syncApproveSummary() {
    if (isSuite()) return;
    const box = document.getElementById("scan-result");
    if (!box) return;
    const select = document.getElementById("scan-confirm-category");
    const chosen = (select && select.value) || "";
    if (!chosen) return;
    const meta = box.querySelector(".scan-confirm-meta");
    if (!meta) return;
    const spans = [...meta.querySelectorAll("span")];
    const catSpan = spans.find((el) => /category:/i.test(el.textContent || ""));
    const label = String(categoryText(chosen) || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;");
    const next = `<strong>Category:</strong> ${label}`;
    if (catSpan) {
      if (catSpan.innerHTML !== next) catSpan.innerHTML = next;
    } else {
      meta.insertAdjacentHTML("beforeend", `<span>${next}</span>`);
    }
    const pendingCard = pending();
    if (pendingCard && pendingCard.ocrResult) pendingCard.ocrResult.suggestedCategory = chosen;
  }

  function coachNeeded(ocr) {
    if (!ocr) return false;
    if (ocr.reshoot || ocr.lowConfidence || ocr.approveBlocked) return true;
    if (String(ocr.confidence || "").toLowerCase() === "low") return true;
    if (ocr.ocrSource === "unreadable" || ocr.ocrSource === "fallback") return true;
    const amount = Number(ocr.amount);
    return !Number.isFinite(amount) || amount === 0;
  }

  function tipsFor(ocr) {
    const blob = `${ocr.notes || ""} ${ocr.ocrError || ""} ${ocr.rawText || ""}`.toLowerCase();
    const tips = [];
    if (/dark|shadow|dim/.test(blob)) tips.push("Too dark — move into brighter, even light.");
    if (/glare|flash|reflect/.test(blob)) tips.push("Glare on the slip — tilt it and leave the flash off.");
    if (/blur|soft|focus/.test(blob)) tips.push("Blurry — hold still and fill the amber frame.");
    if (/fad|thermal|blank/.test(blob)) tips.push("Faded thermal paper — dark background, no flash.");
    const amount = Number(ocr.amount);
    if (!Number.isFinite(amount) || amount === 0 || ocr.amountNeedsCheck) {
      tips.push("Total or GST looks cropped — capture just that area as a second photo.");
    }
    if (ocr.dateNeedsInput || ocr.dateUnsure) tips.push("Include the top of the slip so the date can be read.");
    if (!tips.length) tips.push("Retake in even light with the whole receipt in the frame.");
    return tips;
  }

  function paintCoach() {
    if (isSuite()) return;
    const box = document.getElementById("scan-result");
    if (!box || !box.querySelector(".scan-confirm")) return;
    const card = pending();
    const ocr = (card && card.ocrResult) || {};
    const existing = box.querySelector("[data-rescan-coach]");
    if (!coachNeeded(ocr)) {
      if (existing) existing.remove();
      return;
    }
    if (existing) return;
    const panel = document.createElement("div");
    panel.className = "enh-section hub-rescan-coach";
    panel.setAttribute("data-rescan-coach", "1");
    if (!paid()) {
      panel.innerHTML = `<h4>Photo is hard to read</h4><p>This photo is hard to read. Retake in good light, or upgrade to Pro for a guided rescan.</p>`;
    } else {
      const tips = tipsFor(ocr).map((tip) => `<li>${tip}</li>`).join("");
      panel.innerHTML = `<h4>Faded-receipt rescan coach</h4>
        <p class="muted">Accuracy first — Approve stays off until you confirm the figures. The original photo stays as substantiation.</p>
        <ul>${tips}</ul>
        <div class="scan-confirm-actions">
          <button type="button" class="btn secondary" data-coach-retake>Retake photo (1080p)</button>
          <button type="button" class="btn secondary" data-coach-crop>Capture total / GST area</button>
        </div>
        <input type="file" accept="image/*" capture="environment" hidden data-coach-crop-file />`;
    }
    const actions = box.querySelector(".scan-confirm-actions");
    if (actions) actions.insertAdjacentElement("beforebegin", panel);
    else box.appendChild(panel);
  }

  async function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("Could not read the crop."));
      reader.readAsDataURL(file);
    });
  }

  async function mergeCrop(file) {
    const card = pending();
    const receiptId = card && (card.receiptId || (card.receipt && card.receipt.id));
    if (!receiptId || !file) return;
    const dataUrl = await fileToDataUrl(file);
    const res = await fetch(`${window.location.origin}/api/haulage/receipts/${encodeURIComponent(receiptId)}/coach-crop`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ imageBase64: dataUrl, mimeType: file.type || "image/jpeg", filename: file.name || "crop.jpg" }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Could not merge the crop.");
    if (card && data.ocrResult) card.ocrResult = data.ocrResult;
    const amount = document.getElementById("scan-confirm-amount");
    if (amount && data.ocrResult && data.ocrResult.amount != null) amount.value = data.ocrResult.amount;
    const gst = document.getElementById("scan-confirm-gst");
    if (gst && data.ocrResult && data.ocrResult.gstAmount != null) gst.value = data.ocrResult.gstAmount;
    if (typeof toast === "function") toast("Crop merged into this pending receipt. Original photo kept.");
    const coach = document.querySelector("[data-rescan-coach]");
    if (coach) coach.remove();
    paintCoach();
  }

  function refreshBasIfOpen() {
    if (isSuite()) return;
    const shown = document.getElementById("bas-pack-result");
    const load = document.getElementById("bas-pack-load");
    if (shown && shown.querySelector(".bas-worksheet") && load) load.click();
  }

  function start() {
    if (isSuite()) return;
    document.addEventListener(
      "change",
      (event) => {
        if (event.target && event.target.id === "scan-confirm-category") syncApproveSummary();
        if (event.target && event.target.matches && event.target.matches("[data-coach-crop-file]")) {
          const file = event.target.files && event.target.files[0];
          if (file) void mergeCrop(file).catch((err) => toast && toast(err.message));
        }
      },
      true
    );
    document.addEventListener(
      "click",
      (event) => {
        const retake = event.target && event.target.closest && event.target.closest("[data-coach-retake]");
        if (retake) {
          event.preventDefault();
          document.getElementById("pick-receipt-camera")?.click();
        }
        const crop = event.target && event.target.closest && event.target.closest("[data-coach-crop]");
        if (crop) {
          event.preventDefault();
          const input = document.querySelector("[data-coach-crop-file]");
          if (input) input.click();
        }
      },
      true
    );
    const box = document.getElementById("scan-result");
    if (box && !box.dataset.hubDec30Watch) {
      box.dataset.hubDec30Watch = "1";
      new MutationObserver(() => {
        paintCoach();
        syncApproveSummary();
      }).observe(box, { childList: true, subtree: true });
    }
    const origRefresh = window.refreshAll;
    if (typeof origRefresh === "function" && !origRefresh.__hubDec30Bas) {
      async function wrapped() {
        const result = await origRefresh.apply(this, arguments);
        refreshBasIfOpen();
        return result;
      }
      wrapped.__hubDec30Bas = true;
      window.refreshAll = wrapped;
    }
    paintCoach();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
  setTimeout(start, 600);
})();

/* GoTaxation Hub — Pro Fuel Docket Rebuilder for faded diesel receipts. */
(function haulageHubFuelDocketRebuilder() {
  "use strict";

  function isSuite() {
    return Boolean(document.body && document.body.classList.contains("gotax-suite"));
  }

  function paid() {
    return typeof window.haulageHubPaidTier === "function" && window.haulageHubPaidTier();
  }

  function pending() {
    try {
      return typeof pendingReceiptConfirm !== "undefined" ? pendingReceiptConfirm : null;
    } catch {
      return null;
    }
  }

  function looksLikeFuel(ocr) {
    if (!ocr) return false;
    if (ocr.fuelDocketRebuilt) return false;
    const fuelish =
      ocr.suggestedCategory === "fuel" ||
      /\b(diesel|distillate)\b/i.test(String(ocr.fuelType || ocr.description || ocr.vendor || ""));
    const unread =
      ocr.reshoot ||
      String(ocr.confidence || "").toLowerCase() === "low" ||
      ocr.ocrSource === "unreadable" ||
      ocr.ocrSource === "fallback" ||
      !(Number(ocr.amount) > 0);
    if (fuelish && (unread || !(Number(ocr.dieselLitres) > 0))) return true;
    if (ocr.suggestedCategory === "meals") return false;
    return Boolean(ocr.reshoot || ocr.ocrSource === "unreadable");
  }

  function fieldValue(id) {
    const el = document.getElementById(id);
    return el ? String(el.value || "").trim() : "";
  }

  function paintRebuilder() {
    if (isSuite()) return;
    const box = document.getElementById("scan-result");
    if (!box || !box.querySelector(".scan-confirm")) return;
    const card = pending();
    const ocr = (card && card.ocrResult) || {};
    if (!looksLikeFuel(ocr)) {
      const existing = box.querySelector("[data-fuel-docket]");
      if (existing) existing.remove();
      return;
    }
    if (box.querySelector("[data-fuel-docket]")) return;
    const panel = document.createElement("div");
    panel.className = "enh-section hub-fuel-docket";
    panel.setAttribute("data-fuel-docket", "1");
    if (!paid()) {
      panel.innerHTML = `<h4>Fuel Docket Rebuilder</h4><p>This fuel receipt is hard to read. Upgrade to Pro to rebuild servo, date, litres, road use, total and GST so BAS 7D still has substantiation.</p>`;
    } else {
      panel.innerHTML = `<h4>Fuel Docket Rebuilder</h4>
        <p class="muted">Accuracy first. Type the figures from the docket. The original photo stays as substantiation. Approve stays a separate step.</p>
        <div class="form-grid scan-confirm-form">
          <label>Servo / supplier<input type="text" id="hub-fuel-servo" value="${String(ocr.vendor || "").replace(/"/g, "&quot;")}" /></label>
          <label>Date<input type="date" id="hub-fuel-date" value="${ocr.date || ""}" /></label>
          <label>Litres<input type="number" id="hub-fuel-litres" min="0" step="0.01" value="${ocr.dieselLitres || ""}" /></label>
          <label>Total ($)<input type="number" id="hub-fuel-total" min="0" step="0.01" value="${ocr.amount || ""}" /></label>
          <label>GST ($)<input type="number" id="hub-fuel-gst" min="0" step="0.01" value="${ocr.gstAmount ?? ocr.gst ?? ""}" /></label>
          <label class="checkbox"><input type="radio" name="hub-fuel-use" value="on_road" checked /> On public roads</label>
          <label class="checkbox"><input type="radio" name="hub-fuel-use" value="off_road" /> Off-road or auxiliary</label>
        </div>
        <p class="muted" data-fuel-docket-error></p>
        <button type="button" class="btn secondary" data-fuel-docket-apply>Use rebuilt docket figures</button>`;
    }
    const actions = box.querySelector(".scan-confirm-actions");
    if (actions) actions.insertAdjacentElement("beforebegin", panel);
    else box.appendChild(panel);
  }

  async function applyRebuilt() {
    const card = pending();
    const receiptId = card && (card.receiptId || (card.receipt && card.receipt.id));
    const errorEl = document.querySelector("[data-fuel-docket-error]");
    const useEl = document.querySelector('input[name="hub-fuel-use"]:checked');
    const body = {
      servo: fieldValue("hub-fuel-servo"),
      date: fieldValue("hub-fuel-date"),
      litres: fieldValue("hub-fuel-litres"),
      total: fieldValue("hub-fuel-total"),
      gst: fieldValue("hub-fuel-gst"),
      use: (useEl && useEl.value) || "",
      fuelType: "diesel",
    };
    if (!receiptId) return;
    const res = await fetch(`${window.location.origin}/api/haulage/receipts/${encodeURIComponent(receiptId)}/fuel-docket`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const message = data.error || "Check the rebuilt figures.";
      if (errorEl) errorEl.textContent = message;
      if (typeof toast === "function") toast(message);
      return;
    }
    if (card && data.ocrResult) card.ocrResult = data.ocrResult;
    const set = (id, value) => {
      const el = document.getElementById(id);
      if (el && value != null && value !== "") el.value = value;
    };
    set("scan-confirm-amount", data.ocrResult && data.ocrResult.amount);
    set("scan-confirm-gst", data.ocrResult && data.ocrResult.gstAmount);
    set("scan-confirm-litres", data.ocrResult && data.ocrResult.dieselLitres);
    set("enh-ftc-litres", data.ocrResult && data.ocrResult.dieselLitres);
    set("scan-confirm-fuel", "diesel");
    set("scan-confirm-date", data.ocrResult && data.ocrResult.date);
    set("scan-confirm-vendor", data.ocrResult && data.ocrResult.vendor);
    const cat = document.getElementById("scan-confirm-category");
    if (cat) cat.value = "fuel";
    if (typeof window.haulageAskFuelTaxCredit === "function") {
      window.haulageAskFuelTaxCredit(document.getElementById("scan-result"));
    }
    if (typeof toast === "function") toast("Rebuilt figures filled in. Check them, then approve.");
  }

  function start() {
    if (isSuite()) return;
    document.addEventListener(
      "click",
      (event) => {
        const btn = event.target && event.target.closest && event.target.closest("[data-fuel-docket-apply]");
        if (!btn) return;
        event.preventDefault();
        void applyRebuilt();
      },
      true
    );
    const box = document.getElementById("scan-result");
    if (box && !box.dataset.hubFuelDocketWatch) {
      box.dataset.hubFuelDocketWatch = "1";
      new MutationObserver(() => paintRebuilder()).observe(box, { childList: true, subtree: true });
    }
    paintRebuilder();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
  setTimeout(start, 700);
})();

/* GoTaxation Hub — 1 Jan 2027 audit: delete confirm, line-item GST labels, BAS quarter starter. */
(function haulageHubJan1Audit() {
  "use strict";

  function isSuite() {
    return Boolean(document.body && document.body.classList.contains("gotax-suite"));
  }

  function money(n) {
    return new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(n) || 0);
  }

  function pendingOcr() {
    try {
      return typeof pendingReceiptConfirm !== "undefined" && pendingReceiptConfirm
        ? pendingReceiptConfirm.ocrResult || {}
        : {};
    } catch {
      return {};
    }
  }

  function paintLineBasis() {
    if (isSuite()) return;
    const box = document.getElementById("scan-result");
    if (!box) return;
    const ocr = pendingOcr();
    const items = Array.isArray(ocr.lineItems) ? ocr.lineItems : [];
    const list = box.querySelector(".detected-totals");
    if (!list || !items.length) return;
    const rows = [...list.querySelectorAll("li")];
    rows.forEach((li, index) => {
      const item = items[index];
      if (!item) return;
      const basis = item.gstBasis === "ex" ? "ex-GST" : item.gstBasis === "inc" ? "inc-GST" : "";
      if (!basis) return;
      let tag = li.querySelector("[data-gst-basis]");
      if (!tag) {
        tag = document.createElement("span");
        tag.className = "muted small";
        tag.setAttribute("data-gst-basis", "1");
        const amount = li.querySelector("strong");
        if (amount) amount.insertAdjacentElement("afterend", tag);
        else li.appendChild(tag);
      }
      const next = ` ${basis}`;
      if (tag.textContent !== next) tag.textContent = next;
    });
    let note = box.querySelector("[data-line-basis-note]");
    const label = ocr.lineItemsBasisLabel || "";
    if (!label) {
      if (note) note.remove();
      return;
    }
    if (!note) {
      note = document.createElement("p");
      note.className = "muted small";
      note.setAttribute("data-line-basis-note", "1");
      list.insertAdjacentElement("afterend", note);
    }
    if (note.textContent !== label) note.textContent = label;
  }

  function confirmLedgerDelete(event) {
    if (isSuite()) return;
    const btn = event.target && event.target.closest && event.target.closest("[data-del-expense], [data-del-income]");
    if (!btn) return;
    if (btn.dataset.hubDeleteArmed === "1") {
      btn.dataset.hubDeleteArmed = "";
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    const kind = btn.hasAttribute("data-del-income") ? "income" : "expense";
    const ok = window.confirm(
      `Delete this ${kind} entry?\n\nThe row will leave the ledger. If a photo stays in the gallery, you can restore the row from there.`
    );
    if (!ok) return;
    btn.dataset.hubDeleteArmed = "1";
    btn.click();
    setTimeout(() => {
      try {
        if (typeof renderExpenseList === "function") renderExpenseList();
        if (typeof window.renderExpenseTotals === "function") window.renderExpenseTotals();
        if (typeof renderIncomeList === "function") renderIncomeList();
      } catch {
        /* the live refresh still runs */
      }
      if (typeof window.refreshAll === "function") {
        window.__haulageForceLiveRefresh = true;
        void window.refreshAll();
      }
      if (typeof window.haulageRefreshAlerts === "function") void window.haulageRefreshAlerts();
    }, 50);
  }

  function starterHost() {
    return document.getElementById("view-report") || document.getElementById("view-dashboard");
  }

  async function paintBasStarter() {
    if (isSuite()) return;
    const host = starterHost();
    if (!host) return;
    let card = document.getElementById("hub-bas-quarter-starter");
    if (!card) {
      card = document.createElement("section");
      card.id = "hub-bas-quarter-starter";
      card.className = "panel hub-bas-quarter-starter";
      host.insertBefore(card, host.firstChild);
    }
    try {
      const res = await fetch(`${window.location.origin}/api/haulage/bas-quarter-starter`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      const data = await res.json();
      if (!data || data.error) {
        card.innerHTML = "";
        return;
      }
      if (data.locked) {
        card.innerHTML = `<h3>BAS ${data.quarterLabel || "quarter"} starter</h3>
          <p>Pro unlocks last quarter’s BAS summary, lodge-by reminders, and a carry-forward checklist for pending scans.</p>
          <p class="muted">${data.previous && data.previous.lodgeByLabel ? `Last quarter lodge-by ${data.previous.lodgeByLabel}.` : ""}</p>
          <button type="button" class="btn primary" data-hub-bas-upgrade>Upgrade to Pro</button>`;
        card.querySelector("[data-hub-bas-upgrade]")?.addEventListener("click", () => {
          const nav = document.querySelector('.nav-btn[data-view="profile"]');
          if (nav) nav.click();
        });
        return;
      }
      const prev = data.previous || {};
      const boxes = Array.isArray(prev.boxes) ? prev.boxes : [];
      const boxHtml = boxes
        .filter((row) => ["G1", "1A", "G11", "1B", "9", "7D"].includes(String(row.atoBox || row.id)))
        .map((row) => `<li><strong>${row.atoBox || row.id}</strong> ${money(row.amount)}</li>`)
        .join("");
      const unresolved = data.unresolved || {};
      const reminder = data.reminder && data.reminder.message ? `<p class="enh-alert enh-alert-warning">${data.reminder.message}</p>` : "";
      card.innerHTML = `<h3>BAS ${data.quarterLabel || ""} starter</h3>
        ${reminder}
        <p>Last quarter (${prev.label || prev.quarter || "—"}) lodge-by <strong>${prev.lodgeByLabel || prev.lodgeBy || "—"}</strong>.</p>
        <p>These figures are last quarter’s BAS, not ${data.quarterLabel || "this quarter"}. Do not copy them into the ${data.quarterLabel || "current"} worksheet.</p>
        <ul>${boxHtml || "<li>No BAS boxes recorded for last quarter.</li>"}</ul>
        <p>${Number(unresolved.pendingCount) || 0} pending scan${Number(unresolved.pendingCount) === 1 ? "" : "s"} and ${Number(unresolved.unlinkedCount) || 0} unlinked photo${Number(unresolved.unlinkedCount) === 1 ? "" : "s"} carried forward.</p>
        <ol>${(data.checklist || []).map((item) => `<li>${String(item).replace(/</g, "&lt;")}</li>`).join("")}</ol>
        <p class="muted">${data.note || ""}</p>`;
    } catch {
      card.innerHTML = `<h3>BAS quarter starter</h3><p class="muted">Could not load the quarter starter just now.</p>`;
    }
  }

  function start() {
    if (isSuite()) return;
    if (!document.body.dataset.hubJan1Audit) {
      document.body.dataset.hubJan1Audit = "1";
      document.addEventListener("click", confirmLedgerDelete, true);
      const scan = document.getElementById("scan-result");
      if (scan) new MutationObserver(() => paintLineBasis()).observe(scan, { childList: true, subtree: true });
    }
    paintLineBasis();
    void paintBasStarter();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
  setTimeout(start, 800);
})();


