const path = require("path");
const express = require("express");
const multer = require("multer");

const {
  getCurrentFinancialYear,
  getFinancialYearForDate,
  getCategoryMeta,
} = require("./lib/ato-standards");
const {
  ensureMealsRegistered,
  listMenuCategories,
  listMenuCategoryGroups,
  listSpecialClaimCategories,
  normalizeExpenseCategoryId,
  CAR_CLAIM_CATEGORY_IDS,
} = require("./lib/expense-menu");
const { listMenuIncomeTypes, normalizeIncomeTypeId } = require("./lib/income-menu");
const { toIsoAusDate, resolveDocumentDate, repairInvoiceDayAgainstDueDate } = require("./lib/aus-date");
const { auLocalIsoDate } = require("./lib/au-local-date");
const { canonicalCategoryId, officialCategoryLabel } = require("./lib/official-categories");
const {
  isFuelPurchaseText,
  applyScanQualityCompliance,
  applyFuelPriceGuardrail,
  applyGstTotalSanity,
  negateMoney,
  resolveConfirmDate,
  stampMissingDate,
  settleUnreadScan,
  applyApproveGate,
  applyNotGstRegistered,
  applyLineItemTotalCheck,
  RESHOOT_NOTE,
} = require("./lib/scan-quality");
const { stampSuggestedAtoCategory } = require("./lib/suggested-ato-category");
const { applyFuelLineItems, polishLineItems, polishBreakdown } = require("./lib/fuel-line-items");
const { applyHubCreditNoteLines } = require("./lib/hub-credit-note-lines");
const { polishHubExpenseScan } = require("./lib/hub-scan-polish");
const { stripCreditTotalWording } = require("./lib/hub-scan-lines");
const { daysElapsedInFinancialYear } = require("./lib/hub-fy-days");
const { medicareLevyForYear } = require("./lib/historical-rates");
const { buildHubBasQuarterStarter } = require("./lib/hub-bas-quarter-starter");
const { validateFuelDocket } = require("./lib/hub-fuel-docket");
const { applyHubStationeryScanLabel } = require("./lib/hub-stationery-category");
const { applyDieselPumpBand } = require("./lib/diesel-pump-band");
const { buildHubEofyAudit } = require("./lib/hub-eofy-audit");
const { buildHubTollDedup, markTollDedupReviewed } = require("./lib/hub-toll-dedup");
const { hubCompression, applyHubStaticCacheHeaders, applyKeepAlive } = require("./lib/hub-http");
const { mergeCropIntoOcr } = require("./lib/hub-rescan-coach");
const { guessPrintedExtras } = require("./lib/local-receipt-ocr");
const { cleanPartyName, isWeakVendor, looksLikeDocumentHeading, isGarbageVendorName } = require("./lib/ocr-keywords");
const { bakeExifOrientation } = require("./lib/scan-orient");
const { refineExpenseDetectedTotals } = require("./lib/expense-total");
const {
  refineIncomeDetectedTotals,
  applyIncomePrimaryToOcr,
} = require("./lib/income-total");
const { enrichOcrFromVendors, rememberVendor } = require("./lib/vendor-enrichment");
const { applyTaxInvoiceToOcr, incomeTypeForInvoice, gstAmountFromText, documentIsGstRegistered, reconcileFullyTaxableGst } = require("./lib/income-invoice");
const { applyDescription, savedExpenseFromScan } = require("./lib/scan-description");
const { stampFyWarning, assessDocumentFy } = require("./lib/fy-date-guard");
const { creditFromStoredInputs, extractDieselLitres, fuelFieldsFromConfirm, stampFuelCreditOnEntry } = require("./lib/fuel-tax-credit");
const { buildHubGstTracker } = require("./lib/hub-gst-tracker");
const { applyHubBusinessIncomeGst } = require("./lib/hub-income-gst");
const { applyExpensePresets, applyOcrCategoryPreset } = require("./lib/user-presets");
const { applyAbnEntityPairing } = require("./lib/abn-entity");
const { updateExpense, updateIncome } = require("./lib/ledger-edit");
const { stampLineGst, gstFromConfirm } = require("./lib/line-gst");
const { alignLedgerSummary } = require("./lib/ledger-figures");
const { attachReceiptToEntry } = require("./lib/attach-receipt");
const {
  withActiveLedger,
  softDeleteEntry,
  restoreEntry,
  reconcileEntries,
  unreconcileEntries,
  assertEditable,
  isDeleted,
  findEntry,
} = require("./lib/ledger-lifecycle");
const { isAwaitingConfirm, isMissingLinkedLedger } = require("./lib/unconfirmed-receipts");
const {
  listLicenceClasses,
  getLicenceClassForSalary,
  normalizeLicenceClassId,
} = require("./lib/licence-class");
const { searchTransportEmployers } = require("./lib/transport-employers");
const {
  listDriverRoleDefaults,
  getDriverRoleDefaults,
  presentDriverTypes,
} = require("./lib/driver-role-defaults");
const recordsHistory = require("./lib/records-history");
const adminAssist = require("./lib/admin-assist");
const { moveEntries } = require("./lib/ledger-move");
const storage = require("./lib/storage");
const receiptFiles = require("./lib/receipt-files");
receiptFiles.installPersistentReceiptStore(storage);
const auth = require("./lib/auth");
const { calcExpenseDeduction, summariseYear, buildAccountantReport } = require("./lib/tax-calculator");
const { decorateAccountantReport } = require("./lib/report-branding");
const { attachLodgementBrief } = require("./lib/accountant-brief");

ensureMealsRegistered();
const { buildForecast } = require("./lib/forecast");
const { profilePace } = require("./lib/profile-pace");
const {
  mapExpenseSchedule,
  applyAtoReturnLabels,
  rollupAtoReturn,
  stampReport,
  entityFromProfile,
} = require("./lib/ato-return-labels");
const {
  extractTravelAllowance,
  applyTravelAllowanceToEntry,
} = require("./lib/travel-allowance-extract");
const { summariseOvernightDays } = require("./lib/overnight-days");
const { backfillOvernightDays } = require("./lib/overnight-days-backfill");
const { backfillIncomeDescriptions } = require("./lib/income-description-backfill");
const {
  extractReceiptData,
  mergeDetectedTotals,
  normalizeOcrResult,
  forceIncomeResult,
} = require("./lib/receipt-ocr");
const { analyzeScan } = require("./lib/document-breakdown");
const { extractPdfText } = require("./lib/pdf-text");
const {
  ocrPdfViaRaster,
  pdfResultNeedsOcr,
  shouldRasterPdf,
  mergeRasterIntoOcr,
} = require("./lib/pdf-ocr");
const pdfThumbnail = require("./lib/pdf-thumbnail");
const receiptImageServe = require("./lib/receipt-image-serve");
const { slimOcrResultForList, presentScanConfirmJson } = require("./lib/scan-ocr-present");
const { lookupAbn, applyAbrToOcr } = require("./lib/abr-lookup");
const { jpegFromHeic, isHeic, probeHeicConverter } = require("./lib/heic-image");
const { limitScanBuffer } = require("./lib/receipt-image-prep");
const { runWithReceiptType } = require("./lib/scan-receipt-type");
const { recordScan, scanStats } = require("./lib/scan-telemetry");
const { warmLocalOcrWorker } = require("./lib/tesseract-cache");
const {
  applyHistoricalRates,
  centsPerKmForYear,
} = require("./lib/historical-rates");
const { writeJsonAtomic } = require("./lib/atomic-write");
const { createAuthSupportRateLimiters } = require("./lib/rate-limit");
const { buildReportPdf, eofyPdfBasename } = require("./lib/report-pdf");
const { buildAccountantPack } = require("./lib/accountant-pack");
const { buildAccountantPackPdf } = require("./lib/accountant-pack-pdf");
const {
  buildDocumentFilename,
  labelAmountFromScan,
  labelAmountFromConfirm,
} = require("./lib/document-label");
const { findDuplicateMatches } = require("./lib/duplicate-receipt");
const { refreshInvoiceDatesFromScans } = require("./lib/receipt-date-refresh");
const { repairVendorsFromScans } = require("./lib/vendor-repair");
const { normalizeScanUpload, isPdfIsolateStub } = require("./lib/scan-upload");
const {
  extractTaxWithheld,
  attachIncomeTaxWithheld,
  payslipTaxVisualFromRecords,
} = require("./lib/income-tax-withheld");
const {
  sanitizeIncomeFields,
  buildIncomeDescription,
  stripChequeTokens,
} = require("./lib/income-labels");
const support = require("./lib/support");
const supportChat = require("./lib/support-chat");
const dataDir = require("./lib/data-dir");
const backup = require("./lib/backup");
const mail = require("./lib/mail");
const entitlements = require("./lib/entitlements");
const billingStripe = require("./lib/billing-stripe");
const billingApple = require("./lib/billing-apple");
const billingGoogle = require("./lib/billing-google");
const billingProviders = require("./lib/billing-providers");
const iapProducts = require("./lib/iap-products");
const pushDevices = require("./lib/push-devices");
const accountDelete = require("./lib/account-delete");
const reviewerDemo = require("./lib/reviewer-demo");
const { HAULAGE_PR_NUMBER, formatVersionLabel } = require("./lib/version");
const patchNotes = require("./lib/patch-notes");
const { corsMiddleware, sessionCookieFlags } = require("./lib/cors");
const {
  wwwToApexRedirect: suiteWwwToApexRedirect,
  isSuiteOfficialHost,
  hostFromRequest: publicHostFromRequest,
  officialPageUrl: suiteOfficialPageUrl,
} = require("./lib/suite-public-origin");
const { renderPatchNotesPage } = require("./lib/suite-patch-notes-page");
const {
  wwwToApexRedirect: driverHubWwwToApexRedirect,
  nativeAppToHaulageRedirect,
  isDriverHubOfficialHost,
} = require("./lib/driverhub-public-origin");
const {
  wwwToApexRedirect: taxationHubWwwToApexRedirect,
  isTaxationHubOfficialHost,
  isTaxationHubApexHost,
  TAXHUB_SHOT_FILES,
  sitemapXml: taxationHubSitemapXml,
  robotsTxt: taxationHubRobotsTxt,
} = require("./lib/taxationhub-public-origin");
const {
  normalizeCars,
  primaryActiveWorkUsePercent,
} = require("./lib/profile-cars");
const carTrips = require("./lib/car-trips");
const hubProfile = require("./lib/hub-profile");
const suite = require("./lib/suite");
const accountantShare = require("./lib/accountant-share");
const yearCompare = require("./lib/year-compare");
const taxCompanion = require("./lib/tax-companion");
const firstRunTour = require("./lib/first-run-tour");
const recurringExpenses = require("./lib/recurring-expenses");
const storeLinks = require("./lib/store-links");
const csvImport = require("./lib/csv-import");

const CAR_CLAIM_ID_SET = new Set(CAR_CLAIM_CATEGORY_IDS);

/** Prefill car-claim work-use % from the active vehicle when the client omits it. */
function applyActiveCarWorkUse(records, body) {
  if (!body || !CAR_CLAIM_ID_SET.has(body.category)) return body;
  if (body.workUsePercent != null && body.workUsePercent !== "") return body;
  const pct = primaryActiveWorkUsePercent((records && records.profile && records.profile.cars) || []);
  if (pct == null) return body;
  body.workUsePercent = pct;
  body.workUseFromCarProfile = true;
  return body;
}

/**
 * Persist travel / LAFHA allowance from confirm payload or OCR snapshot
 * onto an income entry (storage.addIncome is verbatim and ignores these fields).
 */
function attachTravelAllowanceToIncome(entry, payload = {}, receipt = null) {
  if (!entry) return entry;
  const payloadAmt = payload.travelAllowanceAmount;
  const payloadDays = payload.overnightDays;
  const hasPayloadAmt = payloadAmt != null && payloadAmt !== "" && Number(payloadAmt) > 0;
  const hasPayloadDays = payloadDays != null && payloadDays !== "" && Number(payloadDays) > 0;
  if (hasPayloadAmt || hasPayloadDays) {
    applyTravelAllowanceToEntry(entry, {
      travelAllowanceAmount: hasPayloadAmt ? payloadAmt : undefined,
      overnightDays: hasPayloadDays ? payloadDays : undefined,
      daysSource: payload.overnightDaysSource || "confirm",
    });
    return entry;
  }
  const ta =
    (receipt && receipt.ocrResult && receipt.ocrResult.travelAllowance) ||
    (payload && payload.travelAllowance) ||
    null;
  if (ta && (ta.detected || Number(ta.amount) > 0 || Number(ta.overnightDays) > 0)) {
    applyTravelAllowanceToEntry(entry, {
      amount: ta.amount,
      overnightDays: ta.overnightDays,
      daysSource: ta.daysSource || "ocr",
    });
  }
  return entry;
}

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, "public");
const SESSION_COOKIE = "haulage_sid";

// Crash-safer JSON writes without editing verbatim lib/storage.js.
storage.saveRecords = (data, filePath) => {
  writeJsonAtomic(filePath || storage.DEFAULT_FILE, data);
};

// Optional cloud OCR — only used when an API key is configured.
let openai = null;
if (process.env.OPENAI_API_KEY) {
  try {
    const OpenAI = require("openai");
    openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  } catch (err) {
    console.warn("OpenAI SDK unavailable, falling back to local OCR:", err.message);
  }
}

// --- Per-user record stores ---------------------------------------------
// Signed-in users get data/users/<name>.json. Guests get an empty in-memory
// shell by default (no shared disk store) unless ALLOW_GUEST_STORE=1.
const recordsCache = new Map();

function guestStoreEnabled() {
  return ["1", "true", "yes", "on"].includes(
    String(process.env.ALLOW_GUEST_STORE || "").toLowerCase()
  );
}

function emptyGuestRecords(product) {
  if (product === "suite") return suite.emptyGuestRecords();
  return {
    profile: {
      name: "",
      employer: "",
      abn: "",
      driverType: "long_haul",
      annualSalary: 85000,
      financialYear: getCurrentFinancialYear(),
      vehicleType: "truck",
      tfnSupplied: false,
    },
    vendors: [],
    expenses: [],
    income: [],
    receipts: [],
  };
}

function productOf(req) {
  return (req && req.product) || "haulage";
}

function ledgerUsername(user, product) {
  if (product === "suite" && user) {
    return suite.partnershipSeat.resolveLedgerUsername(user, (name) => auth.getUserRecord(name));
  }
  return user;
}

function fileForUser(user, product) {
  const owner = ledgerUsername(user, product);
  if (product === "suite") {
    if (!owner) return path.join(suite.SUITE_DATA_DIR, "guest.json");
    return suite.seedRecordsIfMissing(owner, auth.recordsFileFor(owner));
  }
  return owner ? auth.recordsFileFor(owner) : storage.DEFAULT_FILE;
}

function recordsForUser(user, product) {
  const prod = product || "haulage";
  const owner = ledgerUsername(user, prod);
  if (!owner) {
    if (!guestStoreEnabled()) {
      // Ephemeral empty shell — never load/persist the shared guest file.
      return emptyGuestRecords(prod);
    }
  }
  const key = suite.cacheKey(owner, prod);
  if (!recordsCache.has(key)) {
    const rec = storage.loadRecords(fileForUser(owner, prod));
    if (prod === "suite") rec.profile = suite.ensureProfile(rec.profile || {});
    recordsCache.set(key, rec);
    maybeBackfillInvoiceDates(rec, owner, prod);
    maybeBackfillVendorRepair(rec, owner, prod);
  }
  return recordsCache.get(key);
}

// One-time (per user) background repair of rows saved with the upload date
// instead of the scanned invoice date. Flagged so it runs once and never
// overrides dates the user later edits; runs in the background so it does not
// block the first request. Re-runnable on demand via the maintenance endpoint.
function maybeBackfillInvoiceDates(records, user, product) {
  if (!records || (records.meta && records.meta.invoiceDateRefreshV1)) return;
  records.meta = records.meta || {};
  records.meta.invoiceDateRefreshV1 = true; // set first to avoid re-entry
  refreshInvoiceDatesFromScans(records, { openai })
    .then((result) => {
      if (result.updated || records.meta) {
        persistUserRecords(user, records, fileForUser(user, product), {
          reason: "invoice-date-backfill",
          actor: user || "system",
        });
      }
      if (result.updated) {
        console.log(
          `Invoice-date backfill for ${user || "guest"}: updated ${result.updated} of ${result.scanned} rescanned.`
        );
      }
    })
    .catch((err) => console.warn("Invoice-date backfill failed:", err.message));
}

// One-time (per user) repair of junk/empty vendors from stored receipt OCR text
// (no image re-OCR — that stays opt-in via the maintenance/admin endpoints).
function maybeBackfillVendorRepair(records, user, product) {
  if (!records || (records.meta && records.meta.vendorRepairV1)) return;
  records.meta = records.meta || {};
  records.meta.vendorRepairV1 = true;
  repairVendorsFromScans(records, { openai: null, dryRun: false, reOcr: false })
    .then((result) => {
      if (result.updated || records.meta) {
        persistUserRecords(user, records, fileForUser(user, product), {
          reason: "vendor-repair-backfill",
          actor: user || "system",
        });
      }
      if (result.updated) {
        console.log(
          `Vendor repair backfill for ${user || "guest"}: updated ${result.updated} of ${result.eligible} eligible.`
        );
      }
    })
    .catch((err) => console.warn("Vendor repair backfill failed:", err.message));
}
function getRecords(req) {
  return recordsForUser(req.user, productOf(req));
}
function sessionUsername(req) {
  return req.user ? String(req.user) : null;
}

/** Snapshot (when username known) then persist records to disk. */
function persistUserRecords(username, records, file, meta = {}) {
  if (username) {
    try {
      recordsHistory.snapshotRecords(username, records, {
        reason: meta.reason || "auto",
        actor: meta.actor || username,
      });
    } catch (err) {
      console.warn("records history snapshot failed:", err.message);
    }
  }
  storage.saveRecords(records, file);
}

function persist(req, meta = {}) {
  const prod = productOf(req);
  persistUserRecords(ledgerUsername(req.user, prod), getRecords(req), fileForUser(req.user, prod), {
    reason: meta.reason || "auto",
    actor: sessionUsername(req) || req.user || null,
  });
}

function catchUpRecurring(req, records) {
  return recurringExpenses.materializeDue(records, {
    addExpense: (recs, payload) => addExpenseWithGst(recs, payload),
    stampBody: (payload) => {
      if (productOf(req) === "suite") suite.extraEntity.stampActiveEntity(records, payload);
    },
  });
}

function applyRecurringFromBody(records, body, firstExpense) {
  if (!recurringExpenses.wantsRecurring(body)) return null;
  const startDate = body.recurringStartDate || body.startDate || (firstExpense && firstExpense.date) || body.date;
  const firstPosted =
    firstExpense && String(firstExpense.date || "").slice(0, 10) === String(startDate || "").slice(0, 10)
      ? String(firstExpense.date).slice(0, 10)
      : null;
  const made = recurringExpenses.createTemplate(
    records,
    { ...body, recurringStartDate: startDate },
    { firstPostedDate: firstPosted, sourceExpenseId: firstExpense && firstExpense.id }
  );
  if (made.ok && firstExpense) recurringExpenses.stampOccurrence(firstExpense, made.template);
  return made;
}

function stampManualExpenseFlags(entry, body) {
  if (!entry || !body) return entry;
  if (body.cashTransaction != null) entry.cashTransaction = Boolean(body.cashTransaction);
  if (body.noReceipt != null) entry.noReceipt = Boolean(body.noReceipt);
  if (body.vendingMachine != null) entry.vendingMachine = Boolean(body.vendingMachine);
  return entry;
}

/** Create a fixed-cost template and post due rows (no dummy receipt, no upload quota). */
function handleRecurringExpenseCreate(req, records, body) {
  const today = recurringExpenses.todayYmd();
  const recStart = String(body.recurringStartDate || body.date || "").slice(0, 10);
  if (recStart && recStart > today) {
    const made = applyRecurringFromBody(records, { ...body, date: recStart }, null);
    if (!made || !made.ok) {
      return {
        status: 400,
        json: { error: (made && made.error) || "Could not save the recurring expense." },
      };
    }
    persist(req);
    return {
      status: 200,
      json: {
        entry: null,
        deferred: true,
        recurring: recurringExpenses.presentTemplate(made.template),
        analysis: expenseAnalysis(req, {
          ...body,
          date: recStart,
          amount: body.amount,
          category: body.category,
        }),
      },
    };
  }
  if (recStart) body.date = recStart;
  if (productOf(req) === "suite") suite.extraEntity.stampActiveEntity(records, body);
  const entry = addExpenseWithGst(records, body);
  stampManualExpenseFlags(entry, body);
  if (productOf(req) === "suite") suite.stampSuiteExpenseFromScan(entry, body, {});
  if (productOf(req) === "suite" && body.category === "home_office_hours") {
    const hours = Number(body.hours || body.homeOfficeHours || 0);
    if (hours > 0) entry.hours = hours;
  }
  rememberVendor(records, {
    name: body.vendor || entry.vendor,
    abn: body.vendorAbn || entry.vendorAbn,
    category: body.category || entry.category,
  });
  const made = applyRecurringFromBody(records, body, entry);
  if (made && !made.ok) {
    records.expenses = (records.expenses || []).filter((e) => e && e.id !== entry.id);
    return { status: 400, json: { error: made.error } };
  }
  catchUpRecurring(req, records);
  persist(req);
  return {
    status: 200,
    json: {
      entry,
      deferred: false,
      recurring: made && made.ok ? recurringExpenses.presentTemplate(made.template) : null,
      analysis: expenseAnalysis(req, entry),
    },
  };
}

function startRecurringCatchupScheduler() {
  if (process.env.NODE_ENV === "test") return;
  const timer = setInterval(() => {
    for (const [key, records] of recordsCache.entries()) {
      const parsed = suite.parseCacheKey(key);
      if (!parsed.user) continue;
      const result = recurringExpenses.materializeDue(records, {
        addExpense: (recs, payload) => addExpenseWithGst(recs, payload),
        stampBody: (payload) => {
          if (parsed.product === "suite") suite.extraEntity.stampActiveEntity(records, payload);
        },
      });
      if (result.created.length) {
        persistUserRecords(parsed.user, records, fileForUser(parsed.user, parsed.product), {
          reason: "recurring-catchup",
          actor: "scheduler",
        });
      }
    }
  }, 60_000);
  if (typeof timer.unref === "function") timer.unref();
}

/** Write every in-memory records cache entry to disk before a full-store backup. */
function flushAllCachedRecordsToDisk() {
  for (const [key, records] of recordsCache.entries()) {
    try {
      const parsed = suite.parseCacheKey(key);
      if (!parsed.user && !guestStoreEnabled()) continue;
      storage.saveRecords(records, fileForUser(parsed.user, parsed.product));
    } catch (err) {
      console.warn(`Backup flush failed for ${key}:`, err.message);
    }
  }
}

function addExpenseWithGst(records, payload) {
  const entry = storage.addExpense(records, payload);
  stampLineGst(entry, payload);
  if (payload && Array.isArray(payload.lineItems) && payload.lineItems.length) {
    entry.lineItems = payload.lineItems
      .filter((row) => row && (row.description || row.label) && Number(row.amount))
      .map((row) => {
        const next = {
          description: String(row.description || row.label || "").trim(),
          amount: Number(row.amount),
        };
        if (row.gstAmount != null && row.gstAmount !== "" && Number.isFinite(Number(row.gstAmount))) {
          next.gstAmount = Math.round(Number(row.gstAmount) * 100) / 100;
        }
        if (row.gstFree === true) next.gstFree = true;
        return next;
      });
  }
  if (payload && payload.paymentMethod) entry.paymentMethod = payload.paymentMethod;
  if (payload && payload.receiptNumber) entry.receiptNumber = payload.receiptNumber;
  return entry;
}

function finaliseSummary(summary, records, profile, product) {
  const aligned = alignLedgerSummary(summary, records, profile || (records && records.profile) || {}, product);
  if (
    product === "suite" &&
    aligned &&
    aligned.expenses &&
    aligned.expenses.workSnapshot &&
    aligned.expenses.deductibleTotal != null
  ) {
    aligned.expenses.workSnapshot.deductibleTotal = aligned.expenses.deductibleTotal;
  }
  if (
    product === "suite" &&
    aligned &&
    aligned.allowances &&
    aligned.allowances.workSnapshot &&
    aligned.expenses &&
    aligned.expenses.deductibleTotal != null
  ) {
    aligned.allowances.workSnapshot.deductibleTotal = aligned.expenses.deductibleTotal;
  }
  return aligned;
}

function expenseAnalysis(req, entry) {
  const product = productOf(req);
  const profile = (getRecords(req) && getRecords(req).profile) || {};
  const analysis =
    product === "suite" ? suite.calcExpenseDeduction(entry, profile) : calcExpenseDeduction(entry);
  if (analysis) {
    const mapped = mapExpenseSchedule(entry && entry.category, analysis.atoSchedule, {
      product,
      entity: entityFromProfile(profile, product),
    });
    analysis.atoCode = mapped.code;
    analysis.atoSchedule = mapped.label;
  }
  return analysis;
}

function scopedSuiteRecords(records) {
  return suite.extraEntity.scopeRecords(records);
}

function summariseFor(req, records, profile) {
  if (productOf(req) === "suite") {
    const scoped = scopedSuiteRecords(records);
    const summary = suite.summariseYear(scoped, profile || scoped.profile);
    return finaliseSummary(summary, scoped, profile || scoped.profile, "suite");
  }
  const summary = summariseYear(records, profile);
  applyHistoricalRates(summary, records, profile && profile.financialYear);
  return finaliseSummary(summary, records, profile, "haulage");
}

function clearRecordsCache() {
  recordsCache.clear();
}

async function notifyBackupComplete(result) {
  const to = String(
    process.env.BACKUP_NOTIFY_EMAIL || process.env.SUPPORT_EMAIL || ""
  ).trim();
  if (!to || !mail.mailConfigured()) return;
  const s3Line =
    result.s3 && result.s3.uploaded
      ? `S3: s3://${result.s3.bucket}/${result.s3.key}`
      : result.s3 && result.s3.error
        ? `S3 upload failed: ${result.s3.error}`
        : "S3: not configured";
  const offsiteLine =
    result.offsite && result.offsite.copied
      ? `Off-site copy: ${result.offsite.path}`
      : result.offsite && result.offsite.error
        ? `Off-site copy failed: ${result.offsite.error}`
        : "Off-site dir: not configured";
  const text = [
    "GoTaxation Hub — data backup completed",
    "",
    `Backup id: ${result.id}`,
    `Reason: ${result.reason || "—"}`,
    `Size: ${result.bytes} bytes`,
    `SHA-256: ${result.sha256}`,
    s3Line,
    offsiteLine,
    "",
    "Download from Profile → Primary mod → Data backups, or restore from there if needed.",
  ].join("\n");
  try {
    await mail.sendMail({
      to,
      subject: `GoTaxation Hub backup ${result.id}`,
      text,
    });
  } catch (err) {
    console.warn("Backup notify email failed:", err.message);
  }
}

/** Records view for tax/UI — soft-deleted ledger rows excluded. */
function getActiveRecords(req) {
  return withActiveLedger(getRecords(req));
}

/** Resolve freemium entitlements for the signed-in user (guests = free, no uploads). */
function resolveReqEntitlements(req) {
  const product = productOf(req);
  if (!req.user) return entitlements.resolveEntitlements(null, null, new Date(), { product });
  const user = auth.getUserRecord(req.user);
  return entitlements.resolveEntitlements(user, getRecords(req), new Date(), { product });
}

/** Soft gate: free plan monthly upload quota (402 + UPLOAD_LIMIT). */
function assertCanUpload(req, res) {
  const ent = resolveReqEntitlements(req);
  if (ent.canUpload) return ent;
  res.status(402).json(entitlements.uploadBlockedPayload(ent));
  return null;
}

/**
 * Same Pro resolution the rest of Hub uses: paid/trial/past_due Pro, Pro+,
 * and the primary mod. Forecast and the PDF export share this gate.
 */
function proFeatureOpen(ent, username) {
  if (ent && (ent.isPro || ent.isAdmin || ent.canUseForecast)) return true;
  if (username && auth.isAdminUser(username)) return true;
  return false;
}

