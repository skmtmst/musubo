-- ホテル向け：プラン（menus）×部屋（staff）×日付（target_date）ごとの上書き料金。
-- 既存表の作り直しや列追加は一切行わない。
-- 行が存在しない日は基本料金（COALESCE(staff_menus.override_price, menus.base_price)）を使う。

CREATE TABLE booking_daily_rates (
  id                  TEXT PRIMARY KEY,
  line_account_id     TEXT NOT NULL REFERENCES line_accounts(id) ON DELETE CASCADE,
  menu_id             TEXT NOT NULL REFERENCES menus(id) ON DELETE CASCADE,
  staff_id            TEXT NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  target_date         TEXT NOT NULL CHECK (
                        target_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                        AND date(target_date) IS target_date
                      ),
  price               INTEGER NOT NULL CHECK (
                        typeof(price) = 'integer'
                        AND price >= 0
                        AND price <= 100000000
                      ),
  updated_by_staff_id TEXT REFERENCES staff_members(id) ON DELETE SET NULL,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now', '+9 hours')),
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now', '+9 hours')),
  UNIQUE (line_account_id, menu_id, staff_id, target_date)
);

CREATE INDEX idx_booking_daily_rates_account_menu_date
  ON booking_daily_rates(line_account_id, menu_id, target_date);

CREATE INDEX idx_booking_daily_rates_menu_id
  ON booking_daily_rates(menu_id);

CREATE INDEX idx_booking_daily_rates_staff_date
  ON booking_daily_rates(staff_id, target_date);

CREATE INDEX idx_booking_daily_rates_updated_by_staff_id
  ON booking_daily_rates(updated_by_staff_id);

-- 別アカウントのプランや部屋、無料／お問い合わせプラン、割当外の部屋が混ざるのをDB層でも防ぐ。
-- 仮の枠（おまかせ枠）の名前一覧はトリガーに持たず、account_settings('hotel_omakase_staff_id') に基づき保存口と見積口で除外する。
-- 退会や担当者削除（updated_by_staff_id の ON DELETE SET NULL）と衝突しないよう、所属列（line_account_id, menu_id, staff_id）の INSERT / UPDATE 時だけ検査する。
CREATE TRIGGER booking_daily_rates_scope_insert BEFORE INSERT ON booking_daily_rates WHEN NOT EXISTS ( SELECT 1 FROM menus m WHERE m.id = NEW.menu_id AND m.line_account_id = NEW.line_account_id AND m.deleted_at IS NULL AND m.price_mode = 'fixed' ) OR NOT EXISTS ( SELECT 1 FROM staff s INNER JOIN staff_menus sm ON sm.staff_id = s.id AND sm.menu_id = NEW.menu_id AND sm.is_offered = 1 WHERE s.id = NEW.staff_id AND s.line_account_id = NEW.line_account_id AND s.deleted_at IS NULL ) BEGIN SELECT RAISE(ABORT, 'daily_rate_scope_invalid'); END;

CREATE TRIGGER booking_daily_rates_scope_update BEFORE UPDATE OF line_account_id, menu_id, staff_id ON booking_daily_rates WHEN NOT EXISTS ( SELECT 1 FROM menus m WHERE m.id = NEW.menu_id AND m.line_account_id = NEW.line_account_id AND m.deleted_at IS NULL AND m.price_mode = 'fixed' ) OR NOT EXISTS ( SELECT 1 FROM staff s INNER JOIN staff_menus sm ON sm.staff_id = s.id AND sm.menu_id = NEW.menu_id AND sm.is_offered = 1 WHERE s.id = NEW.staff_id AND s.line_account_id = NEW.line_account_id AND s.deleted_at IS NULL ) BEGIN SELECT RAISE(ABORT, 'daily_rate_scope_invalid'); END;

-- プランごとの日別料金リビジョン（管理画面同士の同時編集競合検知と最終更新時刻の保持用）。
CREATE TABLE booking_rate_revisions (
  line_account_id     TEXT NOT NULL REFERENCES line_accounts(id) ON DELETE CASCADE,
  menu_id             TEXT NOT NULL REFERENCES menus(id) ON DELETE CASCADE,
  revision            INTEGER NOT NULL DEFAULT 1 CHECK (
                        typeof(revision) = 'integer'
                        AND revision > 0
                      ),
  updated_by_staff_id TEXT REFERENCES staff_members(id) ON DELETE SET NULL,
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now', '+9 hours')),
  PRIMARY KEY (line_account_id, menu_id)
);

CREATE INDEX idx_booking_rate_revisions_menu_id
  ON booking_rate_revisions(menu_id);

CREATE INDEX idx_booking_rate_revisions_updated_by_staff_id
  ON booking_rate_revisions(updated_by_staff_id);

CREATE TRIGGER booking_rate_revisions_scope_insert BEFORE INSERT ON booking_rate_revisions WHEN NOT EXISTS ( SELECT 1 FROM menus m WHERE m.id = NEW.menu_id AND m.line_account_id = NEW.line_account_id ) BEGIN SELECT RAISE(ABORT, 'daily_rate_revision_scope_invalid'); END;

CREATE TRIGGER booking_rate_revisions_scope_update BEFORE UPDATE OF line_account_id, menu_id ON booking_rate_revisions WHEN NOT EXISTS ( SELECT 1 FROM menus m WHERE m.id = NEW.menu_id AND m.line_account_id = NEW.line_account_id ) BEGIN SELECT RAISE(ABORT, 'daily_rate_revision_scope_invalid'); END;
