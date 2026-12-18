const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

process.env.NODE_ENV = "test";

const auth = require("./lib/auth");
const pushDevices = require("./lib/push-devices");

const strongPass = "RoadSafe!99x";
const token = "ab".repeat(32);

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "suite-push-"));
}

describe("push device store", () => {
  let tmp;
  let username;

  beforeEach(() => {
    tmp = tmpDir();
    auth.setDataDirForTests(tmp);
    username = `ios_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e5).toString(36)}`;
    auth.registerUser(username, strongPass, {}, `${username}@example.com`);
  });

  afterEach(() => {
    auth.setDataDirForTests(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("stores an iOS token and returns only the last four characters", () => {
    const saved = pushDevices.saveDevice(username, {
      token,
      platform: "ios",
      bundleId: "com.gotaxation.suite",
      enabled: true,
      topics: ["bas", "tax_deadline"],
    });
    expect(saved.tokenLast4).toBe(token.slice(-4));
    expect(saved.topics).toEqual(["bas", "tax_deadline"]);
    expect(JSON.stringify(saved)).not.toContain(token);
    const listed = pushDevices.listDevices(username);
    expect(listed).toHaveLength(1);
    expect(listed[0].tokenLast4).toBe(token.slice(-4));
    expect(auth.getUser(username).pushDevices).toBeUndefined();
  });

  it("replaces the same token and removes it when reminders are turned off", () => {
    pushDevices.saveDevice(username, {
      token,
      platform: "ios",
      bundleId: "com.gotaxation.suite",
      topics: ["bas"],
    });
    pushDevices.saveDevice(username, {
      token,
      platform: "ios",
      bundleId: "com.gotaxation.suite",
      topics: ["tax_deadline"],
    });
    expect(pushDevices.listDevices(username)).toHaveLength(1);
    expect(pushDevices.listDevices(username)[0].topics).toEqual(["tax_deadline"]);
    const removed = pushDevices.saveDevice(username, {
      token,
      platform: "ios",
      bundleId: "com.gotaxation.suite",
      enabled: false,
      topics: [],
    });
    expect(removed.removed).toBe(true);
    expect(pushDevices.listDevices(username)).toHaveLength(0);
  });

  it("stores a Go Driver Hub token separately from the Suite bundle id", () => {
    const saved = pushDevices.saveDevice(username, {
      token,
      platform: "ios",
      bundleId: "com.gotaxation.godriverhub",
      topics: ["tax_deadline"],
    });
    expect(saved.bundleId).toBe("com.gotaxation.godriverhub");
    expect(saved.tokenLast4).toBe(token.slice(-4));
    expect(pushDevices.listDevices(username)[0].bundleId).toBe("com.gotaxation.godriverhub");
    expect(pushDevices.BUNDLE_IDS).toEqual(
      expect.arrayContaining(["com.gotaxation.suite", "com.gotaxation.godriverhub"])
    );
  });

  it("rejects other platforms, bundle ids, topics and short tokens", () => {
    const base = { token, platform: "ios", bundleId: "com.gotaxation.suite", topics: ["bas"] };
    expect(() => pushDevices.saveDevice(username, { ...base, platform: "android" })).toThrow(/iOS app/);
    expect(() => pushDevices.saveDevice(username, { ...base, bundleId: "com.example.other" })).toThrow(/Unknown app/);
    expect(() => pushDevices.saveDevice(username, { ...base, bundleId: "com.haulagefinance.app" })).toThrow(/Unknown app/);
    expect(() => pushDevices.saveDevice(username, { ...base, topics: ["marketing"] })).toThrow(/Unknown reminder/);
    expect(() => pushDevices.saveDevice(username, { ...base, topics: [] })).toThrow(/Choose BAS/);
    expect(() => pushDevices.saveDevice(username, { ...base, token: "abcd" })).toThrow(/not valid/);
  });
});

describe("push device route", () => {
  let tmp;
  let server;
  let username;

  beforeAll(() => {
    tmp = tmpDir();
    process.env.DATA_DIR = tmp;
    auth.setDataDirForTests(tmp);
    const { app } = require("./server");
    server = http.createServer(app);
    return new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  });

  afterAll(() => {
    auth.setDataDirForTests(null);
    delete process.env.DATA_DIR;
    fs.rmSync(tmp, { recursive: true, force: true });
    return new Promise((resolve) => server.close(resolve));
  });

  function request(method, urlPath, { cookie, body } = {}) {
    const { port } = server.address();
    return fetch(`http://127.0.0.1:${port}${urlPath}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  it("requires a signed-in profile and then saves the device", async () => {
    username = `route_${Date.now().toString(36)}`;
    auth.registerUser(username, strongPass, {}, `${username}@example.com`);
    const guest = await request("POST", "/api/haulage/push/devices", {
      body: { token, platform: "ios", bundleId: "com.gotaxation.suite", topics: ["bas"] },
    });
    expect(guest.status).toBe(403);

    const login = await request("POST", "/api/haulage/auth/login", {
      body: { username, password: strongPass },
    });
    expect(login.status).toBe(200);
    const setCookies =
      typeof login.headers.getSetCookie === "function"
        ? login.headers.getSetCookie()
        : [login.headers.get("set-cookie")];
    const cookie = setCookies.filter(Boolean).map((line) => line.split(";")[0]).join("; ");
    const saved = await request("POST", "/api/haulage/push/devices", {
      cookie,
      body: { token, platform: "ios", bundleId: "com.gotaxation.suite", topics: ["bas"] },
    });
    const payload = await saved.json();
    expect(saved.status).toBe(200);
    expect(payload.device.tokenLast4).toBe(token.slice(-4));
    expect(JSON.stringify(payload)).not.toContain(token);

    const listed = await request("GET", "/api/haulage/push/devices", { cookie });
    const listBody = await listed.json();
    expect(listBody.devices).toHaveLength(1);
  });
});
