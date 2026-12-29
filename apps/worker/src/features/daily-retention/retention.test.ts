import { format } from 'node:util';
import { unattributedEmailContent } from './unattributed.js';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import { createTestD1, type SqliteD1 } from '../../test-utils/d1-sqlite.js';
import type { Env } from '../../worker-env.js';
import { dailyRetentionCounts, runDailyRetention, inboundMessageFingerprint } from './retention.js';
import { dailyRetention } from '../../routes/daily-retention.js';
import { getLastLoginByStaff } from '@line-crm/db';
import { receiveRestaurantIntakeEmail } from '../../services/restaurant-email-intake.js';

let fixture:SqliteD1;
const now=new Date('2030-06-01T00:00:00Z');
const deletion=vi.fn(async (_key:unknown)=>{});
function env(approved=false):Env['Bindings'] { return {DB:fixture.db,RAW_MAIL:{delete:deletion},
  DAILY_SUPPORT_RETENTION_APPROVED:approved?'true':undefined,
  DAILY_LOGIN_RETENTION_APPROVED:approved?'true':undefined,
  DAILY_UNATTRIBUTED_RETENTION_APPROVED:approved?'true':undefined} as unknown as Env['Bindings']; }
beforeEach(()=>{fixture=createTestD1({foreignKeys:true});deletion.mockClear();});
afterEach(()=>fixture.raw.close());
function support(id:string,status='resolved',date='2020-01-01T00:00:00Z') {
 fixture.raw.prepare(`INSERT INTO support_email_threads(id,customer_email,subject,normalized_subject,status,last_message_at,last_incoming_at,created_at,updated_at)
 VALUES(?,'private@example.test','private','private',?,?,?,?,?)`).run(id,status,date,date,date,date);
}
function message(thread:string,date:string) {
 fixture.raw.prepare(`INSERT INTO support_email_messages(id,thread_id,direction,sender_email,recipient_email,subject,body_text,created_at)
 VALUES(?,?,'incoming','private@example.test','support@example.test','private','secret',?)`).run(crypto.randomUUID(),thread,date);
}
function email(id:string,key='key',date='2020-01-01',status='quarantined') {
 fixture.raw.prepare(`INSERT INTO rt_inbound_emails(id,message_id,r2_key,received_at,status,quarantine_reason,size_bytes)
 VALUES(?,?,?,?,?,'address_unknown',50)`).run(id,`<${id}@private.example>`,key,date,status);
}
function login(id:string,date='2020-01-01T00:00:00',action='login',result='ok',actor:string|null='staff') {
 fixture.raw.prepare(`INSERT INTO login_audit(id,admin_user_id,action,result,created_at,ip,user_agent,screen) VALUES(?,?,?,?,?,'192.0.2.1','private device','private screen')`)
 .run(id,actor,action,result,date);
}

