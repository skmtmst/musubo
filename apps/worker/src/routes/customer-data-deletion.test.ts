import { applyPaidBookingPayment } from './booking-payments.js';
import { env as workerSecretFixture } from '../test-utils/cloudflare-workers-stub.js';
import { seedExistingRestaurantFollowup } from '../test-utils/restaurant-followup-fixture.js';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { forms } from './forms.js';
import { friends } from './friends.js';
import { formDocuments } from './form-documents.js';
import { deleteCustomerData, deletionJournalId, friendDeletionCondition } from '../services/customer-data-deletion.js';
import type { Env } from '../worker-env.js';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';
import protectedRelations from '../services/customer-data-protected-relations.json';
import relations from '../services/customer-data-relations.json';
import { RETENTION_TABLES, upsertFriend } from '@line-crm/db';
let sqlite: SqliteD1;
let staff: AuthenticatedStaff | undefined;
let objects: Set<string>;
let remove: ReturnType<typeof vi.fn>;
const answerUrl = '/api/forms/form/submissions/answer?account_id=a';
const friendUrl = '/api/friends/u/data';
const headers = (token = 'delete-form-response') => ({ 'X-Confirm-Irreversible': token });
const target = { kind: 'form_response' as const, id: 'answer', formId: 'form', friendId: 'u', accountId: 'a' };
function app() {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => { if (staff) c.set('staff', staff); await next(); });
  app.route('/', forms); app.route('/', friends); app.route('/', formDocuments);
  return app;
}
function env(): Env['Bindings'] { return { DB: sqlite.db, IMAGES: { list:async()=>({objects:[],truncated:false}), delete: remove,put:vi.fn(async()=>({})) } } as unknown as Env['Bindings']; }
function count(table: string) { return (sqlite.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n; }

it('cleans old delivery orphans after a customer deletion without touching linked items', async () => {
  sqlite.raw.exec(`INSERT INTO rt_delivery_orders(id,account_id,store_id,service,external_order_id,order_number,received_at,created_at,updated_at)
    VALUES ('linked-order','a','store','line','linked-order','1',1,1,1);
    INSERT INTO rt_delivery_order_items(id,order_id,name,created_at) VALUES
    ('old-orphan','missing-order','private',1),('linked-item','linked-order','keep',1);`);
  const response = await app().request(friendUrl, { method:'DELETE', headers:headers('delete-friend-data') }, env());
  expect(response.status).toBe(200);
  expect(sqlite.raw.prepare('SELECT id FROM rt_delivery_order_items').all()).toEqual([{ id:'linked-item' }]);
  expect(sqlite.raw.prepare("SELECT after_json FROM audit_events WHERE action='privacy.delivery_orphans.cleaned'").get()).toEqual({ after_json:'{"deletedRows":1}' });
});
function document(id: string, submission: string | null, friend = 'u') {
  sqlite.raw.prepare(`INSERT INTO media_file_scans (id,line_account_id,subject_kind,subject_id,filename,mime_type,size_bytes,status)
    VALUES (?, 'a','form_file',?,'secret-id.pdf','application/pdf',12,'clean')`).run(`scan-${id}`, `private/${id}`);
  sqlite.raw.prepare(`INSERT INTO form_submission_files (id,line_account_id,form_id,block_id,friend_id,submission_id,file_kind,side,r2_key,filename,mime_type,size_bytes,scan_id,created_at)
    VALUES (?,'a','form','block',?,?,'identity','single',?,'secret-id.pdf','application/pdf',12,?,'2026-10-10')`).run(id, friend, submission, `private/${id}`, `scan-${id}`);
  objects.add(`private/${id}`);
}
beforeEach(() => {
  sqlite = createTestD1({ foreignKeys: true });
  staff = { id: 'env-owner', role: 'owner', tenantId: 't', readOnly: false } as AuthenticatedStaff;
  objects = new Set();
  remove = vi.fn(async (keys: string | string[]) => { for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key); });
  sqlite.raw.exec(`INSERT INTO tenants (id,name) VALUES ('t','Tenant'),('other','Other');
    INSERT INTO line_accounts (id,name,channel_id,channel_access_token,channel_secret,tenant_id) VALUES ('a','A','ca','token','secret','t'),('b','B','cb','token','secret','other');
    INSERT INTO friends (id,line_user_id,line_account_id,display_name,metadata) VALUES ('u','LINE-private','a','customer-private','{"note":"private"}'),('v','LINE-other','a','Other','{}'),('x','LINE-foreign','b','Foreign','{}');
    INSERT INTO forms (id,name,fields,submit_count) VALUES ('form','F','[]',2);
    INSERT INTO form_accounts (form_id,line_account_id) VALUES ('form','a');
    INSERT INTO form_submissions (id,form_id,friend_id,data) VALUES ('answer','form','u','{"secret":"customer-private"}'),('other-answer','form','v','{}');`);
  document('doc', 'answer'); document('other-doc', 'other-answer', 'v');
});
afterEach(() => { sqlite.raw.close(); vi.restoreAllMocks(); });

