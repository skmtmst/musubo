import {afterEach,beforeEach,it,expect} from 'vitest';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {setRestaurantAttendance} from './restaurant-attendance.js';
import {restaurantCheckoutAnalytics} from './restaurant-checkout-analytics.js';
import {styleRows} from './style-booking-rows.js';
let f:SqliteD1;
beforeEach(()=>{f=createTestD1();f.raw.exec(`INSERT INTO rt_organizations(id,account_id,name) VALUES('o','a','組織');INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('s','o','店','S','a');
INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status) VALUES('r','s','phone','架空客',2,'2026-12-07T00:00:00Z','2026-12-07T02:00:00Z','confirmed');`);});
afterEach(()=>f.raw.close());
const attend=(action:'visited'|'depart'|'undo_departure',version:number,id:string,checkoutAmount?:number)=>setRestaurantAttendance(f.db,'r','s',{action,expectedVersion:version,requestId:id,checkoutAmount},'staff','担当');
it('会計と退店を一緒に保存し、同じ依頼の金額変更・古い版を拒む',async()=>{
 await attend('visited',1,'visit');await attend('depart',2,'depart',8600);await attend('depart',2,'depart',8600);
 expect(f.raw.prepare('SELECT checkout_amount FROM rt_reservation_departures').all()).toEqual([{checkout_amount:8600}]);
 expect(f.raw.prepare('SELECT amount FROM visit_stamp_checkouts').all()).toEqual([{amount:8600}]);
 await expect(attend('depart',2,'depart',100)).rejects.toMatchObject({status:409});
 await expect(attend('depart',2,'different',100)).rejects.toMatchObject({status:409});
});
it.each([-1,1.5,100000001,NaN])('不正な金額%sでは退店も金額も保存しない',async(amount)=>{
 await attend('visited',1,'visit');await expect(attend('depart',2,'depart',amount)).rejects.toMatchObject({status:400});
 expect(f.raw.prepare('SELECT COUNT(*) n FROM rt_reservation_departures').get()).toEqual({n:0});
 expect(f.raw.prepare('SELECT departed_at FROM rt_reservations').get()).toEqual({departed_at:null});
});
it('取消済みの退店の金額は監査に残し、再退店の0円だけを集計する',async()=>{
 await attend('visited',1,'visit');await attend('depart',2,'depart',8600);await attend('undo_departure',3,'undo');
 expect((await styleRows(f.db,'a','restaurant',['restaurant']))[0].checkoutAmount).toBeNull();
 await attend('depart',4,'again',0);
 expect(f.raw.prepare('SELECT checkout_amount FROM rt_reservation_departures ORDER BY rowid').all()).toEqual([{checkout_amount:8600},{checkout_amount:0}]);
 const rows=await styleRows(f.db,'a','restaurant',['restaurant']);const now=Date.now();
 const report=restaurantCheckoutAnalytics(rows,now-100000,now+100000,now-200000,now-100000,'Asia/Tokyo');
 expect(report.current).toEqual({total:0,average:0,groups:1,enteredGroups:1,missingGroups:0});
});
it('未入力はnullのまま保ち、開始日ではなく店の退店日で集計する',async()=>{
 await attend('visited',1,'visit');await attend('depart',2,'depart');
 f.raw.exec("UPDATE rt_seat_visit_marks SET marked_at='2026-12-07T15:00:00Z'; UPDATE rt_reservations SET departed_at='2026-12-07T16:00:00Z' WHERE id='r'");
 const rows=await styleRows(f.db,'a','restaurant',['restaurant']);
 const report=restaurantCheckoutAnalytics(rows,Date.parse('2026-12-07T15:00Z'),Date.parse('2026-12-08T15:00Z'),0,1,'Asia/Tokyo');
 expect(report.current).toEqual({total:0,average:null,groups:1,enteredGroups:0,missingGroups:1});expect(report.daily).toEqual([{date:'2026-12-08',total:null}]);
});
it('税込の会計額を合計し、人数ではなく金額入力済みの組数で平均する',async()=>{
 const visits=[{id:'r',guests:2,amount:8600},{id:'r2',guests:8,amount:4302},{id:'r3',guests:1,amount:0},{id:'r4',guests:4,amount:undefined}];
 for(const visit of visits){
  if(visit.id!=='r')f.raw.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status) VALUES(?,'s','phone','架空客',?,'2026-12-07T00:00:00Z','2026-12-07T02:00:00Z','confirmed')").run(visit.id,visit.guests);
  await setRestaurantAttendance(f.db,visit.id,'s',{action:'visited',expectedVersion:1,requestId:`visit-${visit.id}`},'staff','担当');
  await setRestaurantAttendance(f.db,visit.id,'s',{action:'depart',expectedVersion:2,requestId:`depart-${visit.id}`,checkoutAmount:visit.amount},'staff','担当');
 }
 const rows=await styleRows(f.db,'a','restaurant',['restaurant']),now=Date.now();
 expect(restaurantCheckoutAnalytics(rows,now-100000,now+100000,0,1,'Asia/Tokyo').current)
  .toEqual({total:12902,average:4301,groups:4,enteredGroups:3,missingGroups:1});
});
it('退店の金額でスタンプを付け、同額の再退店では増やさず、付与後の金額変更は拒む',async()=>{
 const {saveStampCard,reconcileStampVisit,stampWallet}=await import('./visit-stamps.js');
 const tenant='00000000-0000-4000-8000-000000000001';
 f.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('a','店','ch','unused','unused',?)").run(tenant);
 f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend','U-test','a');UPDATE rt_reservations SET line_uid='U-test' WHERE id='r';");
 const card=await saveStampCard(f.db,tenant,{name:'会計のカード',active:true,accountIds:['a'],expectedVersion:0,settings:{mode:'amount',amountUnit:1000,maxPerVisit:10,firstVisitBonus:0,expiryMonths:6,timezone:'Asia/Tokyo',multipliers:[],rankMultipliers:[],rewards:[{id:'coffee',name:'コーヒー',stamps:2}]}});
 await attend('visited',1,'visit');await reconcileStampVisit(f.db,'restaurant','r');expect((await stampWallet(f.db,card.id,'friend','a')).balance).toBe(0);
 await attend('depart',2,'depart',8600);await reconcileStampVisit(f.db,'restaurant','r');expect((await stampWallet(f.db,card.id,'friend','a')).balance).toBe(8);
 await attend('undo_departure',3,'undo');await attend('depart',4,'same',8600);await reconcileStampVisit(f.db,'restaurant','r');expect((await stampWallet(f.db,card.id,'friend','a')).balance).toBe(8);
 await attend('undo_departure',5,'undo-again');await expect(attend('depart',6,'different',9000)).rejects.toMatchObject({status:409});
 expect(f.raw.prepare('SELECT amount FROM visit_stamp_checkouts').get()).toEqual({amount:8600});
});
it('同時退店では一方だけ保存し、負けた金額がスタンプの会計へ漏れない',async()=>{
 await attend('visited',1,'visit');
 const result=await Promise.allSettled([attend('depart',2,'one',100),attend('depart',2,'two',200)]);
 expect(result.filter(r=>r.status==='fulfilled')).toHaveLength(1);
 const saved=f.raw.prepare('SELECT checkout_amount FROM rt_reservation_departures').get() as {checkout_amount:number};
 expect(f.raw.prepare('SELECT amount FROM visit_stamp_checkouts').get()).toEqual({amount:saved.checkout_amount});
 expect(await styleRows(f.db,'other','restaurant',['restaurant'])).toEqual([]);
});

