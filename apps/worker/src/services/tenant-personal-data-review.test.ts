import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {createTestD1} from '../test-utils/d1-sqlite.js';
import {processTenantDataPurge} from './tenant-data-purge.js';
import {prepareBillingInvoiceArchive,inspectTenantPersonalData} from '@line-crm/db';
import {invoiceArchiveInput} from './billing-invoice-archive.js';
const now='2026-12-01T00:00:00.000Z';
let s:ReturnType<typeof createTestD1>;
beforeEach(()=>{
 s=createTestD1({foreignKeys:true,now:()=>new Date(now)});
 s.raw.exec(`INSERT INTO tenants(id,name,plan_status,retention_anchor_at) VALUES('ended','private-name','canceled','2026-01-01'),('live','live','active',NULL);
 INSERT INTO line_accounts(id,tenant_id,name,channel_id,channel_access_token,channel_secret) VALUES('a','ended','a','a','token-a','secret-a'),('b','live','b','b','token-b','secret-b');`);
});
afterEach(()=>s.raw.close());
const env=()=>({DB:s.db,TENANT_PERSONAL_DATA_PURGE_ENABLED:'true'});

it('来店・本部配信・取り消し記録と支払いを実際の全消去で空にし、他社は残す',async()=>{
 for(const [t,a] of [['ended','a'],['live','b']]){
 s.raw.exec(`INSERT INTO visit_stamp_cards(id,tenant_id,name,settings_json,write_token) VALUES('${a}','${t}','private-card','{"label":"private-settings"}','private-token');
 INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,actor_id,idempotency_key,occurred_at) VALUES('${a}','${a}','friend-${a}','${a}','manual',1,'private-reason','private-actor','${a}','2026-01-01');
 INSERT INTO visit_stamp_redemptions(id,card_id,friend_id,line_account_id,reward_id,reward_name,stamps,request_id,used_by) VALUES('${a}','${a}','friend-${a}','${a}','reward','private-reward',1,'${a}','private-user');
 INSERT INTO visit_stamp_checkouts(kind,visit_id,line_account_id,amount,recorded_by) VALUES('booking','${a}','${a}',100,'private-actor');
 INSERT INTO hq_broadcast_runs(id,tenant_id,request_id,actor_id,input_json) VALUES('${a}','${t}','${a}','private-actor','{"text":"private-input"}');
 INSERT INTO hq_broadcast_audit(id,run_id,line_account_id,actor_id,action) VALUES('${a}','${a}','${a}','private-actor','scheduled');
 INSERT INTO line_message_unsends(line_message_account_key,line_message_id,source_user_id,unsent_at) VALUES('account:${a}','msg-${a}','private-line','2026-01-01');
 INSERT INTO booking_payments(id,line_account_id,amount,provider,idempotency_key,created_at,updated_at,actor_label,action_reason) VALUES('${a}','${a}',100,'manual','${a}','2026-01-01','2026-01-01','private-actor','private-reason');`);
 }
 const targets=[['visit_stamp_cards','id'],['visit_stamp_entries','id'],['visit_stamp_redemptions','id'],['visit_stamp_checkouts','visit_id'],['hq_broadcast_runs','id'],['hq_broadcast_audit','id'],['booking_payments','id']];
 const before=targets.map(([t,k])=>s.raw.prepare(`SELECT * FROM ${t} WHERE ${k}='b'`).get());
 const result=await processTenantDataPurge(env(),{now});
 expect(result).toMatchObject({completed:1,failedTenants:0});
 for(const [i,[t,k]] of targets.entries()){
   expect(JSON.stringify(s.raw.prepare(`SELECT * FROM ${t} WHERE ${k}='a'`).get()),t).not.toContain('private-');
   expect(s.raw.prepare(`SELECT * FROM ${t} WHERE ${k}='b'`).get(),t).toEqual(before[i]);
 }
 expect(s.raw.prepare("SELECT source_user_id FROM line_message_unsends WHERE line_message_account_key='account:a'").get()).toEqual({source_user_id:null});
 expect(s.raw.prepare("SELECT source_user_id FROM line_message_unsends WHERE line_message_account_key='account:b'").get()).toEqual({source_user_id:'private-line'});
 expect(s.raw.prepare("SELECT amount FROM booking_payments WHERE id='a'").get()).toEqual({amount:100});
 expect(s.raw.pragma('foreign_key_check')).toEqual([]);
});

