const fs = require("fs");
const http = require("http");
const path = require("path");

process.env.NODE_ENV = "test";

const { HAULAGE_PR_NUMBER, formatVersionLabel } = require("./lib/version");
const patchNotes = require("./lib/patch-notes");

const hubOverview = fs.readFileSync(path.join(__dirname, "public/welcome-driverhub.html"), "utf8");
const suiteOverview = fs.readFileSync(path.join(__dirname, "public/welcome-suite.html"), "utf8");
const taxOverview = fs.readFileSync(path.join(__dirname, "public/welcome-taxationhub.html"), "utf8");
const welcomeJs = fs.readFileSync(path.join(__dirname, "public/welcome.js"), "utf8");

function listen(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

async function get(server, urlPath, headers = {}) {
  const { port } = server.address();
  const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, { headers, redirect: "manual" });
  const text = await res.text();
  return { status: res.status, location: res.headers.get("location"), text };
}

describe("Driver Hub patch notes", () => {
  const label = formatVersionLabel(208);

  it("publishes this version with the new bullets and the support contact", () => {
    expect(HAULAGE_PR_NUMBER).toBeGreaterThanOrEqual(208);
    expect(label).toBe("Version 4.04");
    const notes = patchNotes.publishedNotes();
    expect(notes[0].prNumber).toBe(313);
    expect(notes[0].label).toBe("Version 6.04");
    expect(notes[0].bullets.join("\n")).toMatch(/upright 1080p|Use phone camera/i);
    expect(notes.find((note) => note.prNumber === 312).bullets.join("\n")).toMatch(/sideways|camera and zoom/i);
    expect(notes.find((note) => note.prNumber === 311).bullets.join("\n")).toMatch(/main back lens|1\.0×|1080p/i);
    expect(notes.find((note) => note.prNumber === 310).bullets.join("\n")).toMatch(/shared app version|GoTaxation Hub scan/i);
    expect(notes.find((note) => note.prNumber === 309).bullets.join("\n")).toMatch(/credit-note|BAS Q3 starter|not labelled inc-GST/i);
    expect(notes.find((note) => note.prNumber === 306).bullets.join("\n")).toMatch(/Medicare levy|BAS quarter starter|365 days/i);
    expect(notes.find((note) => note.prNumber === 302).bullets.join("\n")).toMatch(/Edit details first|Fuel Docket Rebuilder|travel day/i);
    expect(notes.find((note) => note.prNumber === 301).bullets.join("\n")).toMatch(/Pro\+|89\.99/);
    expect(notes.find((note) => note.prNumber === 298).bullets.join("\n")).toMatch(/Rescan Coach|ATO label|All weeks/i);
    expect(notes.find((note) => note.prNumber === 295).bullets.join("\n")).toMatch(/Toll|EOFY|All weeks|receipt number/i);
    expect(notes.find((note) => note.prNumber === 293).bullets.join("\n")).toMatch(/Fuel Tax Credit Quarter-Close|Stationery, logbook/i);
    expect(notes.find((note) => note.prNumber === 292).bullets.join("\n")).toMatch(/Not registered for GST|line items|Income invoice/i);
    expect(notes.find((note) => note.prNumber === 290).bullets.join("\n")).toMatch(/does not change GoTaxation Hub/);
    expect(notes.find((note) => note.prNumber === 289).bullets.join("\n")).toMatch(/Fuel Tax Credit|BAS 7D|Pre-Lodgement Receipt Audit/i);
    expect(notes.find((note) => note.prNumber === 288).bullets.join("\n")).toMatch(/approve & save|BAS 7D|statement total/i);
    expect(notes.find((note) => note.prNumber === 285).bullets.join("\n")).toMatch(/Safari|status bar and notch/i);
    expect(notes.find((note) => note.prNumber === 282).bullets.join("\n")).toMatch(/1\.0× zoom|Receipt, Long receipt and A4/i);
    expect(notes.find((note) => note.prNumber === 281).bullets.join("\n")).toMatch(/does not change GoTaxation Hub/);
    expect(notes.find((note) => note.prNumber === 280).bullets.join("\n")).toMatch(/Pre-Lodgement Receipt Audit|accountant pack/i);
    expect(notes.find((note) => note.prNumber === 279).bullets.join("\n")).toMatch(/approve & save|GST-inclusive|still reading/i);
    expect(notes.find((note) => note.prNumber === 278).bullets.join("\n")).toMatch(/1080p|contrast-lifted|times out/i);
    expect(notes.find((note) => note.prNumber === 277).bullets.join("\n")).toMatch(/Jump to receipt week|BAS 7D|stationery/i);
    expect(notes.find((note) => note.prNumber === 276).bullets.join("\n")).toMatch(/does not change GoTaxation Hub/);
    expect(notes.find((note) => note.prNumber === 275).bullets.join("\n")).toMatch(/LEGACY_HUB_REDIRECT|gotaxationhub\.com/);
    expect(notes.find((note) => note.prNumber === 274).bullets.join("\n")).toMatch(/support@gotaxationhub\.com/);
    expect(notes.find((note) => note.prNumber === 269).bullets.join("\n")).toMatch(/Taxation Hub opens|fuel-planning bookmarks/);
    expect(notes.find((note) => note.prNumber === 268).bullets.join("\n")).toMatch(/mixed-GST|unleaded|handwritten/i);
    expect(notes.find((note) => note.prNumber === 267).bullets.join("\n")).toMatch(/Needs approval|without a page reload/);
    expect(notes.find((note) => note.prNumber === 266).bullets.join("\n")).toMatch(/Safety boots|billed client|Invoice/);
    expect(notes.find((note) => note.prNumber === 265).bullets.join("\n")).toMatch(/without a page reload/);
    expect(notes.find((note) => note.prNumber === 264).bullets.join("\n")).toMatch(/Overnight travel meals|fuel summary|credit note/i);
    expect(notes.find((note) => note.prNumber === 263).bullets.join("\n")).toMatch(/missing receipt date/);
    expect(notes.find((note) => note.prNumber === 262).bullets.join("\n")).toMatch(/BAS quarters refresh/);
    expect(notes.find((note) => note.prNumber === 258).bullets.join("\n")).toMatch(/Face ID/);
    expect(notes.find((note) => note.prNumber === 257).bullets.join("\n")).toMatch(/GST/);
    expect(notes.find((note) => note.prNumber === 255).bullets.join("\n")).toMatch(/retake/);
    expect(notes.find((note) => note.prNumber === 254).bullets.join("\n")).toMatch(/retake/);
    expect(notes.find((note) => note.prNumber === 253).bullets.join("\n")).toMatch(/invoice date/);
    expect(notes.find((note) => note.prNumber === 252).bullets.join("\n")).toMatch(/invoice date/);
    expect(notes.find((note) => note.prNumber === 251).bullets.join("\n")).toMatch(/diesel/);
    expect(notes.find((note) => note.prNumber === 250).bullets.join("\n")).toMatch(/approval card/);
    expect(notes.find((note) => note.prNumber === 249).bullets.join("\n")).toMatch(/dark desk/);
    expect(notes.find((note) => note.prNumber === 248).bullets.join("\n")).toMatch(/skewed fuel photo/);
    expect(notes.find((note) => note.prNumber === 247).bullets.join("\n")).toMatch(/straightened/);
    expect(notes.find((note) => note.prNumber === 246).bullets.join("\n")).toMatch(/\$0\.00/);
    expect(notes.find((note) => note.prNumber === 245).bullets.join("\n")).toMatch(/credit note/);
    expect(notes.find((note) => note.prNumber === 243).bullets.join("\n")).toMatch(/owner-driver/);
    const prior = notes.find((note) => note.prNumber === 235);
    expect(prior.bullets.join("\n")).toMatch(/faded/);
    const fadedNote = notes.find((note) => note.prNumber === 234);
    expect(fadedNote.bullets.join("\n")).toMatch(/HEIC/);
    const gateNote = notes.find((note) => note.prNumber === 233);
    expect(gateNote.bullets.join("\n")).toMatch(/empty read/);
    const readFix = notes.find((note) => note.prNumber === 232);
    expect(readFix.bullets.join("\n")).toMatch(/HEIC/);
    expect(readFix.bullets.join("\n")).toMatch(/GST tracker/);
    const scanner = notes.find((note) => note.prNumber === 231);
    expect(scanner.bullets.join("\n")).toMatch(/sample roadhouse/);
    expect(scanner.bullets.join("\n")).toMatch(/Phone photos/);
    const scanFix = notes.find((note) => note.prNumber === 224);
    expect(scanFix && scanFix.label).toBe("Version 4.20");
    expect(scanFix.bullets.join("\n")).toMatch(/Scanning a receipt/);
    const invoiceScan = notes.find((note) => note.prNumber === 223);
    expect(invoiceScan && invoiceScan.label).toBe("Version 4.19");
    expect(invoiceScan.bullets.join("\n")).toMatch(/Tax invoices/);
    const profileSave = notes.find((note) => note.prNumber === 222);
    expect(profileSave && profileSave.label).toBe("Version 4.18");
    expect(profileSave.bullets.join("\n")).toMatch(/green text under each field/);
    const profilePace = notes.find((note) => note.prNumber === 221);
    expect(profilePace && profilePace.label).toBe("Version 4.17");
    expect(profilePace.bullets.join("\n")).toMatch(/EOFY report/);
    expect(profilePace.bullets.join("\n")).toMatch(/Profile expected income/);
    const livePhoto = notes.find((note) => note.prNumber === 220);
    expect(livePhoto && livePhoto.label).toBe("Version 4.16");
    expect(livePhoto.bullets.join("\n")).toMatch(/Add receipt puts the photo/);
    expect(livePhoto.bullets.join("\n")).toMatch(/restart is no longer needed/);
    const scanFocus = notes.find((note) => note.prNumber === 219);
    expect(scanFocus && scanFocus.label).toBe("Version 4.15");
    expect(scanFocus.bullets.join("\n")).toMatch(/live scan picture focuses/);
    const fullPreview = notes.find((note) => note.prNumber === 218);
    expect(fullPreview && fullPreview.label).toBe("Version 4.14");
    expect(fullPreview.bullets.join("\n")).toMatch(/full preview/);
    expect(fullPreview.bullets.join("\n")).toMatch(/guessed focus distance/);
    const closeFocus = notes.find((note) => note.prNumber === 217);
    expect(closeFocus && closeFocus.label).toBe("Version 4.13");
    expect(closeFocus.bullets.join("\n")).toMatch(/does not report focus/);
    const pageFocus = notes.find((note) => note.prNumber === 216);
    expect(pageFocus && pageFocus.label).toBe("Version 4.12");
    expect(pageFocus.bullets.join("\n")).toMatch(/focuses on the page inside the amber frame/);
    expect(pageFocus.bullets.join("\n")).toMatch(/Tap the page if it looks soft/);
    const liveReload = notes.find((note) => note.prNumber === 215);
    expect(liveReload && liveReload.label).toBe("Version 4.11");
    expect(liveReload.bullets.join("\n")).toMatch(/loads a new version on its own/);
    expect(liveReload.bullets.join("\n")).toMatch(/even when the file is already missing/);
    expect(liveReload.bullets.join("\n")).toMatch(/same day and amount/);
    const keptPhoto = notes.find((note) => note.prNumber === 214);
    expect(keptPhoto && keptPhoto.label).toBe("Version 4.10");
    expect(keptPhoto.bullets.join("\n")).toMatch(/keeps the photo on the disk/);
    const camera = notes.find((note) => note.prNumber === 213);
    expect(camera && camera.label).toBe("Version 4.09");
    expect(camera.bullets.join("\n")).toMatch(/camera permission is blocked/);
    expect(camera.bullets.join("\n")).toMatch(/turn Camera on in settings/);
    const previous = notes.find((note) => note.prNumber === 212);
    expect(previous && previous.label).toBe("Version 4.08");
    expect(previous.bullets.join("\n")).toMatch(/copied onto the saved disk/);
    const kept = notes.find((note) => note.prNumber === 211);
    expect(kept && kept.label).toBe("Version 4.07");
    expect(kept.bullets.join("\n")).toMatch(/photos stay saved/);
    const first = notes.find((note) => note.prNumber === 208);
    expect(first && first.label).toBe(label);
    expect(first.bullets.join("\n")).toMatch(/public GoTaxation Hub patch notes page at \/patch-notes/);
    expect(first.bullets.join("\n")).toMatch(/same version label the app shows/);
    expect(first.bullets.join("\n")).toMatch(/support@gotaxationhub\.com/);
    expect(first.bullets.join("\n")).toMatch(/first public entry/);

    const html = patchNotes.renderPage();
    expect(html).toContain(label);
    expect(html).toContain(`This public log starts at ${label}.`);
    expect(html).toContain("Published this public GoTaxation Hub patch notes page at /patch-notes.");
    expect(html).toContain("mailto:support@gotaxationhub.com");
    expect(html).toContain('id="support-contact-form"');
    expect(html).toContain('name="message"');
    expect(html).toContain('src="/welcome.js"');
    expect(html).toContain('href="/support"');
    expect(html).toContain('href="/welcome-support-gotaxationhub"');
    expect(welcomeJs).toMatch(/\/support\/contact/);
    expect(html.indexOf(label)).toBeLessThan(html.indexOf("Contact support"));
  });

  it("links the page from the Driver Hub overview only", () => {
    expect(hubOverview).toMatch(/href="\/patch-notes"/);
    expect(suiteOverview).not.toMatch(/\/patch-notes/);
    expect(taxOverview).not.toMatch(/\/patch-notes/);
  });

  it("refuses Suite standalone and the Suite or Taxation Hub hosts", () => {
    expect(patchNotes.shouldServeDriverHubPatchNotes({ headers: { host: "localhost" } })).toBe(true);
    expect(
      patchNotes.shouldServeDriverHubPatchNotes({
        headers: { "x-forwarded-host": "godriverhub.com" },
      })
    ).toBe(true);
    expect(
      patchNotes.shouldServeDriverHubPatchNotes({
        headers: { "x-forwarded-host": "gotaxationsuite.com" },
      })
    ).toBe(false);
    expect(
      patchNotes.shouldServeDriverHubPatchNotes({
        headers: { "x-forwarded-host": "www.gotaxationsuite.com" },
      })
    ).toBe(false);
    expect(
      patchNotes.shouldServeDriverHubPatchNotes({
        headers: { "x-forwarded-host": "gotaxationhub.com" },
      })
    ).toBe(false);
    expect(
      patchNotes.shouldServeDriverHubPatchNotes({
        headers: { "x-forwarded-host": "www.gotaxationhub.com" },
      })
    ).toBe(false);

    const prev = process.env.APP_PRODUCT;
    process.env.APP_PRODUCT = "suite";
    try {
      expect(
        patchNotes.shouldServeDriverHubPatchNotes({
          headers: { host: "localhost", "x-forwarded-host": "godriverhub.com" },
        })
      ).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.APP_PRODUCT;
      else process.env.APP_PRODUCT = prev;
    }
  });
});