describe('private data deletion', () => {
  it('訂正配信の宛先は削除した友だちだけ消し、他の宛先と配信記録を残す', async () => {
    sqlite.raw.exec(`INSERT INTO broadcasts(id,title,message_type,message_content,target_type,line_account_id,status)
      VALUES('source','元配信','text','元内容','all','a','sent'),('correction','訂正','text','訂正文','all','a','draft');
      INSERT INTO broadcast_corrections(broadcast_id,original_id,account_id,request_key,created_by,created_at)
      VALUES('correction','source','a','request','env-owner','now');
      INSERT INTO broadcast_correction_recipients(broadcast_id,friend_id) VALUES('correction','u'),('correction','v');`);
    const response = await app().request(friendUrl, { method:'DELETE', headers:headers('delete-friend-data') }, env());
    expect(response.status).toBe(200);
    expect(sqlite.raw.prepare('SELECT friend_id FROM broadcast_correction_recipients').all()).toEqual([{friend_id:'v'}]);
    expect(count('broadcasts')).toBe(2);
    expect(count('broadcast_corrections')).toBe(1);
    expect(sqlite.raw.pragma('foreign_key_check')).toEqual([]);
  });
  it('照合鍵未登録は503の固定コードで示し、削除もR2も始めない',async()=>{
    const key=workerSecretFixture.CUSTOMER_DELETION_HMAC_SECRET;
    delete workerSecretFixture.CUSTOMER_DELETION_HMAC_SECRET;
    try {
      const response=await app().request(friendUrl,{method:'DELETE',headers:headers('delete-friend-data')},env());
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({success:false,code:'customer_deletion_hmac_secret_missing'});
      expect(sqlite.raw.prepare("SELECT id FROM friends WHERE id='u'").get()).toBeTruthy();
      expect(remove).not.toHaveBeenCalled();
    } finally {workerSecretFixture.CUSTOMER_DELETION_HMAC_SECRET=key;}
  });

  it('公開UIDを渡す削除APIも実作成したscope付き友だちを消し、他店の同UIDは残す', async () => {
    const friend=await upsertFriend(sqlite.db,{lineAccountId:'a',lineUserId:'U_public_api'});
    const other=await upsertFriend(sqlite.db,{lineAccountId:'b',lineUserId:'U_public_api'});
    const response=await app().request(`/api/friends/${friend.id}/data`,{method:'DELETE',headers:headers('delete-friend-data')},env());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({success:true,data:{deleted:true}});
    expect(sqlite.raw.prepare('SELECT id FROM friends WHERE id=?').get(friend.id)).toBeUndefined();
    expect(sqlite.raw.prepare('SELECT id FROM friends WHERE id=?').get(other.id)).toBeTruthy();
  });
  it.each(['staff', 'viewer', 'anonymous', 'readOnlyOwner', 'readOnlyAdmin'])('rejects %s through both direct APIs', async role => {
    staff = role === 'anonymous' ? undefined : { ...staff!, role: role === 'readOnlyOwner' ? 'owner' : role === 'readOnlyAdmin' ? 'admin' : role, readOnly: role.startsWith('readOnly') } as AuthenticatedStaff;
    expect((await app().request(answerUrl, { method: 'DELETE', headers: headers() }, env())).status).toBe(403);
    expect((await app().request(friendUrl, { method: 'DELETE', headers: headers('delete-friend-data') }, env())).status).toBe(403);
    expect(count('form_submissions')).toBe(2); expect(remove).not.toHaveBeenCalled();
  });
  it.each(['owner', 'admin'])('allows %s, removes attachments, scans, capacity and claims; recounts answers', async role => {
    staff = { ...staff!, role } as AuthenticatedStaff;
    sqlite.raw.exec(`INSERT INTO form_capacity_claims (form_id,slot_key,submission_id,created_at) VALUES ('form','slot','answer','now');
      INSERT INTO form_submit_claims (tenant_id,line_account_id,form_id,friend_id,idempotency_key,request_hash,status,submission_id,owner,created_at,updated_at,expires_at) VALUES ('t','a','form','u','k','hash','completed','answer','owner','now','now','later');
      INSERT INTO form_submit_outbox (tenant_id,line_account_id,form_id,friend_id,idempotency_key,kind,event_id,payload,created_at,updated_at) VALUES ('t','a','form','u','k','webhook','evt','private-body','now','now');`);
    const response = await app().request(answerUrl, { method: 'DELETE', headers: headers() }, env());
    expect(response.status).toBe(200);
    expect(objects.has('private/doc')).toBe(false); expect(objects.has('private/other-doc')).toBe(true);
    expect(count('form_submissions')).toBe(1); expect(count('form_submission_files')).toBe(1); expect(count('media_file_scans')).toBe(1);
    expect(count('form_capacity_claims')).toBe(0); expect(count('form_submit_claims')).toBe(0); expect(count('form_submit_outbox')).toBe(0);
    expect((sqlite.raw.prepare("SELECT submit_count FROM forms WHERE id='form'").get() as any).submit_count).toBe(1);
    const audit = sqlite.raw.prepare('SELECT * FROM operation_audit').all() as any[];
    expect(audit).toHaveLength(1); expect(audit[0].actor_id).toBe('env-owner'); expect(audit[0].action).toBe('deleted');
    expect(JSON.parse(audit[0].detail_json).completedAt).toBeTruthy();
    expect(JSON.stringify(audit)).not.toMatch(/customer-private|LINE-private|secret-id|private\/doc|private-body/);
    const replay = await app().request(answerUrl, { method: 'DELETE', headers: headers() }, env());
    expect(replay.status).toBe(200); expect((await replay.json() as any).data.replayed).toBe(true); expect(remove).toHaveBeenCalledTimes(1);
  });
  it('requires an explicit confirmation and refuses another tenant, including a completed replay', async () => {
    expect((await app().request(answerUrl, { method: 'DELETE' }, env())).status).toBe(428);
    expect((await app().request('/api/friends/x/data', { method: 'DELETE', headers: headers('delete-friend-data') }, env())).status).toBe(404);
    await app().request(answerUrl, { method: 'DELETE', headers: headers() }, env());
    staff = { ...staff!, tenantId: 'other' };
    expect((await app().request(answerUrl, { method: 'DELETE', headers: headers() }, env())).status).toBe(404);
  });
  it('removes a friend, all answers and unattached documents, direct and indirect children while preserving another friend and retained records', async () => {
    document('abandoned', null);
    sqlite.raw.exec(`INSERT INTO chats (id,friend_id,notes,created_at,updated_at) VALUES ('chat','u','private-memo','now','now');
      INSERT INTO messages_log (id,friend_id,direction,message_type,content) VALUES ('msg','u','incoming','text','private-message');
      INSERT INTO tags (id,name) VALUES ('tag','Shared');
      INSERT INTO friend_tags (friend_id,tag_id) VALUES ('u','tag'),('v','tag');
      INSERT INTO operation_audit (id,target_kind,target_id,action,friend_id) VALUES ('retained','tag','tag','changed','u');`);
    const response = await app().request(friendUrl, { method: 'DELETE', headers: headers('delete-friend-data') }, env());
    expect(response.status).toBe(200);
    expect(count('friends')).toBe(2); expect(count('chats')).toBe(0); expect(count('messages_log')).toBe(0);
    expect(count('form_submissions')).toBe(1); expect(count('form_submission_files')).toBe(1); expect(count('media_file_scans')).toBe(1);
    expect(count('tags')).toBe(1); expect(count('friend_tags')).toBe(1); expect(count('operation_audit')).toBe(2);
    expect(objects).toEqual(new Set(['private/other-doc']));
    expect((await app().request(friendUrl, { method: 'DELETE', headers: headers('delete-friend-data') }, env())).status).toBe(200);
    expect(sqlite.raw.pragma('foreign_key_check')).toEqual([]);
  });
  it('削除後の再接触は新しい友だちを作り、古いデータを引き継がない', async () => {
    sqlite.raw.exec(`INSERT INTO chats (id,friend_id,notes,created_at,updated_at) VALUES ('old-chat','u','old-private','now','now');
      INSERT INTO messages_log (id,friend_id,direction,message_type,content) VALUES ('old-message','u','incoming','text','old-private');`);
    const response = await app().request(friendUrl, { method: 'DELETE', headers: headers('delete-friend-data') }, env());
    expect(response.status).toBe(200);
    const friend = await upsertFriend(sqlite.db, { lineUserId: 'LINE-private', lineAccountId: 'a', displayName: '新しいプロフィール' });
    expect(friend.id).not.toBe('u');
    expect(friend.display_name).toBe('新しいプロフィール');
    expect(sqlite.raw.prepare("SELECT id FROM chats WHERE id='old-chat'").get()).toBeUndefined();
    expect(sqlite.raw.prepare("SELECT id FROM messages_log WHERE id='old-message'").get()).toBeUndefined();
    expect(sqlite.raw.prepare("SELECT id FROM form_submissions WHERE id='answer'").get()).toBeUndefined();
    expect(sqlite.raw.prepare('SELECT id FROM chats WHERE friend_id=?').all(friend.id)).toEqual([]);
    expect(sqlite.raw.prepare('SELECT id FROM messages_log WHERE friend_id=?').all(friend.id)).toEqual([]);
    expect(sqlite.raw.prepare('SELECT id FROM form_submissions WHERE friend_id=?').all(friend.id)).toEqual([]);
    expect(sqlite.raw.prepare("SELECT id FROM friends WHERE id='u'").get()).toBeUndefined();
    expect(sqlite.raw.pragma('foreign_key_check')).toEqual([]);
  });

  it('removes only the selected friend from live broadcast recipients', async () => {
    sqlite.raw.exec(`INSERT INTO broadcasts(id,title,message_type,message_content,target_type,line_account_id) VALUES('br','Test','text','A','all','a');
      INSERT INTO broadcast_ab_live_recipients(broadcast_id,friend_id,variant_key) VALUES('br','u','A'),('br','v','B');`);
    const response = await app().request(friendUrl, { method: 'DELETE', headers: headers('delete-friend-data') }, env());
    expect(response.status).toBe(200);
    expect(sqlite.raw.prepare('SELECT friend_id FROM broadcast_ab_live_recipients').all()).toEqual([{ friend_id: 'v' }]);
    expect(sqlite.raw.pragma('foreign_key_check')).toEqual([]);
  });
  it('顧客データ削除で引き継ぎの移動記録も対象者だけ消す', async () => {
    sqlite.raw.exec("UPDATE line_accounts SET tenant_id='t' WHERE id='b'");
    sqlite.raw.exec(`INSERT INTO account_handovers(id,from_account_id,to_account_id,code,code_expires_at,status,created_at) VALUES('move','a','b','move-code','2030-01-01','completed','now');
      INSERT INTO account_handover_moves(handover_id,friend_id,from_account_id,to_account_id,tenant_id,moved_at) VALUES('move','u','a','b','t','now'),('move','v','a','b','t','now')`);
    const res = await app().request(friendUrl, { method: 'DELETE', headers: headers('delete-friend-data') }, env());
    expect(res.status).toBe(200);
    expect(sqlite.raw.prepare('SELECT friend_id FROM account_handover_moves ORDER BY friend_id').all()).toEqual([{ friend_id: 'v' }]);
  });
  it('removes the selected friend’s simulated cap reservations before their sends and preserves the other friend', async () => {
    sqlite.raw.exec("INSERT INTO users(id,tenant_id) VALUES('cap-u','t'),('cap-v','t')");
    for (const friend of ['u','v']) {
      sqlite.raw.prepare("INSERT INTO ec_behavior_events(id,account_id,friend_id,type,product_id,product_snapshot_json,occurred_at,received_at,dedupe_key) VALUES(?,'a',?,'cart_add','p','{}','2026-10-16','2026-10-16',?)").run(`ev-${friend}`,friend,`key-${friend}`);
      sqlite.raw.prepare("INSERT INTO ec_auto_line_sends(id,account_id,rule_kind,friend_id,product_id,trigger_event_id,scheduled_at,original_due_at,messages_snapshot_json) VALUES(?,'a','cart',?,'p',?,'2026-10-16','2026-10-16','[]')").run(`send-${friend}`,friend,`ev-${friend}`);
      sqlite.raw.prepare("INSERT INTO ec_auto_line_cap_reservations(id,tenant_id,user_id,account_id,friend_id,candidate_id,mode,canonical_product_id,source_product_id,day_jst,reserved_at,state) VALUES(?,'t',?,'a',?,?,'simulation','p','p','2026-10-16','2026-10-16','accepted')").run(`cap-${friend}`,`cap-${friend}`,friend,`send-${friend}`);
    }
    const response = await app().request(friendUrl, { method: 'DELETE', headers: headers('delete-friend-data') }, env());
    expect(response.status).toBe(200);
    expect(sqlite.raw.prepare('SELECT id FROM ec_auto_line_cap_reservations').all()).toEqual([{id:'cap-v'}]);
    expect(sqlite.raw.prepare('SELECT id FROM ec_auto_line_sends').all()).toEqual([{id:'send-v'}]);
    expect(sqlite.raw.pragma('foreign_key_check')).toEqual([]);
  });
  it('purges merged restaurant events and consumed QR data while retaining other friends and stamp history', async () => {
    sqlite.raw.exec(`INSERT INTO rt_organizations(id,account_id,name,tenant_id) VALUES ('org','a','Restaurant','t');
      INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES ('store','org','Store','S','a');
      INSERT INTO visit_stamp_cards(id,tenant_id,name,settings_json) VALUES ('card','t','Card','{}');`);
    for (const friend of ['u', 'v']) {
      sqlite.raw.prepare(`INSERT INTO rt_reservation_events(id,store_id,event_type,reservation_version,occurred_at,request_id,line_account_id,friend_id,payload_json)
        VALUES (?,'store','restaurant.waitlist.invited',0,'now',?,'a',?,'{}')`).run(`event-${friend}`, `request-${friend}`, friend);
      sqlite.raw.prepare(`INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,idempotency_key,occurred_at)
        VALUES (?,'card',?,'a','visit',1,'visit',?,'now')`).run(`stamp-${friend}`, friend, `stamp-${friend}`);
      sqlite.raw.prepare(`INSERT INTO visit_stamp_qr_codes(id,card_id,line_account_id,kind,token,issued_by,issued_at,expires_at,card_version,base_count,status,
        consumed_friend_id,consumed_at,consumed_entry_id,request_id,session_id,generation)
        VALUES (?,'card','a','staff',?,'owner','now','later',1,1,'used',?,'now',?,?,?,1)`)
        .run(`qr-${friend}`, `token-${friend}`, friend, `stamp-${friend}`, `qr-${friend}`, `session-${friend}`);
    }
    sqlite.raw.exec(`INSERT INTO visit_stamp_qr_codes(id,card_id,line_account_id,kind,token,issued_by,issued_at,card_version,base_count,request_id,session_id,generation)
      VALUES ('storefront','card','a','storefront','public-token','owner','now',1,1,'public','public',1);`);
    const response = await app().request(friendUrl, { method: 'DELETE', headers: headers('delete-friend-data') }, env());
    expect(response.status).toBe(200);
    expect(sqlite.raw.prepare('SELECT friend_id FROM rt_reservation_events').all()).toEqual([{ friend_id: 'v' }]);
    expect(sqlite.raw.prepare('SELECT event_id FROM rt_reservation_event_receipts').all()).toEqual([
      { event_id: 'event-v' }, { event_id: 'event-v' }, { event_id: 'event-v' },
    ]);
    expect(sqlite.raw.prepare('SELECT id FROM visit_stamp_qr_codes ORDER BY id').all()).toEqual([{ id: 'qr-v' }, { id: 'storefront' }]);
    expect(count('visit_stamp_entries')).toBe(2);
    expect(sqlite.raw.pragma('foreign_key_check')).toEqual([]);
  });
  it('deletes restaurant confirmations and source jobs only for the target friend',async()=>{
    sqlite.raw.exec(`INSERT INTO rt_organizations(id,account_id,name,tenant_id) VALUES('org','a','Restaurant','t');
      INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','Store','S','a');
      `);
    seedExistingRestaurantFollowup(sqlite,'store');
    sqlite.raw.exec("INSERT INTO scenario_versions(id,scenario_id,version_number,published_at,created_at,updated_at) VALUES('version','restaurant-followup:store',1,'now','now','now');");
    for(const friend of ['u','v']){
      sqlite.raw.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status) VALUES(?,'store','phone','人',2,'2027-01-01T00:00:00Z','2027-01-01T01:00:00Z','pending')").run('r-'+friend);
      sqlite.raw.prepare("INSERT INTO rt_reservation_confirmations(request_id,reservation_id,reservation_version,friend_id,requested_at,expires_at) VALUES(?,?,1,?,'now','later')").run('c-'+friend,'r-'+friend,friend);
      sqlite.raw.prepare("INSERT INTO scenario_source_jobs(id,line_account_id,friend_id,scenario_version_id,step_id,source_kind,source_id,source_event_id,source_version,scheduled_at,idempotency_key) VALUES(?,'a',?,'version','step','restaurant_reservation',?,'event',1,'now',?)").run('j-'+friend,friend,'r-'+friend,'key-'+friend);
    }
    expect((await app().request(friendUrl,{method:'DELETE',headers:headers('delete-friend-data')},env())).status).toBe(200);
    expect(sqlite.raw.prepare('SELECT friend_id FROM rt_reservation_confirmations').all()).toEqual([{friend_id:'v'}]);
    expect(sqlite.raw.prepare('SELECT friend_id FROM scenario_source_jobs').all()).toEqual([{friend_id:'v'}]);
    expect(count('rt_store_followup_templates')).toBe(1);expect(count('scenario_versions')).toBe(1);
    expect(sqlite.raw.pragma('foreign_key_check')).toEqual([]);
  });
  it('keeps database parents and keys after partial R2 failure, denies content and retries', async () => {
    document('doc2', 'answer');
    remove.mockImplementationOnce(async (keys: string[]) => { objects.delete(keys[0]); throw new Error('private-storage-error'); });
    expect((await app().request(answerUrl, { method: 'DELETE', headers: headers() }, env())).status).toBe(503);
    expect(count('form_submissions')).toBe(2); expect(count('form_submission_files')).toBe(3);
    expect((await app().request('/api/form-files/doc/content', {}, env())).status).toBe(409);
    expect((await app().request(answerUrl, { method: 'DELETE', headers: headers() }, env())).status).toBe(200);
    expect(objects).toEqual(new Set(['private/other-doc']));
  });
  it('rolls back every database deletion and completion audit on failure, then retries', async () => {
    sqlite.raw.exec("CREATE TRIGGER fail_delete BEFORE DELETE ON form_submissions BEGIN SELECT RAISE(ABORT,'fail'); END;");
    expect((await app().request(answerUrl, { method: 'DELETE', headers: headers() }, env())).status).toBe(503);
    expect(count('form_submission_files')).toBe(2); expect(count('media_file_scans')).toBe(2);
    expect((sqlite.raw.prepare('SELECT action FROM operation_audit').get() as any).action).toBe('retryable');
    sqlite.raw.exec('DROP TRIGGER fail_delete');
    expect((await app().request(answerUrl, { method: 'DELETE', headers: headers() }, env())).status).toBe(200);
  });
  it('serializes a double click and a friend purge racing with an answer purge', async () => {
    let unblock!: () => void; let started!: () => void;
    const entered = new Promise<void>(resolve => { started = resolve; });
    remove.mockImplementationOnce(async (keys: string[]) => { started(); await new Promise<void>(resolve => { unblock = resolve; }); keys.forEach(key => objects.delete(key)); });
    const first = app().request(answerUrl, { method: 'DELETE', headers: headers() }, env()); await entered;
    expect((await app().request(answerUrl, { method: 'DELETE', headers: headers() }, env())).status).toBe(409);
    expect((await app().request(friendUrl, { method: 'DELETE', headers: headers('delete-friend-data') }, env())).status).toBe(409);
    unblock(); expect((await first).status).toBe(200); expect(remove).toHaveBeenCalledTimes(1);
  });
  it('recovers a dead worker lease and fences a stale worker', async () => {
    const token = 'old';
    sqlite.raw.prepare(`INSERT INTO operation_audit (id,target_kind,target_id,action,friend_id,detail_json) VALUES (?,'customer_deletion','answer','deleting','u',?)`)
      .run(deletionJournalId('form_response','answer'), JSON.stringify({ accountId: 'a', formId: 'form', token, leaseUntil: 0 }));
    expect(await deleteCustomerData(env(), target, 'new-actor')).toMatchObject({ deleted: true });
    expect((sqlite.raw.prepare('SELECT actor_id FROM operation_audit').get() as any).actor_id).toBe('new-actor');
  });
  it('does not lose a document that arrives during R2 deletion', async () => {
    remove.mockImplementationOnce(async (keys: string[]) => { keys.forEach(key => objects.delete(key)); document('late', 'answer'); });
    expect((await app().request(answerUrl, { method: 'DELETE', headers: headers() }, env())).status).toBe(503);
    expect(count('form_submission_files')).toBe(3); expect(count('form_submissions')).toBe(2);
    expect((await app().request(answerUrl, { method: 'DELETE', headers: headers() }, env())).status).toBe(200);
    expect(objects).toEqual(new Set(['private/other-doc']));
  });
  it('covers every schema friend reference and excludes retained or staff records', () => {
    for (const { name } of sqlite.raw.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{name:string}>) {
      if (RETENTION_TABLES[name]?.category !== 'purge' || name === 'staff_members') continue;
      const refs = sqlite.raw.pragma(`foreign_key_list(${name})`) as Array<{ table:string }>;
      const columns = sqlite.raw.pragma(`table_info(${name})`) as Array<{ name:string }>;
      if (refs.some(ref => ref.table === 'friends' || ref.table in relations) || columns.some(col => col.name === 'friend_id' || col.name.endsWith('_friend_id'))) expect(relations).toHaveProperty(name);
    }
    for (const table of Object.keys(relations)) expect(RETENTION_TABLES[table].category).toBe('purge');
    for (const [table, relation] of Object.entries(relations)) {
      const grouped = new Map<number, { parent: string; columns: Array<{ column: string; parentColumn: string }> }>();
      for (const ref of sqlite.raw.pragma(`foreign_key_list(${table})`) as Array<{ id:number; table:string; from:string; to:string }>) {
        if (!(ref.table in relations)) continue;
        const group = grouped.get(ref.id) ?? { parent: ref.table, columns: [] };
        group.columns.push({ column: ref.from, parentColumn: ref.to }); grouped.set(ref.id, group);
      }
      if (table === 'rt_delivery_order_items') {
        // 注文明細の親子関係は FK が無いため、削除時に明示的にたどる。
        expect([...grouped.values()]).toEqual([]);
        expect(relation.references).toEqual([{ parent: 'rt_delivery_orders', columns: [{ column: 'order_id', parentColumn: 'id' }] }]);
      } else if (table !== 'form_capacity_claims') expect(relation.references).toEqual([...grouped.values()]);
    }
    // 生成した条件式が、実スキーマに対して実行可能なことを確かめる。
    for (const table of Object.keys(relations)) sqlite.raw.prepare(`SELECT * FROM "${table}" WHERE ${friendDeletionCondition(table)}`);
  });
});