/** Soft gate: Pro-only features (402 + PRO_REQUIRED). */
function assertProFeature(req, res, feature) {
  const ent = resolveReqEntitlements(req);
  if (proFeatureOpen(ent, req.user)) return ent;
  res.status(402).json(entitlements.proFeatureBlockedPayload(feature, ent));
  return null;
}

/** Soft gate: Pro+ extras (402 + PRO_PLUS_REQUIRED). */
function assertProPlusFeature(req, res, feature) {
  const ent = resolveReqEntitlements(req);
  // GoTaxation Hub Taxation: share / BAS / multi-year unlock with Pro (same price).
  // Suite keeps a separate Pro+ tier for those packs.
  const haulageEofyPacks = new Set(["share", "bas", "year_compare", "accountant_pack"]);
  if (productOf(req) !== "suite" && haulageEofyPacks.has(feature) && ent.isPro) {
    return ent;
  }
  if (ent.isProPlus) return ent;
  res.status(402).json(entitlements.proPlusFeatureBlockedPayload(feature, ent));
  return null;
}

function openaiForReq(req) {
  const ent = resolveReqEntitlements(req);
  return ent && ent.canCloudOcr ? openai : null;
}

/**
 * Pro+ runs Vision with the local read. Any other signed-in scan still
 * calls Vision when the key is set and the local read is missing a shop,
 * a date, a total, or a total that matches the GST.
 */
function visionForScan(req) {
  if (openaiForReq(req)) return { client: openai, mode: "primary" };
  if (openai) return { client: openai, mode: "fallback" };
  return { client: null, mode: "off" };
}

function profileFor(records, financialYear) {
  return { ...records.profile, financialYear: financialYear || records.profile.financialYear };
}
function loadTargetUserRecords(username, req) {
  const user = auth.getUser(username);
  if (!user) return null;
  const prod = req ? productOf(req) : "haulage";
  const key = suite.cacheKey(user.username, prod);
  const file = fileForUser(user.username, prod);
  let records;
  if (recordsCache.has(key)) {
    records = recordsCache.get(key);
  } else {
    records = storage.loadRecords(file);
    if (prod === "suite") records.profile = suite.ensureProfile(records.profile || {});
    recordsCache.set(key, records);
  }
  return { user, records, file };
}

function persistTarget(loaded, meta = {}) {
  persistUserRecords(loaded.user.username, loaded.records, loaded.file, {
    reason: meta.reason || "admin-override",
    actor: meta.actor || null,
  });
}

/** Fill a blank approve-card vendor from the ABN / breakdown entity. */
function fillMissingScanVendor(ocrResult) {
  if (!ocrResult || typeof ocrResult !== "object") return ocrResult;
  const current = String(ocrResult.vendor || "").trim();
  const currentOk =
    current &&
    !isWeakVendor(current) &&
    !looksLikeDocumentHeading(current) &&
    !/^(voice|tax invoice|invoice)$/i.test(current);
  const sanitizeAbnEntity = () => {
    if (!ocrResult.abnEntityMatch || !ocrResult.abnEntityMatch.entity) return;
    const cleanedEntity = cleanPartyName(ocrResult.abnEntityMatch.entity) || ocrResult.abnEntityMatch.entity;
    const usable =
      cleanedEntity &&
      !isWeakVendor(cleanedEntity) &&
      !isGarbageVendorName(cleanedEntity) &&
      !looksLikeDocumentHeading(cleanedEntity);
    ocrResult.abnEntityMatch.entity = usable ? cleanedEntity : ocrResult.vendor || cleanedEntity;
  };
  if (currentOk) {
    ocrResult.vendor = cleanPartyName(current) || current;
    sanitizeAbnEntity();
    return ocrResult;
  }
  const raw = ocrResult.rawText || ocrResult.rawTextPreview || "";
  const candidates = [
    ocrResult.entity,
    ocrResult.abnEntityMatch && ocrResult.abnEntityMatch.entity,
    ocrResult.vendorMatch && (ocrResult.vendorMatch.name || ocrResult.vendorMatch.vendor),
    ocrResult.payer,
  ];
  try {
    const { extractReceiptBusinessName } = require("./lib/vendor-enrichment");
    if (typeof extractReceiptBusinessName === "function") candidates.push(extractReceiptBusinessName(raw));
  } catch {
    /* keep the OCR candidates */
  }
  try {
    const { guessVendor } = require("./lib/local-receipt-ocr");
    if (typeof guessVendor === "function") candidates.push(guessVendor(raw));
  } catch {
    /* local OCR may not export guessVendor */
  }
  if (/\bredgum\b/i.test(raw)) candidates.unshift("Redgum Hardware");
  if (/a?keview\s+fuels/i.test(raw) || /fuels\s+capalaba/i.test(raw) || /akeview/i.test(current)) {
    candidates.unshift("Lakeview Fuels Capalaba");
  }
  for (const candidate of candidates) {
    const cleaned = cleanPartyName(candidate);
    if (!cleaned || isWeakVendor(cleaned) || looksLikeDocumentHeading(cleaned)) continue;
    ocrResult.vendor = cleaned;
    ocrResult.entity = ocrResult.entity || cleaned;
    ocrResult.vendorNeedsInput = false;
    sanitizeAbnEntity();
    return ocrResult;
  }
  if (!ocrResult.vendor && ocrResult.entity) {
    ocrResult.vendor = cleanPartyName(ocrResult.entity) || ocrResult.entity;
    ocrResult.vendorNeedsInput = !ocrResult.vendor;
  }
  sanitizeAbnEntity();
  return ocrResult;
}

/** Prefer labeled invoice/payment dates so FY placement follows the document day. */
function applyResolvedDocumentDate(ocrResult, purpose, payPeriod) {
  if (!ocrResult || typeof ocrResult !== "object") return null;
  const rawText = ocrResult.rawText || ocrResult.rawTextPreview || "";
  const resolved = resolveDocumentDate({
    ocrDate: ocrResult.date,
    rawText,
    purpose: purpose === "income" ? "income" : "expense",
    payPeriod,
  });
  if (resolved) {
    ocrResult.date = resolved;
    ocrResult.dateNeedsInput = false;
    const dueCheck = repairInvoiceDayAgainstDueDate(resolved, rawText);
    if (dueCheck && dueCheck.date) ocrResult.date = dueCheck.date;
    if (dueCheck && dueCheck.unsure) {
      ocrResult.dateUnsure = true;
      ocrResult.fieldConfidence = { ...(ocrResult.fieldConfidence || {}), date: "low" };
    } else {
      ocrResult.dateUnsure = false;
    }
  } else {
    // Leave the date empty so the approval screen asks for it. Do not fill
    // UTC "today", which is still yesterday on an Australian morning.
    const iso = ocrResult.date ? toIsoAusDate(ocrResult.date) : null;
    ocrResult.date = iso || null;
    ocrResult.dateNeedsInput = !ocrResult.date;
  }
  stampMissingDate(ocrResult);
  return ocrResult.date || null;
}

function normalizePayloadDate(payload) {
  if (!payload || payload.date == null || payload.date === "") return payload;
  const iso = toIsoAusDate(payload.date);
  if (iso) payload.date = iso;
  else payload.date = "";
  return payload;
}

function parseCookies(req) {
  const header = req.headers.cookie || "";
  const out = {};
  header.split(";").forEach((part) => {
    const idx = part.indexOf("=");
    if (idx > -1) out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  });
  return out;
}

function setSessionCookie(res, token, req) {
  const flags = sessionCookieFlags(req);
  res.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE}=${token}; ${flags}; Max-Age=${60 * 60 * 24 * 30}`
  );
}
function clearSessionCookie(res, req) {
  const flags = sessionCookieFlags(req);
  res.setHeader("Set-Cookie", `${SESSION_COOKIE}=; ${flags}; Max-Age=0`);
}

// Merge the typed component breakdown with the provided detected totals,
// preferring typed labels, de-duplicating by amount, keeping one primary.
// For expenses, the primary is the overall/grand total (else the largest amount).
// Missing-data / compliance alerts for the current user's records.
function buildAlerts(records, product) {
  const alerts = [];
  const profile = records.profile || {};
  const summary =
    product === "suite" ? suite.summariseYear(records, profile) : summariseYear(records, profile);

  const missing = [];
  if (!profile.name) missing.push("name");
  if (product === "suite") {
    const entity = suite.normalizeEntityType(profile.entityType || profile.driverType);
    if (entity === "employee" && !profile.employer) missing.push("employer");
    if (entity === "sole_trader" && !profile.abn && !profile.tradingName && !profile.employer) {
      missing.push("ABN or trading name");
    }
    if (entity === "partnership" && !profile.partnershipName) missing.push("partnership name");
  } else if (!profile.employer) {
    missing.push("employer");
  }
  if (!Number(profile.annualSalary)) missing.push("annual salary");
  if (missing.length) {
    alerts.push({ level: "info", message: `Complete your profile: ${missing.join(", ")}.` });
  }

  const needReceipt = (records.expenses || []).filter((e) => {
    const meta =
      product === "suite" ? suite.getCategoryMeta(e.category) : getCategoryMeta(e.category);
    const needs =
      meta &&
      ["receipt", "written_evidence", "receipt_and_work_use"].includes(meta.substantiation);
    return needs && !e.receiptId && Number(e.amount) > 0;
  });
  if (needReceipt.length) {
    alerts.push({
      level: "warning",
      message: `${needReceipt.length} expense(s) need a receipt attached for ATO substantiation.`,
    });
  }

  if (summary.substantiation && summary.substantiation.required) {
    alerts.push({ level: "warning", message: summary.substantiation.message });
  }
  if (!(records.income || []).length) {
    alerts.push({
      level: "info",
      message:
        product === "suite"
          ? `No income recorded${profile.financialYear ? ` for FY ${profile.financialYear}` : ""} yet — scan a PAYG income statement, invoice or partnership distribution.`
          : `No income recorded${profile.financialYear ? ` for FY ${profile.financialYear}` : ""} yet — scan a payslip or remittance.`,
    });
  }
  if (!(records.expenses || []).length) {
    alerts.push({
      level: "info",
      message: "No expenses recorded yet — scan a receipt to start tracking deductions.",
    });
  }
  return alerts;
}

const LEGACY_HUB_REDIRECT_HOSTS = new Set([
  "godriverhub.com",
  "www.godriverhub.com",
  "haulage-finance.onrender.com",
]);
const LEGACY_HUB_REDIRECT_ORIGIN = "https://gotaxationhub.com";

function legacyHubRedirectEnabled(env = process.env) {
  const value = String((env && env.LEGACY_HUB_REDIRECT) || "")
    .trim()
    .toLowerCase();
  return value === "1" || value === "true";
}

function legacyHubHostFromRequest(req) {
  if (!req || !req.headers) return "";
  const xfHost = String(req.headers["x-forwarded-host"] || "")
    .split(",")[0]
    .trim();
  const host = xfHost || String(req.headers.host || "").trim();
  return host.replace(/:\d+$/, "").toLowerCase();
}

function legacyHubRequestPath(req) {
  const rest = String((req && (req.originalUrl || req.url)) || "/");
  const withSlash = rest.startsWith("/") ? rest : `/${rest}`;
  return withSlash.split("?")[0];
}

function isLegacyHubHealthProbe(req) {
  const headers = (req && req.headers) || {};
  if (String(headers["render-health-check"] || "") === "1") return true;
  const ua = String(headers["user-agent"] || headers["User-Agent"] || "");
  return /^Render\/1\.0\b/i.test(ua);
}

function isLegacyHubHealthPath(pathname) {
  return (
    pathname === "/health" ||
    pathname === "/healthz" ||
    pathname === "/haulage" ||
    pathname === "/haulage/"
  );
}

function shouldBypassLegacyHubRedirect(req) {
  const method = String((req && req.method) || "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") return true;
  const path = legacyHubRequestPath(req);
  if (path === "/health" || path === "/healthz") return true;
  if (path.startsWith("/api/")) return true;
  if (path === "/suite" || path.startsWith("/suite/")) return true;
  // Render HTTP health checks GET /haulage/ (render.yaml). Skip probes so
  // the instance still answers HTTP 200 while browser visits redirect.
  if (isLegacyHubHealthPath(path) && isLegacyHubHealthProbe(req)) return true;
  return false;
}

function legacyHubRedirectTarget(req) {
  const rest = String((req && req.originalUrl) || "/");
  const path = rest.startsWith("/") && !rest.startsWith("//") ? rest : "/";
  return `${LEGACY_HUB_REDIRECT_ORIGIN}${path}`;
}

/**
 * When LEGACY_HUB_REDIRECT is on (legacy haulage-finance only), send GET/HEAD
 * visits on the old GoDriver Hub / Render hosts to gotaxationhub.com in one
 * hop. Official Hub hosts, Suite, API, and health probes stay on this process.
 */
function legacyHubRedirect(req, res, next) {
  if (!legacyHubRedirectEnabled()) {
    if (typeof next === "function") next();
    return false;
  }
  const host = legacyHubHostFromRequest(req);
  if (host === "gotaxationhub.com" || host === "www.gotaxationhub.com") {
    if (typeof next === "function") next();
    return false;
  }
  if (!LEGACY_HUB_REDIRECT_HOSTS.has(host)) {
    if (typeof next === "function") next();
    return false;
  }
  if (shouldBypassLegacyHubRedirect(req)) {
    if (typeof next === "function") next();
    return false;
  }
  res.redirect(302, legacyHubRedirectTarget(req));
  return true;
}

const app = express();
app.use(hubCompression);
// Legacy Hub hosts → gotaxationhub.com, before www→apex so
// www.godriverhub.com lands on the new origin in a single hop.
app.use(legacyHubRedirect);
// Official domains: www → apex on that product's host only.
// localhost / onrender stay put. Suite middleware no-ops on GoTaxation Hub
// (and vice versa) so both can share this Express app.
app.use(suiteWwwToApexRedirect);
app.use(driverHubWwwToApexRedirect);
app.use(taxationHubWwwToApexRedirect);
app.use(nativeAppToHaulageRedirect);
// Allowlisted CORS for Play / iOS WebViews and any cross-origin frontends.
// Same-origin Render deploys need no CORS_ORIGINS. See lib/cors.js.
app.use(corsMiddleware);

// Stripe webhooks need the raw body for signature verification — mount before
// express.json() so the payload is not pre-parsed.
app.post(
  "/api/haulage/billing/webhook",
  express.raw({ type: "application/json" }),
  async (req, res) => {
    try {
      const signature = req.headers["stripe-signature"];
      const result = await billingStripe.handleWebhook({
        rawBody: req.body,
        signature,
        findUserByUsername: (username) => auth.getUserRecord(username),
        findUserByCustomerId: (customerId) => {
          const name = auth.findUsernameByStripeCustomerId(customerId);
          return name ? auth.getUserRecord(name) : null;
        },
        saveUser: (user) => {
          if (!user || !user.username) return;
          billingProviders.recordStripeFromUser(user);
          auth.updateBilling(user.username, billingProviders.billingPersistPatch(user));
        },
      });
      res.json(result);
    } catch (err) {
      const status = err && err.type === "StripeSignatureVerificationError" ? 400 : 400;
      console.warn("[billing] webhook error:", err && err.message);
      res.status(status).json({ error: (err && err.message) || "Webhook failed" });
    }
  }
);

app.use(express.json({ limit: "30mb" }));

const api = express.Router();

// Android WebView will replay a cached GET of /records or /receipts/:id and
// keep showing the pre-raster extraction after the server has finished.
api.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

/** Multipart scan uploads (Firefox-friendly alternative to giant JSON base64). */
const SCAN_UPLOAD_MAX_BYTES = 25 * 1024 * 1024;
const scanUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: SCAN_UPLOAD_MAX_BYTES, files: 1 },
});

/** Keep Multer 1.x client errors: 2.x accepts a file of exactly `fileSize` bytes. */
function rejectExactUploadLimit(req, res, maxBytes, tooLargeMessage) {
  if (req.file && req.file.buffer && req.file.buffer.length >= maxBytes) {
    res.status(413).json({ error: tooLargeMessage });
    return true;
  }
  return false;
}

function multipartUploadErrorPayload(err, tooLargeMessage) {
  if (err && err.code === "LIMIT_FILE_SIZE") {
    return { status: 413, error: tooLargeMessage };
  }
  if (err && err.code === "LIMIT_UNEXPECTED_FILE") {
    return { status: 400, error: "Unexpected field" };
  }
  return { status: 400, error: (err && err.message) || "Upload failed." };
}

function optionalScanMultipart(req, res, next) {
  const ct = String(req.headers["content-type"] || "");
  if (!ct.includes("multipart/form-data")) {
    next();
    return;
  }
  scanUpload.single("file")(req, res, (err) => {
    if (err) {
      const payload = multipartUploadErrorPayload(err, "Upload too large (max 25 MB).");
      res.status(payload.status).json({ error: payload.error });
      return;
    }
    if (rejectExactUploadLimit(req, res, SCAN_UPLOAD_MAX_BYTES, "Upload too large (max 25 MB).")) {
      return;
    }
    next();
  });
}

const csvUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: csvImport.MAX_BYTES, files: 1 },
});

function optionalCsvMultipart(req, res, next) {
  const ct = String(req.headers["content-type"] || "");
  if (!ct.includes("multipart/form-data")) {
    next();
    return;
  }
  csvUpload.single("file")(req, res, (err) => {
    if (err) {
      const payload = multipartUploadErrorPayload(err, "CSV is too large (max 1 MB).");
      res.status(payload.status).json({ error: payload.error });
      return;
    }
    if (rejectExactUploadLimit(req, res, csvImport.MAX_BYTES, "CSV is too large (max 1 MB).")) {
      return;
    }
    next();
  });
}

function extractCsvText(req) {
  if (req.file && req.file.buffer) {
    return {
      text: req.file.buffer.toString("utf8"),
      filename: req.file.originalname || "statement.csv",
    };
  }
  const body = req.body || {};
  return {
    text: String(body.csv || body.text || ""),
    filename: String(body.filename || "statement.csv"),
  };
}

function csvMenusFor(req) {
  if (productOf(req) === "suite") {
    const records = getRecords(req);
    const entity = suite.normalizeEntityType(
      records.profile?.entityType || records.profile?.driverType
    );
    return {
      expenseCategories: suite.listMenuCategories(entity),
      incomeTypes: suite.listMenuIncomeTypes(entity),
    };
  }
  return {
    expenseCategories: listMenuCategories(),
    incomeTypes: listMenuIncomeTypes(),
  };
}

// Resolve product (Taxation Hub vs Go Taxation Suite) then the signed-in user.
api.use((req, _res, next) => {
  req.product = suite.productOf(req);
  const token = parseCookies(req)[SESSION_COOKIE];
  req.sessionToken = token || null;
  req.user = auth.getSessionUser(token);
  next();
});

// Guests (not signed in) are read-only. Any signed-in profile may add/alter
// their own data. Reads (GET/HEAD) plus login/logout, self-register, and the
// read-only expense preview stay open without a session.
const OPEN_WRITE_PATHS = new Set([
  "/auth/login",
  "/auth/logout",
  "/auth/register",
  "/auth/recover/request",
  "/auth/recover/reset",
  "/auth/password-strength",
  "/expenses/preview",
  "/support/contact",
  "/support/chat",
  "/companion/ask",
  "/billing/apple/notifications",
  "/billing/google/notifications",
]);
api.use((req, res, next) => {
  const method = (req.method || "GET").toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    next();
    return;
  }
  if (OPEN_WRITE_PATHS.has(req.path)) {
    next();
    return;
  }
  if (req.user) {
    next();
    return;
  }
  res.status(403).json({
    error: "Sign in on the Profile tab before adding or changing data. Guests have read-only access.",
  });
});

// Rate-limit auth + support contact POSTs (in-memory; per process).
api.use(createAuthSupportRateLimiters());

// --- Auth ----------------------------------------------------------------
api.post("/auth/password-strength", (req, res) => {
  const { password, username } = req.body || {};
  res.json(auth.scorePassword(password, username));
});

api.post("/auth/register", (req, res) => {
  const { username, password, email, presets } = req.body || {};
  try {
    const user = auth.registerUser(username, password, presets, email);
    const token = auth.createSession(user.username);
    recordsForUser(user.username, productOf(req)); // initialise their store
    setSessionCookie(res, token, req);
    res.json({ user });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

api.post("/auth/login", async (req, res) => {
  const { username, password } = req.body || {};
  const result = auth.attemptLogin(username, password);
  if (!result.user) {
    let err = "Invalid username or password.";
    const payload = {
      error: err,
      needsRecovery: result.needsRecovery,
      failedLoginCount: result.failedLoginCount,
      locked: Boolean(result.locked),
      lockedUntil: result.lockedUntil || null,
    };
    if (result.locked) {
      err =
        "This account is temporarily locked after too many failed sign-ins. Use “Forgot username / password?”, wait for the lockout to expire, or ask the primary mod to unlock it.";
      payload.error = err;
      payload.needsRecovery = true;
    }
    // On the 10th failed attempt, email a recovery link (once) when the
    // account has an email on file.
    if (result.needsRecovery && result.failedLoginCount === auth.MAX_FAILED_LOGINS) {
      if (!result.locked) {
        err = `Too many failed sign-ins (${auth.MAX_FAILED_LOGINS}). Check your email for a recovery link, or use “Forgot username / password?”.`;
        payload.error = err;
      }
      try {
        const existing = auth.getUser(username);
        if (existing && existing.email) {
          const recovery = auth.createRecoveryTokenForEmail(existing.email);
          if (recovery.found) {
            const base = mail.appBaseUrl(req);
            const recoveryPath = `${suite.recoveryPagePath(req)}?token=${encodeURIComponent(recovery.token)}`;
            const resetUrl = `${base}${recoveryPath}`;
            const sent = await mail.sendRecoveryEmail({
              to: recovery.email,
              username: recovery.username,
              resetUrl,
            });
            // Same-origin path so the UI can continue without SMTP / email delivery.
            payload.emailSent = Boolean(sent.sent);
            if (!sent.sent) {
              payload.recoveryUrl = recoveryPath;
              payload.devRecoveryUrl = resetUrl; // legacy alias
              payload.devUsername = recovery.username;
            }
          }
        } else if (!result.locked) {
          err =
            `Too many failed sign-ins (${auth.MAX_FAILED_LOGINS}). This profile has no email — ask the primary mod for a password reset, or recover once an email is on file.`;
          payload.error = err;
        }
      } catch (mailErr) {
        console.warn("[auth] auto-recovery email failed:", mailErr.message);
      }
    } else if (result.needsRecovery && !result.locked) {
      err = `Too many failed sign-ins (${auth.MAX_FAILED_LOGINS}). Use “Forgot username / password?” to recover via email.`;
      payload.error = err;
    }
    res.status(401).json(payload);
    return;
  }
  const user = result.user;
  const token = auth.createSession(user.username);
  recordsForUser(user.username, productOf(req));
  setSessionCookie(res, token, req);

  // Periodic email reminder when password is older than 90 days.
  try {
    const due = auth.consumePasswordReminder(user.username);
    if (due && due.email) {
      const base = mail.appBaseUrl(req);
      await mail.sendPasswordAgeEmail({
        to: due.email,
        username: due.username,
        changeUrl: `${base}/haulage/#profile`,
      });
    }
  } catch (err) {
    console.warn("[auth] password-age email failed:", err.message);
  }

  res.json({ user });
});

api.post("/auth/logout", (req, res) => {
  auth.destroySession(req.sessionToken);
  clearSessionCookie(res, req);
  res.json({ ok: true });
});

api.get("/push/devices", (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Sign in to manage reminders." });
    return;
  }
  res.json({ devices: pushDevices.listDevices(req.user) });
});

api.post("/push/devices", (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Sign in to manage reminders." });
    return;
  }
  try {
    const device = pushDevices.saveDevice(req.user, req.body || {});
    res.json({ ok: true, device });
  } catch (err) {
    res.status(400).json({ error: err.message || "Could not save this device." });
  }
});

api.get("/first-run-tour", (req, res) => {
  res.json({
    steps: firstRunTour.listSteps({ product: productOf(req) }),
  });
});

api.get("/auth/me", (req, res) => {
  const user = req.user ? auth.getUser(req.user) : null;
  const ent = user ? resolveReqEntitlements(req) : null;
  res.json({ user, entitlements: ent });
});

