import {appendFileSync} from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rollbackHandover } from '@line-crm/db';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { deleteCustomerData } from '../services/customer-data-deletion.js';
import { moveHandoverFriend } from '../services/account-handover-move.js';
let s: SqliteD1; let remove: ReturnType<typeof vi.fn>; let seq = 0;
const P = 'SECRETNAME', TEL = '09012345678', MAIL = 'secret@example.test', MEMO = 'SECRETMEMO', UID = 'Usecretuid';
const run = (sql: string, ...a: unknown[]) => s.raw.prepare(sql).run(...a as never[]);
const get = (sql: string, ...a: unknown[]) => s.raw.prepare(sql).get(...a as never[]) as any;
const acct = (id: string, tenant = 't') => {
  run("INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret,tenant_id) VALUES(?,?,?,'x','x',?)", id, id, id, tenant);
  run('INSERT INTO staff(id,name,display_name,line_account_id) VALUES(?,?,?,?)', `st-${id}`, 's', 's', id);
  run('INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES(?,?,?,30,1000)', `m-${id}`, id, 'm');
  run('INSERT OR IGNORE INTO rt_organizations(id,account_id,name,tenant_id) VALUES(?,?,?,?)', `o-${tenant}`, id, 'o', tenant);
  run('INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES(?,?,?,?,?)', `rs-${id}`, `o-${tenant}`, 'r', id, id);
};
const booking = (id: string, friend: string, a: string, name = P) => {
  run("INSERT INTO booking_customers(id,line_account_id,friend_id,display_name,phone_normalized_hash,phone_encrypted,phone_last4,email_encrypted) VALUES(?,?,?,?,?,?,'5678',?)", `bc-${id}`, a, friend, name, TEL, TEL, MAIL);
  run("INSERT INTO bookings(id,line_account_id,friend_id,booking_customer_id,staff_id,menu_id,starts_at,ends_at,block_ends_at,status,customer_note,internal_note,price_at_booking,requested_at) VALUES(?,?,?,?,?,?,'2030-01-01T00:00:00Z','2030-01-01T01:00:00Z','2030-01-01T01:00:00Z','confirmed',?,?,1000,'2026-01-01')", id, a, friend, `bc-${id}`, `st-${a}`, `m-${a}`, MEMO, MEMO);
  run("INSERT INTO booking_audit_logs(id,booking_id,line_account_id,action,actor_type,actor_id,actor_name,reason,before_json,occurred_at) VALUES(?,?,?,'created','customer',?,?,?,?,'2026-01-01')", `ba-${id}`, id, a, friend, name, MEMO, JSON.stringify({ name, amount: 1000 }));
  run("INSERT INTO booking_payments(id,booking_id,line_account_id,amount,status,provider,idempotency_key,paid_at,created_at,updated_at,receipt_url,action_reason,actor_label) VALUES(?,?,?,1000,'paid','onsite',?,'2026-01-01','2026-01-01','2026-01-01',?,?,?)", `bp-${id}`, id, a, id, MAIL, MEMO, name);
};
const restaurant = (id: string, a: string, uid = UID) => {
  run("INSERT INTO rt_reservations(id,store_id,source,customer_name,customer_phone,line_uid,guest_count,starts_at,ends_at,status,note,staff_memo) VALUES(?,?,'line',?,?,?,2,'2026-01-01T00:00:00Z','2026-01-01T01:00:00Z','visited',?,?)", `rr-${id}`, `rs-${a}`, P, TEL, uid, MEMO, MEMO);
  run("INSERT INTO rt_seat_waitlist(id,store_id,starts_at,guest_count,customer_name,customer_phone,line_uid,identity_key,status) VALUES(?,?,'2099-01-01T00:00:00Z',2,?,?,?,?,'finished')", `rw-${id}`, `rs-${a}`, P, TEL, uid, TEL);
  run("INSERT INTO line_message_unsends(line_message_account_key,line_message_id,source_user_id,unsent_at) VALUES(?,?,?,'2026-01-01')", `account:${a}`, id, uid);
  run("INSERT INTO workflow_steps(scope_id,process_kind,subject_id,step_key,status,retry_key,input_json,created_at,updated_at) VALUES(?,'booking_line_delivery',?,'send','succeeded',?,?,1,1)", `line:${a}`, id, id, JSON.stringify({ snapshot: { to: uid, text: MEMO } }));
};
const move = async (f: string, from: string, to: string, complete = true) => {
  const id = `h${++seq}`;
  run("INSERT INTO account_handovers(id,from_account_id,to_account_id,code,code_expires_at,created_at,status) VALUES(?,?,?,?,'2099-01-01','2026-12-01','executing')", id, from, to, id);
  expect(await moveHandoverFriend(s.db, { handoverId: id, friendId: f, fromAccountId: from, toAccountId: to, targetFriendId: null })).toBe(true);
  if (complete) run("UPDATE account_handovers SET status='completed',completed_at=? WHERE id=?", new Date().toISOString(), id);
  return id;
};
const del = (f = 'u', db = s.db) => {
  const row = get('SELECT line_account_id a,line_user_id l FROM friends WHERE id=?', f);
  return deleteCustomerData({ DB: db, IMAGES: { delete: remove } } as never, { kind: 'friend_data', id: f, friendId: f, accountId: row.a, lineUserId: row.l }, 'owner');
};
/** DBの全部の表の全部の値から、本人の印を探す。 */
const residue = (needles = [P, TEL, MAIL, MEMO, UID], skip: (t: string, r: any) => boolean = () => false) => {
  const out: string[] = [];
  for (const { name } of s.raw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]) {
    let rows: any[]; try { rows = s.raw.prepare(`SELECT * FROM "${name}"`).all(); } catch { continue; }
    for (const r of rows) if (!skip(name, r)) for (const [k, v] of Object.entries(r)) if (typeof v === 'string' && needles.some(n => v.includes(n))) out.push(`${name}.${k}[${r.line_account_id ?? r.store_id ?? r.scope_id ?? r.line_message_account_key ?? ''}]`);
  }
  return [...new Set(out)].sort();
};
beforeEach(() => {
  s = createTestD1({ foreignKeys: true }); remove = vi.fn(async () => undefined);
  s.raw.exec("INSERT INTO tenants(id,name) VALUES('t','T'),('other','O')");
  for (const a of ['A', 'B', 'C']) acct(a); acct('X', 'other');
  run("INSERT INTO friends(id,line_user_id,line_account_id,display_name) VALUES('u',?,'A',?),('v','Uv','A','OTHER'),('x','Ux','X','FOREIGN')", UID, P);
  booking('b1', 'u', 'A'); booking('keep', 'v', 'A', 'OTHER'); booking('foreign', 'x', 'X', 'FOREIGN');
});
afterEach(() => s.raw.close());
const keepState = () => JSON.stringify(['bookings', 'booking_payments', 'booking_audit_logs', 'booking_customers'].map(t => s.raw.prepare(`SELECT * FROM ${t} WHERE id LIKE '%keep' OR id LIKE '%foreign' ORDER BY id`).all()));
const others = (_: string, r: any) => /keep|foreign/.test(JSON.stringify([r.id, r.booking_id ?? '']));