function photo() {
  sqlite.raw.exec(`INSERT INTO nen_pet_profiles(id,friend_id,name,created_at,updated_at) VALUES ('pet','u','private-pet','now','now');
    INSERT INTO nen_photo_submissions(id,friend_id,pet_id,r2_key,image_url,content_type,created_at,updated_at,line_account_id) VALUES ('photo','u','pet','private/photo','https://example.test/private-photo','image/png','now','now','a');
    INSERT INTO nen_photo_derivatives(id,photo_id,line_account_id,kind,source_version,r2_key,content_type,created_at) VALUES ('derivative','photo','a','review',1,'private/derivative','image/png','now');`);
  objects.add('private/photo'); objects.add('private/derivative');
}
function photoAudit() {
  sqlite.raw.exec(`INSERT INTO nen_photo_original_download_audit(id,photo_id,line_account_id,requested_by,event,created_at) VALUES ('download-audit','photo','a','env-owner','downloaded','now');`);
}
it('deletes indirect photo derivatives while retaining detached audit history', async () => {
  photo(); photoAudit();
  expect((await app().request(friendUrl, { method: 'DELETE', headers: headers('delete-friend-data') }, env())).status).toBe(200);
  expect(count('nen_photo_original_download_audit')).toBe(1);
  expect(sqlite.raw.prepare('SELECT photo_id,photo_id_history FROM nen_photo_original_download_audit').get()).toEqual({photo_id:null,photo_id_history:'photo'});
  expect(count('nen_photo_submissions')).toBe(0); expect(count('nen_photo_derivatives')).toBe(0);
  expect(objects).toEqual(new Set(['private/other-doc']));
});
it('retains and detaches an audit inserted during R2 deletion in the same atomic batch', async () => {
  photo();
  remove.mockImplementationOnce(async (keys: string[]) => { keys.forEach(key => objects.delete(key)); photoAudit(); });
  expect((await app().request(friendUrl, { method: 'DELETE', headers: headers('delete-friend-data') }, env())).status).toBe(200);
  expect(count('nen_photo_original_download_audit')).toBe(1); expect(count('nen_photo_submissions')).toBe(0); expect(count('friends')).toBe(2);
  expect(sqlite.raw.prepare('SELECT photo_id,photo_id_history FROM nen_photo_original_download_audit').get()).toEqual({photo_id:null,photo_id_history:'photo'});
});
it('records completion in the visible audit feed atomically, with no customer text', async () => {
  await app().request(answerUrl, { method: 'DELETE', headers: headers() }, env());
  const audit = sqlite.raw.prepare('SELECT * FROM audit_events').all() as any[];
  expect(audit).toHaveLength(1); expect(audit[0].actor_principal_id).toBe('env-owner'); expect(audit[0].tenant_id).toBe('t');
  expect(audit[0].action).toBe('customer.form_response.deleted'); expect(audit[0].created_at).toBeTruthy();
  expect(JSON.stringify(audit)).not.toMatch(/customer-private|LINE-private|secret-id|private\/doc/);
});
it('fences an expired execution after a second worker takes ownership', async () => {
  let unblock!: () => void, started!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve });
  remove.mockImplementationOnce(async () => { started(); await new Promise<void>(resolve => { unblock = resolve }) });
  const old = deleteCustomerData(env(), target, 'old-actor');
  const outcome = old.catch(error => error);
  await entered;
  sqlite.raw.exec("UPDATE operation_audit SET detail_json=json_set(detail_json,'$.leaseUntil',0)");
  expect(await deleteCustomerData(env(), target, 'new-actor')).toMatchObject({ deleted: true });
  unblock(); expect((await outcome).status).toBe(503);
  expect((sqlite.raw.prepare('SELECT actor_id,action FROM operation_audit').get() as any)).toMatchObject({ actor_id: 'new-actor', action: 'deleted' });
  expect(count('audit_events')).toBe(1);
});
it('protects every retained foreign key in the real schema', () => {
  for (const { name } of sqlite.raw.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{name:string}>) {
    if (RETENTION_TABLES[name]?.category !== 'retain') continue;
    const refs = sqlite.raw.pragma(`foreign_key_list(${name})`) as Array<{ table: string; on_delete: string }>;
    if (refs.some(ref => ref.table in relations && ref.on_delete !== 'SET NULL')) expect(protectedRelations).toHaveProperty(name);
  }
});
it('requires access to all linked accounts before deleting an orphan answer of a shared form', async () => {
  sqlite.raw.exec(`INSERT INTO form_accounts(form_id,line_account_id) VALUES ('form','b');
    INSERT INTO form_submissions(id,form_id,friend_id,data) VALUES ('orphan','form',NULL,'private-orphan');`);
  expect((await app().request('/api/forms/form/submissions/orphan?account_id=a', { method: 'DELETE', headers: headers() }, env())).status).toBe(404);
  expect(count('form_submissions')).toBe(3); expect(remove).not.toHaveBeenCalled();
});
it('keeps account and tenant boundaries on a friend deletion replay', async () => {
  expect((await app().request(friendUrl, { method: 'DELETE', headers: headers('delete-friend-data') }, env())).status).toBe(200);
  staff = { ...staff!, tenantId: 'other' };
  expect((await app().request(friendUrl, { method: 'DELETE', headers: headers('delete-friend-data') }, env())).status).toBe(404);
});
it('rolls back database deletion when the required completion audit cannot be saved', async () => {
  sqlite.raw.exec("CREATE TRIGGER fail_audit BEFORE INSERT ON audit_events BEGIN SELECT RAISE(ABORT,'fail'); END;");
  expect((await app().request(answerUrl, { method: 'DELETE', headers: headers() }, env())).status).toBe(503);
  expect(count('form_submissions')).toBe(2); expect(count('form_submission_files')).toBe(2); expect(count('media_file_scans')).toBe(2); expect(count('audit_events')).toBe(0);
  sqlite.raw.exec('DROP TRIGGER fail_audit');
  expect((await app().request(answerUrl, { method: 'DELETE', headers: headers() }, env())).status).toBe(200);
  expect(count('audit_events')).toBe(1);
});