api.post("/auth/first-run-tour", (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Log in to update the first-run tour." });
    return;
  }
  const status = String((req.body && req.body.status) || "done").toLowerCase();
  try {
    const user = auth.setFirstRunTour(req.user, status === "pending" ? "pending" : "done");
    res.json({ user, ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

api.post("/auth/presets", (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Log in to save presets." });
    return;
  }
  res.json({ user: auth.updatePresets(req.user, req.body || {}) });
});

api.post("/auth/email", (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Log in to update your email." });
    return;
  }
  try {
    const user = auth.updateEmail(req.user, (req.body || {}).email);
    res.json({ user });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

api.post("/auth/change-password", (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Log in to change your password." });
    return;
  }
  const { currentPassword, newPassword } = req.body || {};
  try {
    const user = auth.changePassword(req.user, currentPassword, newPassword);
    // Password change clears sessions — issue a fresh cookie.
    const token = auth.createSession(user.username);
    setSessionCookie(res, token, req);
    res.json({ user });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

api.post("/auth/account/delete", async (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Log in to delete your account." });
    return;
  }
  const { password, confirm } = req.body || {};
  try {
    const result = await accountDelete.deleteOwnAccount({
      username: req.user,
      password,
      confirm,
      recordsCache,
    });
    clearSessionCookie(res, req);
    res.json({
      ok: true,
      username: result.username,
      billing: result.billing || null,
      message: "Your account and stored records have been permanently deleted.",
    });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message, code: err.code || null });
  }
});

api.post("/auth/recover/request", async (req, res) => {
  const email = (req.body || {}).email;
  const generic = {
    ok: true,
    emailSent: false,
    message:
      "If that email is registered, we sent a recovery link. Check your inbox (and spam).",
  };
  try {
    const recovery = auth.createRecoveryTokenForEmail(email);
    if (recovery.found) {
      const base = mail.appBaseUrl(req);
      const recoveryPath = `${suite.recoveryPagePath(req)}?token=${encodeURIComponent(recovery.token)}`;
      const resetUrl = `${base}${recoveryPath}`;
      const sent = await mail.sendRecoveryEmail({
        to: recovery.email,
        username: recovery.username,
        resetUrl,
      });
      generic.emailSent = Boolean(sent.sent);
      if (sent.sent) {
        generic.message =
          "If that email is registered, we sent a recovery link. Check your inbox (and spam).";
      } else {
        // No SMTP (or send failed): continue in-browser with a same-origin link.
        // Do not treat this as an error — hosted installs often have no mail yet.
        generic.message =
          "Email delivery is not configured on this server. Use the recovery link below to reset your password (expires in 1 hour).";
        generic.recoveryUrl = recoveryPath;
        generic.devRecoveryUrl = resetUrl; // legacy alias
        generic.devUsername = recovery.username;
      }
    }
    res.json(generic);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

api.get("/auth/recover/peek", (req, res) => {
  try {
    const info = auth.peekRecovery(req.query.token);
    res.json(info);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

api.post("/auth/recover/reset", (req, res) => {
  const { token, password } = req.body || {};
  try {
    const user = auth.resetPasswordWithToken(token, password);
    const session = auth.createSession(user.username);
    recordsForUser(user.username, productOf(req));
    setSessionCookie(res, session, req);
    res.json({ user });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

api.get("/alerts", (req, res) => {
  const alerts = buildAlerts(getActiveRecords(req), productOf(req));
  const user = req.user ? auth.getUser(req.user) : null;
  if (user) alerts.push(...auth.accountAlerts(user, productOf(req)));
  res.json({ alerts, user: user || req.user || null });
});

const { summariseLafha } = require("./lib/lafha");

api.get("/lafha", (req, res) => {
  const records = getRecords(req);
  const fy =
    req.query.financialYear ||
    (records.profile && records.profile.financialYear) ||
    getCurrentFinancialYear();
  const summary =
    productOf(req) === "suite"
      ? suite.summariseLafha(records.profile || {}, records.income || [], fy)
      : summariseLafha(records.profile || {}, records.income || [], fy);
  res.json(summary);
});

api.get("/version", (req, res) => {
  const product = suite.productMeta(req);
  res.json({
    prNumber: HAULAGE_PR_NUMBER,
    label: formatVersionLabel(HAULAGE_PR_NUMBER),
    ...product,
    storage: dataDir.describeStorage(),
  });
});

api.get("/hub/profile", (req, res) => {
  const records = getRecords(req);
  const account = req.user ? auth.getUser(req.user) : null;
  res.json({
    hubProfile: hubProfile.presentHubProfile(account, records),
    apps: ["taxationhub"],
    note: "One GoTaxation Hub login and profile file is used by Taxation Hub.",
  });
});

function fuelhubGone(_req, res) {
  res.status(410).json({
    error: "Fuel Hub is no longer available. Sign in to GoTaxation Hub to open Taxation Hub.",
  });
}

api.all("/fuelhub", fuelhubGone);
api.all("/fuelhub/*", fuelhubGone);

// --- Primary-mod admin ---------------------------------------------------
function requireAdmin(req, res) {
  if (!req.user) {
    res.status(401).json({ error: "Log in as the primary mod to continue." });
    return false;
  }
  if (!auth.isAdminUser(req.user)) {
    res.status(403).json({ error: "Primary mod access required." });
    return false;
  }
  return true;
}

function userRecordsSummary(username, req) {
  const prod = req ? productOf(req) : "haulage";
  const file = fileForUser(username, prod);
  const key = suite.cacheKey(username, prod);
  // Prefer the live in-memory store when this user is already cached (e.g. they
  // are signed in elsewhere on this process); otherwise read from disk.
  const records = recordsCache.has(key) ? recordsCache.get(key) : storage.loadRecords(file);
  const fy = records.profile?.financialYear || getCurrentFinancialYear();
  const summary =
    prod === "suite"
      ? suite.summariseYear(records, profileFor(records, fy))
      : summariseYear(records, profileFor(records, fy));
  if (prod !== "suite") applyHistoricalRates(summary, records, fy);
  finaliseSummary(summary, records, profileFor(records, fy), prod === "suite" ? "suite" : "haulage");
  return {
    user: auth.getUser(username),
    profile: records.profile || {},
    counts: {
      expenses: (records.expenses || []).length,
      income: (records.income || []).length,
      receipts: (records.receipts || []).length,
    },
    totals: {
      financialYear: fy,
      grossIncome: summary.income?.assessableTotal ?? 0,
      deductibleExpenses: summary.expenses?.deductibleTotal ?? 0,
      netTaxableIncome: summary.taxEstimate?.taxableIncome ?? 0,
      estimatedTax: summary.taxEstimate?.totalTax ?? 0,
    },
  };
}

api.get("/admin/scan-stats", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  let tesseract = "unavailable";
  let tesseractError = "";
  try {
    await warmLocalOcrWorker();
    tesseract = "ready";
  } catch (err) {
    tesseract = "error";
    tesseractError = String((err && err.message) || err).slice(0, 160);
  }
  const heic = await probeHeicConverter();
  res.json({
    ...scanStats(),
    engines: {
      vision: Boolean(process.env.OPENAI_API_KEY),
      visionEnv: "OPENAI_API_KEY",
      visionNote:
        "Set OPENAI_API_KEY on this Render service to read faded thermal photos with the vision model. Without it, only local Tesseract runs.",
      tesseract,
      tesseractError,
      heic: heic.heic,
      heicError: heic.heicError,
      abr: Boolean(process.env.ABR_GUID),
    },
  });
});

api.get("/admin/users", (req, res) => {
  if (!requireAdmin(req, res)) return;
  auth.ensurePrimaryAdmin();
  const users = auth.listUsers().map((u) => {
    try {
      const snap = userRecordsSummary(u.username, req);
      return { ...u, counts: snap.counts, totals: snap.totals, profileName: snap.profile.name || "" };
    } catch (err) {
      return { ...u, counts: { expenses: 0, income: 0, receipts: 0 }, totals: null, error: err.message };
    }
  });
  res.json({ users, admin: auth.getUser(req.user) });
});

api.get("/admin/users/:username", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const loaded = loadTargetUserRecords(req.params.username, req);
  if (!loaded) {
    res.status(404).json({ error: "User not found." });
    return;
  }
  const { user: target, records } = loaded;
  const fy = req.query.financialYear || records.profile?.financialYear || getCurrentFinancialYear();

  const receipts = (records.receipts || []).map((r) => ({
    id: r.id,
    filename: r.filename,
    mimeType: r.mimeType,
    createdAt: r.createdAt,
    linkedExpenseId: r.linkedExpenseId || null,
    linkedIncomeId: r.linkedIncomeId || null,
    hasImage: Boolean(r.imagePath),
  }));

  const includeDeleted = String(req.query.includeDeleted || "") === "1";
  const expenses = includeDeleted
    ? records.expenses || []
    : withActiveLedger(records).expenses || [];
  const income = includeDeleted ? records.income || [] : withActiveLedger(records).income || [];
  const deletedExpenses = (records.expenses || []).filter((e) => isDeleted(e));
  const deletedIncome = (records.income || []).filter((i) => isDeleted(i));

  const targetRecord = auth.getUserRecord(target.username);
  res.json({
    user: target,
    account: adminAssist.adminAccountStatus(target.username),
    entitlements: entitlements.resolveEntitlements(targetRecord, records),
    profile: records.profile || {},
    expenses,
    income,
    deletedExpenses,
    deletedIncome,
    receipts,
    carTrips: (() => {
      carTrips.ensureCarTrips(records);
      return includeDeleted
        ? records.carTrips || []
        : (records.carTrips || []).filter((t) => t && !t.deletedAt);
    })(),
    vendors: storage.listVendors(records),
    history: recordsHistory.listSnapshots(target.username, { limit: 20 }),
    summary: summariseFor(req, withActiveLedger(records), profileFor(records, fy)),
  });
});

/** Admin: dry-run or apply junk-vendor repairs from attached receipt scans. */
api.post("/admin/users/:username/repair-vendors", async (req, res, next) => {
  try {
    if (!requireAdmin(req, res)) return;
    const loaded = loadTargetUserRecords(req.params.username, req);
    if (!loaded) {
      res.status(404).json({ error: "User not found." });
      return;
    }
    const body = req.body || {};
    const dryRun = body.dryRun !== false; // default preview for admin safety
    const reOcr = Boolean(body.reOcr);
    const limit = Math.max(0, Math.min(500, Number(body.limit) || 0));
    const result = await repairVendorsFromScans(loaded.records, {
      openai,
      dryRun,
      reOcr,
      limit,
    });
    loaded.records.meta = loaded.records.meta || {};
    loaded.records.meta.vendorRepairV1 = true;
    if (!dryRun) {
      persistTarget(loaded, {
        reason: "admin-vendor-repair",
        actor: req.user,
      });
    }
    res.json(result);
  } catch (err) {
    next(err);
  }
});

/** Admin: unlock reconciled ledger rows for a driver. */
api.post("/admin/users/:username/:type(expenses|income)/unreconcile", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const loaded = loadTargetUserRecords(req.params.username, req);
  if (!loaded) {
    res.status(404).json({ error: "User not found." });
    return;
  }
  const type = req.params.type === "income" ? "income" : "expense";
  const result = unreconcileEntries(loaded.records, type, (req.body && req.body.ids) || [], {
    username: sessionUsername(req),
  });
  if (result.updated.length) {
    persistTarget(loaded, { reason: "admin-unreconcile", actor: sessionUsername(req) });
  }
  res.json({ ok: true, updated: result.updated.length, notFound: result.notFound });
});

/** Admin: restore soft-deleted ledger rows for a driver. */
api.post("/admin/users/:username/:type(expenses|income)/restore", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const loaded = loadTargetUserRecords(req.params.username, req);
  if (!loaded) {
    res.status(404).json({ error: "User not found." });
    return;
  }
  const type = req.params.type === "income" ? "income" : "expense";
  const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids : [];
  const restored = [];
  const errors = [];
  for (const id of ids) {
    const result = restoreEntry(loaded.records, type, id, { username: sessionUsername(req) });
    if (result.ok) restored.push(result.entry);
    else errors.push({ id, error: result.error, code: result.code });
  }
  if (restored.length) {
    persistTarget(loaded, { reason: "admin-restore-entry", actor: sessionUsername(req) });
  }
  res.json({ ok: true, restored: restored.length, entries: restored, errors });
});

/** Admin: force soft-delete (including reconciled) for cleanup. */
api.post("/admin/users/:username/:type(expenses|income)/soft-delete", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const loaded = loadTargetUserRecords(req.params.username, req);
  if (!loaded) {
    res.status(404).json({ error: "User not found." });
    return;
  }
  const type = req.params.type === "income" ? "income" : "expense";
  const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids : [];
  const deleted = [];
  const errors = [];
  for (const id of ids) {
    const result = softDeleteEntry(loaded.records, type, id, {
      username: sessionUsername(req),
      force: true,
    });
    if (result.ok) deleted.push(result.entry);
    else errors.push({ id, error: result.error, code: result.code });
  }
  if (deleted.length) {
    persistTarget(loaded, { reason: "admin-soft-delete", actor: sessionUsername(req) });
  }
  res.json({ ok: true, deleted: deleted.length, entries: deleted, errors });
});

/** Admin: move selected expenses ↔ income (soft-delete source, create opposite row). */
api.post("/admin/users/:username/:type(expenses|income)/move", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const loaded = loadTargetUserRecords(req.params.username, req);
  if (!loaded) {
    res.status(404).json({ error: "User not found." });
    return;
  }
  const fromType = req.params.type === "income" ? "income" : "expense";
  const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids : [];
  if (!ids.length) {
    res.status(400).json({ error: "Select one or more entries to move." });
    return;
  }
  const result = moveEntries(loaded.records, fromType, ids, {
    username: sessionUsername(req),
  });
  if (result.movedCount) {
    persistTarget(loaded, { reason: "admin-move-entry", actor: sessionUsername(req) });
  }
  const toType = fromType === "expense" ? "income" : "expense";
  res.json({
    ok: true,
    moved: result.movedCount,
    toType,
    entries: result.moved.map((m) => m.to),
    errors: result.errors,
  });
});

/** Admin: reconcile ledger rows on a driver's behalf. */
api.post("/admin/users/:username/:type(expenses|income)/reconcile", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const loaded = loadTargetUserRecords(req.params.username, req);
  if (!loaded) {
    res.status(404).json({ error: "User not found." });
    return;
  }
  const type = req.params.type === "income" ? "income" : "expense";
  const result = reconcileEntries(loaded.records, type, (req.body && req.body.ids) || [], {
    username: sessionUsername(req),
  });
  if (result.updated.length) {
    persistTarget(loaded, { reason: "admin-reconcile", actor: sessionUsername(req) });
  }
  res.json({ ok: true, updated: result.updated.length, notFound: result.notFound });
});

/** Admin: edit a driver's expense/income row (overrides locks). */
api.put("/admin/users/:username/:type(expenses|income)/:id", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const loaded = loadTargetUserRecords(req.params.username, req);
  if (!loaded) {
    res.status(404).json({ error: "User not found." });
    return;
  }
  const isIncome = req.params.type === "income";
  const type = isIncome ? "income" : "expense";
  const entry = findEntry(loaded.records, type, req.params.id);
  if (!entry) {
    res.status(404).json({ error: "Entry not found." });
    return;
  }
  // Unlock first so a mistaken reconcile does not block the correction.
  if (entry.reconciled) {
    unreconcileEntries(loaded.records, type, [req.params.id], {
      username: sessionUsername(req),
    });
  }
  if (isDeleted(entry)) {
    restoreEntry(loaded.records, type, req.params.id, { username: sessionUsername(req) });
  }
  const updated = isIncome
    ? updateIncome(loaded.records, req.params.id, req.body || {})
    : updateExpense(loaded.records, req.params.id, req.body || {});
  if (!updated) {
    res.status(404).json({ error: "Entry not found." });
    return;
  }
  updated.adminEditedAt = new Date().toISOString();
  updated.adminEditedBy = sessionUsername(req);
  persistTarget(loaded, { reason: "admin-edit-entry", actor: sessionUsername(req) });
  res.json({ ok: true, entry: updated });
});

/** Admin: add a new expense or income row on a driver's ledger. */
api.post("/admin/users/:username/:type(expenses|income)", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const loaded = loadTargetUserRecords(req.params.username, req);
  if (!loaded) {
    res.status(404).json({ error: "User not found." });
    return;
  }
  const isIncome = req.params.type === "income";
  const body = normalizePayloadDate({ ...(req.body || {}) });
  if (!isIncome && body.category) body.category = normalizeExpenseCategoryId(body.category);
  if (isIncome && body.type) body.type = normalizeIncomeTypeId(body.type) || body.type;
  const entry = isIncome
    ? storage.addIncome(loaded.records, body)
    : addExpenseWithGst(loaded.records, body);
  entry.adminCreatedAt = new Date().toISOString();
  entry.adminCreatedBy = sessionUsername(req);
  if (isIncome) {
    attachIncomeTaxWithheld(entry, body, null);
  }
  if (!isIncome) {
    rememberVendor(loaded.records, {
      name: body.vendor || entry.vendor,
      abn: body.vendorAbn || entry.vendorAbn,
      category: body.category || entry.category,
    });
  }
  persistTarget(loaded, { reason: "admin-add-entry", actor: sessionUsername(req) });
  res.status(201).json({ ok: true, entry });
});

/** Admin: override driver profile fields. */
api.put("/admin/users/:username/profile", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const loaded = loadTargetUserRecords(req.params.username, req);
  if (!loaded) {
    res.status(404).json({ error: "User not found." });
    return;
  }
  const body = { ...(req.body || {}) };
  if (body.annualSalary != null && body.annualSalary !== "") {
    body.annualSalary = Number(body.annualSalary);
  }
  const fromSalary = getLicenceClassForSalary(
    body.annualSalary ?? loaded.records.profile?.annualSalary
  );
  const normalised = normalizeLicenceClassId(body.licenceClass);
  if (body.licenceClass !== undefined) {
    body.licenceClass = normalised || fromSalary;
  } else if (body.annualSalary != null) {
    body.licenceClass = fromSalary;
  }
  delete body.salaryBand;
  if (Object.prototype.hasOwnProperty.call(body, "cars")) {
    body.cars = normalizeCars(body.cars);
  }
  const profile = storage.updateProfile(
    loaded.records,
    hubProfile.applyProfileVehicleFields(body, loaded.records.profile || {})
  );
  persistTarget(loaded, { reason: "admin-edit-profile", actor: sessionUsername(req) });
  res.json({ ok: true, profile });
});

/** Admin: set a temporary password (clears failed logins / sessions). */
api.post("/admin/users/:username/password", (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const password = String((req.body && req.body.password) || "");
    const user = adminAssist.adminSetPassword(req.params.username, password);
    res.json({
      ok: true,
      user,
      message: "Password updated. The driver should sign in with the new password.",
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/** Admin: set / update account email. */
/** Admin: upgrade driver to Pro+ or downgrade to Free at any time. */
api.post("/admin/users/:username/plan", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const grant = String((req.body && req.body.plan) || "").toLowerCase();
  try {
    const result = auth.setPlanGrant(req.params.username, grant, {
      by: sessionUsername(req),
    });
    res.json({
      ok: true,
      user: result.user,
      entitlements: result.entitlements,
      message:
        grant === "pro_plus"
          ? `${result.user.username} upgraded to Pro+ (admin grant).`
          : `${result.user.username} downgraded to Free.`,
    });
  } catch (err) {
    const code = /not found/i.test(err.message)
      ? 404
      : /primary mod|must be/i.test(err.message)
        ? 400
        : 400;
    res.status(code).json({ error: err.message });
  }
});

api.post("/admin/users/:username/email", (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const user = adminAssist.adminSetEmail(req.params.username, (req.body && req.body.email) || "");
    res.json({ ok: true, user });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/** Admin: clear failed-login lockout. */
api.post("/admin/users/:username/clear-failed-logins", (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const user = adminAssist.adminClearFailedLogins(req.params.username);
    res.json({ ok: true, user });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/** Admin: create a password-recovery link (and email it when SMTP is set). */
api.post("/admin/users/:username/recover-link", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const recovery = adminAssist.adminCreateRecovery(req.params.username);
    const base = mail.appBaseUrl(req);
    const recoveryPath = `${base}${suite.recoveryPagePath(req)}?token=${encodeURIComponent(recovery.token)}`;
    let emailed = false;
    if (mail.mailConfigured()) {
      const sent = await mail.sendRecoveryEmail({
        to: recovery.email,
        username: recovery.username,
        resetUrl: recoveryPath,
      });
      emailed = Boolean(sent && sent.sent);
    }
    res.json({
      ok: true,
      username: recovery.username,
      email: recovery.email,
      expiresAt: recovery.expiresAt,
      emailed,
      recoveryUrl: recoveryPath,
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/** Admin: list automatic / assist snapshots for a driver. */
api.get("/admin/users/:username/history", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const target = auth.getUser(req.params.username);
  if (!target) {
    res.status(404).json({ error: "User not found." });
    return;
  }
  const snapshots = recordsHistory.listSnapshots(target.username, {
    limit: Number(req.query.limit) || 30,
  });
  res.json({ username: target.username, snapshots });
});

/** Admin: restore a driver's full records file from a snapshot. */
api.post("/admin/users/:username/history/:snapshotId/restore", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const loaded = loadTargetUserRecords(req.params.username, req);
  if (!loaded) {
    res.status(404).json({ error: "User not found." });
    return;
  }
  const snap = recordsHistory.loadSnapshotRecords(loaded.user.username, req.params.snapshotId);
  if (!snap) {
    res.status(404).json({ error: "Snapshot not found." });
    return;
  }
  // Keep a safety snapshot of the live file before overwriting.
  try {
    recordsHistory.snapshotRecords(loaded.user.username, loaded.records, {
      reason: "pre-history-restore",
      actor: sessionUsername(req),
    });
  } catch (err) {
    console.warn("pre-restore snapshot failed:", err.message);
  }

  const restored = snap.records;
  // Replace in-place so the cache reference stays valid for this process.
  for (const key of Object.keys(loaded.records)) {
    delete loaded.records[key];
  }
  Object.assign(loaded.records, restored);
  storage.saveRecords(loaded.records, loaded.file);
  try {
    recordsHistory.snapshotRecords(loaded.user.username, loaded.records, {
      reason: "admin-history-restore",
      actor: sessionUsername(req),
    });
  } catch (err) {
    console.warn("post-restore snapshot failed:", err.message);
  }
  res.json({
    ok: true,
    username: loaded.user.username,
    restoredFrom: snap.meta,
    counts: recordsHistory.summariseCounts(loaded.records),
  });
});

api.get("/admin/users/:username/receipts/:id/file", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const target = auth.getUser(req.params.username);
  if (!target) {
    res.status(404).json({ error: "User not found." });
    return;
  }
  const records = recordsCache.has(target.username)
    ? recordsCache.get(target.username)
    : storage.loadRecords(auth.recordsFileFor(target.username));
  const receipt = (records.receipts || []).find((r) => r.id === req.params.id);
  const info = receipt?.imagePath ? storage.getReceiptFileInfo(receipt.imagePath) : null;
  if (!info) {
    res.status(404).json({ error: "Receipt file not found." });
    return;
  }
  res.setHeader("Content-Type", info.mime);
  if (req.query.download) {
    const downloadName = String(receipt.filename || info.filename || "document").replace(/"/g, "");
    res.setHeader("Content-Disposition", `attachment; filename="${downloadName}"`);
  }
  res.sendFile(info.filePath);
});

api.delete("/admin/users/:username/receipts/:id", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const loaded = loadTargetUserRecords(req.params.username, req);
  if (!loaded) {
    res.status(404).json({ error: "User not found." });
    return;
  }
  const receipts = loaded.records.receipts || [];
  const idx = receipts.findIndex((r) => r.id === req.params.id);
  if (idx < 0) {
    res.status(404).json({ error: "Receipt not found." });
    return;
  }
  const receipt = receipts[idx];
  if (receipt.imagePath) {
    try {
      pdfThumbnail.deleteThumb(receipt.imagePath, storage, receipt);
    } catch (err) {
      console.warn("Admin receipt thumb delete failed:", err && err.message);
    }
    try {
      storage.deleteReceiptFile(receipt.imagePath);
    } catch (err) {
      console.warn("Admin receipt file delete failed:", err && err.message);
    }
  }
  receipts.splice(idx, 1);
  persistTarget(loaded, { reason: "admin-delete-receipt", actor: sessionUsername(req) });
  res.json({ ok: true, id: req.params.id });
});

api.all("/admin/users/:username/fuelhub", fuelhubGone);
api.all("/admin/users/:username/fuelhub/*", fuelhubGone);

// --- Admin: car trips (ATO D1) -------------------------------------------
api.post("/admin/users/:username/car-trips", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const loaded = loadTargetUserRecords(req.params.username, req);
  if (!loaded) {
    res.status(404).json({ error: "User not found." });
    return;
  }
  const result = carTrips.createTrip(loaded.records, req.body || {}, {
    username: sessionUsername(req),
  });
  if (!result.ok) {
    res.status(result.status || 400).json({ error: result.error, code: result.code });
    return;
  }
  if (result.trip.method === carTrips.METHODS.CENTS) {
    carTrips.syncCentsTripExpense(loaded.records, result.trip, {
      storageAddExpense: (recs, payload) => addExpenseWithGst(recs, payload),
    });
  }
  persistTarget(loaded, { reason: "admin-car-trip-create", actor: sessionUsername(req) });
  res.json({ ok: true, trip: result.trip });
});

api.put("/admin/users/:username/car-trips/:id", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const loaded = loadTargetUserRecords(req.params.username, req);
  if (!loaded) {
    res.status(404).json({ error: "User not found." });
    return;
  }
  const result = carTrips.updateTrip(loaded.records, req.params.id, req.body || {});
  if (!result.ok) {
    res.status(result.status || 400).json({ error: result.error, code: result.code });
    return;
  }
  persistTarget(loaded, { reason: "admin-car-trip-update", actor: sessionUsername(req) });
  res.json({ ok: true, trip: result.trip });
});

api.post("/admin/users/:username/car-trips/:id/close", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const loaded = loadTargetUserRecords(req.params.username, req);
  if (!loaded) {
    res.status(404).json({ error: "User not found." });
    return;
  }
  const result = carTrips.closeTrip(loaded.records, req.params.id, req.body || {}, {
    username: sessionUsername(req),
  });
  if (!result.ok) {
    res.status(result.status || 400).json({ error: result.error, code: result.code });
    return;
  }
  persistTarget(loaded, { reason: "admin-car-trip-close", actor: sessionUsername(req) });
  res.json({ ok: true, trip: result.trip });
});

api.post("/admin/users/:username/car-trips/reconcile", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const loaded = loadTargetUserRecords(req.params.username, req);
  if (!loaded) {
    res.status(404).json({ error: "User not found." });
    return;
  }
  const ids = (req.body && req.body.ids) || [];
  const result = carTrips.reconcileTrips(loaded.records, ids, { username: sessionUsername(req) });
  persistTarget(loaded, { reason: "admin-car-trip-reconcile", actor: sessionUsername(req) });
  res.json({ ok: true, updated: result.updated.length, trips: result.updated });
});

api.post("/admin/users/:username/car-trips/unreconcile", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const loaded = loadTargetUserRecords(req.params.username, req);
  if (!loaded) {
    res.status(404).json({ error: "User not found." });
    return;
  }
  const ids = (req.body && req.body.ids) || [];
  const result = carTrips.unreconcileTrips(loaded.records, ids, { username: sessionUsername(req) });
  persistTarget(loaded, { reason: "admin-car-trip-unreconcile", actor: sessionUsername(req) });
  res.json({ ok: true, updated: result.updated.length, trips: result.updated });
});

api.post("/admin/users/:username/car-trips/:id/soft-delete", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const loaded = loadTargetUserRecords(req.params.username, req);
  if (!loaded) {
    res.status(404).json({ error: "User not found." });
    return;
  }
  const result = carTrips.softDeleteTrip(loaded.records, req.params.id, {
    username: sessionUsername(req),
    force: true,
  });
  if (!result.ok) {
    res.status(result.code === "not_found" ? 404 : 400).json({ error: result.error, code: result.code });
    return;
  }
  carTrips.softDeleteLinkedExpense(loaded.records, result.trip, {
    softDeleteEntry,
    username: sessionUsername(req),
  });
  persistTarget(loaded, { reason: "admin-car-trip-delete", actor: sessionUsername(req) });
  res.json({ ok: true, trip: result.trip });
});

api.post("/admin/users/:username/car-trips/:id/restore", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const loaded = loadTargetUserRecords(req.params.username, req);
  if (!loaded) {
    res.status(404).json({ error: "User not found." });
    return;
  }
  const result = carTrips.restoreTrip(loaded.records, req.params.id, {
    username: sessionUsername(req),
  });
  if (!result.ok) {
    res.status(result.code === "not_found" ? 404 : 400).json({ error: result.error, code: result.code });
    return;
  }
  persistTarget(loaded, { reason: "admin-car-trip-restore", actor: sessionUsername(req) });
  res.json({ ok: true, trip: result.trip });
});


api.post("/admin/users", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const { username, password, email } = req.body || {};
  try {
    const user = auth.createUser(username, password, {}, email);
    // Seed an empty per-user records file so the profile is ready immediately.
    storage.loadRecords(auth.recordsFileFor(user.username));
    res.status(201).json({ user });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

api.delete("/admin/users/:username", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  const targetName = req.params.username;
  if (auth.usernameKey(targetName) === auth.usernameKey(req.user)) {
    res.status(400).json({ error: "You cannot delete your own primary mod account." });
    return;
  }
  try {
    const target = auth.getUser(targetName);
    if (!target) {
      res.status(404).json({ error: "User not found." });
      return;
    }
    const result = await accountDelete.wipeAccount({
      username: target.username,
      recordsCache,
      cancelBilling: true,
    });
    res.json({ ok: true, username: result.username, billing: result.billing || null });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

api.get("/admin/support-messages", (req, res) => {
  if (!requireAdmin(req, res)) return;
  res.json({
    email: support.supportInbox(productOf(req)),
    mailConfigured: mail.mailConfigured(),
    channels: {
      smtp: mail.smtpConfigured(),
      resend: mail.resendConfigured(),
    },
    messages: support.listMessages(100),
  });
});

// --- Full-store backups (primary mod) ------------------------------------
api.get("/admin/backups", (req, res) => {
  if (!requireAdmin(req, res)) return;
  res.json({
    status: backup.getStatus(),
    backups: backup.listBackups(),
  });
});

api.post("/admin/backups", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const result = await backup.createBackup({
      reason: "manual",
      actor: req.user,
      flushFn: flushAllCachedRecordsToDisk,
    });
    notifyBackupComplete(result).catch(() => {});
    res.status(201).json({ backup: result });
  } catch (err) {
    const status = err.code === "BACKUP_BUSY" ? 409 : 500;
    res.status(status).json({ error: err.message });
  }
});

api.get("/admin/backups/:id/download", (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const file = backup.getBackupFile(req.params.id);
    res.setHeader("Content-Type", "application/gzip");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${file.filename}"`
    );
    res.sendFile(file.path);
  } catch (err) {
    const status = err.code === "NOT_FOUND" || /Invalid backup id/i.test(err.message) ? 404 : 500;
    res.status(status).json({ error: err.message });
  }
});

api.post("/admin/backups/:id/restore", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const result = await backup.restoreBackup(req.params.id, {
      confirm: req.body && req.body.confirm,
      flushFn: flushAllCachedRecordsToDisk,
    });
    clearRecordsCache();
    res.json({ ok: true, ...result });
  } catch (err) {
    let status = 500;
    if (err.code === "CONFIRM_REQUIRED") status = 400;
    else if (err.code === "BACKUP_BUSY") status = 409;
    else if (err.code === "NOT_FOUND" || /Invalid backup id/i.test(err.message)) status = 404;
    res.status(status).json({ error: err.message });
  }
});

// --- Reference data ------------------------------------------------------
api.get("/standards", (req, res) => {
  if (productOf(req) === "suite") {
    const records = getRecords(req);
    const entity = suite.normalizeEntityType(
      (req.query.entityType || req.query.driverType || records.profile?.entityType || records.profile?.driverType)
    );
    res.json(suite.standards(entity));
    return;
  }
  res.json({
    categories: listMenuCategories(),
    specialClaimCategories: listSpecialClaimCategories(),
    categoryGroups: listMenuCategoryGroups(),
    incomeTypes: listMenuIncomeTypes(),
    driverTypes: presentDriverTypes(),
    licenceClasses: listLicenceClasses(),
    workCombinations: hubProfile.listWorkCombinations(),
    driverRoleDefaults: listDriverRoleDefaults(),
    financialYear: getCurrentFinancialYear(),
  });
});

// Predictive employer names for the Profile "Employer" field (open to guests).
api.get("/employers", (req, res) => {
  const q = String(req.query.q || req.query.query || "");
  const limit = Number(req.query.limit) || 12;
  if (productOf(req) === "suite") {
    res.json({
      query: q,
      employers: suite.searchEmployers(q, { limit }),
    });
    return;
  }
  res.json({
    query: q,
    employers: searchTransportEmployers(q, { limit }),
  });
});

api.get("/occupations", (req, res) => {
  const q = String(req.query.q || req.query.query || "");
  const limit = Number(req.query.limit) || 20;
  if (productOf(req) !== "suite") {
    res.json({ query: q, occupations: [] });
    return;
  }
  res.json({
    query: q,
    occupations: suite.searchOccupations(q, { limit }),
  });
});

api.get("/driver-role-defaults", (req, res) => {
  if (productOf(req) === "suite") {
    const type = String(req.query.driverType || req.query.type || req.query.entityType || "");
    if (type) {
      return res.json({ default: suite.getEntityDefaults(type) });
    }
    return res.json({ defaults: suite.listEntityDefaults() });
  }
  const type = String(req.query.driverType || req.query.type || "");
  if (type) {
    const one = getDriverRoleDefaults(type);
    if (!one) return res.status(404).json({ error: "Unknown driver type" });
    return res.json({ default: one });
  }
  res.json({ defaults: listDriverRoleDefaults() });
});

api.get("/records", (req, res) => {
  const full = getRecords(req);
  const descBackfill = backfillIncomeDescriptions(full);
  const overnightBackfill = backfillOvernightDays(full);
  const recCatch = catchUpRecurring(req, full);
  const incomeAbnBackfill =
    productOf(req) === "suite" ? suite.backfillSuiteIncomeAbn(full) : { updated: 0 };
  if (
    descBackfill.updated > 0 ||
    overnightBackfill.updated > 0 ||
    recCatch.created.length ||
    incomeAbnBackfill.updated > 0
  ) {
    persist(req);
  }
  const records = withActiveLedger(full);
  const activeIncome = records.income || [];
  const activeExpenses = records.expenses || [];
  const receipts = (records.receipts || [])
    .filter((r) => r && !r.deletedAt)
    .map((r) => {
    const base = {
      ...r,
      hasImage: Boolean(r.imagePath),
      fileAvailable: receiptImageServe.fileAvailable(r.imagePath, storage),
      dataUrl: undefined,
      ocrResult: slimOcrResultForList(r.ocrResult),
    };
    // Gallery can show scans before Approve — flag orphans for the UI.
    base.awaitingConfirm = isAwaitingConfirm(base);
    base.missingLinkedLedger = isMissingLinkedLedger(base, activeIncome, activeExpenses);
    return base;
  });
  carTrips.ensureCarTrips(full);
  const trips = (full.carTrips || []).filter((t) => t && !t.deletedAt);
  res.json({
    ...records,
    carTrips: trips,
    carClaimMethod: carTrips.normalizeMethod(
      (full.profile && full.profile.carClaimMethod) || carTrips.METHODS.CENTS
    ),
    carCentsPreview: carTrips.centsClaimPreview(
      full,
      (records.profile && records.profile.financialYear) || getCurrentFinancialYear()
    ),
    receipts,
    vendors: storage.listVendors(full),
    recurringExpenses: recurringExpenses.listActive(full).map((t) => recurringExpenses.presentTemplate(t)),
  });
});

// --- Profile -------------------------------------------------------------
api.put("/profile", (req, res) => {
  const records = getRecords(req);
  const body = { ...(req.body || {}) };
  if (body.annualSalary != null && body.annualSalary !== "") {
    body.annualSalary = Number(body.annualSalary);
  }
  if (productOf(req) === "suite") {
    if (Object.prototype.hasOwnProperty.call(body, "cars")) {
      body.cars = normalizeCars(body.cars);
    }
    if (Object.prototype.hasOwnProperty.call(body, "carClaimMethod")) {
      body.carClaimMethod = carTrips.normalizeMethod(body.carClaimMethod);
    }
    const merged = suite.applySuiteProfile(body, records.profile || {});
    const plus = resolveReqEntitlements(req);
    if (Object.prototype.hasOwnProperty.call(body, "extraEntities")) {
      if (plus.isProPlus) {
        suite.extraEntity.applyExtraEntities(merged, body.extraEntities, { replace: true });
      } else {
        suite.extraEntity.ensureExtraEntities(merged);
      }
    }
    if (Object.prototype.hasOwnProperty.call(body, "activeEntityId")) {
      merged.activeEntityId = body.activeEntityId;
      suite.extraEntity.ensureExtraEntities(merged);
    }
    const profile = storage.updateProfile(records, merged);
    persist(req);
    res.json({ profile, hubProfile: null, product: "gotax" });
    return;
  }
  // Licence class (LR/MR → MC) follows annual salary when omitted or invalid.
  const fromSalary = getLicenceClassForSalary(body.annualSalary ?? records.profile?.annualSalary);
  const normalised = normalizeLicenceClassId(body.licenceClass);
  body.licenceClass = normalised || fromSalary;
  // Drop legacy Band 1/2/3 UI field if a client still posts it — ATO travel
  // bands are derived from salary in the tax calculator, not stored here.
  delete body.salaryBand;
  // Work-car presets (Car Expenses) — validate shape before merge.
  if (Object.prototype.hasOwnProperty.call(body, "cars")) {
    body.cars = normalizeCars(body.cars);
  }
  if (Object.prototype.hasOwnProperty.call(body, "carClaimMethod")) {
    body.carClaimMethod = carTrips.normalizeMethod(body.carClaimMethod);
  }
  const merged = hubProfile.applyProfileVehicleFields(body, records.profile || {});
  const profile = storage.updateProfile(records, merged);
  const hub = hubProfile.presentHubProfile(req.user ? auth.getUser(req.user) : null, records);
  persist(req);
  res.json({ profile, hubProfile: hub });
});


// --- Car trips (ATO D1 cents/km + logbook) --------------------------------
api.get("/car-trips", (req, res) => {
  const records = getRecords(req);
  carTrips.ensureCarTrips(records);
  const includeDeleted = String(req.query.includeDeleted || "") === "1";
  const list = includeDeleted
    ? records.carTrips || []
    : (records.carTrips || []).filter((t) => t && !t.deletedAt);
  const fy = req.query.financialYear || records.profile?.financialYear || getCurrentFinancialYear();
  res.json({
    trips: list,
    method: carTrips.normalizeMethod(records.profile?.carClaimMethod),
    help: {
      cents_per_km: carTrips.ATO_CENTS_HELP,
      logbook: carTrips.ATO_LOGBOOK_HELP,
    },
    centsPreview: carTrips.centsClaimPreview(records, fy),
  });
});

api.post("/car-trips", (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Log in before recording car trips." });
    return;
  }
  const records = getRecords(req);
  const body = { ...(req.body || {}) };
  if (!body.method && records.profile && records.profile.carClaimMethod) {
    body.method = records.profile.carClaimMethod;
  }
  const result = carTrips.createTrip(records, body, { username: sessionUsername(req) });
  if (!result.ok) {
    res.status(result.status || 400).json({ error: result.error, code: result.code });
    return;
  }
  if (result.trip.method === carTrips.METHODS.CENTS) {
    carTrips.syncCentsTripExpense(records, result.trip, {
      storageAddExpense: (recs, payload) => addExpenseWithGst(recs, payload),
    });
  }
  persist(req);
  res.json({ trip: result.trip });
});

