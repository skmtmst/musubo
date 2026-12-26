-- musubo が発行した請求の控え。通常の会社情報・請求一覧とは分離する。
-- 会社が消えても控えの期間を独立して扱うため、tenant_id に外部キーを付けない。
CREATE TABLE IF NOT EXISTS billing_invoice_archives (
  invoice_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  company_name TEXT,
  contact_name TEXT,
  address TEXT,
  invoiced_at TEXT NOT NULL,
  paid_at TEXT,
  currency TEXT NOT NULL,
  amount_due INTEGER NOT NULL,
  amount_paid INTEGER NOT NULL,
  amount_refunded INTEGER NOT NULL DEFAULT 0,
  line_items_json TEXT CHECK(line_items_json IS NULL OR json_valid(line_items_json)),
  retain_until TEXT NOT NULL,
  source_event_created INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_billing_invoice_archives_tenant ON billing_invoice_archives(tenant_id);
CREATE INDEX IF NOT EXISTS idx_billing_invoice_archives_expiry ON billing_invoice_archives(retain_until);
