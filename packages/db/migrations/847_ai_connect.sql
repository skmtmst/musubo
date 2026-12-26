-- 外のAI（Claude・ChatGPT）をログインでつなぎ、画面に入れる内容を短い間だけ預かる。
-- 鍵でつなぐ接続（mcp_connections）は変えない。合言葉はハッシュだけを残す。
CREATE TABLE ai_connect_clients (
 id TEXT PRIMARY KEY,name TEXT NOT NULL,redirect_uris_json TEXT NOT NULL CHECK(json_valid(redirect_uris_json)),created_at TEXT NOT NULL
);
CREATE TABLE ai_connections (
 id TEXT PRIMARY KEY,organization_id TEXT NOT NULL REFERENCES tenants(id),account_id TEXT NOT NULL REFERENCES line_accounts(id),
 client_id TEXT NOT NULL,name TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'active' CHECK(status IN('active','stopped')),
 access_hash TEXT UNIQUE,access_expires_at TEXT,refresh_hash TEXT UNIQUE,previous_refresh_hash TEXT,previous_refresh_until TEXT,
 expires_at TEXT NOT NULL,created_by TEXT NOT NULL,stopped_by TEXT,last_used_at TEXT,version INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL
);
CREATE INDEX ai_connections_account ON ai_connections(account_id,created_at,id);
CREATE TABLE ai_connect_requests (
 id TEXT PRIMARY KEY,client_id TEXT NOT NULL REFERENCES ai_connect_clients(id),redirect_uri TEXT NOT NULL,state TEXT,code_challenge TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN('pending','approved','denied','used')),
 code_hash TEXT UNIQUE,code_expires_at TEXT,connection_id TEXT REFERENCES ai_connections(id),expires_at TEXT NOT NULL,created_at TEXT NOT NULL
);
CREATE INDEX ai_connect_requests_expiry ON ai_connect_requests(expires_at);
CREATE TABLE ai_inputs (
 id_hash TEXT PRIMARY KEY,connection_id TEXT NOT NULL REFERENCES ai_connections(id),account_id TEXT NOT NULL REFERENCES line_accounts(id),
 screen TEXT NOT NULL,items_json TEXT NOT NULL CHECK(json_valid(items_json)),item_count INTEGER NOT NULL CHECK(item_count>0),
 saved_count INTEGER NOT NULL DEFAULT 0 CHECK(saved_count<=item_count),created_at TEXT NOT NULL,expires_at TEXT NOT NULL
);
CREATE INDEX ai_inputs_expiry ON ai_inputs(expires_at);
CREATE TABLE ai_connect_logs (
 id TEXT PRIMARY KEY,connection_id TEXT NOT NULL REFERENCES ai_connections(id),account_id TEXT NOT NULL REFERENCES line_accounts(id),
 kind TEXT NOT NULL CHECK(kind IN('call','read','input','manage')),result TEXT NOT NULL CHECK(result IN('ok','refused','error','rate_limited')),
 screen TEXT,field_count INTEGER,input_id_hash TEXT,saved_at TEXT,summary TEXT NOT NULL,at TEXT NOT NULL
);
CREATE INDEX ai_connect_logs_account ON ai_connect_logs(account_id,at,id);
CREATE INDEX ai_connect_logs_connection ON ai_connect_logs(connection_id,at,id);
CREATE INDEX ai_connect_logs_input ON ai_connect_logs(input_id_hash) WHERE input_id_hash IS NOT NULL;
