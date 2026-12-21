import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const migration = readFileSync(fileURLToPath(new URL('../migrations/803_coupon_receipts.sql', import.meta.url)), 'utf8');
const coupon = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const card = (id: string) => JSON.stringify({ footer: { contents: [{ action: { type: 'uri', uri: `https://liff.line.me/1-a/?page=coupons&couponId=${id}` } }] } });

function open() {
  const sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys=ON');
  sqlite.exec(`CREATE TABLE line_accounts(id TEXT PRIMARY KEY);
    CREATE TABLE friends(id TEXT PRIMARY KEY);
    CREATE TABLE broadcast_message_assets(id TEXT PRIMARY KEY,line_account_id TEXT,kind TEXT,name TEXT,payload_json TEXT,published_version INTEGER);
    CREATE TABLE coupon_redemptions(id TEXT PRIMARY KEY,asset_id TEXT,friend_id TEXT);
    CREATE TABLE messages_log(id TEXT PRIMARY KEY,friend_id TEXT,direction TEXT,message_type TEXT,content TEXT,broadcast_id TEXT,scenario_step_id TEXT,delivery_type TEXT,source TEXT,line_account_id TEXT,created_at TEXT);
    INSERT INTO line_accounts VALUES('a'),('b'); INSERT INTO friends VALUES('f'),('g');
    INSERT INTO broadcast_message_assets VALUES('${coupon}','a','coupon','20%引き','{"title":"20%引き"}',1);
    INSERT INTO broadcast_message_assets VALUES('${other}','a','coupon','下書き','{}',0);
    INSERT INTO coupon_redemptions VALUES('old-use','${coupon}','f');`);
  sqlite.exec(migration);
  return sqlite;
}
const log = (sqlite: Database.Database, id: string, values: Partial<Record<string, string | null>>) => sqlite.prepare(
  `INSERT INTO messages_log(id,friend_id,direction,message_type,content,broadcast_id,scenario_step_id,delivery_type,source,line_account_id,created_at)
   VALUES(@id,@friend_id,@direction,'flex',@content,@broadcast_id,NULL,@delivery_type,@source,@line_account_id,'2026-12-04T10:00:00.000+09:00')`,
).run({ id, friend_id: 'f', direction: 'outgoing', content: card(coupon), broadcast_id: null, delivery_type: null, source: null, line_account_id: 'a', ...values });

describe('803 クーポンの受け取り記録', () => {
  it('今ある使用の記録とクーポンを保ち、足した列は空で始まる', () => {
    const sqlite = open();
    try {
      expect(sqlite.prepare('SELECT * FROM coupon_redemptions').get()).toEqual({ id: 'old-use', asset_id: coupon, friend_id: 'f', revoked_at: null, revoked_by: null, coupon_receipt_id: null });
      expect(sqlite.prepare('SELECT coupon_stopped_at FROM broadcast_message_assets WHERE id=?').get(coupon)).toEqual({ coupon_stopped_at: null });
      expect(sqlite.pragma('foreign_key_check')).toEqual([]);
    } finally { sqlite.close(); }
  });

  it('送信の記録と同時に受け取りを1行だけ残し、道を記録する', () => {
    const sqlite = open();
    try {
      log(sqlite, 'm1', { broadcast_id: 'bc' });
      log(sqlite, 'm2', { source: 'chat' });
      log(sqlite, 'm3', { friend_id: 'g', source: 'friend_add' });
      const rows = sqlite.prepare('SELECT friend_id,asset_id,source,asset_name,payload_snapshot,line_account_id FROM coupon_receipts ORDER BY friend_id').all();
      expect(rows).toEqual([
        { friend_id: 'f', asset_id: coupon, source: 'broadcast', asset_name: '20%引き', payload_snapshot: '{"title":"20%引き"}', line_account_id: 'a' },
        { friend_id: 'g', asset_id: coupon, source: 'friend_add', asset_name: '20%引き', payload_snapshot: '{"title":"20%引き"}', line_account_id: 'a' },
      ]);
    } finally { sqlite.close(); }
  });

  it('試し送り・受信・別アカウント・下書き・クーポン以外は受け取りにしない', () => {
    const sqlite = open();
    try {
      log(sqlite, 't', { delivery_type: 'test' });
      log(sqlite, 'in', { direction: 'incoming' });
      log(sqlite, 'acc', { line_account_id: 'b' });
      log(sqlite, 'none', { line_account_id: null });
      log(sqlite, 'draft', { content: card(other) });
      log(sqlite, 'text', { content: 'こんにちは' });
      log(sqlite, 'short', { content: 'page=coupons&couponId=abc' });
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM coupon_receipts').get()).toEqual({ n: 0 });
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM messages_log').get()).toEqual({ n: 7 });
    } finally { sqlite.close(); }
  });

  it('クーポンを消しても受け取りの記録は残る', () => {
    const sqlite = open();
    try {
      log(sqlite, 'm1', {});
      sqlite.prepare('DELETE FROM coupon_redemptions').run();
      sqlite.prepare('DELETE FROM broadcast_message_assets WHERE id=?').run(coupon);
      expect(sqlite.prepare('SELECT asset_id FROM coupon_receipts').get()).toEqual({ asset_id: coupon });
    } finally { sqlite.close(); }
  });
});
