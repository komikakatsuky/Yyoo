const ALLOWED_HOSTS = new Set([
  "storage.animekita.org",
  "archive.org",
  "a6.mp4upload.com"
]);

const HOST_PORTS = {
  "a6.mp4upload.com": 183
};

const ALLOWED_ORIGINS = new Set([
  "https://zoeihua.blogspot.com",
  "https://www.zoeihua.blogspot.com",
  "https://zoeinime.blogspot.com",
  "https://www.zoeinime.blogspot.com"
]);

// Izinkan huruf, angka, spasi, ._/-, serta %XX untuk URL-encoded path
const SAFE_PATH_REGEX = /^[a-zA-Z0-9 ._%/-]+\.mp4$/i;

function isAllowedRequest(req) {
  const origin = req.headers.origin || "";
  const referer = req.headers.referer || "";

  if (origin && ALLOWED_ORIGINS.has(origin)) {
    return { ok: true, corsOrigin: origin };
  }

  for (const allowed of ALLOWED_ORIGINS) {
    if (referer.startsWith(allowed + "/") || referer === allowed) {
      return { ok: true, corsOrigin: allowed };
    }
  }

  return { ok: false, corsOrigin: "" };
}

function resolveTargetUrl(req) {
  const host = String(req.query.host || "storage.animekita.org").toLowerCase();
  const rawPath = String(req.query.path || "").replace(/^\/+/, "");

  if (!ALLOWED_HOSTS.has(host)) return null;

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(rawPath);
  } catch {
    return null;
  }

  if (
    !rawPath ||
    rawPath.includes("..") ||
    decodedPath.includes("..") ||
    decodedPath.includes("\\") ||
    !SAFE_PATH_REGEX.test(rawPath) ||
    !SAFE_PATH_REGEX.test(decodedPath)
  ) {
    return null;
  }

  const encodedPath = decodedPath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");

  const port = HOST_PORTS[host];
  const authority = port ? `${host}:${port}` : host;

  return `https://${authority}/${encodedPath}`;
}

function setCorsHeaders(res, corsOrigin) {
  res.setHeader("Access-Control-Allow-Origin", corsOrigin);
  res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Range, Content-Type");
  res.setHeader("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges");
  res.setHeader("Vary", "Origin, Referer");
}

export default async function handler(req, res) {
  const check = isAllowedRequest(req);

  if (req.method === "OPTIONS") {
    if (!check.ok) return res.status(403).end();
    setCorsHeaders(res, check.corsOrigin);
    return res.status(204).end();
  }

  if (!check.ok) {
    return res.status(403).json({ error: "Hanya Di web https://zoeihua.blogspot.com/" });
  }

  if (!["GET", "HEAD"].includes(req.method)) {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const targetUrl = resolveTargetUrl(req);
  if (!targetUrl) {
    return res.status(400).json({ error: "Invalid or disallowed video path" });
  }

  const parsedTarget = new URL(targetUrl);
  const headers = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    "Accept": "*/*"
  };

  // archive.org lebih aman tanpa memaksa Referer host sendiri saat redirect
  if (parsedTarget.hostname !== "archive.org") {
    headers.Referer = `${parsedTarget.origin}/`;
  }

  if (req.headers.range) {
    headers.Range = req.headers.range;
  }

  try {
    const upstream = await fetch(targetUrl, {
      method: req.method === "HEAD" ? "HEAD" : "GET",
      headers,
      redirect: "follow"
    });

    setCorsHeaders(res, check.corsOrigin);
    res.status(upstream.status);

    res.setHeader("Accept-Ranges", upstream.headers.get("accept-ranges") || "bytes");
    res.setHeader("Content-Type", upstream.headers.get("content-type") || "video/mp4");

    const contentLength = upstream.headers.get("content-length");
    const contentRange = upstream.headers.get("content-range");
    if (contentLength) res.setHeader("Content-Length", contentLength);
    if (contentRange) res.setHeader("Content-Range", contentRange);

    res.setHeader("Cache-Control", "public, max-age=3600, s-maxage=86400");

    if (req.method === "HEAD") return res.end();
    if (!upstream.body) return res.status(502).end("Empty upstream body");

    const reader = upstream.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (res.writableEnded || res.destroyed) break;
      res.write(value);
    }
    res.end();
  } catch (err) {
    if (!res.headersSent) {
      setCorsHeaders(res, check.corsOrigin || "https://zoeihua.blogspot.com");
      res.status(500).json({ error: "Failed to stream video", details: err.message });
    } else {
      res.end();
    }
  }
}
