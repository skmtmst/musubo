-- 統括原本の容量と、これから店へ配る素材の読み取り制限。
-- 既存の media・版・店の容量・配布コピーの値は更新しない。
CREATE TABLE hq_media_storage_quotas (tenant_id TEXT PRIMARY KEY REFERENCES tenants(id), limit_bytes INTEGER NOT NULL DEFAULT 10737418240 CHECK(limit_bytes >= 0));
CREATE TABLE hq_media_storage_reservations (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), r2_key TEXT NOT NULL UNIQUE, size_bytes INTEGER NOT NULL CHECK(size_bytes > 0), expires_at TEXT NOT NULL);
CREATE INDEX idx_hq_media_reservation_expiry ON hq_media_storage_reservations(tenant_id, expires_at);
CREATE TABLE hq_media_readonly_copies (media_id TEXT PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE);
CREATE TABLE hq_media_publications (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), media_id TEXT NOT NULL REFERENCES media(id), r2_key TEXT NOT NULL UNIQUE, source_key TEXT NOT NULL, size_bytes INTEGER NOT NULL CHECK(size_bytes > 0), created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));

CREATE VIEW hq_media_storage_usage AS SELECT t.id AS tenant_id, COALESCE(q.limit_bytes,10737418240) AS limit_bytes,
 COALESCE((SELECT SUM(m.size_bytes) FROM hq_media h JOIN media m ON m.id=h.media_id WHERE h.tenant_id=t.id),0)
 + COALESCE((SELECT SUM(v.size_bytes) FROM hq_media h JOIN media m ON m.id=h.media_id JOIN media_versions v ON v.media_id=m.id WHERE h.tenant_id=t.id AND v.r2_key<>m.r2_key),0)
 + COALESCE((SELECT SUM(p.size_bytes) FROM hq_media_publications p WHERE p.tenant_id=t.id),0) AS usage_bytes,
 COALESCE((SELECT SUM(r.size_bytes) FROM hq_media_storage_reservations r WHERE r.tenant_id=t.id AND julianday(r.expires_at)>julianday('now')),0) AS reserved_bytes
 FROM tenants t LEFT JOIN hq_media_storage_quotas q ON q.tenant_id=t.id;

-- 予約は単一の INSERT 内で検査するので、同時要求で同じ残量を二重使用しない。
CREATE TRIGGER hq_media_reservation_capacity BEFORE INSERT ON hq_media_storage_reservations WHEN NOT EXISTS(SELECT 1 FROM hq_media_storage_usage q WHERE q.tenant_id=NEW.tenant_id AND q.usage_bytes+q.reserved_bytes+NEW.size_bytes<=q.limit_bytes) BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_QUOTA_EXCEEDED'); END;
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