it('preserves another customer conversion and attribution while anonymizing a deleted referrer', async () => {
  sqlite.raw.exec(`INSERT INTO affiliates(id,name,code,friend_id) VALUES ('affiliate','Private referrer','ref','u');
    INSERT INTO conversion_points(id,name,event_type) VALUES ('point','P','purchase');
    INSERT INTO conversion_events(id,conversion_point_id,friend_id,affiliate_id,affiliate_code,attributed_ref_code) VALUES ('other-conversion','point','v','affiliate','ref','ref');
    INSERT INTO affiliate_attribution_decisions(id,conversion_event_id,friend_id,conversion_point_id,affiliate_id,ref_code,reason,window_days,candidates_json) VALUES ('decision','other-conversion','v','point','affiliate','ref','matched_last_touch',30,'[{"affiliateId":"affiliate","affiliateName":"Private referrer","refCode":"ref"},{"affiliateId":"unrelated","affiliateName":"Keep this candidate","refCode":"other"}]');`);
  expect((await app().request(friendUrl, { method: 'DELETE', headers: headers('delete-friend-data') }, env())).status).toBe(200);
  expect(count('conversion_events')).toBe(1); expect(count('friends')).toBe(2); expect(count('affiliates')).toBe(1);
  expect(sqlite.raw.prepare('SELECT friend_id,affiliate_id,affiliate_code,attributed_ref_code FROM conversion_events').get()).toEqual({friend_id:'v',affiliate_id:'affiliate',affiliate_code:'deleted-affiliate:affiliate',attributed_ref_code:'deleted-affiliate:affiliate'});
  expect(sqlite.raw.prepare('SELECT friend_id,affiliate_id,ref_code,candidates_json FROM affiliate_attribution_decisions').get()).toEqual({friend_id:'v',affiliate_id:'affiliate',ref_code:'deleted-affiliate:affiliate',candidates_json:JSON.stringify([{affiliateId:'affiliate',affiliateName:'削除済みの紹介者',refCode:''},{affiliateId:'unrelated',affiliateName:'Keep this candidate',refCode:'other'}])});
});

it.each([
  ['承認・確定が有効', 'approved', 'settled', false], ['却下・確定が有効', 'rejected', 'settled', false],
  ['却下・差し引き前', 'rejected', 'reversed', true], ['承認・確定が取り消し済み', 'approved', 'reversed', true],
] as const)('紹介者を匿名化しても、ほかのお客さまの成果（%s）の金額・締め・取消・持越しを保つ', async (_name, approval, credit, debit) => {
  const { closeAffiliateAccountSettlement, previewAffiliateAccountSettlement } = await import('@line-crm/db');
  const scope = { tenantId: (sqlite.raw.prepare("SELECT tenant_id FROM line_accounts WHERE id='a'").get() as { tenant_id: string }).tenant_id, lineAccountId: 'a', periodFrom: '2026-09-01T00:00:00.000Z', periodTo: '2026-09-30T23:59:59.000Z' };
  sqlite.raw.exec(`INSERT INTO affiliates(id,name,code,friend_id,tenant_id,line_account_id,hold_days) VALUES ('affiliate','R','ref','u','${scope.tenantId}','a',0);
    INSERT INTO conversion_points(id,name,event_type,line_account_id) VALUES ('point','P','purchase','a');
    INSERT INTO conversion_events(id,conversion_point_id,friend_id,affiliate_id,affiliate_code,approval_status,approved_at) VALUES ('ev','point','v','affiliate','ref','${approval}','2026-08-20T00:00:00.000Z');
    INSERT INTO affiliate_reward_entries(id,organization_id,line_account_id,affiliate_id,conversion_event_id,entry_type,amount_minor,status,idempotency_key) VALUES ('credit','${scope.tenantId}','a','affiliate','ev','credit',300,'${credit}','credit');
    INSERT INTO affiliate_settlements(id,organization_id,line_account_id,period_from,period_to,total_amount_minor,state,closed_by,idempotency_key,closed_at) VALUES ('s','${scope.tenantId}','a','2026-08-01','2026-08-31',300,'closed','owner','s','2026-08-31');
    INSERT INTO affiliate_settlement_lines(id,settlement_id,affiliate_id,entry_id,amount_minor) VALUES ('line','s','affiliate','credit',300);`);
  if (debit) sqlite.raw.exec(`INSERT INTO affiliate_reward_entries(id,organization_id,line_account_id,affiliate_id,conversion_event_id,entry_type,amount_minor,status,idempotency_key) VALUES ('debit','${scope.tenantId}','a','affiliate','ev','debit',300,'reversed','debit')`);
  const beforePreview=await previewAffiliateAccountSettlement(sqlite.db,scope);
  const entriesBefore=sqlite.raw.prepare('SELECT * FROM affiliate_reward_entries ORDER BY id').all();
  const linesBefore=sqlite.raw.prepare('SELECT * FROM affiliate_settlement_lines ORDER BY id').all();
  sqlite.raw.exec('SAVEPOINT closing_control');
  let control:Awaited<ReturnType<typeof closeAffiliateAccountSettlement>>;
  try{control=await closeAffiliateAccountSettlement(sqlite.db,{...scope,actorId:'owner',expectedPreviewVersion:beforePreview.previewVersion,idempotencyKey:'k',requestFingerprint:'f'});}
  finally{sqlite.raw.exec('ROLLBACK TO closing_control; RELEASE closing_control');}
  expect((await app().request(friendUrl, { method: 'DELETE', headers: headers('delete-friend-data') }, env())).status).toBe(200);
  expect([count('affiliates'), count('conversion_events'), count('affiliate_reward_entries'), count('affiliate_settlement_lines')]).toEqual([1, 1, debit?2:1, 1]);
  expect(sqlite.raw.prepare('SELECT * FROM affiliate_reward_entries ORDER BY id').all()).toEqual(entriesBefore);
  expect(sqlite.raw.prepare('SELECT * FROM affiliate_settlement_lines ORDER BY id').all()).toEqual(linesBefore);
  const preview = await previewAffiliateAccountSettlement(sqlite.db, scope);
  expect(preview).toMatchObject({totalAmount:beforePreview.totalAmount,conversionCount:beforePreview.conversionCount,totalDeduction:beforePreview.totalDeduction,carriedDeduction:beforePreview.carriedDeduction,unsyncedRewards:beforePreview.unsyncedRewards});
  const closed=await closeAffiliateAccountSettlement(sqlite.db, { ...scope, actorId: 'owner', expectedPreviewVersion: preview.previewVersion, idempotencyKey: 'k', requestFingerprint: 'f' });
  const financial=(value:unknown)=>Object.fromEntries(Object.entries(value as Record<string,unknown>).filter(([key])=>!['settlementId','closedAt'].includes(key)));
  expect(financial(closed)).toEqual(financial(control!));
});

