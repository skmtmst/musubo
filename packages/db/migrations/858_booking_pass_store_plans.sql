-- 店頭対象と販売設定は既存プランに影響させず追加する。
ALTER TABLE booking_pass_plans ADD COLUMN target_kind TEXT NOT NULL DEFAULT 'booking' CHECK(target_kind IN ('booking','store_checkout'));
ALTER TABLE booking_pass_plans ADD COLUMN line_sales_enabled INTEGER NOT NULL DEFAULT 0 CHECK(line_sales_enabled IN (0,1));
ALTER TABLE booking_pass_plans ADD COLUMN store_id TEXT REFERENCES rt_stores(id);
CREATE TABLE booking_sales_disclosures (
 line_account_id TEXT PRIMARY KEY REFERENCES line_accounts(id),
 seller_name TEXT NOT NULL, responsible_name TEXT NOT NULL, address TEXT NOT NULL,
 phone TEXT NOT NULL, email TEXT NOT NULL, refund_policy TEXT NOT NULL,
 version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL
);
CREATE TRIGGER pass_store_plan_insert BEFORE INSERT ON booking_pass_plans WHEN NEW.target_kind='store_checkout' OR NEW.line_sales_enabled=1 BEGIN SELECT CASE WHEN NEW.kind<>'ticket' OR NEW.valid_days>180 THEN RAISE(ABORT,'invalid_pass_plan') END; SELECT CASE WHEN NEW.target_kind='store_checkout' AND (NEW.store_id IS NULL OR NOT EXISTS(SELECT 1 FROM rt_stores s WHERE s.id=NEW.store_id AND s.line_account_id=NEW.line_account_id) OR json_array_length(NEW.target_scope_json)<>0 OR NEW.event_target_scope_json IS NOT NULL) THEN RAISE(ABORT,'invalid_store_scope') END; SELECT CASE WHEN NEW.line_sales_enabled=1 AND NOT EXISTS(SELECT 1 FROM booking_sales_disclosures d WHERE d.line_account_id=NEW.line_account_id) THEN RAISE(ABORT,'sales_disclosure_required') END; END;
CREATE TRIGGER pass_store_plan_update BEFORE UPDATE ON booking_pass_plans WHEN NEW.target_kind='store_checkout' OR NEW.line_sales_enabled=1 BEGIN SELECT CASE WHEN NEW.kind<>'ticket' OR NEW.valid_days>180 THEN RAISE(ABORT,'invalid_pass_plan') END; SELECT CASE WHEN NEW.target_kind='store_checkout' AND (NEW.store_id IS NULL OR NOT EXISTS(SELECT 1 FROM rt_stores s WHERE s.id=NEW.store_id AND s.line_account_id=NEW.line_account_id) OR json_array_length(NEW.target_scope_json)<>0 OR NEW.event_target_scope_json IS NOT NULL) THEN RAISE(ABORT,'invalid_store_scope') END; SELECT CASE WHEN NEW.line_sales_enabled=1 AND NOT EXISTS(SELECT 1 FROM booking_sales_disclosures d WHERE d.line_account_id=NEW.line_account_id) THEN RAISE(ABORT,'sales_disclosure_required') END; END;