-- ゴミ箱・再開可能な完全削除。原本や店の既存行には印を付けない。
CREATE TABLE hq_media_trash (hq_media_id TEXT PRIMARY KEY REFERENCES hq_media(id) ON DELETE CASCADE, tenant_id TEXT NOT NULL REFERENCES tenants(id), deleted_at TEXT NOT NULL, reason TEXT NOT NULL CHECK(reason IN ('manual','banner')));
CREATE INDEX idx_hq_media_trash_age ON hq_media_trash(deleted_at);
CREATE TABLE hq_media_cleanup_jobs (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), media_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('media','publication','version')), subject_id TEXT NOT NULL, keys_json TEXT NOT NULL CHECK(json_valid(keys_json)), state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','deleting','done','canceled')), destructive_started INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0, lease_token TEXT, lease_expires_at TEXT, next_attempt_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), last_error TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), UNIQUE(kind,subject_id));
CREATE INDEX idx_hq_media_cleanup_due ON hq_media_cleanup_jobs(state,next_attempt_at);
CREATE UNIQUE INDEX idx_hq_media_publication_original ON hq_media_publications(media_id);
ALTER TABLE hq_media_publications ADD COLUMN state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','deleting'));
ALTER TABLE hq_media_storage_reservations ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE hq_media_storage_reservations ADD COLUMN next_attempt_at TEXT NOT NULL DEFAULT '1970-01-01T00:00:00Z';
ALTER TABLE hq_media_storage_reservations ADD COLUMN last_error TEXT;
-- 共有している全プロジェクトで削除された時点を保持開始とする。
INSERT INTO hq_media_trash(hq_media_id,tenant_id,deleted_at,reason) SELECT h.id,h.tenant_id,MAX(b.deleted_at),'banner' FROM hq_media h JOIN banner_images b ON b.media_id=h.media_id WHERE h.source='banner' AND NOT EXISTS(SELECT 1 FROM banner_images alive WHERE alive.media_id=h.media_id AND alive.deleted_at IS NULL) GROUP BY h.id,h.tenant_id;
CREATE TRIGGER hq_media_banner_trash AFTER UPDATE OF deleted_at ON banner_images WHEN NEW.deleted_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM banner_images WHERE media_id=NEW.media_id AND deleted_at IS NULL) BEGIN INSERT OR IGNORE INTO hq_media_trash(hq_media_id,tenant_id,deleted_at,reason) SELECT id,tenant_id,NEW.deleted_at,'banner' FROM hq_media WHERE media_id=NEW.media_id; END;
-- 削除工程が始まった原本は、公開・配布・新しいプロジェクトで再利用しない。
CREATE TRIGGER hq_media_banner_deleting BEFORE INSERT ON banner_images WHEN EXISTS(SELECT 1 FROM hq_media_cleanup_jobs WHERE media_id=NEW.media_id AND kind='media' AND state='deleting') BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_DELETING'); END;
CREATE TRIGGER hq_media_publication_deleting BEFORE INSERT ON hq_media_publications WHEN EXISTS(SELECT 1 FROM hq_media_cleanup_jobs WHERE media_id=NEW.media_id AND kind='media' AND state='deleting') BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_DELETING'); END;
CREATE TRIGGER hq_media_delivery_deleting BEFORE INSERT ON hq_media_deliveries WHEN EXISTS(SELECT 1 FROM hq_media_cleanup_jobs j JOIN hq_media h ON h.media_id=j.media_id WHERE h.id=NEW.hq_media_id AND j.kind='media' AND j.state='deleting') BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_DELETING'); END;
CREATE TRIGGER hq_media_version_deleting BEFORE INSERT ON media_versions WHEN EXISTS(SELECT 1 FROM hq_media_cleanup_jobs WHERE media_id=NEW.media_id AND kind='media' AND state='deleting') BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_DELETING'); END;
CREATE TRIGGER hq_media_banner_restore_deleting BEFORE UPDATE OF deleted_at ON banner_images WHEN NEW.deleted_at IS NULL AND EXISTS(SELECT 1 FROM hq_media_cleanup_jobs WHERE media_id=NEW.media_id AND kind='media' AND state='deleting') BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_DELETING'); END;
CREATE TRIGGER hq_media_banner_restored AFTER UPDATE OF deleted_at ON banner_images WHEN NEW.deleted_at IS NULL AND OLD.deleted_at IS NOT NULL BEGIN DELETE FROM hq_media_trash WHERE hq_media_id IN (SELECT id FROM hq_media WHERE media_id=NEW.media_id); UPDATE hq_media_cleanup_jobs SET state='canceled' WHERE media_id=NEW.media_id AND kind='media' AND state='pending'; END;
CREATE TRIGGER hq_media_banner_reused AFTER INSERT ON banner_images WHEN NEW.deleted_at IS NULL BEGIN DELETE FROM hq_media_trash WHERE hq_media_id IN (SELECT id FROM hq_media WHERE media_id=NEW.media_id); UPDATE hq_media_cleanup_jobs SET state='canceled' WHERE media_id=NEW.media_id AND kind='media' AND state='pending'; END;
