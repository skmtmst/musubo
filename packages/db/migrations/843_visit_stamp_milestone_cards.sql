-- 発行済みの決まりを固定し、特典の使用権と押印の配分を別々に記録する。
ALTER TABLE visit_stamp_cards ADD COLUMN reward_rule TEXT NOT NULL DEFAULT 'balance' CHECK(reward_rule IN('balance','milestone'));
ALTER TABLE visit_stamp_cards ADD COLUMN series_id TEXT REFERENCES visit_stamp_cards(id) CHECK(series_id IS NULL OR series_id<>id);
ALTER TABLE visit_stamp_cards ADD COLUMN is_current INTEGER NOT NULL DEFAULT 1 CHECK(is_current IN(0,1));
CREATE UNIQUE INDEX IF NOT EXISTS visit_stamp_current_edition ON visit_stamp_cards(COALESCE(series_id,id)) WHERE is_current=1;
CREATE INDEX IF NOT EXISTS visit_stamp_editions ON visit_stamp_cards(series_id,version);

CREATE TABLE IF NOT EXISTS visit_stamp_holder_aliases (
 program_id TEXT NOT NULL REFERENCES visit_stamp_cards(id), tenant_id TEXT NOT NULL REFERENCES tenants(id),
 alias_kind TEXT NOT NULL CHECK(alias_kind IN('friend','user')), alias_id TEXT NOT NULL, holder_key TEXT NOT NULL,
 PRIMARY KEY(program_id,alias_kind,alias_id)
);
CREATE INDEX IF NOT EXISTS visit_stamp_holder_alias_lookup ON visit_stamp_holder_aliases(program_id,holder_key);
CREATE INDEX IF NOT EXISTS visit_stamp_holder_alias_tenant ON visit_stamp_holder_aliases(tenant_id);

CREATE TABLE IF NOT EXISTS visit_stamp_series_members (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), series_id TEXT NOT NULL REFERENCES visit_stamp_cards(id),
 program_id TEXT NOT NULL REFERENCES visit_stamp_cards(id), holder_key TEXT NOT NULL,
 stage INTEGER NOT NULL DEFAULT 0 CHECK(stage>=0),
 friend_id TEXT REFERENCES friends(id) ON DELETE SET NULL, current_card_id TEXT NOT NULL REFERENCES visit_stamp_cards(id),
 current_issue_id TEXT REFERENCES visit_stamp_issued_cards(id), revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0),
 program_revision INTEGER NOT NULL DEFAULT 0 CHECK(program_revision>=0),
 receipt_initialized INTEGER NOT NULL DEFAULT 0 CHECK(receipt_initialized IN(0,1)),
 completed_goals INTEGER NOT NULL DEFAULT 0 CHECK(completed_goals>=0), legacy_closed_at TEXT,
 legacy_goal_baseline INTEGER, legacy_transfer_balance INTEGER NOT NULL DEFAULT 0,
 legacy_adjustment_delta INTEGER NOT NULL DEFAULT 0,
 erased_friend_ids_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(erased_friend_ids_json)),
 erased_visit_proof INTEGER NOT NULL DEFAULT 0 CHECK(erased_visit_proof IN(0,1)),
 created_at TEXT NOT NULL DEFAULT(datetime('now')), updated_at TEXT NOT NULL DEFAULT(datetime('now')),
 UNIQUE(series_id,holder_key), UNIQUE(series_id,friend_id)
);
CREATE INDEX IF NOT EXISTS visit_stamp_program_members ON visit_stamp_series_members(program_id,holder_key,stage DESC);
CREATE INDEX IF NOT EXISTS visit_stamp_member_friend ON visit_stamp_series_members(friend_id);

CREATE TABLE IF NOT EXISTS visit_stamp_issued_cards (
 id TEXT PRIMARY KEY, member_id TEXT NOT NULL REFERENCES visit_stamp_series_members(id), card_id TEXT NOT NULL REFERENCES visit_stamp_cards(id),
 ordinal INTEGER NOT NULL CHECK(ordinal>0), slot_count INTEGER NOT NULL CHECK(slot_count BETWEEN 1 AND 10000),
 progress INTEGER NOT NULL DEFAULT 0 CHECK(progress>=0 AND progress<=slot_count),
 status TEXT NOT NULL DEFAULT 'open' CHECK(status IN('open','full','closed','expired','revoked')),
 issued_at TEXT NOT NULL, first_awarded_at TEXT, last_awarded_at TEXT, full_at TEXT, goal_finalized_at TEXT,
 closed_at TEXT, expires_at TEXT, predecessor_id TEXT REFERENCES visit_stamp_issued_cards(id),
 revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0), UNIQUE(member_id,ordinal)
);
CREATE UNIQUE INDEX IF NOT EXISTS visit_stamp_one_open_issue ON visit_stamp_issued_cards(member_id) WHERE status IN('open','full');
CREATE UNIQUE INDEX IF NOT EXISTS visit_stamp_one_successor ON visit_stamp_issued_cards(predecessor_id) WHERE predecessor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS visit_stamp_issue_expiry ON visit_stamp_issued_cards(expires_at,status);

