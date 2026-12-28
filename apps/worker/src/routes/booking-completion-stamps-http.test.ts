import { Hono } from 'hono';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { VisitStampSettings } from '@line-crm/shared';
import { createMileageRule, processPendingMileageEvents, saveMileageEarningRuleDraft, publishMileageEarningRule, getMileageEarningRulesV6 } from '@line-crm/db';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { grantStamps, processVisitStampQueue, saveStampCard, VISIT_STAMP_REPLY_QUERY_LIMIT } from '../services/visit-stamps.js';
import { countD1Calls } from '../test-utils/d1-call-counter.js';
import { awardActivityMileage } from '../services/activity-mileage.js';
import type { Env } from '../worker-env.js';
vi.mock('../services/account-access.js', async (original) => ({
  ...await original<typeof import('../services/account-access.js')>(),
  canAccessAllLineAccounts: vi.fn(async (_db, _staff, ids: string[]) => ids.every(id => id === 'a')),
}));
const { default: booking } = await import('./booking.js');
const tenant='00000000-0000-4000-8000-000000000001';
const settings: VisitStampSettings = {mode:'visit',stampInterval:{mode:'none'},amountUnit:1000,maxPerVisit:10,firstVisitBonus:0,expiryMonths:null,timezone:'Asia/Tokyo',multipliers:[],rankMultipliers:[],rewards:[{id:'goal',name:'QA-409',stamps:10}]};
let f:SqliteD1;
let app:Hono<Env>;
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('external access forbidden'); }));
  f=createTestD1();
  f.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES ('a','ch-a','QA-409','fake','fake','${tenant}');
    INSERT INTO account_styles(line_account_id,style,selected_at,updated_at) VALUES ('a','standard','2026-12-09','2026-12-09');
    INSERT INTO friends(id,line_user_id,line_account_id) VALUES ('f','U-test','a');
    INSERT INTO staff(id,line_account_id,name,display_name) VALUES ('s','a','QA-409','QA-409');
    INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES ('m','a','QA-409',60,0);
    INSERT INTO bookings(id,line_account_id,friend_id,staff_id,menu_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at)
    VALUES ('b','a','f','s','m','2999-01-12T10:00:00Z','2999-01-12T11:00:00Z','2999-01-12T11:00:00Z','confirmed',0,'2026-12-09T00:00:00Z');`);
  app=new Hono<Env>();
  app.use('*',async(c,next)=>{c.set('staff',{id:'owner',name:'QA-409',role:'owner',readOnly:false});await next();});
  app.route('/',booking);
});
afterEach(()=>{f.raw.close();vi.unstubAllGlobals();});
const card = (active=true, overrides:Partial<VisitStampSettings>={}) => saveStampCard(f.db,tenant,{name:'QA-409',active,settings:{...settings,...overrides},accountIds:['a'],expectedVersion:0});
function request(path:string, method:string, body?:unknown) {
  return app.request(`${path}?account_id=a`,{method,headers:{'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})},{DB:f.db} as Env['Bindings']);
}
const complete=()=>request('/api/booking/admin/requests/b','PATCH',{action:'complete'});
const undo=()=>request('/api/booking/admin/bookings/b/visit','DELETE');
const balance=()=>Number((f.raw.prepare('SELECT COALESCE(SUM(delta),0) n FROM visit_stamp_entries').get() as {n:number}).n);
test('完了APIで即時に1つ付き、cronを重ねても増えない',async()=>{
  await card();const version=(f.raw.prepare("SELECT lock_version v FROM bookings WHERE id='b'").get() as {v:number}).v;expect((await complete()).status).toBe(200);expect(balance()).toBe(1);
  expect(f.raw.prepare("SELECT lock_version v FROM bookings WHERE id='b'").get()).toEqual({v:version+1});
  await processVisitStampQueue({DB:f.db} as Env['Bindings']);await processVisitStampQueue({DB:f.db} as Env['Bindings']);
  expect(balance()).toBe(1);
  expect(f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE kind='visit' AND visit_key='booking:b'").get()).toEqual({n:1});
});
test('来店ボタンからの完了も同じ仕組みで1つだけ付く',async()=>{
  await card();expect((await request('/api/booking/admin/bookings/b/visit','POST',{kind:'visited'})).status).toBe(200);expect(balance()).toBe(1);
});
test('完了→戻す→完了を繰り返しても自動分は1つ、手動分は取り消さない',async()=>{
  const c=await card();
  await grantStamps(f.db,{cardId:c.id,friendId:'f',accountId:'a',count:3,kind:'manual',reason:'QA-409 手押し',actorId:null,requestId:'manual-409',visitKey:'booking:b'});
  for(let i=0;i<3;i++){
    expect((await complete()).status).toBe(200);expect(balance()).toBe(4);
    expect((await undo()).status).toBe(200);expect(balance()).toBe(3);
  }
  expect((await complete()).status).toBe(200);await processVisitStampQueue({DB:f.db} as Env['Bindings']);expect(balance()).toBe(4);
  expect(f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE kind='visit'").get()).toEqual({n:1});
  expect(f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries r JOIN visit_stamp_entries e ON e.id=r.original_id WHERE e.kind='manual'").get()).toEqual({n:0});
});
for(const state of ['missing','inactive'] as const)test(`${state}のカードは何も付けずに成功する`,async()=>{
  if(state==='inactive')await card(false);
  expect((await complete()).status).toBe(200);expect(balance()).toBe(0);
  await processVisitStampQueue({DB:f.db} as Env['Bindings']);expect(balance()).toBe(0);
  expect((await undo()).status).toBe(200);expect(balance()).toBe(0);
});
test('店で来店スタンプを停止していると、カードがあっても付けない',async()=>{
  await card();f.raw.exec("INSERT INTO account_settings(line_account_id,key,value) VALUES ('a','feature.visit_stamps','false')");
  expect((await complete()).status).toBe(200);expect(balance()).toBe(0);
  expect((await undo()).status).toBe(200);expect(balance()).toBe(0);
});
test('同じ予約を同時に完了しても自動分は1つ',async()=>{
  await card();const results=await Promise.all([complete(),complete()]);
  expect(results.map(r=>r.status).sort()).toEqual([200,409]);expect(balance()).toBe(1);
});
test('通常予約の自動分は金額カード・初回ボーナス・倍率があっても決定どおり1つ',async()=>{
  await card(true,{mode:'amount',firstVisitBonus:5,multipliers:[{multiplier:2}]});
  expect((await complete()).status).toBe(200);expect(balance()).toBe(1);
});
test('カードを停止してから完了を戻しても、自動分だけ取り消せる',async()=>{
  const c=await card();await complete();expect(balance()).toBe(1);
  f.raw.prepare('UPDATE visit_stamp_cards SET active=0 WHERE id=?').run(c.id);
  expect((await undo()).status).toBe(200);expect(balance()).toBe(0);
});
test('マイルの決まりがなければ付けず、新しいルールも作らない',async()=>{
  await card();const before=f.raw.prepare('SELECT COUNT(*) n FROM mileage_rules').get();
  await complete();await processPendingMileageEvents(f.db,{limit:10});
  expect(f.raw.prepare('SELECT COUNT(*) n FROM mileage_ledger').get()).toEqual({n:0});
  expect(f.raw.prepare('SELECT COUNT(*) n FROM mileage_rules').get()).toEqual(before);
});
test('既存の予約完了マイルルールだけを使い、再完了でも二重に付けない',async()=>{
  await card();const rule=await createMileageRule(f.db,{name:'QA-409 来店',eventType:'booking_completed',source:'booking',amount:7,lineAccountId:'a',initialStatus:'available'});
  await saveMileageEarningRuleDraft(f.db,{ruleId:rule.id,lineAccountId:'a',expectedVersion:null,draft:{name:'QA-409 来店',eventType:'booking_completed',source:'booking',amount:7,initialStatus:'available',validFrom:null,validUntil:null,expiresAfterDays:null,cancellationEventTypes:[],targetConditions:null,sortOrder:0,notification:{enabled:false,messageTemplate:''}}});
  await publishMileageEarningRule(f.db,{ruleId:rule.id,lineAccountId:'a',expectedVersion:1,idempotencyKey:'qa409-rule'});
  await complete();await processPendingMileageEvents(f.db,{limit:10});
  expect(f.raw.prepare('SELECT COALESCE(SUM(amount),0) n FROM mileage_ledger').get()).toEqual({n:7});
  await undo();await complete();await processPendingMileageEvents(f.db,{limit:10});
  expect(f.raw.prepare('SELECT COALESCE(SUM(amount),0) n FROM mileage_ledger').get()).toEqual({n:7});
});

for(const style of ['salon','consult','standard','ec','lesson','restaurant',null]) test(`業種 ${style}: 完了・再処理・取消・再完了で来店分は1つだけ`,async()=>{
  await card();
  if(style)f.raw.prepare("UPDATE account_styles SET style=? WHERE line_account_id='a'").run(style);
  else f.raw.exec("DELETE FROM account_styles WHERE line_account_id='a'");
  expect((await complete()).status).toBe(200);expect(balance()).toBe(1);
  expect(f.raw.prepare("SELECT json_extract(metadata,'$.bookingType') kind FROM engagement_events WHERE event_type='booking_completed'").get()).toEqual(style?{kind:style}:undefined);
  await processVisitStampQueue({DB:f.db} as Env['Bindings']);expect(balance()).toBe(1);
  expect((await undo()).status).toBe(200);expect(balance()).toBe(0);
  expect((await complete()).status).toBe(200);expect(balance()).toBe(1);
  expect(f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE kind='visit'").get()).toEqual({n:1});
  await processPendingMileageEvents(f.db,{limit:10});expect(f.raw.prepare('SELECT COUNT(*) n FROM mileage_ledger').get()).toEqual({n:0});
});

test('面談の既存マイルルールは面談の属性で適用し、来店カードも1つ付く',async()=>{
  f.raw.exec("UPDATE account_styles SET style='consult' WHERE line_account_id='a'");
  const rule=await createMileageRule(f.db,{name:'QA-409 面談完了',eventType:'booking_completed',source:'booking',amount:7,lineAccountId:'a',initialStatus:'available'});
  await saveMileageEarningRuleDraft(f.db,{ruleId:rule.id,lineAccountId:'a',expectedVersion:null,draft:{name:'QA-409 面談完了',eventType:'booking_completed',source:'booking',amount:7,initialStatus:'available',validFrom:null,validUntil:null,expiresAfterDays:null,cancellationEventTypes:[],targetConditions:null,sortOrder:0,notification:{enabled:false,messageTemplate:''}}});
  await publishMileageEarningRule(f.db,{ruleId:rule.id,lineAccountId:'a',expectedVersion:1,idempotencyKey:'qa409-consult-rule'});
  await card();expect((await complete()).status).toBe(200);expect(balance()).toBe(1);
  await processPendingMileageEvents(f.db,{limit:10});expect(f.raw.prepare('SELECT COALESCE(SUM(amount),0) n FROM mileage_ledger').get()).toEqual({n:7});
  expect(f.raw.prepare("SELECT json_extract(metadata,'$.bookingType') kind FROM engagement_events WHERE event_type='booking_completed'").get()).toEqual({kind:'consult'});
});

// LIFF が呼ぶマイル付与サービスの現行動作を記録する。予約受付HTTP自体の試験ではない。
test('条件なしの予約受付7マイルはキュー処理後に1度付く（処理前の対象外は未付与との差分）',async()=>{
  const rule=await createMileageRule(f.db,{name:'QA 予約受付',eventType:'booking_created',source:'booking',amount:7,lineAccountId:'a',initialStatus:'available'});
  await saveMileageEarningRuleDraft(f.db,{ruleId:rule.id,lineAccountId:'a',expectedVersion:null,draft:{name:'QA 予約受付',eventType:'booking_created',source:'booking',amount:7,initialStatus:'available',validFrom:null,validUntil:null,expiresAfterDays:365,cancellationEventTypes:['booking_cancelled'],targetConditions:null,sortOrder:0,notification:{enabled:true,messageTemplate:'{awardedMiles} マイル・残高 {balance}'}}});
  await publishMileageEarningRule(f.db,{ruleId:rule.id,lineAccountId:'a',expectedVersion:1,idempotencyKey:'qa-created-rule'});
  const input={eventType:'booking_created',source:'booking',sourceEventId:'b',friendId:'f',metadata:{bookingType:'salon',menuId:'m',staffId:'s'},occurredAt:new Date().toISOString()};
  await awardActivityMileage(f.db,input);
  const metrics=async()=>(await getMileageEarningRulesV6(f.db,{lineAccountId:'a',limit:10,offset:0})).items[0].metrics30d;
  expect(await metrics()).toEqual({eligible:1,granted:0,grantedMiles:0,excluded:1});
  expect(f.raw.prepare('SELECT status FROM mileage_event_queue').get()).toEqual({status:'pending'});
  expect(await processPendingMileageEvents(f.db,{limit:10})).toMatchObject({processed:1,granted:1,failed:0});
  expect(await metrics()).toEqual({eligible:1,granted:1,grantedMiles:7,excluded:0});
  // 付与通知は予約まで。外部送信はこの試験でも、この修正でも実行しない。
  expect(f.raw.prepare('SELECT status FROM mileage_adjustment_notifications').get()).toEqual({status:'pending'});
  await complete();await undo();await complete();await awardActivityMileage(f.db,input);
  await processPendingMileageEvents(f.db,{limit:10});
  expect(f.raw.prepare('SELECT COUNT(*) n,SUM(amount) miles FROM mileage_ledger').get()).toEqual({n:1,miles:7});
});

for(const style of ['standard','salon','restaurant'])test(`${style}: 停止カードを再完了で復活させない`,async()=>{
  f.raw.prepare("UPDATE account_styles SET style=? WHERE line_account_id='a'").run(style);
  const c=await card();await complete();expect(balance()).toBe(1);
  await undo();expect(balance()).toBe(0);
  f.raw.prepare('UPDATE visit_stamp_cards SET active=0 WHERE id=?').run(c.id);
  expect((await complete()).status).toBe(200);expect(balance()).toBe(0);
  await processVisitStampQueue({DB:f.db} as Env['Bindings']);expect(balance()).toBe(0);
});

test('別の店にだけ紐付くカードには完了スタンプを付けない',async()=>{
  const c=await card();
  f.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES ('other','ch-other','他店','fake','fake','${tenant}');`);
  f.raw.prepare("UPDATE visit_stamp_card_accounts SET line_account_id='other' WHERE card_id=?").run(c.id);
  expect((await complete()).status).toBe(200);expect(balance()).toBe(0);
});

