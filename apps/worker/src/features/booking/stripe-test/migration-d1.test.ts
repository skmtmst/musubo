import {readFileSync,readdirSync} from 'node:fs';
import Database from 'better-sqlite3';
import {Miniflare} from 'miniflare';
import {expect,it} from 'vitest';
const root=new URL('../../../../../../packages/db/',import.meta.url);
const split=(sql:string)=>sql.split(/;\s*(?:\r?\n|$)/).map(s=>s.replace(/^\s*--[^\n]*/gm,'').trim()).filter(Boolean);
it('SQLiteで816まで順次再生→local D1に基準形を復元→826/829。試験制約と一意性',async()=>{
 const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:['DB']});
 try{
  const db=await mf.getD1Database('DB');
  const files=readdirSync(new URL('migrations/',root)).filter(f=>f.endsWith('.sql')&&(Number(f.split('_')[0])<=816||Number(f.split('_')[0])===826)).sort((a,b)=>Number(a.split('_')[0])-Number(b.split('_')[0])||a.localeCompare(b));
  expect(files.filter(f=>f.startsWith('826_'))).toEqual(['826_booking_stripe_test_foundation.sql']);
  const baseline=new Database(':memory:');
  let count=0;
  for(const file of ['schema.sql',...files.filter(f=>!f.startsWith('826_')).map(f=>'migrations/'+f)]){
   for(const sql of split(readFileSync(new URL(file,root),'utf8'))){
    try{baseline.exec(sql);}
    catch(e){if(!/duplicate column name|already exists/i.test(String(e)))throw new Error(file+': '+String(e));}
    count++;
   }
  }
  expect(count).toBeGreaterThan(1000);
  const objects=baseline.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name<>'_migrations' ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END,name").all() as {sql:string}[];
  expect(baseline.prepare('PRAGMA integrity_check').get()).toEqual({integrity_check:'ok'});
  baseline.close();
  for(const object of objects)await db.prepare(object.sql).run();
  await db.batch(split(readFileSync(new URL('migrations/826_booking_stripe_test_foundation.sql',root),'utf8')).map(sql=>db.prepare(sql)));

  const insert=`INSERT INTO booking_stripe_test_operations(id,line_account_id,tenant_id,friend_id,connected_account,connection_identity,kind,target_id,economic_key,request_key,request_json,amount,test_mode,created_at,updated_at) VALUES(?, 'a','t','f','acct_fixture','2026-12-21','charge',?, ?,?,'{}',8400,?,'2026-12-21','2026-12-21')`;
  await db.prepare(insert).bind('one','charge','charge:bk','key',1).run();
  await expect(db.prepare(insert).bind('two','charge2','charge:bk','key2',1).run()).rejects.toThrow();
  await expect(db.prepare(insert).bind('live','charge3','charge:bk3','key3',0).run()).rejects.toThrow();
  expect(await db.prepare('SELECT COUNT(*) n FROM booking_stripe_test_operations').first()).toEqual({n:1});

  await db.batch(split(readFileSync(new URL('migrations/829_restaurant_reservation_payments.sql',root),'utf8')).map(sql=>db.prepare(sql)));
  const payment=`INSERT INTO restaurant_reservation_payments(id,line_account_id,tenant_id,store_id,reservation_id_history,friend_id,connected_account,connection_identity,amount_total,deposit_amount,balance_due,policy_snapshot_json,course_snapshot_json,reservation_snapshot_json,policy_version,reservation_revision,hold_until,request_key,request_json,created_at,updated_at)
   VALUES(?,'a','t','store',?,'f','acct_fixture','2026-12-21',8400,2520,5880,'{}','{}','{}',1,1,'2027-12-25',?,'{}','2026-12-21','2026-12-21')`;
  await db.prepare(payment).bind('deposit','res','deposit-key').run();
  await expect(db.prepare(payment).bind('duplicate','res','different-key').run()).rejects.toThrow();
  await expect(db.prepare("UPDATE restaurant_reservation_payments SET request_key='changed'").run()).rejects.toThrow('restaurant_payment_snapshot_frozen');
  await expect(db.prepare('UPDATE restaurant_reservation_payments SET refunded_amount=1').run()).rejects.toThrow();
  expect(await db.prepare('SELECT deposit_amount,balance_due FROM restaurant_reservation_payments').first()).toEqual({deposit_amount:2520,balance_due:5880});
  await db.batch([
   db.prepare("INSERT INTO tenants(id,name) VALUES('t','店')"),
   db.prepare("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('a','ch','店','fixture','fixture','t')"),
   db.prepare("INSERT INTO rt_organizations(id,account_id,tenant_id,name) VALUES('org','a','t','店')"),
   db.prepare("INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','店','s','a')"),
  ]);
  for(const kind of ['cancelled','refunded','paid']){
   const id='lifecycle-'+kind;
   await db.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status) VALUES(?,'store','manual','見本',2,'2027-12-25T10:00:00Z','2027-12-25T12:00:00Z',?)").bind(id,kind==='paid'?'confirmed':'cancelled').run();
   await db.prepare(`INSERT INTO restaurant_reservation_payments(id,line_account_id,tenant_id,store_id,reservation_id,reservation_id_history,friend_id,connected_account,connection_identity,amount_total,deposit_amount,balance_due,refunded_amount,policy_snapshot_json,course_snapshot_json,reservation_snapshot_json,policy_version,reservation_revision,hold_until,request_key,request_json,status,created_at,updated_at)
    VALUES(?,'a','t','store',?,?,'f','acct_fixture','2026-12-21',8400,2520,5880,?,'{}','{}','{}',1,1,'2027-12-25',?,'{}',?,'2026-12-21','2026-12-21')`).bind(id,id,id,kind==='refunded'?2520:0,id,kind).run();
   await expect(db.prepare("UPDATE rt_reservations SET status='pending' WHERE id=?").bind(id).run()).rejects.toThrow('restaurant_payment_operation_required');
   if(kind!=='paid')await expect(db.prepare("UPDATE rt_reservations SET guest_count=4 WHERE id=?").bind(id).run()).rejects.toThrow('restaurant_payment_operation_required');
   expect(await db.prepare('SELECT status,guest_count FROM rt_reservations WHERE id=?').bind(id).first()).toEqual({status:kind==='paid'?'confirmed':'cancelled',guest_count:2});
  }
 }finally{await mf.dispose();}
},120_000);