it('他社店の直接割当と予約スタッフ参照は担当者とセッションを保護する',async()=>{
 s.raw.exec(`INSERT INTO staff_members(id,tenant_id,name,role,api_key,assigned_line_account_id) VALUES('assigned','ended','assigned','staff','assigned-key','b'),('booking','ended','booking','staff','booking-key',NULL);
 INSERT INTO admin_sessions(token_hash,staff_id,expires_at) VALUES('session-assigned','assigned','2030-01-01'),('session-booking','booking','2030-01-01');
 INSERT INTO staff(id,line_account_id,name,display_name,staff_member_id) VALUES('bs','b','booking','booking','booking');`);
 const before=s.raw.prepare('SELECT * FROM staff_members ORDER BY id').all();
 expect(await processTenantDataPurge(env(),{now})).toMatchObject({completed:1,failedTenants:0,protectedStaff:2});
 expect(s.raw.prepare('SELECT * FROM staff_members ORDER BY id').all()).toEqual(before);
 expect(s.raw.prepare('SELECT token_hash FROM admin_sessions ORDER BY token_hash').all()).toEqual([{token_hash:'session-assigned'},{token_hash:'session-booking'}]);
});

it('控えを作れなくても未許可時の行消去を完了し、宛名は残す',async()=>{
 s.raw.exec("ALTER TABLE billing_invoice_archives RENAME TO unavailable; INSERT INTO friends(id,line_account_id,line_user_id) VALUES('f','a','private-line')");
 const result=await processTenantDataPurge({DB:s.db},{now});
 expect(result).toMatchObject({completed:1,archiveIncompleteTenants:1});
 expect(s.raw.prepare('SELECT count(*) AS n FROM friends').get()).toEqual({n:0});
 expect(s.raw.prepare("SELECT name,data_purged_at FROM tenants WHERE id='ended'").get()).toEqual({name:'private-name',data_purged_at:expect.any(String)});
});

it('請求日がない場合は正式な日付を探し、全てなければ期限未定として数える',async()=>{
 const input=invoiceArchiveInput({id:'unknown',customer_name:'private-company'},'ended',9999);
 expect(input.invoicedAt).toBeNull();
 await prepareBillingInvoiceArchive(s.db,input).run();
 expect(s.raw.prepare('SELECT invoiced_at,retain_until,company_name FROM billing_invoice_archives').get()).toEqual({invoiced_at:null,retain_until:null,company_name:'private-company'});
 expect(await inspectTenantPersonalData(s.db,'ended',now)).toMatchObject({unknownArchiveDates:1});
 expect(invoiceArchiveInput({id:'fallback',status_transitions:{finalized_at:1767225600}},'ended').invoicedAt).toBe('2026-01-01T00:00:00.000Z');
 await prepareBillingInvoiceArchive(s.db,{...input,invoicedAt:'2026-01-01',sourceEventCreated:1}).run();
 expect(s.raw.prepare('SELECT invoiced_at FROM billing_invoice_archives').get()).toEqual({invoiced_at:'2026-01-01'});
});

it.each([[0,1,2],[2,0,1],[1,2,0],[0,2,1],[1,0,2],[2,1,0]])('同秒・逆順・重複でも支払額と返金額と支払日は欠けない: %j',async(...order)=>{
 const base={invoiceId:'copy',tenantId:'ended',invoicedAt:'2026-01-01',currency:'jpy',amountDue:100,amountPaid:0,sourceEventCreated:100};
 const events=[base,{...base,amountPaid:100,paidAt:'2026-01-02'}, {...base,amountRefunded:30}];
 for(const index of [...order,...order])await prepareBillingInvoiceArchive(s.db,events[index]).run();
 expect(s.raw.prepare('SELECT amount_paid,amount_refunded,paid_at FROM billing_invoice_archives').get()).toEqual({amount_paid:100,amount_refunded:30,paid_at:'2026-01-02'});
});

it('正式な新しい請求だけ宛名と内訳を更新し、古い通知で戻さない',async()=>{
 const base={invoiceId:'copy',tenantId:'ended',invoicedAt:'2026-01-01',currency:'jpy',amountDue:100,amountPaid:100,companyName:'first',lineItemsJson:'[]',sourceEventCreated:100,formalInvoice:true};
 await prepareBillingInvoiceArchive(s.db,base).run();
 await prepareBillingInvoiceArchive(s.db,{...base,companyName:'corrected',lineItemsJson:'[{"name":"item"}]',sourceEventCreated:101}).run();
 await prepareBillingInvoiceArchive(s.db,base).run();
 expect(s.raw.prepare('SELECT company_name,line_items_json FROM billing_invoice_archives').get()).toEqual({company_name:'corrected',line_items_json:'[{"name":"item"}]'});
});