test('既定は件数だけを返し、すべての削除を停止する',async()=>{
 support('old');email('unknown');login('old');
 const result=await runDailyRetention(env(),{now});
 expect(result.counts.support).toMatchObject({count:1});
 expect(result.changed).toEqual({support:0,emails:0,loginDeleted:0,loginScrubbed:0,auditScrubbed:0,inquiries:0});
 expect(deletion).not.toHaveBeenCalled();
 expect(fixture.raw.prepare('SELECT customer_email FROM support_email_threads').get()).toEqual({customer_email:'private@example.test'});
});
test.each(['unread','in_progress','on_hold'])('未解決%sは古くても消さない',async status=>{
 support('keep',status);await runDailyRetention(env(true),{now});
 expect(fixture.raw.prepare('SELECT id FROM support_email_threads').get()).toEqual({id:'keep'});
});
test('本文の最新日時・壊れた日時・ちょうど1年を越さない会話は消さない',async()=>{
 support('recent');message('recent','2030-05-01');support('invalid');message('invalid','broken');
 support('boundary','resolved','2029-06-01T00:00:00Z');
 const result=await runDailyRetention(env(true),{now});expect(result.changed.support).toBe(0);
});
test('古い解決済みだけ子の本文・メモ・履歴ごと消し、削除実績に件数だけ残す',async()=>{
 support('delete');message('delete','2020-02-01');
 fixture.raw.exec(`INSERT INTO inbox_notes(id,channel,conversation_id,body,created_by_staff_id,created_at) VALUES('note','email','delete','secret','staff','2020');
 INSERT INTO inbox_conversation_events(id,channel,conversation_id,event_type,correlation_id,created_at) VALUES('event','email','delete','note','c','2020');`);
 expect((await runDailyRetention(env(true),{now})).changed.support).toBe(1);
 for(const table of ['support_email_threads','support_email_messages','inbox_notes','inbox_conversation_events'])
 expect(fixture.raw.prepare(`SELECT COUNT(*) n FROM ${table}`).get()).toEqual({n:0});
 expect(fixture.raw.prepare('SELECT detail_json FROM operation_audit').get()).toEqual({detail_json:'{"count":1}'});
});
test('返信による未解決化を検出して会話を保持する',async()=>{
 support('race');const prepare=fixture.db.prepare.bind(fixture.db);let changed=false;
 const raced={...fixture.db,prepare:(sql:string)=>{
  if(sql.startsWith('DELETE FROM inbox_notes')&&!changed){changed=true;message('race','2030-06-01');fixture.raw.exec("UPDATE support_email_threads SET status='unread' WHERE id='race'");}
  return prepare(sql);
 }} as D1Database;
 expect((await runDailyRetention({...env(true),DB:raced},{now})).changed.support).toBe(0);
 expect(fixture.raw.prepare('SELECT id FROM support_email_threads').get()).toEqual({id:'race'});
});
test('並列の片付けは件数の上限と実績の一意性を保つ',async()=>{
 for(const id of ['a','b','c'])support(id);
 const results=await Promise.all([runDailyRetention(env(true),{now,maxPerRun:1}),runDailyRetention(env(true),{now,maxPerRun:1})]);
 expect(results.reduce((n,r)=>n+r.changed.support,0)).toBeLessThanOrEqual(2);
 while((await runDailyRetention(env(true),{now,maxPerRun:1})).changed.support){}
 const logs=fixture.raw.prepare("SELECT SUM(json_extract(detail_json,'$.count')) n FROM operation_audit WHERE target_kind='support_email_retention'").get();
 expect(logs).toEqual({n:3});
});
test('最新の成功ログインを1行だけ匿名化して残し、新しい成功の次回に消す',async()=>{
 login('a');login('b');login('failure','2021-01-01','fail','fail');login('null','2020-01-01','view_personal','ok',null);
 const before=await getLastLoginByStaff(fixture.db,['staff']);
 await runDailyRetention(env(true),{now});
 expect(fixture.raw.prepare('SELECT id,ip,user_agent,screen FROM login_audit').all()).toEqual([{id:'b',ip:null,user_agent:null,screen:null}]);
 expect(await getLastLoginByStaff(fixture.db,['staff'])).toEqual(before);
 login('new','2030-05-01');await runDailyRetention(env(true),{now});
 expect(fixture.raw.prepare('SELECT id FROM login_audit').all()).toEqual([{id:'new'}]);
});
test('監査側の3年超の写しも匿名化し、別用途と新しい行には触らない',async()=>{
 fixture.raw.exec(`INSERT INTO audit_events(id,source_kind,source_id,tenant_id,category,action,result,ip_prefix,device_family,target_id,created_at)
 VALUES('old','login_audit','gone','tenant','auth','auth.login','success','private','device','screen','2020-01-01'),
 ('recent','login_audit','new','tenant','auth','auth.login','success','private','device','screen','2030-05-01'),
 ('other','operation_audit','other','tenant','business','changed','success','private','device','target','2020-01-01');`);
 expect((await runDailyRetention(env(true),{now})).changed.auditScrubbed).toBe(1);
 expect(fixture.raw.prepare("SELECT ip_prefix,device_family,target_id FROM audit_events WHERE id='old'").get()).toEqual({ip_prefix:null,device_family:null,target_id:null});
 expect(fixture.raw.prepare("SELECT COUNT(*) n FROM audit_events WHERE ip_prefix='private'").get()).toEqual({n:2});
});
test('R2失敗時は行を変えず、再試行で匿名化して台帳の重複防止を残す',async()=>{
 email('old');deletion.mockRejectedValueOnce(new Error('R2 unavailable'));
 await expect(runDailyRetention(env(true),{now})).rejects.toThrow('R2 unavailable');
 expect(fixture.raw.prepare('SELECT r2_key FROM rt_inbound_emails').get()).toEqual({r2_key:'key'});
 await runDailyRetention(env(true),{now});
 expect(fixture.raw.prepare('SELECT message_id,r2_key,size_bytes FROM rt_inbound_emails').get()).toEqual({message_id:await inboundMessageFingerprint('<old@private.example>'),r2_key:'',size_bytes:0});
 const raw=new Response('private').body!;
 const received=await receiveRestaurantIntakeEmail({headers:new Headers({'message-id':'<old@private.example>'}),from:'private@example.test',to:'r-unknown@example.test',raw,rawSize:7} as unknown as ForwardableEmailMessage,env());
 expect(received.duplicate).toBe(true);
 expect((await runDailyRetention(env(true),{now})).changed.emails).toBe(0);
});
test('raw_deletedも匿名化するが、新しい物は消さず、admin_usersは件数だけ',async()=>{
 email('deleted','','2020-01-01','raw_deleted');email('new','new-key','2030-05-01');
 fixture.raw.exec("INSERT INTO admin_users(id,email,password_hash) VALUES('legacy','private@example.test','secret')");
 expect((await dailyRetentionCounts(fixture.db,now)).legacyAdmins).toMatchObject({count:1});
 await runDailyRetention(env(true),{now});expect(fixture.raw.prepare('SELECT email FROM admin_users').get()).toEqual({email:'private@example.test'});
 expect(fixture.raw.prepare("SELECT r2_key FROM rt_inbound_emails WHERE id='new'").get()).toEqual({r2_key:'new-key'});
});

