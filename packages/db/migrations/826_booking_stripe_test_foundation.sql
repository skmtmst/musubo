-- Booking payment test foundation. Test-only; no table rebuild, no live credentials.
CREATE TABLE booking_stripe_test_operations (
 id TEXT PRIMARY KEY,
 line_account_id TEXT NOT NULL,
 tenant_id TEXT NOT NULL,
 friend_id TEXT NOT NULL,
 connected_account TEXT NOT NULL,
 connection_identity TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN('customer','setup','checkout','charge','refund')),
 target_id TEXT NOT NULL,
 economic_key TEXT NOT NULL,
 request_key TEXT NOT NULL,
 request_json TEXT NOT NULL CHECK(json_valid(request_json)),
 amount INTEGER NOT NULL CHECK(typeof(amount)='integer' AND ((kind IN('customer','setup') AND amount=0) OR (kind IN('checkout','charge','refund') AND amount BETWEEN 50 AND 99999999))),
 currency TEXT NOT NULL DEFAULT 'jpy' CHECK(currency='jpy'),
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN('pending','processing','requires_action','succeeded','failed','unknown','expired','canceled')),
 active_slot INTEGER NOT NULL DEFAULT 1 CHECK(active_slot IN(0,1)),
 retired_at TEXT CHECK(retired_at IS NULL OR julianday(retired_at) IS NOT NULL),
 review_required INTEGER NOT NULL DEFAULT 0 CHECK(review_required IN(0,1)),
 provider_object_id TEXT,
 provider_payment_id TEXT,
 checkout_url TEXT,
 test_mode INTEGER NOT NULL DEFAULT 1 CHECK(test_mode=1),
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 UNIQUE(line_account_id,request_key),
 UNIQUE(connected_account,provider_object_id)
);
CREATE UNIQUE INDEX idx_booking_stripe_test_active_target ON booking_stripe_test_operations(line_account_id,kind,target_id) WHERE active_slot=1;
CREATE UNIQUE INDEX idx_booking_stripe_test_active_economic ON booking_stripe_test_operations(line_account_id,economic_key) WHERE active_slot=1;
CREATE INDEX idx_booking_stripe_test_person ON booking_stripe_test_operations(line_account_id,friend_id,status);
CREATE TABLE booking_stripe_test_settings (
 line_account_id TEXT PRIMARY KEY REFERENCES line_accounts(id),
 auto_charge INTEGER NOT NULL DEFAULT 0 CHECK(auto_charge IN(0,1))
);
ALTER TABLE booking_payment_methods ADD COLUMN connected_account TEXT;
ALTER TABLE booking_payment_methods ADD COLUMN connection_identity TEXT;
ALTER TABLE booking_charges ADD COLUMN confirmed_at TEXT;
UPDATE booking_charges SET confirmed_at=updated_at;
ALTER TABLE booking_charges ADD COLUMN scheduled_at TEXT;
ALTER TABLE booking_charges ADD COLUMN notice_due_at TEXT;
ALTER TABLE booking_charges ADD COLUMN notice_status TEXT NOT NULL DEFAULT 'not_requested' CHECK(notice_status IN('not_requested','held'));
ALTER TABLE booking_charges ADD COLUMN source_operation_id TEXT REFERENCES booking_stripe_test_operations(id);
CREATE TRIGGER booking_stripe_test_charge_confirmed AFTER INSERT ON booking_charges
BEGIN UPDATE booking_charges SET confirmed_at=NEW.created_at WHERE id=NEW.id; END;
CREATE TRIGGER booking_stripe_test_charge_reconfirmed AFTER UPDATE OF status ON booking_charges
WHEN NEW.status='pending' AND OLD.status='waived'
BEGIN UPDATE booking_charges SET confirmed_at=NEW.updated_at,scheduled_at=NULL,notice_due_at=NULL,notice_status='not_requested' WHERE id=NEW.id; END;
CREATE INDEX idx_booking_charges_schedule ON booking_charges(status,scheduled_at);
CREATE TABLE booking_stripe_test_notices (
 charge_id TEXT NOT NULL REFERENCES booking_charges(id),
 kind TEXT NOT NULL CHECK(kind='charge_notice'),
 policy_version TEXT NOT NULL,
 due_at TEXT NOT NULL,
 dry_run INTEGER NOT NULL DEFAULT 1 CHECK(dry_run=1),
 sent INTEGER NOT NULL DEFAULT 0 CHECK(sent=0),
 PRIMARY KEY(charge_id,kind,policy_version)
);
ALTER TABLE booking_payment_refunds ADD COLUMN provider_refund_id TEXT;
ALTER TABLE booking_payment_refunds ADD COLUMN connected_account TEXT;
CREATE UNIQUE INDEX idx_booking_refunds_provider ON booking_payment_refunds(connected_account,provider_refund_id) WHERE provider_refund_id IS NOT NULL;
-- The legacy simulation must never mark an external charge refunded.
CREATE TRIGGER booking_stripe_test_refund_guard BEFORE UPDATE OF status ON booking_charges
WHEN OLD.source_operation_id IS NOT NULL AND NEW.status='refunded' AND OLD.status<>'refunded'
 AND NOT EXISTS(SELECT 1 FROM booking_stripe_test_operations o WHERE o.line_account_id=OLD.line_account_id
  AND o.kind='refund' AND o.target_id=OLD.id AND o.status='succeeded')
BEGIN SELECT RAISE(ABORT,'stripe_test_refund_requires_verified_operation'); END;

-- Redact new C4 snapshots atomically when an existing customer-deletion flow removes the friend.
-- Keep provider IDs/amounts for manual accounting review; never resume a removed customer's write.
CREATE TRIGGER booking_stripe_test_customer_deleted BEFORE DELETE ON friends
BEGIN
 UPDATE workflow_steps SET status='canceled',input_json='{"redacted":true}',result_json='{"redacted":true}',error_code='customer_deleted',
  customer_redaction_requested_at=COALESCE(customer_redaction_requested_at,CAST(strftime('%s','now') AS INTEGER)*1000)
 WHERE process_kind='booking_stripe_test' AND subject_id IN(SELECT id FROM booking_stripe_test_operations WHERE friend_id=OLD.id AND line_account_id=OLD.line_account_id); UPDATE booking_stripe_test_operations SET friend_id='deleted',request_json='{"redacted":true}',checkout_url=NULL,
  status=CASE WHEN status IN('pending','processing','requires_action') THEN 'unknown' ELSE status END
 WHERE friend_id=OLD.id AND line_account_id=OLD.line_account_id; END;
-- Keep the legacy simulation from creating a second charge beside a C4 claim.
CREATE TRIGGER booking_stripe_test_charge_balance_guard BEFORE UPDATE OF status ON booking_charges
WHEN NEW.status IN('processing','succeeded') AND EXISTS(
 SELECT 1 FROM booking_charges other WHERE other.booking_id=NEW.booking_id AND other.line_account_id=NEW.line_account_id
 AND other.id<>NEW.id AND other.status IN('processing','unknown','succeeded','refunded')
 AND (NEW.source_operation_id IS NOT NULL OR other.source_operation_id IS NOT NULL))
BEGIN SELECT RAISE(ABORT,'stripe_test_booking_charge_conflict'); END;