api.post("/car-trips/:id/destinations", (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Log in before updating car trips." });
    return;
  }
  const records = getRecords(req);
  const result = carTrips.addDestination(records, req.params.id, req.body || {});
  if (!result.ok) {
    res.status(result.status || 400).json({ error: result.error, code: result.code });
    return;
  }
  persist(req);
  res.json({ trip: result.trip });
});

api.post("/car-trips/:id/close", (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Log in before closing car trips." });
    return;
  }
  const records = getRecords(req);
  const result = carTrips.closeTrip(records, req.params.id, req.body || {}, {
    username: sessionUsername(req),
  });
  if (!result.ok) {
    res.status(result.status || 400).json({ error: result.error, code: result.code });
    return;
  }
  persist(req);
  res.json({ trip: result.trip });
});

api.put("/car-trips/:id", (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Log in before editing car trips." });
    return;
  }
  const records = getRecords(req);
  const result = carTrips.updateTrip(records, req.params.id, req.body || {});
  if (!result.ok) {
    res.status(result.status || 400).json({ error: result.error, code: result.code });
    return;
  }
  if (result.trip.method === carTrips.METHODS.CENTS && result.trip.status === "closed") {
    carTrips.syncCentsTripExpense(records, result.trip, {
      storageAddExpense: (recs, payload) => addExpenseWithGst(recs, payload),
      storageUpdate: (recs, id, patch) => updateExpense(recs, id, patch),
    });
  }
  persist(req);
  res.json({ trip: result.trip });
});

api.post("/car-trips/reconcile", (req, res) => {
  const records = getRecords(req);
  const ids = (req.body && req.body.ids) || [];
  const result = carTrips.reconcileTrips(records, ids, { username: sessionUsername(req) });
  if (result.updated.length) {
    for (const trip of result.updated) {
      if (trip.expenseId) {
        reconcileEntries(records, "expense", [trip.expenseId], {
          username: sessionUsername(req),
        });
      }
    }
    persist(req);
  }
  res.json({
    ok: true,
    updated: result.updated.length,
    skipped: result.skipped,
    notFound: result.notFound,
    trips: result.updated,
  });
});

api.post("/car-trips/unreconcile", (req, res) => {
  const records = getRecords(req);
  const ids = (req.body && req.body.ids) || [];
  const result = carTrips.unreconcileTrips(records, ids, { username: sessionUsername(req) });
  if (result.updated.length) persist(req);
  res.json({ ok: true, updated: result.updated.length, trips: result.updated });
});

api.delete("/car-trips/:id", (req, res) => {
  const records = getRecords(req);
  const result = carTrips.softDeleteTrip(records, req.params.id, {
    username: sessionUsername(req),
  });
  if (!result.ok) {
    const status = result.code === "reconciled" ? 409 : result.code === "not_found" ? 404 : 400;
    res.status(status).json({ ok: false, error: result.error, code: result.code });
    return;
  }
  carTrips.softDeleteLinkedExpense(records, result.trip, {
    softDeleteEntry,
    username: sessionUsername(req),
  });
  persist(req);
  res.json({ ok: true, softDeleted: true, trip: result.trip });
});

api.post("/car-trips/:id/restore", (req, res) => {
  const records = getRecords(req);
  const result = carTrips.restoreTrip(records, req.params.id, {
    username: sessionUsername(req),
  });
  if (!result.ok) {
    res.status(result.code === "not_found" ? 404 : 400).json({ ok: false, error: result.error, code: result.code });
    return;
  }
  if (result.trip.expenseId) {
    restoreEntry(records, "expense", result.trip.expenseId, {
      username: sessionUsername(req),
    });
  }
  persist(req);
  res.json({ ok: true, trip: result.trip });
});


// --- Summary / report / forecast ----------------------------------------
api.get("/summary", (req, res) => {
  const records = getActiveRecords(req);
  const fy = req.query.financialYear || records.profile.financialYear;
  const summary = summariseFor(req, records, profileFor(records, fy));
  // Visual-only doughnut totals from uploaded remittance / payslip PAYG lines.
  summary.payslipTaxVisual = payslipTaxVisualFromRecords(records, fy, {
    getFinancialYearForDate,
  });
  res.json(summary);
});

api.get("/report", (req, res) => {
  const raw = getActiveRecords(req);
  const records = productOf(req) === "suite" ? scopedSuiteRecords(raw) : raw;
  const fy = req.query.financialYear || records.profile.financialYear;
  const profile = profileFor(records, fy);
  const report =
    productOf(req) === "suite"
      ? suite.decorateAccountantReport(suite.buildAccountantReport(records, profile))
      : decorateAccountantReport(buildAccountantReport(records, profile), profile);
  if (productOf(req) === "suite") {
    report.summary = suite.summariseYear(records, profile);
  } else {
    applyHistoricalRates(report.summary, records, fy);
    report.hubGstRegistration = buildHubGstTracker(records, fy);
  }
  finaliseSummary(report.summary, records, profile, productOf(req) === "suite" ? "suite" : "haulage");
  stampReport(report, profile, productOf(req));
  attachLodgementBrief(report, records, profile, {
    product: productOf(req),
    entitlements: resolveReqEntitlements(req),
  });
  res.json(report);
});

// GoTaxation Hub Pro: read-only FY receipt audit before accountant pack export.
api.get("/eofy-audit", (req, res) => {
  if (productOf(req) === "suite") {
    res.status(404).json({ error: "Not found" });
    return;
  }
  if (!req.user) {
    res.status(401).json({
      error: "Log in to your profile to run the EOFY pre-lodgement receipt audit.",
    });
    return;
  }
  if (!assertProFeature(req, res, "eofy_audit")) return;
  const records = getActiveRecords(req);
  const fy = req.query.financialYear || (records.profile && records.profile.financialYear);
  const audit = buildHubEofyAudit(records, { financialYear: fy, quarter: req.query.quarter });
  audit.tollDedup = buildHubTollDedup(records, { financialYear: fy });
  res.json(audit);
});

api.get("/toll-dedup", (req, res) => {
  if (productOf(req) === "suite") {
    res.status(404).json({ error: "Not found" });
    return;
  }
  if (!req.user) {
    res.status(401).json({
      error: "Log in to your profile to run the toll and road-charge deduplicator.",
    });
    return;
  }
  if (!assertProFeature(req, res, "toll_dedup")) return;
  const records = getActiveRecords(req);
  const fy = req.query.financialYear || (records.profile && records.profile.financialYear);
  res.json(buildHubTollDedup(records, { financialYear: fy }));
});

api.post("/toll-dedup/review", (req, res) => {
  if (productOf(req) === "suite") {
    res.status(404).json({ error: "Not found" });
    return;
  }
  if (!req.user) {
    res.status(401).json({ error: "Log in to mark a toll flag as reviewed." });
    return;
  }
  if (!assertProFeature(req, res, "toll_dedup")) return;
  const flagId = String((req.body && req.body.flagId) || "").trim();
  if (!flagId) {
    res.status(400).json({ error: "flagId is required." });
    return;
  }
  const records = getRecords(req);
  const fy = (req.body && req.body.financialYear) || (records.profile && records.profile.financialYear);
  const before = buildHubTollDedup(records, { financialYear: fy });
  if (!before.flags.some((flag) => flag.id === flagId)) {
    res.status(404).json({ error: "That toll flag is not on this year's ledger." });
    return;
  }
  markTollDedupReviewed(records, flagId, req.user);
  persist(req, { reason: "toll-dedup-review", actor: req.user });
  res.json(buildHubTollDedup(records, { financialYear: fy }));
});

