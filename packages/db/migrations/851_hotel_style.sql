-- migration-policy: table-rebuild
-- スタイルの種類にホテル（hotel）を足し、既存の行・索引・外部キーをそのまま保つ。

CREATE TABLE account_styles_new (
  line_account_id TEXT PRIMARY KEY REFERENCES line_accounts(id),
  style TEXT NOT NULL CHECK(style IN ('standard','ec','restaurant','salon','consult','lesson','hotel')),
  answers_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(answers_json)),
  cards_json TEXT CHECK(cards_json IS NULL OR json_valid(cards_json)),
  selected_at TEXT,
  settings_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(settings_json)),
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  updated_by TEXT,
  selection_mode TEXT NOT NULL DEFAULT 'configured' CHECK(selection_mode IN ('configured','later','manual')),
  metrics_json TEXT CHECK(metrics_json IS NULL OR json_valid(metrics_json)),
  first_selected_at TEXT,
  first_starter_at TEXT
);

INSERT INTO account_styles_new (
  line_account_id,
  style,
  answers_json,
  cards_json,
  selected_at,
  settings_json,
  version,
  updated_at,
  updated_by,
  selection_mode,
  metrics_json,
  first_selected_at,
  first_starter_at
)
SELECT
  line_account_id,
  style,
  answers_json,
  cards_json,
  selected_at,
  settings_json,
  version,
  updated_at,
  updated_by,
  selection_mode,
  metrics_json,
  first_selected_at,
  first_starter_at
FROM account_styles;

DROP TABLE account_styles;
ALTER TABLE account_styles_new RENAME TO account_styles;

CREATE TABLE style_starter_catalog_items_new (
  line_account_id TEXT NOT NULL REFERENCES line_accounts(id),
  template_id TEXT NOT NULL,
  template_version_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  set_id TEXT NOT NULL REFERENCES style_starter_sets(id),
  set_version INTEGER NOT NULL CHECK(set_version > 0),
  style TEXT NOT NULL CHECK(style IN ('standard','ec','restaurant','salon','consult','lesson','hotel')),
  kind TEXT NOT NULL CHECK(kind IN ('rich_menu','template','tag','auto_reply','coupon','form')),
  initiated_by TEXT NOT NULL REFERENCES staff_members(id),
  approved_by TEXT NOT NULL REFERENCES staff_members(id),
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','running','succeeded','blocked','failed')),
  distribution_run_id TEXT,
  error_code TEXT,
  lease_token TEXT,
  lease_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(line_account_id,template_id),
  FOREIGN KEY(template_id,tenant_id) REFERENCES hq_templates(id,tenant_id),
  FOREIGN KEY(template_version_id,template_id,tenant_id) REFERENCES hq_template_versions(id,template_id,tenant_id)
);

INSERT INTO style_starter_catalog_items_new (
  line_account_id,
  template_id,
  template_version_id,
  tenant_id,
  set_id,
  set_version,
  style,
  kind,
  initiated_by,
  approved_by,
  state,
  distribution_run_id,
  error_code,
  lease_token,
  lease_until,
  created_at,
  updated_at
)
SELECT
  line_account_id,
  template_id,
  template_version_id,
  tenant_id,
  set_id,
  set_version,
  style,
  kind,
  initiated_by,
  approved_by,
  state,
  distribution_run_id,
  error_code,
  lease_token,
  lease_until,
  created_at,
  updated_at
FROM style_starter_catalog_items;

DROP TABLE style_starter_catalog_items;
ALTER TABLE style_starter_catalog_items_new RENAME TO style_starter_catalog_items;

CREATE INDEX idx_starter_catalog_tenant_account ON style_starter_catalog_items(tenant_id,line_account_id);