function app(readOnly=false,platform=true) {
 const a=new Hono<Env>();a.use('*',async(c,next)=>{c.set('staff',{id:'operator',name:'運営',role:'owner',readOnly,permissionKeys:['/ops'],tenantId:platform?null:'other'});await next();});a.route('/',dailyRetention);return a;
}
function seedOperator(){fixture.raw.exec("INSERT INTO staff_members(id,name,role,api_key) VALUES('operator','運営','owner','test-key'); INSERT INTO platform_admins(staff_id,is_active,activation_state) VALUES('operator',1,'active');");}
test('一般のownerと閲覧のみは件数・原文・確認印を操作できない',async()=>{
 seedOperator();
 for(const [path,method] of [['counts','GET'],['unattributed/x/headers','GET'],['unattributed/x/review','POST']] as const){
 expect((await app(true).request('/api/ops/retention/'+path,{method},env())).status).toBe(403);
 }
 fixture.raw.exec("INSERT INTO tenants(id,name) VALUES('other','別の契約先');DELETE FROM platform_admins;UPDATE staff_members SET tenant_id='other'");
 expect((await app(false,false).request('/api/ops/retention/counts',{},env())).status).toBe(403);
});
test('一覧は個人情報を出さず、未確認と14日以内の件数を返し、確認印を再読込できる',async()=>{
 seedOperator();email('soon','key','2030-03-10');email('later','key2','2030-05-20');
 const {unattributedEmailSummary}=await import('./unattributed.js');
 expect(await unattributedEmailSummary(fixture.db,now)).toEqual({unreviewed:2,expiringSoon:1,reviewed:0,total:2});
 const response=await app().request('/api/ops/retention/unattributed',{},env());
 expect(response.status).toBe(200);const body=await response.text();expect(body).not.toContain('private');expect(body).not.toContain('key2');expect(JSON.parse(body).data.items.every((item:{subject:string})=>item.subject==='●●')).toBe(true);
 expect((await app().request('/api/ops/retention/unattributed/soon/review',{method:'POST'},env())).status).toBe(200);
 expect(await unattributedEmailSummary(fixture.db,now)).toEqual({unreviewed:1,expiringSoon:0,reviewed:1,total:2});
 fixture.raw.exec("DELETE FROM rt_inbound_emails WHERE id='soon'");
 expect(fixture.raw.prepare('SELECT COUNT(*) n FROM rt_unattributed_email_reviews').get()).toEqual({n:0});
});
test('本人確認なしでは原文を取得できず、監査保存失敗なら件数も返さない',async()=>{
 seedOperator();email('x');const get=vi.fn();
 expect((await app().request('/api/ops/retention/unattributed/x/headers',{}, {...env(),RAW_MAIL:{get}} as unknown as Env['Bindings'])).status).toBe(401);
 expect(get).not.toHaveBeenCalled();
 fixture.raw.exec("CREATE TRIGGER deny_retention_audit BEFORE INSERT ON platform_audit_logs BEGIN SELECT RAISE(ABORT,'audit failed'); END");
 expect((await app().request('/api/ops/retention/counts',{},env())).status).toBe(500);
});

