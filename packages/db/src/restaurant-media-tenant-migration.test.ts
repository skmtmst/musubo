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
});
