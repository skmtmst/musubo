import {beforeEach,expect,it,vi} from 'vitest';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {dispatchOperatorEvent,sweepOperatorNotifications,ruleChannels,recipientPreview} from './operator-notification-dispatch.js';
import {markMailNotSent} from './mail-not-sent.js';
const mail=vi.hoisted(()=>vi.fn());
vi.mock('./operation-notifications.js',()=>({sendOperationEmail:mail}));
vi.mock('@line-crm/line-sdk',()=>({LineClient:class {constructor(){throw new Error('staff_LINE_forbidden');}}}));
let t:SqliteD1;
const env={} as never;
const input={lineAccountId:'a',eventType:'booking_created',sourceEventId:'booking',executionMode:'automatic' as const};
beforeEach(()=>{
 t=createTestD1();mail.mockReset();mail.mockResolvedValue(undefined);
 t.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('a','a','試験','fixture','fixture'),('b','b','別店','fixture','fixture');
 INSERT INTO staff_members(id,name,email,email_verified_at,role,api_key,account_scope,assigned_line_account_id)
 VALUES('s','担当','staff@example.test','2027-01-01','owner','fixture','accounts','a');
 INSERT INTO notification_rules(id,line_account_id,name,event_type,conditions,channels,is_active)
 VALUES('r','a','新しい予約','booking_created','{"recipientIds":["s"]}','["line","email"]',1);`);
});
it('保存済みLINEはメール1件と管理画面1件に読み替え、再発火でも重複しない',async()=>{
 expect(ruleChannels({channels:'["line","email"]'})).toEqual(['dashboard','email']);
 await dispatchOperatorEvent(t.db,env,input);await dispatchOperatorEvent(t.db,env,input);
 expect(mail).toHaveBeenCalledTimes(1);
 expect(t.raw.prepare('SELECT COUNT(*) n FROM notifications').get()).toEqual({n:1});
 expect(t.raw.prepare("SELECT COUNT(*) n FROM notification_deliveries WHERE channel='line'").get()).toEqual({n:0});
});
it.each(['missing','unverified','off'])('メール不可(%s)でも管理画面に必ず残す',async kind=>{
 if(kind==='missing')t.raw.exec("UPDATE staff_members SET email=NULL");
 if(kind==='unverified')t.raw.exec("UPDATE staff_members SET email_verified_at=NULL");
 if(kind==='off')t.raw.exec(`UPDATE staff_members SET notification_preferences='{"operator":{"email":false}}'`);
 await dispatchOperatorEvent(t.db,env,input);expect(mail).not.toHaveBeenCalled();
 expect(t.raw.prepare('SELECT COUNT(*) n FROM notifications').get()).toEqual({n:1});
 const reason=recipientPreview(t.raw.prepare('SELECT * FROM staff_members').get() as never,['line']).emailUnavailableReason;
 expect(reason).toBeTruthy();expect(t.raw.prepare("SELECT error_message_safe FROM notification_deliveries WHERE channel='email'").get()).toEqual({error_message_safe:reason});
});
it('別店のスタッフへメールを送らない',async()=>{
 t.raw.exec("UPDATE staff_members SET assigned_line_account_id='b'");
 await dispatchOperatorEvent(t.db,env,input);expect(mail).not.toHaveBeenCalled();
});
it('メールの受理不明は再送せず記録を残す',async()=>{
 mail.mockRejectedValue(new Error('timeout'));
 await dispatchOperatorEvent(t.db,env,input);
 await sweepOperatorNotifications(t.db,env,{now:new Date(Date.now()+86400000)});
 expect(mail).toHaveBeenCalledTimes(1);
 expect(t.raw.prepare("SELECT error_code FROM notification_deliveries WHERE channel='email'").get()).toEqual({error_code:'email_delivery_unknown'});
});
it('確実な未送信は予算内で回収できる',async()=>{
 const error=new Error('refused');markMailNotSent(error);mail.mockRejectedValueOnce(error);
 await dispatchOperatorEvent(t.db,env,input);
 await sweepOperatorNotifications(t.db,env,{now:new Date(Date.now()+3600000)});
 expect(mail).toHaveBeenCalledTimes(2);
});
it.each(['schedule_wait','provider_response_unknown'])('旧LINEの待ち行(%s)は記録を残して安全に処理する',async code=>{
 t.raw.exec(`INSERT INTO notification_instances(id,line_account_id,audience_type,definition_id,source_event_type,source_event_id,source_metadata_json,dedupe_key,status,created_at,updated_at)
 VALUES('old','a','operator','r','booking_created','old','{"channels":["line"],"ruleName":"新しい予約"}','old','pending','2020-01-01','2020-01-01');
 INSERT INTO notification_deliveries(id,line_account_id,instance_id,audience_type,recipient_type,recipient_id,channel,idempotency_key,status,retryable,attempts,queued_at,next_retry_at,execution_mode,error_code,updated_at)
 VALUES('old-line','a','old','operator','staff','s','line','old-key','retry_wait',1,${code==='schedule_wait'?0:1},'2020-01-01','2020-01-01','automatic','${code}','2020-01-01');`);
 await sweepOperatorNotifications(t.db,env);
 await sweepOperatorNotifications(t.db,env,{now:new Date(Date.now()+3600000)});
 expect(t.raw.prepare('SELECT COUNT(*) n FROM notifications').get()).toEqual({n:1});
 expect(mail).toHaveBeenCalledTimes(code==='schedule_wait'?1:0);
});
it.each(['lease:old','legacy-line-lease:old'])('旧借り札 %s は次の回収でも安全扱いへ変えない',async lease=>{
 await dispatchOperatorEvent(t.db,env,input);mail.mockClear();
 t.raw.exec("DELETE FROM notification_delivery_attempts WHERE delivery_id IN(SELECT id FROM notification_deliveries WHERE channel='email')");
 t.raw.prepare("UPDATE notification_deliveries SET channel='line',idempotency_key='legacy-converted',status='retry_wait',retryable=1,attempts=0,error_code='schedule_wait',updated_at=?,next_retry_at='2020-01-01' WHERE channel='email'").run(lease);
 await sweepOperatorNotifications(t.db,env);await sweepOperatorNotifications(t.db,env,{now:new Date(Date.now()+3600000)});
 expect(mail).not.toHaveBeenCalled();
 expect(t.raw.prepare("SELECT error_code FROM notification_deliveries WHERE channel='line'").get()).toEqual({error_code:'legacy_line_delivery_unknown'});
});
it('メール環境のない入口でも管理画面を先に出し、メールを回収へ残す',async()=>{
 await import('./operator-notification-dispatch.js').then(async({dispatchOperatorRule})=>{
  const rule=t.raw.prepare("SELECT * FROM notification_rules WHERE id='r'").get();
  await dispatchOperatorRule(t.db,undefined as never,rule as never,{...input,deferEmail:true});
 });
 expect(mail).not.toHaveBeenCalled();expect(t.raw.prepare('SELECT COUNT(*) n FROM notifications').get()).toEqual({n:1});
 await sweepOperatorNotifications(t.db,env,{now:new Date(Date.now()+3600000)});expect(mail).toHaveBeenCalledTimes(1);
});
it('勤務外の旧LINE行も管理画面に残し、緊急の分類を保つ',async()=>{
 await dispatchOperatorEvent(t.db,env,input);mail.mockClear();t.raw.exec("DELETE FROM notifications; DELETE FROM notification_delivery_attempts WHERE delivery_id IN(SELECT id FROM notification_deliveries WHERE channel='email')");
 t.raw.exec(`UPDATE notification_instances SET source_metadata_json=json_set(source_metadata_json,'$.conditions.onlyAvailable',json('true'),'$.conditions.importance','urgent');
 UPDATE notification_deliveries SET channel='line',idempotency_key='legacy-converted',status='retry_wait',retryable=1,attempts=0,error_code='schedule_wait',updated_at='2020-01-01',next_retry_at='2020-01-01' WHERE channel='email';`);
 await sweepOperatorNotifications(t.db,env);
 expect(mail).not.toHaveBeenCalled();expect(t.raw.prepare('SELECT category FROM notifications').get()).toEqual({category:'error'});
});
it.each(['line_rate_limited','line_temporary_failure'])('旧履歴%sは営業時間待ちでも受理不明を安全扱いへ変えない',async history=>{
 await dispatchOperatorEvent(t.db,env,input);mail.mockClear();t.raw.exec('DELETE FROM notifications');
 t.raw.prepare(`UPDATE notification_delivery_attempts SET outcome='retry_wait',error_code=? WHERE delivery_id IN(SELECT id FROM notification_deliveries WHERE channel='email')`).run(history);
 t.raw.exec(`UPDATE notification_instances SET source_metadata_json=json_set(source_metadata_json,'$.conditions.schedule','business_hours');
 UPDATE notification_deliveries SET channel='line',idempotency_key='legacy-converted',status='retry_wait',retryable=1,error_code='line_rate_limited',updated_at='2020-01-01',next_retry_at='2020-01-01' WHERE channel='email';`);
 await sweepOperatorNotifications(t.db,env);
 t.raw.exec("INSERT INTO booking_settings(id,line_account_id,timezone,business_hours_configured) VALUES('open','a','UTC',1)");
 for(let weekday=0;weekday<7;weekday++)t.raw.prepare("INSERT INTO booking_business_hours(id,booking_settings_id,weekday,start_time,end_time) VALUES(?, 'open',?,'00:00','23:59')").run('day'+weekday,weekday);
 await sweepOperatorNotifications(t.db,env,{now:new Date(Date.now()+3600000)});
 await sweepOperatorNotifications(t.db,env,{now:new Date(Date.now()+7200000)});
 expect(mail).toHaveBeenCalledTimes(history==='line_rate_limited'?1:0);
});
it('旧LINEが受付済みなら、既に存在するメールの待ち行も二重送信しない',async()=>{
 await dispatchOperatorEvent(t.db,env,input);mail.mockClear();
 const row=t.raw.prepare("SELECT instance_id FROM notification_deliveries WHERE channel='email'").get() as {instance_id:string};
 t.raw.exec("UPDATE notification_deliveries SET status='retry_wait',retryable=1,next_retry_at='2020-01-01',error_code='schedule_wait',attempts=0 WHERE channel='email'");
 t.raw.prepare(`INSERT INTO notification_deliveries(id,line_account_id,instance_id,audience_type,recipient_type,recipient_id,channel,idempotency_key,status,retryable,attempts,queued_at,execution_mode,updated_at,accepted_at)
 VALUES('accepted-line','a',?,'operator','staff','s','line','accepted-line','provider_accepted',0,1,'2020-01-01','automatic','2020-01-01','2020-01-01')`).run(row.instance_id);
 await sweepOperatorNotifications(t.db,env,{now:new Date(Date.now()+3600000)});
 expect(mail).not.toHaveBeenCalled();expect(t.raw.prepare("SELECT error_code FROM notification_deliveries WHERE channel='email'").get()).toEqual({error_code:'legacy_line_already_accepted'});
});
it.each([
 ['excluded','staff_line_not_connected',0,1],
 ['failed','line_authentication_failed',1,1],
 ['retry_wait','provider_response_unknown',1,0],
 ['provider_accepted',null,1,0],
] as const)('既存メール待ち行は旧LINEの%s/%sを区別する',async(status,code,attempts,sends)=>{
 t.raw.exec(`INSERT INTO notification_instances(id,line_account_id,audience_type,definition_id,source_event_type,source_event_id,source_metadata_json,dedupe_key,status,created_at,updated_at)
 VALUES('old','a','operator','r','booking_created','old','{"channels":["line","email"],"ruleName":"新しい予約"}','old','pending','2020-01-01','2020-01-01');`);
 t.raw.prepare(`INSERT INTO notification_deliveries(id,line_account_id,instance_id,audience_type,recipient_type,recipient_id,channel,idempotency_key,status,retryable,attempts,queued_at,next_retry_at,execution_mode,error_code,updated_at,accepted_at)
 VALUES('legacy-line','a','old','operator','staff','s','line','legacy-key',?,1,?,'2020-01-01','2020-01-01','automatic',?,'2020-01-01','2020-01-01')`).run(status,attempts,code);
 if(attempts)t.raw.prepare(`INSERT INTO notification_delivery_attempts(id,delivery_id,attempt_number,retry_key,outcome,error_code,attempted_at) VALUES('history','legacy-line',1,'legacy-key','failed',?,'2020-01-01')`).run(code);
 t.raw.exec(`INSERT INTO notification_deliveries(id,line_account_id,instance_id,audience_type,recipient_type,recipient_id,channel,idempotency_key,status,retryable,attempts,queued_at,next_retry_at,execution_mode,updated_at)
 VALUES('waiting-email','a','old','operator','staff','s','email','email-key','retry_wait',1,0,'2020-01-01','2020-01-01','automatic','2020-01-01');`);
 await sweepOperatorNotifications(t.db,env);expect(mail).toHaveBeenCalledTimes(sends);
});
it('3件になる条件は、回収でも管理画面とメールの両方で守る',async()=>{
 t.raw.exec(`UPDATE notification_rules SET conditions='{"recipientIds":["s"],"threshold":"three"}'`);
 await dispatchOperatorEvent(t.db,env,input);await sweepOperatorNotifications(t.db,env,{now:new Date(Date.now()+3600000)});
 expect(mail).not.toHaveBeenCalled();expect(t.raw.prepare('SELECT COUNT(*) n FROM notifications').get()).toEqual({n:0});
 await dispatchOperatorEvent(t.db,env,{...input,sourceEventId:'booking-2'});await dispatchOperatorEvent(t.db,env,{...input,sourceEventId:'booking-3'});
 await sweepOperatorNotifications(t.db,env,{now:new Date(Date.now()+7200000)});
 expect(mail).toHaveBeenCalledTimes(1);expect(t.raw.prepare('SELECT COUNT(*) n FROM notifications').get()).toEqual({n:1});
});