describe('予約だけの友だち', () => {
  it.each(['before', 'one', 'three', 'rollback', 'roundtrip', 'executing', 'cancelled'])('%s', async stage => {
    let h = '';
    if (stage !== 'before') h = await move('u', 'A', 'B', !['executing', 'cancelled'].includes(stage));
    if (stage !== 'before') booking('b2', 'u', 'B');
    if (stage === 'cancelled') run("UPDATE account_handovers SET status='cancelled' WHERE id=?", h);
    if (stage === 'three') { await move('u', 'B', 'C'); booking('b3', 'u', 'C'); }
    if (stage === 'rollback') expect(await rollbackHandover(s.db, h, {})).toMatchObject({ ok: true, restoredCount: 1 });
    if (stage === 'roundtrip') for (let i = 0; i < 4; i++) { await move('u', 'B', 'A'); await move('u', 'A', 'B'); }
    const kept = keepState();
    await expect(del()).resolves.toMatchObject({ deleted: true });
    expect(keepState()).toBe(kept);
    const left = residue(undefined, others);
    expect(left).toEqual([]);
    expect(get("SELECT COUNT(*) n FROM booking_payments WHERE id LIKE 'bp-b%' AND amount=1000").n).toBe(stage === 'before' ? 1 : stage === 'three' ? 3 : 2);
    expect(get('SELECT COUNT(*) n FROM account_handover_moves').n).toBe(0);
    expect(s.raw.pragma('foreign_key_check')).toEqual([]);
  });
});
describe('旧店に飲食の予約・待ち・送信取消・送信工程がある友だち', () => {
  it.each([['A', false], ['A', true], ['B', true]] as const)('data=%s moved=%s', async (at, moved) => {
    if (moved) await move('u', 'A', 'B');
    restaurant('r1', at);
    await expect(del()).resolves.toMatchObject({ deleted: true });
    const left = residue(undefined, others);
    expect(left).toEqual([]);
  });
  it('予約なし（土台でも同じか）', async () => {
    s.raw.exec("DELETE FROM booking_payments WHERE id='bp-b1';DELETE FROM booking_audit_logs WHERE id='ba-b1';DELETE FROM bookings WHERE id='b1'");
    await move('u', 'A', 'B'); restaurant('r1', 'A');
    await expect(del()).resolves.toMatchObject({ deleted: true });
    const left = residue(undefined, others);
    expect(left).toEqual([]);
  });
});
describe('止まるべき形', () => {
  it.each(['norecord', 'othertenant', 'tenantchanged'])('%s', async kind => {
    if (kind === 'norecord') run("UPDATE friends SET line_account_id='B' WHERE id='u'");
    if (kind === 'othertenant') { run("UPDATE friends SET line_account_id='X' WHERE id='u'"); run("INSERT INTO account_handovers(id,from_account_id,to_account_id,code,code_expires_at,created_at,status) VALUES('z','A','X','z','2099-01-01','2026-12-01','completed')"); run("INSERT INTO account_handover_moves VALUES('z','u','A','X','t','now')"); }
    if (kind === 'tenantchanged') { await move('u', 'A', 'B'); run("UPDATE line_accounts SET tenant_id='other' WHERE id='A'"); }
    await expect(del()).rejects.toMatchObject({ status: 409, code: 'deletion_account_scope_conflict' });
    expect(remove).not.toHaveBeenCalled(); expect(get("SELECT id FROM bookings WHERE id='b1'")).toBeTruthy();

  });
});
it('旧店に未完了の飲食の支払いがある', async () => {
  restaurant('r1', 'A');
  run(`INSERT INTO restaurant_reservation_payments(id,line_account_id,tenant_id,store_id,reservation_id,reservation_id_history,friend_id,connected_account,connection_identity,amount_total,deposit_amount,balance_due,policy_snapshot_json,course_snapshot_json,reservation_snapshot_json,policy_version,reservation_revision,hold_until,status,request_key,request_json,created_at,updated_at)
   VALUES('rp','A','t','rs-A','rr-r1','rr-r1','u','ca','ci',1000,1000,0,'{}','{}','{}',1,1,'2099-01-01','pending','rk','{}','now','now')`);
  run("INSERT INTO nen_pet_profiles(id,friend_id,name,created_at,updated_at) VALUES('pet','u','p','now','now')");
  run("INSERT INTO nen_photo_submissions(id,friend_id,pet_id,line_account_id,r2_key,image_url,content_type,created_at,updated_at) VALUES('ph','u','pet','A','photo.png','https://e.test/x','image/png','now','now')");
  const before = await del().catch(e => ({ status: e.status, code: e.code }));
  await move('u', 'A', 'B');
  expect(before).toMatchObject({status:409,code:'deletion_restaurant_payment_pending'}); expect(remove).not.toHaveBeenCalled();
  const after = await del().catch(e => ({ status: e.status, code: e.code }));
  expect(after).toMatchObject({status:409,code:'deletion_restaurant_payment_pending'}); expect(remove).not.toHaveBeenCalled();
});
describe('旧店の残り（追加の表）と別人の保護', () => {
  it('旧店の送信待ち・予約の遷移・集計・EC・停止の控え', async () => {
    run("INSERT INTO workflow_steps(scope_id,process_kind,subject_id,step_key,status,retry_key,input_json,created_at,updated_at) VALUES('line:A','booking_line_delivery','pend','send','pending','rk1',?,1,1)", JSON.stringify({ snapshot: { to: UID, text: MEMO } }));
    run("INSERT INTO event_booking_transition_runs(id,line_account_id,event_id,booking_id_history,expected_booking_version,booking_version,operation_key,action,input_snapshot,before_json,after_json,created_at,updated_at) VALUES('er','A','e','eb',1,2,'ok','x',?,'{}','{}','now','now')", JSON.stringify({ friendId: 'u', recipient: UID, displayName: P }));
    run("INSERT INTO ec_events(id,source,external_event_id,event_type,line_account_id,line_user_id,payload,received_at,updated_at) VALUES('ec','s','e','order','A',?,?,'now','now')", UID, JSON.stringify({ name: P }));
    run("INSERT INTO entry_route_stop_suppressions(id,line_account_id,line_user_id,ref_code,source,occurred_at,expires_at) VALUES('es','A',?,'r','s','now','later')", UID);
    await move('u', 'A', 'B');
    await expect(del()).resolves.toMatchObject({ deleted: true });

    expect(get("SELECT id FROM friends WHERE id='u'")).toBeUndefined();
    expect(residue(undefined, others)).toEqual([]);
    expect(get("SELECT status FROM workflow_steps WHERE subject_id='pend'")).toEqual({status:'canceled'});
  });
  it('同じ電話の別人・別会社の同じLINE IDの飲食の予約に触れない', async () => {
    restaurant('keep1', 'A', 'Uv'); restaurant('foreign1', 'X', UID);
    const snap = () => JSON.stringify(['rt_reservations', 'rt_seat_waitlist', 'line_message_unsends', 'workflow_steps'].map(t => s.raw.prepare(`SELECT * FROM ${t}`).all()));
    const a = snap(), k = keepState(); await move('u', 'A', 'B'); await del(); expect(snap()).toBe(a); expect(keepState()).toBe(k);
  });
  it('旧店の会計で本人以外の人が操作した監査・返金の行に触れない', async () => {
    run("INSERT INTO booking_payment_refunds(id,payment_id,line_account_id,idempotency_key,amount,reason,actor_id,actor_label,notification_status,created_at) VALUES('rf','bp-keep','A','k',1,'R','x','L','unavailable','2026-01-01'),('rf-u','bp-b1','A','k2',1,'SECRETMEMO','x','SECRETNAME','unavailable','2026-01-01')");
    await move('u', 'A', 'B'); await del();
    expect(get("SELECT reason,actor_label FROM booking_payment_refunds WHERE id='rf'")).toEqual({ reason: 'R', actor_label: 'L' });
    expect(get("SELECT reason,actor_label,amount FROM booking_payment_refunds WHERE id='rf-u'")).toEqual({ reason: '削除済み', actor_label: '削除済み', amount: 1 });
  });
});
it.each([1, 3, 20, 60])('店 %s つ：文の数・値・文の長さ', async n => {
  let prev = 'A'; for (let i = 1; i < n; i++) { acct(`S${i}`); await move('u', prev, `S${i}`); booking(`n${i}`, 'u', `S${i}`); prev = `S${i}`; }
  let q = 0, last = 0, bind = 0, len = 0;
  const db = { prepare: (sql: string) => { len = Math.max(len, new TextEncoder().encode(sql).length); const st = s.db.prepare(sql) as any; const w = (x: any) => ({ ...x, first: () => (q++, x.first()), all: () => (q++, x.all()), run: () => (q++, x.run()) }); return { ...w(st), __raw: st, bind: (...a: unknown[]) => { bind = Math.max(bind, a.length); const b = st.bind(...a); return { ...w(b), __raw: b }; } }; }, batch: (l: any[]) => { q += l.length; last = l.length; return s.db.batch(l.map(x => x.__raw)); } } as unknown as D1Database;
  const t = Date.now(); await expect(del('u', db)).resolves.toMatchObject({ deleted: true });

  const measurement={stores:n,queries:q,finalBatch:last,maxBind:bind,maxSqlBytes:len,ms:Date.now()-t};
  if(process.env.CUSTOMER_DELETION_MEASURE_FILE) appendFileSync(process.env.CUSTOMER_DELETION_MEASURE_FILE,JSON.stringify(measurement)+'\n');
  expect(bind).toBeLessThanOrEqual(100); expect(len).toBeLessThan(100000);
  expect(residue(undefined, others)).toEqual([]);
}, 60000);
describe('普通の予約だけの店：送信済みの予約リマインドと確認の控え', () => {
  it.each([false, true])('moved=%s', async moved => {
    run("INSERT INTO booking_reminders(id,booking_id,kind,scheduled_at,status,recipient_line_user_id) VALUES('rem','b1','day_before','2026-01-01','sent',?)", UID);
    run("INSERT INTO workflow_steps(scope_id,process_kind,subject_id,step_key,status,retry_key,input_json,created_at,updated_at) VALUES('line:A','booking_reminder','rem','send','succeeded','rk2',?,1,1)", JSON.stringify({ snapshot: { to: UID, kind: 'day_before', messages: [{ type: 'text', text: `${P} さま` }] } }));
    if (moved) await move('u', 'A', 'B');
    await expect(del()).resolves.toMatchObject({ deleted: true });

    expect(residue(undefined, others)).toEqual([]);
  });
});

