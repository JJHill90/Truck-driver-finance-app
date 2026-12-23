/**
 * Official public host for GoTaxation Hub (gotaxationhub.com).
 *
 * Public pages and the signed-in app at /haulage/ are served by the
 * existing haulage-finance Express app when the Host is this domain.
 * They are not a third Render service and not Go Taxation Suite.
 *
 * Canonical host is the apex. www 301s to the apex once, in the same
 * direction as the edge when the apex is the custom domain that was
 * added. Do not add the opposite redirect (apex → www): that is the
 * godriverhub.com loop (edge one way, this app the other).
 *
 * Open-app links stay on this host: https://gotaxationhub.com/haulage/
 * godriverhub.com keeps serving /haulage/ during the transition so
 * existing installed apps and Render stay unbroken.
 */

const TAXHUB_OFFICIAL_HOST = "gotaxationhub.com";
const TAXHUB_OFFICIAL_WWW_HOST = "www.gotaxationhub.com";
const TAXHUB_OFFICIAL_HOSTS = [TAXHUB_OFFICIAL_HOST, TAXHUB_OFFICIAL_WWW_HOST];
const TAXHUB_OFFICIAL_ORIGIN = `https://${TAXHUB_OFFICIAL_HOST}`;
const TAXHUB_OFFICIAL_WWW_ORIGIN = `https://${TAXHUB_OFFICIAL_WWW_HOST}`;
const TAXHUB_OFFICIAL_ORIGINS = [TAXHUB_OFFICIAL_ORIGIN, TAXHUB_OFFICIAL_WWW_ORIGIN];

/** Signed-in GoTaxation Hub app. Apex, not www. */
const TAXATION_HUB_APP_URL = `${TAXHUB_OFFICIAL_ORIGIN}/haulage/`;

/**
 * Real Taxation Hub phone screenshots under mobile/store.
 * 01-login.png is the Driver Hub login screen, so it is not on this site.
 */
const TAXHUB_SHOT_FILES = [
  "02-dashboard.png",
  "03-expenses.png",
  "04-income.png",
  "05-report.png",
];

const SITEMAP_PATHS = ["/", "/support", "/privacy", "/terms"];

function officialPageUrl(pathname = "/") {
  const raw = String(pathname || "/");
  const path = raw.startsWith("/") ? raw : `/${raw}`;
  if (path === "/") return `${TAXHUB_OFFICIAL_ORIGIN}/`;
  return `${TAXHUB_OFFICIAL_ORIGIN}${path}`;
}

function hostFromRequest(req) {
  if (!req || !req.headers) return "";
  const xfHost = String(req.headers["x-forwarded-host"] || "")
    .split(",")[0]
    .trim();
  const host = xfHost || String(req.headers.host || "").trim();
  return host.replace(/:\d+$/, "").toLowerCase();
}

function normalizeHost(host) {
  return String(host || "")
    .replace(/:\d+$/, "")
    .trim()
    .toLowerCase();
}

function isTaxationHubOfficialHost(host) {
  return TAXHUB_OFFICIAL_HOSTS.includes(normalizeHost(host));
}

function isTaxationHubApexHost(host) {
  return normalizeHost(host) === TAXHUB_OFFICIAL_HOST;
}

/**
 * Marketing deep link. `financehub` is the pre-rename localStorage value.
 * Any other app= value is ignored.
 */
function preferredHubApp(search) {
  const raw = String(search || "");
  const query = raw.includes("?") ? raw.slice(raw.indexOf("?") + 1) : raw.replace(/^\?/, "");
  let app = "";
  try {
    app = String(new URLSearchParams(query).get("app") || "")
      .trim()
      .toLowerCase();
  } catch {
    app = "";
  }
  if (app === "taxationhub" || app === "financehub") return "taxationhub";
  return "";
}

function requestTarget(req) {
  const rest = String((req && (req.originalUrl || req.url)) || "/");
  return rest.startsWith("/") ? rest : `/${rest}`;
}

/**
 * www → apex for every GET/HEAD, including /haulage. This host has no Play
 * WebView that must stay on www. Apex requests are never redirected.
 */
function wwwToApexRedirect(req, res, next) {
  if (hostFromRequest(req) !== TAXHUB_OFFICIAL_WWW_HOST) {
    if (typeof next === "function") next();
    return false;
  }
  const method = String((req && req.method) || "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    if (typeof next === "function") next();
    return false;
  }
  const path = requestTarget(req);
  if (path.startsWith("https://") || path.startsWith("//")) {
    if (typeof next === "function") next();
    return false;
  }
  res.redirect(301, `${TAXHUB_OFFICIAL_ORIGIN}${path}`);
  return true;
}

function isHaulagePath(pathname) {
  const path = String(pathname || "/").split("?")[0];
  return path === "/haulage" || path.startsWith("/haulage/");
}

/**
 * gotaxationhub.com serves the signed-in SPA at /haulage/. This middleware
 * no longer redirects those paths to godriverhub.com. Kept so existing
 * mounts stay harmless if they still call it.
 */
function redirectHaulagePaths(req, res, next) {
  if (typeof next === "function") next();
  return false;
}

function sitemapXml() {
  const body = SITEMAP_PATHS.map((pathname) => `  <url><loc>${officialPageUrl(pathname)}</loc></url>`).join(
    "\n"
  );
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    `${body}\n` +
    `</urlset>\n`
  );
}

function robotsTxt() {
  return [
    "User-agent: *",
    "Allow: /",
    "Disallow: /api/",
    "Disallow: /haulage",
    `Sitemap: ${officialPageUrl("/sitemap.xml")}`,
    "",
  ].join("\n");
}

module.exports = {
  TAXHUB_OFFICIAL_HOST,
  TAXHUB_OFFICIAL_WWW_HOST,
  TAXHUB_OFFICIAL_HOSTS,
  TAXHUB_OFFICIAL_ORIGIN,
  TAXHUB_OFFICIAL_WWW_ORIGIN,
  TAXHUB_OFFICIAL_ORIGINS,
  TAXATION_HUB_APP_URL,
  TAXHUB_SHOT_FILES,
  SITEMAP_PATHS,
  officialPageUrl,
  hostFromRequest,
  isTaxationHubOfficialHost,
  isTaxationHubApexHost,
  preferredHubApp,
  wwwToApexRedirect,
  isHaulagePath,
  redirectHaulagePaths,
  sitemapXml,
  robotsTxt,
};