CREATE TABLE IF NOT EXISTS visit_stamp_award_operations (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), program_id TEXT NOT NULL REFERENCES visit_stamp_cards(id),
 holder_key TEXT NOT NULL, operation_key TEXT NOT NULL, payload_hash TEXT NOT NULL,
 payload_json TEXT NOT NULL CHECK(json_valid(payload_json)), source_entry_id TEXT REFERENCES visit_stamp_entries(id),
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN('pending','completed','cancelled')),
 total_delta INTEGER NOT NULL, applied_delta INTEGER NOT NULL DEFAULT 0,
 allocation_plan_json TEXT CHECK(allocation_plan_json IS NULL OR json_valid(allocation_plan_json)),
 original_operation_id TEXT REFERENCES visit_stamp_award_operations(id),
 legacy_transfer_operation_id TEXT REFERENCES visit_stamp_award_operations(id),
 parent_operation_id TEXT REFERENCES visit_stamp_award_operations(id),
 legacy_source_member_id TEXT REFERENCES visit_stamp_series_members(id),
 legacy_refund_entry_id TEXT UNIQUE REFERENCES visit_stamp_entries(id),
 created_at TEXT NOT NULL DEFAULT(datetime('now')), completed_at TEXT,
 UNIQUE(program_id,holder_key,operation_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS visit_stamp_one_operation_source ON visit_stamp_award_operations(source_entry_id) WHERE source_entry_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS visit_stamp_one_pending_operation ON visit_stamp_award_operations(program_id,holder_key) WHERE status='pending' AND parent_operation_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS visit_stamp_one_operation_correction ON visit_stamp_award_operations(original_operation_id) WHERE original_operation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS visit_stamp_operation_tenant ON visit_stamp_award_operations(tenant_id);

CREATE TABLE IF NOT EXISTS visit_stamp_issue_allocations (
 id TEXT PRIMARY KEY, operation_id TEXT NOT NULL REFERENCES visit_stamp_award_operations(id),
 issued_card_id TEXT REFERENCES visit_stamp_issued_cards(id), legacy_member_id TEXT REFERENCES visit_stamp_series_members(id), entry_id TEXT REFERENCES visit_stamp_entries(id),
 delta INTEGER NOT NULL, source_delta INTEGER, unavailable_reason TEXT CHECK(unavailable_reason IN('source_card_expired','source_card_revoked')),
 kind TEXT NOT NULL CHECK(kind IN('award','receipt','reverse','restore','legacy_transfer')),
 part_no INTEGER NOT NULL CHECK(part_no>=0), original_allocation_id TEXT REFERENCES visit_stamp_issue_allocations(id),
 legacy_extra_operation_id TEXT REFERENCES visit_stamp_award_operations(id),
 occurred_at TEXT NOT NULL, CHECK(source_delta IS NULL OR delta BETWEEN 0 AND source_delta OR delta BETWEEN source_delta AND 0), CHECK((issued_card_id IS NOT NULL AND legacy_member_id IS NULL) OR (issued_card_id IS NULL AND legacy_member_id IS NOT NULL)), UNIQUE(operation_id,part_no)
);
CREATE INDEX IF NOT EXISTS visit_stamp_reverse_allocation ON visit_stamp_issue_allocations(original_allocation_id,delta) WHERE kind='reverse';
CREATE INDEX IF NOT EXISTS visit_stamp_issue_allocation_history ON visit_stamp_issue_allocations(issued_card_id,occurred_at);
CREATE INDEX IF NOT EXISTS visit_stamp_entry_allocations ON visit_stamp_issue_allocations(entry_id);
CREATE INDEX IF NOT EXISTS visit_stamp_allocation_source ON visit_stamp_issue_allocations(original_allocation_id,kind);

ALTER TABLE visit_stamp_redemptions ADD COLUMN issued_card_id TEXT REFERENCES visit_stamp_issued_cards(id);
CREATE UNIQUE INDEX IF NOT EXISTS visit_stamp_one_reward_per_slot ON visit_stamp_redemptions(issued_card_id,stamps) WHERE issued_card_id IS NOT NULL AND status IN('offered','used');
CREATE INDEX IF NOT EXISTS visit_stamp_issue_rewards ON visit_stamp_redemptions(issued_card_id,status);
CREATE INDEX IF NOT EXISTS visit_stamp_legacy_allocations ON visit_stamp_issue_allocations(legacy_member_id);
CREATE INDEX IF NOT EXISTS visit_stamp_transfer_adjustments ON visit_stamp_award_operations(legacy_transfer_operation_id) WHERE legacy_transfer_operation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS visit_stamp_operation_children ON visit_stamp_award_operations(parent_operation_id) WHERE parent_operation_id IS NOT NULL;