it('専用料金条件と予約割当を空にし、共通料金条件を残す',async()=>{
 s.raw.exec(`INSERT INTO booking_assignment_settings(scope_kind,scope_id,resources_json,version) VALUES('staff','a','[{"resourceId":"private-id"}]',1),('staff','b','[{"resourceId":"live-id"}]',1);
 INSERT INTO musubo_pricing_conditions(id,condition_key,version,name,company_name_key,trial_unit,trial_value,price_schedule_json,created_by,created_at)
 VALUES('private','private',1,'condition','private-company','days',30,'{"private":"value"}','private-actor','2026-01-01'),('shared','shared',1,'condition','shared-company','days',30,'{}','actor','2026-01-01');
 INSERT INTO registration_applications(id,company_name,contact_name,email,phone,referral_source,tenant_id,pricing_condition_id,created_at,updated_at)
 VALUES('app','private','private','private','private','private','ended','private','2026-01-01','2026-01-01'),
 ('shared-app','private','private','private-shared','private','private','ended','shared','2026-01-01','2026-01-01'),
 ('other-app','live','live','live','live','live','live','shared','2026-01-01','2026-01-01');`);
 const shared=s.raw.prepare("SELECT * FROM musubo_pricing_conditions WHERE id='shared'").get();
 const result=await processTenantDataPurge(env(),{now});
 expect(result,JSON.stringify(s.raw.prepare("SELECT after_json FROM audit_events WHERE action='tenant_data.purge_failed'").all())).toMatchObject({completed:1,failedTenants:0});
 expect(s.raw.prepare("SELECT company_name_key,price_schedule_json,created_by FROM musubo_pricing_conditions WHERE id='private'").get()).toEqual({company_name_key:null,price_schedule_json:'{}',created_by:''});
 expect(s.raw.prepare("SELECT * FROM musubo_pricing_conditions WHERE id='shared'").get()).toEqual(shared);
 expect(s.raw.prepare("SELECT resources_json FROM booking_assignment_settings WHERE scope_id='a'").get()).toEqual({resources_json:'[]'});
 expect(s.raw.prepare("SELECT resources_json FROM booking_assignment_settings WHERE scope_id='b'").get()).toEqual({resources_json:'[{"resourceId":"live-id"}]'});
});

it('同時に二重消去しても控えを一つだけ残して完了する',async()=>{
 s.raw.exec("INSERT INTO billing_invoices(id,tenant_id,amount_due,amount_paid,created_at,synced_at) VALUES('invoice','ended',100,100,'2026-01-01','2026-01-01')");
 await Promise.all([processTenantDataPurge(env(),{now}),processTenantDataPurge(env(),{now})]);
 await processTenantDataPurge(env(),{now});
 expect(s.raw.prepare("SELECT data_purged_at FROM tenants WHERE id='ended'").get()).toEqual({data_purged_at:expect.any(String)});
 expect(s.raw.prepare('SELECT count(*) AS n FROM billing_invoice_archives').get()).toEqual({n:1});
 expect(s.raw.prepare('SELECT count(*) AS n FROM tenant_purge_guard').get()).toEqual({n:0});
});

for (const enabled of [false,true]) it(`担当者だけ残る会社の候補選択は個人消去許可に従う：${enabled}`,async()=>{
 s.raw.exec("DELETE FROM line_accounts WHERE id='a'; UPDATE tenants SET data_purged_at='2026-11-01' WHERE id='ended'; INSERT INTO staff_members(id,tenant_id,name,role,api_key) VALUES('left-staff','ended','残る担当','staff','fixture-left');");
 const selected:string[]=[];
 const prepare=s.db.prepare.bind(s.db);
 vi.spyOn(s.db,'prepare').mockImplementation((sql:string)=>{
   const stmt=prepare(sql);
   if(sql.includes('ORDER BY random() LIMIT')) {
     const bind=stmt.bind.bind(stmt);
     stmt.bind=((...args:unknown[])=>{
       const bound=bind(...args);
       const all=bound.all.bind(bound);
       bound.all=(async()=>{const result=await all(); selected.push(...(result.results??[]).map((r:any)=>r.id));return result;}) as typeof bound.all;
       return bound;
     }) as typeof stmt.bind;
   }
   return stmt;
 });
 await processTenantDataPurge({DB:s.db,TENANT_PERSONAL_DATA_PURGE_ENABLED:enabled?'true':'false'},{now});
 expect(selected.includes('ended')).toBe(enabled);
 vi.restoreAllMocks();
});