test('本人確認済みの原文閲覧は理由なしで監査し、件名と送り元以外を返さない',async()=>{
 seedOperator();email('x');
 const {sha256Hex}=await import('../../middleware/auth/credentials/auth.js');
 fixture.raw.prepare('INSERT INTO admin_sessions(token_hash,staff_id,expires_at,step_up_at) VALUES(?,?,?,?)')
 .run(await sha256Hex('session'),'operator',new Date(Date.now()+60000).toISOString(),new Date().toISOString());
 const get=vi.fn(async()=>({size:150,arrayBuffer:async()=>new TextEncoder().encode('From: private@example.test\r\nSubject: private subject\r\n\r\nprivate body').buffer}));
 const request={headers:{Cookie:'lh_admin_session=session'}};
 const response=await app().request('/api/ops/retention/unattributed/x/headers',request,{...env(),RAW_MAIL:{get}} as unknown as Env['Bindings']);
 expect(response.status).toBe(200);expect(response.headers.get('Cache-Control')).toBe('no-store');
 expect(await response.json()).toEqual({success:true,data:{subject:'private subject',sender:'private@example.test',recipient:null,bodyText:'private body',bodyTruncated:false,bodyUnavailableReason:null}});
 expect(fixture.raw.prepare("SELECT reason,detail FROM platform_audit_logs WHERE action='retention.email.view'").get()).toEqual({reason:null,detail:'{"emailId":"x"}'});
 fixture.raw.exec("CREATE TRIGGER deny_view BEFORE INSERT ON platform_audit_logs BEGIN SELECT RAISE(ABORT,'audit failed'); END");
 get.mockClear();
 expect((await app().request('/api/ops/retention/unattributed/x/headers',request,{...env(),RAW_MAIL:{get}} as unknown as Env['Bindings'])).status).toBe(500);
 expect(get).not.toHaveBeenCalled();
});
test('並列のR2削除は同じ行の実績を二重にせず、90日の境界は残す',async()=>{
 email('old');email('boundary','boundary-key','2030-03-03T00:00:00Z');
 const results=await Promise.all([runDailyRetention(env(true),{now}),runDailyRetention(env(true),{now})]);
 expect(results.reduce((n,r)=>n+r.changed.emails,0)).toBe(1);
 expect(fixture.raw.prepare("SELECT r2_key FROM rt_inbound_emails WHERE id='boundary'").get()).toEqual({r2_key:'boundary-key'});
});

test('理由のない原文削除済み行も片付け、日時の表記が違っても最古を選ぶ',async()=>{
 email('gone','','2020-01-01','raw_deleted');
 fixture.raw.exec("UPDATE rt_inbound_emails SET quarantine_reason=NULL WHERE id='gone'");
 email('early','early-key','2019-01-01T09:00:00Z');email('late','late-key','2019-01-01 10:00:00');
 expect((await dailyRetentionCounts(fixture.db,now)).emails).toEqual({count:3,oldestAt:'2019-01-01T09:00:00.000Z'});
 await runDailyRetention(env(true),{now});
 expect(fixture.raw.prepare("SELECT message_id FROM rt_inbound_emails WHERE id='gone'").get())
 .toEqual({message_id:await inboundMessageFingerprint('<gone@private.example>')});
});
test('運営画面にAPIを帰属させ、店舗の業務権限とは分ける',async()=>{
 const {permissionForApiPath}=await import('../../middleware/auth/permissions/auth.js');
 expect(permissionForApiPath('/api/ops/retention/counts')).toBe('/ops');
 expect(permissionForApiPath('/api/ops/retention/unattributed/x/headers')).toBe('/ops');
});

