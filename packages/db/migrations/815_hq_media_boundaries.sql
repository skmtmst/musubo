-- 統括原本の容量と、これから店へ配る素材の読み取り制限。
-- 既存の media・版・店の容量・配布コピーの値は更新しない。
CREATE TABLE hq_media_storage_quotas (tenant_id TEXT PRIMARY KEY REFERENCES tenants(id), limit_bytes INTEGER NOT NULL DEFAULT 10737418240 CHECK(limit_bytes >= 0));
CREATE TABLE hq_media_storage_reservations (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), r2_key TEXT NOT NULL UNIQUE, size_bytes INTEGER NOT NULL CHECK(size_bytes > 0), expires_at TEXT NOT NULL, last_error TEXT);
CREATE INDEX idx_hq_media_reservation_expiry ON hq_media_storage_reservations(tenant_id, expires_at);
CREATE TABLE hq_media_readonly_copies (media_id TEXT PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE);
CREATE TABLE hq_media_publications (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), media_id TEXT NOT NULL REFERENCES media(id), r2_key TEXT NOT NULL UNIQUE, source_key TEXT NOT NULL, size_bytes INTEGER NOT NULL CHECK(size_bytes > 0), created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));

CREATE VIEW hq_media_storage_usage AS SELECT t.id AS tenant_id, COALESCE(q.limit_bytes,10737418240) AS limit_bytes,
 COALESCE((SELECT SUM(m.size_bytes) FROM hq_media h JOIN media m ON m.id=h.media_id WHERE h.tenant_id=t.id),0)
 + COALESCE((SELECT SUM(v.size_bytes) FROM hq_media h JOIN media m ON m.id=h.media_id JOIN media_versions v ON v.media_id=m.id WHERE h.tenant_id=t.id AND v.r2_key<>m.r2_key),0)
 + COALESCE((SELECT SUM(p.size_bytes) FROM hq_media_publications p WHERE p.tenant_id=t.id),0) AS usage_bytes,
 COALESCE((SELECT SUM(r.size_bytes) FROM hq_media_storage_reservations r WHERE r.tenant_id=t.id AND (instr(r.r2_key,'private/hq-media/'||r.tenant_id||'/')=1 OR instr(r.r2_key,'hq-media-published/')=1) AND (julianday(r.expires_at)>julianday('now') OR r.last_error='PURGE_DEFERRED')),0) AS reserved_bytes
 FROM tenants t LEFT JOIN hq_media_storage_quotas q ON q.tenant_id=t.id;

