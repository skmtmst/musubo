import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { HOTEL_BOOKING_PRICE_FENCE_SQL, HOTEL_UNASSIGNED_CAPACITY_GUARD_SQL, readHotelOmakaseSetting, recordHotelQuoteRequest } from '../src/index.js';
import { asD1 } from './d1-test-helper.js';
let sql: Database.Database;
beforeEach(() => {
  sql = new Database(':memory:');
  sql.exec(readFileSync(new URL('../bootstrap.sql',import.meta.url),'utf8'));
  sql.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES ('a','a','A','token','secret'),('b','b','B','token','secret');
    INSERT INTO account_styles(line_account_id,style,selected_at,updated_at) VALUES ('a','hotel','2027-01-01','2027-01-01');
    INSERT INTO friends(id,line_user_id,line_account_id,display_name) VALUES ('f','U1','a','顧客');
    INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES ('m','a','宿泊',60,11000),('p12','a','12',60,11000),('p23','a','23',60,11000),('p13','a','13',60,11000);
    INSERT INTO staff(id,line_account_id,name,display_name,nomination_fee) VALUES ('v','a','仮','仮',0),('r1','a','1','1',1100),('r2','a','2','2',1100),('r3','a','3','3',1100);
    INSERT INTO staff_menus(staff_id,menu_id) VALUES ('v','m'),('r1','m'),('r2','m'),('r3','m'),('r1','p12'),('r2','p12'),('r2','p23'),('r3','p23'),('r1','p13'),('r3','p13');
    INSERT INTO account_settings(id,line_account_id,key,value) VALUES ('virtual','a','hotel_omakase_staff_id','v');`);
});
afterEach(()=>sql.close());
function booking(id:string, staff:string, from='2027-01-10T00:00:00Z', to='2027-01-11T00:00:00Z', menu='m') {
  sql.prepare(`INSERT INTO bookings(id,line_account_id,friend_id,menu_id,staff_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at)
    VALUES (?,'a','f',?,?,?,?,?,'confirmed',11000,'2027-01-01')`).run(id,menu,staff,from,to,to);
}
function capacity(staff='r1', from='2027-01-10T00:00:00Z', to='2027-01-11T00:00:00Z', menu='m', excludeBookingId:string|null=null) {
  return !!sql.prepare(`SELECT 1 WHERE 1=1 ${HOTEL_UNASSIGNED_CAPACITY_GUARD_SQL}`).get(JSON.stringify({accountId:'a',omakaseStaffId:'v',staffId:staff,menuId:menu,start:from,end:to,excludeBookingId}));
}

test('部屋未定で残室を使い切ると止まり、自予約除外と無関係プランは通す',()=>{
  booking('r1','r1'); booking('r2','r2'); booking('u','v');
  expect(capacity('r3')).toBe(false);
  expect(capacity('r3',undefined,undefined,undefined,'u')).toBe(true);
  sql.exec("INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES ('suite','a','特別',60,58000); INSERT INTO staff(id,line_account_id,name,display_name) VALUES ('suite','a','特別','特別'); INSERT INTO staff_menus(staff_id,menu_id) VALUES ('suite','suite')");
  expect(capacity('suite',undefined,undefined,'suite')).toBe(true);
});

test('連続する部屋未定が残る間は関連する部屋を安全側に断る',()=>{
  booking('u1','v','2027-01-10T00:00:00Z','2027-01-10T12:00:00Z');
  booking('u2','v','2027-01-10T12:00:00Z','2027-01-11T00:00:00Z');
  booking('r1','r1');
  expect(capacity('r3')).toBe(false);
});

test('残存部屋未定がある前半と後半の別室申込も安全側に断る',()=>{
  sql.exec("UPDATE staff SET is_active=0 WHERE id='r3'");
  booking('unassigned','v');
  expect(capacity('r1','2027-01-10T00:00:00Z','2027-01-10T12:00:00Z')).toBe(false);
  booking('first','r1','2027-01-10T00:00:00Z','2027-01-10T12:00:00Z');
  expect(capacity('r2','2027-01-10T12:00:00Z','2027-01-11T00:00:00Z')).toBe(false);
});

test('候補が重なる複数プランの部屋未定も安全側に断る',()=>{
  booking('u12','v',undefined,undefined,'p12'); booking('u23','v',undefined,undefined,'p23'); booking('u13','v',undefined,undefined,'p13');
  sql.exec("UPDATE menus SET is_active=0 WHERE id='m'");
  expect(capacity('r1',undefined,undefined,'p12')).toBe(false);
});

test('価格フェンスは9束縛で単価・日付・時間・指名料・業態・仮枠を検査する',()=>{
  const check = (args:unknown[] = ['r1','m','a','fixed','2027-01-10',11000,60,1,1100]) =>
    !!sql.prepare(`SELECT 1 WHERE 1=1 ${HOTEL_BOOKING_PRICE_FENCE_SQL}`).get(...args);
  expect(check()).toBe(true);
  for (const [index,value] of [[0,'v'],[1,'missing'],[2,'other'],[3,'free'],[5,10000],[6,61],[8,0]] as const) {
    const args:unknown[]=['r1','m','a','fixed','2027-01-10',11000,60,1,1100];args[index]=value;expect(check(args)).toBe(false);
  }
  sql.exec("INSERT INTO booking_daily_rates(id,line_account_id,menu_id,staff_id,target_date,price) VALUES ('daily','a','m','r1','2027-01-10',17000)");
  expect(check()).toBe(false);
  expect(check(['r1','m','a','fixed','2027-01-10',17000,60,1,1100])).toBe(true);
  sql.exec("UPDATE account_styles SET style='standard'");expect(check(['r1','m','a','fixed','2027-01-10',17000,60,1,1100])).toBe(false);
});

test('仮枠設定は未登録と非ホテルを分け、記録は既存表へ累積する',async()=>{
  const db=asD1(sql);
  expect(await readHotelOmakaseSetting(db,'a')).toEqual({omakaseStaffId:'v',enabled:false});
  await recordHotelQuoteRequest(db,'a',true);await recordHotelQuoteRequest(db,'a',true);await recordHotelQuoteRequest(db,'a',false);
  expect(sql.prepare("SELECT value FROM account_settings WHERE key='hotel_quote_present_liff_count'").get()).toEqual({value:'2'});
  expect(sql.prepare("SELECT value FROM account_settings WHERE key='hotel_quote_last_missing_at'").get()).toHaveProperty('value');
  sql.exec("UPDATE account_settings SET value='' WHERE key='hotel_omakase_staff_id'");expect(await readHotelOmakaseSetting(db,'a')).toBeNull();
  sql.exec("UPDATE account_styles SET style='standard'");expect(await readHotelOmakaseSetting(db,'a')).toBeNull();
});

test('価格フェンスの所属・有効性・設定・提供の各条件を独立に確認する',()=>{
  const args=['r1','m','a','fixed','2027-01-10',11000,60,1,1100];
  const check=()=>!!sql.prepare(`SELECT 1 WHERE 1=1 ${HOTEL_BOOKING_PRICE_FENCE_SQL}`).get(...args);
  for (const change of [
    "UPDATE account_styles SET selection_mode='later'",
    'UPDATE account_styles SET selected_at=NULL',
    "UPDATE account_settings SET value='' WHERE key='hotel_omakase_staff_id'",
    "UPDATE staff SET is_active=0 WHERE id='r1'",
    "UPDATE staff SET deleted_at='2027-01-01' WHERE id='r1'",
    "UPDATE staff SET line_account_id='b' WHERE id='r1'",
    "UPDATE menus SET is_active=0 WHERE id='m'",
    "UPDATE menus SET deleted_at='2027-01-01' WHERE id='m'",
    "UPDATE menus SET line_account_id='b' WHERE id='m'",
    "UPDATE staff_menus SET is_offered=0 WHERE staff_id='r1' AND menu_id='m'",
  ]) {
    sql.exec('SAVEPOINT validity');sql.exec(change);expect(check(),change).toBe(false);sql.exec('ROLLBACK TO validity; RELEASE validity');
  }
  sql.exec("INSERT INTO booking_daily_rates(id,line_account_id,menu_id,staff_id,target_date,price) VALUES ('tomorrow','a','m','r1','2027-01-11',17000),('other-room','a','m','r2','2027-01-10',18000)");
  expect(check()).toBe(true);
});

test('価格フェンスは部屋別の基本額と時間と指名料ゼロを区別する',()=>{
  sql.exec("UPDATE staff_menus SET override_price=15000,override_duration_minutes=90 WHERE staff_id='r1' AND menu_id='m'");
  const check=(price:number,duration:number,nominated:number,fee:number)=>!!sql.prepare(`SELECT 1 WHERE 1=1 ${HOTEL_BOOKING_PRICE_FENCE_SQL}`)
    .get('r1','m','a','fixed','2027-01-10',price,duration,nominated,fee);
  expect(check(15000,90,1,1100)).toBe(true);
  expect(check(11000,90,1,1100)).toBe(false);expect(check(15000,60,1,1100)).toBe(false);
  expect(check(15000,90,0,0)).toBe(true);expect(check(15000,90,0,1100)).toBe(false);
});


test('価格が同じでも仮の枠を実部屋の書込フェンスでは受けない',()=>{
  expect(sql.prepare(`SELECT 1 WHERE 1=1 ${HOTEL_BOOKING_PRICE_FENCE_SQL}`)
    .get('v','m','a','fixed','2027-01-10',11000,60,0,0)).toBeUndefined();
});

for (const stopped of ['inactive','no-rooms']) test(`FIX6 SQL protects ${stopped} legacy plans`,()=>{
  booking('legacy','v',undefined,undefined,'p12');
  sql.exec(stopped==='inactive'?"UPDATE menus SET is_active=0 WHERE id='p12'":"UPDATE staff_menus SET is_offered=0 WHERE menu_id='p12'");
  expect(capacity('r1')).toBe(false);
  if(stopped==='no-rooms') expect(capacity('r3',undefined,undefined,'p23')).toBe(false);
  expect(capacity('r1','2027-01-12T00:00:00Z','2027-01-13T00:00:00Z')).toBe(true);
});