// Accountant-ready EOFY ledger as a downloadable PDF (Pro).
api.get("/report.pdf", (req, res) => {
  if (!assertProFeature(req, res, "pdf")) return;
  const raw = getActiveRecords(req);
  const records = productOf(req) === "suite" ? scopedSuiteRecords(raw) : raw;
  const fy = req.query.financialYear || records.profile.financialYear;
  const profile = profileFor(records, fy);
  const report =
    productOf(req) === "suite"
      ? suite.decorateAccountantReport(suite.buildAccountantReport(records, profile))
      : decorateAccountantReport(buildAccountantReport(records, profile), profile);
  if (productOf(req) === "suite") {
    report.summary = suite.summariseYear(records, profile);
  } else {
    applyHistoricalRates(report.summary, records, fy);
  }
  finaliseSummary(report.summary, records, profile, productOf(req) === "suite" ? "suite" : "haulage");
  stampReport(report, profile, productOf(req));
  attachLodgementBrief(report, records, profile, {
    product: productOf(req),
    entitlements: resolveReqEntitlements(req),
  });
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="${eofyPdfBasename(productOf(req), fy)}"`
  );
  const doc = buildReportPdf(report, records, fy);
  doc.pipe(res);
  doc.end();
});

api.get("/forecast", (req, res) => {
  if (!assertProFeature(req, res, "forecast")) return;
  const records = getActiveRecords(req);
  const manual = {
    mode: req.query.mode,
    projectedIncome: req.query.projectedIncome,
    projectedDeductions: req.query.projectedDeductions,
  };
  const forecast =
    productOf(req) === "suite"
      ? suite.buildForecast(records, records.profile, manual)
      : buildForecast(records, records.profile, manual);
  if (productOf(req) !== "suite" && forecast) {
    const fyDays = daysElapsedInFinancialYear(
      forecast.financialYear || (records.profile && records.profile.financialYear)
    );
    forecast.yearProgress = {
      ...(forecast.yearProgress || {}),
      daysElapsed: fyDays.elapsed,
      daysTotal: fyDays.total,
      percentComplete: fyDays.total > 0 ? Math.round((fyDays.elapsed / fyDays.total) * 10000) / 100 : 0,
    };
    if (forecast.projected) {
      const taxable = Number(forecast.projected.taxableIncome) || 0;
      const medicare = medicareLevyForYear(taxable, forecast.financialYear);
      const incomeTax = Number(forecast.projected.incomeTax) || 0;
      forecast.projected.medicareLevy = medicare;
      forecast.projected.totalTax = Math.round((incomeTax + medicare) * 100) / 100;
      forecast.projected.netAfterTax = Math.round(((Number(forecast.projected.income) || 0) - forecast.projected.totalTax) * 100) / 100;
    }
    if (forecast.yearToDate && records.profile) {
      const summary = summariseFor(req, records, records.profile);
      if (summary && summary.taxEstimate) forecast.yearToDate.estimatedTax = summary.taxEstimate.totalTax;
    }
  }
  const fy =
    (req.query.fy && String(req.query.fy)) ||
    (req.query.financialYear && String(req.query.financialYear)) ||
    (records.profile && records.profile.financialYear) ||
    forecast.financialYear;
  const backfilled = backfillOvernightDays(records);
  if (backfilled.updated > 0) persist(req);
  forecast.overnightDays =
    productOf(req) === "suite"
      ? suite.summariseOvernightDays(records, records.profile, fy)
      : summariseOvernightDays(records, records.profile, fy);
  forecast.profilePace = profilePace(
    records.profile || {},
    forecast.yearToDate && forecast.yearToDate.income
  );
  const paceProfile = profileFor(records, fy);
  const paceSummary = summariseFor(req, records, paceProfile);
  const paceProduct = productOf(req);
  forecast.atoReturn = rollupAtoReturn(
    applyAtoReturnLabels(paceSummary, {
      product: paceProduct,
      entity: entityFromProfile(paceProfile, paceProduct, paceSummary),
    })
  );
  res.json(forecast);
});

/** LAFHA / Travel allowance days claimed vs FY length (planning snapshot). */
api.get("/overnight-days", (req, res) => {
  const raw = getActiveRecords(req);
  const records = productOf(req) === "suite" ? scopedSuiteRecords(raw) : raw;
  const fy =
    (req.query.fy && String(req.query.fy)) ||
    (req.query.financialYear && String(req.query.financialYear)) ||
    undefined;
  const backfilled = backfillOvernightDays(records);
  if (backfilled.updated > 0) persist(req);
  const summary =
    productOf(req) === "suite"
      ? suite.summariseOvernightDays(records, records.profile, fy)
      : summariseOvernightDays(records, records.profile, fy);
  summary.backfill = backfilled;
  res.json(summary);
});

// --- Billing / freemium -------------------------------------------------
api.get("/billing/entitlements", (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Sign in to view your plan." });
    return;
  }
  res.json({
    entitlements: resolveReqEntitlements(req),
    stripeConfigured: billingStripe.stripeConfigured(),
    trialOffer: auth.getTrialOfferStatus(productOf(req)),
  });
});

/** Public: signup plan copy (new profiles start on Free). */
api.get("/billing/trial", (req, res) => {
  res.json(auth.getTrialOfferStatus(productOf(req)));
});

/** @deprecated Alias of /billing/trial (older clients). */
api.get("/billing/founding", (req, res) => {
  res.json(auth.getTrialOfferStatus(productOf(req)));
});

api.post("/billing/checkout", async (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Sign in to upgrade." });
    return;
  }
  try {
    const user = auth.getUserRecord(req.user);
    const interval = billingStripe.normaliseInterval(
      (req.body && (req.body.interval || req.body.planInterval)) || "month"
    );
    const plan = entitlements.normalizeCheckoutPlan(
      (req.body && (req.body.plan || req.body.tier)) || "pro"
    );
    billingProviders.hydrateProviders(user);
    billingProviders.assertCanPurchase(user, "stripe");
    const result = await billingStripe.createCheckoutSession({
      user,
      req,
      interval,
      plan,
      product: productOf(req),
      homePath: suite.publicHomePath(req),
      saveCustomerId: (customerId) => {
        auth.updateBilling(req.user, {
          stripeCustomerId: customerId,
          planUpdatedAt: new Date().toISOString(),
        });
      },
    });
    res.json(result);
  } catch (err) {
    const code = err && err.code;
    const status =
      code === "STRIPE_NOT_CONFIGURED" ? 503 : code === "EMAIL_REQUIRED" || code === "DOUBLE_BILLING" ? 400 : 400;
    res.status(status).json({ error: err.message, code: code || "CHECKOUT_FAILED" });
  }
});

api.post("/billing/portal", async (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Sign in to manage billing." });
    return;
  }
  try {
    const user = auth.getUserRecord(req.user);
    const result = await billingStripe.createPortalSession({
      user,
      req,
      homePath: suite.publicHomePath(req),
    });
    res.json(result);
  } catch (err) {
    const code = err && err.code;
    const status =
      code === "STRIPE_NOT_CONFIGURED" || code === "NO_CUSTOMER" ? 400 : 400;
    res.status(status).json({ error: err.message, code: code || "PORTAL_FAILED" });
  }
});

/** Cancel Pro at period end — benefits stay until currentPeriodEnd. */
api.post("/billing/cancel", async (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Sign in to cancel your subscription." });
    return;
  }
  try {
    const user = auth.getUserRecord(req.user);
    const result = await billingStripe.cancelSubscriptionAtPeriodEnd({ user });
    auth.updateBilling(req.user, {
      cancelAtPeriodEnd: user.cancelAtPeriodEnd,
      currentPeriodEnd: user.currentPeriodEnd,
      subscriptionStatus: user.subscriptionStatus,
      plan: user.plan,
      planUpdatedAt: new Date().toISOString(),
    });
    res.json({
      ...result,
      entitlements: resolveReqEntitlements(req),
      message: user.currentPeriodEnd
        ? `Pro stays active until ${new Date(user.currentPeriodEnd).toLocaleDateString("en-AU")}. After that you’ll return to Free.`
        : "Subscription will not renew. You’ll keep Pro until the end of the current billing period.",
    });
  } catch (err) {
    const code = err && err.code;
    const status =
      code === "STRIPE_NOT_CONFIGURED" || code === "NO_SUBSCRIPTION" ? 400 : 400;
    res.status(status).json({ error: err.message, code: code || "CANCEL_FAILED" });
  }
});

/** Resume auto-renewal after a scheduled cancel. */
api.post("/billing/resume", async (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Sign in to resume your subscription." });
    return;
  }
  try {
    const user = auth.getUserRecord(req.user);
    const result = await billingStripe.resumeSubscription({ user });
    auth.updateBilling(req.user, {
      cancelAtPeriodEnd: user.cancelAtPeriodEnd,
      currentPeriodEnd: user.currentPeriodEnd,
      subscriptionStatus: user.subscriptionStatus,
      plan: user.plan,
      planUpdatedAt: new Date().toISOString(),
    });
    res.json({
      ...result,
      entitlements: resolveReqEntitlements(req),
      message: "Auto-renewal is back on — your Pro plan will renew as usual.",
    });
  } catch (err) {
    const code = err && err.code;
    const status =
      code === "STRIPE_NOT_CONFIGURED" || code === "NO_SUBSCRIPTION" ? 400 : 400;
    res.status(status).json({ error: err.message, code: code || "RESUME_FAILED" });
  }
});

api.get("/billing/iap/products", (req, res) => {
  const platform = String((req.query && req.query.platform) || "").toLowerCase();
  res.json({
    ...iapProducts.catalogForProduct(productOf(req), platform || null),
    appleConfigured: billingApple.appleConfigured(),
    googleConfigured: billingGoogle.googleConfigured(),
  });
});

api.post("/billing/iap/account-token", (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Sign in to start a store purchase." });
    return;
  }
  const user = auth.getUserRecord(req.user);
  billingProviders.ensureAppAccountToken(user);
  auth.updateBilling(req.user, { appAccountToken: user.appAccountToken });
  res.json({ appAccountToken: user.appAccountToken });
});

api.post("/billing/apple/verify", async (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Sign in to verify this purchase." });
    return;
  }
  try {
    const body = req.body || {};
    const signed =
      body.signedTransaction || body.jws || body.signedTransactionInfo || "";
    const result = body.restore
      ? await billingApple.restorePurchases({
          auth,
          username: req.user,
          signedTransactions: body.signedTransactions || (signed ? [signed] : []),
          product: productOf(req),
        })
      : await billingApple.verifyAndApplyPurchase({
          auth,
          username: req.user,
          signedTransaction: signed,
          product: productOf(req),
        });
    res.json({
      ok: true,
      user: result.user,
      entitlements: resolveReqEntitlements(req),
      snapshot: result.snapshot,
    });
  } catch (err) {
    const code = err && err.code;
    const status = code === "AUTH_REQUIRED" ? 401 : code === "APPLE_NOT_CONFIGURED" ? 503 : 400;
    res.status(status).json({ error: err.message, code: code || "APPLE_VERIFY_FAILED" });
  }
});

api.post("/billing/apple/notifications", async (req, res) => {
  try {
    const signedPayload = (req.body && (req.body.signedPayload || req.body.signed_payload)) || "";
    const result = await billingApple.handleNotification({
      auth,
      signedPayload,
      product: productOf(req),
    });
    res.json(result);
  } catch (err) {
    console.warn("[billing] apple notification error:", err && err.message);
    res.status(400).json({ error: (err && err.message) || "Apple notification failed" });
  }
});

api.post("/billing/google/verify", async (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Sign in to verify this purchase." });
    return;
  }
  try {
    const body = req.body || {};
    const result = body.restore
      ? await billingGoogle.restorePurchases({
          auth,
          username: req.user,
          purchases: body.purchases || [],
          product: productOf(req),
        })
      : await billingGoogle.verifyAndApplyPurchase({
          auth,
          username: req.user,
          purchaseToken: body.purchaseToken,
          productId: body.productId,
          product: productOf(req),
        });
    res.json({
      ok: true,
      user: result.user,
      entitlements: resolveReqEntitlements(req),
      snapshot: result.snapshot,
    });
  } catch (err) {
    const code = err && err.code;
    const status = code === "AUTH_REQUIRED" ? 401 : code === "GOOGLE_NOT_CONFIGURED" ? 503 : 400;
    res.status(status).json({ error: err.message, code: code || "GOOGLE_VERIFY_FAILED" });
  }
});

api.post("/billing/google/notifications", async (req, res) => {
  try {
    const result = await billingGoogle.handleNotification({
      auth,
      req,
      product: productOf(req),
    });
    res.json(result);
  } catch (err) {
    const code = err && err.code;
    console.warn("[billing] google notification error:", err && err.message);
    res.status(code === "GOOGLE_RTDN_AUTH" ? 401 : 400).json({
      error: (err && err.message) || "Google notification failed",
    });
  }
});

// --- Expenses ------------------------------------------------------------
api.post("/expenses/preview", (req, res) => {
  const records = getRecords(req);
  const payload = normalizePayloadDate({ ...(req.body || {}) });
  if (payload.category) payload.category = normalizeExpenseCategoryId(payload.category);
  applyActiveCarWorkUse(records, payload);
  const analysis = expenseAnalysis(req, payload);
  if (payload.workUseFromCarProfile) {
    analysis.workUsePercent = Number(payload.workUsePercent);
    analysis.workUseFromCarProfile = true;
  }
  // Use the year's cents-per-km rate (from the entry's date) so the preview
  // matches how a prior-year car claim will be reconciled.
  if (payload.category === "vehicle_car" && payload.method === "cents_per_km" && payload.date) {
    const fy = getFinancialYearForDate(payload.date);
    const km = Math.min(Number(payload.kilometres) || 0, 5000);
    const deductible = Math.round(km * centsPerKmForYear(fy) * 100) / 100;
    analysis.deductibleAmount = deductible;
    analysis.cappedAmount = deductible;
  }
  res.json(analysis);
});

const DUPLICATE_LEDGER_MESSAGE =
  "possible duplicate detected, do you wish to continue with the upload?";

function blockDuplicateLedger(res, records, purpose, payload, excludeReceiptId) {
  if (!payload || payload.forceDuplicate) return false;
  const isIncome = purpose === "income";
  const vendor = isIncome
    ? payload.entity || payload.payer || payload.vendor || ""
    : payload.vendor || payload.entity || "";
  const primary = isIncome
    ? payload.grossTotal ?? payload.amount ?? payload.netPay
    : payload.amount;
  const matches = findDuplicateMatches(
    records,
    {
      date: payload.date,
      vendor,
      entity: payload.entity || vendor,
      payer: payload.payer || payload.entity || vendor,
      amount: payload.amount,
      grossTotal: payload.grossTotal,
      netPay: payload.netPay,
      taxableIncome: payload.taxableIncome,
    },
    isIncome ? "income" : "expense",
    primary,
    excludeReceiptId ? { excludeReceiptId } : undefined
  );
  if (!matches.length) return false;
  res.status(409).json({
    possibleDuplicate: true,
    code: "POSSIBLE_DUPLICATE",
    message: DUPLICATE_LEDGER_MESSAGE,
    error: DUPLICATE_LEDGER_MESSAGE,
    matches,
    ocrResult: {
      date: payload.date || null,
      vendor,
      entity: isIncome ? payload.entity || vendor : vendor,
      amount: primary,
      grossTotal: payload.grossTotal,
    },
  });
  return true;
}

api.post("/expenses", (req, res) => {
  const records = getRecords(req);
  const body = normalizePayloadDate({ ...(req.body || {}) });
  if (body.category) body.category = normalizeExpenseCategoryId(body.category);
  if (req.user) {
    const account = auth.getUserRecord(req.user) || auth.getUser(req.user);
    applyExpensePresets(body, account);
  }
  applyActiveCarWorkUse(records, body);
  delete body.workUseFromCarProfile;
  if (productOf(req) === "suite") suite.extraEntity.stampActiveEntity(records, body);
  if (blockDuplicateLedger(res, records, "expense", body)) return;
  if (recurringExpenses.wantsRecurring(body)) {
    const result = handleRecurringExpenseCreate(req, records, body);
    res.status(result.status).json(result.json);
    return;
  }
  const entry = addExpenseWithGst(records, body);
  stampManualExpenseFlags(entry, body);
  if (productOf(req) === "suite") suite.stampSuiteExpenseFromScan(entry, body, {});
  if (productOf(req) !== "suite" && (body.dieselLitres != null || body.fuelTaxCreditUse)) {
    const litres = Number(body.dieselLitres);
    if (entry.category === "fuel" && litres > 0) {
      const credit = creditFromStoredInputs({
        category: "fuel",
        dieselLitres: litres,
        date: entry.date,
        use: body.fuelTaxCreditUse || "on_road",
        fuelType: body.fuelType || entry.fuelType || "",
      });
      if (credit) {
        entry.dieselLitres = litres;
        entry.fuelTaxCreditUse = credit.use;
        entry.fuelTaxCredit = credit;
      }
    }
  }
  if (productOf(req) === "suite" && body.category === "home_office_hours") {
    const hours = Number(body.hours || body.homeOfficeHours || 0);
    if (hours > 0) entry.hours = hours;
  }
  rememberVendor(records, {
    name: body.vendor || entry.vendor,
    abn: body.vendorAbn || entry.vendorAbn,
    category: body.category || entry.category,
  });
  persist(req);
  res.json({ entry, analysis: expenseAnalysis(req, entry) });
});

api.get("/recurring-expenses", (req, res) => {
  const records = getRecords(req);
  const recCatch = catchUpRecurring(req, records);
  if (recCatch.created.length) persist(req);
  res.json({
    recurringExpenses: recurringExpenses.listActive(records).map((t) => recurringExpenses.presentTemplate(t)),
    posted: recCatch.created.length,
  });
});

api.post("/recurring-expenses/:id/stop", (req, res) => {
  const records = getRecords(req);
  const stopped = recurringExpenses.stopTemplate(records, req.params.id);
  if (!stopped) {
    res.status(404).json({ error: "Fixed cost not found." });
    return;
  }
  persist(req);
  res.json({ ok: true, recurring: recurringExpenses.presentTemplate(stopped) });
});

api.put("/expenses/:id", (req, res) => {
  const records = getRecords(req);
  const existing = findEntry(records, "expense", req.params.id);
  const gate = assertEditable(existing);
  if (!gate.ok) {
    res.status(gate.code === "not_found" ? 404 : 409).json({ error: gate.error, code: gate.code });
    return;
  }
  const body = normalizePayloadDate({ ...(req.body || {}) });
  if (body.category) body.category = normalizeExpenseCategoryId(body.category);
  const entry = updateExpense(records, req.params.id, body);
  if (productOf(req) === "suite" && entry) suite.stampSuiteExpenseFromScan(entry, { ...entry, ...body }, {});
  if (productOf(req) === "suite" && entry && (body.hours != null || body.homeOfficeHours != null)) {
    entry.hours = Number(body.hours || body.homeOfficeHours || 0);
  }
  if (productOf(req) !== "suite" && entry && (body.dieselLitres != null || body.fuelTaxCreditUse)) {
    const litres = Number(body.dieselLitres != null ? body.dieselLitres : entry.dieselLitres);
    const category = body.category || entry.category;
    if (category === "fuel" && litres > 0) {
      const credit = creditFromStoredInputs({
        category,
        dieselLitres: litres,
        date: entry.date,
        use: body.fuelTaxCreditUse || (entry.fuelTaxCredit && entry.fuelTaxCredit.use) || "on_road",
        fuelType: body.fuelType || entry.fuelType || "",
      });
      if (credit) {
        entry.dieselLitres = litres;
        entry.fuelTaxCreditUse = credit.use;
        entry.fuelTaxCredit = credit;
      } else if (body.fuelType && !/diesel|distillate/i.test(String(body.fuelType))) {
        delete entry.fuelTaxCredit;
        entry.dieselLitres = litres;
      }
    } else if (!(litres > 0)) {
      delete entry.fuelTaxCredit;
      entry.dieselLitres = body.dieselLitres != null ? body.dieselLitres : entry.dieselLitres;
    }
  }
  if (!entry) {
    res.status(404).json({ error: "Expense not found." });
    return;
  }
  rememberVendor(records, {
    name: body.vendor != null ? body.vendor : entry.vendor,
    abn: body.vendorAbn != null ? body.vendorAbn : entry.vendorAbn,
    category: body.category || entry.category,
  });
  persist(req);
  res.json({ entry, analysis: expenseAnalysis(req, entry) });
});

/** Attach a receipt photo/PDF to an unreconciled expense that has none yet. */
api.post("/expenses/:id/attach-receipt", optionalScanMultipart, (req, res) => {
  if (!req.user) {
    res.status(401).json({
      error: "Log in to your profile before attaching a receipt.",
    });
    return;
  }
  if (!assertCanUpload(req, res)) return;
  const records = getRecords(req);
  const upload = normalizeScanUpload(req);
  const result = attachReceiptToEntry(records, "expense", req.params.id, {
    dataUrl: upload.imageBase64,
    mimeType: upload.mimeType,
    filename: upload.filename,
  });
  if (!result.ok) {
    res.status(result.status || 400).json({ error: result.error, code: result.code });
    return;
  }
  persist(req);
  res.json({
    entry: result.entry,
    receipt: {
      id: result.receipt.id,
      filename: result.receipt.filename,
      mimeType: result.receipt.mimeType,
      purpose: result.receipt.purpose,
      hasImage: Boolean(result.receipt.imagePath),
    },
    analysis: expenseAnalysis(req, result.entry),
  });
});

api.post("/expenses/reconcile", (req, res) => {
  const records = getRecords(req);
  const ids = (req.body && req.body.ids) || [];
  const result = reconcileEntries(records, "expense", ids, { username: sessionUsername(req) });
  if (result.updated.length) persist(req);
  res.json({
    ok: true,
    updated: result.updated.length,
    skipped: result.skipped,
    notFound: result.notFound,
    entries: result.updated,
  });
});

function deleteOwnLedgerEntry(req, res, type) {
  const records = getRecords(req);
  const result = softDeleteEntry(records, type, req.params.id, {
    username: sessionUsername(req),
  });
  if (!result.ok) {
    const status = result.code === "reconciled" ? 409 : result.code === "not_found" ? 404 : 400;
    res.status(status).json({ ok: false, error: result.error, code: result.code });
    return;
  }
  if (!result.alreadyDeleted) persist(req);
  res.json({
    ok: true,
    softDeleted: true,
    alreadyDeleted: Boolean(result.alreadyDeleted),
  });
}

api.delete("/expenses/:id", (req, res) => {
  deleteOwnLedgerEntry(req, res, "expense");
});

/** Owner restore — soft-deleted expenses can leave gallery photos with no ledger row. */
api.post("/expenses/:id/restore", (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Log in to restore an expense." });
    return;
  }
  const records = getRecords(req);
  const result = restoreEntry(records, "expense", req.params.id, {
    username: sessionUsername(req),
  });
  if (!result.ok) {
    const status = result.code === "not_found" ? 404 : 400;
    res.status(status).json({ ok: false, error: result.error, code: result.code });
    return;
  }
  if (!result.alreadyActive) persist(req);
  res.json({ ok: true, entry: result.entry, alreadyActive: Boolean(result.alreadyActive) });
});

// --- Bank statement CSV import (review, then income / expense) -----------
api.post("/csv/preview", optionalCsvMultipart, (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Log in to import a bank statement." });
    return;
  }
  const { text, filename } = extractCsvText(req);
  const records = getRecords(req);
  const preview = csvImport.previewCsv(text, {
    records,
    filename,
    product: productOf(req),
  });
  if (!preview.ok) {
    res.status(preview.status || 400).json({
      error: preview.error,
      code: preview.code,
      headers: preview.headers,
      skipped: preview.skipped,
    });
    return;
  }
  res.json({ ...preview, ...csvMenusFor(req) });
});

api.post("/csv/import", (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Log in to import a bank statement." });
    return;
  }
  const records = getRecords(req);
  const isSuite = productOf(req) === "suite";
  const account = auth.getUserRecord(req.user) || auth.getUser(req.user);
  const entityType = isSuite
    ? suite.normalizeEntityType(records.profile?.entityType || records.profile?.driverType)
    : null;
  const result = csvImport.importRows((req.body || {}).rows, {
    records,
    addExpense: (recs, payload) => {
      const body = { ...payload };
      if (isSuite) suite.extraEntity.stampActiveEntity(recs, body);
      if (account) applyExpensePresets(body, account);
      const entry = addExpenseWithGst(recs, body);
      stampManualExpenseFlags(entry, { noReceipt: true });
      entry.source = "csv_import";
      rememberVendor(recs, {
        name: body.vendor || entry.vendor,
        category: body.category || entry.category,
      });
      return entry;
    },
    addIncome: (recs, payload) => {
      const body = sanitizeIncomeFields({ ...payload });
      if (isSuite) suite.extraEntity.stampActiveEntity(recs, body);
      const entry = storage.addIncome(recs, body);
      entry.source = "csv_import";
      return entry;
    },
    normalizeExpenseCategory: (id) =>
      isSuite ? suite.normalizeExpenseCategoryId(id) : normalizeExpenseCategoryId(id),
    normalizeIncomeType: (id) =>
      isSuite ? suite.normalizeIncomeTypeId(id, entityType) : normalizeIncomeTypeId(id),
  });
  if (!result.ok) {
    res.status(result.status || 400).json({ error: result.error, code: result.code });
    return;
  }
  if (result.imported.expenses + result.imported.income > 0) persist(req);
  res.json(result);
});

api.post("/income", (req, res) => {
  const records = getRecords(req);
  const body = normalizePayloadDate(sanitizeIncomeFields({ ...(req.body || {}) }));
  if (body.type) body.type = normalizeIncomeTypeId(body.type);
  if (productOf(req) === "suite") {
    suite.extraEntity.stampActiveEntity(records, body);
    suite.applySuiteBusinessIncomeGst(body);
  } else applyHubBusinessIncomeGst(body, records.profile || {});
  if (blockDuplicateLedger(res, records, "income", body)) return;
  const entry = storage.addIncome(records, body);
  attachTravelAllowanceToIncome(entry, body, null);
  attachIncomeTaxWithheld(entry, body, null);
  if (productOf(req) === "suite") suite.stampSuiteIncomeFromScan(entry, body, {});
  persist(req);
  res.json({ entry });
});

api.put("/income/:id", (req, res) => {
  const records = getRecords(req);
  const existing = findEntry(records, "income", req.params.id);
  const gate = assertEditable(existing);
  if (!gate.ok) {
    res.status(gate.code === "not_found" ? 404 : 409).json({ error: gate.error, code: gate.code });
    return;
  }
  const body = normalizePayloadDate(sanitizeIncomeFields({ ...(req.body || {}) }));
  if (body.type) body.type = normalizeIncomeTypeId(body.type);
  const entry = updateIncome(records, req.params.id, body);
  if (!entry) {
    res.status(404).json({ error: "Income not found." });
    return;
  }
  attachIncomeTaxWithheld(entry, body, null);
  if (productOf(req) === "suite") suite.stampSuiteIncomeFromScan(entry, { ...entry, ...body }, {});
  persist(req);
  res.json({ entry });
});

/** Attach a receipt/payslip photo/PDF to an unreconciled income row that has none yet. */
api.post("/income/:id/attach-receipt", optionalScanMultipart, (req, res) => {
  if (!req.user) {
    res.status(401).json({
      error: "Log in to your profile before attaching a receipt.",
    });
    return;
  }
  if (!assertCanUpload(req, res)) return;
  const records = getRecords(req);
  const upload = normalizeScanUpload(req);
  const result = attachReceiptToEntry(records, "income", req.params.id, {
    dataUrl: upload.imageBase64,
    mimeType: upload.mimeType,
    filename: upload.filename,
  });
  if (!result.ok) {
    res.status(result.status || 400).json({ error: result.error, code: result.code });
    return;
  }
  persist(req);
  res.json({
    entry: result.entry,
    receipt: {
      id: result.receipt.id,
      filename: result.receipt.filename,
      mimeType: result.receipt.mimeType,
      purpose: result.receipt.purpose,
      hasImage: Boolean(result.receipt.imagePath),
    },
  });
});

api.post("/income/reconcile", (req, res) => {
  const records = getRecords(req);
  const ids = (req.body && req.body.ids) || [];
  const result = reconcileEntries(records, "income", ids, { username: sessionUsername(req) });
  if (result.updated.length) persist(req);
  res.json({
    ok: true,
    updated: result.updated.length,
    skipped: result.skipped,
    notFound: result.notFound,
    entries: result.updated,
  });
});

api.delete("/income/:id", (req, res) => {
  deleteOwnLedgerEntry(req, res, "income");
});

/** Owner restore — soft-deleted income can leave gallery photos with no ledger row. */
api.post("/income/:id/restore", (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Log in to restore income." });
    return;
  }
  const records = getRecords(req);
  const result = restoreEntry(records, "income", req.params.id, {
    username: sessionUsername(req),
  });
  if (!result.ok) {
    const status = result.code === "not_found" ? 404 : 400;
    res.status(status).json({ ok: false, error: result.error, code: result.code });
    return;
  }
  if (!result.alreadyActive) persist(req);
  res.json({ ok: true, entry: result.entry, alreadyActive: Boolean(result.alreadyActive) });
});

function enrichScannedOcr(req, records, ocrResult, purpose) {
  const scanPurpose = purpose === "income" ? "income" : "expense";
  const product = productOf(req);
  applyAbnEntityPairing(ocrResult, scanPurpose);
  enrichOcrFromVendors(ocrResult, records.vendors || [], scanPurpose, product);
  if (scanPurpose !== "income") {
    const { normalizeExpenseLineItems } = require("./lib/invoice-line-normalize");
    const { repairScanFields } = require("./lib/scan-field-repair");
    normalizeExpenseLineItems(ocrResult);
    repairScanFields(ocrResult);
    applyNotGstRegistered(ocrResult);
  }
  if (scanPurpose !== "income") {
    if (req.user) {
      const account = auth.getUserRecord(req.user) || auth.getUser(req.user);
      applyOcrCategoryPreset(ocrResult, account);
    }
    if (ocrResult.suggestedCategory) {
      ocrResult.suggestedCategory = normalizeExpenseCategoryId(ocrResult.suggestedCategory);
    }
  }

  if (productOf(req) === "suite" && scanPurpose !== "income") {
    suite.repairSuiteScanLines(ocrResult);
  }
  const analyzed =
    productOf(req) === "suite"
      ? suite.analyzeScan(ocrResult, scanPurpose, records.profile)
      : analyzeScan(ocrResult, scanPurpose, records.profile);
  if (productOf(req) === "suite" && scanPurpose !== "income") {
    suite.polishSuiteExpenseScan(ocrResult, { unknownGst: false });
  }
  let componentBreakdown = analyzed.componentBreakdown;
  const breakdownKind = analyzed.breakdownKind;
  const payPeriod = analyzed.payPeriod;
  let compliance = analyzed.compliance;
  ocrResult.componentBreakdown = componentBreakdown;
  settleUnreadScan(ocrResult);
  const reshoot =
    Boolean(ocrResult.reshoot) || /too blurry\/faded to read/i.test(String(ocrResult.notes || ocrResult.ocrError || ""));
  const unreadable =
    ocrResult.ocrSource === "unreadable" ||
    reshoot ||
    /Couldn't read this receipt/i.test(String(ocrResult.notes || ocrResult.ocrError || ""));
  if (unreadable) {
    ocrResult.ocrSource = "unreadable";
    ocrResult.reshoot = reshoot;
    ocrResult.amount = null;
    ocrResult.gst = null;
    ocrResult.gstAmount = null;
    ocrResult.lineItems = [];
    ocrResult.candidateAmounts = [];
    ocrResult.date = null;
    ocrResult.dateNeedsInput = true;
    ocrResult.vendor = "";
    ocrResult.vendorNeedsInput = true;
    ocrResult.notes = reshoot ? RESHOOT_NOTE : "Couldn't read this receipt, try again or enter manually";
    compliance = {
      status: "unreadable",
      statusLabel: "Couldn't read this receipt",
      summary: ocrResult.notes,
      checks: [],
    };
    ocrResult.compliance = compliance;
  } else {
    ocrResult.compliance = compliance;
    ocrResult.notes = [compliance.summary, ocrResult.notes].filter(Boolean).join(" — ");
  }

  if (scanPurpose === "income") {
    const withheld = extractTaxWithheld(ocrResult, componentBreakdown);
    if (withheld > 0) {
      ocrResult.taxWithheld = withheld;
      ocrResult.paygWithheld = withheld;
    }
  }

  if (payPeriod) {
    ocrResult.payPeriodInfo = payPeriod;
    if (payPeriod.text && !ocrResult.payPeriod) ocrResult.payPeriod = payPeriod.text;
    const filing = [
      payPeriod.text && payPeriod.from ? `Pay period ${payPeriod.text}` : null,
      payPeriod.paymentDateLabel ? `Paid ${payPeriod.paymentDateLabel}` : null,
      payPeriod.cycleLabel || null,
    ]
      .filter(Boolean)
      .join(" · ");
    if (filing) {
      ocrResult.description = ocrResult.description ? `${ocrResult.description} · ${filing}` : filing;
    }
  }

  applyResolvedDocumentDate(ocrResult, scanPurpose, payPeriod);

  const selectedFy =
    (records.profile && records.profile.financialYear) ||
    getFinancialYearForDate(auLocalIsoDate());

  if (scanPurpose === "income") {
    const entityType =
      product === "suite"
        ? suite.normalizeEntityType(records.profile && (records.profile.entityType || records.profile.driverType))
        : "";
    applyTaxInvoiceToOcr(ocrResult, { product, entityType, selectedFy });
    if (!(Number(ocrResult.amount) > 0) && Number(ocrResult.grossTotal) > 0) {
      ocrResult.amount = Number(ocrResult.grossTotal);
    }
    if (Number(ocrResult.amount) > 0 || Number(ocrResult.grossTotal) > 0) {
      ocrResult.ocrPending = false;
    }
    if (ocrResult.documentKind === "tax_invoice" || ocrResult.documentKind === "invoice") {
      if (ocrResult.issuer) {
        ocrResult.entity = ocrResult.issuer;
        ocrResult.vendor = ocrResult.issuer;
      }
      if (ocrResult.billTo) ocrResult.payer = ocrResult.billTo;
    }
    if (
      (ocrResult.documentKind === "tax_invoice" || ocrResult.documentKind === "invoice") &&
      (!ocrResult.suggestedIncomeType || ocrResult.suggestedIncomeType === "salary_wages")
    ) {
      ocrResult.suggestedIncomeType = product === "suite" ? "business_income" : "remittance_owner";
    }
    sanitizeIncomeFields(ocrResult);
    if (typeof ocrResult.rawText === "string") ocrResult.rawText = stripChequeTokens(ocrResult.rawText);
    if (typeof ocrResult.rawTextPreview === "string") {
      ocrResult.rawTextPreview = stripChequeTokens(ocrResult.rawTextPreview);
    }
    if (ocrResult.documentKind === "tax_invoice") {
      if (!ocrResult.description) ocrResult.description = buildIncomeDescription(ocrResult);
    } else {
      ocrResult.description = buildIncomeDescription(ocrResult);
    }
    applyDescription(ocrResult);
    if (product === "suite" && ocrResult.suggestedIncomeType) {
      ocrResult.suggestedIncomeType = suite.normalizeIncomeTypeId(
        ocrResult.suggestedIncomeType,
        entityType
      );
      if (ocrResult.documentKind === "tax_invoice" && ocrResult.suggestedIncomeType === "salary_wages") {
        ocrResult.suggestedIncomeType = incomeTypeForInvoice("suite", entityType);
      }
    } else if (ocrResult.suggestedIncomeType) {
      ocrResult.suggestedIncomeType = normalizeIncomeTypeId(ocrResult.suggestedIncomeType);
    }
    if (ocrResult.type) {
      ocrResult.type =
        product === "suite"
          ? suite.normalizeIncomeTypeId(ocrResult.type, entityType)
          : normalizeIncomeTypeId(ocrResult.type);
    }
    ocrResult.travelAllowance = extractTravelAllowance(ocrResult, {
      date: ocrResult.date,
      financialYear: selectedFy,
    });
  } else {
    applyDescription(ocrResult);
    const gstFromSlip = gstAmountFromText(`${ocrResult.rawText || ""}\n${ocrResult.description || ""}`);
    const totalNow = Number(ocrResult.amount);
    const currentGst = Number(ocrResult.gstAmount ?? ocrResult.gst);
    const agrees = (gst, total) => gst > 0 && total > 0 && Math.abs(total / 11 - gst) <= 0.05;
    // A noisy second pass can put a stray integer after the word GST.
    // Keep the GST that already matches the total.
    if (gstFromSlip != null && !(agrees(currentGst, totalNow) && !agrees(Number(gstFromSlip), totalNow))) {
      ocrResult.gstAmount = gstFromSlip;
      ocrResult.gst = gstFromSlip;
      ocrResult.gstPrinted = Number(gstFromSlip) > 0;
      ocrResult.gstRegistered = documentIsGstRegistered(ocrResult.rawText || "", gstFromSlip);
    }
    const reconciledGst = reconcileFullyTaxableGst({
      total: ocrResult.amount,
      gst: ocrResult.gstAmount != null && ocrResult.gstAmount !== "" ? ocrResult.gstAmount : ocrResult.gst,
      text: `${ocrResult.rawText || ""}\n${ocrResult.description || ""}`,
      gstRegistered: ocrResult.gstRegistered,
    });
    if (reconciledGst != null && Number(ocrResult.gstAmount ?? ocrResult.gst) > 0) {
      ocrResult.gstAmount = reconciledGst;
      ocrResult.gst = reconciledGst;
    }
    if (product === "suite") suite.leaveUnknownGstWhenUnread(ocrResult);
    if (ocrResult.suggestedCategory) {
      ocrResult.suggestedCategory = canonicalCategoryId(
        normalizeExpenseCategoryId(ocrResult.suggestedCategory)
      );
      const categoryLabel = officialCategoryLabel(ocrResult.suggestedCategory, product);
      if (categoryLabel) ocrResult.suggestedCategoryLabel = categoryLabel;
    }
    if (product !== "suite" && scanPurpose === "expense") {
      applyHubStationeryScanLabel(ocrResult);
    }
    if (product !== "suite") {
      const scanText = `${ocrResult.vendor || ""}\n${ocrResult.description || ""}\n${ocrResult.rawText || ""}`;
      const litres = extractDieselLitres(scanText);
      const pumpLike = /\b\d+(?:\.\d+)?\s*l(?:itres?)?\s*(?:@\s*)?\d+\.\d{2,3}\b/i.test(scanText);
      if (litres && (isFuelPurchaseText(scanText) || pumpLike)) ocrResult.dieselLitres = litres;
      if (!isFuelPurchaseText(scanText) && !pumpLike) {
        ocrResult.dieselLitres = null;
        ocrResult.fuelType = "";
      }
      if (!ocrResult.suggestedCategory && /\bdiesel\b/i.test(scanText)) ocrResult.suggestedCategory = "fuel";
    } else if (
      !isFuelPurchaseText(`${ocrResult.vendor || ""}\n${ocrResult.rawText || ""}`) &&
      !/\b\d+(?:\.\d+)?\s*l(?:itres?)?\s*(?:@\s*)?\d+\.\d{2,3}\b/i.test(`${ocrResult.rawText || ""}`)
    ) {
      ocrResult.dieselLitres = null;
      ocrResult.fuelType = "";
    }
  }
  stampFyWarning(ocrResult, selectedFy);

  let detectedTotals = mergeDetectedTotals(ocrResult, componentBreakdown, scanPurpose);
  if (scanPurpose === "expense") {
    detectedTotals = refineExpenseDetectedTotals(detectedTotals, ocrResult, componentBreakdown);
  } else {
    detectedTotals = refineIncomeDetectedTotals(detectedTotals, ocrResult, componentBreakdown);
  }
  let primaryTotal = detectedTotals.find((t) => t.primary) || detectedTotals[0];
  if (ocrResult.creditNote) {
    detectedTotals = detectedTotals.map((row) =>
      row && row.amount != null ? { ...row, amount: negateMoney(row.amount) } : row
    );
    primaryTotal = detectedTotals.find((t) => t.primary) || detectedTotals[0];
    ocrResult.amount = negateMoney(ocrResult.amount);
    if (ocrResult.gstAmount != null && ocrResult.gstAmount !== "") ocrResult.gstAmount = negateMoney(ocrResult.gstAmount);
    if (ocrResult.gst != null && ocrResult.gst !== "") ocrResult.gst = negateMoney(ocrResult.gst);
  }
  if (primaryTotal && Math.abs(Number(primaryTotal.amount)) > 0) {
    if (scanPurpose === "expense") {
      ocrResult.amount = primaryTotal.amount;
    } else {
      applyIncomePrimaryToOcr(ocrResult, primaryTotal);
      if (!(Number(ocrResult.grossTotal) > 0) && Number(ocrResult.taxableIncome) > 0) {
        ocrResult.grossTotal = Number(ocrResult.taxableIncome);
      }
      if (!(Number(ocrResult.taxableIncome) > 0) && Number(ocrResult.grossTotal) > 0) {
        ocrResult.taxableIncome = Number(ocrResult.grossTotal);
      }
    }
  } else if (scanPurpose === "expense" && !ocrResult.creditNote) {
    ocrResult.amount = null;
  }

  if (scanPurpose === "expense") {
    if (ocrResult.ocrSource !== "unreadable" && !ocrResult.reshoot) fillMissingScanVendor(ocrResult);
    applyFuelPriceGuardrail(ocrResult);
    applyGstTotalSanity(ocrResult);
    applyNotGstRegistered(ocrResult);
    polishLineItems(ocrResult);
    applyFuelLineItems(ocrResult);
    applyLineItemTotalCheck(ocrResult);
    if (productOf(req) !== "suite") {
      applyHubCreditNoteLines(ocrResult);
      applyHubStationeryScanLabel(ocrResult);
      applyDieselPumpBand(ocrResult);
      polishHubExpenseScan(ocrResult);
    }
    if (!ocrResult.paymentMethod || !ocrResult.receiptNumber) {
      const extras = guessPrintedExtras(ocrResult.rawText || ocrResult.rawTextPreview || "");
      if (extras && extras.paymentMethod && !ocrResult.paymentMethod) {
        ocrResult.paymentMethod = extras.paymentMethod;
      }
      if (extras && extras.receiptNumber && !ocrResult.receiptNumber) {
        ocrResult.receiptNumber = extras.receiptNumber;
      }
    }
    {
      const { repairScanFields } = require("./lib/scan-field-repair");
      repairScanFields(ocrResult);
    }
    if (!ocrResult.invoiceNumber && ocrResult.receiptNumber && /\binvoice\b/i.test(ocrResult.rawText || "")) {
      ocrResult.invoiceNumber = ocrResult.receiptNumber;
    }
    try {
      const { supplierCannotIssueTaxInvoice } = require("./lib/income-invoice");
      if (
        ocrResult.documentKind === "tax_invoice" &&
        supplierCannotIssueTaxInvoice(ocrResult.rawText || "", ocrResult.gstRegistered)
      ) {
        ocrResult.documentKind = "invoice";
      }
    } catch {
      /* keep the scanned document kind */
    }
    if (ocrResult.amount != null && Array.isArray(detectedTotals)) {
      detectedTotals = detectedTotals.map((row) =>
        row && row.primary ? { ...row, amount: ocrResult.amount } : row
      );
      primaryTotal = detectedTotals.find((t) => t.primary) || primaryTotal;
    }
  }

  if (!ocrResult.vendor && !ocrResult.entity && !ocrResult.payer) ocrResult.vendorNeedsInput = true;
  if (!ocrResult.date) ocrResult.dateNeedsInput = true;
  if (ocrResult.ocrSource === "unreadable") {
    ocrResult.amount = null;
    ocrResult.gst = null;
    ocrResult.gstAmount = null;
    ocrResult.description = "";
    ocrResult.lineItems = [];
    detectedTotals = [];
    primaryTotal = null;
    componentBreakdown = [];
    ocrResult.componentBreakdown = componentBreakdown;
  } else if (scanPurpose === "expense") {
    polishBreakdown(componentBreakdown, ocrResult);
    if (productOf(req) === "suite") {
      suite.repairSuiteScanLines(ocrResult);
      componentBreakdown = suite.mergeCleanLineItems(
        suite.filterSuiteBreakdown(componentBreakdown),
        ocrResult
      );
      ocrResult.componentBreakdown = componentBreakdown;
      suite.syncSuiteBreakdownLines(ocrResult);
      suite.dedupeSuiteCreditBreakdown(ocrResult);
      componentBreakdown = ocrResult.componentBreakdown;
    }
    ocrResult.componentBreakdown = componentBreakdown;
  }
  if (scanPurpose === "expense") applyApproveGate(ocrResult);
  if (scanPurpose === "expense" && productOf(req) !== "suite") {
    polishHubExpenseScan(ocrResult);
    if (Array.isArray(ocrResult.componentBreakdown)) componentBreakdown = ocrResult.componentBreakdown;
  }
  stampSuggestedAtoCategory(ocrResult, { product: productOf(req), purpose: scanPurpose });
  applyScanQualityCompliance(ocrResult);
  compliance = ocrResult.compliance || compliance;
  if (compliance && compliance.status !== "within_policy" && compliance.status !== "unreadable") {
    ocrResult.notes = String(ocrResult.notes || "").replace(/Within ATO policy/gi, compliance.statusLabel || "Needs review");
  }

  return {
    ocrResult,
    detectedTotals,
    componentBreakdown,
    breakdownKind,
    compliance,
    payPeriod: payPeriod || null,
    primaryTotal,
    scanPurpose,
  };
}

function detectedTotalsFromStoredOcr(ocr, purpose) {
  const scanPurpose = purpose === "income" ? "income" : "expense";
  const breakdown = (ocr && ocr.componentBreakdown) || [];
  let detectedTotals = mergeDetectedTotals(ocr || {}, breakdown, scanPurpose);
  if (scanPurpose === "expense") {
    detectedTotals = refineExpenseDetectedTotals(detectedTotals, ocr || {}, breakdown);
  } else {
    detectedTotals = refineIncomeDetectedTotals(detectedTotals, ocr || {}, breakdown);
  }
  return detectedTotals;
}

let pdfRasterQueue = Promise.resolve();

function scheduleDeferredPdfRaster(req, receiptId, purpose) {
  const work = () => runDeferredPdfRaster(req, receiptId, purpose);
  pdfRasterQueue = pdfRasterQueue.then(work, work);
}

async function runDeferredPdfRaster(req, receiptId, purpose) {
  try {
    const records = getRecords(req);
    const receipt = (records.receipts || []).find((r) => r && r.id === receiptId);
    if (!receipt || !isAwaitingConfirm(receipt)) return;
    const dataUrl = receipt.imagePath ? storage.readReceiptImage(receipt.imagePath) : null;
    if (!dataUrl) return;
    const rasterOcr = await ocrPdfViaRaster(dataUrl, { purpose });
    const latest = getRecords(req);
    const live = (latest.receipts || []).find((r) => r && r.id === receiptId);
    if (!live || !isAwaitingConfirm(live)) return;
    if (!rasterOcr || pdfResultNeedsOcr(rasterOcr, purpose)) {
      if (live.ocrResult) live.ocrResult.ocrPending = false;
      persist(req);
      return;
    }
    let merged = normalizeOcrResult(mergeRasterIntoOcr(live.ocrResult || {}, rasterOcr, purpose));
    if (purpose === "income") merged = forceIncomeResult(merged, "income", productOf(req));
    const enriched = enrichScannedOcr(req, latest, merged, purpose);
    live.ocrResult = enriched.ocrResult;
    persist(req);
  } catch (err) {
    console.warn("Deferred PDF raster failed:", err.message);
    try {
      const records = getRecords(req);
      const live = (records.receipts || []).find((r) => r && r.id === receiptId);
      if (live && live.ocrResult) {
        live.ocrResult.ocrPending = false;
        persist(req);
      }
    } catch {
      /* ignore follow-up */
    }
  }
}

// --- Receipts ------------------------------------------------------------
const { SCAN_RESPONSE_BUDGET_MS, runWithinScanBudget } = require("./lib/scan-budget");
const scanInflight = new Set();

function extractForScan(...args) {
  const hook = global.__haulageExtractReceiptData;
  if (typeof hook === "function") return hook(...args);
  return extractReceiptData(...args);
}

function pendingScanOcr(purpose) {
  return {
    documentType: purpose === "income" ? "income" : "expense",
    amount: null,
    confidence: "low",
    ocrSource: "pending",
    ocrPending: true,
    notes: purpose === "income" ? "Reading the document…" : "Receipt saved. Still reading the document…",
    rawText: "",
  };
}

function applyLateScan(req, receiptId, payload) {
  if (!receiptId || !payload || !payload.ocrResult) return;
  const records = getRecords(req);
  const live = (records.receipts || []).find((row) => row && row.id === receiptId);
  if (!live) return;
  const ocr = payload.ocrResult;
  ocr.ocrPending = Boolean(payload.wantsRaster);
  live.ocrResult = ocr;
  if (payload.labeledName) live.filename = payload.labeledName;
  persist(req);
  if (payload.wantsRaster) scheduleDeferredPdfRaster(req, receiptId, payload.scanPurpose || live.purpose);
}
api.post("/receipts/scan", optionalScanMultipart, async (req, res, next) => {
  try {
    if (!req.user) {
      res.status(401).json({
        error:
          "Log in to your profile before uploading — receipts and payslips save to your account.",
      });
      return;
    }
    // Check quota before OCR so free users are not charged wait time on a blocked upload.
    if (!assertCanUpload(req, res)) return;
    const records = getRecords(req);
    const upload = normalizeScanUpload(req);
    let { imageBase64, mimeType } = upload;
    const { filename, purpose } = upload;
    if (!imageBase64) {
      res.status(400).json({ error: "Missing image data." });
      return;
    }
    if (isPdfIsolateStub(imageBase64)) {
      res.status(400).json({
        error:
          "That PDF did not upload — the original remittance was not saved. Try Upload file again, or take a photo of the page.",
        code: "PDF_STUB",
      });
      return;
    }
    const ocrPurpose = purpose === "income" ? "income" : "expense";
    const scanKey = `${productOf(req)}:${req.user}`;
    if (scanInflight.has(scanKey)) {
      res.status(409).json({
        error: "A scan is already running. Wait for it to finish.",
        code: "SCAN_IN_PROGRESS",
      });
      return;
    }
    const isPdfUpload = mimeType === "application/pdf" || /\.pdf$/i.test(filename || "");
    const heicUpload = !isPdfUpload && isHeic(mimeType, filename);
    if (!isPdfUpload) {
      const raw = imageBase64.includes(",") ? imageBase64.split(",").pop() : imageBase64;
      let buf = Buffer.from(raw, "base64");
      if (heicUpload) {
        try {
          buf = await jpegFromHeic(buf);
          mimeType = "image/jpeg";
        } catch (err) {
          console.warn("HEIC convert failed:", err && err.message);
          res.status(400).json({
            error: "This HEIC photo could not be converted. Save it as JPEG and try again.",
            code: "HEIC_CONVERT",
          });
          return;
        }
      }
      try {
        const upright = await bakeExifOrientation(buf);
        if (upright && upright !== buf) {
          buf = upright;
          mimeType = upright[0] === 0x89 && upright[1] === 0x50 ? "image/png" : "image/jpeg";
        }
        buf = await limitScanBuffer(buf, { receiptType: upload.receiptType });
        if (buf[0] === 0xff && buf[1] === 0xd8) mimeType = "image/jpeg";
        else if (buf[0] === 0x89 && buf[1] === 0x50) mimeType = "image/png";
        imageBase64 = `data:${mimeType};base64,${buf.toString("base64")}`;
        if (upload.tesseractImage) {
          const tRaw = upload.tesseractImage.includes(",")
            ? upload.tesseractImage.split(",").pop()
            : upload.tesseractImage;
          let tBuf = Buffer.from(tRaw, "base64");
          const tUpright = await bakeExifOrientation(tBuf);
          if (tUpright && tUpright !== tBuf) tBuf = tUpright;
          tBuf = await limitScanBuffer(tBuf, { receiptType: upload.receiptType });
          const tMime = tBuf[0] === 0x89 && tBuf[1] === 0x50 ? "image/png" : "image/jpeg";
          upload.tesseractImage = `data:${tMime};base64,${tBuf.toString("base64")}`;
          upload.tesseractMime = tMime;
        }
      } catch (err) {
        console.warn("Scan image orient skipped:", err && err.message);
        if (buf && buf.length > 32 && (buf[0] === 0xff || buf[0] === 0x89)) {
          mimeType = buf[0] === 0x89 && buf[1] === 0x50 ? "image/png" : "image/jpeg";
          imageBase64 = `data:${mimeType};base64,${buf.toString("base64")}`;
        }
      }
    }
    if (String(imageBase64).length > 12_000_000) {
      res.status(413).json({ error: "Photo too large — try a smaller image or use manual entry." });
      return;
    }
    scanInflight.add(scanKey);
    const scanAbort = new AbortController();
    const scanStarted = Date.now();
    const scanTimer = setTimeout(() => scanAbort.abort(), 50000);
    let responseSettled = false;
    const onClientGone = () => {
      if (responseSettled) return;
      if (!res.writableEnded) scanAbort.abort();
    };
    // req "close" also fires once the body has been read, which aborted every
    // scan before Tesseract ran. Abort only if the client drops the response.
    res.on("close", onClientGone);
    const saved = { id: null };
    const budgetMs =
      Number(process.env.SCAN_RESPONSE_BUDGET_MS) ||
      (productOf(req) === "suite" ? Math.min(SCAN_RESPONSE_BUDGET_MS, 14000) : SCAN_RESPONSE_BUDGET_MS);

    const outcome = await runWithinScanBudget(
      async () => {
        let ocrResult;
        try {
          const vision = visionForScan(req);
          ocrResult = await runWithReceiptType(upload.receiptType, () =>
            extractForScan(vision.client, imageBase64, mimeType, filename, {
              purpose: ocrPurpose,
              signal: scanAbort.signal,
              tesseractImage: upload.tesseractImage || "",
              tesseractMime: upload.tesseractMime || mimeType,
              product: productOf(req),
              visionMode: vision.mode,
              receiptType: upload.receiptType || "",
            })
          );
        } catch (err) {
          ocrResult = {
            documentType: ocrPurpose === "income" ? "income" : "expense",
            amount: null,
            confidence: "low",
            ocrSource: "unreadable",
            notes: "Couldn't read this receipt, try again or enter manually",
            ocrError: scanAbort.signal.aborted ? "timeout" : "failed",
            rawText: "",
          };
        } finally {
          const bytes = Math.round((String(imageBase64).length * 3) / 4);
          recordScan({
            product: productOf(req),
            ok: Boolean(ocrResult && ocrResult.amount) && ocrResult.ocrSource !== "unreadable",
            errorType: (ocrResult && ocrResult.ocrError) || "",
            durationMs: Date.now() - scanStarted,
            bytes,
            mime: mimeType,
          });
        }

        const isPdf = mimeType === "application/pdf" || /\.pdf$/i.test(filename || "");
        if (isPdf && !ocrResult.rawText) {
          try {
            const fullText = await extractPdfText(imageBase64);
            if (fullText) ocrResult.rawText = fullText;
          } catch (e) {
            console.warn("PDF full-text extraction failed:", e.message);
          }
        }

        if (isPdf && ocrPurpose === "income" && ocrResult.rawText) {
          applyTaxInvoiceToOcr(ocrResult, { product: productOf(req) });
          if (!(Number(ocrResult.amount) > 0) && Number(ocrResult.grossTotal) > 0) {
            ocrResult.amount = Number(ocrResult.grossTotal);
          }
        }
        const wantsRaster = isPdf && shouldRasterPdf(ocrResult, ocrPurpose, ocrResult.rawText);
        if (wantsRaster && !(Number(ocrResult.amount) > 0 || Number(ocrResult.grossTotal) > 0)) {
          ocrResult.ocrPending = true;
          ocrResult.notes = [
            ocrResult.notes,
            ocrPurpose === "income"
              ? "Reading the document…"
              : "Receipt saved. Scanned pages are still being read — enter the total if it is blank, or wait a moment.",
          ]
            .filter(Boolean)
            .join(" ");
        } else if (isPdf && pdfResultNeedsOcr(ocrResult, ocrPurpose)) {
          console.info("PDF scan: skip raster OCR (usable text layer, no labelled total)");
        }

        const enriched = enrichScannedOcr(req, getRecords(req), ocrResult, ocrPurpose);
        try {
          const abr = await lookupAbn(enriched.ocrResult && enriched.ocrResult.vendorAbn);
          if (abr) applyAbrToOcr(enriched.ocrResult, abr);
        } catch (err) {
          console.warn("ABR lookup skipped:", err.message);
        }
        if (productOf(req) === "suite" && ocrPurpose !== "income") {
          suite.polishSuiteExpenseScan(enriched.ocrResult);
          suite.syncSuiteBreakdownLines(enriched.ocrResult);
          enriched.componentBreakdown = enriched.ocrResult.componentBreakdown || enriched.componentBreakdown;
          const ent = resolveReqEntitlements(req);
          if (ent && (ent.isPro || ent.isProPlus || ent.isAdmin)) {
            enriched.ocrResult.gstSupplierBadge = suite.buildGstSupplierBadge(enriched.ocrResult);
            enriched.mixedGstSplit = suite.splitMixedGstScan(enriched.ocrResult);
          }
        }
        const {
          detectedTotals,
          componentBreakdown,
          breakdownKind,
          compliance,
          payPeriod,
          primaryTotal,
          scanPurpose,
        } = enriched;
        Object.assign(ocrResult, enriched.ocrResult);
        const scanAmount =
          labelAmountFromScan(ocrResult, scanPurpose) ?? (primaryTotal ? primaryTotal.amount : null);
        const labeledName = buildDocumentFilename({
          date: ocrResult.date,
          amount: scanAmount,
          mimeType: mimeType || "image/jpeg",
          originalFilename: filename || "receipt.jpg",
        });
        const forceDuplicate = Boolean(upload.forceDuplicate);
        const duplicateMatches = findDuplicateMatches(
          getRecords(req),
          ocrResult,
          scanPurpose,
          primaryTotal ? primaryTotal.amount : null
        );
        return {
          ocrResult,
          detectedTotals,
          componentBreakdown,
          breakdownKind,
          compliance,
          payPeriod,
          primaryTotal,
          scanPurpose,
          labeledName,
          duplicateMatches,
          wantsRaster,
          forceDuplicate,
          mixedGstSplit: enriched.mixedGstSplit || null,
        };
      },
      {
        budgetMs,
        onTimeout() {
          responseSettled = true;
          const placeholder = pendingScanOcr(ocrPurpose);
          const receipt = storage.addReceipt(getRecords(req), {
            source: "scan",
            purpose: ocrPurpose,
            filename: filename || "receipt",
            mimeType: mimeType || "image/jpeg",
            dataUrl: imageBase64,
            ocrResult: placeholder,
          });
          saved.id = receipt.id;
          persist(req);
          if (!res.writableEnded) {
            res.json(
              presentScanConfirmJson({
                receipt: {
                  id: receipt.id,
                  filename: receipt.filename,
                  mimeType: receipt.mimeType,
                  purpose: receipt.purpose,
                  hasImage: Boolean(receipt.imagePath),
                },
                ocrResult: placeholder,
                detectedTotals: [],
                ocrPending: true,
              })
            );
          }
          return receipt.id;
        },
        onLate(payload) {
          applyLateScan(req, saved.id, payload);
        },
        onLateError() {
          applyLateScan(req, saved.id, {
            ocrResult: {
              documentType: ocrPurpose === "income" ? "income" : "expense",
              amount: null,
              confidence: "low",
              ocrSource: "unreadable",
              ocrPending: false,
              notes: "Couldn't read this receipt, try again or enter manually",
              rawText: "",
            },
          });
        },
        onWorkDone() {
          clearTimeout(scanTimer);
          res.off("close", onClientGone);
          scanInflight.delete(scanKey);
        },
      }
    );

    if (outcome.timedOut) return;
    responseSettled = true;
    const payload = outcome.value;
    if (payload.duplicateMatches.length && !payload.forceDuplicate) {
      res.json(
        presentScanConfirmJson({
          possibleDuplicate: true,
          message: "possible duplicate detected, do you wish to continue with the upload?",
          matches: payload.duplicateMatches,
          ocrResult: payload.ocrResult,
          detectedTotals: payload.detectedTotals,
          componentBreakdown: payload.componentBreakdown,
          breakdownKind: payload.breakdownKind,
          compliance: payload.compliance,
          payPeriod: payload.payPeriod || null,
          ocrPending: Boolean(payload.ocrResult.ocrPending),
        })
      );
      return;
    }
    const receipt = storage.addReceipt(getRecords(req), {
      source: "scan",
      purpose: payload.scanPurpose,
      filename: payload.labeledName,
      mimeType: mimeType || "image/jpeg",
      dataUrl: imageBase64,
      ocrResult: payload.ocrResult,
    });
    persist(req);
    if (payload.wantsRaster && receipt && receipt.id) {
      scheduleDeferredPdfRaster(req, receipt.id, payload.scanPurpose);
    }
    res.json(
      presentScanConfirmJson({
        receipt: {
          id: receipt.id,
          filename: receipt.filename,
          mimeType: receipt.mimeType,
          purpose: receipt.purpose,
          hasImage: Boolean(receipt.imagePath),
        },
        ocrResult: payload.ocrResult,
        detectedTotals: payload.detectedTotals,
        componentBreakdown: payload.componentBreakdown,
        breakdownKind: payload.breakdownKind,
        compliance: payload.compliance,
        payPeriod: payload.payPeriod || null,
        possibleDuplicate: false,
        matches: payload.duplicateMatches,
        ocrPending: Boolean(payload.ocrResult.ocrPending),
        lineGstReconcile:
          productOf(req) === "suite" && payload.scanPurpose === "expense"
            ? suite.inspectLineGstScan(payload.ocrResult, payload.primaryTotal && payload.primaryTotal.amount)
            : null,
        mixedGstSplit:
          productOf(req) === "suite" && payload.scanPurpose === "expense" ? payload.mixedGstSplit || null : null,
      })
    );
  } catch (err) {
    next(err);
  }
});

// Repair rows saved with the upload date: re-OCR the stored scans and set the
// real invoice date (only for rows still showing the upload day). Returns a
// summary so the UI can report how many were fixed.
api.post("/maintenance/refresh-invoice-dates", async (req, res, next) => {
  try {
    if (!req.user) {
      res.status(401).json({ error: "Log in to refresh your document dates." });
      return;
    }
    const records = getRecords(req);
    const result = await refreshInvoiceDatesFromScans(records, { openai });
    records.meta = records.meta || {};
    records.meta.invoiceDateRefreshV1 = true;
    persist(req);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// Repair junk/empty vendors on old ledger rows from the attached receipt scan
// (stored OCR text by default; set reOcr:true to re-read the image when needed).
api.post("/maintenance/repair-vendors", async (req, res, next) => {
  try {
    if (!req.user) {
      res.status(401).json({ error: "Log in to repair vendor names on your receipts." });
      return;
    }
    const records = getRecords(req);
    const body = req.body || {};
    const dryRun = Boolean(body.dryRun);
    const reOcr = Boolean(body.reOcr);
    const limit = Math.max(0, Math.min(500, Number(body.limit) || 0));
    const result = await repairVendorsFromScans(records, {
      openai,
      dryRun,
      reOcr,
      limit,
    });
    records.meta = records.meta || {};
    records.meta.vendorRepairV1 = true;
    if (!dryRun) persist(req, { reason: "vendor-repair" });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

api.post("/receipts/manual", (req, res) => {
  if (!req.user) {
    res.status(401).json({
      error: "Log in to your profile before saving — entries are stored on your account.",
    });
    return;
  }
  const records = getRecords(req);
  const body = normalizePayloadDate({ ...(req.body || {}) });
  if (body.category) body.category = normalizeExpenseCategoryId(body.category);
  if (req.user) {
    const account = auth.getUserRecord(req.user) || auth.getUser(req.user);
    applyExpensePresets(body, account);
  }
  if (recurringExpenses.wantsRecurring(body)) {
    const result = handleRecurringExpenseCreate(req, records, body);
    res.status(result.status).json(result.json);
    return;
  }
  if (!assertCanUpload(req, res)) return;
  if (blockDuplicateLedger(res, records, "expense", body)) return;
  const { expense, receipt } = storage.addManualReceipt(records, body);
  stampLineGst(expense, body);
  // Cash / no-receipt / vending flags (layered; storage.js is verbatim).
  if (body.cashTransaction != null) {
    expense.cashTransaction = Boolean(body.cashTransaction);
    if (receipt && receipt.manual) receipt.manual.cashTransaction = expense.cashTransaction;
  }
  if (body.noReceipt != null) {
    expense.noReceipt = Boolean(body.noReceipt);
    if (receipt && receipt.manual) receipt.manual.noReceipt = expense.noReceipt;
  }
  if (body.vendingMachine != null) {
    expense.vendingMachine = Boolean(body.vendingMachine);
    if (receipt && receipt.manual) receipt.manual.vendingMachine = expense.vendingMachine;
  }
  rememberVendor(records, {
    name: body.vendor || expense.vendor,
    abn: body.vendorAbn || expense.vendorAbn,
    category: body.category || expense.category,
  });
  persist(req);
  res.json({ entry: expense, analysis: expenseAnalysis(req, expense) });
});

api.post("/receipts/:id/coach-crop", optionalScanMultipart, async (req, res) => {
  if (productOf(req) === "suite") {
    res.status(404).json({ error: "Not found" });
    return;
  }
  if (!req.user) {
    res.status(401).json({ error: "Log in to rescan this receipt." });
    return;
  }
  if (!assertProFeature(req, res, "rescan_coach")) return;
  const records = getRecords(req);
  const receipt = (records.receipts || []).find((r) => r && r.id === req.params.id);
  if (!receipt) {
    res.status(404).json({ error: "Receipt not found." });
    return;
  }
  const upload = normalizeScanUpload(req);
  if (!upload.imageBase64) {
    res.status(400).json({ error: "Missing crop image." });
    return;
  }
  try {
    const vision = visionForScan(req);
    const cropOcr = await extractForScan(vision.client, upload.imageBase64, upload.mimeType, upload.filename, {
      purpose: receipt.purpose === "income" ? "income" : "expense",
      product: "haulage",
      visionMode: vision.mode,
    });
    const merged = mergeCropIntoOcr(receipt.ocrResult || {}, cropOcr || {});
    receipt.ocrResult = merged;
    receipt.coachCropAt = new Date().toISOString();
    persist(req);
    const analyzed = analyzeScan(merged, receipt.purpose === "income" ? "income" : "expense", records.profile);
    res.json({
      ok: true,
      receipt: { id: receipt.id, filename: receipt.filename, purpose: receipt.purpose },
      ocrResult: merged,
      cropOcr,
      compliance: analyzed.compliance,
      originalKept: true,
    });
  } catch (err) {
    res.status(500).json({ error: (err && err.message) || "Could not read the crop." });
  }
});

api.post("/receipts/:id/fuel-docket", (req, res) => {
  if (productOf(req) === "suite") {
    res.status(404).json({ error: "Not found" });
    return;
  }
  if (!req.user) {
    res.status(401).json({ error: "Log in to rebuild this fuel docket." });
    return;
  }
  if (!assertProFeature(req, res, "fuel_docket")) return;
  const records = getRecords(req);
  const receipt = (records.receipts || []).find((r) => r && r.id === req.params.id);
  if (!receipt) {
    res.status(404).json({ error: "Receipt not found." });
    return;
  }
  const checked = validateFuelDocket(req.body || {});
  if (!checked.ok) {
    res.status(400).json({ error: checked.errors[0], errors: checked.errors, checked });
    return;
  }
  const { applyFuelDocketToOcr } = require("./lib/hub-fuel-docket");
  receipt.ocrResult = applyFuelDocketToOcr({ ...(receipt.ocrResult || {}) }, checked);
  receipt.fuelDocketRebuiltAt = new Date().toISOString();
  persist(req);
  res.json({
    ok: true,
    receipt: { id: receipt.id, filename: receipt.filename, purpose: receipt.purpose },
    ocrResult: receipt.ocrResult,
    checked,
    originalKept: true,
  });
});

api.post("/receipts/:id/confirm", (req, res) => {
  if (!req.user) {
    res.status(401).json({
      error: "Log in to your profile before saving — entries are stored on your account.",
    });
    return;
  }
  const records = getRecords(req);
  const receipt = (records.receipts || []).find((r) => r.id === req.params.id);
  const { confirmed, purpose, ...payload } = req.body || {};

  if (!confirmed) {
    // Discard = cancel the upload entirely (remove file + receipt record).
    if (receipt) storage.deleteReceipt(records, receipt.id);
    persist(req);
    res.json({ ok: true, discarded: true });
    return;
  }

  const dateDecision = resolveConfirmDate(payload, receipt && receipt.ocrResult);
  if (dateDecision.missing) {
    res.status(400).json({
      error: "Date was not read. Enter the date printed on the document.",
      code: "DATE_REQUIRED",
    });
    return;
  }
  if (dateDecision.date) payload.date = dateDecision.date;

  const selectedFy =
    (records.profile && records.profile.financialYear) || getCurrentFinancialYear();
  const fyCheck = assessDocumentFy(payload.date, selectedFy);
  if (fyCheck.outside && payload.acknowledgeOutsideFy !== true && payload.acknowledgeOutsideFy !== "true") {
    res.status(409).json({
      error: fyCheck.warning,
      code: "DATE_OUTSIDE_FY",
      documentFinancialYear: fyCheck.documentFy,
      selectedFinancialYear: fyCheck.selectedFy,
    });
    return;
  }

  if (purpose === "income") {
    sanitizeIncomeFields(payload);
    normalizePayloadDate(payload);
    if (!payload.type) {
      res.status(400).json({
        error: "Choose an income type before saving this document.",
        code: "INCOME_TYPE_REQUIRED",
      });
      return;
    }
    if (payload.type) {
      payload.type =
        productOf(req) === "suite"
          ? suite.normalizeIncomeTypeId(
              payload.type,
              suite.normalizeEntityType(records.profile && (records.profile.entityType || records.profile.driverType))
            )
          : normalizeIncomeTypeId(payload.type);
    }
    if (!payload.description) payload.description = buildIncomeDescription(payload);
    const scannedIncome = receipt && receipt.ocrResult;
    if (
      scannedIncome &&
      (payload.documentKind === "tax_invoice" ||
        payload.documentKind === "invoice" ||
        scannedIncome.documentKind === "tax_invoice" ||
        scannedIncome.documentKind === "invoice")
    ) {
      const issuer = scannedIncome.issuer || payload.issuer || "";
      const billed = scannedIncome.billTo || payload.billTo || "";
      if (issuer && (!payload.entity || payload.entity === billed)) {
        payload.entity = issuer;
        payload.vendor = issuer;
      }
      if (billed && (!payload.payer || payload.payer === issuer || payload.payer === payload.entity)) {
        payload.payer = billed;
      }
    }
    if (productOf(req) !== "suite") {
      if (
        (payload.documentKind === "tax_invoice" || payload.documentKind === "invoice") &&
        (!payload.type || payload.type === "salary_wages")
      ) {
        payload.type = "remittance_owner";
      }
      applyHubBusinessIncomeGst(payload, records.profile || {});
    } else {
      if (
        (payload.documentKind === "tax_invoice" || payload.documentKind === "invoice") &&
        (!payload.type || payload.type === "salary_wages")
      ) {
        payload.type = "business_income";
      }
      suite.applySuiteBusinessIncomeGst(payload);
    }

    // Idempotent confirm: already linked to active income, or restore soft-deleted.
    let existing =
      (receipt?.linkedIncomeId && findEntry(records, "income", receipt.linkedIncomeId)) ||
      (receipt && (records.income || []).find((i) => i && i.receiptId === receipt.id)) ||
      null;
    if (existing && isDeleted(existing)) {
      restoreEntry(records, "income", existing.id, { username: sessionUsername(req) });
      existing = updateIncome(records, existing.id, { ...payload, receiptId: receipt.id }) || existing;
      attachTravelAllowanceToIncome(existing, payload, receipt);
      attachIncomeTaxWithheld(existing, payload, receipt);
      if (productOf(req) === "suite") {
        suite.stampSuiteIncomeFromScan(existing, payload, receipt && receipt.ocrResult);
      }
      rememberVendor(records, {
        name: payload.entity || payload.vendor || payload.payer || existing.entity,
        abn: payload.vendorAbn || payload.abn || existing.vendorAbn,
      });
      if (receipt) {
        receipt.purpose = "income";
        receipt.linkedIncomeId = existing.id;
        receipt.manual = payload;
        receipt.filename = buildDocumentFilename({
          date: payload.date || existing.date,
          amount: labelAmountFromConfirm(payload, "income"),
          mimeType: receipt.mimeType,
          originalFilename: receipt.filename,
        });
      }
      persist(req);
      res.json({
        entry: existing,
        restored: true,
        receipt: receipt ? { id: receipt.id, filename: receipt.filename, purpose: receipt.purpose } : null,
      });
      return;
    }
    if (existing && !isDeleted(existing)) {
      const entry = updateIncome(records, existing.id, { ...payload, receiptId: receipt?.id || null }) || existing;
      attachTravelAllowanceToIncome(entry, payload, receipt);
      attachIncomeTaxWithheld(entry, payload, receipt);
      if (productOf(req) === "suite") {
        suite.stampSuiteIncomeFromScan(entry, payload, receipt && receipt.ocrResult);
      }
      if (receipt) {
        receipt.purpose = "income";
        receipt.linkedIncomeId = entry.id;
        receipt.manual = payload;
        receipt.filename = buildDocumentFilename({
          date: payload.date || entry.date,
          amount: labelAmountFromConfirm(payload, "income"),
          mimeType: receipt.mimeType,
          originalFilename: receipt.filename,
        });
      }
      persist(req);
      res.json({
        entry,
        alreadyLinked: true,
        receipt: receipt ? { id: receipt.id, filename: receipt.filename, purpose: receipt.purpose } : null,
      });
      return;
    }

    const incomePayload = { ...payload, receiptId: receipt?.id || null };
    if (productOf(req) === "suite") suite.extraEntity.stampActiveEntity(records, incomePayload);
    if (blockDuplicateLedger(res, records, "income", incomePayload, receipt && receipt.id)) return;
    const entry = storage.addIncome(records, incomePayload);
    attachTravelAllowanceToIncome(entry, payload, receipt);
    attachIncomeTaxWithheld(entry, payload, receipt);
    if (productOf(req) === "suite") {
      suite.applySuiteConfirmAbn(payload, receipt && receipt.ocrResult);
      suite.stampSuiteIncomeFromScan(entry, payload, receipt && receipt.ocrResult);
    }
    rememberVendor(records, {
      name: payload.entity || payload.vendor || payload.payer || entry.entity,
      abn: payload.vendorAbn || payload.abn || entry.vendorAbn,
    });
    if (receipt) {
      receipt.purpose = "income";
      receipt.linkedIncomeId = entry.id;
      receipt.manual = payload;
      receipt.filename = buildDocumentFilename({
        date: payload.date || entry.date,
        amount: labelAmountFromConfirm(payload, "income"),
        mimeType: receipt.mimeType,
        originalFilename: receipt.filename,
      });
    }
    persist(req);
    res.json({ entry, receipt: receipt ? { id: receipt.id, filename: receipt.filename, purpose: receipt.purpose } : null });
    return;
  }

  const expensePayload = normalizePayloadDate({ ...payload, receiptId: receipt?.id || null });
  if (expensePayload.category) {
    expensePayload.category =
      productOf(req) === "suite"
        ? suite.normalizeExpenseCategoryId(expensePayload.category)
        : normalizeExpenseCategoryId(expensePayload.category);
  }
  if (req.user) {
    const account = auth.getUserRecord(req.user) || auth.getUser(req.user);
    applyExpensePresets(expensePayload, account);
  }
  applyActiveCarWorkUse(records, expensePayload);
  delete expensePayload.workUseFromCarProfile;
  if (productOf(req) === "suite") suite.extraEntity.stampActiveEntity(records, expensePayload);
  const linkedExpense =
    (receipt && receipt.linkedExpenseId && findEntry(records, "expense", receipt.linkedExpenseId)) ||
    (receipt && (records.expenses || []).find((row) => row && row.receiptId === receipt.id && !row.deletedAt)) ||
    null;
  if (linkedExpense) {
    res.json({
      entry: linkedExpense,
      alreadyLinked: true,
      receipt: receipt ? { id: receipt.id, filename: receipt.filename, purpose: receipt.purpose } : null,
    });
    return;
  }
  if (productOf(req) === "suite") {
    suite.applySuiteConfirmAbn(expensePayload, receipt && receipt.ocrResult);
    const paid = proFeatureOpen(resolveReqEntitlements(req), req.user);
    const gate = suite.assessConfidenceGate({
      ocr: (receipt && receipt.ocrResult) || {},
      payload: expensePayload,
      paid,
    });
    if (gate.required && !gate.satisfied) {
      res.status(409).json({
        error: "This scan was read with low confidence. Confirm the total, GST and vendor before saving.",
        code: "CONFIDENCE_REVIEW_REQUIRED",
        fields: gate.fields,
      });
      return;
    }
  }
  if (blockDuplicateLedger(res, records, "expense", expensePayload, receipt && receipt.id)) return;
  const confirmedGst = gstFromConfirm(expensePayload, receipt && receipt.ocrResult);
  if (confirmedGst != null) expensePayload.gstAmount = confirmedGst;
  Object.assign(expensePayload, savedExpenseFromScan(expensePayload, receipt && receipt.ocrResult));
  if (productOf(req) !== "suite" && expensePayload.description) {
    expensePayload.description = stripCreditTotalWording(expensePayload.description);
  }
  if (productOf(req) === "suite" && expensePayload.description) {
    expensePayload.description = suite.collapseRepeatedVendor(
      expensePayload.description,
      expensePayload.vendor
    );
  }
  if (productOf(req) !== "suite") {
    Object.assign(expensePayload, fuelFieldsFromConfirm(expensePayload, receipt && receipt.ocrResult));
    const ocr = (receipt && receipt.ocrResult) || {};
    const credit = creditFromStoredInputs({
      category: expensePayload.category,
      dieselLitres: expensePayload.dieselLitres,
      date: expensePayload.date,
      use: expensePayload.fuelTaxCreditUse,
      fuelType: expensePayload.fuelType || ocr.fuelType || "",
      text: `${ocr.rawText || ""}\n${ocr.rawTextPreview || ""}`,
    });
    if (credit) {
      expensePayload.fuelTaxCredit = credit;
      expensePayload.dieselLitres = credit.litres;
      expensePayload.fuelTaxCreditUse = credit.use;
      if (!expensePayload.fuelType) expensePayload.fuelType = "diesel";
    } else {
      delete expensePayload.fuelTaxCredit;
    }
  }
  const entry = addExpenseWithGst(records, expensePayload);
  if (productOf(req) === "suite") {
    suite.stampSuiteExpenseFromScan(entry, expensePayload, receipt && receipt.ocrResult);
    if (expensePayload.documentKind) entry.documentKind = expensePayload.documentKind;
    if (expensePayload.gstRegistered != null) entry.gstRegistered = Boolean(expensePayload.gstRegistered);
    if (expensePayload.supplierGstRegistered === false) entry.supplierGstRegistered = false;
    const paidSplit = proFeatureOpen(resolveReqEntitlements(req), req.user);
    if (paidSplit) {
      const split =
        expensePayload.mixedGstSplit ||
        suite.splitMixedGstScan({
          ...(receipt && receipt.ocrResult),
          amount: entry.amount,
          gstAmount: entry.gstAmount,
          lineItems: entry.lineItems || (receipt && receipt.ocrResult && receipt.ocrResult.lineItems),
          suggestedCategory: entry.category,
          vendor: entry.vendor,
        });
      if (split) {
        suite.applyMixedGstSplit(entry, split, expensePayload.privateLineItems || expensePayload.privateLines || []);
      }
    }
  }
  stampFuelCreditOnEntry(entry, expensePayload);
  rememberVendor(records, {
    name: expensePayload.vendor || entry.vendor,
    abn: expensePayload.vendorAbn || entry.vendorAbn,
    category: expensePayload.category || entry.category,
  });
  if (receipt) {
    receipt.purpose = "expense";
    receipt.linkedExpenseId = entry.id;
    receipt.manual = payload;
    receipt.filename = buildDocumentFilename({
      date: payload.date || entry.date,
      amount: labelAmountFromConfirm(payload, "expense"),
      mimeType: receipt.mimeType,
      originalFilename: receipt.filename,
    });
  }
  persist(req);
  res.json({
    entry,
    analysis: expenseAnalysis(req, entry),
    receipt: receipt ? { id: receipt.id, filename: receipt.filename, purpose: receipt.purpose } : null,
  });
});

api.delete("/receipts/:id", (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Log in to delete scanned photos from your profile." });
    return;
  }
  try {
    const records = getRecords(req);
    const existing = (records.receipts || []).find((r) => r && r.id === req.params.id);
    if (existing) {
      try {
        pdfThumbnail.deleteThumb(existing.imagePath, storage, existing);
      } catch (err) {
        console.warn("Receipt thumb delete failed:", err && err.message);
      }
    }
    const removed = storage.deleteReceipt(records, req.params.id);
    if (!removed) {
      res.status(404).json({ error: "Receipt not found." });
      return;
    }
    persist(req);
    res.json({ ok: true });
  } catch (err) {
    console.error("Receipt delete failed:", err && err.message);
    res.status(500).json({ error: "Could not delete that photo or PDF. Try again." });
  }
});

api.get("/receipts/:id", (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Sign in to view this scan." });
    return;
  }
  const records = getRecords(req);
  const receipt = (records.receipts || []).find((r) => r && r.id === req.params.id);
  if (!receipt) {
    res.status(404).json({ error: "Receipt not found." });
    return;
  }
  const purpose = receipt.purpose === "income" ? "income" : "expense";
  const ocr = { ...(receipt.ocrResult || {}) };
  if (productOf(req) === "suite" && purpose !== "income") {
    suite.polishSuiteExpenseScan(ocr);
    suite.syncSuiteBreakdownLines(ocr);
    const ent = resolveReqEntitlements(req);
    if (ent && (ent.isPro || ent.isProPlus || ent.isAdmin)) {
      if (!ocr.gstSupplierBadge) ocr.gstSupplierBadge = suite.buildGstSupplierBadge(ocr);
    }
  }
  res.json(
    presentScanConfirmJson({
      receipt: {
        id: receipt.id,
        filename: receipt.filename,
        mimeType: receipt.mimeType,
        purpose,
        hasImage: Boolean(receipt.imagePath),
        awaitingConfirm: isAwaitingConfirm(receipt),
      },
      ocrPending: Boolean(ocr.ocrPending),
      ocrResult: ocr,
      detectedTotals: detectedTotalsFromStoredOcr(ocr, purpose),
    })
  );
});

function findReceiptForReq(req, id) {
  const currentProd = productOf(req);
  const current = getRecords(req);
  const found = receiptImageServe.findReceiptInStores(id, [{ product: currentProd, records: current }]);
  if (found.receipt) return found;
  const siblingProd = currentProd === "suite" ? "haulage" : "suite";
  const sibling = recordsForUser(req.user, siblingProd);
  return receiptImageServe.findReceiptInStores(id, [{ product: siblingProd, records: sibling }]);
}

api.get("/receipts/:id/image", (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Sign in to view receipt files." });
    return;
  }
  const { receipt } = findReceiptForReq(req, req.params.id);
  receiptImageServe
    .serveReceiptImage({ receipt, storage, pdfThumbnail })
    .then((result) => {
      res.status(result.status).json(result.body);
    })
    .catch((err) => {
      console.warn("Receipt image failed:", err && err.message);
      res.status(500).json({ error: "Could not load receipt image." });
    });
});

api.get("/receipts/:id/file", (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Sign in to view receipt files." });
    return;
  }
  const { receipt } = findReceiptForReq(req, req.params.id);
  const info = receipt?.imagePath ? receiptImageServe.getReceiptFileInfoSafe(receipt.imagePath, storage) : null;
  if (!info) {
    res.status(404).json({
      error: "Receipt file not found.",
      missingFile: true,
    });
    return;
  }
  res.setHeader("Content-Type", info.mime);
  const downloadName = String(receipt.filename || info.filename || "document").replace(/"/g, "");
  // Preview embeds must stay inline. Only an explicit download saves the file.
  const disposition = req.query.download ? "attachment" : "inline";
  res.setHeader("Content-Disposition", `${disposition}; filename="${downloadName}"`);
  res.sendFile(info.filePath);
});

function persistPartnershipAccount(user) {
  if (!user || !user.username) return;
  auth.updateBilling(user.username, {
    partnershipOwner: user.partnershipOwner || null,
    partnershipSeatAt: user.partnershipSeatAt || null,
  });
}

function buildSharePack(username, product, financialYear) {
  const records = withActiveLedger(recordsForUser(username, product));
  const scoped = product === "suite" ? scopedSuiteRecords(records) : records;
  const fy = financialYear || (scoped.profile && scoped.profile.financialYear);
  const profile = profileFor(scoped, fy);
  const report =
    product === "suite"
      ? suite.decorateAccountantReport(suite.buildAccountantReport(scoped, profile))
      : decorateAccountantReport(buildAccountantReport(scoped, profile), profile);
  if (product === "suite") {
    report.summary = suite.summariseYear(scoped, profile);
  } else {
    applyHistoricalRates(report.summary, scoped, fy);
  }
  finaliseSummary(report.summary, scoped, profile, product === "suite" ? "suite" : "haulage");
  stampReport(report, profile, product);
  const owner = auth.getUserRecord(username);
  const ownerEnt = entitlements.resolveEntitlements(owner, scoped, new Date(), { product });
  attachLodgementBrief(report, scoped, profile, { product, entitlements: ownerEnt });
  const briefing = buildAccountantPack(scoped, profile, {
    product,
    financialYear: fy,
    summary: report.summary,
  });
  return { records: scoped, report, financialYear: fy, profile, briefing };
}

function buildReqAccountantPack(req) {
  const raw = getActiveRecords(req);
  const records = productOf(req) === "suite" ? scopedSuiteRecords(raw) : raw;
  const fy = req.query.financialYear || req.query.fy || records.profile.financialYear;
  const profile = profileFor(records, fy);
  const summary = summariseFor(req, records, profile);
  if (productOf(req) !== "suite") {
    applyAtoReturnLabels(summary, {
      product: "haulage",
      entity: entityFromProfile(profile, "haulage", summary),
    });
  }
  return buildAccountantPack(records, profile, {
    product: productOf(req),
    financialYear: fy,
    summary,
  });
}

// --- Pro+ extras: share, BAS, year pack, extra entity, partnership --------
api.get("/accountant-share", (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Sign in to manage accountant share links." });
    return;
  }
  const records = getRecords(req);
  res.json({
    shares: accountantShare.listShares(records).map((s) => ({
      ...s,
      url: accountantShare.publicSharePath(productOf(req), s.token),
    })),
    entitlements: resolveReqEntitlements(req),
  });
});

api.post("/accountant-share", (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Sign in to create a share link." });
    return;
  }
  if (!assertProPlusFeature(req, res, "share")) return;
  try {
    const prod = productOf(req);
    const records = getRecords(req);
    const owner = ledgerUsername(req.user, prod);
    const share = accountantShare.createShare({
      records,
      username: owner,
      product: prod,
      financialYear: (req.body && (req.body.financialYear || req.body.fy)) || records.profile.financialYear,
      createdBy: sessionUsername(req),
    });
    persist(req, { reason: "accountant-share" });
    res.json({
      share,
      url: accountantShare.publicSharePath(prod, share.token),
    });
  } catch (err) {
    res.status(400).json({ error: err.message, code: err.code || "SHARE_FAILED" });
  }
});

api.delete("/accountant-share/:token", (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Sign in to revoke a share link." });
    return;
  }
  if (!assertProPlusFeature(req, res, "share")) return;
  try {
    const result = accountantShare.revokeShare({ records: getRecords(req), token: req.params.token });
    persist(req, { reason: "accountant-share-revoke" });
    res.json(result);
  } catch (err) {
    const status = err.code === "NOT_FOUND" ? 404 : 400;
    res.status(status).json({ error: err.message, code: err.code || "REVOKE_FAILED" });
  }
});

api.get("/share/:token", (req, res) => {
  const meta = accountantShare.lookupShare(req.params.token);
  if (!meta) {
    res.status(404).json({ error: "This share link is missing, expired or has been revoked." });
    return;
  }
  const pack = buildSharePack(meta.username, meta.product, meta.financialYear);
  res.json({
    readOnly: true,
    financialYear: pack.financialYear,
    profile: {
      name: pack.profile.name || "",
      entityType: pack.profile.entityType || pack.profile.driverType || "",
      employer: pack.profile.employer || pack.profile.tradingName || "",
      occupation: pack.profile.occupation || "",
    },
    report: pack.report,
    briefing: pack.briefing,
    product: meta.product,
  });
});

api.get("/accountant-pack", (req, res) => {
  if (!assertProPlusFeature(req, res, "accountant_pack")) return;
  const download =
    String(req.query.download || "") === "1" || String(req.query.download || "").toLowerCase() === "json";
  const pack = buildReqAccountantPack(req);
  if (download) {
    const prefix = productOf(req) === "suite" ? "gotax" : "haulage";
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${prefix}-taxpayer-briefing-${pack.financialYear || "fy"}.json"`
    );
  }
  res.json(pack);
});

