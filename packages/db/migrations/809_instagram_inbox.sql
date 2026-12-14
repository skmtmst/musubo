-- Instagram会話の担当別既読と、結果不明時の再送防止台帳。新規表のみ。
CREATE TABLE instagram_inbox_reads (
  staff_id TEXT NOT NULL,
  line_account_id TEXT NOT NULL REFERENCES line_accounts(id),
  sender_id TEXT NOT NULL,
  last_read_at TEXT NOT NULL,
  PRIMARY KEY (staff_id, line_account_id, sender_id)
);
CREATE INDEX idx_instagram_messages_conversation
  ON instagram_messages(line_account_id, sender_id, received_at DESC, id DESC);
CREATE TABLE instagram_outbound_messages (
  idempotency_key TEXT PRIMARY KEY,
  line_account_id TEXT NOT NULL REFERENCES line_accounts(id),
  instagram_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  staff_id TEXT NOT NULL,
  content TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','sent','unknown','not_sent_confirmed')),
  meta_message_id TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT,
  resolved_by_staff_id TEXT,
  resolved_at TEXT,
  resolution_kind TEXT CHECK(resolution_kind IS NULL OR resolution_kind IN ('reason','meta_conversation_absent')),
  resolution_evidence TEXT,
  CHECK(
    status <> 'not_sent_confirmed'
    OR (
      resolved_by_staff_id IS NOT NULL AND length(trim(resolved_by_staff_id)) > 0
      AND resolved_at IS NOT NULL AND length(trim(resolved_at)) > 0
      AND resolution_kind IS NOT NULL AND resolution_kind IN ('reason','meta_conversation_absent')
      AND resolution_evidence IS NOT NULL AND length(trim(resolution_evidence)) > 0
    )
  )
);

CREATE UNIQUE INDEX idx_instagram_outbound_pending ON instagram_outbound_messages(instagram_id,sender_id) WHERE status IN ('pending','unknown');
CREATE INDEX idx_instagram_outbound_conversation ON instagram_outbound_messages(line_account_id,instagram_id,sender_id,status,sent_at DESC);
CREATE INDEX idx_instagram_outbound_retention ON instagram_outbound_messages(status,created_at);