it('旧店で同じLINE IDの別人を区別できない場合は画像もDBも変えない', async () => {
  await move('u','A','B');
  run("INSERT INTO friends(id,line_user_id,line_account_id,display_name) VALUES('duplicate',?,'A','OTHER')",'musubo-scope:duplicate:'+UID);
  const before=keepState();
  await expect(del()).rejects.toMatchObject({status:409,code:'deletion_previous_account_customer'});
  expect(remove).not.toHaveBeenCalled(); expect(keepState()).toBe(before);
  expect(get("SELECT id FROM friends WHERE id='u'")).toBeTruthy();
});
it('旧店の宛先も削除完了後に送信を止める',async()=>{
  const {customerDestinationDigest,customerDestinationBlocked}=await import('../services/customer-deletion-destination.js');
  await move('u','A','B'); await del();
  for(const account of ['A','B']) expect(await customerDestinationBlocked(s.db,await customerDestinationDigest(account,UID),account,UID)).toBe(true);
  expect(await customerDestinationBlocked(s.db,await customerDestinationDigest('X',UID),'X',UID)).toBe(false);
});
it('引き継ぎ後の画像削除失敗でも再実行で完了する',async()=>{
  run("UPDATE friends SET picture_url='private.png' WHERE id='u'");
  // 保持キーを持つ画像添付を使う。
  run("INSERT INTO nen_pet_profiles(id,friend_id,name,created_at,updated_at) VALUES('pet','u','p','now','now')");
  run("INSERT INTO nen_photo_submissions(id,friend_id,pet_id,line_account_id,r2_key,image_url,content_type,created_at,updated_at) VALUES('ph','u','pet','A','photo.png','https://e.test/x','image/png','now','now')");
  await move('u','A','B'); remove.mockRejectedValueOnce(new Error('storage unavailable'));
  await expect(del()).rejects.toMatchObject({status:503});
  expect(get("SELECT id FROM friends WHERE id='u'")).toBeTruthy();
  await expect(del()).resolves.toMatchObject({deleted:true}); expect(residue(undefined,others)).toEqual([]);
});