api.get("/accountant-pack.pdf", (req, res) => {
  if (!assertProPlusFeature(req, res, "accountant_pack")) return;
  const pack = buildReqAccountantPack(req);
  const prefix = productOf(req) === "suite" ? "gotax" : "haulage";
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="${prefix}-taxpayer-briefing-${pack.financialYear || "fy"}.pdf"`
  );
  const doc = buildAccountantPackPdf(pack);
  doc.pipe(res);
  doc.end();
});

function buildReqBasPack(req) {
  const records = scopedSuiteRecords(getActiveRecords(req));
  const fy = req.query.financialYear || req.query.fy || records.profile.financialYear;
  return suite.basPack.buildBasPack(records, records.profile, {
    financialYear: fy,
    quarter: req.query.quarter,
    product: productOf(req) === "suite" ? "suite" : "haulage",
  });
}

function basProductName(req) {
  return productOf(req) === "suite" ? "suite" : "haulage";
}

api.get("/bas", (req, res) => {
  if (!assertProPlusFeature(req, res, "bas")) return;
  res.setHeader("Cache-Control", "no-store");
  res.json(buildReqBasPack(req));
});

api.get("/bas-quarter-starter", (req, res) => {
  if (productOf(req) === "suite") {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const ent = resolveReqEntitlements(req);
  const records = getActiveRecords(req);
  const fy = req.query.financialYear || req.query.fy || (records.profile && records.profile.financialYear);
  const starter = buildHubBasQuarterStarter(records, records.profile || {}, {
    financialYear: fy,
    quarter: req.query.quarter,
  });
  if (!ent.isPro) {
    res.json({
      locked: true,
      code: "PRO_REQUIRED",
      quarter: starter.quarter,
      quarterLabel: starter.quarterLabel,
      previous: {
        quarter: starter.previous.quarter,
        label: starter.previous.label,
        lodgeBy: starter.previous.lodgeBy,
        lodgeByLabel: starter.previous.lodgeByLabel,
      },
      message: "BAS Q3 starter is a Pro feature. Upgrade to see last quarter’s BAS summary, carry-forward items and lodge-by reminders.",
    });
    return;
  }
  res.setHeader("Cache-Control", "no-store");
  res.json({ locked: false, ...starter });
});

api.get("/bas.pdf", (req, res) => {
  if (!assertProPlusFeature(req, res, "bas")) return;
  const pack = buildReqBasPack(req);
  const filename = suite.basExportFilename(pack, "pdf", basProductName(req));
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  const doc = suite.buildBasWorksheetPdf(pack);
  doc.pipe(res);
  doc.end();
});

api.get("/bas.xls", (req, res) => {
  if (!assertProPlusFeature(req, res, "bas")) return;
  const pack = buildReqBasPack(req);
  const filename = suite.basExportFilename(pack, "xls", basProductName(req));
  res.setHeader("Content-Type", "application/vnd.ms-excel; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.send(suite.buildBasWorksheetExcel(pack));
});

api.get("/bas.csv", (req, res) => {
  if (!assertProPlusFeature(req, res, "bas")) return;
  const pack = buildReqBasPack(req);
  const filename = suite.basExportFilename(pack, "csv", basProductName(req));
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.send(suite.buildBasWorksheetCsv(pack));
});

function suiteDepreciationSchedule(req) {
  const raw = getActiveRecords(req);
  const records = scopedSuiteRecords(raw);
  const fy = req.query.financialYear || records.profile.financialYear;
  const profile = profileFor(records, fy);
  return suite.buildDepreciationSchedule(records, profile, fy);
}

api.get("/eofy-confidence", (req, res) => {
  if (productOf(req) !== "suite") {
    res.status(404).json({ error: "EOFY Confidence & Substantiation Check is a Go Taxation Suite feature." });
    return;
  }
  if (!assertProFeature(req, res, "eofy_confidence")) return;
  const raw = getActiveRecords(req);
  const records = scopedSuiteRecords(raw);
  const fy = req.query.financialYear || records.profile.financialYear;
  const profile = profileFor(records, fy);
  res.json(suite.buildEofyConfidenceCheck(records, profile, fy));
});

api.get("/line-gst-reconcile", (req, res) => {
  if (productOf(req) !== "suite") {
    res.status(404).json({ error: "Line-Item & GST-Split Reconciler is a Go Taxation Suite feature." });
    return;
  }
  if (!assertProFeature(req, res, "line_gst_reconciler")) return;
  const raw = getActiveRecords(req);
  const records = scopedSuiteRecords(raw);
  const fy = req.query.financialYear || records.profile.financialYear;
  res.json(suite.buildLineGstReconcileCheck(records, fy));
});

api.get("/abr-cross-check", async (req, res) => {
  if (productOf(req) !== "suite") {
    res.status(404).json({ error: "Live ABR ABN & GST-Registration Cross-Check is a Go Taxation Suite feature." });
    return;
  }
  if (!assertProFeature(req, res, "abr_cross_check")) return;
  try {
    const raw = getActiveRecords(req);
    const records = scopedSuiteRecords(raw);
    const fy = req.query.financialYear || records.profile.financialYear;
    const result = await suite.buildAbrCrossCheck(records, fy);
    res.json(result);
  } catch (_err) {
    res.status(500).json({ error: "Could not run the ABR cross-check." });
  }
});

api.post("/abr-cross-check/:id/review", (req, res) => {
  if (productOf(req) !== "suite") {
    res.status(404).json({ error: "Live ABR ABN & GST-Registration Cross-Check is a Go Taxation Suite feature." });
    return;
  }
  if (!assertProFeature(req, res, "abr_cross_check")) return;
  if (!req.user) {
    res.status(401).json({ error: "Log in to mark this ABR flag reviewed." });
    return;
  }
  const records = getRecords(req);
  const entry = suite.confirmAbrCrossCheck(records, req.params.id, req.user);
  if (!entry) {
    res.status(404).json({ error: "Expense not found." });
    return;
  }
  persist(req);
  res.json({ entry, reviewed: true });
});

api.get("/mixed-gst-split", (req, res) => {
  if (productOf(req) !== "suite") {
    res.status(404).json({ error: "Mixed-GST Shop Splitter is a Go Taxation Suite feature." });
    return;
  }
  if (!assertProFeature(req, res, "mixed_gst_splitter")) return;
  const raw = getActiveRecords(req);
  const records = scopedSuiteRecords(raw);
  const fy = req.query.financialYear || records.profile.financialYear;
  res.json(suite.buildMixedGstSplitCheck(records, fy));
});

api.post("/mixed-gst-split/:id", (req, res) => {
  if (productOf(req) !== "suite") {
    res.status(404).json({ error: "Mixed-GST Shop Splitter is a Go Taxation Suite feature." });
    return;
  }
  if (!assertProFeature(req, res, "mixed_gst_splitter")) return;
  if (!req.user) {
    res.status(401).json({ error: "Log in to update this GST split." });
    return;
  }
  const records = getRecords(req);
  const entry = ((records && records.expenses) || []).find((row) => row && row.id === req.params.id && !row.deletedAt);
  if (!entry) {
    res.status(404).json({ error: "Expense not found." });
    return;
  }
  const receipt = (records.receipts || []).find((row) => row && row.id === entry.receiptId);
  const split = suite.splitMixedGstScan({
    ...(receipt && receipt.ocrResult),
    amount: entry.amount,
    gstAmount: entry.gstAmount,
    lineItems: entry.lineItems || (receipt && receipt.ocrResult && receipt.ocrResult.lineItems),
    suggestedCategory: entry.category,
    vendor: entry.vendor,
  });
  if (split) suite.applyMixedGstSplit(entry, split, (req.body && (req.body.privateLineItems || req.body.privateLines)) || []);
  persist(req);
  res.json({ entry, split: entry.mixedGstSplit || split });
});

api.get("/instant-asset-sort", (req, res) => {
  if (productOf(req) !== "suite") {
    res.status(404).json({ error: "Instant Asset Sorter is a Go Taxation Suite feature." });
    return;
  }
  if (!assertProPlusFeature(req, res, "instant_asset_sorter")) return;
  const raw = getActiveRecords(req);
  const records = scopedSuiteRecords(raw);
  const fy = req.query.financialYear || records.profile.financialYear;
  res.json(suite.buildInstantAssetSort(records, records.profile || {}, fy));
});

api.post("/instant-asset-sort/:id", (req, res) => {
  if (productOf(req) !== "suite") {
    res.status(404).json({ error: "Instant Asset Sorter is a Go Taxation Suite feature." });
    return;
  }
  if (!assertProPlusFeature(req, res, "instant_asset_sorter")) return;
  if (!req.user) {
    res.status(401).json({ error: "Log in to override this asset treatment." });
    return;
  }
  const records = getRecords(req);
  const entry = ((records && records.expenses) || []).find((row) => row && row.id === req.params.id && !row.deletedAt);
  if (!entry) {
    res.status(404).json({ error: "Expense not found." });
    return;
  }
  try {
    suite.applyInstantAssetOverride(entry, req.body || {});
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message || "Could not override that line." });
    return;
  }
  persist(req);
  const fy = (records.profile && records.profile.financialYear) || "";
  res.json({ entry, finding: suite.inspectInstantAssetExpense(entry, records.profile || {}, fy) });
});

api.post("/line-gst-reconcile/:id/confirm", (req, res) => {
  if (productOf(req) !== "suite") {
    res.status(404).json({ error: "Line-Item & GST-Split Reconciler is a Go Taxation Suite feature." });
    return;
  }
  if (!assertProFeature(req, res, "line_gst_reconciler")) return;
  if (!req.user) {
    res.status(401).json({ error: "Log in to confirm this GST split." });
    return;
  }
  const records = getRecords(req);
  const entry = suite.confirmLineGstReconcile(records, req.params.id, req.user);
  if (!entry) {
    res.status(404).json({ error: "Expense not found." });
    return;
  }
  persist(req);
  res.json({ entry, confirmed: true });
});

api.get("/depreciation-schedule", (req, res) => {
  if (productOf(req) !== "suite") {
    res.status(404).json({ error: "Depreciation schedule export is a Go Taxation Suite feature." });
    return;
  }
  if (!assertProPlusFeature(req, res, "depreciation")) return;
  res.json(suiteDepreciationSchedule(req));
});

api.get("/depreciation-schedule.csv", (req, res) => {
  if (productOf(req) !== "suite") {
    res.status(404).json({ error: "Depreciation schedule export is a Go Taxation Suite feature." });
    return;
  }
  if (!assertProPlusFeature(req, res, "depreciation")) return;
  const schedule = suiteDepreciationSchedule(req);
  const filename = suite.depreciationScheduleFilename(schedule, "csv");
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.send(suite.buildDepreciationScheduleCsv(schedule));
});

api.get("/depreciation-schedule.pdf", (req, res) => {
  if (productOf(req) !== "suite") {
    res.status(404).json({ error: "Depreciation schedule export is a Go Taxation Suite feature." });
    return;
  }
  if (!assertProPlusFeature(req, res, "depreciation")) return;
  const schedule = suiteDepreciationSchedule(req);
  const filename = suite.depreciationScheduleFilename(schedule, "pdf");
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  const doc = suite.buildDepreciationSchedulePdf(schedule);
  doc.pipe(res);
  doc.end();
});

api.get("/tax-pack", (req, res) => {
  if (!assertProPlusFeature(req, res, "year_compare")) return;
  const raw = getActiveRecords(req);
  const records = productOf(req) === "suite" ? scopedSuiteRecords(raw) : raw;
  const summarise = (recs, profile) => {
    const product = productOf(req) === "suite" ? "suite" : "haulage";
    const summary = product === "suite" ? suite.summariseYear(recs, profile) : summariseYear(recs, profile);
    if (product !== "suite") applyHistoricalRates(summary, recs, profile && profile.financialYear);
    return finaliseSummary(summary, recs, profile, product);
  };
  const pack = yearCompare.buildYearCompare(records, records.profile, {
    years: req.query.years,
    financialYear: req.query.financialYear || req.query.fy || records.profile.financialYear,
    summariseYear: summarise,
  });
  res.json(pack);
});

api.get("/suite/partnership", (req, res) => {
  if (productOf(req) !== "suite") {
    res.status(400).json({ error: "Partnership seats are available on Go Taxation Suite." });
    return;
  }
  if (!req.user) {
    res.status(401).json({ error: "Sign in to view the partnership seat." });
    return;
  }
  const account = auth.getUser(req.user);
  const records = getRecords(req);
  const owner = ledgerUsername(req.user, "suite");
  res.json({
    ...suite.partnershipSeat.presentSeat(records.profile, owner),
    isOwner: String(owner) === String(req.user),
    isPartner: Boolean(account && account.partnershipOwner),
    entitlements: resolveReqEntitlements(req),
  });
});

api.post("/suite/partnership/invite", (req, res) => {
  if (productOf(req) !== "suite") {
    res.status(400).json({ error: "Partnership seats are available on Go Taxation Suite." });
    return;
  }
  if (!req.user) {
    res.status(401).json({ error: "Sign in to invite a partner." });
    return;
  }
  if (!assertProPlusFeature(req, res, "partnership")) return;
  try {
    const seat = suite.partnershipSeat.invitePartner({
      ownerUsername: req.user,
      partnerUsername: (req.body && (req.body.username || req.body.partnerUsername)) || "",
      ownerRecords: getRecords(req),
      getUserRecord: (name) => auth.getUserRecord(name),
      saveUser: persistPartnershipAccount,
    });
    persist(req, { reason: "partnership-invite" });
    res.json(seat);
  } catch (err) {
    const status = err.code === "USER_NOT_FOUND" ? 404 : 400;
    res.status(status).json({ error: err.message, code: err.code || "INVITE_FAILED" });
  }
});

api.post("/suite/partnership/revoke", (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Sign in to remove a partner seat." });
    return;
  }
  if (!assertProPlusFeature(req, res, "partnership")) return;
  const owner = ledgerUsername(req.user, "suite");
  if (String(owner) !== String(req.user)) {
    res.status(403).json({ error: "Only the partnership owner can remove the second seat." });
    return;
  }
  const seat = suite.partnershipSeat.revokePartner({
    ownerUsername: req.user,
    ownerRecords: getRecords(req),
    getUserRecord: (name) => auth.getUserRecord(name),
    saveUser: persistPartnershipAccount,
  });
  persist(req, { reason: "partnership-revoke" });
  res.json(seat);
});

api.post("/profile/extra-entity", (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Sign in to add an extra entity." });
    return;
  }
  if (productOf(req) !== "suite") {
    res.status(400).json({ error: "Extra entities are available on Go Taxation Suite." });
    return;
  }
  if (!assertProPlusFeature(req, res, "extra_entity")) return;
  const records = getRecords(req);
  const profile = suite.ensureProfile(records.profile || {});
  const extras = suite.extraEntity.normalizeExtraEntities(profile.extraEntities);
  if (extras.length >= suite.extraEntity.MAX_EXTRA_ENTITIES && !(req.body && req.body.id)) {
    res.status(400).json({
      error: `Pro+ includes ${suite.extraEntity.MAX_EXTRA_ENTITIES} extra entity on this login.`,
    });
    return;
  }
  const next = suite.extraEntity.normalizeExtraEntity(req.body || {});
  const idx = extras.findIndex((e) => e.id === next.id);
  if (idx >= 0) extras[idx] = next;
  else extras.push(next);
  suite.extraEntity.applyExtraEntities(profile, extras, { replace: true });
  records.profile = storage.updateProfile(records, profile);
  persist(req, { reason: "extra-entity" });
  res.json({ profile: records.profile, extraEntities: records.profile.extraEntities });
});

api.delete("/profile/extra-entity/:id", (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Sign in to remove an extra entity." });
    return;
  }
  if (!assertProPlusFeature(req, res, "extra_entity")) return;
  const records = getRecords(req);
  const profile = suite.ensureProfile(records.profile || {});
  const extras = suite.extraEntity
    .normalizeExtraEntities(profile.extraEntities)
    .filter((e) => e.id !== req.params.id);
  suite.extraEntity.applyExtraEntities(profile, extras, { replace: true });
  if (profile.activeEntityId === req.params.id) profile.activeEntityId = suite.extraEntity.PRIMARY_ID;
  records.profile = storage.updateProfile(records, profile);
  persist(req, { reason: "extra-entity-remove" });
  res.json({ profile: records.profile, extraEntities: records.profile.extraEntities });
});

// --- Support contact -----------------------------------------------------
// --- Tax companion (ATO-backed FAQ) --------------------------------------
api.post("/companion/ask", (req, res) => {
  const question = req.body && req.body.question;
  const fy = req.body && req.body.financialYear;
  const result = taxCompanion.answerQuestion(question, {
    product: req.product,
    email: support.supportInbox(productOf(req)),
    financialYear: typeof fy === "string" ? fy : undefined,
  });
  res.json(result);
});

api.get("/support/info", (req, res) => {
  const ent = req.user ? resolveReqEntitlements(req) : null;
  res.json({
    email: support.supportInbox(productOf(req)),
    mailConfigured: mail.mailConfigured(),
    priority: Boolean(ent && ent.canPrioritySupport),
    channels: {
      smtp: mail.smtpConfigured(),
      resend: mail.resendConfigured(),
    },
  });
});

api.post("/support/contact", async (req, res) => {
  const checked = support.validateContact(req.body || {});
  if (!checked.ok) {
    res.status(400).json({ error: checked.error });
    return;
  }
  const { name, email, phone, message } = checked.data;
  // req.user is the session username string from auth.getSessionUser(), not an object.
  const username = support.sessionUsername(req.user);
  const ent = username ? resolveReqEntitlements(req) : null;
  const priority = Boolean(ent && ent.canPrioritySupport);
  const saved = support.saveContactMessage({ name, email, phone, message, username, priority });
  const inbox = support.supportInbox(productOf(req));
  let mailResult = { sent: false, confirmationSent: false, to: inbox };
  try {
    mailResult = await mail.sendSupportEmail({
      name,
      email,
      phone,
      message,
      username,
      to: inbox,
      priority,
      product: productOf(req),
    });
  } catch (err) {
    console.warn("Support email failed:", err && err.message ? err.message : err);
    mailResult = {
      sent: false,
      confirmationSent: false,
      to: inbox,
      error: err && err.message ? err.message : String(err),
    };
  }

  const emailed = Boolean(mailResult.sent);
  const confirmationSent = Boolean(mailResult.confirmationSent);
  let statusMessage;
  if (emailed && confirmationSent) {
    statusMessage =
      "Your support request has been sent to the developer. A confirmation notice was also emailed to you.";
  } else if (emailed) {
    statusMessage =
      "Your support request has been sent to the developer. We’ll reply to the email you provided.";
  } else {
    statusMessage =
      "Your request was saved on this server, but email to the developer inbox failed. Use the copy-to-email link, or set SMTP / Resend on this host.";
  }

  res.json({
    ok: true,
    id: saved.id,
    username,
    emailed,
    confirmationSent,
    channel: mailResult.channel || null,
    needsClientDelivery: false,
    supportEmail: inbox,
    mailto: support.mailtoHref({ name, email, phone, message, priority, product: productOf(req) }),
    priority,
    confirmationText: mail.buildSupportConfirmationText({
      name,
      supportEmail: inbox,
      product: productOf(req),
    }),
    message: statusMessage,
    error: mailResult.error || null,
  });
});

api.post("/support/chat", (req, res) => {
  const message = req.body && req.body.message;
  const fy =
    (req.body && req.body.financialYear) ||
    (req.query && req.query.fy) ||
    getCurrentFinancialYear();
  const result = supportChat.answerQuestion(message, {
    product: productOf(req),
    financialYear: fy,
    supportEmail: support.supportInbox(productOf(req)),
  });
  if (!result.ok) {
    res.status(400).json(result);
    return;
  }
  res.json(result);
});

// Suite uses /api/suite so a Suite page never has to call the Hub mount.
// Same router; product.js treats /api/suite as the Suite even without the cookie.
app.use("/api/suite", api);
app.use("/api/haulage", api);

// --- Go Taxation Suite (general PAYG / sole trader / partnership) ----------
// On the GoTaxation Hub Render service, once SUITE_PUBLIC_URL points at the
// dedicated go-taxation-suite host, /suite must leave this origin so the two
 // products are visibly separate (own URL, disk, and accounts).
function redirectSuiteToSibling(req, res, next) {
  if (suite.isStandaloneSuite()) return next();
  const origin = suite.siblingPublicUrl();
  if (!origin) return next();
  const rest = req.originalUrl || "/suite/";
  const pathPart = rest.startsWith("/suite") ? rest.slice("/suite".length) || "/" : "/";
  res.redirect(302, `${origin}/suite${pathPart === "/" ? "/" : pathPart}`);
}

function sendLegalPage(fileName) {
  return (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, fileName));
  };
}

/** True when this request should get Go Taxation Suite marketing / legal HTML. */
function serveSuitePublicPages(req, kind) {
  if (kind === "haulage" || kind === "taxationhub") return false;
  if (kind === "suite") return true;
  const host = publicHostFromRequest(req);
  if (isDriverHubOfficialHost(host) || isTaxationHubOfficialHost(host)) return false;
  return (
    suite.isStandaloneSuite() ||
    isSuiteOfficialHost(host) ||
    suite.productOf(req) === "suite"
  );
}

function sendSuitePatchNotes(req, res) {
  if (!serveSuitePublicPages(req)) {
    res.redirect(302, suiteOfficialPageUrl("/updates"));
    return;
  }
  res.setHeader("Cache-Control", "no-store");
  res.type("html").send(renderPatchNotesPage());
}

function sendProductLegalPage(kind) {
  const suiteFile = kind === "privacy" ? "privacy.html" : "terms.html";
  const hubFile = kind === "privacy" ? "privacy-driverhub.html" : "terms-driverhub.html";
  const taxHubFile = kind === "privacy" ? "privacy-taxationhub.html" : "terms-taxationhub.html";
  return (req, res) => {
    const pathName = String((req.originalUrl || req.path || "").split("?")[0]);
    let file = hubFile;
    if (pathName.startsWith("/haulage")) file = hubFile;
    else if (pathName.startsWith("/suite")) file = suiteFile;
    else if (isTaxationHubOfficialHost(publicHostFromRequest(req))) file = taxHubFile;
    else if (serveSuitePublicPages(req)) file = suiteFile;
    res.sendFile(path.join(PUBLIC_DIR, file));
  };
}
app.get(["/privacy", "/privacy.html"], sendProductLegalPage("privacy"));
app.get(["/terms", "/terms.html"], sendProductLegalPage("terms"));
app.get(
  ["/haulage/privacy", "/haulage/privacy.html", "/suite/privacy", "/suite/privacy.html"],
  sendProductLegalPage("privacy")
);
app.get(
  ["/haulage/terms", "/haulage/terms.html", "/suite/terms", "/suite/terms.html"],
  sendProductLegalPage("terms")
);
app.get(["/legal.css"], sendLegalPage("legal.css"));

// Android App Links — Play Console Digital Asset Links for com.gotaxation.suite.
// Must be HTTPS, application/json, no auth. Google fetches this on the site
// domain (gotaxationsuite.com and www).
app.get("/.well-known/assetlinks.json", (_req, res) => {
  res.setHeader("Cache-Control", "public, max-age=3600");
  res.type("application/json");
  res.sendFile(path.join(PUBLIC_DIR, ".well-known", "assetlinks.json"));
});

const WELCOME_SHOTS_DIR = path.join(
  __dirname,
  "mobile-suite",
  "store",
  "screenshots",
  "play-1080x1920"
);
const WELCOME_HUB_SHOTS_DIR = path.join(PUBLIC_DIR, "welcome-hub-shots");

function isTaxationHubMarketingRequest(req, kind) {
  if (kind === "taxationhub") return true;
  if (kind === "haulage" || kind === "suite") return false;
  return isTaxationHubOfficialHost(publicHostFromRequest(req));
}

function sendWelcomePage(kind) {
  return (req, res) => {
    let file = "welcome-driverhub.html";
    if (isTaxationHubMarketingRequest(req, kind)) file = "welcome-taxationhub.html";
    else if (serveSuitePublicPages(req, kind)) file = "welcome-suite.html";
    res.setHeader("Cache-Control", "no-store");
    res.sendFile(path.join(PUBLIC_DIR, file));
  };
}

function sendWelcomeSupport(kind) {
  return (req, res) => {
    let file = "welcome-support-driverhub.html";
    if (isTaxationHubMarketingRequest(req, kind)) file = "welcome-support-taxationhub.html";
    else if (serveSuitePublicPages(req, kind)) file = "welcome-support-suite.html";
    res.setHeader("Cache-Control", "no-store");
    res.sendFile(path.join(PUBLIC_DIR, file));
  };
}

app.get(["/welcome.css"], sendLegalPage("welcome.css"));
app.get(["/welcome.js"], sendLegalPage("welcome.js"));
app.get("/truck.svg", sendLegalPage("truck.svg"));
app.get("/icon-512.png", sendLegalPage("icon-512.png"));
app.get("/og-gotaxationhub.png", sendLegalPage("og-gotaxationhub.png"));
app.get("/welcome.json", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  let product = "haulage";
  if (isTaxationHubOfficialHost(publicHostFromRequest(req))) product = "taxationhub";
  else if (serveSuitePublicPages(req)) product = "suite";
  res.json(storeLinks.linksForProduct(product));
});
app.use(
  "/welcome/shots",
  express.static(WELCOME_SHOTS_DIR, { index: false, fallthrough: false, maxAge: "7d" })
);
app.use(
  "/welcome/hub-shots",
  express.static(WELCOME_HUB_SHOTS_DIR, { index: false, fallthrough: false, maxAge: "7d" })
);
app.get(["/welcome-suite", "/welcome-suite.html"], sendWelcomePage("suite"));
app.get(["/welcome-driverhub", "/welcome-driverhub.html"], (_req, res) => {
  res.redirect(301, "/welcome-gotaxationhub");
});
app.get(["/welcome-gotaxationhub", "/welcome-gotaxationhub.html"], sendWelcomePage("haulage"));
app.get(["/welcome-taxationhub", "/welcome-taxationhub.html"], sendWelcomePage("taxationhub"));
app.get("/welcome/taxhub-shots/:name", (req, res) => {
  const name = String(req.params.name || "");
  if (!TAXHUB_SHOT_FILES.includes(name)) {
    res.status(404).type("text/plain").send("Not found");
    return;
  }
  res.setHeader("Cache-Control", "public, max-age=604800");
  res.sendFile(name, { root: path.join(PUBLIC_DIR, "welcome-taxhub-shots") });
});
app.get(["/welcome", "/welcome.html"], sendWelcomePage());
app.get(["/about", "/about.html"], (_req, res) => {
  res.redirect(302, "/#about");
});
app.get(["/welcome-support-suite"], sendWelcomeSupport("suite"));
app.get(["/welcome-support-driverhub"], (_req, res) => {
  res.redirect(301, "/welcome-support-gotaxationhub");
});
app.get(["/welcome-support-gotaxationhub"], sendWelcomeSupport("haulage"));
app.get(["/welcome-support-taxationhub"], sendWelcomeSupport("taxationhub"));
app.get(["/privacy-taxationhub", "/privacy-taxationhub.html"], sendLegalPage("privacy-taxationhub.html"));
app.get(["/terms-taxationhub", "/terms-taxationhub.html"], sendLegalPage("terms-taxationhub.html"));
app.get("/robots.txt", (req, res, next) => {
  if (!isTaxationHubApexHost(publicHostFromRequest(req))) return next();
  res.setHeader("Cache-Control", "public, max-age=3600");
  res.type("text/plain");
  res.send(taxationHubRobotsTxt());
});
app.get("/sitemap.xml", (req, res, next) => {
  if (!isTaxationHubApexHost(publicHostFromRequest(req))) return next();
  res.setHeader("Cache-Control", "public, max-age=3600");
  res.type("application/xml");
  res.send(taxationHubSitemapXml());
});
app.get(["/support", "/support.html"], sendWelcomeSupport());
app.get(["/suite/support", "/suite/support.html"], sendWelcomeSupport("suite"));
app.get(["/updates", "/updates.html"], sendSuitePatchNotes);
app.get(["/patch-notes", "/patch-notes.html"], (req, res, next) => {
  // Suite keeps /patch-notes as an alias of /updates. GoTaxation Hub owns it elsewhere.
  if (!serveSuitePublicPages(req)) return next();
  sendSuitePatchNotes(req, res);
});
// GoTaxation Hub public changelog. Hub process only — not APP_PRODUCT=suite,
// not gotaxationsuite.com, not gotaxationhub.com. Notes live in lib/patch-notes.js.
app.get(["/patch-notes", "/patch-notes.html"], (req, res) => {
  if (!patchNotes.shouldServeDriverHubPatchNotes(req)) {
    res.status(404).type("text/plain").send("Not found");
    return;
  }
  res.setHeader("Cache-Control", "no-store");
  res.type("html");
  res.send(patchNotes.renderPage());
});
app.get(["/haulage/support", "/haulage/support.html"], (req, res, next) => {
  if (suite.isStandaloneSuite()) return next();
  sendWelcomeSupport("haulage")(req, res);
});

app.get(["/suite/share/:token", "/haulage/share/:token", "/share/:token"], (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, "share.html"));
});

function appShellStatic(root, opts = {}) {
  return express.static(root, {
    setHeaders(res, filePath) {
      if (opts.hubCache) {
        applyHubStaticCacheHeaders(res, filePath);
        return;
      }
      if (/\.(?:html|js|css)$/i.test(filePath)) {
        res.setHeader("Cache-Control", "no-store");
      }
    },
  });
}

app.get(["/suite", "/suite/"], redirectSuiteToSibling, (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.sendFile(path.join(PUBLIC_DIR, "suite", "index.html"));
});
app.use("/suite", redirectSuiteToSibling);
app.use("/suite", appShellStatic(path.join(PUBLIC_DIR, "suite")));
app.use("/suite", appShellStatic(PUBLIC_DIR));

// --- Static UI at /haulage (GoTaxation Hub) ---------------------------------
// Dedicated Go Taxation Suite hosts (APP_PRODUCT=suite) send / and /haulage
// to /suite/ so the second Render service is not a truck-driver login.
if (suite.isStandaloneSuite()) {
  app.use("/haulage", (req, res) => {
    const sibling = suite.siblingPublicUrl();
    if (sibling) {
      const rest = req.url && req.url !== "/" ? req.url : "/";
      res.redirect(302, `${sibling}/haulage${rest === "/" ? "/" : rest}`);
      return;
    }
    const rest = req.url && req.url !== "/" ? req.url : "/";
    res.redirect(302, `/suite${rest}`);
  });
} else {
  app.get(["/haulage/fuelhub", "/haulage/fuelhub/"], (_req, res) => {
    res.redirect(302, "/haulage/");
  });
  app.use("/haulage", appShellStatic(PUBLIC_DIR, { hubCache: true }));
  app.get("/haulage", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.sendFile(path.join(PUBLIC_DIR, "index.html"));
  });
}
app.get("/", sendWelcomePage());

// Error handler -> friendly JSON (413 for oversized uploads).
app.use((err, _req, res, _next) => {
  if (err && err.type === "entity.too.large") {
    res.status(413).json({ error: "Upload too large." });
    return;
  }
  console.error("Server error:", err && err.message);
  res.status((err && err.status) || 500).json({ error: (err && err.message) || "Server error" });
});

if (process.env.NODE_ENV !== "test") {
  // Copy photo bytes onto the disk before adoptAndBind renames and deletes
  // the ephemeral data folder. On Go Taxation Suite that copy is suite/receipts.
  receiptFiles
    .collectMissingReceiptFiles()
    .then((report) => {
      if (report && (report.copied || report.restored)) {
        console.log(
          `Receipts: kept ${report.copied} file(s) from a previous folder and restored ${report.restored} from backups into ${report.dir}`
        );
      }
    })
    .catch((err) => {
      console.warn("Receipt file recovery skipped:", err.message);
    })
    .then(() => {
      try {
        const storageInfo = dataDir.adoptAndBind();
        console.log(
          `Storage: ${storageInfo.dataDir} (source=${storageInfo.source}, mounted=${storageInfo.mounted}, accounts=${storageInfo.accountCount}, receiptBytes=${storageInfo.receiptBytes}, repoReceiptBytes=${storageInfo.repoReceiptBytes}, dockerMount=${storageInfo.dockerMount})`
        );
        if (
          storageInfo.samePathSkip &&
          storageInfo.repoDataDir &&
          storageInfo.repoDataDir !== storageInfo.dataDir
        ) {
          console.log(
            `Startup profile restore skipped: data directory is already ${storageInfo.dataDir}`
          );
        }
      } catch (err) {
        console.warn("Startup profile restore skipped:", err.message);
      }
    })
    .then(() => backup.restoreLatestIfStoreEmpty())
    .then((restored) => {
      if (restored && restored.restored) {
        console.log(`Restored profiles from backup ${restored.id} after empty data dir`);
      }
    })
    .catch((err) => {
      console.warn("Startup profile restore skipped:", err.message);
    })
    .finally(() => {
      bootListen();
    });
}

function bootListen() {
  if (process.env.NODE_ENV === "test") return;
  auth.reloadSessionsFromDisk();
  const admin = auth.ensureAdminBootstrap();
  const reviewer = suite.isStandaloneSuite()
    ? reviewerDemo.ensureReviewerDemo()
    : reviewerDemo.ensureHubReviewerDemo();
  const server = app.listen(PORT, "0.0.0.0", () => {
    if (suite.isStandaloneSuite()) {
      console.log(`Go Taxation Suite overview at http://localhost:${PORT}/`);
      console.log(`Go Taxation Suite (standalone) running at http://localhost:${PORT}/suite/`);
    } else {
      console.log(`GoTaxation Hub overview at http://localhost:${PORT}/`);
      console.log(`GoTaxation Hub / Taxation Hub running at http://localhost:${PORT}/haulage/`);
      console.log(`Go Taxation Suite (general ATO) running at http://localhost:${PORT}/suite/`);
    }
    if (admin) console.log(`Primary mod: ${admin.username} (admin panel on Profile tab)`);
    if (reviewer && reviewer.ready) {
      console.log(`Store reviewer demo: ${reviewer.username} (not admin; complimentary Pro+)`);
    }
    console.log(openai ? "OCR: OpenAI + local Tesseract" : "OCR: local Tesseract / manual fallback (set OPENAI_API_KEY for cloud OCR)");
    warmLocalOcrWorker()
      .then(() => console.log("OCR: Tesseract worker ready (eng cached on data disk)"))
      .catch((err) => console.warn("OCR: Tesseract warm failed:", err.message));
    probeHeicConverter()
      .then((heic) => {
        if (heic.heic === "ready") console.log("OCR: HEIC conversion ready");
        else console.warn("OCR: HEIC conversion unavailable:", heic.heicError || heic.heic);
      })
      .catch((err) => console.warn("OCR: HEIC probe failed:", err.message));
    backup.startBackupScheduler({
      flushFn: flushAllCachedRecordsToDisk,
      onComplete: notifyBackupComplete,
    });
    startRecurringCatchupScheduler();
  });
  if (!suite.isStandaloneSuite()) applyKeepAlive(server);
}

module.exports = {
  app,
  legacyHubRedirect,
  legacyHubRedirectEnabled,
  clearRecordsCache,
};
