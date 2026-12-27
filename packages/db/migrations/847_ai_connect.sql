-- 外のAI（Claude・ChatGPT）をログインでつなぎ、画面に入れる内容を24時間だけ預かる。
-- 鍵でつなぐ接続（mcp_connections）は変えない。合言葉はハッシュだけを残す。
CREATE TABLE ai_connections (
 id TEXT PRIMARY KEY,
 organization_id TEXT NOT NULL REFERENCES tenants(id),
 account_id TEXT NOT NULL REFERENCES line_accounts(id),
 name TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN('active','stopped')),
 access_hash TEXT UNIQUE,
 access_expires_at TEXT,
 refresh_hash TEXT UNIQUE,
 previous_refresh_hash TEXT,
 refreshed_at TEXT,
 expires_at TEXT NOT NULL,
 created_by TEXT NOT NULL,
 stopped_by TEXT,
 last_used_at TEXT,
 version INTEGER NOT NULL DEFAULT 1,
 created_at TEXT NOT NULL
);
CREATE INDEX ai_connections_account ON ai_connections(account_id,created_at,id);
CREATE INDEX ai_connections_previous_refresh ON ai_connections(previous_refresh_hash) WHERE previous_refresh_hash IS NOT NULL;
CREATE TABLE ai_connect_codes (
 code_hash TEXT PRIMARY KEY,
 connection_id TEXT NOT NULL REFERENCES ai_connections(id),
 client_id TEXT NOT NULL,
 redirect_uri TEXT NOT NULL,
 code_challenge TEXT NOT NULL,
 used_at TEXT,
 expires_at TEXT NOT NULL
);
CREATE INDEX ai_connect_codes_expiry ON ai_connect_codes(expires_at);
CREATE TABLE ai_inputs (
 id_hash TEXT PRIMARY KEY,
 connection_id TEXT NOT NULL REFERENCES ai_connections(id),
 account_id TEXT NOT NULL REFERENCES line_accounts(id),
 screen TEXT NOT NULL,
 items_json TEXT NOT NULL CHECK(json_valid(items_json)),
 item_count INTEGER NOT NULL CHECK(item_count>0),
 saved_count INTEGER NOT NULL DEFAULT 0 CHECK(saved_count BETWEEN 0 AND item_count),
 claim_id TEXT,
 claim_until TEXT,
 log_id TEXT NOT NULL,
 created_at TEXT NOT NULL,
 expires_at TEXT NOT NULL
);
CREATE INDEX ai_inputs_expiry ON ai_inputs(expires_at);
CREATE TABLE ai_connect_logs (
 id TEXT PRIMARY KEY,
 connection_id TEXT NOT NULL REFERENCES ai_connections(id),
 kind TEXT NOT NULL CHECK(kind IN('call','read','input','manage')),
 result TEXT NOT NULL CHECK(result IN('ok','refused','error','rate_limited')),
 screen TEXT,
 field_count INTEGER,
 saved_at TEXT,
 summary TEXT NOT NULL,
 at TEXT NOT NULL
);
CREATE INDEX ai_connect_logs_connection ON ai_connect_logs(connection_id,at,id);