it('旧店の個別相談の送信控えも移動した本人の情報で照合する',async()=>{
 run("UPDATE friends SET metadata=? WHERE id='u'",JSON.stringify({meet_hearing:{session_id:'session'}}));
 run("INSERT INTO workflow_steps(scope_id,process_kind,subject_id,step_key,status,retry_key,input_json,created_at,updated_at) VALUES('line:A','meet_callback','session','send','pending','meet-key',?,1,1)",JSON.stringify({to:UID,text:P}));
 await move('u','A','B');await del();expect(residue(undefined,others)).toEqual([]);
 expect(get("SELECT status FROM workflow_steps WHERE subject_id='session'")).toEqual({status:'canceled'});
});

it.each(['A','B','X'])('外部連携の混在する本人情報は同じ会社の店舗%sだけ削除前に止める',async account=>{
 run("INSERT INTO webhook_interaction_logs(id,line_account_id,direction,webhook_name,event_type,trigger_summary,status,request_body_json,idempotency_key,started_at,created_at) VALUES('mixed',?,'outgoing','hook','event','summary','pending',?,'key','now','now')",account,JSON.stringify({people:[{lineUserId:UID,name:P},{lineUserId:'Uv',name:'OTHER'}]}));
 await move('u','A','B');
 if(account==='X') await expect(del()).resolves.toMatchObject({deleted:true});
 else {await expect(del()).rejects.toMatchObject({status:409,code:'deletion_unclassified_personal_data'});expect(remove).not.toHaveBeenCalled();expect(get("SELECT id FROM friends WHERE id='u'")).toBeTruthy();}
 expect(get("SELECT status FROM webhook_interaction_logs WHERE id='mixed'")).toEqual({status:'pending'});
});

