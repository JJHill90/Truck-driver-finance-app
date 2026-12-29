/**
 * GoTaxation Hub HTTP helpers: gzip/brotli for Hub responses, long-lived
 * caching for versioned static assets, and keep-alive behind Apache.
 * Suite responses stay uncompressed and uncached by this layer.
 */
const zlib = require("zlib");

const COMPRESSIBLE =
  /^(?:text\/|application\/(?:javascript|json|xml|xhtml\+xml)|image\/svg\+xml)/i;
const VERSIONED_ASSET = /\.(?:js|css|svg|png|jpe?g|gif|webp|ico|woff2?|ttf)$/i;

function requestPath(req) {
  return String((req && (req.originalUrl || req.url)) || "").split("?")[0];
}

function isSuiteRequest(req) {
  const pathName = requestPath(req);
  if (pathName === "/suite" || pathName.startsWith("/suite/") || pathName.startsWith("/api/suite")) {
    return true;
  }
  const product = String((req && req.headers && (req.headers["x-haulage-product"] || req.headers["x-gotax-product"])) || "");
  return product === "suite";
}

function isHubCompressibleRequest(req) {
  if (!req || isSuiteRequest(req)) return false;
  const pathName = requestPath(req);
  if (pathName === "/haulage" || pathName.startsWith("/haulage/")) return true;
  if (pathName.startsWith("/api/haulage")) return true;
  return false;
}

function pickEncoding(req) {
  const accept = String((req && req.headers && req.headers["accept-encoding"]) || "").toLowerCase();
  if (/\bbr\b/.test(accept)) return "br";
  if (/\bgzip\b/.test(accept)) return "gzip";
  return "";
}

function compressBuffer(buf, encoding) {
  if (encoding === "br") return zlib.brotliCompressSync(buf);
  if (encoding === "gzip") return zlib.gzipSync(buf);
  return buf;
}

function hubCompression(req, res, next) {
  if (!isHubCompressibleRequest(req) || req.method === "HEAD") return next();
  const encoding = pickEncoding(req);
  if (!encoding) return next();

  const origEnd = res.end.bind(res);
  const chunks = [];
  let ended = false;

  res.write = function write(chunk, enc, cb) {
    if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, enc));
    if (typeof enc === "function") enc();
    else if (typeof cb === "function") cb();
    return true;
  };

  res.end = function end(chunk, enc, cb) {
    if (ended) return res;
    ended = true;
    if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof enc === "string" ? enc : undefined));
    const done = typeof enc === "function" ? enc : cb;
    try {
      if (res.headersSent || res.getHeader("Content-Encoding")) {
        const body = Buffer.concat(chunks);
        return origEnd(body, done);
      }
      const type = String(res.getHeader("Content-Type") || "");
      const raw = Buffer.concat(chunks);
      if (!raw.length || (type && !COMPRESSIBLE.test(type) && !/json|javascript|css|html|svg/i.test(type))) {
        return origEnd(raw, done);
      }
      const compressed = compressBuffer(raw, encoding);
      res.setHeader("Content-Encoding", encoding);
      res.setHeader("Vary", "Accept-Encoding");
      res.removeHeader("Content-Length");
      res.setHeader("Content-Length", String(compressed.length));
      return origEnd(compressed, done);
    } catch {
      return origEnd(Buffer.concat(chunks), done);
    }
  };

  next();
}

function applyHubStaticCacheHeaders(res, filePath) {
  const req = res.req;
  const url = String((req && (req.originalUrl || req.url)) || "");
  if (/\.html?$/i.test(filePath)) {
    res.setHeader("Cache-Control", "no-store");
    return;
  }
  if (VERSIONED_ASSET.test(filePath) && /[?&]v=/.test(url)) {
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    return;
  }
  res.setHeader("Cache-Control", "no-store");
}

function applyKeepAlive(server) {
  if (!server) return server;
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;
  server.on("connection", (socket) => {
    socket.setKeepAlive(true, 30000);
    socket.setNoDelay(true);
  });
  return server;
}

module.exports = {
  hubCompression,
  applyHubStaticCacheHeaders,
  applyKeepAlive,
  isHubCompressibleRequest,
  isSuiteRequest,
  pickEncoding,
};
