import { afterEach, describe, expect, it, vi } from 'vitest';
import { upsertFriend } from '@line-crm/db';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { deleteCustomerData } from './customer-data-deletion.js';

let item: SqliteD1;
afterEach(() => { vi.restoreAllMocks(); item?.raw.close(); });
async function setup(legacy: boolean) {
  item = createTestD1({ foreignKeys: true });
  if (legacy) {
    const dependent = item.raw.prepare("SELECT type,name FROM sqlite_master WHERE type IN ('index','trigger') AND sql LIKE '%line_platform_user_id%'").all() as { type: string; name: string }[];
    for (const object of dependent) item.raw.exec(`DROP ${object.type} "${object.name}"`);
    item.raw.exec('ALTER TABLE friends DROP COLUMN line_platform_user_id');
  }
  item.raw.exec(`INSERT INTO tenants(id,name) VALUES ('t','Synthetic');
    INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret,tenant_id)
      VALUES ('a','A','a','fake','fake','t'),('b','B','b','fake','fake','t');
    INSERT INTO rt_organizations(id,account_id,name,tenant_id) VALUES ('org','a','Synthetic','t');
    INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES ('sa','org','A','a','a'),('sb','org','B','b','b');`);
  const owner = await upsertFriend(item.db, { lineAccountId: 'a', lineUserId: 'U_person', displayName: 'Synthetic' });
  const other = await upsertFriend(item.db, { lineAccountId: 'b', lineUserId: legacy ? 'U_other' : 'U_person' });
  item.raw.exec(`INSERT INTO rt_reservations(id,store_id,source,customer_name,customer_phone,line_uid,guest_count,starts_at,ends_at,note,cancel_reason)
    VALUES ('mine','sa','line','Synthetic','09000000000','U_person',2,'2030-01-01','2030-01-02','private','private'),
      ('foreign','sb','line','Synthetic','09000000000','U_person',2,'2030-01-03','2030-01-04','other','other'),
      ('unidentified','sa','phone','Synthetic','09000000000',NULL,2,'2030-01-05','2030-01-06','unlinked',NULL);
    INSERT INTO rt_seat_waitlist(id,store_id,starts_at,guest_count,customer_name,customer_phone,line_uid,identity_key,status)
      VALUES ('wait','sa','2030-01-01',2,'Synthetic','09000000000','U_person','line:U_person','converted');
    UPDATE rt_reservations SET waitlist_entry_id='wait' WHERE id='mine';
    INSERT INTO rt_customer_notice_outbox(id,store_id,reservation_id,customer_version,line_uid,message,retry_key)
      VALUES ('notice','sa','mine',1,'U_person','private-message','retry');
    INSERT INTO line_message_unsends(line_message_account_key,line_message_id,source_user_id,unsent_at)
      VALUES ('account:a','m1','U_person','now'),('account:b','m2','U_person','now');`);
  return { owner, other, target: { kind: 'friend_data' as const, id: owner.id, friendId: owner.id, accountId: 'a', lineUserId: owner.line_user_id } };
}