it('予約がなくても旧店の会社が変わった時は本人情報を消す前に止める',async()=>{
 run("DELETE FROM booking_audit_logs WHERE booking_id='b1'");run("DELETE FROM booking_payments WHERE booking_id='b1'");run("DELETE FROM bookings WHERE id='b1'");
 restaurant('old','A');await move('u','A','B');run("UPDATE line_accounts SET tenant_id='other' WHERE id='A'");
 await expect(del()).rejects.toMatchObject({status:409,code:'deletion_account_scope_conflict'});expect(remove).not.toHaveBeenCalled();
 expect(get("SELECT customer_name,line_uid FROM rt_reservations WHERE id='rr-old'")).toEqual({customer_name:P,line_uid:UID});
});
it('画像処理中に旧店の会社が変わればDBを確定せず次は事前確認で止める',async()=>{
 run("INSERT INTO nen_pet_profiles(id,friend_id,name,created_at,updated_at) VALUES('pet','u','p','now','now')");
 run("INSERT INTO nen_photo_submissions(id,friend_id,pet_id,line_account_id,r2_key,image_url,content_type,created_at,updated_at) VALUES('ph','u','pet','A','photo.png','https://e.test/x','image/png','now','now')");
 await move('u','A','B');
 remove.mockImplementationOnce(async()=>{run("UPDATE line_accounts SET tenant_id='other' WHERE id='A'");});
 await expect(del()).rejects.toMatchObject({status:503});
 expect(get("SELECT id FROM friends WHERE id='u'")).toBeTruthy();expect(get("SELECT id FROM bookings WHERE id='b1'")).toBeTruthy();
 remove.mockClear();await expect(del()).rejects.toMatchObject({status:409,code:'deletion_account_scope_conflict'});expect(remove).not.toHaveBeenCalled();
});
