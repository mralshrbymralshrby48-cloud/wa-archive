const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");

const MEDIA_CONFIG = {
  image: {
    folder: "images",
    mimeToExt: {
      "image/jpeg": "jpg",
      "image/jpg": "jpg",
      "image/png": "png",
      "image/webp": "webp",
      "image/gif": "gif",
    },
  },
  audio: {
    folder: "audio",
    mimeToExt: {
      "audio/ogg": "ogg",
      "audio/mpeg": "mp3",
      "audio/mp4": "m4a",
      "audio/aac": "aac",
      "audio/wav": "wav",
    },
  },
  video: {
    folder: "video",
    mimeToExt: {
      "video/mp4": "mp4",
      "video/3gpp": "3gp",
      "video/quicktime": "mov",
      "video/webm": "webm",
    },
  },
};

function sanitizeSegment(value, fallback = "unknown") {
  if (!value || typeof value !== "string") return fallback;
  const cleaned = value.replace(/[^a-zA-Z0-9_-]/g, "_").trim();
  return cleaned.length > 0 ? cleaned : fallback;
}

function resolveExtension(mediaType, mimeType, originalFilename = "") {
  const config = MEDIA_CONFIG[mediaType];
  if (config && mimeType) {
    const normalizedMime = mimeType.split(";")[0].trim().toLowerCase();
    if (config.mimeToExt[normalizedMime]) {
      return config.mimeToExt[normalizedMime];
    }
  }

  const extFromName = path.extname(originalFilename || "").replace(".", "").toLowerCase();
  if (/^[a-z0-9]{2,5}$/.test(extFromName)) {
    return extFromName;
  }

  if (mediaType === "image") return "jpg";
  if (mediaType === "audio") return "ogg";
  if (mediaType === "video") return "mp4";
  return "bin";
}

function getDateSegments(dateInput = new Date()) {
  const d = new Date(dateInput);
  const validDate = Number.isNaN(d.getTime()) ? new Date() : d;

  const year = String(validDate.getUTCFullYear());
  const month = String(validDate.getUTCMonth() + 1).padStart(2, "0");
  const day = String(validDate.getUTCDate()).padStart(2, "0");

  return { year, month, day };
}

async function saveIncomingMedia({
  baseDir = path.resolve(process.cwd(), "archive_media"),
  mediaType,
  conversationId,
  waMessageId,
  mimeType,
  originalFilename,
  fileBuffer,
  receivedAt = new Date(),
}) {
  if (!MEDIA_CONFIG[mediaType]) {
    throw new Error(`نوع الوسائط غير مدعوم: ${mediaType}`);
  }

  if (!Buffer.isBuffer(fileBuffer) || fileBuffer.length === 0) {
    throw new Error("بيانات الملف فارغة أو غير صالحة");
  }

  const typeFolder = MEDIA_CONFIG[mediaType].folder;
  const { year, month, day } = getDateSegments(receivedAt);
  const safeConversationId = sanitizeSegment(conversationId, "unknown_chat");
  const safeMessageId = sanitizeSegment(
    waMessageId,
    `msg_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`
  );
  const ext = resolveExtension(mediaType, mimeType, originalFilename);

  const relativeDir = path.join(typeFolder, year, month, day, safeConversationId);
  const relativeFilePath = path.join(relativeDir, `${safeMessageId}.${ext}`);

  const absoluteDir = path.resolve(baseDir, relativeDir);
  const absoluteFilePath = path.resolve(baseDir, relativeFilePath);

  const resolvedBase = path.resolve(baseDir);
  if (!absoluteFilePath.startsWith(resolvedBase + path.sep)) {
    throw new Error("مسار الملف غير آمن");
  }

  await fs.mkdir(absoluteDir, { recursive: true });
  await fs.writeFile(absoluteFilePath, fileBuffer);

  const checksumSha256 = crypto
    .createHash("sha256")
    .update(fileBuffer)
    .digest("hex");

  return {
    storageDriver: "local",
    storageKey: relativeFilePath.replace(/\\/g, "/"),
    fullPath: absoluteFilePath,
    fileName: `${safeMessageId}.${ext}`,
    fileSizeBytes: fileBuffer.length,
    checksumSha256,
  };
}

module.exports = {
  saveIncomingMedia,
};