describe.each([false, true])('削除③の実作成した友だち：旧DB=%s', legacy => {
  it('公開UIDで削除・匿名化・通知停止し、別店舗と未特定の予約を保つ', async () => {
    const { owner, other, target } = await setup(legacy);
    expect(owner.line_user_id).toBe('U_person');
    expect(item.raw.prepare('SELECT line_user_id FROM friends WHERE id=?').get(owner.id))
      .toEqual({ line_user_id: legacy ? 'U_person' : `musubo-scope:${owner.id}:U_person` });
    const queries = vi.spyOn(item.db, 'prepare');
    await expect(deleteCustomerData({ DB: item.db }, target, 'owner')).resolves.toMatchObject({ deleted: true });
    expect(item.raw.prepare('SELECT id FROM friends WHERE id=?').get(owner.id)).toBeUndefined();
    expect(item.raw.prepare('SELECT id FROM friends WHERE id=?').get(other.id)).toBeTruthy();
    expect(item.raw.prepare("SELECT customer_anonymized,customer_name,customer_phone,line_uid,note,cancel_reason FROM rt_reservations WHERE id='mine'").get())
      .toEqual({ customer_anonymized: 1, customer_name: '削除済みのお客さま', customer_phone: null, line_uid: null, note: null, cancel_reason: null });
    expect(item.raw.prepare("SELECT line_uid,note FROM rt_reservations WHERE id='foreign'").get()).toEqual({ line_uid: 'U_person', note: 'other' });
    expect(item.raw.prepare("SELECT line_uid,note FROM rt_reservations WHERE id='unidentified'").get()).toEqual({ line_uid: null, note: 'unlinked' });
    expect(item.raw.prepare("SELECT line_uid,message,valid FROM rt_customer_notice_outbox WHERE id='notice'").get()).toEqual({ line_uid: '', message: '', valid: 0 });
    expect(item.raw.prepare("SELECT customer_name,line_uid,identity_key FROM rt_seat_waitlist WHERE id='wait'").get())
      .toEqual({ customer_name: '削除済みのお客さま', line_uid: null, identity_key: 'deleted:wait' });
    expect(item.raw.prepare('SELECT line_message_id,source_user_id FROM line_message_unsends ORDER BY line_message_id').all())
      .toEqual([{ line_message_id: 'm1', source_user_id: null }, { line_message_id: 'm2', source_user_id: 'U_person' }]);
    const audit = item.raw.prepare("SELECT detail_json FROM operation_audit WHERE target_kind='customer_deletion'").get();
    expect(JSON.stringify(audit)).not.toMatch(/U_person|09000000000|private-message/);
    // 実際に削除が読んだSQLの本人照合は、公開UIDの正規化後も一意の索引を使い、全走査しない。
    const selections = queries.mock.calls.map(([sql]) => sql).filter(sql => /^SELECT rowid AS _delete_rowid/.test(sql) && /FROM friends f/.test(sql));
    expect(selections.length).toBeGreaterThanOrEqual(4);
    const uniqueIndexes = (item.raw.pragma('index_list(friends)') as {name:string;unique:number}[])
      .filter(index=>index.unique===1)
      .map(index=>({name:index.name,columns:(item.raw.pragma(`index_info('${index.name}')`) as {name:string}[]).map(column=>column.name)}))
      .filter(index=>index.columns.some(column=>['id','line_user_id'].includes(column)));
    for (const sql of selections) {
      const query = sql.replace(/\?([123])/g, '@p$1');
      const plan = item.raw.prepare(`EXPLAIN QUERY PLAN ${query}`).all({ p1: owner.id, p2: owner.line_user_id, p3: 'a' }) as { detail: string }[];
      expect(plan.filter(row => /\bSCAN f\b/.test(row.detail))).toEqual([]);
      expect(plan.some(row => /SEARCH f (?:EXISTS )?USING (?:COVERING )?INDEX /.test(row.detail) && uniqueIndexes.some(index=>row.detail.includes(index.name+' (') && index.columns.every(column=>row.detail.includes(column+'=?')))), JSON.stringify(plan)).toBe(true);
    }
    expect(item.raw.pragma('foreign_key_check')).toEqual([]);
    const next = await upsertFriend(item.db, { lineAccountId: 'a', lineUserId: 'U_person', displayName: 'Registered again' });
    expect(next.id).not.toBe(owner.id);
    expect(item.raw.prepare("SELECT customer_anonymized,line_uid FROM rt_reservations WHERE id='mine'").get()).toEqual({ customer_anonymized: 1, line_uid: null });
    expect(item.raw.prepare("SELECT line_uid FROM rt_seat_waitlist WHERE id='wait'").get()).toEqual({ line_uid: null });
  });
  it('別店舗指定と異なる公開UIDでは開始しない', async () => {
    const { target } = await setup(legacy);
    for (const invalid of [{ ...target, accountId: 'b' }, { ...target, lineUserId: 'U_wrong' }])
      await expect(deleteCustomerData({ DB: item.db }, invalid, 'owner')).rejects.toMatchObject({ status: 409, code: 'deletion_identity_conflict' });
    expect(item.raw.prepare("SELECT count(*) n FROM operation_audit WHERE target_kind='customer_deletion'").get()).toEqual({ n: 0 });
  });
  it.each(['sending', 'waiting'])('新形式でも%sを検出して削除を止める', async state => {
    const { target } = await setup(legacy);
    if (state === 'sending') item.raw.exec("UPDATE rt_customer_notice_outbox SET valid=1,lease_until=datetime('now','+5 minutes'),lease_token='sending'");
    else item.raw.exec("UPDATE rt_seat_waitlist SET status='waiting'");
    await expect(deleteCustomerData({ DB: item.db }, target, 'owner')).rejects.toMatchObject({ status: 409, code: state === 'sending' ? 'deletion_in_progress' : 'deletion_waitlist_active' });
    expect(item.raw.prepare("SELECT customer_anonymized,line_uid FROM rt_reservations WHERE id='mine'").get()).toEqual({ customer_anonymized: 0, line_uid: 'U_person' });
  });
  it('ファイル削除中に本人のUIDが変われば匿名化を巻き戻す', async () => {
    const { target } = await setup(legacy);
    item.raw.exec(`INSERT INTO forms(id,name,fields) VALUES ('form','F','[]');
      INSERT INTO media_file_scans(id,line_account_id,subject_kind,subject_id,filename,mime_type,size_bytes,status)
        VALUES ('scan','a','form_file','private/file','doc','application/pdf',10,'clean');
      INSERT INTO form_submission_files(id,line_account_id,form_id,block_id,friend_id,file_kind,side,r2_key,filename,mime_type,size_bytes,scan_id,created_at)
        VALUES ('file','a','form','block','${target.id}','identity','single','private/file','doc','application/pdf',10,'scan','now');`);
    const remove = vi.fn(async () => { item.raw.prepare('UPDATE friends SET line_user_id=? WHERE id=?').run('U_changed', target.id); });
    await expect(deleteCustomerData({ DB: item.db, IMAGES: { delete: remove } }, target, 'owner')).rejects.toMatchObject({ status: 503 });
    expect(remove).toHaveBeenCalledOnce();
    expect(item.raw.prepare("SELECT customer_anonymized,line_uid FROM rt_reservations WHERE id='mine'").get()).toEqual({ customer_anonymized: 0, line_uid: 'U_person' });
  });
});
