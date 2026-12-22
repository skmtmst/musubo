-- 追加媒体を契約先別に分離する。
-- migration-policy: table-rebuild
PRAGMA defer_foreign_keys = ON;
-- 旧IDと契約先別IDの対応は移行監査用に残す。所属は全参照表から復元する。
CREATE TABLE rt_media_tenant_migration_map (
  old_media_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  new_media_id TEXT NOT NULL UNIQUE,
  PRIMARY KEY(old_media_id,tenant_id)
);
INSERT INTO rt_media_tenant_migration_map(old_media_id,tenant_id,new_media_id)
SELECT media_id,tenant_id,CASE WHEN ROW_NUMBER() OVER(PARTITION BY media_id ORDER BY tenant_id)=1 THEN media_id ELSE lower(hex(randomblob(16))) END
FROM (
 SELECT DISTINCT r.media_id,COALESCE(o.tenant_id,'00000000-0000-4000-8000-000000000001') AS tenant_id
 FROM (
-- D1 の複合 SELECT の上限 5 に合わせて、4 項と 3 項に分ける。
SELECT * FROM (
SELECT media_id,store_id FROM rt_store_media_links WHERE media_id IS NOT NULL
UNION
SELECT media_id,store_id FROM rt_reservations WHERE media_id IS NOT NULL
UNION
SELECT media_id,store_id FROM rt_inbound_emails WHERE media_id IS NOT NULL
UNION
SELECT media_id,store_id FROM rt_email_digests WHERE media_id IS NOT NULL
)
UNION
SELECT * FROM (
SELECT media_id,store_id FROM rt_store_media_email_settings WHERE media_id IS NOT NULL
UNION
SELECT media_id,store_id FROM rt_held_reservation_emails WHERE media_id IS NOT NULL
UNION
SELECT media_id,store_id FROM rt_media_verifications WHERE media_id IS NOT NULL
)
 ) r JOIN rt_stores s ON s.id=r.store_id JOIN rt_organizations o ON o.id=s.organization_id
 JOIN rt_media m ON m.id=r.media_id WHERE substr(m.code,1,8)='gourmet_'
);
-- 所属不明の媒体は消さずに隔離する。アプリの標準媒体一覧からは参照しない。
CREATE TABLE rt_media_unattributed (
 id TEXT PRIMARY KEY,code TEXT NOT NULL,name TEXT NOT NULL,sender_addresses TEXT NOT NULL,
 parser_key TEXT NOT NULL,is_active INTEGER NOT NULL,accepts_reservations INTEGER NOT NULL,
 reason TEXT NOT NULL DEFAULT 'tenant_unresolved',archived_at TEXT NOT NULL DEFAULT(datetime('now'))
);
INSERT INTO rt_media_unattributed(id,code,name,sender_addresses,parser_key,is_active,accepts_reservations)
SELECT id,code,name,sender_addresses,parser_key,is_active,accepts_reservations FROM rt_media m
WHERE substr(code,1,8)='gourmet_' AND NOT EXISTS(SELECT 1 FROM rt_media_tenant_migration_map x WHERE x.old_media_id=m.id);
-- 店舗に結び付けられない追加媒体メールは、元の参照だけを隔離して保持する。
CREATE TABLE rt_media_unattributed_email_refs (
 inbound_email_id TEXT PRIMARY KEY,
 media_id TEXT NOT NULL,
 archived_at TEXT NOT NULL DEFAULT(datetime('now'))
);
INSERT INTO rt_media_unattributed_email_refs(inbound_email_id,media_id)
SELECT e.id,e.media_id FROM rt_inbound_emails e JOIN rt_media m ON m.id=e.media_id
WHERE e.store_id IS NULL AND substr(m.code,1,8)='gourmet_';
CREATE TABLE rt_media_new (
 id TEXT PRIMARY KEY,
 tenant_id TEXT REFERENCES tenants(id) CHECK(tenant_id IS NULL OR length(tenant_id)>0),
 code TEXT NOT NULL,
 name TEXT NOT NULL,
 sender_addresses TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(sender_addresses)),
 parser_key TEXT NOT NULL,
 is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
 accepts_reservations INTEGER NOT NULL DEFAULT 1 CHECK(accepts_reservations IN (0,1)),
 CHECK(substr(code,1,8)<>'gourmet_' OR tenant_id IS NOT NULL)
);
INSERT INTO rt_media_new(id,tenant_id,code,name,sender_addresses,parser_key,is_active,accepts_reservations)
SELECT id,NULL,code,name,sender_addresses,parser_key,is_active,accepts_reservations FROM rt_media WHERE substr(code,1,8)<>'gourmet_';
INSERT INTO rt_media_new(id,tenant_id,code,name,sender_addresses,parser_key,is_active,accepts_reservations)
SELECT x.new_media_id,x.tenant_id,m.code,m.name,m.sender_addresses,m.parser_key,m.is_active,m.accepts_reservations
FROM rt_media m JOIN rt_media_tenant_migration_map x ON x.old_media_id=m.id;
-- 参照するトリガーを再作成してから親表名を戻す（外部キーは無効にしない）。
DROP TRIGGER rt_closure_tasks_insert;
DROP TRIGGER rt_closure_tasks_update;
DROP TRIGGER rt_inventory_reservation_update;
DROP TRIGGER rt_reservations_rule_queue_update;
-- D1の外部キーを保ったまま、親表を落とす前に全参照を退避する。
CREATE TABLE migration_831_rt_store_media_links_backup AS SELECT * FROM rt_store_media_links;
DELETE FROM rt_store_media_links;
CREATE TABLE migration_831_rt_reservations_backup AS SELECT id,media_id FROM rt_reservations WHERE media_id IS NOT NULL;
UPDATE rt_reservations SET media_id=NULL WHERE media_id IS NOT NULL;
CREATE TABLE migration_831_rt_inbound_emails_backup AS SELECT id,media_id FROM rt_inbound_emails WHERE media_id IS NOT NULL;
UPDATE rt_inbound_emails SET media_id=NULL WHERE media_id IS NOT NULL;
CREATE TABLE migration_831_rt_email_digests_backup AS SELECT * FROM rt_email_digests;
DELETE FROM rt_email_digests;
CREATE TABLE migration_831_rt_store_media_email_settings_backup AS SELECT * FROM rt_store_media_email_settings;
DELETE FROM rt_store_media_email_settings;
CREATE TABLE migration_831_rt_held_reservation_emails_backup AS SELECT * FROM rt_held_reservation_emails;
DELETE FROM rt_held_reservation_emails;
CREATE TABLE migration_831_rt_media_verifications_backup AS SELECT * FROM rt_media_verifications;
DELETE FROM rt_media_verifications;
DROP TABLE rt_media;
ALTER TABLE rt_media_new RENAME TO rt_media;
INSERT INTO rt_store_media_links SELECT * FROM migration_831_rt_store_media_links_backup;
DROP TABLE migration_831_rt_store_media_links_backup;
UPDATE rt_reservations SET media_id=(SELECT media_id FROM migration_831_rt_reservations_backup WHERE id=rt_reservations.id) WHERE id IN (SELECT id FROM migration_831_rt_reservations_backup);
DROP TABLE migration_831_rt_reservations_backup;
UPDATE rt_inbound_emails SET media_id=(SELECT m.id FROM migration_831_rt_inbound_emails_backup b JOIN rt_media m ON m.id=b.media_id WHERE b.id=rt_inbound_emails.id) WHERE id IN (SELECT id FROM migration_831_rt_inbound_emails_backup);
DROP TABLE migration_831_rt_inbound_emails_backup;
INSERT INTO rt_email_digests SELECT * FROM migration_831_rt_email_digests_backup;
DROP TABLE migration_831_rt_email_digests_backup;
INSERT INTO rt_store_media_email_settings SELECT * FROM migration_831_rt_store_media_email_settings_backup;
DROP TABLE migration_831_rt_store_media_email_settings_backup;
INSERT INTO rt_held_reservation_emails SELECT * FROM migration_831_rt_held_reservation_emails_backup;
DROP TABLE migration_831_rt_held_reservation_emails_backup;
INSERT INTO rt_media_verifications SELECT * FROM migration_831_rt_media_verifications_backup;
DROP TABLE migration_831_rt_media_verifications_backup;
UPDATE rt_store_media_links SET media_id=(SELECT x.new_media_id FROM rt_media_tenant_migration_map x
 JOIN rt_stores s ON s.id=rt_store_media_links.store_id JOIN rt_organizations o ON o.id=s.organization_id
 WHERE x.old_media_id=rt_store_media_links.media_id AND x.tenant_id=COALESCE(o.tenant_id,'00000000-0000-4000-8000-000000000001'))
