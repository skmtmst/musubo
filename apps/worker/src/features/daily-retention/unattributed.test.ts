import {afterEach,beforeEach,expect,test,vi} from 'vitest';
import {Hono} from 'hono';
import {createTestD1,type SqliteD1} from '../../test-utils/d1-sqlite.js';
import type {Env} from '../../worker-env.js';
import {dailyRetention} from '../../routes/daily-retention.js';
import {runDailyRetention} from './retention.js';
import {deleteExpiredRestaurantRawEmails} from '../../services/restaurant-email-intake.js';
import {listUnattributedEmails,reviewUnattributedEmail,unattributedEmailSummary,unattributedEmailContent} from './unattributed.js';

let fixture:SqliteD1;
const now=new Date('2030-06-01T00:00:00Z');
beforeEach(()=>{
  fixture=createTestD1({foreignKeys:true});
  fixture.raw.exec(`INSERT INTO staff_members(id,name,role,api_key) VALUES
    ('operator','見本の運営','owner','key'),('other','別の運営','owner','other-key');
    INSERT INTO platform_admins(staff_id,is_active,activation_state) VALUES
    ('operator',1,'active'),('other',1,'active');`);
});
afterEach(()=>{vi.useRealTimers();fixture.raw.close();});
function email(id:string,date='2030-05-01',key='raw-key',status='quarantined') {
  fixture.raw.prepare(`INSERT INTO rt_inbound_emails(id,message_id,received_at,r2_key,status,quarantine_reason)
    VALUES(?,?,?,?,?,'address_unknown')`).run(id,'<'+id+'@private.example>',date,key,status);
}
function app(readOnly=false,staffId='operator') {
  const a=new Hono<Env>();
  a.use('*',async(c,next)=>{
    c.set('staff',{id:staffId,name:'見本の運営',role:'owner',readOnly,permissionKeys:['/ops'],tenantId:null});
    await next();
  });
  a.route('/',dailyRetention);return a;
}
const url='/api/ops/retention/unattributed';
function request(path='',method='GET',readOnly=false,staffId='operator',db=fixture.db){
  return app(readOnly,staffId).request(url+path,{method},{DB:db} as Env['Bindings']);
}
test('確認と取り消しは再送しても同じ状態を返し、再確認だけ日時と担当者を更新する',async()=>{
  email('mail');vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(now);
  const first=await (await request('/mail/review','POST')).json();
  expect(first).toEqual({success:true,data:{reviewedAt:now.toISOString(),reviewedByName:'見本の運営'}});
  vi.setSystemTime(new Date(now.getTime()+1000));
  expect(await (await request('/mail/review','POST',false,'other')).json()).toEqual(first);
  for(let i=0;i<2;i++)expect(await (await request('/mail/review','DELETE')).json())
    .toEqual({success:true,data:{reviewedAt:null,reviewedByName:null}});
  const second=await (await request('/mail/review','POST',false,'other')).json();
  expect(second).toEqual({success:true,data:{reviewedAt:new Date(now.getTime()+1000).toISOString(),reviewedByName:'別の運営'}});
  expect(fixture.raw.prepare("SELECT COUNT(*) n FROM platform_audit_logs WHERE action='retention.email.unreview' AND detail='{\"emailId\":\"mail\"}'").get()).toEqual({n:2});
});
test.each(['POST','DELETE'])('%sは閲覧のみ・一般担当者を拒み、監査保存失敗でも印を変えない',async method=>{
  email('mail');await request('/mail/review','POST');
  expect((await request('/mail/review',method,true)).status).toBe(403);
  fixture.raw.exec("DELETE FROM platform_admins WHERE staff_id='other'");
  expect((await request('/mail/review',method,false,'other')).status).toBe(403);
  const before=fixture.raw.prepare('SELECT * FROM rt_unattributed_email_reviews').all();
  fixture.raw.exec("CREATE TRIGGER audit_failed BEFORE INSERT ON platform_audit_logs BEGIN SELECT RAISE(ABORT,'audit failed'); END");
  expect((await request('/mail/review',method)).status).toBe(500);
  expect(fixture.raw.prepare('SELECT * FROM rt_unattributed_email_reviews').all()).toEqual(before);
});
test.each(['POST','DELETE'])('%sは原文削除後410・対象外404とし確認印を変えない',async method=>{
  email('mail');await request('/mail/review','POST');
  fixture.raw.exec("UPDATE rt_inbound_emails SET r2_key='',status='raw_deleted' WHERE id='mail'");
  const gone=await request('/mail/review',method);
  expect(gone.status).toBe(410);expect(await gone.json()).toMatchObject({code:'RAW_EMAIL_GONE',reason:'raw_gone'});
  expect(fixture.raw.prepare('SELECT COUNT(*) n FROM rt_unattributed_email_reviews').get()).toEqual({n:1});
  email('other','2030-05-01','key','received');
  expect((await request('/other/review',method)).status).toBe(404);
  expect((await request('/missing/review',method)).status).toBe(404);
});
test.each([true,false])('同時の確認と取り消しは各batchの保存状態を返す（取り消し先行=%s）',async undoFirst=>{
  email('mail');
  const add=()=>reviewUnattributedEmail(fixture.db,'mail','operator');
  const undo=()=>reviewUnattributedEmail(fixture.db,'mail',null);
  const [first,second]=await Promise.all(undoFirst?[undo(),add()]:[add(),undo()]);
  expect(first).toMatchObject({kind:'available',reviewedByName:undoFirst?null:'見本の運営'});
  expect(second).toMatchObject({kind:'available',reviewedByName:undoFirst?'見本の運営':null});
  const rows=await listUnattributedEmails(fixture.db,50,0,now);
  expect(rows.items[0]).toMatchObject({reviewedAt:second.kind==='available'?second.reviewedAt:null,
    reviewedByName:undoFirst?'見本の運営':null});
});
test('確認直前に原文が消えても確認印を新しく付けない',async()=>{
  email('mail');const batch=fixture.db.batch.bind(fixture.db);
  const db={...fixture.db,batch:(statements:D1PreparedStatement[])=>{
    fixture.raw.exec("UPDATE rt_inbound_emails SET r2_key=''");return batch(statements);
  }} as D1Database;
  expect((await request('/mail/review','POST',false,'operator',db)).status).toBe(410);
  expect(fixture.raw.prepare('SELECT COUNT(*) n FROM rt_unattributed_email_reviews').get()).toEqual({n:0});
});
test('全件から絞り込んだ件数と一覧・summaryが期限14日の境界と原文削除後にも一致する',async()=>{
  email('edge','2030-03-17T00:00:00Z');
  email('after','2030-03-17T00:00:01Z');
  email('reviewed','2030-03-10');await reviewUnattributedEmail(fixture.db,'reviewed','operator');
  email('gone','2020-01-01','','raw_deleted');
  email('outside','2030-01-01','key','received');
  const summary=await unattributedEmailSummary(fixture.db,now);
  expect(summary).toEqual({total:4,unreviewed:2,expiringSoon:1,reviewed:1});
  for(const [filter,count] of [['all',4],['unreviewed',2],['expiring',1],['reviewed',1]] as const) {
    const result=await listUnattributedEmails(fixture.db,1,0,now,{filter});
    expect(result.total).toBe(count);expect(result.items).toHaveLength(1);
  }
  const result=await listUnattributedEmails(fixture.db,50,0,now,{filter:'expiring'});
  expect(result.items.map(row=>[row.id,row.remainingDays])).toEqual([['edge',14]]);
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(now);
  expect(await (await request('/summary')).json()).toMatchObject({data:summary});
  expect(await (await request('?filter=expiring&limit=1&offset=0')).json()).toMatchObject({data:{items:[{id:'edge'}]}});
});
test.each(['expiring','newest'] as const)('同じ瞬間の日時表記が違っても%sのページまたぎに重複・抜けがない',async sort=>{
  for(const id of ['e','b','d','a','c'])email(id,id==='e'?'2030-05-01T09:00:00+09:00':'2030-05-01 00:00:00');
  email('later','2030-05-02');
  const ids:string[]=[];
  for(let offset=0;offset<6;offset+=2){
    const page=await listUnattributedEmails(fixture.db,2,offset,now,{sort});
    expect(page.total).toBe(6);ids.push(...page.items.map(row=>row.id));
  }
  expect(ids).toEqual(sort==='newest'?['later','a','b','c','d','e']:['a','b','c','d','e','later']);
  expect(new Set(ids).size).toBe(6);
});
test.each(['?filter=nope','?sort=nope','?filter=','?sort=','?filter=all%27%20OR%201=1','?limit=0','?offset=-1'])('未知・不正な一覧条件%sは400',async query=>{
  expect((await request(query)).status).toBe(400);
});
test('確認日時を保持したまま、無効または存在しない担当者の名前をnullとする',async()=>{
  email('mail');const first=await (await request('/mail/review','POST',false,'other')).json() as {data:{reviewedAt:string}};
  fixture.raw.exec("UPDATE staff_members SET is_active=0 WHERE id='other'");
  const row=(await listUnattributedEmails(fixture.db,50,0,now)).items[0];
  expect(row).toMatchObject({reviewedAt:first.data.reviewedAt,reviewedByName:null});
  fixture.raw.exec("DELETE FROM platform_admins WHERE staff_id='other'; DELETE FROM staff_members WHERE id='other'");
  expect(await (await request('/mail/review','POST')).json())
    .toEqual({success:true,data:{reviewedAt:first.data.reviewedAt,reviewedByName:null}});
});
test('名前・店名・予約番号入りの原文があっても一覧の返事のどこにも転記せずR2を読まない',async()=>{
  email('mail');
  fixture.raw.exec(`UPDATE rt_inbound_emails SET message_id='見本のお客さま 銀座見本店 BOOKING-SECRET',
    quarantine_reason='見本のお客さま',r2_key='private-raw-key'`);
  const get=vi.fn(async()=>({subject:'【食べログ】見本のお客さま BOOKING-SECRET 銀座見本店',from:'customer@private-name.example'}));
  const response=await app().request(url,{}, {DB:fixture.db,RAW_MAIL:{get}} as unknown as Env['Bindings']);
  const body=await response.text();
  expect(JSON.parse(body).data.items[0]).toMatchObject({subject:'●●',sender:'●●'});
  for(const secret of ['見本のお客さま','銀座見本店','BOOKING-SECRET','private-name','private-raw-key'])
    expect(body).not.toContain(secret);
  expect(get).not.toHaveBeenCalled();
});
test('配送先は受信時メタデータだけから中略し、Toヘッダ・原文・完全な識別子を応答と監査へ出さない',async()=>{
  email('mail');
  const {sha256Hex}=await import('../../middleware/auth/credentials/auth.js');
  fixture.raw.prepare('INSERT INTO admin_sessions(token_hash,staff_id,expires_at,step_up_at) VALUES(?,?,?,?)')
    .run(await sha256Hex('session'),'operator',new Date(Date.now()+60000).toISOString(),new Date().toISOString());
  const localPart='r-8f3k1111222233334444555566669a2m';
  const get=vi.fn(async()=>({size:200,customMetadata:{localPart,domain:'r.musubo.jp'},
    arrayBuffer:async()=>new TextEncoder().encode('To: forged@example.test\r\nSubject: private\r\n\r\nbody').buffer}));
  const env={DB:fixture.db,RAW_MAIL:{get}} as unknown as Env['Bindings'];
  expect((await app().request(url+'/mail/headers',{},env)).status).toBe(401);
  expect(get).not.toHaveBeenCalled();
  const response=await app().request(url+'/mail/headers',{headers:{Cookie:'lh_admin_session=session'}},env);
  const body=await response.text();
  expect(JSON.parse(body).data.recipient).toBe('r-8f3k...9a2m@r.musubo.jp');
  expect(body).not.toContain(localPart);expect(body).not.toContain('forged');
  expect(JSON.stringify(fixture.raw.prepare('SELECT detail FROM platform_audit_logs').all())).not.toContain(localPart);
  const missing={RAW_MAIL:{get:async()=>({size:20,arrayBuffer:async()=>new TextEncoder().encode('To: forged@example.test\r\nSubject: subject\r\n\r\nbody').buffer})}} as unknown as Env['Bindings'];
  expect(await unattributedEmailContent(missing,'key')).toMatchObject({kind:'available',recipient:null});
});


