-- お店の Shopify をつなぎ、LINE の中のショッピングで売る。商品・在庫・注文の中身・カードの情報は持たない。
CREATE TABLE shopping_connections (
 id TEXT PRIMARY KEY,
 organization_id TEXT NOT NULL REFERENCES tenants(id),
 account_id TEXT NOT NULL REFERENCES line_accounts(id),
 shop_domain TEXT NOT NULL,
 shop_name TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN('active','stopped')),
 access_token_encrypted TEXT,
 access_expires_at TEXT,
 refresh_token_encrypted TEXT,
 refresh_lease_until TEXT,
 taxes_included INTEGER NOT NULL DEFAULT 1 CHECK(taxes_included IN(0,1)),
 fee_line_id TEXT,
 -- お店が Shopify で承認した率（%）。請求は、今の設定ではなく、この率で計算する。
 fee_percent REAL CHECK(fee_percent IS NULL OR (fee_percent>0 AND fee_percent<100)),
 published INTEGER NOT NULL DEFAULT 0 CHECK(published IN(0,1)),
 collection_id TEXT,
 version INTEGER NOT NULL DEFAULT 1,
 created_by TEXT NOT NULL,
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
-- 1つのお店は1つの LINE アカウントだけ、1つの LINE アカウントは1つのお店だけ。
CREATE UNIQUE INDEX shopping_connections_live_account ON shopping_connections(account_id) WHERE status='active';
CREATE UNIQUE INDEX shopping_connections_live_shop ON shopping_connections(shop_domain) WHERE status='active';
CREATE INDEX shopping_connections_organization ON shopping_connections(organization_id);
CREATE TABLE shopping_connect_tickets (
 ticket_hash TEXT PRIMARY KEY,
 account_id TEXT NOT NULL REFERENCES line_accounts(id),
 staff_id TEXT NOT NULL,
 shop_domain TEXT,
 used_at TEXT,
 expires_at TEXT NOT NULL
);
CREATE INDEX shopping_connect_tickets_expiry ON shopping_connect_tickets(expires_at);
CREATE INDEX shopping_connect_tickets_account ON shopping_connect_tickets(account_id);
-- 友だち1人の、このお店での目印・カート・保存した住所（選んだ人だけ・暗号）。
CREATE TABLE shopping_customers (
 ref TEXT PRIMARY KEY,
 connection_id TEXT NOT NULL REFERENCES shopping_connections(id),
 friend_id TEXT NOT NULL REFERENCES friends(id) ON DELETE CASCADE,
 cart_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(cart_json)),
 cart_version INTEGER NOT NULL DEFAULT 0,
 delivery_encrypted TEXT,
 attempt TEXT,
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 UNIQUE(connection_id,friend_id)
);
CREATE INDEX shopping_customers_friend ON shopping_customers(friend_id);
CREATE TABLE shopping_orders (
 connection_id TEXT NOT NULL REFERENCES shopping_connections(id),
 order_id TEXT NOT NULL,
 customer_ref TEXT NOT NULL REFERENCES shopping_customers(ref) ON DELETE CASCADE,
 order_number TEXT NOT NULL,
 attempt TEXT NOT NULL,
 awaiting_payment INTEGER NOT NULL CHECK(awaiting_payment IN(0,1)),
 created_at TEXT NOT NULL,
 PRIMARY KEY(connection_id,order_id)
);
CREATE INDEX shopping_orders_customer ON shopping_orders(customer_ref,created_at);
-- Shopify からの合図。中身は残さず、送る時に Shopify から読み直す。
CREATE TABLE shopping_events (
 id TEXT PRIMARY KEY,
 connection_id TEXT NOT NULL,
 order_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN('confirmed','paid','shipped','cancelled','fee')),
 detail_id TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN('queued','done','skipped','failed')),
 attempts INTEGER NOT NULL DEFAULT 0,
 next_at TEXT NOT NULL,
 error_code TEXT,
 created_at TEXT NOT NULL,
 UNIQUE(connection_id,order_id,kind,detail_id),
 FOREIGN KEY(connection_id,order_id) REFERENCES shopping_orders(connection_id,order_id) ON DELETE CASCADE
);
CREATE INDEX shopping_events_due ON shopping_events(next_at) WHERE status='queued';
