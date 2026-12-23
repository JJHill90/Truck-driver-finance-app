const http = require("http");

process.env.NODE_ENV = "test";

const {
  app,
  legacyHubRedirect,
  legacyHubRedirectEnabled,
} = require("./server");

const LEGACY_HOSTS = [
  "godriverhub.com",
  "www.godriverhub.com",
  "haulage-finance.onrender.com",
];

function mockRes() {
  return {
    redirected: null,
    redirect(status, url) {
      this.redirected = { status, url };
    },
  };
}

function listen(expressApp) {
  return new Promise((resolve) => {
    const server = http.createServer(expressApp);
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function request(server, urlPath, { method = "GET", headers = {}, body } = {}) {
  const { port } = server.address();
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: urlPath,
        method,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode,
            location: res.headers.location || null,
            text: Buffer.concat(chunks).toString("utf8"),
          });
        });
      }
    );
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

describe("legacy Hub redirect middleware", () => {
  const prevRedirect = process.env.LEGACY_HUB_REDIRECT;

  afterEach(() => {
    if (prevRedirect === undefined) delete process.env.LEGACY_HUB_REDIRECT;
    else process.env.LEGACY_HUB_REDIRECT = prevRedirect;
  });

  it("stays off unless LEGACY_HUB_REDIRECT is 1 or true", () => {
    delete process.env.LEGACY_HUB_REDIRECT;
    expect(legacyHubRedirectEnabled()).toBe(false);
    process.env.LEGACY_HUB_REDIRECT = "0";
    expect(legacyHubRedirectEnabled()).toBe(false);
    process.env.LEGACY_HUB_REDIRECT = "1";
    expect(legacyHubRedirectEnabled()).toBe(true);
    process.env.LEGACY_HUB_REDIRECT = "true";
    expect(legacyHubRedirectEnabled()).toBe(true);
    process.env.LEGACY_HUB_REDIRECT = "TRUE";
    expect(legacyHubRedirectEnabled()).toBe(true);
  });

  it("does not redirect when the env flag is unset", () => {
    delete process.env.LEGACY_HUB_REDIRECT;
    const res = mockRes();
    let nextCalled = false;
    expect(
      legacyHubRedirect(
        {
          method: "GET",
          headers: { host: "godriverhub.com" },
          originalUrl: "/haulage/?app=taxationhub",
        },
        res,
        () => {
          nextCalled = true;
        }
      )
    ).toBe(false);
    expect(nextCalled).toBe(true);
    expect(res.redirected).toBeNull();
  });

  it("302s GET and HEAD on all three legacy hosts and keeps path + query", () => {
    process.env.LEGACY_HUB_REDIRECT = "1";
    for (const host of LEGACY_HOSTS) {
      const res = mockRes();
      expect(
        legacyHubRedirect(
          {
            method: "GET",
            headers: { host: `${host.toUpperCase()}:443` },
            originalUrl: "/haulage/?app=taxationhub&x=1",
          },
          res,
          () => {}
        )
      ).toBe(true);
      expect(res.redirected).toEqual({
        status: 302,
        url: "https://gotaxationhub.com/haulage/?app=taxationhub&x=1",
      });
    }

    const headRes = mockRes();
    expect(
      legacyHubRedirect(
        {
          method: "HEAD",
          headers: { host: "www.godriverhub.com" },
          originalUrl: "/privacy?from=legacy",
        },
        headRes,
        () => {}
      )
    ).toBe(true);
    expect(headRes.redirected).toEqual({
      status: 302,
      url: "https://gotaxationhub.com/privacy?from=legacy",
    });
  });

  it("sends www.godriverhub.com straight to gotaxationhub.com", () => {
    process.env.LEGACY_HUB_REDIRECT = "true";
    const res = mockRes();
    expect(
      legacyHubRedirect(
        {
          method: "GET",
          headers: { host: "www.godriverhub.com" },
          originalUrl: "/",
        },
        res,
        () => {}
      )
    ).toBe(true);
    expect(res.redirected.url).toBe("https://gotaxationhub.com/");
    expect(res.redirected.url).not.toMatch(/godriverhub\.com/);
  });

  it("lets health checks, admin backups, and API writes through", () => {
    process.env.LEGACY_HUB_REDIRECT = "1";
    const cases = [
      { method: "GET", originalUrl: "/health", headers: { host: "haulage-finance.onrender.com" } },
      { method: "GET", originalUrl: "/healthz", headers: { host: "godriverhub.com" } },
      {
        method: "GET",
        originalUrl: "/haulage/",
        headers: {
          host: "haulage-finance.onrender.com",
          "render-health-check": "1",
          "user-agent": "Render/1.0",
        },
      },
      {
        method: "GET",
        originalUrl: "/haulage/",
        headers: { host: "godriverhub.com", "user-agent": "Render/1.0" },
      },
      {
        method: "GET",
        originalUrl: "/api/haulage/admin/backups",
        headers: { host: "haulage-finance.onrender.com" },
      },
      {
        method: "POST",
        originalUrl: "/api/haulage/auth/login",
        headers: { host: "godriverhub.com" },
      },
      {
        method: "PUT",
        originalUrl: "/api/haulage/expenses/abc",
        headers: { host: "www.godriverhub.com" },
      },
      {
        method: "GET",
        originalUrl: "/suite/",
        headers: { host: "haulage-finance.onrender.com" },
      },
    ];
    for (const req of cases) {
      const res = mockRes();
      let nextCalled = false;
      expect(
        legacyHubRedirect(req, res, () => {
          nextCalled = true;
        })
      ).toBe(false);
      expect(nextCalled).toBe(true);
      expect(res.redirected).toBeNull();
    }
  });

  it("never redirects gotaxationhub.com, Suite, or localhost", () => {
    process.env.LEGACY_HUB_REDIRECT = "1";
    for (const host of [
      "gotaxationhub.com",
      "www.gotaxationhub.com",
      "go-taxation-suite.onrender.com",
      "gotaxationsuite.com",
      "localhost",
    ]) {
      const res = mockRes();
      expect(
        legacyHubRedirect(
          {
            method: "GET",
            headers: { host },
            originalUrl: "/haulage/",
          },
          res,
          () => {}
        )
      ).toBe(false);
      expect(res.redirected).toBeNull();
    }
  });
});

