import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {saveStampCard,grantStamps,reverseStampEntry,requestPaperStamps,applyPaperStamps,stampWallet} from './visit-stamps.js';
import {stampNotifySettings,saveStampNotifySettings} from './visit-stamp-notify-settings.js';
import {processVisitStampAwards} from './visit-stamp-notify.js';
const tenant='00000000-0000-4000-8000-000000000001';let f:SqliteD1;
const settings={mode:'visit' as const,amountUnit:1000,maxPerVisit:100,firstVisitBonus:0,receiptBonus:0,expiryBasis:'none' as const,expiryMonths:null,timezone:'Asia/Tokyo',slotCount:10,multipliers:[],rankMultipliers:[],rewards:[{id:'goal',name:'ゴール特典',stamps:10}]};
beforeEach(()=>{f=createTestD1({now:()=>new Date()});for(const shop of ['shop','other'])f.raw.prepare('INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES(?,?,?,\'fixture\',\'fixture\',?)').run(shop,shop,shop,tenant);f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend','U-friend','shop'),('other-friend','U-other','other')");f.raw.prepare("INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('staff','店員','admin','fixture',?)").run(tenant);});
afterEach(()=>f.raw.close());
const on=()=>saveStampNotifySettings(f.db,'shop',{enabled:true,expectedVersion:0});
const card=(milestone=false)=>saveStampCard(f.db,tenant,{name:'来店カード',accountIds:['shop'],active:true,expectedVersion:0,settings,...milestone?{rewardRule:'milestone' as const}:{}});
const grant=(id:string,count=1,requestId='grant',at?:string)=>grantStamps(f.db,{cardId:id,friendId:'friend',accountId:'shop',count,reason:'来店',kind:'manual',actorId:'staff',requestId,...at?{at}:{}});
const send=(dispatch=vi.fn(async(_r:Request)=>new Response('{}',{status:200})))=>processVisitStampAwards(f.db,{now:new Date(),proxyBaseUrl:'https://proxy.test',proxyDispatch:dispatch});
it('初期オフ・同時編集は409・プレビューは1通',async()=>{expect(await stampNotifySettings(f.db,'shop')).toMatchObject({enabled:false,version:0,consumesMessages:1});await on();await expect(saveStampNotifySettings(f.db,'shop',{enabled:false,expectedVersion:0})).rejects.toMatchObject({status:409});expect((await stampNotifySettings(f.db,'other')).enabled).toBe(false);});
it.each([false,true])('複数個と特典到達は1通だけ・同じ依頼と同時送信も二重にならない (%s)',async milestone=>{await on();const c=await card(milestone);await grant(c.id,3,'first');await grant(c.id,3,'first');const texts:string[]=[];const dispatch=vi.fn(async(r:Request)=>{const b=await r.json() as {to:string;messages:{text:string}[]};expect(b.to).toBe('U-friend');expect(b.messages).toHaveLength(1);expect(r.headers.get('X-Line-Harness-Source')).toBeNull();texts.push(b.messages[0].text);return new Response('{}',{status:200});});await Promise.all([send(dispatch),send(dispatch)]);expect(dispatch).toHaveBeenCalledTimes(1);expect(texts[0]).toContain('現在3個です。次の特典まであと7個');await grant(c.id,8,'second');await send(dispatch);expect(dispatch).toHaveBeenCalledTimes(2);expect(texts[1]).toContain('特典に届きました');expect(texts[1]).not.toContain('次の特典まで');});
it('オフで押した分をオン後に拾わず、オンより前の来店にも送らない',async()=>{const c=await card();await grant(c.id);await on();await grant(c.id,1,'old','2020-01-01T00:00:00Z');const d=vi.fn(async()=>new Response('{}'));await send(d);expect(d).not.toHaveBeenCalled();expect(f.raw.prepare('SELECT COUNT(*) n FROM notification_instances').get()).toEqual({n:0});});
it.each(['off','blocked','other','reverse'])('送信直前の不適格を除外する %s',async mode=>{await on();const c=await card();await grant(c.id);if(mode==='off')await saveStampNotifySettings(f.db,'shop',{enabled:false,expectedVersion:1});if(mode==='blocked')f.raw.exec("UPDATE friends SET is_following=0 WHERE id='friend'");if(mode==='other')f.raw.exec("UPDATE friends SET line_account_id='other' WHERE id='friend'");if(mode==='reverse'){const e=f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key='grant'").get() as {id:string};await reverseStampEntry(f.db,e.id,tenant,'staff','取消');}const d=vi.fn(async()=>new Response('{}'));await send(d);expect(d).not.toHaveBeenCalled();expect(f.raw.prepare('SELECT status FROM notification_deliveries').get()).toEqual({status:'excluded'});});
it('送信結果不明でも押印は成功し、自動再送しない',async()=>{await on();const c=await card();expect((await grant(c.id,2)).balance).toBe(2);const d=vi.fn(async()=>{throw new Error('unknown');});await send(d);await send(d);expect(d).toHaveBeenCalledTimes(1);expect(f.raw.prepare('SELECT status,retryable FROM notification_deliveries').get()).toEqual({status:'failed',retryable:0});});
it.each([false,true])('紙の承認を1通通知する %s',async milestone=>{await on();const c=await card(milestone);await stampWallet(f.db,c.id,'friend','shop');const p=await requestPaperStamps(f.db,c.id,'friend','shop','https://photos.test/p.png',4);await applyPaperStamps(f.db,p.id,tenant,'staff',true,'確認');const d=vi.fn(async()=>new Response('{}'));await send(d);expect(d).toHaveBeenCalledTimes(1);});

it.each(['staff','storefront'] as const)('旧方式の%s QRも押した店の本人に1通',async kind=>{
 await on();f.raw.exec("UPDATE line_accounts SET liff_id='123-fixture' WHERE id='shop'");const c=await card();
 const {issueStampQr,redeemStampQr}=await import('./visit-stamp-qr.js');
 const qr=await issueStampQr(f.db,c.id,'shop','staff',kind,{requestId:'issue',sessionId:'session',count:2});
 const t=new URL(qr.url).searchParams.get('token')!;
 expect((await redeemStampQr(f.db,'shop','friend',t,'scan')).status).toBe('success');
 await redeemStampQr(f.db,'shop','friend',t,'scan');const d=vi.fn(async(r:Request)=>{expect((await r.json() as {to:string}).to).toBe('U-friend');return new Response('{}');});await send(d);expect(d).toHaveBeenCalledTimes(1);
});
it('同じ来店がカード2枚に付いても通知は1通にまとめる',async()=>{
 await on();await card();await card();
 f.raw.exec("INSERT INTO rt_organizations(id,account_id,name) VALUES('org','shop','試験');INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','店','STORE','shop');INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status,line_uid) VALUES('visit','store','walk_in','試験',1,datetime('now'),datetime('now','+1 hour'),'visited','U-friend')");
 f.raw.prepare("UPDATE rt_reservations SET starts_at=? WHERE id='visit'").run(new Date(Date.now()+1000).toISOString());
 const {reconcileStampVisit}=await import('./visit-stamps.js');await reconcileStampVisit(f.db,'restaurant','visit');await reconcileStampVisit(f.db,'restaurant','visit');f.raw.exec('DELETE FROM visit_stamp_visit_queue');
 const d=vi.fn(async(r:Request)=>{const b=await r.json() as {messages:{text:string}[]};expect(b.messages).toHaveLength(1);expect(b.messages[0].text.split('\n')).toHaveLength(2);return new Response('{}');});await send(d);expect(d).toHaveBeenCalledTimes(1);
});
it('最後の特典を超えた後は「あと0個」と表示しない',async()=>{await on();const c=await card();await grant(c.id,10,'goal');await send();await grant(c.id,1,'after');const d=vi.fn(async(r:Request)=>{const b=await r.json() as {messages:{text:string}[]};expect(b.messages[0].text).toContain('現在11個');expect(b.messages[0].text).not.toContain('あと');return new Response('{}');});await send(d);expect(d).toHaveBeenCalledTimes(1);});
it('内部の移し替えはpaper扱いでも通知しない',async()=>{
 await on();const c=await card(true);const {currentStampIssueContext}=await import('./visit-stamp-issues.js');const {acceptStampAward}=await import('./visit-stamp-awards.js');
 await stampWallet(f.db,c.id,'friend','shop');const ctx=await currentStampIssueContext(f.db,c.id,'friend','shop');
 await acceptStampAward(f.db,ctx,{cardId:c.id,friendId:'friend',accountId:'shop',count:3,reason:'残りの移し替え',kind:'paper',actorId:'staff',requestId:'internal'});
 const d=vi.fn(async()=>new Response('{}'));await send(d);expect(d).not.toHaveBeenCalled();
});
it('共通カードは店だけの特典までの残りと到達を知らせる',async()=>{
 await on();const {saveGroupCard,saveStoreRules}=await import('./visit-stamp-group.js');
 const group=await saveGroupCard(f.db,tenant,{name:'共通',settings,policy:{minAmountUnit:500,maxAmountUnit:2000,allowVisitMode:true,allowStoreRewards:true,maxStampsPerVisit:100},active:true,expectedVersion:0,stores:[{accountId:'shop',transferMode:'move'},{accountId:'other',transferMode:'move'}]});
 await saveStoreRules(f.db,tenant,'shop',{mode:'visit',amountUnit:1000,maxPerVisit:100,firstVisitBonus:0,receiptBonus:0,multipliers:[],rankMultipliers:[],stampInterval:{mode:'none'},rewards:[{id:'local',name:'この店の特典',stamps:5}]},1);
 await grant(group.id,3,'first');const texts:string[]=[];const d=vi.fn(async(r:Request)=>{texts.push((await r.json() as {messages:{text:string}[]}).messages[0].text);return new Response('{}');});await send(d);expect(texts[0]).toContain('あと2個');await grant(group.id,2,'next');await send(d);expect(texts[1]).toContain('この店の特典');expect(texts[1]).toContain('特典に届きました');
});
it('設定にオンの日時が残っていてもoffなら送らない',async()=>{
 await on();const c=await card();await grant(c.id);
 f.raw.exec("UPDATE account_settings SET value=json_set(value,'$.data.enabled',json('false')) WHERE key='visit_stamp.award_notification_v1'");
 const d=vi.fn(async()=>new Response('{}'));await send(d);expect(d).not.toHaveBeenCalled();
});
it.each(['feature','emergency'])('停止中の店に6件あっても他店へ届き、再開後に全部届く %s',async mode=>{
 await on();const c=await card();for(let n=0;n<6;n++)await grant(c.id,1,'wait'+n);
 await saveStampNotifySettings(f.db,'other',{enabled:true,expectedVersion:0});const other=await saveStampCard(f.db,tenant,{name:'別の店',accountIds:['other'],active:true,expectedVersion:0,settings});
 await grantStamps(f.db,{cardId:other.id,friendId:'other-friend',accountId:'other',count:1,reason:'別の店',kind:'manual',actorId:'staff',requestId:'other'});
 if(mode==='feature')f.raw.exec("INSERT INTO account_settings(line_account_id,key,value) VALUES('shop','feature.visit_stamps','false')");
 else f.raw.exec("INSERT INTO operation_control_sets(scope_key,line_account_id,version,states_json,updated_at) VALUES('shop','shop',1,'{\"reminder_dispatch\":\"stopped\"}',datetime('now'))");
 const d=vi.fn(async(r:Request)=>{expect((await r.json() as {to:string}).to).toBe('U-other');return new Response('{}');});await send(d);expect(d).toHaveBeenCalledTimes(1);
 if(mode==='feature')f.raw.exec("DELETE FROM account_settings WHERE key='feature.visit_stamps'");else f.raw.exec('DELETE FROM operation_control_sets');
 const resumed=vi.fn(async()=>new Response('{}'));await send(resumed);expect(resumed).toHaveBeenCalledTimes(6);
});
it('共通カードへ残りを移しても、押印通知は増えない',async()=>{
 await on();const old=await card(true);await grant(old.id,7);await send();
 const {saveGroupCard}=await import('./visit-stamp-group.js');const {prepareGroupStamp,processGroupStampTransfers}=await import('./visit-stamp-group-transfer.js');
 const group=await saveGroupCard(f.db,tenant,{name:'共通',settings,policy:{minAmountUnit:500,maxAmountUnit:2000,allowVisitMode:true,allowStoreRewards:true,maxStampsPerVisit:100},active:true,expectedVersion:0,stores:[{accountId:'shop',transferMode:'move'},{accountId:'other',transferMode:'move'}]});
 await prepareGroupStamp(f.db,'shop','friend');await processGroupStampTransfers(f.db);await stampWallet(f.db,group.id,'friend','shop');
 const d=vi.fn(async()=>new Response('{}'));await send(d);expect(d).not.toHaveBeenCalled();expect(f.raw.prepare("SELECT COUNT(*) n FROM notification_instances WHERE source_event_type='visit_stamp_award'").get()).toEqual({n:1});
});
it('来店の残りが30分処理できなければ、通知を失敗として残す',async()=>{
 await on();const c=await card();await grant(c.id);
 f.raw.exec("UPDATE notification_instances SET created_at=datetime('now','-31 minutes'),source_metadata_json=json_set(source_metadata_json,'$.visitKey','restaurant:stuck');INSERT INTO visit_stamp_visit_queue(kind,visit_id) VALUES('restaurant','stuck')");
 const d=vi.fn(async()=>new Response('{}'));await send(d);expect(d).not.toHaveBeenCalled();expect(f.raw.prepare('SELECT status,error_code FROM notification_deliveries').get()).toEqual({status:'failed',error_code:'stamp_operation_pending_timeout'});
});
it('後から同じ来店に付いたカードは再送せず、省いた記録を残す',async()=>{
 await on();const c=await card();await grant(c.id);await send();
 const original=f.raw.prepare("SELECT id,card_id,friend_id,line_account_id FROM visit_stamp_entries WHERE idempotency_key='grant'").get() as {id:string;card_id:string;friend_id:string;line_account_id:string};
 f.raw.prepare("UPDATE notification_instances SET dedupe_key='visit-stamp-award:late-visit'").run();
 f.raw.prepare("UPDATE notification_deliveries SET idempotency_key='visit-stamp-award:late-visit'").run();
 f.raw.prepare("INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,idempotency_key,visit_key,occurred_at) VALUES('late',?,?,?,'visit',1,'会計が後になった','late','late-visit',?)").run(original.card_id,original.friend_id,original.line_account_id,new Date().toISOString());
 const {stampNotifyQueue}=await import('./visit-stamp-notify-queue.js');await stampNotifyQueue(f.db,'late','friend').run();
 const row=f.raw.prepare('SELECT source_metadata_json FROM notification_instances').get() as {source_metadata_json:string};expect(JSON.parse(row.source_metadata_json).items[1]).toMatchObject({entryId:'late',suppressedAfterClaim:true});const d=vi.fn(async()=>new Response('{}'));await send(d);expect(d).not.toHaveBeenCalled();
});
it('LINEが明確に送信枠を断った時は結果不明と区別する',async()=>{await on();const c=await card();await grant(c.id);await send(vi.fn(async()=>new Response('{}',{status:429})));expect(f.raw.prepare('SELECT error_code,retryable FROM notification_deliveries').get()).toEqual({error_code:'line_quota_rejected',retryable:0});});
it('統合会員の財布が別の店にあっても、QRを押した店の本人へだけ送る',async()=>{
 await on();f.raw.prepare('INSERT INTO users(id,tenant_id) VALUES(?,?)').run('person',tenant);f.raw.exec("UPDATE friends SET user_id='person';UPDATE line_accounts SET liff_id='123-fixture' WHERE id='shop'");
 const c=await saveStampCard(f.db,tenant,{name:'共用',accountIds:['other','shop'],active:true,expectedVersion:0,settings});await stampWallet(f.db,c.id,'other-friend','other');
 const {issueStampQr,redeemStampQr}=await import('./visit-stamp-qr.js');const qr=await issueStampQr(f.db,c.id,'shop','staff','staff',{requestId:'issue',sessionId:'session',count:2});await redeemStampQr(f.db,'shop','friend',new URL(qr.url).searchParams.get('token')!,'scan');
 const d=vi.fn(async(r:Request)=>{expect((await r.json() as {to:string}).to).toBe('U-friend');return new Response('{}');});await send(d);expect(d).toHaveBeenCalledTimes(1);expect(f.raw.prepare('SELECT line_account_id,recipient_id FROM notification_deliveries').get()).toEqual({line_account_id:'shop',recipient_id:'friend'});
});
