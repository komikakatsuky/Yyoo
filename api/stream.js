const ALLOWED_ORIGINS = new Set([
  "https://zoeihua.blogspot.com",
  "https://www.zoeihua.blogspot.com",
  "https://zoeinime.blogspot.com",
  "https://www.zoeinime.blogspot.com"
]);

// Izinkan MP4 dan aset HLS (.m3u8, .ts, .m4s)
const SAFE_PATH_REGEX = /^[a-zA-Z0-9._/-]+\.(mp4|m3u8|ts|m4s)$/i;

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

function resolveHost(rawPath) {
  if (rawPath.startsWith("video/")) return "animeku.tv";
  return "storage.animekita.org";
}

function detectContentType(rawPath, upstreamType) {
  const lower = rawPath.toLowerCase();
  if (lower.endsWith(".m3u8")) return "application/vnd.apple.mpegurl";
  if (lower.endsWith(".ts")) return "video/mp2t";
  if (lower.endsWith(".m4s")) return "video/iso.segment";
  return upstreamType || "video/mp4";
}

function rewritePlaylist(text, baseDir) {
  return text
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) return line;

      // Resolusi path relatif terhadap folder m3u8 (mis. hls/2/)
      const resolvedPath = /^https?:\/\//i.test(trimmed)
        ? null
        : `${baseDir}${trimmed.replace(/^\/+/, "")}`;

      if (!resolvedPath) return line;
      return `/api/stream?path=${encodeURIComponent(resolvedPath)}`;
    })
    .join("\n");
}

export default async function handler(req, res) {
  const check = isAllowedRequest(req);

  if (req.method === "OPTIONS") {
    if (!check.ok) return res.status(403).end();
    res.setHeader("Access-Control-Allow-Origin", check.corsOrigin);
    res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Range, Content-Type");
    res.setHeader("Vary", "Origin, Referer");
    return res.status(204).end();
  }

  if (!check.ok) {
    return res.status(403).json({ error: "Forbidden: zoeihua & zoeinime only" });
  }

  const rawPath = String(req.query.path || "").replace(/^\/+/, "");
  if (!rawPath || rawPath.includes("..") || !SAFE_PATH_REGEX.test(rawPath)) {
    return res.status(400).json({ error: "Invalid or disallowed video path" });
  }

  const host = resolveHost(rawPath);
  const targetUrl = `https://${host}/${rawPath}`;

  const headers = {
    "User-Agent": "Mozilla/5.0",
    "Referer": `https://${host}/`
  };

  if (req.headers.range && !rawPath.toLowerCase().endsWith(".m3u8")) {
    headers.Range = req.headers.range;
  }

  try {
    const upstream = await fetch(targetUrl, { headers });

    res.status(upstream.status);
    res.setHeader("Access-Control-Allow-Origin", check.corsOrigin);
    res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Range, Content-Type");
    res.setHeader("Vary", "Origin, Referer");
    res.setHeader("Accept-Ranges", upstream.headers.get("accept-ranges") || "bytes");
    res.setHeader("Content-Type", detectContentType(rawPath, upstream.headers.get("content-type")));

    if (req.method === "HEAD") return res.end();
    if (!upstream.body) return res.status(502).end("Empty upstream body");

    // Jika .m3u8, rewrite segmen relatif ke /api/stream?path=...
    if (rawPath.toLowerCase().endsWith(".m3u8")) {
      const text = await upstream.text();
      const baseDir = rawPath.includes("/")
        ? rawPath.slice(0, rawPath.lastIndexOf("/") + 1)
        : "";
      res.setHeader("Cache-Control", "public, max-age=15, s-maxage=30");
      return res.send(rewritePlaylist(text, baseDir));
    }

    const contentLength = upstream.headers.get("content-length");
    const contentRange = upstream.headers.get("content-range");
    if (contentLength) res.setHeader("Content-Length", contentLength);
    if (contentRange) res.setHeader("Content-Range", contentRange);
    res.setHeader("Cache-Control", "public, max-age=3600, s-maxage=86400");

    const reader = upstream.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(value);
    }
    res.end();
  } catch (err) {
    res.status(500).json({ error: "Failed to proxy video", details: err.message });
  }
}
