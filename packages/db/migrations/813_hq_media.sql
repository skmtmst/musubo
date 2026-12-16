-- 統括の登録メディア（T01・Pen 1216-t01-hq-media v05）。
-- 店の media 表は変えない。実体は media の行（line_account_id は空）をそのまま使い、
-- 統括ごとの置き場・フォルダ・店へ配った記録だけをここに持つ。

CREATE TABLE hq_media_folders (
  id            TEXT PRIMARY KEY,
  tenant_id     TEXT NOT NULL,
  name          TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  color         TEXT,
  display_order INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX idx_hq_media_folder_name ON hq_media_folders(tenant_id, name);

CREATE TABLE hq_media (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL,
  media_id    TEXT NOT NULL UNIQUE REFERENCES media(id) ON DELETE CASCADE,
  folder_id   TEXT REFERENCES hq_media_folders(id) ON DELETE SET NULL,
  source      TEXT NOT NULL CHECK (source IN ('upload', 'banner')),
  archived_at TEXT,
  created_by  TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_hq_media_tenant ON hq_media(tenant_id, archived_at, created_at DESC);
CREATE INDEX idx_hq_media_folder ON hq_media(tenant_id, folder_id);

-- フォルダは同じ統括のものだけ。
CREATE TRIGGER hq_media_folder_scope_insert BEFORE INSERT ON hq_media WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM hq_media_folders WHERE id = NEW.folder_id AND tenant_id = NEW.tenant_id) BEGIN SELECT RAISE(ABORT, 'HQ_MEDIA_FOLDER_SCOPE_INVALID'); END;
CREATE TRIGGER hq_media_folder_scope_update BEFORE UPDATE OF folder_id, tenant_id ON hq_media WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM hq_media_folders WHERE id = NEW.folder_id AND tenant_id = NEW.tenant_id) BEGIN SELECT RAISE(ABORT, 'HQ_MEDIA_FOLDER_SCOPE_INVALID'); END;

-- 店へ配った記録。同じ店へ二度配っても増えない。配った先の media は店のもの。
CREATE TABLE hq_media_deliveries (
  hq_media_id     TEXT NOT NULL REFERENCES hq_media(id) ON DELETE CASCADE,
  line_account_id TEXT NOT NULL REFERENCES line_accounts(id) ON DELETE CASCADE,
  media_id        TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
  delivered_by    TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (hq_media_id, line_account_id)
);

-- バナー生成の画像は「バナー生成」フォルダに入る（今ある画像も、これから作る画像も）。
INSERT OR IGNORE INTO hq_media_folders (id, tenant_id, name, color, display_order)
SELECT DISTINCT 'hqmf-banner-' || tenant_id, tenant_id, 'バナー生成', '#f97316', 0 FROM banner_images WHERE deleted_at IS NULL;

INSERT OR IGNORE INTO hq_media (id, tenant_id, media_id, folder_id, source, created_by, created_at)
SELECT 'hqm-' || b.media_id, b.tenant_id, b.media_id, 'hqmf-banner-' || b.tenant_id, 'banner', b.created_by, b.created_at
  FROM banner_images b WHERE b.deleted_at IS NULL;

INSERT OR IGNORE INTO hq_media_deliveries (hq_media_id, line_account_id, media_id, delivered_by, created_at)
SELECT 'hqm-' || b.media_id, d.line_account_id, d.media_id, d.delivered_by, d.created_at
  FROM banner_image_deliveries d JOIN banner_images b ON b.id = d.banner_image_id
 WHERE b.deleted_at IS NULL;

CREATE TRIGGER hq_media_banner_image_insert AFTER INSERT ON banner_images BEGIN INSERT OR IGNORE INTO hq_media_folders (id, tenant_id, name, color, display_order) VALUES ('hqmf-banner-' || NEW.tenant_id, NEW.tenant_id, 'バナー生成', '#f97316', 0); INSERT OR IGNORE INTO hq_media (id, tenant_id, media_id, folder_id, source, created_by, created_at) VALUES ('hqm-' || NEW.media_id, NEW.tenant_id, NEW.media_id, (SELECT id FROM hq_media_folders WHERE tenant_id = NEW.tenant_id AND name = 'バナー生成'), 'banner', NEW.created_by, NEW.created_at); END;

CREATE TRIGGER hq_media_banner_image_removed AFTER UPDATE OF deleted_at ON banner_images WHEN NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL BEGIN UPDATE hq_media SET archived_at = COALESCE(archived_at, NEW.deleted_at) WHERE media_id = NEW.media_id AND source = 'banner'; END;

CREATE TRIGGER hq_media_banner_delivery_insert AFTER INSERT ON banner_image_deliveries BEGIN INSERT OR IGNORE INTO hq_media_deliveries (hq_media_id, line_account_id, media_id, delivered_by, created_at) SELECT h.id, NEW.line_account_id, NEW.media_id, NEW.delivered_by, NEW.created_at FROM banner_images b JOIN hq_media h ON h.media_id = b.media_id WHERE b.id = NEW.banner_image_id; END;
