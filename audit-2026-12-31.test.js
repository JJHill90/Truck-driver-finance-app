/**
 * 31 Dec 2026 GoTaxation Hub audit: Edit-details freeze, recovered fuel fields,
 * unknown GST on faded scans, credit-note lines, travel days, and Fuel Docket Rebuilder.
 */
const fs = require("fs");
const http = require("http");
const path = require("path");
const { JSDOM } = require("jsdom");
const { polishHubExpenseScan, leaveUnknownGstWhenUnread } = require("./lib/hub-scan-polish");
const { applyHubCreditNoteLines } = require("./lib/hub-credit-note-lines");
const { applyLineItemTotalCheck, applyApproveGate } = require("./lib/scan-quality");
const { summariseOvernightDays } = require("./lib/overnight-days");
const { validateFuelDocket, applyFuelDocketToOcr } = require("./lib/hub-fuel-docket");
const { buildAccountantPack } = require("./lib/accountant-pack");

const enhSrc = fs.readFileSync(path.join(__dirname, "public/enhancements.js"), "utf8");
const hubHtml = fs.readFileSync(path.join(__dirname, "public/index.html"), "utf8");
const suiteJs = fs.readFileSync(path.join(__dirname, "public/suite.js"), "utf8");

const CREDIT_OCR = `OFFICEWORKS
ABN 36 004 763 526
TAX CREDIT NOTE / ADJUSTMENT NOTE
Credit note: CN-2261 21/11/2026
RETURN A4 paper + ink $121.00 CR
CREDIT TOTAL $121.00 CR
GST $11.00 CR`;

