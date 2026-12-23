import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { describe as summarize, rehearse } from './run.js';
import { planTransfer, readTables, TransferBlocked, unclassifiedTables, verifyTransfer } from './transfer.js';

const schema = readFileSync('packages/db/bootstrap.sql', 'utf8');
const tenant = '00000000-0000-4000-8000-000000000001';
const at = '2026-12-20T10:00:00.000';
const directories: string[] = [];
let source: DatabaseSync, target: DatabaseSync;

function empty(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  return db;
}

/** 同じ中身の別のDB。照合の基準にする。 */
function copy(db: DatabaseSync): DatabaseSync {
  const dir = mkdtempSync(join(tmpdir(), 'account-transfer-test-'));
  directories.push(dir);
  const path = join(dir, 'copy.db');
  db.prepare('VACUUM INTO ?').run(path);
  return new DatabaseSync(path);
}

beforeEach(() => {
  source = empty();
  target = empty();
  source.exec(`INSERT INTO staff_members(id,name,role,api_key,tenant_id,email) VALUES
      ('stg-owner','見本 管理','owner','k1','${tenant}','Owner@example.test'),('stg-part','見本 担当','staff','k2','${tenant}','part@example.test');
    INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret,channel_access_token_encrypted,liff_id,created_by_staff_id) VALUES
      ('shop','${tenant}','ch-shop','見本の店','plain-token','plain-secret','cipher','123-abc','stg-owner'),
      ('other','${tenant}','ch-other','別の店','t','s',NULL,NULL,NULL);
    INSERT INTO rt_organizations(id,account_id,tenant_id,name) VALUES ('stg-org','${tenant}','${tenant}','組織');
    INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES ('store','stg-org','見本の店','shop','shop'),('store-2','stg-org','別の店','other','other');
    INSERT INTO rt_tables(id,store_id,code,label,seat_type,min_capacity,max_capacity) VALUES ('t1','store','T1','卓','table',1,4),('t2','store-2','T1','卓','table',1,4);
    INSERT INTO friends(id,line_user_id,line_account_id,display_name) VALUES ('f1','shop:U1','shop','見本 一郎'),('f2','other:U1','other','別 花子');
    INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status) VALUES
      ('r1','store','phone','見本',2,'2027-01-10T09:00:00Z','2027-01-10T11:00:00Z','confirmed'),('r2','store-2','phone','別',2,'2027-01-10T09:00:00Z','2027-01-10T11:00:00Z','confirmed');
    INSERT INTO inbox_notes(id,channel,conversation_id,body,created_by_staff_id,created_at) VALUES
      ('n1','line','f1','it''s https://stg-api.musubo.jp/images/note.png','stg-owner','${at}'),('n2','line','f2','別','stg-owner','${at}');
    INSERT INTO broadcasts(id,title,message_type,message_content,status,scheduled_at,line_account_id) VALUES
      ('b1','予約中','text','見本','scheduled','${at}','shop'),('b2','別','text','見本','scheduled','${at}','other');`);
  target.exec(`INSERT INTO staff_members(id,name,role,api_key,tenant_id,email) VALUES ('prod-owner','見本 管理','owner','k9','${tenant}','owner@example.test');
    INSERT INTO rt_organizations(id,account_id,tenant_id,name) VALUES ('prod-org','${tenant}','${tenant}','本番の組織');
    INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret) VALUES ('prod','${tenant}','ch-prod','本番の店','t','s');
    INSERT INTO friends(id,line_user_id,line_account_id,display_name) VALUES ('pf','prod:U1','prod','本番のお客さま');`);
});
afterEach(() => {
  source.close();
  target.close();
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const options = { accountId: 'shop', replaceText: [['https://stg-api.musubo.jp', 'https://api.musubo.jp']] as const };
const apply = (sql: string[]) => { target.exec('PRAGMA foreign_keys=ON'); target.exec(`BEGIN;${sql.join('\n')}COMMIT;`); };
const all = (sql: string) => target.prepare(sql).all().map(row => ({ ...row }));

describe('アカウントを別の環境へ移す', () => {
  it('対象のアカウントの行だけを移し、本番の元の行は変えない', () => {
    apply(planTransfer(source, target, options).importSql);
    expect(all('SELECT id FROM friends ORDER BY id')).toEqual([{ id: 'f1' }, { id: 'pf' }]);
    expect(all('SELECT id,store_id FROM rt_reservations')).toEqual([{ id: 'r1', store_id: 'store' }]);
    expect(all('SELECT id FROM rt_tables')).toEqual([{ id: 't1' }]);
    expect(all('SELECT id FROM broadcasts')).toEqual([{ id: 'b1' }]);
    expect(all('SELECT organization_id FROM rt_stores')).toEqual([{ organization_id: 'prod-org' }]);
  });

  it('停止した状態で入れ、鍵は空にし、予約した配信は下書きへ戻す', () => {
    const plan = planTransfer(source, target, options);
    apply(plan.importSql);
    expect(all("SELECT is_active,channel_access_token,channel_secret,channel_access_token_encrypted,liff_id FROM line_accounts WHERE id='shop'"))
      .toEqual([{ is_active: 0, channel_access_token: '', channel_secret: '', channel_access_token_encrypted: null, liff_id: '123-abc' }]);
    expect(all('SELECT status FROM broadcasts')).toEqual([{ status: 'draft' }]);
    expect(plan.report.stopped).toEqual({ broadcasts: 1 });
    expect(plan.importSql.join('\n')).not.toMatch(/plain-token|plain-secret|cipher/);
  });

  it('担当者は同じメールの本番の人へ付け替え、URLを本番のものへ直し、ファイルの一覧を出す', () => {
    const plan = planTransfer(source, target, options);
    apply(plan.importSql);
    expect(all('SELECT body,created_by_staff_id FROM inbox_notes')).toEqual([{ body: "it's https://api.musubo.jp/images/note.png", created_by_staff_id: 'prod-owner' }]);
    expect(all("SELECT created_by_staff_id FROM line_accounts WHERE id='shop'")).toEqual([{ created_by_staff_id: 'prod-owner' }]);
    expect(plan.report.objectKeys).toEqual(['note.png']);
  });

  it('予約のトリガーを動かさず（通知の予約を作らず）、終わったらトリガーを元どおりに戻す', () => {
    const triggers = () => all("SELECT name,sql FROM sqlite_schema WHERE type='trigger' ORDER BY name");
    const before = triggers();
    const plan = planTransfer(source, target, options);
    apply(plan.importSql);
    expect(triggers()).toEqual(before);
    expect(all('SELECT * FROM rt_reservation_event_receipts')).toEqual([]);
    expect(all('SELECT * FROM rt_reservation_events')).toHaveLength(plan.rows.get('rt_reservation_events')?.length ?? 0);
  });

  it('照合は、取り込み後の余分な行・足りない行・変わった行を見逃さない', () => {
    const plan = planTransfer(source, target, options);
    const before = copy(target);
    apply(plan.importSql);
    expect(() => verifyTransfer(before, target, plan)).not.toThrow();
    target.exec("UPDATE friends SET display_name='変更' WHERE id='pf'");
    expect(() => verifyTransfer(before, target, plan)).toThrow(/friends: 中身が合いません/);
    target.exec("DELETE FROM rt_tables WHERE id='t1'");
    expect(() => verifyTransfer(before, target, plan)).toThrow(/rt_tables: 行数が合いません/);
    before.close();
  });

  it('取り消しのSQLで、取り込む前と同じ中身に戻る', () => {
    const plan = planTransfer(source, target, options);
    expect(() => rehearse(() => copy(target), plan)).not.toThrow();
    apply(plan.importSql);
    apply(plan.rollbackSql);
    expect(all('SELECT id FROM line_accounts')).toEqual([{ id: 'prod' }]);
    expect(all('SELECT id FROM friends')).toEqual([{ id: 'pf' }]);
  });

  it('同じLINEチャネルが本番にあるとき、必須の担当者が本番にいないときは止まる', () => {
    source.exec("INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at) VALUES('stg-part','shop','now')");
    expect(() => planTransfer(source, target, options)).toThrow(/staff_account_scopes.staff_id: 必須の参照先/);
    target.exec("UPDATE line_accounts SET channel_id='ch-shop'");
    expect(() => planTransfer(source, target, options)).toThrow(TransferBlocked);
  });

  it('止まる理由と報告に、お客さまの情報や鍵を出さない', () => {
    const plan = planTransfer(source, target, options);
    expect(summarize(plan.report)).not.toMatch(/見本|別 花子|U1|token-|cipher|example\.test/);
  });

  it('今のDBのすべての表に、移す・移さないの扱いが決まっている', () => {
    expect(unclassifiedTables(readTables(target))).toEqual([]);
  });
});