it('denies post-action replay while the friend deletion is incomplete', async () => {
  remove.mockRejectedValueOnce(new Error('storage-failed'));
  expect((await app().request(friendUrl, { method: 'DELETE', headers: headers('delete-friend-data') }, env())).status).toBe(503);
  const retry = await app().request('/api/forms/form/submissions/answer/retry-effects?account_id=a', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }, env());
  expect(retry.status).toBe(409); expect((await retry.json() as any).error).toBe('この回答は削除中です');
});

it.each(['answer', 'friend'])('fences %s ownership reassignment during R2 deletion', async kind => {
  remove.mockImplementationOnce(async (keys: string[]) => {
    keys.forEach(key => objects.delete(key));
    if (kind === 'answer') sqlite.raw.exec("UPDATE form_submissions SET friend_id='x' WHERE id='answer'");
    else sqlite.raw.exec("UPDATE friends SET line_account_id='b' WHERE id='u'");
  });
  const response = await app().request(kind === 'answer' ? answerUrl : friendUrl,
    { method: 'DELETE', headers: headers(kind === 'answer' ? 'delete-form-response' : 'delete-friend-data') }, env());
  expect(response.status).toBe(503); expect(count('friends')).toBe(3); expect(count('form_submissions')).toBe(2); expect(count('form_submission_files')).toBe(2);
  expect(count('audit_events')).toBe(0);
});

it('retains all 13 tables, all amounts and other customers through failure, retry and replay; readers/CSV stay complete', async () => {
  const { seedDeletionRecords } = await import('../../../../packages/db/test/fixtures/customer-deletion.mjs');
  const { getClosedAccountSettlement, prepareAffiliateStatement, createAffiliateStatement, getAffiliatePayoutBatchExport, getAffiliateStatementReplay, getAffiliateStatementDownload, listAffiliateStatementsForSelf, createAffiliatePayoutBatch, consumePhotoOriginalDownload, claimPhotoNotificationDelivery, getBookingSalesSummary, requestPhotoAssessment } = await import('@line-crm/db');
  seedDeletionRecords(sqlite.raw, 'deleted', 'fixture-friend');
  seedDeletionRecords(sqlite.raw, 'kept', 'kept-friend');
  sqlite.raw.exec("UPDATE affiliate_settlements SET period_from='2025-10-01T00:00:00Z',period_to='2025-11-01T00:00:00Z' WHERE id='kept-0-settlement'");
  const tables=Object.keys(protectedRelations);
  const retained = () => Object.fromEntries(tables.map(t=>[t,sqlite.raw.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all() as Record<string,unknown>[]]));
  const before=retained();
  const ownTarget={kind:'friend_data' as const,id:'fixture-friend',friendId:'fixture-friend',accountId:'fixture-account',lineUserId:'LINE-fixture-friend'};
  sqlite.raw.exec("CREATE TRIGGER fail_del36b BEFORE DELETE ON friends WHEN OLD.id='fixture-friend' BEGIN SELECT RAISE(ABORT,'test'); END");
  await expect(deleteCustomerData(env(),ownTarget,'owner')).rejects.toMatchObject({status:503});
  expect(retained()).toEqual(before);
  expect(sqlite.raw.prepare("SELECT id FROM friends WHERE id='fixture-friend'").get()).toBeTruthy();
  sqlite.raw.exec('DROP TRIGGER fail_del36b');
  expect(await deleteCustomerData(env(),ownTarget,'owner')).toMatchObject({deleted:true,replayed:false});
  expect(await deleteCustomerData(env(),ownTarget,'owner')).toMatchObject({deleted:true,replayed:true});
  const after=retained();
  for(const [table,refs] of Object.entries(protectedRelations)) {
    expect(after[table]).toHaveLength(before[table].length);
    const columns=refs.filter(ref=>!['affiliates','affiliate_reward_entries','affiliate_adjustments'].includes(ref.parent)).flatMap(r=>r.columns.map(c=>c.column));
    for(let i=0;i<before[table].length;i++) {
      const old=before[table][i], now=after[table][i];
      const deleted=(old.id ?? old.token_hash as string).toString().startsWith('deleted-');
      for(const [column,value] of Object.entries(old)) {
        if(deleted && ['booking_payments','booking_audit_logs'].includes(table) && column==='customer_redacted_at') expect(now[column]).toEqual(expect.any(String));
        else if(deleted && table==='affiliate_payout_batch_lines' && ['bank_code','bank_name','branch_code','branch_name','account_number_encrypted','account_last4','account_holder_name'].includes(column)) expect(now[column]).toBe('');
        else if(deleted && table==='affiliate_statements' && column==='pdf_object_key') expect(now[column]).toBe(`affiliate-statements/redacted/${old.id}.pdf`);
        else if(deleted && table==='affiliate_statements' && column==='file_checksum') expect(now[column]).toMatch(/^[a-f0-9]{64}$/);
        else if(deleted && table==='affiliate_statements' && column==='snapshot_json') expect(JSON.parse(String(now[column]))).toMatchObject({affiliateName:'Synthetic',totalAmount:900});
        else if(deleted && columns.includes(column)) expect(now[column]).toBeNull();
        else expect(now[column]).toEqual(value);
      }
    }
    for(const amount of ['amount','amount_minor','total_amount_minor','paid_amount_minor']) {
      expect(after[table].reduce((n,r)=>n+Number(r[amount]??0),0)).toBe(before[table].reduce((n,r)=>n+Number(r[amount]??0),0));
    }
  }
  expect(sqlite.raw.prepare("SELECT id FROM friends WHERE id='kept-friend'").get()).toBeTruthy();
  expect(sqlite.raw.prepare("SELECT id FROM conversion_events WHERE id='kept-0-conversion'").get()).toBeTruthy();
  expect(sqlite.raw.pragma('foreign_key_check')).toEqual([]);
  const scope={tenantId:'fixture-tenant',lineAccountId:'fixture-account'};
  const resume=await getClosedAccountSettlement(sqlite.db,{...scope,periodFrom:'2026-10-01T00:00:00Z',periodTo:'2026-11-01T00:00:00Z'});
  expect(resume?.totalAmount).toBe(900);
  expect(resume?.affiliates).toEqual([expect.objectContaining({affiliateId:'deleted-0-affiliate',affiliateName:'削除済みの紹介者',amount:900,statementIssued:true})]);
  const snapshot=await prepareAffiliateStatement(sqlite.db,{...scope,settlementId:'deleted-0-settlement',affiliateId:'deleted-0-affiliate'});
  expect(snapshot).toMatchObject({affiliateName:'削除済みの紹介者',totalAmount:900,grossAmount:1000,deductionAmount:100,lineCount:2});
  expect(await createAffiliateStatement(sqlite.db,{...scope,snapshot:snapshot!,objectKey:'synthetic.pdf',checksum:'fake',idempotencyKey:'deleted-statement',requestFingerprint:'fake',actorId:'owner',expiresAt:'2999-01-01'})).toMatchObject({affiliateId:'deleted-0-affiliate',totalAmount:900});
  const replay=await getAffiliateStatementReplay(sqlite.db,{...scope,idempotencyKey:'deleted-statement'});
  expect(replay).toMatchObject({statement:{affiliateId:'deleted-0-affiliate'}});
  expect(await getAffiliateStatementDownload(sqlite.db,{...scope,affiliateId:'deleted-0-affiliate',statementId:replay!.statement.id})).toBeNull();
  expect(await listAffiliateStatementsForSelf(sqlite.db,{...scope,affiliateId:'deleted-0-affiliate'})).toEqual([]);
  expect(await getAffiliatePayoutBatchExport(sqlite.db,{...scope,batchId:'deleted-0-batch'})).toMatchObject({lines:[]});
  expect(await createAffiliatePayoutBatch(sqlite.db,{...scope,settlementId:'deleted-0-settlement',expectedVersion:1,idempotencyKey:'new-batch',requestFingerprint:'fake',actorId:'owner',bankFormat:'zengin_csv'})).toMatchObject({kind:'already_exists',batch:{id:'deleted-0-batch',state:'created'}});
  expect(sqlite.raw.prepare("SELECT COUNT(*) AS count FROM affiliate_payout_batches WHERE settlement_id='deleted-0-settlement'").get()).toEqual({count:1});
  const sales=await getBookingSalesSummary(sqlite.db,'fixture-account','2026-10-01','2026-11-01');
  expect(sales.total.paidRevenue).toBe(2000);
  expect(sales.menus).toContainEqual(expect.objectContaining({menu_name:'削除済みのお客さま',paidRevenue:1000}));
  expect(await requestPhotoAssessment(sqlite.db,{id:'replay-run',photoId:'deleted-0-photo',lineAccountId:'fixture-account',expectedVersion:1,actorId:'fixture-staff',idempotencyKey:'deleted-0',requestFingerprint:'deleted-0'})).toMatchObject({kind:'duplicate',run:{photoId:null,customerName:'削除済みのお客さま'}});
  expect(await consumePhotoOriginalDownload(sqlite.db,{tokenHash:'deleted-0-grant',lineAccountId:'fixture-account',actorId:'fixture-staff'})).toBeNull();
  expect(await claimPhotoNotificationDelivery(sqlite.db,{decisionId:'deleted-0-review',lineAccountId:'fixture-account',leaseId:'lease',leaseExpiresAt:'2999-01-01'})).toBeNull();
});