WHERE EXISTS(SELECT 1 FROM rt_media_tenant_migration_map x WHERE x.old_media_id=rt_store_media_links.media_id);
UPDATE rt_reservations SET media_id=(SELECT x.new_media_id FROM rt_media_tenant_migration_map x
 JOIN rt_stores s ON s.id=rt_reservations.store_id JOIN rt_organizations o ON o.id=s.organization_id
 WHERE x.old_media_id=rt_reservations.media_id AND x.tenant_id=COALESCE(o.tenant_id,'00000000-0000-4000-8000-000000000001'))
WHERE EXISTS(SELECT 1 FROM rt_media_tenant_migration_map x WHERE x.old_media_id=rt_reservations.media_id);
UPDATE rt_inbound_emails SET media_id=(SELECT x.new_media_id FROM rt_media_tenant_migration_map x
 JOIN rt_stores s ON s.id=rt_inbound_emails.store_id JOIN rt_organizations o ON o.id=s.organization_id
 WHERE x.old_media_id=rt_inbound_emails.media_id AND x.tenant_id=COALESCE(o.tenant_id,'00000000-0000-4000-8000-000000000001'))
WHERE EXISTS(SELECT 1 FROM rt_media_tenant_migration_map x WHERE x.old_media_id=rt_inbound_emails.media_id);
UPDATE rt_email_digests SET media_id=(SELECT x.new_media_id FROM rt_media_tenant_migration_map x
 JOIN rt_stores s ON s.id=rt_email_digests.store_id JOIN rt_organizations o ON o.id=s.organization_id
 WHERE x.old_media_id=rt_email_digests.media_id AND x.tenant_id=COALESCE(o.tenant_id,'00000000-0000-4000-8000-000000000001'))
