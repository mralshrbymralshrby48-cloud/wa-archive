const { saveIncomingMedia } = require("./mediaArchiver");

class MessageArchiveHandler {
  constructor(dbPool, mediaBaseDir) {
    this.db = dbPool;
    this.mediaBaseDir = mediaBaseDir;
  }

  async upsertConversation(client, {
    waJid,
    phoneNumber = null,
    displayName = null,
    isGroup = false,
    receivedAt = new Date(),
  }) {
    const query = `
      INSERT INTO conversations (wa_jid, phone_number, display_name, is_group, last_message_at)
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (wa_jid) DO UPDATE SET
        phone_number = COALESCE(EXCLUDED.phone_number, conversations.phone_number),
        display_name = COALESCE(EXCLUDED.display_name, conversations.display_name),
        last_message_at = GREATEST(COALESCE(conversations.last_message_at, EXCLUDED.last_message_at), EXCLUDED.last_message_at)
      RETURNING id;
    `;

    const { rows } = await client.query(query, [
      waJid,
      phoneNumber,
      displayName,
      isGroup,
      receivedAt,
    ]);

    return rows[0].id;
  }

  async handleIncomingMessage(msg) {
    const {
      waMessageId,
      waJid,
      phoneNumber = null,
      displayName = null,
      isGroup = false,
      senderWaId = null,
      messageType,
      bodyText = null,
      quotedWaMessageId = null,
      sentAt = null,
      receivedAt = new Date(),
      media = null,
    } = msg;

    if (!waMessageId || !waJid || !messageType) {
      throw new Error("Missing incoming message fields");
    }

    const allowedTypes = ["text", "image", "audio", "video"];
    if (!allowedTypes.includes(messageType)) {
      throw new Error(`Unsupported message type: ${messageType}`);
    }

    const client = await this.db.connect();

    try {
      await client.query("BEGIN");

      const conversationId = await this.upsertConversation(client, {
        waJid,
        phoneNumber,
        displayName,
        isGroup,
        receivedAt,
      });

      const insertMsgQuery = `
        INSERT INTO messages (
          wa_message_id,
          conversation_id,
          sender_wa_id,
          message_type,
          body_text,
          quoted_wa_message_id,
          received_at,
          sent_at,
          is_deleted_by_sender,
          archive_locked
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, FALSE, TRUE)
        ON CONFLICT (wa_message_id) DO UPDATE SET
          body_text = COALESCE(EXCLUDED.body_text, messages.body_text)
        RETURNING id;
      `;

      const { rows: msgRows } = await client.query(insertMsgQuery, [
        waMessageId,
        conversationId,
        senderWaId || waJid,
        messageType,
        bodyText,
        quotedWaMessageId,
        receivedAt,
        sentAt,
      ]);

      const messageId = msgRows[0].id;
      let savedMediaInfo = null;

      if (["image", "audio", "video"].includes(messageType)) {
        if (media && Buffer.isBuffer(media.buffer) && media.buffer.length > 0) {
          savedMediaInfo = await saveIncomingMedia({
            baseDir: this.mediaBaseDir,
            mediaType: messageType,
            conversationId,
            waMessageId,
            mimeType: media.mimeType,
            originalFilename: media.originalFilename,
            fileBuffer: media.buffer,
            receivedAt,
          });

          await client.query(
            `
            INSERT INTO media_attachments (
              message_id,
              storage_driver,
              storage_key,
              mime_type,
              file_size_bytes,
              duration_seconds,
              checksum_sha256,
              download_status
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, 'completed')
            ON CONFLICT (message_id) DO UPDATE SET
              storage_key = EXCLUDED.storage_key,
              file_size_bytes = EXCLUDED.file_size_bytes,
              checksum_sha256 = EXCLUDED.checksum_sha256,
              download_status = 'completed';
            `,
            [
              messageId,
              savedMediaInfo.storageDriver,
              savedMediaInfo.storageKey,
              media.mimeType || null,
              savedMediaInfo.fileSizeBytes,
              media.durationSeconds || null,
              savedMediaInfo.checksumSha256,
            ]
          );
        } else {
          await client.query(
            `
            INSERT INTO media_attachments (message_id, storage_driver, storage_key, mime_type, duration_seconds, download_status)
            VALUES ($1, 'local', '', $2, $3, 'pending')
            ON CONFLICT (message_id) DO NOTHING;
            `,
            [messageId, media?.mimeType || null, media?.durationSeconds || null]
          );
        }
      }

      await client.query("COMMIT");

      return {
        archived: true,
        messageId,
        conversationId,
        waMessageId,
        media: savedMediaInfo,
      };
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async handleMessageDeleted({ waMessageId, rawPayload = null, deletedAt = new Date() }) {
    if (!waMessageId) {
      throw new Error("waMessageId is required");
    }

    const client = await this.db.connect();

    try {
      await client.query("BEGIN");

      await client.query(
        `
        INSERT INTO deletion_events (wa_message_id, raw_payload, detected_at)
        VALUES ($1, $2, $3);
        `,
        [waMessageId, rawPayload ? JSON.stringify(rawPayload) : null, deletedAt]
      );

      const { rows } = await client.query(
        `
        UPDATE messages
        SET
          is_deleted_by_sender = TRUE,
          deleted_detected_at = COALESCE(deleted_detected_at, $2)
        WHERE wa_message_id = $1
        RETURNING id, wa_message_id, message_type, is_deleted_by_sender;
        `,
        [waMessageId, deletedAt]
      );

      await client.query("COMMIT");

      return {
        keptInArchive: true,
        matchedMessage: rows[0] || null,
      };
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }
}

module.exports = {
  MessageArchiveHandler,
};
