import Database from 'better-sqlite3';
import {readFileSync} from 'node:fs';
import {expect,it} from 'vitest';

it('migration 804は既存の退店を変更せず金額をNULLにし、税込整数円の範囲を守る',()=>{
 const db=new Database(':memory:');
 try{
  db.exec(`CREATE TABLE rt_reservation_departures(id TEXT PRIMARY KEY,occurred_at TEXT NOT NULL,undone_at TEXT);
   INSERT INTO rt_reservation_departures VALUES('active','2026-12-07T01:00:00Z',NULL),('undone','2026-12-06T01:00:00Z','2026-12-06T02:00:00Z');`);
  const before=db.prepare('SELECT * FROM rt_reservation_departures ORDER BY id').all();
  db.exec(readFileSync(new URL('../../../../packages/db/migrations/804_restaurant_checkout_amount.sql',import.meta.url),'utf8'));
  expect(db.prepare('SELECT id,occurred_at,undone_at FROM rt_reservation_departures ORDER BY id').all()).toEqual(before);
  expect(db.prepare('SELECT checkout_amount FROM rt_reservation_departures').all()).toEqual([{checkout_amount:null},{checkout_amount:null}]);
  const update=db.prepare("UPDATE rt_reservation_departures SET checkout_amount=? WHERE id='active'");
  for(const amount of [-1,1.5,100000001,'invalid'])expect(()=>update.run(amount)).toThrow(/CHECK constraint failed/);
  for(const amount of [0,100000000,null]){
   update.run(amount);
   expect(db.prepare("SELECT checkout_amount FROM rt_reservation_departures WHERE id='active'").get()).toEqual({checkout_amount:amount});
  }
 }finally{db.close();}
});
