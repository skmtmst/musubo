-- LINE の中のデリバリーの準備。足すだけで、今ある表の中身は変えない。
-- 単品の分類。お酒はデリバリーに出せない。
ALTER TABLE rt_menu_items ADD COLUMN category TEXT;

-- お店が契約している Uber Direct の鍵。解除すると鍵を消し、つないだことがある印だけを残す。
CREATE TABLE line_delivery_connections (
 account_id TEXT PRIMARY KEY REFERENCES line_accounts(id),
 store_id TEXT NOT NULL REFERENCES rt_stores(id),
 credentials_encrypted TEXT,
 customer_id_tail TEXT,
 test_mode INTEGER NOT NULL DEFAULT 0 CHECK(test_mode IN(0,1)),
 -- つないだ後に、鍵が使えなくなった。
 broken INTEGER NOT NULL DEFAULT 0 CHECK(broken IN(0,1)),
 connected_at TEXT NOT NULL,
 updated_at TEXT NOT NULL
);

CREATE TABLE line_delivery_settings (
 account_id TEXT PRIMARY KEY REFERENCES line_accounts(id),
 store_id TEXT NOT NULL REFERENCES rt_stores(id),
 accepting INTEGER NOT NULL DEFAULT 0 CHECK(accepting IN(0,1)),
 auto_accept INTEGER NOT NULL DEFAULT 0 CHECK(auto_accept IN(0,1)),
 hours_mode TEXT NOT NULL DEFAULT 'business' CHECK(hours_mode IN('business','custom')),
 opens_at TEXT NOT NULL DEFAULT '11:00',
 closes_at TEXT NOT NULL DEFAULT '21:00',
 prep_minutes INTEGER NOT NULL DEFAULT 20 CHECK(prep_minutes BETWEEN 5 AND 120),
 cost_limit INTEGER NOT NULL DEFAULT 900 CHECK(cost_limit BETWEEN 300 AND 10000),
 fee_mode TEXT NOT NULL DEFAULT 'fixed' CHECK(fee_mode IN('included','customer','fixed','free_over')),
 fee INTEGER NOT NULL DEFAULT 500 CHECK(fee BETWEEN 0 AND 10000),
 free_over INTEGER NOT NULL DEFAULT 0 CHECK(free_over BETWEEN 0 AND 1000000),
 keep_percent INTEGER NOT NULL DEFAULT 80 CHECK(keep_percent BETWEEN 50 AND 100),
 -- 混雑中・お休み中。intake_until を過ぎると、受け付け中として扱う。
 intake_status TEXT NOT NULL DEFAULT 'open' CHECK(intake_status IN('open','busy','paused')),
 intake_minutes INTEGER NOT NULL DEFAULT 0 CHECK(intake_minutes BETWEEN 0 AND 60),
 intake_until TEXT,
 version INTEGER NOT NULL DEFAULT 0,
 updated_at TEXT NOT NULL
);

-- 名前・写真・説明・分類・店の値段はメニュー管理が持つ。ここは LINE の値段と、出すかだけ。
CREATE TABLE line_delivery_menus (
 menu_id TEXT PRIMARY KEY REFERENCES rt_menu_items(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES line_accounts(id),
 line_price INTEGER NOT NULL CHECK(line_price BETWEEN 0 AND 1000000),
 shown INTEGER NOT NULL DEFAULT 0 CHECK(shown IN(0,1)),
 -- 売り切れにした日（日本の日付）。翌日になると自動で戻る。
 sold_out_on TEXT,
 options_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(options_json))
);
CREATE INDEX line_delivery_menus_account ON line_delivery_menus(account_id);