it('顧客削除は監査・会計の行と金額を残し、自由文と領収書とLINEのIDを消す', async () => {
  const { seedDeletionRecords } = await import('../../../../packages/db/test/fixtures/customer-deletion.mjs');
  seedDeletionRecords(sqlite.raw,'removed','fixture-friend'); seedDeletionRecords(sqlite.raw,'kept','other-friend');
  sqlite.raw.prepare("UPDATE booking_audit_logs SET before_json=?,after_json=?,reason='秘密の理由',actor_type='customer',actor_id='fixture-friend',actor_name='顧客名' WHERE id='removed-0-audit'")
    .run(JSON.stringify({status:'rejected',amount:1000,starts_at:'2026-10-10T01:00:00Z',staff_id:'fixture-staff',menu_id:'fixture-menu',notification_policy:{day_before:true,secret:'秘密'},customer_note:'秘密メモ',new_unknown_field:'秘密情報'}),JSON.stringify({status:'confirmed',internal_note:'内部メモ'}));
  sqlite.raw.exec(`UPDATE booking_payments SET receipt_url='https://example.test/private',action_reason='秘密の理由',actor_label='顧客名' WHERE id='removed-0-payment';
    INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret,tenant_id) VALUES('separate-account','Other','other-channel','fake','fake','fixture-tenant');
    INSERT INTO booking_audit_logs(id,booking_id,line_account_id,action,before_json,actor_type,actor_id,occurred_at) VALUES('separate-audit',NULL,'separate-account','updated','{"customer_note":"別アカウント"}','customer','fixture-friend','2026-01-01');
    INSERT INTO stripe_events(id,stripe_event_id,event_type,friend_id,amount,currency,metadata) VALUES('stripe-removed','evt-removed','paid','fixture-friend',1000,'JPY','{"line_friend_id":"fixture-friend","note":"秘密"}'),('stripe-kept','evt-kept','paid','other-friend',1000,'JPY','{"line_friend_id":"other-friend"}'),('stripe-mixed','evt-mixed','paid','other-friend',1000,'JPY','{"line_friend_id":"fixture-friend","plan":"x"}');
    INSERT INTO booking_payment_events(id,line_account_id,provider,provider_event_id,payment_id,provider_payment_id,kind,outcome,amount,currency,receipt_url,received_at) VALUES('payment-event-removed','fixture-account','stripe','event','removed-0-payment','pi','paid','paid',1000,'JPY','https://example.test/secret','2026-01-01');
    INSERT INTO booking_payment_refunds(id,payment_id,line_account_id,idempotency_key,amount,reason,actor_id,actor_label,notification_status,created_at) VALUES('refund-removed','removed-0-payment','fixture-account','r',100,'秘密理由','staff','顧客名','not_requested','2026-01-01');
    INSERT INTO booking_payment_booking_links(id,payment_id,line_account_id,booking_id,reason,actor_id,actor_label,created_at) VALUES('link-removed','removed-0-payment','fixture-account','removed-0-booking','秘密理由','staff','顧客名','2026-01-01');
    INSERT INTO booking_audit_logs(id,booking_id,booking_id_history,line_account_id,action,before_json,actor_type,actor_id,occurred_at) VALUES('history-removed',NULL,'removed-0-booking','fixture-account','updated','{"customer_note":"秘密"}','staff','fixture-staff','2026-01-01'),('actor-removed',NULL,NULL,'fixture-account','updated','{"internal_note":"秘密"}','customer','fixture-friend','2026-01-01');
    INSERT INTO booking_charges(id,booking_id,line_account_id,kind,amount,policy_snapshot_json,status,reason,created_at,updated_at) VALUES('charge-removed','removed-0-booking','fixture-account','cancellation_fee',100,'{"enabled":true,"noShowPercent":100,"version":1,"tiers":[{"beforeHours":24,"percent":50,"note":"秘密"}],"note":"秘密"}','waived','秘密理由','2026-01-01','2026-01-01');
    INSERT INTO booking_cancellation_events(id,charge_id,action,reason,created_at) VALUES('cancel-removed','charge-removed','waived','秘密理由','2026-01-01');`);
  await deleteCustomerData(env(),{kind:'friend_data',id:'fixture-friend',friendId:'fixture-friend',accountId:'fixture-account',lineUserId:'LINE-fixture-friend'},'owner');
  const audit=sqlite.raw.prepare("SELECT booking_id,action,before_json,after_json,reason,actor_id,actor_name FROM booking_audit_logs WHERE id='removed-0-audit'").get() as any;
  expect(audit).toMatchObject({booking_id:null,action:'created',reason:null,actor_id:null,actor_name:null});
  expect(JSON.parse(audit.before_json)).toEqual({status:'rejected',amount:1000,starts_at:'2026-10-10T01:00:00.000Z',staff_id:'fixture-staff',menu_id:'fixture-menu',notification_policy:{day_before:true}});
  expect(JSON.stringify(audit)).not.toMatch(/秘密|メモ|fixture-friend|顧客名/);
  expect(sqlite.raw.prepare("SELECT amount,receipt_url,action_reason,actor_label FROM booking_payments WHERE id='removed-0-payment'").get()).toEqual({amount:1000,receipt_url:null,action_reason:null,actor_label:null});
  expect(sqlite.raw.prepare("SELECT amount,receipt_url FROM booking_payment_events WHERE id='payment-event-removed'").get()).toEqual({amount:1000,receipt_url:null});
  expect(sqlite.raw.prepare("SELECT amount,reason,actor_label FROM booking_payment_refunds WHERE id='refund-removed'").get()).toEqual({amount:100,reason:'削除済み',actor_label:'削除済み'});
  expect(sqlite.raw.prepare("SELECT booking_id,reason,actor_label FROM booking_payment_booking_links WHERE id='link-removed'").get()).toEqual({booking_id:null,reason:'削除済み',actor_label:'削除済み'});
  expect(sqlite.raw.prepare("SELECT COUNT(*) n FROM booking_audit_logs WHERE id IN ('history-removed','actor-removed') AND (before_json LIKE '%秘密%' OR actor_id='fixture-friend')").get()).toEqual({n:0});
  expect(sqlite.raw.prepare("SELECT before_json,actor_id FROM booking_audit_logs WHERE id='separate-audit'").get()).toEqual({before_json:'{"customer_note":"別アカウント"}',actor_id:'fixture-friend'});
  expect(sqlite.raw.prepare("SELECT amount,reason FROM booking_charges WHERE id='charge-removed'").get()).toEqual({amount:100,reason:null});
  const charge=sqlite.raw.prepare("SELECT policy_snapshot_json FROM booking_charges WHERE id='charge-removed'").get() as {policy_snapshot_json:string};
  expect(JSON.parse(charge.policy_snapshot_json)).toEqual({enabled:true,noShowPercent:100,version:1,tiers:[{beforeHours:24,percent:50}]});
  expect(sqlite.raw.prepare("SELECT reason FROM booking_cancellation_events WHERE id='cancel-removed'").get()).toEqual({reason:null});
  expect(sqlite.raw.prepare("SELECT friend_id,amount,metadata FROM stripe_events WHERE id='stripe-removed'").get()).toEqual({friend_id:null,amount:1000,metadata:null});
  expect(sqlite.raw.prepare("SELECT friend_id,metadata FROM stripe_events WHERE id='stripe-kept'").get()).toMatchObject({friend_id:'other-friend',metadata:'{"line_friend_id":"other-friend"}'});
  expect(sqlite.raw.prepare("SELECT friend_id,metadata FROM stripe_events WHERE id='stripe-mixed'").get()).toEqual({friend_id:'other-friend',metadata:'{"plan":"x"}'});
});

it('削除後の決済通知で領収書URLやStripe metadataを書き戻さない', async () => {
  const { seedDeletionRecords } = await import('../../../../packages/db/test/fixtures/customer-deletion.mjs');
  const { receivePaymentEvent } = await import('../features/booking/booking-payment-events.js');
  const { createStripeEvent } = await import('@line-crm/db');
  seedDeletionRecords(sqlite.raw,'late','late-person');
  sqlite.raw.exec("UPDATE booking_payments SET provider='stripe',provider_payment_id='pi_late',status='pending' WHERE id='late-0-payment'");
  await deleteCustomerData(env(),{kind:'friend_data',id:'late-person',friendId:'late-person',accountId:'fixture-account',lineUserId:'LINE-late-person'},'owner');
  await receivePaymentEvent(sqlite.db,'stripe',{providerPaymentId:'pi_late',providerEventId:'evt-late',status:'paid',receiptUrl:'https://example.test/private'},'synthetic');
  const event=await createStripeEvent(sqlite.db,{stripeEventId:'stripe-late',eventType:'paid',friendId:'late-person',amount:1000,metadata:'{"line_friend_id":"late-person","note":"秘密"}'});
  expect(event).toMatchObject({friend_id:null,metadata:null,amount:1000});
  expect(sqlite.raw.prepare("SELECT receipt_url,amount FROM booking_payments WHERE id='late-0-payment'").get()).toEqual({receipt_url:null,amount:1000});
  expect(sqlite.raw.prepare("SELECT receipt_url FROM booking_payment_events WHERE provider_event_id='evt-late'").get()).toEqual({receipt_url:null});
});