test.each([undefined,'false','true'] as const)('店が分からない原文は承認%sの時、承認済みなら消し、未承認なら店の分だけ消す',async approved=>{
  fixture.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('account','channel','見本','','');
    INSERT INTO rt_organizations(id,account_id,name) VALUES('org','account','見本の会社'); INSERT INTO rt_stores(id,organization_id,name,code) VALUES('store','org','見本の店','main')`);
  email('unknown','2020-01-01','unknown-key');email('owned','2020-01-02','owned-key','received');
  fixture.raw.exec("UPDATE rt_inbound_emails SET store_id='store' WHERE id='owned'");
  const deletion=vi.fn(async(_keys:unknown)=>{});
  const result=await deleteExpiredRestaurantRawEmails({DB:fixture.db,RAW_MAIL:{delete:deletion},
    DAILY_UNATTRIBUTED_RETENTION_APPROVED:approved} as unknown as Env['Bindings'],{now});
  const keys=approved==='true'?['unknown-key','owned-key']:['owned-key'];
  expect(result).toMatchObject({checked:keys.length,deleted:keys.length,failed:0});
  expect(deletion.mock.calls).toEqual([[keys]]);
  expect(fixture.raw.prepare("SELECT status,r2_key FROM rt_inbound_emails WHERE id='unknown'").get())
    .toEqual(approved==='true'?{status:'raw_deleted',r2_key:''}:{status:'quarantined',r2_key:'unknown-key'});
});

test.each(['legacy','anonymized'] as const)('原文削除済み30件を%s処理後も数と期限順から除き、ページを一意に分ける',async cleanup=>{
  for(let i=0;i<30;i++)email('gone-'+String(i).padStart(2,'0'),'2020-01-01','key-'+i);
  const deletion=vi.fn(async(_keys:unknown)=>{});
  const bindings={DB:fixture.db,RAW_MAIL:{delete:deletion},DAILY_UNATTRIBUTED_RETENTION_APPROVED:'true'} as unknown as Env['Bindings'];
  if(cleanup==='legacy')await deleteExpiredRestaurantRawEmails(bindings,{now});
  else {
    await runDailyRetention(bindings,{now});
    await runDailyRetention(bindings,{now});
  }
  expect(fixture.raw.prepare("SELECT COUNT(*) n FROM rt_inbound_emails WHERE r2_key='' AND status='raw_deleted'").get()).toEqual({n:30});
  const replaced=fixture.raw.prepare("SELECT COUNT(*) n FROM rt_inbound_emails WHERE message_id LIKE 'sha256:%'").get();
  expect(replaced).toEqual({n:cleanup==='legacy'?0:30});
  email('expiring','2030-03-10');email('fresh','2030-05-01');
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(now);
  expect(await (await request('/summary')).json()).toMatchObject({data:{total:32,unreviewed:2,expiringSoon:1,reviewed:0}});
  const urgent=await (await request('?filter=expiring&sort=expiring&limit=5')).json() as {data:{total:number;items:{id:string}[]}};
  expect(urgent.data.total).toBe(1);expect(urgent.data.items.map(row=>row.id)).toEqual(['expiring']);
  const pending=await listUnattributedEmails(fixture.db,5,0,now,{filter:'unreviewed'});
  expect(pending.total).toBe(2);expect(pending.items.map(row=>row.id)).toEqual(['expiring','fresh']);
  const ids:string[]=[];
  for(let offset=0;offset<32;offset+=5){
    const page=await listUnattributedEmails(fixture.db,5,offset,now,{filter:'all',sort:'expiring'});
    expect(page.total).toBe(32);ids.push(...page.items.map(row=>row.id));
    for(const row of page.items)expect(row.rawAvailable).toBe(!row.id.startsWith('gone-'));
  }
  expect(ids).toEqual(['expiring','fresh',...Array.from({length:30},(_,i)=>'gone-'+String(i).padStart(2,'0'))]);
  expect(new Set(ids).size).toBe(32);
  const first=await (await request('?filter=all&sort=expiring&limit=5')).json();
  expect(first).toMatchObject({data:{items:[{id:'expiring',rawAvailable:true},{id:'fresh',rawAvailable:true},
    {rawAvailable:false},{rawAvailable:false},{rawAvailable:false}]}});
});
