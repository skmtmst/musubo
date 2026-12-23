import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {Hono} from 'hono';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {seedRestaurantFixture} from '../test-utils/restaurant-fixture.js';
import {saveStampCard,processVisitStampQueue} from './visit-stamps.js';
import {setRestaurantAttendance} from './restaurant-attendance.js';
import {restaurantBackground} from './restaurant-background.js';
import {restaurantWriteFollowups} from './restaurant-write-followups.js';
import {processRestaurantEvents} from './restaurant-events.js';
import {processRestaurantInventoryRuleQueue} from './restaurant-inventory-rules.js';
import {processScenarioSourceJobs} from '../features/scenarios/scenario-source-jobs/index.js';
import type {Env} from '../worker-env.js';
import {sendAutomaticBookingLine} from '../features/booking/booking-automatic-line.js';
vi.mock('../features/booking/booking-automatic-line.js',()=>({sendAutomaticBookingLine:vi.fn(async()=>false)}));
let f:SqliteD1;
let env:Env['Bindings'];
const from='2099-06-01T04:00:00Z',to='2099-06-01T05:00:00Z';
beforeEach(async()=>{
 f=createTestD1({now:()=>new Date()});seedRestaurantFixture(f);
 f.raw.exec(`INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret,tenant_id) VALUES
 ('account-2','見本店','recovery-2','synthetic','synthetic','00000000-0000-4000-8000-000000000001');
 INSERT INTO friends(id,line_account_id,line_user_id,display_name) VALUES('friend','account-2','UID','見本');
 INSERT INTO rt_media(id,code,name,parser_key) VALUES('recovery-media','sample','見本媒体','test');
 INSERT INTO rt_store_media_links(store_id,media_id,close_on_booking) VALUES('store-ginza','recovery-media',1);
 INSERT INTO rt_inventory_slots(id,store_id,starts_at,total_capacity,line_capacity) VALUES('recovery-slot','store-ginza','${from}',4,4);
 INSERT INTO rt_inventory_rules(store_id,threshold,stop_line,stop_same_day,notify) VALUES('store-ginza',1,1,1,1);`);
 await saveStampCard(f.db,'00000000-0000-4000-8000-000000000001',{name:'見本カード',active:true,settings:{mode:'visit',amountUnit:1000,maxPerVisit:10,firstVisitBonus:0,expiryMonths:6,timezone:'Asia/Tokyo',multipliers:[],rankMultipliers:[],rewards:[{id:'reward',name:'特典',stamps:10}]},accountIds:['account-2'],expectedVersion:0});
 f.raw.exec(`INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,line_uid,status) VALUES
 ('target','store-ginza','phone','対象',1,'${from}','${to}','UID','confirmed'),
 ('other','store-ginza','phone','別予約',1,'${from}','${to}','UID','confirmed');`);
 await setRestaurantAttendance(f.db,'target','store-ginza',{action:'visited',expectedVersion:1,requestId:'target-arrival'},null,null);
 await processVisitStampQueue({DB:f.db} as Env['Bindings'],{visitId:'target'});
 await setRestaurantAttendance(f.db,'other','store-ginza',{action:'visited',expectedVersion:1,requestId:'other-arrival'},null,null);
 env={DB:f.db,DEPLOY_ENV:'test',RESTAURANT_TEST_ENABLED:'true'} as Env['Bindings'];
});
afterEach(()=>{f.raw.close();vi.restoreAllMocks();vi.useRealTimers()});
const totals=()=>f.raw.prepare("SELECT visit_key,SUM(delta) n FROM visit_stamp_entries WHERE visit_key IS NOT NULL GROUP BY visit_key ORDER BY visit_key").all();
async function cronRecovery(){
 // 実際の定期処理と同じ公開入口を呼ぶ。HTTPのwaitUntilには依存しない。
 await processVisitStampQueue(env);
 await processRestaurantEvents(env);
 await processScenarioSourceJobs(env);
 await processRestaurantInventoryRuleQueue(env);
}
it.each(['stamp','event','inventory'])('裏回収が%sの途中で切れても、残ったキューを定期処理が回収し二重付与しない',async stage=>{
 const original=f.db;let cut=false;
 const failing=new Proxy(original,{get(target,key){
  if(key==='batch')return(items:D1PreparedStatement[])=>{if(cut)return Promise.reject(new Error('synthetic_execution_cut'));return target.batch(items)};
  if(key!=='prepare'){const v=Reflect.get(target,key,target);return typeof v==='function'?v.bind(target):v;}
  return(sql:string)=>{const wrap=(stmt:D1PreparedStatement):D1PreparedStatement=>new Proxy(stmt,{get(t,k){const v=Reflect.get(t,k,t);
   if(k==='bind')return(...args:unknown[])=>wrap(v.apply(t,args));
   if(['first','all','run'].includes(String(k)))return(...args:unknown[])=>{
    if(stage==='stamp'&&sql.startsWith('DELETE FROM visit_stamp_visit_queue'))cut=true;
    if(cut)return Promise.reject(new Error('synthetic_execution_cut'));
    const result=v.apply(t,args);
    if((stage==='event'&&sql.includes("UPDATE rt_reservation_event_receipts SET status='running'"))||(stage==='inventory'&&sql.includes('INSERT INTO rt_reservation_close_tasks')))
      return Promise.resolve(result).then(value=>{cut=true;return value});
    return result;
   };return typeof v==='function'?v.bind(t):v;
  }});return wrap(target.prepare(sql));};
 }}) as D1Database;
 const pending:Promise<unknown>[]=[];
 const app=new Hono<Env>();
 app.post('/',async c=>{await restaurantWriteFollowups({...env,DB:failing},'store-ginza',undefined,true,work=>restaurantBackground(c,work));return c.json({saved:true})});
 const res=await app.request('/',{method:'POST'},env,{waitUntil(p:Promise<unknown>){pending.push(p)},passThroughOnException(){}} as ExecutionContext);
 expect(res.status).toBe(200);expect(pending).toHaveLength(1);await Promise.all(pending);
 expect(cut).toBe(true);
 expect(f.raw.prepare("SELECT visit_id FROM visit_stamp_visit_queue WHERE kind='restaurant'").all()).toEqual(stage==='stamp'?[{visit_id:'other'}]:[]);
 expect(totals()).toEqual([{visit_key:'restaurant:other',n:1},{visit_key:'restaurant:target',n:1}]);
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(Date.now()+10*60_000);
 await cronRecovery();
 expect(f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_visit_queue').get()).toEqual({n:0});
 expect(f.raw.prepare("SELECT DISTINCT status FROM rt_reservation_event_receipts").all()).toEqual([{status:'succeeded'}]);
 expect(f.raw.prepare('SELECT COUNT(*) n FROM rt_inventory_rule_queue').get()).toEqual({n:0});
 expect(f.raw.prepare('SELECT COUNT(*) n FROM rt_reservation_close_tasks').get()).toEqual({n:2});
 const before=totals();await cronRecovery();expect(totals()).toEqual(before);
 await setRestaurantAttendance(f.db,'other','store-ginza',{action:'undo_visit',expectedVersion:2,requestId:'undo-other'},null,null);
 await cronRecovery();await cronRecovery();
 expect(totals()).toEqual([{visit_key:'restaurant:other',n:0},{visit_key:'restaurant:target',n:1}]);
 expect(sendAutomaticBookingLine).not.toHaveBeenCalled();
});
it('waitUntilが一度も走り切らない場合も、保存済みイベントと在庫キューを定期処理だけで回収する',async()=>{
 await cronRecovery();
 expect(f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_visit_queue').get()).toEqual({n:0});
 expect(f.raw.prepare('SELECT COUNT(*) n FROM rt_inventory_rule_queue').get()).toEqual({n:0});
 expect(f.raw.prepare("SELECT DISTINCT status FROM rt_reservation_event_receipts").all()).toEqual([{status:'succeeded'}]);
 const first=totals();await cronRecovery();expect(totals()).toEqual(first);
});