WHERE EXISTS(SELECT 1 FROM rt_media_tenant_migration_map x WHERE x.old_media_id=rt_email_digests.media_id);
UPDATE rt_store_media_email_settings SET media_id=(SELECT x.new_media_id FROM rt_media_tenant_migration_map x
 JOIN rt_stores s ON s.id=rt_store_media_email_settings.store_id JOIN rt_organizations o ON o.id=s.organization_id
 WHERE x.old_media_id=rt_store_media_email_settings.media_id AND x.tenant_id=COALESCE(o.tenant_id,'00000000-0000-4000-8000-000000000001'))
WHERE EXISTS(SELECT 1 FROM rt_media_tenant_migration_map x WHERE x.old_media_id=rt_store_media_email_settings.media_id);
UPDATE rt_held_reservation_emails SET media_id=(SELECT x.new_media_id FROM rt_media_tenant_migration_map x
 JOIN rt_stores s ON s.id=rt_held_reservation_emails.store_id JOIN rt_organizations o ON o.id=s.organization_id
 WHERE x.old_media_id=rt_held_reservation_emails.media_id AND x.tenant_id=COALESCE(o.tenant_id,'00000000-0000-4000-8000-000000000001'))
WHERE EXISTS(SELECT 1 FROM rt_media_tenant_migration_map x WHERE x.old_media_id=rt_held_reservation_emails.media_id);
UPDATE rt_media_verifications SET media_id=(SELECT x.new_media_id FROM rt_media_tenant_migration_map x
 JOIN rt_stores s ON s.id=rt_media_verifications.store_id JOIN rt_organizations o ON o.id=s.organization_id
 WHERE x.old_media_id=rt_media_verifications.media_id AND x.tenant_id=COALESCE(o.tenant_id,'00000000-0000-4000-8000-000000000001'))
