-- C5, staging Stripe test only. No live money and no table rebuild.
CREATE TABLE restaurant_payment_policies (
 store_id TEXT NOT NULL REFERENCES rt_stores(id) ON DELETE CASCADE,
 course_id TEXT NOT NULL DEFAULT '',
 policy_json TEXT NOT NULL CHECK(json_valid(policy_json)),
 version INTEGER NOT NULL CHECK(version>0),
 updated_by TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 PRIMARY KEY(store_id,course_id)
);
CREATE TABLE restaurant_reservation_payments (
 id TEXT PRIMARY KEY,
 line_account_id TEXT NOT NULL,
 tenant_id TEXT NOT NULL,
 store_id TEXT NOT NULL,
 reservation_id TEXT REFERENCES rt_reservations(id) ON DELETE SET NULL,
 reservation_id_history TEXT NOT NULL,
 friend_id TEXT NOT NULL,
 connected_account TEXT NOT NULL,
 connection_identity TEXT NOT NULL,
 amount_total INTEGER NOT NULL CHECK(typeof(amount_total)='integer' AND amount_total BETWEEN 50 AND 99999999),
 deposit_amount INTEGER NOT NULL CHECK(typeof(deposit_amount)='integer' AND deposit_amount BETWEEN 50 AND 99999999),
 balance_due INTEGER NOT NULL CHECK(typeof(balance_due)='integer' AND balance_due>=0),
 refunded_amount INTEGER NOT NULL DEFAULT 0 CHECK(typeof(refunded_amount)='integer'),
 onsite_paid INTEGER NOT NULL DEFAULT 0 CHECK(typeof(onsite_paid)='integer' AND onsite_paid>=0),
 currency TEXT NOT NULL DEFAULT 'jpy' CHECK(currency='jpy'),
 policy_snapshot_json TEXT NOT NULL CHECK(json_valid(policy_snapshot_json)),
 course_snapshot_json TEXT NOT NULL CHECK(json_valid(course_snapshot_json)),
 reservation_snapshot_json TEXT NOT NULL CHECK(json_valid(reservation_snapshot_json)),
 policy_version INTEGER NOT NULL,
 reservation_revision INTEGER NOT NULL,
 hold_until TEXT NOT NULL CHECK(julianday(hold_until) IS NOT NULL),
 status TEXT NOT NULL DEFAULT 'unpaid' CHECK(status IN('unpaid','pending','paid','expired','cancelled','refund_required','refunded','retained')),
 cancel_kind TEXT CHECK(cancel_kind IN('customer','store','no_show','hold_expired','seat_unavailable')),
 checkout_id TEXT,
 payment_intent_id TEXT,
 provider_refund_id TEXT,
 cancel_request_key TEXT,
 cancel_request_json TEXT CHECK(cancel_request_json IS NULL OR json_valid(cancel_request_json)),
 onsite_request_key TEXT,
 onsite_request_json TEXT CHECK(onsite_request_json IS NULL OR json_valid(onsite_request_json)),
 request_key TEXT NOT NULL,
 request_json TEXT NOT NULL CHECK(json_valid(request_json)),
 version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
 test_mode INTEGER NOT NULL DEFAULT 1 CHECK(test_mode=1),
 customer_redacted_at TEXT,
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 CHECK(refunded_amount IN(0,deposit_amount)),
 CHECK(deposit_amount<=amount_total AND balance_due=amount_total-deposit_amount AND onsite_paid<=balance_due),
 UNIQUE(store_id,reservation_id_history),
 UNIQUE(store_id,request_key),
 UNIQUE(connected_account,payment_intent_id),
 UNIQUE(connected_account,provider_refund_id)
);
CREATE INDEX idx_restaurant_payment_holds ON restaurant_reservation_payments(store_id,status,hold_until);
CREATE INDEX idx_restaurant_payment_person ON restaurant_reservation_payments(line_account_id,friend_id);
CREATE TRIGGER restaurant_payment_economics_frozen BEFORE UPDATE OF amount_total,deposit_amount,balance_due,store_id,line_account_id,tenant_id,connected_account,connection_identity,reservation_id_history,policy_version,reservation_revision,hold_until ON restaurant_reservation_payments BEGIN SELECT RAISE(ABORT,'restaurant_payment_snapshot_frozen'); END;
CREATE TRIGGER restaurant_payment_snapshot_frozen BEFORE UPDATE OF policy_snapshot_json,course_snapshot_json,reservation_snapshot_json,friend_id,request_key,request_json ON restaurant_reservation_payments WHEN NOT (OLD.customer_redacted_at IS NULL AND julianday(NEW.customer_redacted_at) IS NOT NULL AND NEW.friend_id='deleted:'||OLD.id AND NEW.request_key='deleted:'||OLD.id AND NEW.request_json='{"redacted":true}' AND NEW.policy_snapshot_json='{"redacted":true}' AND NEW.course_snapshot_json='{"redacted":true}' AND NEW.reservation_snapshot_json='{"redacted":true}' AND NOT EXISTS(SELECT 1 FROM rt_reservations r WHERE r.id=OLD.reservation_id AND r.customer_anonymized<>1) AND (OLD.status IN('refunded','retained','expired','cancelled') OR (OLD.status='paid' AND OLD.onsite_paid=OLD.balance_due AND EXISTS(SELECT 1 FROM rt_reservations r WHERE r.id=OLD.reservation_id AND (r.status='visited' OR r.departed_at IS NOT NULL))))) BEGIN SELECT RAISE(ABORT,'restaurant_payment_snapshot_frozen'); END;
CREATE TRIGGER restaurant_payment_redacted_frozen BEFORE UPDATE ON restaurant_reservation_payments WHEN OLD.customer_redacted_at IS NOT NULL AND (NEW.customer_redacted_at IS NOT OLD.customer_redacted_at OR NEW.status IS NOT OLD.status OR NEW.refunded_amount IS NOT OLD.refunded_amount OR NEW.onsite_paid IS NOT OLD.onsite_paid) BEGIN SELECT RAISE(ABORT,'restaurant_payment_snapshot_frozen'); END;
CREATE TRIGGER restaurant_payment_booking_guard BEFORE UPDATE ON rt_reservations WHEN EXISTS(SELECT 1 FROM restaurant_reservation_payments p WHERE (p.reservation_id=OLD.id OR (p.reservation_id IS NULL AND p.reservation_id_history=OLD.id AND p.store_id=OLD.store_id)) AND ( (NEW.status='pending' AND (OLD.status<>'pending' OR p.status NOT IN('unpaid','pending'))) OR (p.status IN('expired','cancelled','refunded','retained') AND ((NEW.status IS NOT OLD.status AND NOT ((p.status='expired' AND p.cancel_kind='hold_expired' AND OLD.status='pending' AND NEW.status='cancelled') OR (p.status='retained' AND p.cancel_request_key IS NOT NULL AND OLD.status IN('pending','confirmed','seated','visited') AND ((p.cancel_kind='customer' AND NEW.status='cancelled') OR (p.cancel_kind='no_show' AND NEW.status='no_show'))))) OR NEW.store_id IS NOT OLD.store_id OR NEW.table_id IS NOT OLD.table_id OR NEW.guest_count IS NOT OLD.guest_count OR NEW.starts_at IS NOT OLD.starts_at OR NEW.ends_at IS NOT OLD.ends_at OR NEW.course_id IS NOT OLD.course_id OR (NEW.line_uid IS NOT OLD.line_uid AND NOT (OLD.customer_anonymized=0 AND NEW.customer_anonymized=1 AND NEW.line_uid IS NULL AND NEW.customer_name='削除済みのお客さま' AND NEW.customer_phone IS NULL)))) OR (NEW.status IN('confirmed','seated','visited') AND p.status IN('unpaid','pending','expired','cancelled','refund_required','refunded','retained')) OR (NEW.status IN('cancelled','no_show') AND p.status='paid') OR (p.status NOT IN('expired','cancelled','refunded','retained') AND (NEW.store_id IS NOT OLD.store_id OR (NEW.line_uid IS NOT OLD.line_uid AND NOT(OLD.customer_anonymized=0 AND NEW.customer_anonymized=1 AND NEW.line_uid IS NULL AND NEW.customer_name='削除済みのお客さま' AND NEW.customer_phone IS NULL AND p.status='paid' AND p.onsite_paid=p.balance_due AND (OLD.status='visited' OR OLD.departed_at IS NOT NULL))) OR NEW.guest_count IS NOT OLD.guest_count OR NEW.course_id IS NOT OLD.course_id OR NEW.starts_at IS NOT OLD.starts_at OR NEW.ends_at IS NOT OLD.ends_at OR (NEW.table_id IS NOT OLD.table_id AND NOT(p.status='paid' AND OLD.status IN('confirmed','seated','visited') AND NEW.status IN('confirmed','seated','visited'))))))) BEGIN SELECT RAISE(ABORT,'restaurant_payment_operation_required'); END;
CREATE TRIGGER restaurant_payment_hold_closed AFTER UPDATE OF status ON rt_reservations WHEN NEW.status='cancelled' AND OLD.status='pending' BEGIN UPDATE restaurant_reservation_payments SET status=CASE WHEN julianday(OLD.hold_expires_at)<=julianday('now') THEN 'expired' ELSE 'cancelled' END, cancel_kind=CASE WHEN julianday(OLD.hold_expires_at)<=julianday('now') THEN 'hold_expired' ELSE 'customer' END,version=version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE reservation_id=NEW.id AND status IN('unpaid','pending'); END;
CREATE TRIGGER restaurant_payment_reservation_frozen BEFORE UPDATE OF reservation_id ON restaurant_reservation_payments WHEN NEW.reservation_id IS NOT NULL AND NEW.reservation_id IS NOT OLD.reservation_id BEGIN SELECT RAISE(ABORT,'restaurant_payment_snapshot_frozen'); END;
CREATE TRIGGER restaurant_payment_redaction_guard BEFORE UPDATE OF customer_redacted_at ON restaurant_reservation_payments WHEN NEW.customer_redacted_at IS NOT OLD.customer_redacted_at AND NOT (OLD.customer_redacted_at IS NULL AND julianday(NEW.customer_redacted_at) IS NOT NULL AND NEW.friend_id='deleted:'||OLD.id AND NEW.request_key='deleted:'||OLD.id AND NEW.request_json='{"redacted":true}' AND NEW.policy_snapshot_json='{"redacted":true}' AND NEW.course_snapshot_json='{"redacted":true}' AND NEW.reservation_snapshot_json='{"redacted":true}' AND NOT EXISTS(SELECT 1 FROM rt_reservations r WHERE r.id=OLD.reservation_id AND r.customer_anonymized<>1) AND (OLD.status IN('refunded','retained','expired','cancelled') OR (OLD.status='paid' AND OLD.onsite_paid=OLD.balance_due AND EXISTS(SELECT 1 FROM rt_reservations r WHERE r.id=OLD.reservation_id AND (r.status='visited' OR r.departed_at IS NOT NULL)))) AND NEW.status IS OLD.status AND NEW.refunded_amount IS OLD.refunded_amount AND NEW.onsite_paid IS OLD.onsite_paid AND (NEW.cancel_request_json IS NULL OR NEW.cancel_request_json='{"redacted":true}') AND (NEW.onsite_request_json IS NULL OR NEW.onsite_request_json='{"redacted":true}')) BEGIN SELECT RAISE(ABORT,'restaurant_payment_snapshot_frozen'); END;