it('削除後の返金は固定理由だけ許し、決済を別の予約に付け替えない', async () => {
  const { seedDeletionRecords } = await import('../../../../packages/db/test/fixtures/customer-deletion.mjs');
  const { simulatePaymentRefund,linkPaymentBooking } = await import('../features/booking/booking-payment-refunds.js');
  seedDeletionRecords(sqlite.raw,'removed','fixture-friend');seedDeletionRecords(sqlite.raw,'kept','other-friend');
  sqlite.raw.exec("UPDATE booking_payments SET provider='stripe',provider_payment_id='pi_test_removed' WHERE id='removed-0-payment'");
  await deleteCustomerData(env(),{kind:'friend_data',id:'fixture-friend',friendId:'fixture-friend',accountId:'fixture-account',lineUserId:'LINE-fixture-friend'},'owner');
  const payment=sqlite.raw.prepare("SELECT * FROM booking_payments WHERE id='removed-0-payment'").get() as any;
  const actor={id:'fixture-staff',name:'Synthetic'};
  await expect(simulatePaymentRefund(sqlite.db,payment,{reason:'秘密の理由',notifyLine:false,idempotencyKey:'one'},actor)).rejects.toMatchObject({code:'deleted_customer_reason_required'});
  const result=await simulatePaymentRefund(sqlite.db,payment,{reason:'削除済み',notifyLine:false,idempotencyKey:'two'},actor);
  expect(result.refund).toMatchObject({reason:'削除済み',amount:1000});
  await expect(linkPaymentBooking(sqlite.db,payment,'kept-0-booking','秘密の理由',actor)).rejects.toMatchObject({code:'payment_link_conflict'});
  expect(sqlite.raw.prepare("SELECT booking_id,action_reason,actor_label FROM booking_payments WHERE id='removed-0-payment'").get()).toEqual({booking_id:null,action_reason:null,actor_label:null});
});

it('匿名化の移行が未適用ならデータや画像を消す前に止める', async () => {
  const { seedDeletionRecords } = await import('../../../../packages/db/test/fixtures/customer-deletion.mjs');
  seedDeletionRecords(sqlite.raw,'missing','fixture-friend');
  sqlite.raw.exec('ALTER TABLE booking_payments DROP COLUMN customer_redacted_at');
  const remove=vi.fn();
  await expect(deleteCustomerData({...env(),IMAGES:{delete:remove}},{kind:'friend_data',id:'fixture-friend',friendId:'fixture-friend',accountId:'fixture-account',lineUserId:'LINE-fixture-friend'},'owner')).rejects.toMatchObject({code:'deletion_schema_approval_required'});
  expect(remove).not.toHaveBeenCalled();
  expect(sqlite.raw.prepare("SELECT id FROM bookings WHERE id='missing-0-booking'").get()).toBeTruthy();
});

it('対象顧客の予約に別アカウントのものが混ざると画像削除より前に範囲の不一致で止める', async () => {
  const { seedDeletionRecords } = await import('../../../../packages/db/test/fixtures/customer-deletion.mjs');
  seedDeletionRecords(sqlite.raw,'scope','fixture-friend');
  sqlite.raw.exec(`INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret,tenant_id) VALUES('another','Other','another-channel','fake','fake','fixture-tenant');
   INSERT INTO bookings(id,line_account_id,friend_id,staff_id,menu_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at)
   VALUES('cross-booking','another','fixture-friend','fixture-staff','fixture-menu','2030-01-01','2030-01-02','2030-01-02','confirmed',100,'2026-01-01')`);
  const remove=vi.fn();
  await expect(deleteCustomerData({...env(),IMAGES:{delete:remove}},{kind:'friend_data',id:'fixture-friend',friendId:'fixture-friend',accountId:'fixture-account',lineUserId:'LINE-fixture-friend'},'owner')).rejects.toMatchObject({status:409,code:'deletion_account_scope_conflict'});
  staff={...staff!,tenantId:'fixture-tenant'};
  const response=await app().request('/api/friends/fixture-friend/data',{method:'DELETE',headers:headers('delete-friend-data')},env());
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({code:'deletion_account_scope_conflict',error:'店舗の引き継ぎ記録を確認できません。管理者に記録の確認を依頼してください。'});
  expect(remove).not.toHaveBeenCalled();
  expect(sqlite.raw.prepare("SELECT id FROM bookings WHERE id='cross-booking'").get()).toBeTruthy();
});

it('refuses a partial schema before intent, R2 or customer data changes', async () => {
  sqlite.raw.exec(`DROP TRIGGER booking_payments_history_insert;
    DROP TRIGGER booking_payments_history_detach;
    ALTER TABLE booking_payments DROP COLUMN booking_id_history;`);
  const response=await app().request(friendUrl,{method:'DELETE',headers:headers('delete-friend-data')},env());
  expect(response.status).toBe(409);
  expect((await response.json() as any).code).toBe('deletion_schema_approval_required');
  expect(count('operation_audit')).toBe(0); expect(count('friends')).toBe(3); expect(remove).not.toHaveBeenCalled();
});

it('keeps two deleted customers separate in an existing CSV batch instead of merging NULL references', async () => {
  const { seedDeletionRecords } = await import('../../../../packages/db/test/fixtures/customer-deletion.mjs');
  const { getAffiliatePayoutBatchExport } = await import('@line-crm/db');
  seedDeletionRecords(sqlite.raw,'first','first-person');
  seedDeletionRecords(sqlite.raw,'second','second-person');
  sqlite.raw.exec("UPDATE affiliate_payout_batch_lines SET batch_id='first-0-batch' WHERE id='second-0-payout'; UPDATE affiliate_payout_batches SET total_amount_minor=1800,line_count=2 WHERE id='first-0-batch'");
  for(const id of ['first-person','second-person']) {
    await deleteCustomerData(env(),{kind:'friend_data',id,friendId:id,accountId:'fixture-account',lineUserId:`LINE-${id}`},'owner');
  }
  const exported=await getAffiliatePayoutBatchExport(sqlite.db,{tenantId:'fixture-tenant',lineAccountId:'fixture-account',batchId:'first-0-batch'});
  expect(exported?.lines).toEqual([]);
  const retained=sqlite.raw.prepare("SELECT affiliate_id,amount_minor FROM affiliate_payout_batch_lines WHERE batch_id='first-0-batch' ORDER BY affiliate_id").all();
  expect(retained).toEqual([{affiliate_id:'first-0-affiliate',amount_minor:900},{affiliate_id:'second-0-affiliate',amount_minor:900}]);
});

it('accepts a late payment result without recreating a deleted booking or adding another audit', async () => {
  const { seedDeletionRecords } = await import('../../../../packages/db/test/fixtures/customer-deletion.mjs');
  seedDeletionRecords(sqlite.raw,'late','late-person');
  sqlite.raw.exec("UPDATE booking_payments SET status='pending',provider_payment_id='synthetic-provider' WHERE id='late-0-payment'");
  await deleteCustomerData(env(),{kind:'friend_data',id:'late-person',friendId:'late-person',accountId:'fixture-account',lineUserId:'LINE-late-person'},'owner');
  expect(await applyPaidBookingPayment(sqlite.db,'synthetic-provider')).toEqual({duplicate:false});
  expect(await applyPaidBookingPayment(sqlite.db,'synthetic-provider')).toEqual({duplicate:true});
  expect(sqlite.raw.prepare("SELECT booking_id,status,amount FROM booking_payments WHERE id='late-0-payment'").get()).toEqual({booking_id:null,status:'paid',amount:1000});
  expect(count('bookings')).toBe(0); expect(count('booking_audit_logs')).toBe(1);
});


it.each(['before', 'after', 'rollback', 'three'])('引き継ぎ%sでも本人の予約だけ消し会計を匿名で残す', async stage => {
  const { seedDeletionRecords } = await import('../../../../packages/db/test/fixtures/customer-deletion.mjs');
  seedDeletionRecords(sqlite.raw, 'moved', 'fixture-friend');
  seedDeletionRecords(sqlite.raw, 'untouched', 'kept-friend');
  sqlite.raw.exec(`UPDATE booking_payments SET receipt_url='https://example.invalid/private',action_reason='private reason',actor_label='private name' WHERE id='moved-0-payment';
    UPDATE booking_audit_logs SET before_json='{"name":"private name","amount":1000}',reason='private reason',actor_name='private name' WHERE id='moved-0-audit';`);
  sqlite.raw.exec(`INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret,tenant_id) VALUES
    ('second','Second','second','fake','fake','fixture-tenant'),('third','Third','third','fake','fake','fixture-tenant');`);
  const { moveHandoverFriend } = await import('../services/account-handover-move.js');
  const move = async (from: string, to: string) => {
    const id = from + to;
    sqlite.raw.prepare("INSERT INTO account_handovers(id,from_account_id,to_account_id,code,code_expires_at,created_at,status) VALUES (?,?,?,?,?,'2026-12-01','executing')").run(id,from,to,id,'2099-01-01');
    expect(await moveHandoverFriend(sqlite.db,{handoverId:id,friendId:'fixture-friend',fromAccountId:from,toAccountId:to,targetFriendId:null})).toBe(true);
  };
  let accountId = 'fixture-account';
  if(stage !== 'before') { await move(accountId,'second'); accountId='second'; }
  if(stage === 'rollback') { sqlite.raw.exec("UPDATE account_handovers SET status='completed',completed_at=datetime('now') WHERE id='fixture-accountsecond'"); const {rollbackHandover}=await import('@line-crm/db'); expect(await rollbackHandover(sqlite.db,'fixture-accountsecond',{})).toMatchObject({ok:true}); accountId='fixture-account'; }
  if(stage === 'three') { await move(accountId,'third'); accountId='third'; }
  const kept = sqlite.raw.prepare("SELECT * FROM booking_payments WHERE id='untouched-0-payment'").get();
  await expect(deleteCustomerData(env(),{kind:'friend_data',id:'fixture-friend',friendId:'fixture-friend',accountId,lineUserId:'LINE-fixture-friend'},'owner')).resolves.toMatchObject({deleted:true});
  expect(sqlite.raw.prepare("SELECT id FROM bookings WHERE id='moved-0-booking'").get()).toBeUndefined();
  expect(sqlite.raw.prepare("SELECT id FROM friends WHERE id='fixture-friend'").get()).toBeUndefined();
  expect(sqlite.raw.prepare("SELECT amount,receipt_url,action_reason,actor_label FROM booking_payments WHERE id='moved-0-payment'").get()).toEqual({amount:1000,receipt_url:null,action_reason:null,actor_label:null});
  expect(sqlite.raw.prepare("SELECT before_json,reason,actor_name FROM booking_audit_logs WHERE id='moved-0-audit'").get()).toEqual({before_json:'{"amount":1000}',reason:null,actor_name:null});
  expect(sqlite.raw.prepare("SELECT * FROM booking_payments WHERE id='untouched-0-payment'").get()).toEqual(kept);
  expect(sqlite.raw.prepare("SELECT id FROM bookings WHERE id='untouched-0-booking'").get()).toBeTruthy();
});
it('支払済みPDFの再作成に失敗したらDBの消去を確定せず再試行できる',async()=>{
 const {seedDeletionRecords}=await import('../../../../packages/db/test/fixtures/customer-deletion.mjs');
 seedDeletionRecords(sqlite.raw,'pdf-retry','pdf-retry-friend');
 const target={kind:'friend_data' as const,id:'pdf-retry-friend',friendId:'pdf-retry-friend',accountId:'fixture-account',lineUserId:'LINE-pdf-retry-friend'};
 const before=sqlite.raw.prepare("SELECT * FROM affiliate_statements WHERE id='pdf-retry-0-statement'").get();
 await expect(deleteCustomerData({...env(),IMAGES:{delete:env().IMAGES!.delete,put:vi.fn(async()=>{throw new Error('storage unavailable');})}},target,'owner')).rejects.toMatchObject({status:503});
 expect(sqlite.raw.prepare("SELECT * FROM affiliate_statements WHERE id='pdf-retry-0-statement'").get()).toEqual(before);
 expect(sqlite.raw.prepare("SELECT id FROM friends WHERE id='pdf-retry-friend'").get()).toBeTruthy();
 expect(await deleteCustomerData(env(),target,'owner')).toMatchObject({deleted:true,replayed:false});
 expect(sqlite.raw.prepare("SELECT pdf_object_key FROM affiliate_statements WHERE id='pdf-retry-0-statement'").get()).toEqual({pdf_object_key:'affiliate-statements/redacted/pdf-retry-0-statement.pdf'});
});

