-- 店頭の操作と残回数を同一トランザクションで確定する。記録は書き換えない。
ALTER TABLE booking_entitlements ADD COLUMN issuing_store_id TEXT;
ALTER TABLE booking_entitlements ADD COLUMN issued_count INTEGER;
ALTER TABLE booking_entitlements ADD COLUMN limited_validity INTEGER NOT NULL DEFAULT 0;
CREATE TRIGGER store_pass_grant AFTER INSERT ON booking_entitlements WHEN NEW.plan_id IS NOT NULL BEGIN UPDATE booking_entitlements SET limited_validity=COALESCE((SELECT line_sales_enabled=1 OR target_kind='store_checkout' FROM booking_pass_plans WHERE id=NEW.plan_id AND line_account_id=NEW.line_account_id),0),issued_count=NEW.remaining,issuing_store_id=(SELECT store_id FROM booking_pass_plans WHERE id=NEW.plan_id AND line_account_id=NEW.line_account_id AND target_kind='store_checkout') WHERE id=NEW.id; END;

CREATE TABLE booking_store_pass_operations (
 id TEXT PRIMARY KEY,
 line_account_id TEXT NOT NULL REFERENCES line_accounts(id),
 store_id TEXT NOT NULL,
 friend_id TEXT REFERENCES friends(id) ON DELETE SET NULL,
 friend_id_history TEXT NOT NULL,
 entitlement_id TEXT NOT NULL REFERENCES booking_entitlements(id) ON DELETE RESTRICT,
 action TEXT NOT NULL CHECK(action IN ('consume','reverse')),
 original_id TEXT UNIQUE REFERENCES booking_store_pass_operations(id) ON DELETE RESTRICT,
 actor_id TEXT NOT NULL, operator_staff_id TEXT NOT NULL,
 request_key TEXT NOT NULL, request_json TEXT NOT NULL CHECK(json_valid(request_json)),
 remaining_before INTEGER NOT NULL CHECK(remaining_before>=0),
 remaining_after INTEGER NOT NULL CHECK(remaining_after>=0),
 created_at TEXT NOT NULL,
 UNIQUE(line_account_id,request_key),
 CHECK(action='consume' AND original_id IS NULL AND remaining_after=remaining_before-1 OR action='reverse' AND original_id IS NOT NULL AND remaining_after=remaining_before+1)
);
CREATE TRIGGER store_pass_operation_guard BEFORE INSERT ON booking_store_pass_operations BEGIN SELECT CASE WHEN NEW.action='reverse' AND EXISTS(SELECT 1 FROM booking_store_pass_operations WHERE original_id=NEW.original_id) THEN RAISE(ABORT,'store_pass_unavailable') END; SELECT CASE WHEN NEW.action='reverse' AND NEW.remaining_after>(SELECT issued_count FROM booking_entitlements WHERE id=NEW.entitlement_id) THEN RAISE(ABORT,'store_pass_restore_limit') END; SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM booking_entitlements e JOIN rt_stores s ON s.id=e.issuing_store_id JOIN friends f ON f.id=e.friend_id AND f.line_account_id=e.line_account_id WHERE e.id=NEW.entitlement_id AND e.line_account_id=NEW.line_account_id AND s.line_account_id=e.line_account_id AND s.id=NEW.store_id AND e.friend_id=NEW.friend_id AND e.kind='ticket' AND (NEW.action='consume' OR NEW.remaining_after<=e.issued_count) AND e.remaining=NEW.remaining_before AND e.status='active' AND e.billing_status='ok' AND julianday(NEW.created_at)>=julianday(e.valid_from) AND julianday(NEW.created_at)<julianday(e.expires_at)) THEN RAISE(ABORT,'store_pass_unavailable') END; SELECT CASE WHEN NEW.action='consume' AND NEW.remaining_before<=0 THEN RAISE(ABORT,'store_pass_unavailable') END; SELECT CASE WHEN NEW.action='reverse' AND NOT EXISTS(SELECT 1 FROM booking_store_pass_operations o WHERE o.id=NEW.original_id AND o.action='consume' AND o.entitlement_id=NEW.entitlement_id AND o.store_id=NEW.store_id AND o.friend_id=NEW.friend_id AND o.line_account_id=NEW.line_account_id) THEN RAISE(ABORT,'store_pass_unavailable') END; END;

