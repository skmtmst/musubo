import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {env} from '../test-utils/cloudflare-workers-stub.js';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {customerDestinationDigest} from './customer-deletion-destination.js';
import {CUSTOMER_WORKFLOW_WAIT_MS,redactCustomerWorkflows} from './customer-workflow-redaction.js';
import {deleteCustomerData} from './customer-data-deletion.js';
import {upsertFriend} from '@line-crm/db';
import {acquireWorkflow} from './workflow-execution.js';
import {workflowLineClient} from './workflow-line-client.js';
import type {LineClient} from '@line-crm/line-sdk';
let item:SqliteD1;
const fixtureKey='test-only-hmac-secret-not-for-deployment-0001';
beforeEach(()=>{env.CUSTOMER_DELETION_HMAC_SECRET=fixtureKey;item=createTestD1({foreignKeys:true});item.raw.exec("INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret) VALUES ('a','Synthetic','a','fake','fake')")});
afterEach(()=>{env.CUSTOMER_DELETION_HMAC_SECRET=fixtureKey;vi.restoreAllMocks();item.raw.close()});
it('同じ店とUIDでも環境鍵で照合値が変わり、鍵を保存しない',async()=>{
 const one=await customerDestinationDigest('a','U_synthetic');
 expect(one).toMatch(/^[0-9a-f]{64}$/);
 expect(await customerDestinationDigest('a','U_synthetic')).toBe(one);
 expect(await customerDestinationDigest('a','U_synthetic','another-test-only-environment-key-00000002')).not.toBe(one);
 expect(await customerDestinationDigest('b','U_synthetic')).not.toBe(one);
 const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['a','U_synthetic']))));
 expect(one).not.toBe(Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join(''));
});
it('鍵が無いと削除開始と送信を明示的に止め、鍵なしのhashへ戻らない',async()=>{
 const owner=await upsertFriend(item.db,{lineAccountId:'a',lineUserId:'U_synthetic'});
 const execution=(await acquireWorkflow(item.db,{scopeId:'line:a',processKind:'line_event',subjectId:'missing-key'}))!;
 delete env.CUSTOMER_DELETION_HMAC_SECRET;
 await expect(deleteCustomerData({DB:item.db},{kind:'friend_data',id:owner.id,friendId:owner.id,accountId:'a',lineUserId:owner.line_user_id},'owner'))
  .rejects.toThrow('customer_deletion_hmac_secret_missing');
 expect(item.raw.prepare("SELECT count(*) n FROM operation_audit WHERE target_kind='customer_deletion'").get()).toEqual({n:0});
 const send=vi.fn();
 await expect(workflowLineClient({pushMessage:send} as unknown as LineClient,execution).pushMessage('U_synthetic',[{type:'text',text:'synthetic'}]))
  .rejects.toThrow('customer_deletion_hmac_secret_missing');
 expect(send).not.toHaveBeenCalled();
});
it('同店の他人が待機中でも本人の受付7日で照合値を全件消す',async()=>{
 const accepted=Date.now()-CUSTOMER_WORKFLOW_WAIT_MS;
 const insert=item.raw.prepare(`INSERT INTO operation_audit(id,target_kind,target_id,action,actor_id,friend_id,detail_json)
  VALUES (?,'customer_deletion',?,'retryable','owner',?,?)`);
 for(let n=0;n<105;n++)insert.run(`customer-delete:friend_data:old-${n}`,`old-${n}`,`old-${n}`,JSON.stringify({accountId:'a',acceptedAt:accepted,recipientDigest:'synthetic-hmac'}));
 insert.run('customer-delete:friend_data:new','new','new',JSON.stringify({accountId:'a',acceptedAt:Date.now(),recipientDigest:'new-hmac'}));
 item.raw.prepare(`INSERT INTO workflow_steps(scope_id,process_kind,subject_id,step_key,status,retry_key,input_json,customer_redaction_requested_at,created_at,updated_at)
  VALUES ('line:a','line_event','another-person','send','unknown','retry','{"to":"U_other","messages":["private"]}',?,?,?)`).run(Date.now(),Date.now(),Date.now());
 await redactCustomerWorkflows(item.db,accepted+CUSTOMER_WORKFLOW_WAIT_MS-1);
 expect(item.raw.prepare("SELECT count(*) n FROM operation_audit WHERE json_extract(detail_json,'$.recipientDigest') IS NOT NULL").get()).toEqual({n:106});
 await redactCustomerWorkflows(item.db,accepted+CUSTOMER_WORKFLOW_WAIT_MS);
 expect(item.raw.prepare("SELECT target_id FROM operation_audit WHERE json_extract(detail_json,'$.recipientDigest') IS NOT NULL").all()).toEqual([{target_id:'new'}]);
 expect(item.raw.prepare("SELECT status FROM workflow_steps WHERE subject_id='another-person'").get()).toEqual({status:'unknown'});
});
it('R2失敗後も本人の受付を延ばさず、照合値が無くても結果不明を再送しない',async()=>{
 const owner=await upsertFriend(item.db,{lineAccountId:'a',lineUserId:'U_synthetic'});
 const ref={scopeId:'line:a',processKind:'line_event',subjectId:'unknown'};
 const execution=(await acquireWorkflow(item.db,ref))!;
 const send=vi.fn().mockRejectedValue(new Error('lost-response'));
 await expect(workflowLineClient({pushMessage:send} as unknown as LineClient,execution).pushMessage('U_synthetic',[{type:'text',text:'private'}])).rejects.toThrow();
 item.raw.exec(`INSERT INTO forms(id,name,fields) VALUES ('f','Form','[]');
  INSERT INTO media_file_scans(id,line_account_id,subject_kind,subject_id,filename,mime_type,size_bytes,status) VALUES ('scan','a','form_file','private/key','doc','application/pdf',10,'clean');`);
 item.raw.prepare(`INSERT INTO form_submission_files(id,line_account_id,form_id,block_id,friend_id,file_kind,side,r2_key,filename,mime_type,size_bytes,scan_id,created_at)
  VALUES ('doc','a','f','b',?,'identity','single','private/key','doc','application/pdf',10,'scan','now')`).run(owner.id);
 const target={kind:'friend_data' as const,id:owner.id,friendId:owner.id,accountId:'a',lineUserId:owner.line_user_id};
 await expect(deleteCustomerData({DB:item.db,IMAGES:{delete:async()=>{throw new Error('r2-down')}}},target,'owner')).rejects.toMatchObject({status:503});
 const detail=JSON.parse((item.raw.prepare("SELECT detail_json FROM operation_audit WHERE target_kind='customer_deletion'").get() as {detail_json:string}).detail_json);
 expect(detail.recipientDigest).toHaveLength(64);
 await redactCustomerWorkflows(item.db,detail.acceptedAt+CUSTOMER_WORKFLOW_WAIT_MS);
 const now=detail.acceptedAt+CUSTOMER_WORKFLOW_WAIT_MS+1;
 vi.spyOn(Date,'now').mockReturnValue(now);
 await deleteCustomerData({DB:item.db,IMAGES:{delete:async()=>{}}},target,'owner');
 const after=JSON.parse((item.raw.prepare("SELECT detail_json FROM operation_audit WHERE target_kind='customer_deletion'").get() as {detail_json:string}).detail_json);
 expect(after.acceptedAt).toBe(detail.acceptedAt);expect(after.recipientDigest).toBeUndefined();
 await expect(workflowLineClient({pushMessage:send} as unknown as LineClient,execution).pushMessage('U_synthetic',[{type:'text',text:'retry'}])).rejects.toThrow();
 expect(send).toHaveBeenCalledOnce();
 expect(item.raw.prepare("SELECT input_json FROM workflow_steps WHERE step_key LIKE 'line:%'").get()).toEqual({input_json:'{"redacted":true}'});
 expect(JSON.stringify(item.raw.prepare("SELECT detail_json FROM operation_audit WHERE target_kind='customer_deletion'").all())).not.toContain(fixtureKey);
});