test('カード停止が再完了の復元書込みの直前に入っても付けない',async()=>{
  const c=await card();await complete();await undo();expect(balance()).toBe(0);
  const db=f.db;let stopped=false;
  const raced={...db,prepare(sql:string){
    const statement=db.prepare(sql);
    if(!sql.includes("'restore'")||!sql.includes('INSERT OR IGNORE'))return statement;
    return {...statement,bind(...args:unknown[]){
      const bound=statement.bind(...args);
      return {...bound,async run(){
        stopped=true;f.raw.prepare('UPDATE visit_stamp_cards SET active=0 WHERE id=?').run(c.id);
        return bound.run();
      }};
    }};
  }} as D1Database;
  const response=await app.request('/api/booking/admin/requests/b?account_id=a',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'complete'})},{DB:raced} as Env['Bindings']);
  expect(response.status).toBe(200);expect(stopped).toBe(true);expect(balance()).toBe(0);
});
test('予約の返事の後ろで流す押印は、来店がたくさん待っていても区切りの回数で止め、飲食店の来店は定期処理に残す',async()=>{
  await card();
  const backlog=f.raw.prepare("INSERT INTO visit_stamp_visit_queue(kind,visit_id,updated_at) VALUES(?,?,datetime('now','-1 day'))");
  for(let i=0;i<300;i++)backlog.run('restaurant',`waiting-${i}`);
  for(let i=0;i<40;i++)backlog.run('booking',`waiting-booking-${i}`);
  const counter=countD1Calls(f.db);
  const response=await app.request('/api/booking/admin/requests/b?account_id=a',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'complete'})},{DB:counter.db} as Env['Bindings']);
  expect(response.status).toBe(200);
  const stampQueries=counter.queries.filter(sql=>/visit_stamp/.test(sql)).length;
  expect(stampQueries).toBeLessThanOrEqual(VISIT_STAMP_REPLY_QUERY_LIMIT);
  expect(f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_visit_queue WHERE kind='restaurant'").get()).toEqual({n:300});
  // 残りは定期処理で進み、この予約の押印も1回だけ付く。
  for(let i=0;i<5&&(f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_visit_queue').get() as {n:number}).n>0;i++)await processVisitStampQueue({DB:f.db} as Env['Bindings']);
  expect(f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE kind='visit' AND visit_key='booking:b'").get()).toEqual({n:1});
});
