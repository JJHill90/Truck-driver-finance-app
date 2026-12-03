/**
 * Device tokens for the Go Taxation Suite iOS app.
 * Stores the token on the signed-in account. Sending the notification needs
 * an APNs key on the server, which is not kept in this repo.
 */
const auth = require("./auth");

const BUNDLE_ID = "com.gotaxation.suite";
const TOPICS = new Set(["bas", "tax_deadline"]);
const MAX_DEVICES = 8;

function normaliseToken(raw) {
  const token = String(raw || "").trim().toLowerCase();
  if (!/^[0-9a-f]{32,200}$/.test(token)) {
    throw new Error("Push token is not valid.");
  }
  return token;
}

function mask(token) {
  return String(token || "").slice(-4);
}

function publicDevice(device) {
  return {
    tokenLast4: mask(device && device.token),
    platform: "ios",
    bundleId: BUNDLE_ID,
    topics: Array.isArray(device && device.topics) ? device.topics : [],
    updatedAt: (device && device.updatedAt) || null,
    removed: Boolean(device && device.removed),
  };
}

function topicsFrom(body, enabled) {
  const topics = Array.isArray(body.topics) ? body.topics.map((topic) => String(topic)) : [];
  const unique = [];
  for (const topic of topics) {
    if (!TOPICS.has(topic)) throw new Error("Unknown reminder.");
    if (!unique.includes(topic)) unique.push(topic);
  }
  if (enabled && !unique.length) {
    throw new Error("Choose BAS dates, tax deadlines, or both.");
  }
  return unique;
}

function saveDevice(username, body = {}) {
  const token = normaliseToken(body.token);
  const platform = String(body.platform || "").trim().toLowerCase();
  if (platform !== "ios") throw new Error("Only the iOS app can register a device.");
  if (String(body.bundleId || "") !== BUNDLE_ID) throw new Error("Unknown app.");
  const enabled = body.enabled !== false;
  const topics = topicsFrom(body, enabled);
  const data = auth.loadUsers();
  const key = auth.usernameKey(username);
  const user = data.users[key];
  if (!user) throw new Error("Unknown user.");
  const existing = Array.isArray(user.pushDevices) ? user.pushDevices : [];
  const next = existing.filter((device) => device && device.token !== token);
  const now = new Date().toISOString();
  if (enabled) {
    next.push({
      token,
      platform: "ios",
      bundleId: BUNDLE_ID,
      topics,
      updatedAt: now,
    });
  }
  user.pushDevices = next.slice(-MAX_DEVICES);
  auth.saveUsers(data);
  if (!enabled) {
    return publicDevice({ token, topics: [], updatedAt: now, removed: true });
  }
  return publicDevice(user.pushDevices[user.pushDevices.length - 1]);
}

function listDevices(username) {
  const user = auth.getUserRecord(username);
  const devices = user && Array.isArray(user.pushDevices) ? user.pushDevices : [];
  return devices.map(publicDevice);
}

module.exports = {
  BUNDLE_ID,
  TOPICS: [...TOPICS],
  saveDevice,
  listDevices,
  publicDevice,
};