test('原文消失と読取不能を区別し、本文を監査・ログへ残さない',async()=>{
 seedOperator();email('x');
 const {sha256Hex}=await import('../../middleware/auth/credentials/auth.js');
 fixture.raw.prepare('INSERT INTO admin_sessions(token_hash,staff_id,expires_at,step_up_at) VALUES(?,?,?,?)')
 .run(await sha256Hex('session'),'operator',new Date(Date.now()+60000).toISOString(),new Date().toISOString());
 const request={headers:{Cookie:'lh_admin_session=session'}};
 const get=vi.fn(async()=>null);
 const setup={...env(),RAW_MAIL:{get}} as unknown as Env['Bindings'];
 const gone=await app().request('/api/ops/retention/unattributed/x/headers',request,setup);
 expect(gone.status).toBe(410);expect(await gone.json()).toMatchObject({reason:'raw_gone',code:'RAW_EMAIL_GONE'});
 get.mockRejectedValueOnce(new Error('PRIVATE_BODY_MUST_NOT_BE_LOGGED'));
 const warn=vi.spyOn(console,'warn').mockImplementation(()=>{}),error=vi.spyOn(console,'error').mockImplementation(()=>{});
 try {
  const unreadable=await app().request('/api/ops/retention/unattributed/x/headers',request,setup);
  expect(unreadable.status).toBe(422);expect(await unreadable.json()).toMatchObject({reason:'unreadable',code:'RAW_EMAIL_UNREADABLE'});
  expect(JSON.stringify([...warn.mock.calls,...error.mock.calls])).not.toContain('PRIVATE_BODY_MUST_NOT_BE_LOGGED');
  expect(JSON.stringify(fixture.raw.prepare('SELECT detail FROM platform_audit_logs').all())).not.toContain('PRIVATE_BODY_MUST_NOT_BE_LOGGED');
 }finally{warn.mockRestore();error.mockRestore();}
});

test.each([
 ['2024-02-29T12:00:00Z','2023-03-01T09:00:00Z','2021-03-01T10:00:00'],
 ['2024-02-28T20:00:00Z','2023-02-28T16:00:00Z','2021-03-01T01:00:00'],
])('閏日の日本時間で期限内の記録を保つ %s',async(clock,supportDate,loginDate)=>{
 support('leap','resolved',supportDate);
 login('leap',loginDate,'export','ok');
 const leap=await runDailyRetention(env(true),{now:new Date(clock)});
 expect(leap.changed.support).toBe(0);expect(leap.changed.loginDeleted).toBe(0);
 const march=await runDailyRetention(env(true),{now:new Date('2024-03-01T12:00:00Z')});
 expect(march.changed.support).toBe(1);expect(march.changed.loginDeleted).toBe(1);
});