-- 予約は単一の INSERT 内で検査するので、同時要求で同じ残量を二重使用しない。
CREATE TRIGGER hq_media_reservation_capacity BEFORE INSERT ON hq_media_storage_reservations WHEN NEW.last_error IS NULL AND NOT EXISTS(SELECT 1 FROM hq_media_storage_usage q WHERE q.tenant_id=NEW.tenant_id AND q.usage_bytes+q.reserved_bytes+NEW.size_bytes<=q.limit_bytes) BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_QUOTA_EXCEEDED'); END;
CREATE TRIGGER hq_media_reservation_check BEFORE INSERT ON hq_media_storage_reservations WHEN NEW.last_error='RESERVATION_CHECK' BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_RESERVATION_EXPIRED'); END;
CREATE TRIGGER hq_media_owner_insert BEFORE INSERT ON hq_media WHEN NOT EXISTS(SELECT 1 FROM media WHERE id=NEW.media_id AND line_account_id IS NULL) BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_OWNER_INVALID'); END;
CREATE TRIGGER hq_media_owner_update BEFORE UPDATE OF media_id,tenant_id ON hq_media BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_OWNER_IMMUTABLE'); END;
CREATE TRIGGER hq_media_account_immutable BEFORE UPDATE OF line_account_id ON media WHEN NEW.line_account_id IS NOT NULL AND EXISTS(SELECT 1 FROM hq_media WHERE media_id=OLD.id) BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_OWNER_INVALID'); END;
-- 原本の登録と予約消費は同じトランザクション。期限切れ予約は再利用できない。
CREATE TRIGGER hq_media_commit_capacity BEFORE INSERT ON hq_media WHEN NOT EXISTS(SELECT 1 FROM hq_media WHERE media_id=NEW.media_id) AND EXISTS(SELECT 1 FROM hq_media_storage_usage q JOIN media m ON m.id=NEW.media_id WHERE q.tenant_id=NEW.tenant_id AND q.usage_bytes+q.reserved_bytes+m.size_bytes-COALESCE((SELECT r.size_bytes FROM hq_media_storage_reservations r WHERE r.tenant_id=NEW.tenant_id AND r.r2_key=m.r2_key AND julianday(r.expires_at)>julianday('now')),0)>q.limit_bytes) BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_QUOTA_EXCEEDED'); END;
CREATE TRIGGER hq_media_consume_reservation AFTER INSERT ON hq_media BEGIN DELETE FROM hq_media_storage_reservations WHERE tenant_id=NEW.tenant_id AND r2_key=(SELECT r2_key FROM media WHERE id=NEW.media_id); END;
-- 既存の配布記録を遡って変更しない。今後追加する配布記録だけを保護する。
CREATE TRIGGER hq_media_new_copy_readonly AFTER INSERT ON hq_media_deliveries BEGIN INSERT OR IGNORE INTO hq_media_readonly_copies(media_id) VALUES(NEW.media_id); END;
CREATE TRIGGER hq_media_copy_update BEFORE UPDATE OF id,line_account_id,kind,filename,mime_type,size_bytes,width,height,duration_ms,r2_key,public_url,uploaded_by,created_at ON media WHEN EXISTS(SELECT 1 FROM hq_media_readonly_copies WHERE media_id=OLD.id) BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_COPY_READ_ONLY'); END;
CREATE TRIGGER hq_media_copy_delete BEFORE DELETE ON media WHEN EXISTS(SELECT 1 FROM hq_media_readonly_copies WHERE media_id=OLD.id) BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_COPY_READ_ONLY'); END;
CREATE TRIGGER hq_media_copy_version_insert BEFORE INSERT ON media_versions WHEN EXISTS(SELECT 1 FROM hq_media_readonly_copies WHERE media_id=NEW.media_id) BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_COPY_READ_ONLY'); END;
CREATE TRIGGER hq_media_copy_version_update BEFORE UPDATE ON media_versions WHEN EXISTS(SELECT 1 FROM hq_media_readonly_copies WHERE media_id=OLD.media_id) BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_COPY_READ_ONLY'); END;
CREATE TRIGGER hq_media_copy_version_delete BEFORE DELETE ON media_versions WHEN EXISTS(SELECT 1 FROM hq_media_readonly_copies WHERE media_id=OLD.media_id) BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_COPY_READ_ONLY'); END;
CREATE TRIGGER hq_media_publication_capacity BEFORE INSERT ON hq_media_publications WHEN EXISTS(SELECT 1 FROM hq_media_storage_usage q WHERE q.tenant_id=NEW.tenant_id AND q.usage_bytes+q.reserved_bytes+NEW.size_bytes-COALESCE((SELECT r.size_bytes FROM hq_media_storage_reservations r WHERE r.tenant_id=NEW.tenant_id AND r.r2_key=NEW.r2_key AND julianday(r.expires_at)>julianday('now')),0)>q.limit_bytes) BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_QUOTA_EXCEEDED'); END;

-- ゴミ箱は印だけ。期限切れでも完全削除は別の承認済みPRまで実行しない。
CREATE TABLE hq_media_trash (hq_media_id TEXT PRIMARY KEY REFERENCES hq_media(id) ON DELETE CASCADE, tenant_id TEXT NOT NULL REFERENCES tenants(id), deleted_at TEXT NOT NULL, reason TEXT NOT NULL CHECK(reason IN ('manual','banner')));
CREATE INDEX idx_hq_media_trash_age ON hq_media_trash(deleted_at);
CREATE UNIQUE INDEX idx_hq_media_publication_original ON hq_media_publications(media_id);
ALTER TABLE hq_media_publications ADD COLUMN state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','withdrawn'));
-- 新たに全参照元から外されたバナーだけをゴミ箱へ入れる。既存行への遡及処理はしない。
CREATE TRIGGER hq_media_banner_trash AFTER UPDATE OF deleted_at ON banner_images WHEN NEW.deleted_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM banner_images WHERE media_id=NEW.media_id AND deleted_at IS NULL) BEGIN INSERT OR IGNORE INTO hq_media_trash(hq_media_id,tenant_id,deleted_at,reason) SELECT id,tenant_id,NEW.deleted_at,'banner' FROM hq_media WHERE media_id=NEW.media_id; END;
CREATE TRIGGER hq_media_banner_restored AFTER UPDATE OF deleted_at ON banner_images WHEN NEW.deleted_at IS NULL AND OLD.deleted_at IS NOT NULL BEGIN DELETE FROM hq_media_trash WHERE hq_media_id IN (SELECT id FROM hq_media WHERE media_id=NEW.media_id); END;
CREATE TRIGGER hq_media_banner_reused AFTER INSERT ON banner_images WHEN NEW.deleted_at IS NULL BEGIN DELETE FROM hq_media_trash WHERE hq_media_id IN (SELECT id FROM hq_media WHERE media_id=NEW.media_id); END;