WHERE EXISTS(SELECT 1 FROM rt_media_tenant_migration_map x WHERE x.old_media_id=rt_media_verifications.media_id);
CREATE UNIQUE INDEX idx_rt_media_tenant_code ON rt_media(COALESCE(tenant_id,''),code);
CREATE INDEX idx_rt_media_tenant_parser ON rt_media(tenant_id,parser_key);
CREATE TRIGGER rt_closure_tasks_insert AFTER INSERT ON rt_closures WHEN NEW.archived_at IS NULL BEGIN INSERT INTO rt_closure_close_tasks(id,store_id,closure_id,closure_version,channel,kind,start_date,end_date,all_day,start_time,end_time,table_ids_json,starts_at,ends_at,status) SELECT lower(hex(randomblob(16))),NEW.store_id,NEW.id,NEW.version,m.code,NEW.kind,NEW.start_date,NEW.end_date,NEW.all_day,NEW.start_time,NEW.end_time,NEW.table_ids_json, json_extract(NEW.periods_json,'$[0].startsAt'),json_extract(NEW.periods_json,'$[#-1].endsAt'),'close' FROM rt_store_media_links l JOIN rt_media m ON m.id=l.media_id WHERE NEW.notify_media=1 AND l.store_id=NEW.store_id AND l.close_on_booking=1 AND m.accepts_reservations=1 AND (m.tenant_id IS NULL OR m.tenant_id=(SELECT COALESCE(o.tenant_id,'00000000-0000-4000-8000-000000000001') FROM rt_stores s JOIN rt_organizations o ON o.id=s.organization_id WHERE s.id=NEW.store_id)); INSERT INTO rt_inventory_rule_queue(store_id,cause) VALUES(NEW.store_id,'closure_saved') ON CONFLICT(store_id) DO UPDATE SET generation=generation+1,cause=excluded.cause,updated_at=datetime('now'); END;
CREATE TRIGGER rt_closure_tasks_update AFTER UPDATE ON rt_closures BEGIN UPDATE rt_closure_close_tasks SET status='reopen',generation=generation+1,updated_at=datetime('now') WHERE closure_id=NEW.id AND status<>'reopen'; INSERT INTO rt_closure_close_tasks(id,store_id,closure_id,closure_version,channel,kind,start_date,end_date,all_day,start_time,end_time,table_ids_json,starts_at,ends_at,status) SELECT lower(hex(randomblob(16))),NEW.store_id,NEW.id,NEW.version,m.code,NEW.kind,NEW.start_date,NEW.end_date,NEW.all_day,NEW.start_time,NEW.end_time,NEW.table_ids_json, json_extract(NEW.periods_json,'$[0].startsAt'),json_extract(NEW.periods_json,'$[#-1].endsAt'),'close' FROM rt_store_media_links l JOIN rt_media m ON m.id=l.media_id WHERE NEW.notify_media=1 AND NEW.archived_at IS NULL AND l.store_id=NEW.store_id AND l.close_on_booking=1 AND m.accepts_reservations=1 AND (m.tenant_id IS NULL OR m.tenant_id=(SELECT COALESCE(o.tenant_id,'00000000-0000-4000-8000-000000000001') FROM rt_stores s JOIN rt_organizations o ON o.id=s.organization_id WHERE s.id=NEW.store_id)); INSERT INTO rt_inventory_rule_queue(store_id,cause) VALUES(NEW.store_id,'closure_changed') ON CONFLICT(store_id) DO UPDATE SET generation=generation+1,cause=excluded.cause,updated_at=datetime('now'); END;
CREATE TRIGGER rt_inventory_reservation_update AFTER UPDATE ON rt_reservations BEGIN UPDATE rt_inventory_slots SET version=version+1, updated_at=datetime('now'), reserved_count=COALESCE((SELECT SUM(r.guest_count) FROM rt_reservations r WHERE r.store_id=rt_inventory_slots.store_id AND r.status NOT IN ('cancelled','no_show') AND r.departed_at IS NULL AND (r.status<>'pending' OR r.hold_expires_at IS NULL OR datetime(r.hold_expires_at)>datetime('now')) AND datetime(r.starts_at)<datetime(rt_inventory_slots.starts_at, '+' || rt_inventory_slots.slot_minutes || ' minutes') AND datetime(r.ends_at)>datetime(rt_inventory_slots.starts_at)),0) WHERE (store_id=OLD.store_id AND datetime(starts_at)<datetime(OLD.ends_at) AND datetime(starts_at, '+' || slot_minutes || ' minutes')>datetime(OLD.starts_at)) OR (store_id=NEW.store_id AND datetime(starts_at)<datetime(NEW.ends_at) AND datetime(starts_at, '+' || slot_minutes || ' minutes')>datetime(NEW.starts_at)); END;
CREATE TRIGGER rt_reservations_rule_queue_update AFTER UPDATE ON rt_reservations BEGIN INSERT INTO rt_inventory_rule_queue(store_id,cause) VALUES(NEW.store_id,'rt_reservations:update:'||NEW.id) ON CONFLICT(store_id) DO UPDATE SET generation=generation+1,cause=excluded.cause,updated_at=datetime('now'); END;