test('時差表記の有無は記録の期限に影響しない',async()=>{
 const rows=[
  ['offset-keep','2027-06-01T09:30:00+09:00'],['legacy-keep','2027-06-01T09:30:00'],['utc-keep','2027-06-01T00:30:00Z'],
  ['offset-delete','2027-06-01T08:30:00+09:00'],['legacy-delete','2027-06-01T08:30:00'],['utc-delete','2027-05-31T23:30:00Z'],
 ];
 for(const [id,date] of rows){
  login(id,date,'export','ok');
  support(id,'resolved',date.replace('2027','2029'));message(id,date.replace('2027','2029'));
  fixture.raw.prepare(`INSERT INTO audit_events(id,source_kind,source_id,tenant_id,category,action,result,ip_prefix,created_at)
    VALUES(?,'login_audit',?,'tenant','auth','auth.export','success','private',?)`).run(id,id,date);
 }
 const result=await runDailyRetention(env(true),{now});
 expect(result.changed.support).toBe(3);expect(result.changed.loginDeleted).toBe(3);expect(result.changed.auditScrubbed).toBe(3);
 expect(fixture.raw.prepare('SELECT id FROM login_audit ORDER BY id').all()).toEqual([{id:'legacy-keep'},{id:'offset-keep'},{id:'utc-keep'}]);
 expect(fixture.raw.prepare("SELECT COUNT(*) n FROM audit_events WHERE ip_prefix='private'").get()).toEqual({n:3});
});
test('最新の成功ログインは表記に依存せず選ぶ',async()=>{
 login('legacy','2020-01-01T10:00:00','login','ok');login('offset','2020-01-01T11:00:00+09:00','login','ok');
 await runDailyRetention(env(true),{now});
 expect(fixture.raw.prepare('SELECT id,ip FROM login_audit').all()).toEqual([{id:'offset',ip:null}]);
});

