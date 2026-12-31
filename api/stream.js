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

function resolveRelativePath(baseDir, target) {
  const cleanTarget = target.trim().replace(/^\/+/, "");
  const parts = `${baseDir}${cleanTarget}`.split("/");
  const stack = [];

  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      stack.pop();
    } else {
      stack.push(part);
    }
  }

  return stack.join("/");
}

function rewritePlaylist(text, baseDir) {
  const rewrittenLines = text.split(/\r?\n/).map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) return line;
    if (/^https?:\/\//i.test(trimmed)) return line;

    const resolvedPath = resolveRelativePath(baseDir, trimmed);
    if (!resolvedPath || !SAFE_PATH_REGEX.test(resolvedPath)) return line;

    return `/api/stream?path=${encodeURIComponent(resolvedPath)}`;
  });

  return rewrittenLines.join("\n").replace(/URI="([^"]+)"/gi, (_, uri) => {
    if (/^https?:\/\//i.test(uri)) return `URI="${uri}"`;

    const resolvedUri = resolveRelativePath(baseDir, uri);
    if (!resolvedUri) return `URI="${uri}"`;

    return `URI="/api/stream?path=${encodeURIComponent(resolvedUri)}"`;
  });
}

function setCorsHeaders(res, corsOrigin) {
  res.setHeader("Access-Control-Allow-Origin", corsOrigin);
  res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Range, Content-Type");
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
    return res.status(403).json({ error: "Forbidden: zoeihua & zoeinime only" });
  }

  const rawPath = String(req.query.path || "")
    .replace(/^\/+/, "")
    .replace(/\\/g, "/");

  if (!rawPath || rawPath.split("/").includes("..") || !SAFE_PATH_REGEX.test(rawPath)) {
    return res.status(400).json({ error: "Invalid or disallowed video path" });
  }

  const host = resolveHost(rawPath);
  const targetUrl = `https://${host}/${rawPath}`;
  const isPlaylist = rawPath.toLowerCase().endsWith(".m3u8");

  const headers = {
    "User-Agent": "Mozilla/5.0",
    "Referer": `https://${host}/`
  };

  if (req.headers.range && !isPlaylist) {
    headers.Range = req.headers.range;
  }

  try {
    const upstream = await fetch(targetUrl, { headers });

    res.status(upstream.status);
    setCorsHeaders(res, check.corsOrigin);
    res.setHeader("Accept-Ranges", upstream.headers.get("accept-ranges") || "bytes");
    res.setHeader("Content-Type", detectContentType(rawPath, upstream.headers.get("content-type")));

    if (req.method === "HEAD") {
      return res.end();
    }

    if (!upstream.body) {
      return res.status(502).end("Empty upstream body");
    }

    if (isPlaylist) {
      const text = await upstream.text();
      const baseDir = rawPath.includes("/")
        ? rawPath.slice(0, rawPath.lastIndexOf("/") + 1)
        : "";
      const rewritten = rewritePlaylist(text, baseDir);

      res.setHeader("Cache-Control", "public, max-age=15, s-maxage=30");
      return res.end(rewritten);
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
    return res.end();
  } catch (err) {
    return res.status(500).json({
      error: "Failed to proxy video",
      details: err.message
    });
  }
}
