const DEFAULT_BASE_URL = process.env.ARCHIVE_SERVER_URL || "http://127.0.0.1:3000";
const DEFAULT_SECRET = process.env.INGEST_SECRET || "";

class WhatsAppArchiveConnector {
  constructor(baseUrl = DEFAULT_BASE_URL, secret = DEFAULT_SECRET) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.secret = secret;
  }

  async postJson(endpoint, body) {
    const headers = { "Content-Type": "application/json" };
    if (this.secret) {
      headers["x-ingest-secret"] = this.secret;
    }

    const res = await fetch(`${this.baseUrl}${endpoint}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  async sendMessage(payload) {
    return this.postJson("/api/ingest/message", payload);
  }

  async sendDeletion({ waMessageId, rawPayload = null, deletedAt = new Date() }) {
    return this.postJson("/api/ingest/delete", {
      waMessageId,
      rawPayload,
      deletedAt,
    });
  }
}

async function demo() {
  const connector = new WhatsAppArchiveConnector();

  // 1. إرسال رسالة نصية واردة
  await connector.sendMessage({
    waMessageId: "wamid_live_txt_101",
    waJid: "967771112233@s.whatsapp.net",
    phoneNumber: "967771112233",
    displayName: "Live Contact",
    messageType: "text",
    bodyText: "Incoming message from connector before sender deletes it",
    receivedAt: new Date().toISOString(),
  });

  // 2. إرسال صورة (مشفرة base64)
  const tinyPngBase64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

  await connector.sendMessage({
    waMessageId: "wamid_live_img_102",
    waJid: "967771112233@s.whatsapp.net",
    phoneNumber: "967771112233",
    displayName: "Live Contact",
    messageType: "image",
    receivedAt: new Date().toISOString(),
    media: {
      mimeType: "image/png",
      originalFilename: "sample.png",
      base64: tinyPngBase64,
    },
  });

  // 3. محاكاة حذف المرسل للرسالة النصية
  const delRes = await connector.sendDeletion({
    waMessageId: "wamid_live_txt_101",
    rawPayload: { type: "message_revoked", targetId: "wamid_live_txt_101" },
  });

  console.log("Ingest & deletion test succeeded:", delRes);
}

if (require.main === module) {
  demo().catch((err) => {
    console.error("Connector error:", err);
    process.exit(1);
  });
}

module.exports = { WhatsAppArchiveConnector };