it('本人の結果が分かったら照合値を早期に消し、別人の結果不明を待たない',async()=>{
 const now=Date.now();
 item.raw.prepare(`INSERT INTO workflow_steps(scope_id,process_kind,subject_id,step_key,status,retry_key,created_at,updated_at)
  VALUES ('line:a','line_event','other','send','unknown','retry',?,?)`).run(now,now);
 item.raw.prepare(`INSERT INTO operation_audit(id,target_kind,target_id,action,actor_id,friend_id,detail_json)
  VALUES ('customer-delete:friend_data:known','customer_deletion','known','deleted','owner','known',?)`)
  .run(JSON.stringify({accountId:'a',acceptedAt:now,recipientDigest:'synthetic-hmac',workflowPendingIds:[]}));
 await redactCustomerWorkflows(item.db,now+1);
 const detail=JSON.parse((item.raw.prepare("SELECT detail_json FROM operation_audit WHERE target_id='known'").get() as {detail_json:string}).detail_json);
 expect(detail.recipientDigest).toBeUndefined();expect(detail.workflowPendingIds).toBeUndefined();
 expect(item.raw.prepare("SELECT status FROM workflow_steps WHERE subject_id='other'").get()).toEqual({status:'unknown'});
});
it('7日を過ぎた本文・宛先も100件を超えると次回へ繰り越さない',async()=>{
 const accepted=Date.now()-CUSTOMER_WORKFLOW_WAIT_MS;
 const insert=item.raw.prepare(`INSERT INTO workflow_steps(scope_id,process_kind,subject_id,step_key,status,retry_key,input_json,customer_redaction_requested_at,created_at,updated_at)
  VALUES ('line:a','line_event',?,'send','unknown','retry','{"to":"U_synthetic","messages":["private"]}',?,?,?)`);
 for(let n=0;n<105;n++)insert.run(String(n),accepted,accepted,accepted);
 expect(await redactCustomerWorkflows(item.db,accepted+CUSTOMER_WORKFLOW_WAIT_MS)).toBe(105);
 expect(item.raw.prepare("SELECT count(*) n FROM workflow_steps WHERE input_json<>'{\"redacted\":true}' OR status<>'canceled'").get()).toEqual({n:0});
});
