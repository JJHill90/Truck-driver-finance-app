const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

process.env.NODE_ENV = "test";

const auth = require("./lib/auth");
const suite = require("./lib/suite");
const csvImport = require("./lib/csv-import");

const strongPass = "RoadSafe!99x";
const SCAN_MAX = 25 * 1024 * 1024;

function tinyJpeg() {
  return Buffer.from(
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wAAAAkABwAHAA8ADwAPABAAEAAQABAAEAAA/9sAQwAEAwMEAwQFBQQFBgYGBQ0KCwsKCwwOCwwMCwwPEA0ODg0PEQ8SExISEhEPFRgXGRcSFB0dGx0dGx0dHf/AABEIAAoACgMBIgACEQEDEQH/xAAfAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgv/2gAMAwEAAhEDEQA/ALxQAB//2Q==",
    "base64"
  );
}

function cookiePair(res) {
  const raw = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  const line = raw[0] || res.headers.get("set-cookie") || "";
  return String(line).split(";")[0];
}

describe("multer 2 upload handling", () => {
  let server;
  let port;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "multer-upload-"));

  beforeAll(async () => {
    auth.setDataDirForTests(tmp);
    suite.setDataDirForTests(tmp);
    fs.mkdirSync(path.join(tmp, "users"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "receipts"), { recursive: true });
    const { app } = require("./server");
    server = await new Promise((resolve) => {
      const s = http.createServer(app);
      s.listen(0, "127.0.0.1", () => resolve(s));
    });
    port = server.address().port;
  });

  afterAll(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    auth.setDataDirForTests(null);
    suite.setDataDirForTests(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  async function session() {
    const name = `up_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    auth.registerUser(name, strongPass, {}, `${name}@example.test`);
    const login = await fetch(`http://127.0.0.1:${port}/api/haulage/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: name, password: strongPass }),
    });
    expect(login.status).toBe(200);
    return cookiePair(login);
  }

  async function scanMultipart({ cookie, bytes, mime, filename, purpose, field = "file" }) {
    const form = new FormData();
    form.append(field, new Blob([bytes], { type: mime }), filename);
    form.append("mimeType", mime);
    form.append("filename", filename);
    form.append("purpose", purpose);
    form.append("forceDuplicate", "true");
    const res = await fetch(`http://127.0.0.1:${port}/api/haulage/receipts/scan`, {
      method: "POST",
      headers: { cookie, accept: "application/json" },
      body: form,
    });
    const body = await res.json().catch(() => ({}));
    return { status: res.status, body };
  }

  it("runs multer 2.x", () => {
    expect(require("multer/package.json").version).toMatch(/^2\./);
  });

  it("accepts a multipart expense receipt and an income payslip photo", async () => {
    const cookie = await session();
    const jpeg = tinyJpeg();
    const expense = await scanMultipart({
      cookie,
      bytes: jpeg,
      mime: "image/jpeg",
      filename: "fuel.jpg",
      purpose: "expense",
    });
    expect(expense.status, JSON.stringify(expense.body).slice(0, 400)).toBe(200);
    expect(expense.body.receipt && expense.body.receipt.id).toBeTruthy();

    const income = await scanMultipart({
      cookie,
      bytes: jpeg,
      mime: "image/jpeg",
      filename: "payslip.jpg",
      purpose: "income",
    });
    expect(income.status, JSON.stringify(income.body).slice(0, 400)).toBe(200);
    expect(income.body.receipt && income.body.receipt.id).toBeTruthy();
    expect(income.body.receipt.purpose).toBe("income");
  });

  it("rejects a scan that is exactly 25 MB and one that is larger", async () => {
    const cookie = await session();
    const exact = await scanMultipart({
      cookie,
      bytes: Buffer.alloc(SCAN_MAX, 1),
      mime: "image/jpeg",
      filename: "exact.jpg",
      purpose: "expense",
    });
    expect(exact.status).toBe(413);
    expect(exact.body.error).toBe("Upload too large (max 25 MB).");

    const over = await scanMultipart({
      cookie,
      bytes: Buffer.alloc(SCAN_MAX + 1, 1),
      mime: "image/jpeg",
      filename: "over.jpg",
      purpose: "income",
    });
    expect(over.status).toBe(413);
    expect(over.body.error).toBe("Upload too large (max 25 MB).");
  }, 30000);

  it("still stores a non-image upload and reports that the scan could not be read", async () => {
    const cookie = await session();
    const bad = await scanMultipart({
      cookie,
      bytes: Buffer.from("not a receipt photo\n"),
      mime: "text/plain",
      filename: "notes.txt",
      purpose: "expense",
    });
    expect(bad.status, JSON.stringify(bad.body).slice(0, 400)).toBe(200);
    const notes = String((bad.body.ocrResult && bad.body.ocrResult.notes) || "");
    expect(notes).toMatch(/Couldn't read this receipt|try again or enter manually/i);
  });

  it("keeps the unexpected-field error for the wrong multipart name", async () => {
    const cookie = await session();
    const bad = await scanMultipart({
      cookie,
      bytes: tinyJpeg(),
      mime: "image/jpeg",
      filename: "fuel.jpg",
      purpose: "expense",
      field: "photo",
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe("Unexpected field");
  });

  it("rejects a CSV that is exactly 1 MB and accepts a small statement", async () => {
    const cookie = await session();
    const small = new FormData();
    small.append(
      "file",
      new Blob(["Date,Amount,Description\n01/07/2026,-12.50,COLES\n"], { type: "text/csv" }),
      "statement.csv"
    );
    const ok = await fetch(`http://127.0.0.1:${port}/api/haulage/csv/preview`, {
      method: "POST",
      headers: { cookie, accept: "application/json" },
      body: small,
    });
    const okBody = await ok.json();
    expect(ok.status, JSON.stringify(okBody).slice(0, 400)).toBe(200);
    expect(okBody.ok).toBe(true);

    const exact = new FormData();
    exact.append(
      "file",
      new Blob([Buffer.alloc(csvImport.MAX_BYTES, 65)], { type: "text/csv" }),
      "huge.csv"
    );
    const tooBig = await fetch(`http://127.0.0.1:${port}/api/haulage/csv/preview`, {
      method: "POST",
      headers: { cookie, accept: "application/json" },
      body: exact,
    });
    const tooBigBody = await tooBig.json();
    expect(tooBig.status).toBe(413);
    expect(tooBigBody.error).toBe("CSV is too large (max 1 MB).");
  });
});