function store() {
 fixture.raw.exec("INSERT INTO rt_organizations(id,account_id,name) VALUES('org','account','見本の組織'); INSERT INTO rt_stores(id,organization_id,name,code) VALUES('store','org','見本のお店','store')");
}
test('お店のあるメールは件数にも原文削除にも識別子の置換にも含めない',async()=>{
 store();email('assigned');fixture.raw.exec("UPDATE rt_inbound_emails SET store_id='store'");
 expect((await dailyRetentionCounts(fixture.db,now)).emails).toEqual({count:0,oldestAt:null});
 const result=await runDailyRetention(env(true),{now});
 expect(result.changed.emails).toBe(0);expect(deletion).not.toHaveBeenCalled();
 expect(fixture.raw.prepare('SELECT message_id,r2_key FROM rt_inbound_emails').get()).toEqual({message_id:'<assigned@private.example>',r2_key:'key'});
});
test.each([
 ["store_id='store'"],["status='received'"],["received_at='2030-06-01T00:00:00Z'"],
 ["r2_key='replacement-key'"],["message_id='<replacement@private.example>'"],
])('選択後に%sとなった行はR2を消す直前に見送り、原文と行を残す',async assignment=>{
 store();email('race');
 const prepare=fixture.db.prepare.bind(fixture.db);let changed=false;
 const db={...fixture.db,prepare:(sql:string)=>{
  if(sql.startsWith('SELECT id FROM rt_inbound_emails WHERE id=')&&!changed){
   changed=true;fixture.raw.exec("UPDATE rt_inbound_emails SET "+assignment);
  }
  return prepare(sql);
 }} as D1Database;
 expect((await runDailyRetention({...env(true),DB:db},{now})).changed.emails).toBe(0);
 expect(changed).toBe(true);expect(deletion).not.toHaveBeenCalled();
 expect(fixture.raw.prepare('SELECT COUNT(*) n FROM rt_inbound_emails').get()).toEqual({n:1});
 expect(fixture.raw.prepare("SELECT COUNT(*) n FROM operation_audit WHERE target_kind='unattributed_email_anonymized'").get()).toEqual({n:0});
});
test('90日ちょうどは件数にも削除にも含めず、境界を1ミリ秒越したら対象になる',async()=>{
 const boundary=new Date(now.getTime()-90*86_400_000).toISOString();
 email('boundary','boundary-key',boundary);
 expect((await dailyRetentionCounts(fixture.db,now)).emails).toEqual({count:0,oldestAt:null});
 expect((await runDailyRetention(env(true),{now})).changed.emails).toBe(0);
 expect(deletion).not.toHaveBeenCalled();
 const later=new Date(now.getTime()+1);
 expect((await dailyRetentionCounts(fixture.db,later)).emails).toMatchObject({count:1});
 expect((await runDailyRetention(env(true),{now:later})).changed.emails).toBe(1);
 expect(deletion).toHaveBeenCalledWith('boundary-key');
});
test('読めないログイン時刻は集計・削除・匿名化のすべてで見送り個人情報を残す',async()=>{
 login('invalid-event','not-a-date','export');login('invalid-success','not-a-date');
 expect((await dailyRetentionCounts(fixture.db,now)).login).toEqual({count:0,oldestAt:null});
 const result=await runDailyRetention(env(true),{now});
 expect(result.changed.loginDeleted).toBe(0);expect(result.changed.loginScrubbed).toBe(0);
 expect(fixture.raw.prepare('SELECT id,ip,user_agent,screen FROM login_audit ORDER BY id').all()).toEqual([
  {id:'invalid-event',ip:'192.0.2.1',user_agent:'private device',screen:'private screen'},
  {id:'invalid-success',ip:'192.0.2.1',user_agent:'private device',screen:'private screen'},
 ]);
});
test.each([0,-1,1.5,NaN,Infinity])('1回の件数が不正な%sなら集計やR2呼出の前に停止する',async maxPerRun=>{
 const prepare=vi.fn(fixture.db.prepare.bind(fixture.db));
 const db=new Proxy(fixture.db,{get:(target,key)=>key==='prepare'?prepare:Reflect.get(target,key)});
 await expect(runDailyRetention({...env(true),DB:db},{now,maxPerRun})).rejects.toThrow('invalid_retention_limit');
 expect(prepare).not.toHaveBeenCalled();expect(deletion).not.toHaveBeenCalled();
});
function bulkLoginRecords(count:number) {
 fixture.raw.transaction(()=>{
  for(let i=0;i<count;i++){
   const id=String(i).padStart(4,'0');
   login('event-'+id,'2020-01-01T00:00:00','export');
   login('success-'+id,'2020-01-01T00:00:00','login','ok','actor-'+id);
   fixture.raw.prepare("INSERT INTO audit_events(id,source_kind,source_id,tenant_id,category,action,result,ip_prefix,created_at) VALUES(?,'login_audit',?,'tenant','auth','auth.login','success','private','2020-01-01')").run('audit-'+id,'source-'+id);
  }
 })();
}
test('単文3区分は各1000件、行ごとの2区分は各20件でもD1とR2合計90回で次回に続ける',async()=>{
 bulkLoginRecords(1001);
 for(let i=0;i<21;i++){support('support-'+i);email('email-'+i);}
 const calls={db:0,r2:0},original=new WeakMap<D1PreparedStatement,D1PreparedStatement>();
 function wrap(statement:D1PreparedStatement):D1PreparedStatement{
  const proxy=new Proxy(statement,{get(target,key){
   if(key==='bind')return (...args:unknown[])=>wrap(target.bind(...args));
   if(['first','all','run'].includes(String(key)))return (...args:unknown[])=>{
    calls.db++;return (Reflect.get(target,key) as (...args:unknown[])=>unknown).apply(target,args);
   };
   return Reflect.get(target,key);
  }});
  original.set(proxy,statement);return proxy;
 }
 const db={...fixture.db,prepare:(sql:string)=>wrap(fixture.db.prepare(sql)),
  batch:(statements:D1PreparedStatement[])=>{calls.db++;return fixture.db.batch(statements.map(s=>original.get(s)??s));}} as D1Database;
 const full={...env(true),DB:db,RAW_MAIL:{delete:async(key:string)=>{calls.r2++;await deletion(key);}}} as unknown as Env['Bindings'];
 const result=await runDailyRetention(full,{now,maxPerRun:1000});
 expect(result.limit).toBe(20);
 expect(result.changed).toEqual({support:20,emails:20,loginDeleted:1000,loginScrubbed:1000,auditScrubbed:1000,inquiries:0});
 expect(calls).toEqual({db:70,r2:20});expect(calls.db+calls.r2).toBe(90);
 const resumed=await runDailyRetention(env(true),{now});
 expect(resumed.limit).toBe(20);
 expect(resumed.changed).toEqual({support:1,emails:1,loginDeleted:1,loginScrubbed:2,auditScrubbed:1,inquiries:0});
 expect(fixture.raw.prepare('SELECT COUNT(*) n FROM login_audit').get()).toEqual({n:1001});
 expect(fixture.raw.prepare('SELECT COUNT(*) n FROM login_audit WHERE ip IS NOT NULL OR user_agent IS NOT NULL OR screen IS NOT NULL').get()).toEqual({n:0});
});
test('原文を読む例外はErrorオブジェクトを含めどのconsoleにも監査にも複写しない',async()=>{
 const spies=['log','info','debug','warn','error','trace'].map(method=>
  vi.spyOn(console,method as 'log').mockImplementation(()=>{}));
 const secret='BODY_NAME_STORE_BOOKING_MUST_STAY_PRIVATE';
 try {
  const get=vi.fn(async()=>{throw new Error(secret);});
  expect(await unattributedEmailContent({...env(),RAW_MAIL:{get}} as unknown as Env['Bindings'],'key')).toEqual({kind:'unreadable'});
  const logs=spies.flatMap(spy=>spy.mock.calls.map(args=>format(...args))).join('\n');
  expect(logs).not.toContain(secret);
  expect(JSON.stringify(fixture.raw.prepare('SELECT * FROM platform_audit_logs').all())).not.toContain(secret);
 }finally{spies.forEach(spy=>spy.mockRestore());}
});


