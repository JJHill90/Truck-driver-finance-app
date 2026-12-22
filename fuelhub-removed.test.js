const fs = require("fs");
const http = require("http");
const path = require("path");

process.env.NODE_ENV = "test";

const hubHtml = fs.readFileSync(path.join(__dirname, "public/index.html"), "utf8");
const suiteHtml = fs.readFileSync(path.join(__dirname, "public/suite/index.html"), "utf8");
const enhancements = fs.readFileSync(path.join(__dirname, "public/enhancements.js"), "utf8");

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
  return {
    status: res.status,
    location: res.headers.get("location"),
    text,
    type: res.headers.get("content-type"),
  };
}

describe("Fuel Hub removed from Driver Hub", () => {
  it("keeps Taxation Hub as the Driver Hub app shell", () => {
    expect(hubHtml).toMatch(/Taxation Hub/);
    expect(hubHtml).toMatch(/id="title-screen"/);
    expect(hubHtml).toMatch(/class="app-shell"/);
    expect(hubHtml).not.toMatch(/Fuel Hub/i);
    expect(hubHtml).not.toMatch(/fuelhub/i);
    expect(hubHtml).not.toMatch(/fuelhub\.js/);
    expect(hubHtml).not.toMatch(/id="hub-open-fuelhub"/);
    expect(hubHtml).not.toMatch(/id="fuelhub-shell"/);
    expect(enhancements).not.toMatch(/openFuelHub/);
    expect(enhancements).toMatch(/function openTaxationHub/);
    expect(fs.existsSync(path.join(__dirname, "public/fuelhub.js"))).toBe(false);
    expect(fs.existsSync(path.join(__dirname, "lib/fuelhub-store.js"))).toBe(false);
    expect(fs.existsSync(path.join(__dirname, "lib/fuel-line-items.js"))).toBe(true);
    expect(fs.existsSync(path.join(__dirname, "lib/fuel-tax-credit.js"))).toBe(true);
  });

  it("does not change Go Taxation Suite shell loading", () => {
    expect(suiteHtml).toMatch(/Go Taxation Suite/);
    expect(suiteHtml).toMatch(/gotax-suite/);
    expect(suiteHtml).toMatch(/enhancements\.js\?v=268/);
  });

  describe("HTTP", () => {
    let app;
    let server;

    beforeAll(async () => {
      ({ app } = require("./server"));
      server = await listen(app);
    });

    afterAll(async () => {
      await new Promise((resolve) => server.close(resolve));
    });

    it("loads Driver Hub and Suite, and retires Fuel Hub routes", async () => {
      const hub = await get(server, "/haulage/");
      expect(hub.status).toBe(200);
      expect(hub.text).toMatch(/Taxation Hub/);
      expect(hub.text).not.toMatch(/Fuel Hub/i);
      expect(hub.text).not.toMatch(/fuelhub\.js/);

      const bookmark = await get(server, "/haulage/fuelhub");
      expect(bookmark.status).toBe(302);
      expect(bookmark.location).toBe("/haulage/");

      const gone = await get(server, "/api/haulage/fuelhub");
      expect(gone.status).toBe(410);
      expect(gone.text).toMatch(/Fuel Hub is no longer available/);

      const gonePlan = await get(server, "/api/haulage/fuelhub/plan");
      expect(gonePlan.status).toBe(410);

      const profile = await get(server, "/api/haulage/hub/profile");
      expect(profile.status).toBe(200);
      const body = JSON.parse(profile.text);
      expect(body.apps).toEqual(["taxationhub"]);
      expect(body.hubProfile.apps).toEqual(["taxationhub"]);

      const suite = await get(server, "/suite/");
      expect(suite.status).toBe(200);
      expect(suite.text).toMatch(/Go Taxation Suite/);

      const suiteFuel = await get(server, "/api/suite/fuelhub");
      expect([404, 410]).toContain(suiteFuel.status);
    });
  });
});
