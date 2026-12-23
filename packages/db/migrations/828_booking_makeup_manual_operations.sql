-- Manual makeup rights are staging-only operations; existing automatic credits keep their provenance.
ALTER TABLE booking_makeup_credits ADD COLUMN manual_test_mode INTEGER CHECK(manual_test_mode IS NULL OR manual_test_mode=1);
CREATE TABLE booking_makeup_operations (
 id TEXT PRIMARY KEY,
 line_account_id TEXT NOT NULL REFERENCES line_accounts(id),
 credit_id TEXT REFERENCES booking_makeup_credits(id) ON DELETE SET NULL,
 credit_id_history TEXT NOT NULL,
 friend_id TEXT,
 kind TEXT NOT NULL CHECK(kind IN('grant','extend','revoke')),
 request_key TEXT NOT NULL,
 request_json TEXT NOT NULL CHECK(json_valid(request_json)),
 expected_version INTEGER CHECK(expected_version IS NULL OR expected_version>=1),
 reason TEXT NOT NULL,
 actor_id TEXT NOT NULL,
 before_json TEXT CHECK(before_json IS NULL OR json_valid(before_json)),
 after_json TEXT NOT NULL CHECK(json_valid(after_json)),
 test_mode INTEGER NOT NULL DEFAULT 1 CHECK(test_mode=1),
 created_at TEXT NOT NULL,
 UNIQUE(line_account_id,request_key)
);
CREATE INDEX makeup_operation_history ON booking_makeup_operations(line_account_id,credit_id_history,created_at,id);
CREATE TABLE booking_makeup_notices (
 credit_id TEXT NOT NULL REFERENCES booking_makeup_credits(id) ON DELETE CASCADE,
 line_account_id TEXT NOT NULL REFERENCES line_accounts(id),
 kind TEXT NOT NULL CHECK(kind='expiry'),
 expires_at TEXT NOT NULL,
 due_at TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'held' CHECK(status IN('held','canceled')),
 dry_run INTEGER NOT NULL DEFAULT 1 CHECK(dry_run=1),
 sent INTEGER NOT NULL DEFAULT 0 CHECK(sent=0),
 PRIMARY KEY(credit_id,kind,expires_at)
);
CREATE INDEX makeup_notice_due ON booking_makeup_notices(status,due_at);
CREATE TRIGGER makeup_manual_scope_insert BEFORE INSERT ON booking_makeup_credits
WHEN NEW.manual_test_mode=1 AND (NOT EXISTS(SELECT 1 FROM friends f JOIN events e ON e.line_account_id=f.line_account_id WHERE f.id=NEW.friend_id AND f.line_account_id=NEW.line_account_id AND e.id=NEW.source_event_id)
 OR EXISTS(SELECT 1 FROM operation_audit d WHERE d.friend_id=NEW.friend_id AND d.id='customer-delete:friend_data:'||d.friend_id AND d.target_kind='customer_deletion' AND d.action IN('deleting','retryable')))
BEGIN SELECT RAISE(ABORT,'makeup_scope_conflict'); END;
CREATE TRIGGER makeup_manual_scope_update BEFORE UPDATE OF status,expires_at ON booking_makeup_credits
WHEN NEW.manual_test_mode=1 AND NEW.status IN('open','used') AND (NOT EXISTS(SELECT 1 FROM friends f WHERE f.id=NEW.friend_id AND f.line_account_id=NEW.line_account_id)
 OR EXISTS(SELECT 1 FROM operation_audit d WHERE d.friend_id=NEW.friend_id AND d.id='customer-delete:friend_data:'||d.friend_id AND d.target_kind='customer_deletion' AND d.action IN('deleting','retryable')))
BEGIN SELECT RAISE(ABORT,'makeup_scope_conflict'); END;
-- Deletion may cancel a used booking before purging its credit. Do not restore a usable right in that interval.
DROP TRIGGER makeup_cancel_restore;
CREATE TRIGGER makeup_cancel_restore AFTER UPDATE OF status ON event_bookings
WHEN NEW.status IN('cancelled','rejected','expired') AND OLD.status IN('requested','confirmed')
BEGIN UPDATE booking_makeup_credits SET status=CASE WHEN julianday(expires_at)>julianday('now') THEN 'open' ELSE 'expired' END,
 used_event_booking_id=NULL,version=version+1,use_idempotency_key=NULL,use_request_json=NULL
 WHERE used_event_booking_id=NEW.id AND status='used'
 AND EXISTS(SELECT 1 FROM friends f WHERE f.id=booking_makeup_credits.friend_id AND f.line_account_id=booking_makeup_credits.line_account_id)
 AND NOT EXISTS(SELECT 1 FROM operation_audit d WHERE d.friend_id=booking_makeup_credits.friend_id AND d.id='customer-delete:friend_data:'||d.friend_id AND d.target_kind='customer_deletion' AND d.action IN('deleting','retryable'))
 AND (NEW.cancelled_by IN('admin','system') OR julianday('now')<=julianday((SELECT starts_at FROM event_slots WHERE id=NEW.slot_id))-COALESCE(json_extract(rule_snapshot_json,'$.cutoffHours'),3)/24.0); END;
-- Keep the operation receipt without copying deleted customer data into request/before/after snapshots.
CREATE TRIGGER makeup_manual_customer_redact BEFORE DELETE ON friends
BEGIN UPDATE booking_makeup_operations SET friend_id=NULL,reason='customer_deleted',request_json='{"redacted":true}',before_json=NULL,after_json='{"redacted":true}'
 WHERE friend_id=OLD.id AND line_account_id=OLD.line_account_id; END;

-- Notice intents are always simulations; no transport is invoked by these records.
CREATE TRIGGER makeup_notice_insert AFTER INSERT ON booking_makeup_credits
WHEN NEW.status='open' AND json_extract(NEW.rule_snapshot_json,'$.expiryNoticeEnabled')=1
BEGIN INSERT OR IGNORE INTO booking_makeup_notices(credit_id,line_account_id,kind,expires_at,due_at) VALUES(NEW.id,NEW.line_account_id,'expiry',NEW.expires_at,strftime('%Y-%m-%dT%H:%M:%fZ',NEW.expires_at,'-3 days')); END;
CREATE TRIGGER makeup_notice_update AFTER UPDATE OF status,expires_at ON booking_makeup_credits
BEGIN UPDATE booking_makeup_notices SET status='canceled' WHERE credit_id=NEW.id AND (NEW.status<>'open' OR expires_at<>NEW.expires_at); INSERT INTO booking_makeup_notices(credit_id,line_account_id,kind,expires_at,due_at) SELECT NEW.id,NEW.line_account_id,'expiry',NEW.expires_at,strftime('%Y-%m-%dT%H:%M:%fZ',NEW.expires_at,'-3 days') WHERE NEW.status='open' AND json_extract(NEW.rule_snapshot_json,'$.expiryNoticeEnabled')=1 ON CONFLICT(credit_id,kind,expires_at) DO UPDATE SET status='held' WHERE booking_makeup_notices.sent=0; END;

-- Keep the same cleanup even in SQLite consumers with foreign_keys disabled.
CREATE TRIGGER makeup_manual_credit_unlink BEFORE DELETE ON booking_makeup_credits
BEGIN UPDATE booking_makeup_operations SET credit_id=NULL WHERE credit_id=OLD.id; DELETE FROM booking_makeup_notices WHERE credit_id=OLD.id; END;