it('退店済みの予約は退店を戻すまで取り消せず、会計記録を保つ',async()=>{
 await attend('visited',1,'visit');await attend('depart',2,'depart',8600);
 expect(()=>f.raw.exec("UPDATE rt_reservations SET status='cancelled' WHERE id='r'")).toThrow('undo_departure_first');
 const rows=await styleRows(f.db,'a','restaurant',['restaurant']),now=Date.now();
 expect(restaurantCheckoutAnalytics(rows,now-100000,now+100000,0,1,'Asia/Tokyo').current).toMatchObject({total:8600,groups:1,enteredGroups:1});
});

it('確認後に金額連動スタンプが付いても退店の書き込み時に金額変更を拒む',async()=>{
 const {saveStampCard,reconcileStampVisit,stampWallet}=await import('./visit-stamps.js');
 const tenant='00000000-0000-4000-8000-000000000001';
 f.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('a','店','ch','unused','unused',?)").run(tenant);
 f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend','U-test','a');UPDATE rt_reservations SET line_uid='U-test' WHERE id='r'");
 const card=await saveStampCard(f.db,tenant,{name:'会計のカード',active:true,accountIds:['a'],expectedVersion:0,settings:{mode:'amount',amountUnit:1000,maxPerVisit:10,firstVisitBonus:0,expiryMonths:6,timezone:'Asia/Tokyo',multipliers:[],rankMultipliers:[],rewards:[{id:'coffee',name:'コーヒー',stamps:2}]}});
 await attend('visited',1,'visit');await attend('depart',2,'depart',8600);await attend('undo_departure',3,'undo');
 expect(f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries").get()).toEqual({n:0});
 const racingDb={...f.db,batch:async(statements:D1PreparedStatement[])=>{await reconcileStampVisit(f.db,'restaurant','r');return f.db.batch(statements);}} as D1Database;
 await expect(setRestaurantAttendance(racingDb,'r','s',{action:'depart',expectedVersion:4,requestId:'changed-amount',checkoutAmount:9000},'staff','担当')).rejects.toMatchObject({status:409});
 expect((await stampWallet(f.db,card.id,'friend','a')).balance).toBe(8);
 expect(f.raw.prepare('SELECT departed_at,customer_version FROM rt_reservations').get()).toEqual({departed_at:null,customer_version:4});
 expect(f.raw.prepare('SELECT amount FROM visit_stamp_checkouts').get()).toEqual({amount:8600});
 expect(f.raw.prepare('SELECT COUNT(*) n FROM rt_reservation_departures').get()).toEqual({n:1});
});
