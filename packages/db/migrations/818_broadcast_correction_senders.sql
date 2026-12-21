-- Additive broadcast corrections and sender snapshots.
ALTER TABLE broadcasts ADD COLUMN correction_of_broadcast_id TEXT REFERENCES broadcasts(id);
ALTER TABLE broadcasts ADD COLUMN sender_id TEXT REFERENCES line_senders(id);
ALTER TABLE broadcasts ADD COLUMN sender_snapshot_json TEXT CHECK(sender_snapshot_json IS NULL OR json_valid(sender_snapshot_json));
ALTER TABLE templates ADD COLUMN sender_id TEXT REFERENCES line_senders(id);
ALTER TABLE templates ADD COLUMN sender_snapshot_json TEXT CHECK(sender_snapshot_json IS NULL OR json_valid(sender_snapshot_json));
ALTER TABLE templates ADD COLUMN draft_sender_id TEXT REFERENCES line_senders(id);
ALTER TABLE templates ADD COLUMN draft_sender_snapshot_json TEXT CHECK(draft_sender_snapshot_json IS NULL OR json_valid(draft_sender_snapshot_json));
CREATE TABLE broadcast_corrections (
 broadcast_id TEXT PRIMARY KEY REFERENCES broadcasts(id) ON DELETE CASCADE,
 original_id TEXT NOT NULL REFERENCES broadcasts(id),
 account_id TEXT NOT NULL REFERENCES line_accounts(id),
 request_key TEXT NOT NULL,
 created_by TEXT NOT NULL,
 created_at TEXT NOT NULL,
 UNIQUE(account_id,request_key)
);
CREATE TABLE broadcast_correction_recipients (
 broadcast_id TEXT NOT NULL REFERENCES broadcast_corrections(broadcast_id) ON DELETE CASCADE,
 friend_id TEXT NOT NULL REFERENCES friends(id) ON DELETE CASCADE,
 PRIMARY KEY(broadcast_id,friend_id)
);
CREATE INDEX idx_broadcast_correction_recipients_friend ON broadcast_correction_recipients(friend_id);
CREATE INDEX idx_broadcast_correction_original ON broadcasts(correction_of_broadcast_id) WHERE correction_of_broadcast_id IS NOT NULL;

ALTER TABLE template_versions ADD COLUMN sender_id TEXT REFERENCES line_senders(id);
ALTER TABLE template_versions ADD COLUMN sender_snapshot_json TEXT CHECK(sender_snapshot_json IS NULL OR json_valid(sender_snapshot_json));
