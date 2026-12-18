/**
 * Device tokens for the Go Taxation Suite and Go Driver Hub iOS apps.
 * Stores the token on the signed-in account. Sending the notification needs
 * an APNs key on the server, which is not kept in this repo.
 */
const auth = require("./auth");

const BUNDLE_ID = "com.gotaxation.suite";
const BUNDLE_IDS = new Set([BUNDLE_ID, "com.gotaxation.godriverhub"]);
const TOPICS = new Set(["bas", "tax_deadline"]);
const MAX_DEVICES = 8;

function normaliseBundleId(raw) {
  const bundleId = String(raw || "").trim();
  if (!BUNDLE_IDS.has(bundleId)) throw new Error("Unknown app.");
  return bundleId;
}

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
    bundleId: BUNDLE_IDS.has(device && device.bundleId) ? device.bundleId : BUNDLE_ID,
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
  const bundleId = normaliseBundleId(body.bundleId);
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
      bundleId,
      topics,
      updatedAt: now,
    });
  }
  user.pushDevices = next.slice(-MAX_DEVICES);
  auth.saveUsers(data);
  if (!enabled) {
    return publicDevice({ token, bundleId, topics: [], updatedAt: now, removed: true });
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
  BUNDLE_IDS: [...BUNDLE_IDS],
  TOPICS: [...TOPICS],
  saveDevice,
  listDevices,
  publicDevice,
};
