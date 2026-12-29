-- 代理店報酬：名前の付いた報酬の条件を何個でも作り、代理店ごとに1つ選ぶ。紹介の数で割合を上げられる。
-- 足すだけで、前の agency_reward_terms は消さない（読まなくなる）。
CREATE TABLE agency_reward_patterns (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  -- 代理店を追加する時に、最初から選ばれる1つ。
  standard INTEGER NOT NULL DEFAULT 0 CHECK (standard IN (0, 1)),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  -- 消しても、過去の計算のために行は残す。
  deleted_at TEXT
);
CREATE UNIQUE INDEX idx_agency_reward_patterns_name ON agency_reward_patterns(name) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX idx_agency_reward_patterns_standard ON agency_reward_patterns(standard) WHERE standard = 1 AND deleted_at IS NULL;

-- 中身。書き換えずに足していき、月ごとに「その月に効く、いちばん新しい行」を使う。
CREATE TABLE agency_reward_pattern_terms (
  id TEXT PRIMARY KEY,
  pattern_id TEXT NOT NULL REFERENCES agency_reward_patterns(id),
  rate_permille INTEGER NOT NULL CHECK (rate_permille BETWEEN 0 AND 1000),
  base TEXT NOT NULL CHECK (base IN ('basic', 'all')),
  months INTEGER CHECK (months BETWEEN 1 AND 60),
  -- 紹介の数で上げる段。[{"from":5,"ratePermille":250}]。少ない順。無い時は []。
  tiers_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tiers_json)),
  effective_month TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_by_name TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_agency_reward_pattern_terms_pattern ON agency_reward_pattern_terms(pattern_id, effective_month, created_at);

-- 代理店が、どの月からどの代理店報酬か。これも足していく。
CREATE TABLE agency_reward_choices (
  id TEXT PRIMARY KEY,
  agency_id TEXT NOT NULL REFERENCES agencies(id),
  pattern_id TEXT NOT NULL REFERENCES agency_reward_patterns(id),
  effective_month TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_by_name TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_agency_reward_choices_agency ON agency_reward_choices(agency_id, effective_month, created_at);

-- 毎月1日0時（日本時間）の、契約中の紹介先の数。その月の割合を決める。
CREATE TABLE agency_active_counts (
  agency_id TEXT NOT NULL REFERENCES agencies(id),
  month TEXT NOT NULL,
  active INTEGER NOT NULL CHECK (active >= 0),
  created_at TEXT NOT NULL,
  PRIMARY KEY (agency_id, month)
);

-- 利用を再開すると、追加料金の契約は新しい番号になる。前の番号を残し、前の請求を基本料金と取り違えない。
CREATE TABLE musubo_past_options_subscriptions (
  subscription_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- いまの標準は「基本」へ、代理店ごとの条件はその代理店の名前の代理店報酬へ移す。
INSERT INTO agency_reward_patterns (id, name, standard, created_by, created_at)
SELECT 'standard', '基本', 1, MIN(created_by), MIN(created_at) FROM agency_reward_terms WHERE agency_id IS NULL HAVING COUNT(*) > 0;
INSERT INTO agency_reward_patterns (id, name, standard, created_by, created_at)
SELECT 'agency-' || a.id,
  CASE WHEN a.name = '基本' OR (SELECT COUNT(*) FROM agencies b WHERE b.name = a.name) > 1 THEN a.name || '（' || a.link_code || '）' ELSE a.name END,
  0, a.created_by, a.created_at
FROM agencies a WHERE EXISTS (SELECT 1 FROM agency_reward_terms t WHERE t.agency_id = a.id AND t.uses_standard = 0);

INSERT INTO agency_reward_pattern_terms (id, pattern_id, rate_permille, base, months, effective_month, reason, created_by, created_by_name, created_at)
SELECT id, CASE WHEN agency_id IS NULL THEN 'standard' ELSE 'agency-' || agency_id END, rate_permille, base, months, effective_month, reason, created_by, created_by_name, created_at
FROM agency_reward_terms WHERE uses_standard = 0 ORDER BY created_at, rowid;

INSERT INTO agency_reward_choices (id, agency_id, pattern_id, effective_month, reason, created_by, created_by_name, created_at)
SELECT 'first-' || a.id, a.id, 'standard', '0000-01', '前の標準の条件から移した', a.created_by, 'システム', a.created_at
FROM agencies a WHERE EXISTS (SELECT 1 FROM agency_reward_patterns WHERE id = 'standard');
INSERT INTO agency_reward_choices (id, agency_id, pattern_id, effective_month, reason, created_by, created_by_name, created_at)
SELECT t.id, t.agency_id, CASE WHEN t.uses_standard = 1 THEN 'standard' ELSE 'agency-' || t.agency_id END, t.effective_month, t.reason, t.created_by, t.created_by_name, t.created_at
FROM agency_reward_terms t WHERE t.agency_id IS NOT NULL AND (t.uses_standard = 0 OR EXISTS (SELECT 1 FROM agency_reward_patterns WHERE id = 'standard'))
ORDER BY t.created_at, t.rowid;