it('作成済みの銀行用ファイルも消し、金額と振込結果は残す',async()=>{
 const {seedDeletionRecords}=await import('../../../../packages/db/test/fixtures/customer-deletion.mjs');
 seedDeletionRecords(sqlite.raw,'bank-file','bank-file-friend');
 sqlite.raw.exec("UPDATE affiliate_payout_batches SET export_object_key='bank-private.csv',download_token_hash='private-token',state='imported' WHERE id='bank-file-0-batch'");
 await deleteCustomerData(env(),{kind:'friend_data',id:'bank-file-friend',friendId:'bank-file-friend',accountId:'fixture-account',lineUserId:'LINE-bank-file-friend'},'owner');
 expect(remove.mock.calls.flat(2)).toContain('bank-private.csv');
 expect(sqlite.raw.prepare("SELECT total_amount_minor,state,export_object_key,download_token_hash FROM affiliate_payout_batches WHERE id='bank-file-0-batch'").get()).toEqual({total_amount_minor:900,state:'imported',export_object_key:null,download_token_hash:null});
 expect(sqlite.raw.prepare("SELECT paid_amount_minor,result FROM affiliate_payout_results WHERE id='bank-file-0-result'").get()).toEqual({paid_amount_minor:900,result:'paid'});
});

it('外部連携の本人情報で止まった場合は管理者への確認を案内する',async()=>{
 sqlite.raw.prepare("INSERT INTO webhook_interaction_logs(id,line_account_id,direction,webhook_name,event_type,trigger_summary,status,request_body_json,idempotency_key,started_at,created_at) VALUES('mixed','a','outgoing','hook','event','summary','pending',?,'key','now','now')").run(JSON.stringify({friendId:'u',people:['v']}));
 const response=await app().request(friendUrl,{method:'DELETE',headers:headers('delete-friend-data')},env());
 expect(response.status).toBe(409);
 expect(await response.json()).toMatchObject({code:'deletion_unclassified_personal_data',error:'外部連携を送信中です。少し待ってから、もう一度お試しください。受信口の中継は最大24時間お待ちください。'});
 expect(remove).not.toHaveBeenCalled();expect(sqlite.raw.prepare("SELECT id FROM friends WHERE id='u'").get()).toBeTruthy();
});
it('未完了の飲食の支払いは待機ではなく担当者への確認を案内する',async()=>{
 sqlite.raw.exec(`INSERT INTO rt_organizations(id,account_id,name,tenant_id) VALUES('payorg','a','Synthetic','t');
 INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('paystore','payorg','Synthetic','paystore','a');
 INSERT INTO rt_reservations(id,store_id,source,customer_name,line_uid,guest_count,starts_at,ends_at,status) VALUES('payreservation','paystore','line','Synthetic','LINE-private',2,'2030-01-01','2030-01-02','visited');
 INSERT INTO restaurant_reservation_payments(id,line_account_id,tenant_id,store_id,reservation_id,reservation_id_history,friend_id,connected_account,connection_identity,amount_total,deposit_amount,balance_due,policy_snapshot_json,course_snapshot_json,reservation_snapshot_json,policy_version,reservation_revision,hold_until,status,request_key,request_json,created_at,updated_at)
 VALUES('paypending','a','t','paystore','payreservation','payreservation','u','ca','ci',1000,1000,0,'{}','{}','{}',1,1,'2099-01-01','pending','payrequest','{}','now','now');`);
 const response=await app().request(friendUrl,{method:'DELETE',headers:headers('delete-friend-data')},env());
 expect(response.status).toBe(409);
 expect(await response.json()).toMatchObject({code:'deletion_restaurant_payment_pending',error:'飲食の支払いが未完了です。担当者に支払い状況の確認を依頼してください。'});
 expect(remove).not.toHaveBeenCalled();
});

function shoppingFee(status = 'queued', age = '-1 hour') {
 sqlite.raw.exec(`INSERT INTO shopping_connections(id,organization_id,account_id,shop_domain,shop_name,created_by,created_at,updated_at) VALUES('shop','t','a','s.myshopify.com','見本','o','now','now');
 INSERT INTO shopping_customers(ref,connection_id,friend_id,created_at,updated_at) VALUES('buyer','shop','u','now','now');
 INSERT INTO shopping_orders(connection_id,order_id,customer_ref,order_number,attempt,awaiting_payment,created_at) VALUES('shop','order','buyer','1','a',0,'now');`);
 sqlite.raw.prepare("INSERT INTO shopping_events(id,connection_id,order_id,kind,status,next_at,created_at) VALUES('fee','shop','order','fee',?,'now',strftime('%Y-%m-%dT%H:%M:%fZ','now',?))").run(status,age);
}
it('ショッピングの利用料の請求が終わるまでは、注文の記録と本人を消さない',async()=>{
 shoppingFee();document('fee-file','answer');
 const erase=()=>app().request(friendUrl,{method:'DELETE',headers:headers('delete-friend-data')},env());
 const response=await erase();
 expect(response.status).toBe(409);expect(remove).not.toHaveBeenCalled();
 expect(await response.json()).toMatchObject({code:'deletion_shopping_fee_pending',error:expect.stringContaining('少し待ってから')});
 expect([count('shopping_events'),count('shopping_orders')]).toEqual([1,1]);
 sqlite.raw.exec("UPDATE shopping_events SET status='done'");
 expect((await erase()).status).toBe(200);
 expect([count('shopping_events'),count('shopping_orders')]).toEqual([0,0]);
});
it.each([['done','-1 hour'],['failed','-1 hour'],['queued','-8 days']])('終わった利用料と期限を過ぎた利用料では削除を止めない %s %s',async(status,age)=>{
 shoppingFee(status,age);
 expect((await app().request(friendUrl,{method:'DELETE',headers:headers('delete-friend-data')},env())).status).toBe(200);
});
it('削除の途中で利用料の請求が入った時も、注文の記録を残して止める',async()=>{
 shoppingFee('done');
 const bindings=env(),batch=sqlite.db.batch.bind(sqlite.db);
 bindings.DB=new Proxy(sqlite.db,{get(target,key){
  if(key==='batch')return async(statements:D1PreparedStatement[])=>{ if(statements.length>10)sqlite.raw.exec("UPDATE shopping_events SET status='queued'"); return batch(statements); };
  const value=Reflect.get(target,key); return typeof value==='function'?value.bind(target):value;
 }});
 const response=await app().request(friendUrl,{method:'DELETE',headers:headers('delete-friend-data')},bindings);
 expect(response.status).toBe(409);
 expect(await response.json()).toMatchObject({code:'deletion_shopping_fee_pending'});
 expect([count('shopping_events'),count('friends')]).toEqual([1,3]);
});

it('旧店に同じ本人がいる場合は先に削除する店を案内する',async()=>{
 sqlite.raw.exec("INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret,tenant_id) VALUES('old','Old','old','x','x','t')");
 sqlite.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('old-u','musubo-scope:old-u:LINE-private','old')");
 sqlite.raw.exec("INSERT INTO account_handovers(id,from_account_id,to_account_id,code,code_expires_at,created_at,status) VALUES('h','old','a','h','2099','now','completed')");
 sqlite.raw.exec("INSERT INTO account_handover_moves(handover_id,friend_id,from_account_id,to_account_id,tenant_id,moved_at) VALUES('h','u','old','a','t','now')");
 const response=await app().request(friendUrl,{method:'DELETE',headers:headers('delete-friend-data')},env());
 expect(response.status).toBe(409);
 expect(await response.json()).toMatchObject({error:'前の店にも同じお客さまがいます。そちらを先に削除してください'});
 expect(remove).not.toHaveBeenCalled();
});