describe("31 Dec Hub — Edit details freeze", () => {
  it("does not rewrite the approve-card category on every mutation", () => {
    expect(enhSrc).toMatch(/if \(catSpan\.innerHTML !== next\) catSpan\.innerHTML = next/);
    expect(enhSrc).toMatch(/data-fuel-docket/);
    expect(hubHtml).toMatch(/enhancements\.js\?v=305/);
    expect(enhSrc).toMatch(/height: \{ ideal: 1080 \}/);
  });

  it("opens Edit details without locking the Hub approve card", async () => {
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <div id="scan-result">
          <div class="scan-confirm">
            <div class="scan-confirm-meta"><span><strong>Category:</strong> Overnight travel meals</span></div>
            <div id="scan-confirm-details" class="hidden"></div>
            <button id="scan-confirm-edit">Edit details first</button>
          </div>
        </div>
      </body></html>`,
      { url: "http://127.0.0.1:3000/haulage/", runScripts: "dangerously", pretendToBeVisual: true }
    );
    const { window } = dom;
    window.eval(`
      const box = document.getElementById("scan-result");
      function categoryText(id) { return id === "meals" ? "Overnight travel meals" : id; }
      function syncApproveSummary() {
        const select = document.getElementById("scan-confirm-category");
        const chosen = (select && select.value) || "";
        if (!chosen) return;
        const meta = box.querySelector(".scan-confirm-meta");
        if (!meta) return;
        const catSpan = [...meta.querySelectorAll("span")].find((el) => /category:/i.test(el.textContent || ""));
        const next = "<strong>Category:</strong> " + categoryText(chosen);
        if (catSpan) {
          if (catSpan.innerHTML !== next) catSpan.innerHTML = next;
        }
      }
      new MutationObserver(() => syncApproveSummary()).observe(box, { childList: true, subtree: true });
      document.getElementById("scan-confirm-edit").addEventListener("click", () => {
        const details = document.getElementById("scan-confirm-details");
        details.classList.remove("hidden");
        details.innerHTML = '<select id="scan-confirm-category"><option value="meals" selected>Overnight travel meals</option></select>';
      });
    `);
    const started = Date.now();
    window.document.getElementById("scan-confirm-edit").click();
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(Date.now() - started).toBeLessThan(1000);
    expect(window.document.getElementById("scan-confirm-category")).toBeTruthy();
    expect(window.document.querySelector(".scan-confirm-meta").textContent).toMatch(/Overnight travel meals/);
  });
});

describe("31 Dec Hub — faded GST, credit notes, fuel rebuild, travel days", () => {
  it("leaves unread GST registration unknown on a faded Hub scan", () => {
    const ocr = leaveUnknownGstWhenUnread({
      vendor: "",
      amount: null,
      gstAmount: 0,
      gstRegistered: false,
      lowConfidence: true,
      confidence: "low",
      rawText: "",
    });
    expect(ocr.gstRegistered).toBeNull();
    expect(ocr.gstRegistrationUnknown).toBe(true);
    const named = leaveUnknownGstWhenUnread({
      gstRegistered: false,
      rawText: "Riverbank Handyman\nNot registered for GST\nNo GST has been charged",
    });
    expect(named.gstRegistered).toBe(false);
  });

  it("drops the credit-note total line and does not flag the read total", () => {
    const ocr = {
      amount: -121,
      gstAmount: -11,
      creditNote: true,
      documentKind: "credit_note",
      rawText: CREDIT_OCR,
      lineItems: [
        { description: "RETURN A4 paper + ink $121.00 CR", amount: -121 },
        { description: "CREDIT TOTAL $121.00 CR", amount: -121 },
      ],
    };
    applyHubCreditNoteLines(ocr);
    polishHubExpenseScan(ocr);
    applyLineItemTotalCheck(ocr);
    applyApproveGate(ocr);
    polishHubExpenseScan(ocr);
    expect(ocr.lineItems.map((row) => row.description).join(" | ")).not.toMatch(/CREDIT TOTAL/i);
    expect(ocr.lineItems).toHaveLength(1);
    expect(ocr.lineItemTotalMismatch).toBe(false);
  });

  it("counts overnight meals on 3 Nov and 9 Nov as two travel days", () => {
    const summary = summariseOvernightDays(
      {
        income: [],
        expenses: [
          {
            id: "m1",
            date: "2026-11-03",
            category: "meals",
            vendor: "Drover's Rest Cafe",
            description: "Steak dinner",
            amount: 38.5,
          },
          {
            id: "m2",
            date: "2026-11-09",
            category: "meals",
            vendor: "Saltbush Diner",
            description: "Rump steak dinner",
            amount: 44,
          },
        ],
      },
      { financialYear: "2026-27" },
      "2026-27"
    );
    expect(summary.daysClaimed).toBe(2);
    const pack = buildAccountantPack(
      {
        profile: { financialYear: "2026-27", name: "Alex Driver", driverType: "owner_driver" },
        income: [],
        expenses: [
          { id: "m1", date: "2026-11-03", category: "meals", vendor: "Drover's Rest Cafe", amount: 38.5 },
          { id: "m2", date: "2026-11-09", category: "meals", vendor: "Saltbush Diner", amount: 44 },
        ],
        receipts: [],
      },
      { financialYear: "2026-27", name: "Alex Driver", driverType: "owner_driver" },
      { product: "haulage", financialYear: "2026-27" }
    );
    expect(pack.travel.daysClaimed).toBe(2);
  });

  it("rebuilds a faded diesel docket only when price per litre is plausible", () => {
    const bad = validateFuelDocket({
      servo: "Night Owl Diesel Coomera",
      date: "2026-11-04",
      litres: 220,
      total: 45.98,
      gst: 4.18,
      use: "on_road",
    });
    expect(bad.ok).toBe(false);
    expect(bad.errors.join(" ")).toMatch(/Price per litre/);
    const good = validateFuelDocket({
      servo: "Night Owl Diesel Coomera",
      date: "2026-11-04",
      litres: 220,
      total: 459.8,
      gst: 41.8,
      use: "on_road",
    });
    expect(good.ok).toBe(true);
    expect(good.unitPrice).toBe(2.09);
    const ocr = applyFuelDocketToOcr({}, good);
    expect(ocr.dieselLitres).toBe(220);
    expect(ocr.suggestedCategory).toBe("fuel");
    expect(ocr.fuelTaxCreditUse).toBe("on_road");
  });

  it("shows litres on Finish approval after a recovered scan is changed to fuel", () => {
    expect(enhSrc).toMatch(/bindAwaitingFuelFields/);
    expect(enhSrc).toMatch(/enh-await-litres/);
    expect(enhSrc).toMatch(/On public roads/);
    expect(enhSrc).toMatch(/GST registration unknown/);
    expect(enhSrc).toMatch(/incomeHint/);
    expect(suiteJs).not.toMatch(/Fuel Docket Rebuilder/);
  });
});

describe("31 Dec Hub — fuel docket Pro gate", () => {
  it("keeps Fuel Docket Rebuilder off Suite and behind Hub Pro", async () => {
    process.env.NODE_ENV = "test";
    const auth = require("./lib/auth");
    const os = require("os");
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hub-fuel-docket-"));
    auth.setDataDirForTests(tmp);
    const { app } = require("./server");
    const server = await new Promise((resolve) => {
      const s = http.createServer(app);
      s.listen(0, "127.0.0.1", () => resolve(s));
    });
    const port = server.address().port;
    try {
      const suite = await fetch(`http://127.0.0.1:${port}/api/suite/receipts/missing/fuel-docket`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ servo: "BP", date: "2026-11-04", litres: 10, total: 20, use: "on_road" }),
      });
      expect([401, 403, 404]).toContain(suite.status);
      expect(suite.status).not.toBe(200);
      const guest = await fetch(`http://127.0.0.1:${port}/api/haulage/receipts/missing/fuel-docket`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ servo: "BP", date: "2026-11-04", litres: 10, total: 20, use: "on_road" }),
      });
      expect([401, 403]).toContain(guest.status);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      auth.setDataDirForTests(null);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
