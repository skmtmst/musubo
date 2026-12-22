import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');
const migration = readFileSync(join(root, 'migrations/831_restaurant_media_tenant.sql'), 'utf8');
const tenantA = '00000000-0000-4000-8000-000000000001';
const tenantB = '00000000-0000-4000-8000-000000000099';
function beforeMigration() {
  const db = new Database(':memory:');
  db.exec(readFileSync(join(root, 'schema.sql'), 'utf8'));
  const names = readdirSync(join(root, 'migrations')).filter(n => n.endsWith('.sql') && Number(n.split('_')[0]) < 831)
    .sort((a, b) => Number(a.split('_')[0]) - Number(b.split('_')[0]) || a.localeCompare(b));
  for (const name of names) {
    for (const sql of readFileSync(join(root, 'migrations', name), 'utf8').split(/;\s*(?:\r?\n|$)/).map(s => s.trim()).filter(Boolean)) {
      try { db.exec(sql); } catch (error) {
        if (!/already exists|duplicate column name/i.test(String(error))) throw new Error(`${name}: ${String(error)}`);
      }
    }
  }
  db.pragma('foreign_keys=ON');
  db.prepare('INSERT INTO tenants(id,name) VALUES(?,?)').run(tenantB, '契約先B');
  for (const [id, tenant] of [['a', tenantA], ['b', tenantB]]) {
    db.prepare('INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES(?,?,?,?,?,?)').run(id, id, id, '', '', tenant);
    db.prepare('INSERT INTO rt_organizations(id,account_id,tenant_id,name) VALUES(?,?,?,?)').run(id, id, tenant, id);
    db.prepare('INSERT INTO rt_stores(id,organization_id,name,code) VALUES(?,?,?,?)').run(id, id, id, id);
  }
  return db;
}
describe('追加媒体の契約先移行', () => {
  it('D1 上限に合わせた分割前後で契約先・隔離件数・対応表と全参照が一致する', () => {
    const referenceTables = ['rt_store_media_links', 'rt_reservations', 'rt_inbound_emails', 'rt_email_digests',
      'rt_store_media_email_settings', 'rt_held_reservation_emails', 'rt_media_verifications'];
    // 修正前の7項を独立に復元し、手元のSQLiteで同じデータを移行する。
    const originalSource = referenceTables.map(table => `SELECT media_id,store_id FROM ${table} WHERE media_id IS NOT NULL`).join('\nUNION\n');
    const sourceStart = migration.indexOf(' FROM (\n') + ' FROM (\n'.length;
    const sourceEnd = migration.indexOf(' ) r JOIN rt_stores', sourceStart);
    expect(sourceStart).toBeGreaterThan(' FROM (\n'.length);
    expect(sourceEnd).toBeGreaterThan(sourceStart);
    const originalMigration = migration.slice(0, sourceStart) + originalSource + '\n' + migration.slice(sourceEnd);
    expect(originalMigration).not.toBe(migration);
    const run = (sql: string) => {
      const db = beforeMigration();
      try {
        for (const id of ['shared', 'reservation', 'email', 'digest', 'settings', 'held', 'verification', 'orphan']) {
          db.prepare('INSERT INTO rt_media(id,code,name,parser_key) VALUES(?,?,?,?)').run(id, `gourmet_${id}`, id, `gourmet_${id}`);
        }
        db.exec(`INSERT INTO rt_store_media_links(store_id,media_id) VALUES('a','shared'),('b','shared');
          INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,media_id) VALUES
          ('res-b','b','phone','試験',2,'2030-01-01T10:00:00Z','2030-01-01T11:00:00Z','reservation'),
          ('overlap','a','phone','試験',2,'2030-01-01T10:00:00Z','2030-01-01T11:00:00Z','shared');
          INSERT INTO rt_inbound_emails(id,message_id,store_id,media_id,status) VALUES
          ('mail-a','message-a','a','email','stored'),('mail-b','message-b','b',NULL,'stored'),
          ('orphan-mail','orphan-message',NULL,'orphan','quarantined');
          INSERT INTO rt_email_digests(id,store_id,media_id,target_date,reported_count,inbound_email_id)
          VALUES('digest-b','b','digest','2030-01-01',1,'mail-b');
          INSERT INTO rt_store_media_email_settings(store_id,media_id,updated_by) VALUES('b','settings','actor');
          INSERT INTO rt_sync_events(id,store_id,provider,external_event_id,payload_json,status)
          VALUES('sync-a','a','manual','sync-a','{}','received');
          INSERT INTO rt_held_reservation_emails(inbound_email_id,store_id,media_id,sync_event_id,state,expires_at)
          VALUES('mail-a','a','held','sync-a','held','2030-01-01');
          INSERT INTO rt_media_verifications(id,store_id,media_id,method,status,pin)
          VALUES('verify-b','b','verification','pin','waiting','1234');`);
        // ランダムIDの偶然の差だけを取り除く。移行の両版へ同じ生成順を与える。
        let sequence = 0;
        db.function('randomblob', (length: number) => Buffer.alloc(length, ++sequence));
        db.transaction(() => db.exec(sql))();
        expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
        expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
        const media = db.prepare('SELECT id,code,tenant_id FROM rt_media ORDER BY code,tenant_id').all();
        const map = db.prepare('SELECT * FROM rt_media_tenant_migration_map ORDER BY old_media_id,tenant_id').all();
        const isolated = db.prepare('SELECT id,code,reason FROM rt_media_unattributed ORDER BY id').all();
        const isolatedRefs = db.prepare('SELECT inbound_email_id,media_id FROM rt_media_unattributed_email_refs ORDER BY inbound_email_id').all();
        const references = referenceTables.map(table => db.prepare(`SELECT store_id,media_id FROM ${table} ORDER BY store_id,media_id`).all());
        expect(map).toHaveLength(8);
        expect(isolated).toEqual([{ id: 'orphan', code: 'gourmet_orphan', reason: 'tenant_unresolved' }]);
        expect(isolatedRefs).toEqual([{ inbound_email_id: 'orphan-mail', media_id: 'orphan' }]);
        return { media, map, isolated, isolatedRefs, references };
      } finally { db.close(); }
    };
    expect(run(migration)).toEqual(run(originalMigration));
  }, 30000);
  it('本線の全migrationから順に適用し、複数契約先の全参照と標準媒体を保存・所属不明を隔離する', () => {
    const db = beforeMigration();
    try {
      db.exec(`INSERT INTO rt_media(id,code,name,parser_key,is_active,accepts_reservations) VALUES
        ('shared','gourmet_shared','旧共有','gourmet_shared',0,0),
        ('orphan','gourmet_orphan','所属不明','gourmet_orphan',0,0),
        ('history','gourmet_history','履歴のみ','gourmet_history',0,0);`);
      for (const store of ['a', 'b']) {
        db.prepare('INSERT INTO rt_store_media_links(store_id,media_id,page_url,version) VALUES(?,?,?,7)').run(store, 'shared', `https://example.test/${store}`);
        db.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,media_id) VALUES(?,?,'phone','試験',2,'2030-01-01T10:00:00Z','2030-01-01T11:00:00Z',?)").run(store, store, 'shared');
        db.prepare("INSERT INTO rt_inbound_emails(id,message_id,store_id,media_id,status) VALUES(?,?,?,?,'stored')").run(store, store, store, 'shared');
        db.prepare("INSERT INTO rt_sync_events(id,store_id,provider,external_event_id,payload_json,status) VALUES(?,?,'manual',?,'{}','received')").run(store, store, store);
        db.prepare("INSERT INTO rt_email_digests(id,store_id,media_id,target_date,reported_count,inbound_email_id) VALUES(?,?,'shared','2030-01-01',1,?)").run(store, store, store);
        db.prepare("INSERT INTO rt_store_media_email_settings(store_id,media_id,updated_by) VALUES(?,'shared','actor')").run(store);
        db.prepare("INSERT INTO rt_held_reservation_emails(inbound_email_id,store_id,media_id,sync_event_id,state,expires_at) VALUES(?,?,'shared',?,'held','2030-01-01')").run(store, store, store);
        db.prepare("INSERT INTO rt_media_verifications(id,store_id,media_id,method,status,pin) VALUES(?,?,'shared','pin','waiting','1234')").run(store, store);
      }
      db.exec("INSERT INTO rt_store_media_email_settings(store_id,media_id,updated_by) VALUES('b','history','actor')");
      const standardBefore = db.prepare("SELECT * FROM rt_media WHERE code NOT LIKE 'gourmet_%' ORDER BY id").all();
      db.transaction(() => db.exec(migration))();
      expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(db.prepare("SELECT tenant_id FROM rt_media WHERE code='gourmet_shared' ORDER BY tenant_id").all()).toEqual([{ tenant_id: tenantA }, { tenant_id: tenantB }]);
      for (const table of ['rt_store_media_links', 'rt_reservations', 'rt_inbound_emails', 'rt_email_digests', 'rt_store_media_email_settings', 'rt_held_reservation_emails', 'rt_media_verifications']) {
        const rows = db.prepare(`SELECT r.store_id,m.tenant_id FROM ${table} r JOIN rt_media m ON m.id=r.media_id WHERE m.code='gourmet_shared' ORDER BY r.store_id`).all();
        expect(rows, table).toEqual([{ store_id: 'a', tenant_id: tenantA }, { store_id: 'b', tenant_id: tenantB }]);
      }
      expect(db.prepare("SELECT tenant_id FROM rt_media WHERE code='gourmet_history'").get()).toEqual({ tenant_id: tenantB });
      expect(db.prepare('SELECT id FROM rt_media_unattributed').all()).toEqual([{ id: 'orphan' }]);
      expect(db.prepare("SELECT id FROM rt_media WHERE code='gourmet_orphan'").all()).toEqual([]);
      expect(db.prepare("SELECT * FROM rt_media WHERE tenant_id IS NULL ORDER BY id").all()).toEqual(standardBefore.map(row => ({ ...row as object, tenant_id: null })));
      expect(db.prepare('SELECT version,page_url FROM rt_store_media_links ORDER BY store_id').all()).toEqual([{ version: 7, page_url: 'https://example.test/a' }, { version: 7, page_url: 'https://example.test/b' }]);
      expect(() => db.exec("INSERT INTO rt_media(id,code,name,parser_key) VALUES('duplicate','hotpepper','重複','another')")).toThrow(/UNIQUE/);
      expect(() => db.exec("INSERT INTO rt_media(id,code,name,parser_key) VALUES('bad','gourmet_bad','不明','bad')")).toThrow(/CHECK/);
      expect(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='trigger' AND name IN ('rt_closure_tasks_insert','rt_closure_tasks_update')").get()).toEqual({ n: 2 });
    } finally { db.close(); }
  }, 30000);
  it('店舗がない受信メールの追加媒体参照を隔離し、標準媒体参照は維持する', () => {
    const db = beforeMigration();
    try {
      db.exec(`INSERT INTO rt_media(id,code,name,parser_key,is_active,accepts_reservations) VALUES
        ('lost','gourmet_lost','所属不明','gourmet_lost',0,0),
        ('linked','gourmet_linked','店舗でも利用','gourmet_linked',0,0);
        INSERT INTO rt_store_media_links(store_id,media_id) VALUES('a','linked');
        INSERT INTO rt_inbound_emails(id,message_id,store_id,media_id,status,r2_key) VALUES
        ('lost-mail','lost-message',NULL,'lost','quarantined','original-lost'),
        ('linked-mail','linked-message',NULL,'linked','quarantined','original-linked');
        INSERT INTO rt_inbound_emails(id,message_id,store_id,media_id,status)
        SELECT 'standard-mail','standard-message',NULL,id,'stored' FROM rt_media WHERE code='hotpepper';`);
      db.transaction(() => db.exec(migration))();
      expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(db.prepare("SELECT id,media_id,r2_key FROM rt_inbound_emails WHERE id IN ('lost-mail','linked-mail') ORDER BY id").all())
        .toEqual([{ id: 'linked-mail', media_id: null, r2_key: 'original-linked' }, { id: 'lost-mail', media_id: null, r2_key: 'original-lost' }]);
      expect(db.prepare('SELECT inbound_email_id,media_id FROM rt_media_unattributed_email_refs ORDER BY inbound_email_id').all())
        .toEqual([{ inbound_email_id: 'linked-mail', media_id: 'linked' }, { inbound_email_id: 'lost-mail', media_id: 'lost' }]);
      expect(db.prepare('SELECT id FROM rt_media_unattributed').all()).toEqual([{ id: 'lost' }]);
      expect(db.prepare("SELECT m.code FROM rt_inbound_emails e JOIN rt_media m ON m.id=e.media_id WHERE e.id='standard-mail'").get()).toEqual({ code: 'hotpepper' });
    } finally { db.close(); }
  }, 30000);
  it('移行中は在庫の数と版と再計算キューを変えず、在庫更新トリガーの定義と動作を保つ', () => {
    const db = beforeMigration();
    try {
      db.exec(`INSERT INTO rt_media(id,code,name,parser_key,is_active,accepts_reservations)
        VALUES('custom','gourmet_custom','追加媒体','gourmet_custom',0,0);
        INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,media_id,status)
        SELECT 'standard-res','a','phone','試験',2,'2030-01-01T10:00:00Z','2030-01-01T11:00:00Z',id,'confirmed' FROM rt_media WHERE code='hotpepper';
        INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,media_id,status)
        VALUES('custom-res','b','phone','試験',3,'2030-01-01T10:00:00Z','2030-01-01T11:00:00Z','custom','confirmed');
        INSERT INTO rt_inventory_slots(id,store_id,starts_at,total_capacity,reserved_count,version,updated_at)
        VALUES('slot-a','a','2030-01-01T10:00:00Z',10,2,7,'2020-01-01'),('slot-b','b','2030-01-01T10:00:00Z',10,3,11,'2020-01-01');
        DELETE FROM rt_inventory_rule_queue;
        INSERT INTO rt_inventory_rule_queue(store_id,cause,generation) VALUES('a','preserve',5);`);
      const slots = () => db.prepare('SELECT * FROM rt_inventory_slots ORDER BY id').all();
      const queue = () => db.prepare('SELECT * FROM rt_inventory_rule_queue ORDER BY store_id').all();
      const triggers = () => db.prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger' AND name IN ('rt_inventory_reservation_update','rt_reservations_rule_queue_update') ORDER BY name").all();
      const slotsBefore = slots(), queueBefore = queue(), triggersBefore = triggers();
      expect(triggersBefore).toHaveLength(2);
      db.exec("SAVEPOINT original_trigger_probe; UPDATE rt_reservations SET guest_count=4 WHERE id='standard-res'");
      const slotAfterNormalUpdate = db.prepare("SELECT reserved_count,version FROM rt_inventory_slots WHERE id='slot-a'").get();
      const queueAfterNormalUpdate = db.prepare("SELECT generation,cause FROM rt_inventory_rule_queue WHERE store_id='a'").get();
      db.exec('ROLLBACK TO original_trigger_probe; RELEASE original_trigger_probe');
      db.transaction(() => db.exec(migration))();
      expect(slots()).toEqual(slotsBefore);
      expect(queue()).toEqual(queueBefore);
      expect(triggers()).toEqual(triggersBefore);
      expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      db.exec("UPDATE rt_reservations SET guest_count=4 WHERE id='standard-res'");
      expect(db.prepare("SELECT reserved_count,version FROM rt_inventory_slots WHERE id='slot-a'").get()).toEqual(slotAfterNormalUpdate);
      expect(db.prepare("SELECT generation,cause FROM rt_inventory_rule_queue WHERE store_id='a'").get()).toEqual(queueAfterNormalUpdate);
    } finally { db.close(); }
  }, 30000);
});