describe("Driver Hub patch notes HTTP", () => {
  let app;
  let server;
  const prevProduct = process.env.APP_PRODUCT;
  const label = formatVersionLabel(208);

  beforeAll(async () => {
    delete process.env.APP_PRODUCT;
    ({ app } = require("./server"));
    server = await listen(app);
  });

  afterAll(async () => {
    if (prevProduct === undefined) delete process.env.APP_PRODUCT;
    else process.env.APP_PRODUCT = prevProduct;
    await new Promise((resolve) => server.close(resolve));
  });

  function expectPatchPage(res) {
    expect(res.status).toBe(200);
    expect(res.text).toContain(label);
    expect(res.text).toContain("Published this public GoTaxation Hub patch notes page at /patch-notes.");
    expect(res.text).toContain("mailto:support@gotaxationhub.com");
    expect(res.text).toContain('id="support-contact-form"');
    expect(res.text).toContain('src="/welcome.js"');
    expect(res.text).toContain('href="/support"');
  }

  function expectNotDriverHubPatchPage(res) {
    expect(res.text).not.toContain("Patch notes — GoTaxation Hub");
    expect(res.text).not.toContain("Published this public GoTaxation Hub patch notes page");
  }

  it("serves the page on localhost and godriverhub.com, and the overview links to it", async () => {
    delete process.env.APP_PRODUCT;
    expectPatchPage(await get(server, "/patch-notes"));
    expectPatchPage(
      await get(server, "/patch-notes", { "x-forwarded-host": "godriverhub.com" })
    );

    const www = await get(server, "/patch-notes", { "x-forwarded-host": "www.godriverhub.com" });
    expect(www.status).toBe(301);
    expect(www.location).toBe("https://godriverhub.com/patch-notes");

    const home = await get(server, "/", { "x-forwarded-host": "godriverhub.com" });
    expect(home.status).toBe(200);
    expect(home.text).toMatch(/href="\/patch-notes"/);
    expect(home.text).toMatch(/GoTaxation Hub/);

    const { port } = server.address();
    const posted = await fetch(`http://127.0.0.1:${port}/api/haulage/support/contact`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-forwarded-host": "godriverhub.com",
      },
      body: JSON.stringify({
        name: "Sam",
        email: "sam@example.com",
        message: "Patch notes page question",
      }),
    });
    expect(posted.status).toBe(200);
    const saved = await posted.json();
    expect(saved.ok).toBe(true);
    expect(saved.id).toBeTruthy();
    expect(String(saved.mailto || "")).toMatch(/^mailto:/);
  });

  it("does not serve the page for Suite standalone, the Suite host, or Go Taxation Hub", async () => {
    delete process.env.APP_PRODUCT;
    const suiteNotes = await get(server, "/patch-notes", { "x-forwarded-host": "gotaxationsuite.com" });
    expect(suiteNotes.status).toBe(200);
    expect(suiteNotes.text).toContain("Updates — Go Taxation Suite");
    expectNotDriverHubPatchPage(suiteNotes);
    expectNotDriverHubPatchPage(
      await get(server, "/patch-notes", { "x-forwarded-host": "www.gotaxationsuite.com" })
    );
    const taxNotes = await get(server, "/patch-notes", { "x-forwarded-host": "gotaxationhub.com" });
    expect(taxNotes.status).not.toBe(200);
    expectNotDriverHubPatchPage(taxNotes);
    expectNotDriverHubPatchPage(
      await get(server, "/patch-notes", { "x-forwarded-host": "www.gotaxationhub.com" })
    );

    const suiteHome = await get(server, "/", { "x-forwarded-host": "gotaxationsuite.com" });
    expect(suiteHome.status).toBe(200);
    expect(suiteHome.text).not.toMatch(/href="\/patch-notes"/);

    const taxHome = await get(server, "/", { "x-forwarded-host": "gotaxationhub.com" });
    expect(taxHome.status).toBe(200);
    expect(taxHome.text).not.toMatch(/href="\/patch-notes"/);

    process.env.APP_PRODUCT = "suite";
    try {
      const suiteLocal = await get(server, "/patch-notes");
      expect(suiteLocal.status).toBe(200);
      expect(suiteLocal.text).toContain("Updates — Go Taxation Suite");
      expectNotDriverHubPatchPage(suiteLocal);
      const suiteOnHubHost = await get(server, "/patch-notes", { "x-forwarded-host": "godriverhub.com" });
      expect(suiteOnHubHost.status).not.toBe(200);
      expectNotDriverHubPatchPage(suiteOnHubHost);
      const suiteRoot = await get(server, "/");
      expect(suiteRoot.status).toBe(200);
      expect(suiteRoot.text).toMatch(/Go Taxation Suite/);
      expect(suiteRoot.text).not.toMatch(/href="\/patch-notes"/);
    } finally {
      delete process.env.APP_PRODUCT;
    }
  });
});