CREATE TRIGGER store_pass_operation_apply AFTER INSERT ON booking_store_pass_operations BEGIN UPDATE booking_entitlements SET remaining=NEW.remaining_after,version=version+1,updated_at=NEW.created_at WHERE id=NEW.entitlement_id; INSERT INTO booking_entitlement_events(id,entitlement_id,line_account_id,action,reason,actor_type,actor_id,request_key,request_json,before_json,after_json,created_at) SELECT NEW.id,e.id,e.line_account_id,CASE NEW.action WHEN 'consume' THEN 'consume' ELSE 'adjust' END,CASE NEW.action WHEN 'consume' THEN '店頭で1回利用' ELSE '店頭利用の取り消し' END,'staff',NEW.operator_staff_id,'store-pass:'||NEW.id,NEW.request_json,json_object('remaining',NEW.remaining_before),json_object('remaining',e.remaining,'version',e.version,'originalId',NEW.original_id),NEW.created_at FROM booking_entitlements e WHERE e.id=NEW.entitlement_id; END;

CREATE TRIGGER store_pass_operation_immutable BEFORE UPDATE OF id,line_account_id,store_id,friend_id_history,entitlement_id,action,original_id,actor_id,operator_staff_id,request_key,request_json,remaining_before,remaining_after,created_at ON booking_store_pass_operations WHEN NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id = g.tenant_id WHERE g.table_name = 'booking_store_pass_operations' AND t.data_purged_at IS NULL AND (t.plan_status = 'canceled' OR (t.plan_status = 'exempt' AND EXISTS (SELECT 1 FROM musubo_tenant_billing t_ended_contract WHERE t_ended_contract.tenant_id=t.id AND t_ended_contract.status='ended')) OR (t.plan_status='trialing' AND julianday(t.trial_ends_at)<julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now')))) AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract WHERE t_contract.tenant_id=t.id AND (t_contract.status IS NOT 'ended' OR t_contract.resumption_requested_at IS NOT NULL)) AND (julianday(t.purge_requested_at)<=julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now')) OR julianday(t.retention_anchor_at)<julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND OLD.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)) AND NEW.id IS OLD.id AND NEW.line_account_id IS OLD.line_account_id AND NEW.store_id IS OLD.store_id AND NEW.entitlement_id IS OLD.entitlement_id AND NEW.action IS OLD.action AND NEW.original_id IS OLD.original_id AND NEW.remaining_before IS OLD.remaining_before AND NEW.remaining_after IS OLD.remaining_after AND NEW.created_at IS OLD.created_at AND NEW.friend_id IS NULL AND NEW.friend_id_history='' AND NEW.actor_id='' AND NEW.operator_staff_id='' AND NEW.request_json='{}' AND NEW.request_key GLOB 'purged:*' AND length(NEW.request_key)=39 AND substr(NEW.request_key,8) NOT GLOB '*[^0-9a-f]*'),0) BEGIN SELECT RAISE(ABORT,'store_pass_history_immutable'); END;

CREATE TRIGGER store_pass_operation_detach BEFORE UPDATE OF friend_id ON booking_store_pass_operations WHEN NEW.friend_id IS NOT NULL BEGIN SELECT RAISE(ABORT,'store_pass_history_immutable'); END;

CREATE TRIGGER store_pass_operation_no_delete BEFORE DELETE ON booking_store_pass_operations BEGIN SELECT RAISE(ABORT,'store_pass_history_immutable'); END;

CREATE TRIGGER store_pass_booking_guard BEFORE INSERT ON booking_entitlement_uses WHEN EXISTS(SELECT 1 FROM booking_entitlements WHERE id=NEW.entitlement_id AND issuing_store_id IS NOT NULL) BEGIN SELECT RAISE(ABORT,'store_pass_unavailable'); END;

CREATE TRIGGER store_pass_event_guard BEFORE INSERT ON event_booking_entitlement_uses WHEN EXISTS(SELECT 1 FROM booking_entitlements WHERE id=NEW.entitlement_id AND issuing_store_id IS NOT NULL) BEGIN SELECT RAISE(ABORT,'store_pass_unavailable'); END;

CREATE TRIGGER store_pass_lifetime_insert BEFORE INSERT ON booking_entitlements WHEN EXISTS(SELECT 1 FROM booking_pass_plans WHERE id=NEW.plan_id AND (target_kind='store_checkout' OR line_sales_enabled=1)) AND (julianday(NEW.valid_from)>julianday(NEW.created_at) OR julianday(NEW.expires_at)>julianday(NEW.created_at)+180) BEGIN SELECT RAISE(ABORT,'pass_lifetime_exceeded'); END;

CREATE TRIGGER store_pass_lifetime_update BEFORE UPDATE OF expires_at ON booking_entitlements WHEN OLD.limited_validity=1 AND julianday(NEW.expires_at)>julianday(OLD.created_at)+180 BEGIN SELECT RAISE(ABORT,'pass_lifetime_exceeded'); END;
