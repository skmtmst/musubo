import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(new URL('../migrations/840_ikyu_reservation_email.sql', import.meta.url), 'utf8');

describe('840 一休の予約メール', () => {
  it('標準の一休だけを有効にし、2回流しても差出人は1つのまま', () => {
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE rt_media (id TEXT PRIMARY KEY, tenant_id TEXT, code TEXT, sender_addresses TEXT NOT NULL DEFAULT '[]', is_active INTEGER NOT NULL);
      INSERT INTO rt_media VALUES ('media-ikyu', NULL, 'ikyu', '[]', 0), ('media-tablecheck', NULL, 'tablecheck', '[]', 0), ('other', 'tenant-a', 'ikyu', '[]', 0);
      CREATE TABLE rt_media_verifications (id TEXT PRIMARY KEY);
      CREATE TABLE rt_store_media_links (store_id TEXT, media_id TEXT);`);
    db.exec(sql);
    db.exec(sql.slice(0, sql.indexOf('ALTER TABLE')));
    expect(db.prepare('SELECT id, sender_addresses, is_active FROM rt_media ORDER BY id').all()).toEqual([
      { id: 'media-ikyu', sender_addresses: '["from_agent_r@ikyu.com"]', is_active: 1 },
      { id: 'media-tablecheck', sender_addresses: '[]', is_active: 0 },
      { id: 'other', sender_addresses: '[]', is_active: 0 },
    ]);
    expect(db.prepare('PRAGMA table_info(rt_media_verifications)').all()).toContainEqual(expect.objectContaining({ name: 'requester', notnull: 0 }));
    expect(db.prepare('PRAGMA table_info(rt_store_media_links)').all()).toContainEqual(expect.objectContaining({ name: 'store_code', notnull: 0 }));
  });
});
