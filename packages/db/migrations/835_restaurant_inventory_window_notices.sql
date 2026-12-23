-- 在庫を変更せず、営業時間から導いた短い時間帯にも作業を記録する。
CREATE TABLE rt_inventory_window_tasks (
 id TEXT PRIMARY KEY, store_id TEXT NOT NULL REFERENCES rt_stores(id) ON DELETE CASCADE,
 window_key TEXT NOT NULL, starts_at TEXT NOT NULL, ends_at TEXT NOT NULL,
 channel TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('close','done','reopen','withdrawn')),
 reason TEXT NOT NULL CHECK(reason IN ('full','limited')), remaining_seats INTEGER NOT NULL,
 generation INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT(datetime('now')), updated_at TEXT NOT NULL DEFAULT(datetime('now')),
 CHECK(julianday(ends_at)>julianday(starts_at)), UNIQUE(store_id,channel,window_key)
);
CREATE INDEX rt_inventory_window_store_status ON rt_inventory_window_tasks(store_id,status,starts_at);
CREATE TABLE rt_inventory_window_outbox (
 id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES rt_inventory_window_tasks(id) ON DELETE CASCADE,
 generation INTEGER NOT NULL, membership_id TEXT NOT NULL REFERENCES rt_memberships(id) ON DELETE CASCADE,
 retry_key TEXT NOT NULL UNIQUE, sent_at TEXT, lease_until TEXT, lease_token TEXT,
 failure_reason TEXT, last_attempt_at TEXT, expired_at TEXT, attempts INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL DEFAULT(datetime('now')),
 UNIQUE(task_id,generation,membership_id)
);
CREATE INDEX rt_inventory_window_pending ON rt_inventory_window_outbox(sent_at,lease_until);
CREATE INDEX rt_inventory_window_delivery_state ON rt_inventory_window_outbox(expired_at,sent_at,last_attempt_at);
CREATE INDEX rt_inventory_window_ends ON rt_inventory_window_tasks(ends_at);
