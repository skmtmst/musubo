import { readFileSync } from 'node:fs';
import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteCustomerData } from './customer-data-deletion.js';
import { CUSTOMER_WORKFLOW_WAIT_MS, redactCustomerWorkflows } from './customer-workflow-redaction.js';
import {upsertFriend,claimWorkflowStep} from '@line-crm/db';
import { cleanupDeliveryOrphans } from './delivery-orphan-cleanup.js';

let mf: Miniflare;
let native: Awaited<ReturnType<Miniflare['getD1Database']>>;
let sequence = 0;
let friendId: string, submissionId: string, scanId: string, fileId: string;
let remove: ReturnType<typeof vi.fn<(keys: string | string[]) => Promise<void>>>;
const db = () => native as unknown as D1Database;
const target = (kind: 'friend_data' | 'form_response') => ({ kind, id: kind === 'friend_data' ? friendId : submissionId,
  friendId, accountId: 'account', formId: 'form', lineUserId: `LINE-${friendId}` });
const env = () => ({ DB: db(), IMAGES: { delete: remove } });

describe('local workerd D1 binding', () => {
  beforeAll(async () => {
    mf = new Miniflare({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'] });
    native = await mf.getD1Database('DB');
    const sql = readFileSync(new URL('../../../../packages/db/bootstrap.sql', import.meta.url), 'utf8');
    // 実 D1 相当の既存試験と同じ正規化済み bootstrap 分割を使う。
    const statements = sql.split('\n').filter(line => !line.trimStart().startsWith('--')).reduce<string[]>((result, line) => {
      result[result.length - 1] += `\n${line}`;
      if (line.trimEnd().endsWith(';')) result.push('');
      return result;
    }, ['']).map(statement => statement.trim()).filter(Boolean);
    for (let offset = 0; offset < statements.length; offset += 50) await native.batch(statements.slice(offset, offset + 50).map(statement => native.prepare(statement)));
    await native.batch([
      native.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret) VALUES ('account','A','channel','token','secret')"),
      native.prepare("INSERT INTO friends(id,line_user_id,line_account_id) VALUES ('other','LINE-other','account')"),
      native.prepare("INSERT INTO forms(id,name,fields) VALUES ('form','F','[]')"),
    ]);
  }, 120_000);
  afterAll(async () => { await mf?.dispose(); });
  beforeEach(async () => {
    sequence++; friendId = `friend-${sequence}`; submissionId = `submission-${sequence}`; scanId = `scan-${sequence}`; fileId = `file-${sequence}`;
    remove = vi.fn(async () => {});
    await native.batch([
      native.prepare('INSERT INTO friends(id,line_user_id,line_account_id) VALUES (?,?,?)').bind(friendId, `LINE-${friendId}`, 'account'),
      native.prepare('INSERT INTO form_submissions(id,form_id,friend_id,data) VALUES (?,?,?,?)').bind(submissionId, 'form', friendId, '{"private":"customer body"}'),
      native.prepare('INSERT INTO media_file_scans(id,line_account_id,subject_kind,subject_id,filename,mime_type,size_bytes,status) VALUES (?,?,?,?,?,?,?,?)').bind(scanId, 'account', 'form_file', `private/${fileId}`, 'private-name.pdf', 'application/pdf', 10, 'clean'),
      native.prepare('INSERT INTO form_submission_files(id,line_account_id,form_id,block_id,friend_id,submission_id,file_kind,side,r2_key,filename,mime_type,size_bytes,scan_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(fileId, 'account', 'form', 'block', friendId, submissionId, 'identity', 'single', `private/${fileId}`, 'private-name.pdf', 'application/pdf', 10, scanId, 'now'),
    ]);
  });
  it('deletes answer, object, scan and audit atomically and replays once', async () => {
    expect(await deleteCustomerData(env(), target('form_response'), 'owner')).toMatchObject({ deleted: true, replayed: false });
    expect(await native.prepare('SELECT id FROM form_submissions WHERE id=?').bind(submissionId).first()).toBeNull();
    expect(await native.prepare('SELECT id FROM media_file_scans WHERE id=?').bind(scanId).first()).toBeNull();
    expect(await native.prepare('SELECT id FROM friends WHERE id=?').bind(friendId).first()).toBeTruthy();
    const audit = await native.prepare('SELECT * FROM audit_events WHERE source_id=?').bind(`customer-delete:form_response:${submissionId}`).first();
    expect(audit).toMatchObject({ actor_principal_id: 'owner', action: 'customer.form_response.deleted', result: 'success' });
    expect(JSON.stringify(audit)).not.toMatch(/customer body|private-name|LINE-/);
    expect(await deleteCustomerData(env(), target('form_response'), 'owner')).toMatchObject({ replayed: true });
    expect(remove).toHaveBeenCalledExactlyOnceWith([`private/${fileId}`]);
  }, 30_000);
  it('引き継ぎ後の本人削除をD1の取引で完了する',async()=>{
    const old='old-'+friendId, h='h-'+friendId;
    await native.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret) VALUES(?,'old',?,'x','x')").bind(old,old).run();
    await native.prepare("INSERT INTO account_handovers(id,from_account_id,to_account_id,code,code_expires_at,created_at,status) VALUES(?,?, 'account',?,'2099','2026','completed')").bind(h,old,h).run();
    await native.prepare("INSERT INTO account_handover_moves(handover_id,friend_id,from_account_id,to_account_id,tenant_id,moved_at) VALUES(?,?,?,'account','00000000-0000-4000-8000-000000000001','now')").bind(h,friendId,old).run();
    await native.prepare("INSERT INTO webhook_interaction_logs(id,line_account_id,direction,webhook_name,event_type,trigger_summary,status,request_body_json,idempotency_key,started_at,created_at) VALUES(?,?,'outgoing','w','message_received','x','succeeded',?,'k','now','now')").bind(h,old,JSON.stringify({data:{friendId}})).run();
    await expect(deleteCustomerData(env(),target('friend_data'),'owner')).resolves.toMatchObject({deleted:true});
    expect(await native.prepare('SELECT request_body_json FROM webhook_interaction_logs WHERE id=?').bind(h).first()).toEqual({request_body_json:null});
    expect(await native.prepare('SELECT id FROM friends WHERE id=?').bind(friendId).first()).toBeNull();
  },30000);
  it('native D1でも実作成したscope付き友だちの予約を公開UIDで匿名化する', async () => {
    const uid=`U-native-${friendId}`;
    const owner=await upsertFriend(db(),{lineAccountId:'account',lineUserId:uid});
    await native.prepare("INSERT OR IGNORE INTO rt_organizations(id,account_id,name) VALUES ('native-org','account','Synthetic')").run();
    await native.prepare("INSERT OR IGNORE INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES ('native-store','native-org','Synthetic','native','account')").run();
    await native.prepare(`INSERT INTO rt_reservations(id,store_id,source,customer_name,customer_phone,line_uid,guest_count,staff_memo,starts_at,ends_at)
      VALUES (?,'native-store','line','Synthetic','09000000000',?,2,'店内メモの文','2030-01-01','2030-01-02')`).bind(owner.id,uid).run();
    await deleteCustomerData(env(),{kind:'friend_data',id:owner.id,friendId:owner.id,accountId:'account',lineUserId:owner.line_user_id},'owner');
    expect(await native.prepare('SELECT id FROM friends WHERE id=?').bind(owner.id).first()).toBeNull();
    expect(await native.prepare('SELECT customer_anonymized,line_uid,customer_phone,staff_memo FROM rt_reservations WHERE id=?').bind(owner.id).first())
      .toEqual({customer_anonymized:1,line_uid:null,customer_phone:null,staff_memo:null});
  },30_000);
  it('executes the full friend relation graph with D1 numbered bindings', async () => {
    await native.batch([
      native.prepare("INSERT INTO ec_auto_line_live_intents(id,account_id,kind,occurrence_key,friend_id,product_id,due_at,payload_json,created_at,updated_at) VALUES(?, 'account','cart','event',?,'product','2026-11-19T00:00:00Z','[]','now','now')").bind(`intent-${friendId}`,friendId),
      native.prepare("INSERT INTO ec_auto_line_live_intents(id,account_id,kind,occurrence_key,friend_id,product_id,due_at,payload_json,created_at,updated_at) VALUES('intent-other','account','cart','event','other','product','2026-11-19T00:00:00Z','[]','now','now')"),
    ]);
    expect(await deleteCustomerData(env(), target('friend_data'), 'owner')).toMatchObject({ deleted: true });
    expect(await native.prepare('SELECT id FROM friends WHERE id=?').bind(friendId).first()).toBeNull();
    expect(await native.prepare("SELECT id FROM friends WHERE id='other'").first()).toBeTruthy();
    expect(await native.prepare('SELECT id FROM ec_auto_line_live_intents WHERE id=?').bind(`intent-${friendId}`).first()).toBeNull();
    expect(await native.prepare("SELECT id FROM ec_auto_line_live_intents WHERE id='intent-other'").first()).toBeTruthy();
    expect(await native.prepare('SELECT id FROM form_submission_files WHERE id=?').bind(fileId).first()).toBeNull();
    expect(remove).toHaveBeenCalledExactlyOnceWith([`private/${fileId}`]);
  }, 30_000);
  it('実際の作成関数のscope付き友だちを公開UIDで削除し、他店の同UIDは残す', async () => {
    const uid=`U-scoped-${friendId}`;
    await native.prepare("INSERT OR IGNORE INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret) VALUES ('second','Second','second','token','secret')").run();
    const friend=await upsertFriend(db(),{lineUserId:uid,lineAccountId:'account'});
    const other=await upsertFriend(db(),{lineUserId:uid,lineAccountId:'second'});
    expect(await native.prepare('SELECT line_user_id FROM friends WHERE id=?').bind(friend.id).first()).toEqual({line_user_id:`musubo-scope:${friend.id}:${uid}`});
    await native.prepare(`INSERT INTO workflow_steps(scope_id,process_kind,subject_id,step_key,status,retry_key,input_json,created_at,updated_at)
      VALUES ('line:account','booking_line_delivery',?,'send','pending','key',?,1,1)`)
      .bind(friend.id,JSON.stringify({snapshot:{to:uid,body:'private'}})).run();
    await deleteCustomerData(env(),{kind:'friend_data',id:friend.id,friendId:friend.id,accountId:'account',lineUserId:friend.line_user_id},'owner');
    expect(await native.prepare('SELECT id FROM friends WHERE id=?').bind(friend.id).first()).toBeNull();
    expect(await native.prepare('SELECT id FROM friends WHERE id=?').bind(other.id).first()).toBeTruthy();
    expect(await native.prepare('SELECT status,input_json FROM workflow_steps WHERE subject_id=?').bind(friend.id).first())
      .toEqual({status:'canceled',input_json:'{"redacted":true}'});
  },30_000);
  it('顧客削除で未送信と完了を匿名化し、送信中と結果不明は結果または期限を待つ', async () => {
    const now=Date.now();
    for (const status of ['pending','failed','succeeded','unknown','running']) {
      await native.prepare(`INSERT INTO workflow_steps(scope_id,process_kind,subject_id,step_key,status,lease_owner,lease_expires_at,
        retry_key,input_json,result_json,created_at,updated_at) VALUES ('line:account','tracked_click',?,'__run',?,?,?,?,?,?,?,?)`)
        .bind(`${friendId}-${status}`,status,status==='running'?'owner':null,status==='running'?now+60_000:null,
          `retry-${status}`,JSON.stringify({friendId,private:'body'}),JSON.stringify({requestId:'request_1',private:'result'}),now,now).run();
    }
    await native.prepare(`INSERT INTO workflow_steps(scope_id,process_kind,subject_id,step_key,status,retry_key,input_json,created_at,updated_at)
      VALUES ('line:account','tracked_click',?,'__run','pending','other',?,?,?)`)
      .bind(`${friendId}-other`,JSON.stringify({friendId:'other',private:'other body'}),now,now).run();
    await deleteCustomerData(env(), target('friend_data'), 'owner');
    const rows=(await native.prepare('SELECT subject_id,status,input_json,customer_redaction_requested_at FROM workflow_steps WHERE subject_id LIKE ?')
      .bind(`${friendId}-%`).all<{subject_id:string;status:string;input_json:string;customer_redaction_requested_at:number|null}>()).results;
    const byStatus=new Map(rows.map(row=>[row.subject_id.slice(friendId.length+1),row]));
    expect(byStatus.get('pending')).toMatchObject({status:'canceled',input_json:'{"redacted":true}'});
    expect(byStatus.get('failed')).toMatchObject({status:'canceled',input_json:'{"redacted":true}'});
    expect(byStatus.get('succeeded')).toMatchObject({status:'canceled',input_json:'{"redacted":true}'});
    expect(byStatus.get('unknown')).toMatchObject({status:'unknown'});
    expect(byStatus.get('running')).toMatchObject({status:'running'});
    expect(byStatus.get('other')).toMatchObject({status:'pending',customer_redaction_requested_at:null});
    await native.prepare("UPDATE workflow_steps SET status='succeeded',lease_owner=NULL,lease_expires_at=NULL WHERE subject_id=?")
      .bind(`${friendId}-running`).run();
    const requested=byStatus.get('unknown')!.customer_redaction_requested_at!;
    expect(await redactCustomerWorkflows(db(),requested+1)).toBe(1);
    expect(await redactCustomerWorkflows(db(),requested+CUSTOMER_WORKFLOW_WAIT_MS)).toBe(1);
    const redacted=await native.prepare('SELECT status,input_json,result_json FROM workflow_steps WHERE subject_id=?').bind(`${friendId}-unknown`).first();
    expect(redacted).toMatchObject({status:'canceled',input_json:'{"redacted":true}',result_json:'{"redacted":true,"previousStatus":"unknown","requestId":"request_1"}'});
    expect(await claimWorkflowStep(db(),{scopeId:'line:account',processKind:'tracked_click',subjectId:`${friendId}-unknown`,stepKey:'__run'})).toBeNull();
    const journal=await native.prepare('SELECT detail_json FROM operation_audit WHERE id=?').bind(`customer-delete:friend_data:${friendId}`).first<{detail_json:string}>();
    const detail=JSON.parse(journal!.detail_json);
    expect(detail.recipientDigest).toBeUndefined();
    expect(detail.workflowPendingAtDeletion).toBe(2);
    await redactCustomerWorkflows(db(),Date.parse(detail.completedAt)+CUSTOMER_WORKFLOW_WAIT_MS+300_001);
    const cleaned=await native.prepare('SELECT detail_json FROM operation_audit WHERE id=?').bind(`customer-delete:friend_data:${friendId}`).first<{detail_json:string}>();
    expect(JSON.parse(cleaned!.detail_json).recipientDigest).toBeUndefined();
  },30_000);
  it('削除受付とR2削除の間に本人の新しい送信工程を作らせない',async()=>{
    remove.mockImplementation(async()=>{
      const create=() => native.prepare(`INSERT INTO workflow_steps(scope_id,process_kind,subject_id,step_key,status,retry_key,input_json,created_at,updated_at)
        VALUES ('line:account','tracked_click',?,'__run','pending','key',?,?,?)`);
      await expect(create().bind(`${friendId}-race`,JSON.stringify({friendId}),Date.now(),Date.now()).run()).rejects.toThrow();
      await create().bind(`${friendId}-other-race`,JSON.stringify({friendId:'other'}),Date.now(),Date.now()).run();
    });
    await deleteCustomerData(env(),target('friend_data'),'owner');
    expect(await native.prepare('SELECT subject_id FROM workflow_steps WHERE subject_id=?').bind(`${friendId}-race`).first()).toBeNull();
    expect(await native.prepare('SELECT subject_id FROM workflow_steps WHERE subject_id=?').bind(`${friendId}-other-race`).first()).toBeTruthy();
  },30_000);
  it('本人と確実に結び付くイベントだけを匿名化し、複数宛先のイベントは残す',async()=>{
    const now=Date.now(),recipient=`LINE-${friendId}`;
    const insert=(kind:string,subject:string,key:string,input:unknown)=>native.prepare(`INSERT INTO workflow_steps
      (scope_id,process_kind,subject_id,step_key,status,retry_key,input_json,created_at,updated_at)
      VALUES ('line:account',?,?,?,'pending',?,?,?,?)`).bind(kind,subject,key,`${subject}-${key}`,JSON.stringify(input),now,now);
    const research=JSON.stringify(['asset',1,friendId,'0','single']);
    await native.batch([
      insert('research_tap',research,'__run',{label:'private answer'}),
      insert('line_event',`${friendId}-single`,'__run',{eventType:'message'}),
      insert('line_event',`${friendId}-single`,'line:reply:0',{to:recipient,messages:['private']}),
      insert('line_event',`${friendId}-multi`,'__run',{eventType:'message'}),
      insert('line_event',`${friendId}-multi`,'line:one:0',{to:recipient,messages:['private']}),
      insert('line_event',`${friendId}-multi`,'line:two:0',{to:'LINE-other',messages:['other']}),
    ]);
    await deleteCustomerData(env(),target('friend_data'),'owner');
    const selected=await native.prepare('SELECT status,input_json FROM workflow_steps WHERE process_kind=? AND subject_id=?').bind('research_tap',research).first();
    expect(selected).toEqual({status:'canceled',input_json:'{"redacted":true}'});
    const single=await native.prepare('SELECT status FROM workflow_steps WHERE subject_id=?').bind(`${friendId}-single`).all<{status:string}>();
    expect(single.results.map(row=>row.status)).toEqual(['canceled','canceled']);
    const multi=await native.prepare('SELECT step_key,status,input_json FROM workflow_steps WHERE subject_id=? ORDER BY step_key')
      .bind(`${friendId}-multi`).all<{step_key:string;status:string;input_json:string}>();
    expect(multi.results).toEqual([
      {step_key:'__run',status:'pending',input_json:'{"eventType":"message"}'},
      {step_key:'line:one:0',status:'canceled',input_json:'{"redacted":true}'},
      {step_key:'line:two:0',status:'pending',input_json:'{"to":"LINE-other","messages":["other"]}'},
    ]);
  },30_000);
  it('アカウントと友だちが一致する決済関連とその受信だけを匿名化する',async()=>{
    const now=Date.now();
    const insert=(kind:string,subject:string,key:string,input:unknown)=>native.prepare(`INSERT INTO workflow_steps
      (scope_id,process_kind,subject_id,step_key,status,retry_key,input_json,created_at,updated_at)
      VALUES ('stripe-test:acct',?,?,?,'pending',?,?,?,?)`).bind(kind,subject,key,subject,JSON.stringify(input),now,now);
    await native.batch([
      insert('booking_stripe_object','in_1','binding',{accountId:'account',friendId,customerId:'cus_private'}),
      insert('booking_stripe_webhook','event-1','apply',{retentionAccountId:'account',event:{type:'invoice.paid',created:123,object:{id:'in_1',kind:'invoice',amount:500,currency:'jpy',customer:'cus_private'}}}),
      insert('booking_stripe_webhook','event-3','apply',{retentionAccountId:'account',event:{type:'invoice.paid',created:124,object:{id:'in_1',kind:'invoice',amount:600,currency:'jpy',customer:'cus_private'}}}),
      insert('booking_stripe_object','invoice-2','binding',{accountId:'account',friendId:'other',customerId:'cus_other'}),
      insert('booking_stripe_webhook','event-2','apply',{retentionAccountId:'account',event:{object:{id:'invoice-2',customer:'cus_other'}}}),
      insert('booking_stripe_object','invoice-4','binding',{accountId:'other-account',friendId,customerId:'cus_other_account'}),
      insert('booking_stripe_webhook','event-4','apply',{retentionAccountId:'other-account',event:{object:{id:'invoice-4',customer:'cus_other_account'}}}),
    ]);
    await native.prepare("UPDATE workflow_steps SET status='unknown' WHERE subject_id='event-3'").run();
    await deleteCustomerData(env(),target('friend_data'),'owner');
    for(const id of ['in_1','event-1']){
      const row=await native.prepare('SELECT status,input_json FROM workflow_steps WHERE subject_id=?').bind(id).first<{status:string;input_json:string}>();
      expect(row?.status).toBe('canceled');
      expect(JSON.parse(row!.input_json)).toMatchObject({redacted:true});
      expect(row!.input_json).not.toContain('cus_private');
    }
    const receipt=await native.prepare('SELECT result_json FROM workflow_steps WHERE subject_id=?').bind('event-1').first<{result_json:string}>();
    expect(JSON.parse(receipt!.result_json)).toMatchObject({accounting:{eventType:'invoice.paid',objectId:'in_1',amount:500,currency:'jpy'}});
    expect(receipt!.result_json).not.toContain('cus_private');
    const waiting=await native.prepare("SELECT status,customer_redaction_requested_at FROM workflow_steps WHERE subject_id='event-3'").first<{status:string;customer_redaction_requested_at:number}>();
    expect(waiting?.status).toBe('unknown');
    await redactCustomerWorkflows(db(),waiting!.customer_redaction_requested_at+CUSTOMER_WORKFLOW_WAIT_MS);
    const later=await native.prepare("SELECT input_json,result_json FROM workflow_steps WHERE subject_id='event-3'").first<{input_json:string;result_json:string}>();
    expect(JSON.parse(later!.input_json)).toMatchObject({redacted:true,retentionAccountId:'account'});
    expect(later!.input_json).not.toContain('cus_private');
    expect(JSON.parse(later!.result_json)).toMatchObject({previousStatus:'unknown',accounting:{objectId:'in_1',amount:600}});
    expect(later!.result_json).not.toContain('cus_private');
    for(const id of ['invoice-2','event-2','invoice-4','event-4'])expect(await native.prepare('SELECT status FROM workflow_steps WHERE subject_id=?').bind(id).first())
      .toEqual({status:'pending'});
  },30_000);
  it('deletes delivery order items together with the matching friend order', async () => {
    await native.batch([
      native.prepare("INSERT INTO rt_delivery_orders(id,account_id,store_id,service,external_order_id,order_number,received_at,friend_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)").bind('order-'+friendId,'account','store','line','external-'+friendId,'1',1,friendId,1,1),
      native.prepare("INSERT INTO rt_delivery_order_items(id,order_id,name,note,created_at) VALUES (?,?,?,?,?)").bind('item-'+friendId,'order-'+friendId,'private name','private note',1),
      native.prepare("INSERT INTO rt_delivery_orders(id,account_id,store_id,service,external_order_id,order_number,received_at,friend_id,created_at,updated_at) VALUES ('other-order','account','store','line','other-order','2',1,'other',1,1)"),
      native.prepare("INSERT INTO rt_delivery_order_items(id,order_id,name,created_at) VALUES ('other-item','other-order','other',1)"),
    ]);
    await deleteCustomerData(env(), target('friend_data'), 'owner');
    expect(await native.prepare('SELECT id FROM rt_delivery_order_items WHERE id=?').bind('item-'+friendId).first()).toBeNull();
    expect(await native.prepare("SELECT id FROM rt_delivery_order_items WHERE id='other-item'").first()).toBeTruthy();
  }, 30_000);
  it('audits only the count of orphans atomically on a native D1 binding', async () => {
    await native.prepare("INSERT INTO rt_delivery_order_items(id,order_id,name,note,created_at) VALUES ('orphan-native','absent','private','private note',1)").run();
    expect(await cleanupDeliveryOrphans(db())).toBe(1);
    expect(await cleanupDeliveryOrphans(db())).toBe(0);
    const audits = await native.prepare("SELECT after_json FROM audit_events WHERE action='privacy.delivery_orphans.cleaned'").all();
    expect(audits.results).toEqual([{after_json:'{\"deletedRows\":1}'}]);
  }, 30_000);
  it('rolls D1 batch back on an error after attachment deletion, then retries', async () => {
    await native.prepare("CREATE TRIGGER fail_customer_delete BEFORE DELETE ON form_submissions BEGIN SELECT RAISE(ABORT,'fail'); END").run();
    await expect(deleteCustomerData(env(), target('form_response'), 'owner')).rejects.toMatchObject({ status: 503 });
    expect(await native.prepare('SELECT id FROM form_submissions WHERE id=?').bind(submissionId).first()).toBeTruthy();
    expect(await native.prepare('SELECT id FROM form_submission_files WHERE id=?').bind(fileId).first()).toBeTruthy();
    expect(await native.prepare('SELECT id FROM media_file_scans WHERE id=?').bind(scanId).first()).toBeTruthy();
    expect(await native.prepare('SELECT id FROM audit_events WHERE source_id=?').bind(`customer-delete:form_response:${submissionId}`).first()).toBeNull();
    await native.prepare('DROP TRIGGER fail_customer_delete').run();
    expect(await deleteCustomerData(env(), target('form_response'), 'owner')).toMatchObject({ deleted: true });
  }, 30_000);
});
