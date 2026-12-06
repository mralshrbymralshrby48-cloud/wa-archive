require("dotenv").config();
const http = require("http");
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const os = require("os");
const { Pool } = require("pg");
const { MessageArchiveHandler } = require("./messageHandler");

const PORT = Number(process.env.PORT || 3000);
const INGEST_SECRET = process.env.INGEST_SECRET || "";
const MEDIA_BASE_DIR = path.resolve(process.cwd(), "archive_media");

const pgUser = process.env.PGUSER || os.userInfo().username || "postgres";
const connectionString =
  process.env.DATABASE_URL || `postgres://${pgUser}@localhost:5432/wa_archive`;

const pool = new Pool({ connectionString });
const archiver = new MessageArchiveHandler(pool, MEDIA_BASE_DIR);

const MIME_TYPES = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ogg": "audio/ogg",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".3gp": "video/3gpp",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
};

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
  });
  res.end(JSON.stringify(data));
}

function readRawBody(req, maxBytes = 100 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;

    req.on("data", (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function isAuthorized(req) {
  if (!INGEST_SECRET) return true;
  const headerToken = req.headers["x-ingest-secret"];
  return headerToken === INGEST_SECRET;
}

function normalizeMediaPayload(rawMedia) {
  if (!rawMedia || typeof rawMedia !== "object") return null;

  let buffer = null;
  if (Buffer.isBuffer(rawMedia.buffer)) {
    buffer = rawMedia.buffer;
  } else if (typeof rawMedia.base64 === "string" && rawMedia.base64.trim().length > 0) {
    const cleanBase64 = rawMedia.base64.includes(",")
      ? rawMedia.base64.split(",").pop()
      : rawMedia.base64;
    buffer = Buffer.from(cleanBase64, "base64");
  }

  return {
    mimeType: rawMedia.mimeType || null,
    originalFilename: rawMedia.originalFilename || null,
    durationSeconds: rawMedia.durationSeconds ? Number(rawMedia.durationSeconds) : null,
    buffer,
  };
}

async function getMessagesList(filters = {}) {
  const params = [];
  const where = [];

  if (filters.type && ["text", "image", "audio", "video"].includes(filters.type)) {
    params.push(filters.type);
    where.push(`m.message_type = $${params.length}`);
  }

  if (filters.deleted === "true") {
    where.push(`m.is_deleted_by_sender = TRUE`);
  }

  if (filters.q && filters.q.trim()) {
    params.push(`%${filters.q.trim()}%`);
    where.push(
      `(COALESCE(m.body_text, '') ILIKE $${params.length} OR COALESCE(c.display_name, '') ILIKE $${params.length} OR COALESCE(c.phone_number, '') ILIKE $${params.length})`
    );
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";

  const sql = `
    SELECT
      m.id,
      m.wa_message_id,
      m.message_type,
      m.body_text,
      m.received_at,
      m.is_deleted_by_sender,
      m.deleted_detected_at,
      c.display_name,
      c.phone_number,
      c.wa_jid,
      ma.storage_key,
      ma.mime_type,
      ma.file_size_bytes,
      ma.duration_seconds,
      ma.download_status
    FROM messages m
    JOIN conversations c ON c.id = m.conversation_id
    LEFT JOIN media_attachments ma ON ma.message_id = m.id
    ${whereSql}
    ORDER BY m.received_at DESC
    LIMIT 200;
  `;

  const { rows } = await pool.query(sql, params);
  return rows;
}

async function serveMediaFile(req, res, storageKeyParam) {
  const decodedKey = decodeURIComponent(storageKeyParam || "");
  const cleanRelative = decodedKey.replace(/^\/+/, "");
  const fullPath = path.resolve(MEDIA_BASE_DIR, cleanRelative);
  const resolvedBase = path.resolve(MEDIA_BASE_DIR);

  if (!fullPath.startsWith(resolvedBase + path.sep)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("Forbidden path");
  }

  try {
    const stat = await fsp.stat(fullPath);
    const ext = path.extname(fullPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || "application/octet-stream";

    const range = req.headers.range;
    if (range) {
      const parts = range.replace(/bytes=/, "").split("-");
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;

      if (Number.isNaN(start) || Number.isNaN(end) || start > end || end >= stat.size) {
        res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
        return res.end();
      }

      const chunkSize = end - start + 1;
      res.writeHead(206, {
        "Content-Range": `bytes ${start}-${end}/${stat.size}`,
        "Accept-Ranges": "bytes",
        "Content-Length": chunkSize,
        "Content-Type": contentType,
      });

      fs.createReadStream(fullPath, { start, end }).pipe(res);
      return;
    }

    res.writeHead(200, {
      "Content-Length": stat.size,
      "Content-Type": contentType,
      "Accept-Ranges": "bytes",
    });
    fs.createReadStream(fullPath).pipe(res);
  } catch (err) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Media not found");
  }
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const pathname = reqUrl.pathname;

  try {
    if (pathname === "/api/ingest/message" && req.method === "POST") {
      if (!isAuthorized(req)) {
        return sendJson(res, 401, { error: "Unauthorized ingest request" });
      }

      const raw = await readRawBody(req);
      const payload = JSON.parse(raw.toString("utf8") || "{}");

      const result = await archiver.handleIncomingMessage({
        waMessageId: payload.waMessageId,
        waJid: payload.waJid,
        phoneNumber: payload.phoneNumber || null,
        displayName: payload.displayName || null,
        isGroup: Boolean(payload.isGroup),
        senderWaId: payload.senderWaId || null,
        messageType: payload.messageType,
        bodyText: payload.bodyText || null,
        quotedWaMessageId: payload.quotedWaMessageId || null,
        sentAt: payload.sentAt ? new Date(payload.sentAt) : null,
        receivedAt: payload.receivedAt ? new Date(payload.receivedAt) : new Date(),
        media: normalizeMediaPayload(payload.media),
      });

      return sendJson(res, 200, { ok: true, result });
    }

    if (pathname === "/api/ingest/delete" && req.method === "POST") {
      if (!isAuthorized(req)) {
        return sendJson(res, 401, { error: "Unauthorized ingest request" });
      }

      const raw = await readRawBody(req);
      const payload = JSON.parse(raw.toString("utf8") || "{}");

      const result = await archiver.handleMessageDeleted({
        waMessageId: payload.waMessageId,
        rawPayload: payload.rawPayload || payload,
        deletedAt: payload.deletedAt ? new Date(payload.deletedAt) : new Date(),
      });

      return sendJson(res, 200, { ok: true, result });
    }

    if (pathname === "/api/messages" && req.method === "GET") {
      const items = await getMessagesList({
        type: reqUrl.searchParams.get("type") || "",
        deleted: reqUrl.searchParams.get("deleted") || "",
        q: reqUrl.searchParams.get("q") || "",
      });
      return sendJson(res, 200, { items });
    }

    if (pathname.startsWith("/media/") && req.method === "GET") {
      const key = pathname.replace(/^\/media\//, "");
      return await serveMediaFile(req, res, key);
    }

    if (pathname === "/" && req.method === "GET") {
      const htmlPath = path.join(__dirname, "public", "index.html");
      const html = await fsp.readFile(htmlPath, "utf8");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(html);
    }

    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
  } catch (err) {
    console.error("Server error:", err);
    sendJson(res, 400, { error: err.message || "Bad Request" });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Archive server running at http://127.0.0.1:${PORT}`);
});
