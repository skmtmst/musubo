-- 代理店：専用の登録リンク・報酬の条件・紹介した契約先・報酬の明細・支払いの記録。
-- 既存の表は、申込に代理店の印を足すだけで、作り替えない。
-- 振込先の口座は保存しない。支払いは運営が銀行で行い、日付と金額だけを残す。
CREATE TABLE agencies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  contact_name TEXT NOT NULL,
  email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'stopped')),
  -- 登録リンクの後ろに付ける、ランダムな数字10けた。
  link_code TEXT NOT NULL UNIQUE CHECK (length(link_code) = 10 AND link_code NOT GLOB '*[^0-9]*'),
  -- 代理店の画面に入る人。1つのログインは1つの代理店だけ。
  staff_id TEXT UNIQUE REFERENCES staff_members(id) ON DELETE SET NULL,
  invite_token_hash TEXT UNIQUE,
  invite_expires_at TEXT,
  invite_accepted_at TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_agencies_email ON agencies(lower(email));

-- 報酬の条件。書き換えずに足していき、月ごとに「その月に効く、いちばん新しい行」を使う。
-- agency_id が NULL の行は標準。uses_standard=1 は「標準に戻す」。
CREATE TABLE agency_reward_terms (
  id TEXT PRIMARY KEY,
  agency_id TEXT REFERENCES agencies(id),
  uses_standard INTEGER NOT NULL DEFAULT 0 CHECK (uses_standard IN (0, 1)),
  rate_permille INTEGER CHECK (rate_permille BETWEEN 0 AND 1000),
  base TEXT NOT NULL DEFAULT 'basic' CHECK (base IN ('basic', 'all')),
  months INTEGER CHECK (months BETWEEN 1 AND 60),
  effective_month TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_by_name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  CHECK (uses_standard = 0 OR agency_id IS NOT NULL),
  CHECK (uses_standard = 1 OR rate_permille IS NOT NULL)
);
CREATE INDEX idx_agency_reward_terms_agency ON agency_reward_terms(agency_id, effective_month, created_at);

-- 運営が付け替えた記録。行が無い契約先は、申込の時の代理店のまま。agency_id が NULL は「代理店なし」。
CREATE TABLE tenant_agency_assignments (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  agency_id TEXT REFERENCES agencies(id),
  effective_month TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_tenant_agency_assignments_tenant ON tenant_agency_assignments(tenant_id, effective_month, created_at);

-- 請求1件ごとの報酬。返金は、返した額が増えるたびにマイナスの行を足す。足した行は変えない。
CREATE TABLE agency_reward_entries (
  id TEXT PRIMARY KEY,
  agency_id TEXT NOT NULL REFERENCES agencies(id),
  tenant_id TEXT NOT NULL,
  company_name TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('payment', 'refund')),
  -- 返金の時は、その時点の返金の合計（税込）。入金は 0。
  refunded_total_yen INTEGER NOT NULL DEFAULT 0 CHECK (refunded_total_yen >= 0),
  -- 報酬を数える月。締めた後に見つかった入金は、まだ締めていない月に入れる。
  month TEXT NOT NULL,
  paid_month TEXT NOT NULL,
  gross_yen INTEGER NOT NULL,
  base_yen INTEGER NOT NULL,
  rate_permille INTEGER NOT NULL,
  -- 年払いのうち一部の月だけを数えた時の、数えた月数。
  covered_months INTEGER,
  reward_yen INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (invoice_id, kind, refunded_total_yen)
);
CREATE INDEX idx_agency_reward_entries_agency ON agency_reward_entries(agency_id, month);
CREATE INDEX idx_agency_reward_entries_tenant ON agency_reward_entries(tenant_id);

-- 追加料金の契約の請求は合計だけなので、そのうち統括の料金がいくらかを、変わるたびに残す。
CREATE TABLE musubo_headquarters_charges (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  headquarters_yen INTEGER NOT NULL CHECK (headquarters_yen >= 0),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_musubo_headquarters_charges_tenant ON musubo_headquarters_charges(tenant_id, created_at);

CREATE TABLE agency_payouts (
  id TEXT PRIMARY KEY,
  agency_id TEXT NOT NULL REFERENCES agencies(id),
  month TEXT NOT NULL,
  amount_yen INTEGER NOT NULL CHECK (amount_yen > 0),
  paid_on TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  cancelled_at TEXT,
  cancelled_by TEXT,
  cancel_reason TEXT
);
CREATE UNIQUE INDEX idx_agency_payouts_active ON agency_payouts(agency_id, month) WHERE cancelled_at IS NULL;

ALTER TABLE registration_applications ADD COLUMN agency_id TEXT;
CREATE INDEX idx_registration_applications_agency ON registration_applications(agency_id) WHERE agency_id IS NOT NULL;
CREATE INDEX idx_registration_applications_tenant ON registration_applications(tenant_id) WHERE tenant_id IS NOT NULL;
