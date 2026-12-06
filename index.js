require("dotenv").config();
const path = require("path");
const os = require("os");
const { Pool } = require("pg");
const { MessageArchiveHandler } = require("./messageHandler");

const pgUser = process.env.PGUSER || os.userInfo().username || "postgres";
const connectionString =
  process.env.DATABASE_URL || `postgres://${pgUser}@localhost:5432/wa_archive`;

const pool = new Pool({
  connectionString,
});

const archiver = new MessageArchiveHandler(
  pool,
  path.resolve(process.cwd(), "archive_media")
);

async function run() {
  await archiver.handleIncomingMessage({
    waMessageId: "wamid_txt_001",
    waJid: "967770000000@s.whatsapp.net",
    phoneNumber: "967770000000",
    displayName: "Test Sender",
    messageType: "text",
    bodyText: "Test archived message before sender deletes it",
    receivedAt: new Date(),
  });

  await archiver.handleIncomingMessage({
    waMessageId: "wamid_aud_001",
    waJid: "967770000000@s.whatsapp.net",
    phoneNumber: "967770000000",
    displayName: "Test Sender",
    messageType: "audio",
    receivedAt: new Date(),
    media: {
      mimeType: "audio/ogg",
      durationSeconds: 8,
      buffer: Buffer.from("TEST_AUDIO_CONTENT"),
    },
  });

  const deletionCheck = await archiver.handleMessageDeleted({
    waMessageId: "wamid_txt_001",
    rawPayload: { event: "revoked", messageId: "wamid_txt_001" },
  });

  console.log("Done! Deletion check:", deletionCheck);
  await pool.end();
}

run().catch((err) => {
  console.error("Error:", err);
  process.exit(1);
});
