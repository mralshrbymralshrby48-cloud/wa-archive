CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  wa_jid VARCHAR(120) UNIQUE NOT NULL,
  phone_number VARCHAR(30),
  display_name VARCHAR(150),
  is_group BOOLEAN NOT NULL DEFAULT FALSE,
  last_message_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  wa_message_id VARCHAR(180) UNIQUE NOT NULL,
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_wa_id VARCHAR(120),
  message_type VARCHAR(20) NOT NULL,
  body_text TEXT,
  quoted_wa_message_id VARCHAR(180),
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at TIMESTAMPTZ,
  is_deleted_by_sender BOOLEAN NOT NULL DEFAULT FALSE,
  deleted_detected_at TIMESTAMPTZ,
  archive_locked BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS media_attachments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id UUID UNIQUE NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  storage_driver VARCHAR(20) NOT NULL DEFAULT 'local',
  storage_key TEXT NOT NULL,
  mime_type VARCHAR(100),
  file_size_bytes BIGINT,
  duration_seconds INTEGER,
  checksum_sha256 VARCHAR(64),
  download_status VARCHAR(20) NOT NULL DEFAULT 'pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS deletion_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  wa_message_id VARCHAR(180) NOT NULL,
  raw_payload JSONB,
  detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_messages_conversation_received
  ON messages(conversation_id, received_at DESC);

CREATE INDEX IF NOT EXISTS idx_messages_deleted_flag
  ON messages(is_deleted_by_sender);