test('1000件の境目でも同時刻の最新成功1行を残し、次回も最終ログイン表示を変えない',async()=>{
 fixture.raw.transaction(()=>{
  for(let i=0;i<1001;i++)login('event-'+String(i).padStart(4,'0'),'2020-01-01T00:00:00','view_personal');
  login('tie-a','2021-01-01T00:00:00');login('tie-z','2021-01-01T00:00:00');
 })();
 const before=await getLastLoginByStaff(fixture.db,['staff']);
 const first=await runDailyRetention(env(true),{now});
 expect(first.changed.loginDeleted).toBe(1000);expect(first.changed.loginScrubbed).toBe(3);
 expect(fixture.raw.prepare("SELECT id FROM login_audit WHERE id='tie-z'").get()).toEqual({id:'tie-z'});
 expect(await getLastLoginByStaff(fixture.db,['staff'])).toEqual(before);
 const second=await runDailyRetention(env(true),{now});
 expect(second.changed.loginDeleted).toBe(2);
 expect(fixture.raw.prepare('SELECT id,ip,user_agent,screen FROM login_audit').all()).toEqual([{id:'tie-z',ip:null,user_agent:null,screen:null}]);
 expect(await getLastLoginByStaff(fixture.db,['staff'])).toEqual(before);
});
test('ログイン削除の後で中断しても確定分を繰返さず残りの匿名化を次回へ持ち越す',async()=>{
 bulkLoginRecords(1001);
 fixture.raw.exec("CREATE TRIGGER interrupt_login_scrub BEFORE UPDATE OF ip ON login_audit BEGIN SELECT RAISE(ABORT,'interrupted'); END");
 await expect(runDailyRetention(env(true),{now})).rejects.toThrow('interrupted');
 expect(fixture.raw.prepare('SELECT COUNT(*) n FROM login_audit').get()).toEqual({n:1002});
 expect(fixture.raw.prepare("SELECT COUNT(*) n FROM operation_audit WHERE target_kind='login_retention_anonymized'").get()).toEqual({n:0});
 fixture.raw.exec('DROP TRIGGER interrupt_login_scrub');
 const resumed=await runDailyRetention(env(true),{now});
 expect(resumed.changed).toMatchObject({loginDeleted:1,loginScrubbed:1000,auditScrubbed:1000});
 const tail=await runDailyRetention(env(true),{now});
 expect(tail.changed).toMatchObject({loginDeleted:0,loginScrubbed:1,auditScrubbed:1});
 for(const kind of ['login_retention_deleted','login_retention_anonymized','login_audit_copy_anonymized'])
  expect(fixture.raw.prepare("SELECT SUM(json_extract(detail_json,'$.count')) n FROM operation_audit WHERE target_kind=?").get(kind)).toEqual({n:1001});
 expect(fixture.raw.prepare("SELECT COUNT(*) n FROM login_audit WHERE action='login' AND ip IS NULL").get()).toEqual({n:1001});
});