describe("legacy Hub redirect HTTP", () => {
  const prevRedirect = process.env.LEGACY_HUB_REDIRECT;
  let server;

  beforeAll(async () => {
    server = await listen(app);
  });

  afterAll(async () => {
    if (prevRedirect === undefined) delete process.env.LEGACY_HUB_REDIRECT;
    else process.env.LEGACY_HUB_REDIRECT = prevRedirect;
    await new Promise((resolve) => server.close(resolve));
  });

  afterEach(() => {
    if (prevRedirect === undefined) delete process.env.LEGACY_HUB_REDIRECT;
    else process.env.LEGACY_HUB_REDIRECT = prevRedirect;
  });

  it("leaves legacy hosts alone when the flag is off", async () => {
    delete process.env.LEGACY_HUB_REDIRECT;
    const res = await request(server, "/haulage/?keep=1", {
      headers: { host: "godriverhub.com", "user-agent": "Mozilla/5.0" },
    });
    expect(res.status).toBe(200);
    expect(res.location).toBeNull();
  });

  it("302s browser visits on each legacy host to gotaxationhub.com", async () => {
    process.env.LEGACY_HUB_REDIRECT = "1";
    for (const host of LEGACY_HOSTS) {
      const res = await request(server, "/privacy?x=1", {
        headers: { host, "user-agent": "Mozilla/5.0" },
      });
      expect(res.status).toBe(302);
      expect(res.location).toBe("https://gotaxationhub.com/privacy?x=1");
    }
  });

  it("returns HTTP 200 for Render health checks on /haulage/", async () => {
    process.env.LEGACY_HUB_REDIRECT = "1";
    const res = await request(server, "/haulage/", {
      headers: {
        host: "haulage-finance.onrender.com",
        "render-health-check": "1",
        "user-agent": "Render/1.0",
      },
    });
    expect(res.status).toBe(200);
    expect(res.location).toBeNull();
    expect(res.text).toMatch(/Taxation Hub/);
  });

  it("does not redirect admin backup GETs or login POSTs", async () => {
    process.env.LEGACY_HUB_REDIRECT = "1";
    const backups = await request(server, "/api/haulage/admin/backups", {
      headers: { host: "haulage-finance.onrender.com" },
    });
    expect(backups.status).not.toBe(302);
    expect(backups.location).toBeNull();

    const login = await request(server, "/api/haulage/auth/login", {
      method: "POST",
      headers: {
        host: "godriverhub.com",
        "content-type": "application/json",
      },
      body: "{}",
    });
    expect(login.status).not.toBe(302);
    expect(login.location).toBeNull();
  });

  it("passes gotaxationhub.com and Suite hosts through", async () => {
    process.env.LEGACY_HUB_REDIRECT = "1";
    const hub = await request(server, "/haulage/", {
      headers: { host: "gotaxationhub.com", "user-agent": "Mozilla/5.0" },
    });
    expect(hub.status).toBe(200);
    expect(hub.location).toBeNull();

    const suite = await request(server, "/suite/", {
      headers: { host: "go-taxation-suite.onrender.com", "user-agent": "Mozilla/5.0" },
    });
    expect(suite.status).not.toBe(302);
    expect(String(suite.location || "")).not.toMatch(/gotaxationhub\.com/);
  });
});
