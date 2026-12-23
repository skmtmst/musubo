import {test,expect,vi} from 'vitest';
import {createTestD1} from '../test-utils/d1-sqlite.js';
import {saveStampCard,reconcileStampVisit} from './visit-stamps.js';
test.each([false,true])('取消・再確認・重複処理と紙移行（%s）の回数を保つ',async paper=>{
vi.stubGlobal('fetch',vi.fn(()=>{throw new Error('external access forbidden')}));
const f=createTestD1();try{
const tenant='00000000-0000-4000-8000-000000000001';
f.raw.exec(`INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('shop','fixture','fixture-channel','fake','fake','${tenant}');
INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend','U-fixture','shop');
INSERT INTO rt_organizations(id,account_id,name) VALUES('org','shop','fixture');
INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','fixture','FIXTURE','shop');
INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status,line_uid) VALUES('visit','store','walk_in','fixture',1,datetime('now'),datetime('now','+1 hour'),'visited','U-fixture');`);
const c=await saveStampCard(f.db,tenant,{name:'fixture',active:true,expectedVersion:0,accountIds:['shop'],settings:{mode:'visit',amountUnit:1000,maxPerVisit:10,firstVisitBonus:1,expiryMonths:null,timezone:'Asia/Tokyo',multipliers:[],rankMultipliers:[],rewards:[{id:'r',name:'fixture',stamps:10}]}});
if(paper){await f.db.prepare("INSERT INTO visit_stamp_wallets(card_id,friend_id) VALUES(?,?)").bind(c.id,'friend').run();await f.db.prepare("INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,idempotency_key,occurred_at) VALUES('paper',?,?,?,'paper',3,'紙移行の試験','paper','2020-01-01')").bind(c.id,'friend','shop').run();}
const base=paper?3:0, visits=paper?1:0,award=paper?1:2;
const read=()=>f.raw.prepare('SELECT balance,visit_count,last_visit_at FROM visit_stamp_wallets').get();
await reconcileStampVisit(f.db,'restaurant','visit');const first=read(); await reconcileStampVisit(f.db,'restaurant','visit'); expect(read()).toEqual(first);
f.raw.exec("INSERT INTO rt_seat_visit_marks(id,reservation_id,store_id,kind,marked_at) VALUES('arrived','visit','store','visited',datetime('now')); UPDATE rt_reservations SET departed_at=datetime('now','+1 hour') WHERE id='visit'");await reconcileStampVisit(f.db,'restaurant','visit');expect(read()).toEqual(first);f.raw.exec("UPDATE rt_reservations SET departed_at=NULL WHERE id='visit'");
f.raw.exec("UPDATE rt_reservations SET status='confirmed' WHERE id='visit'");await reconcileStampVisit(f.db,'restaurant','visit');const undone=read(); await reconcileStampVisit(f.db,'restaurant','visit');expect(read()).toEqual(undone);
f.raw.exec("UPDATE rt_reservations SET status='visited' WHERE id='visit'");await reconcileStampVisit(f.db,'restaurant','visit');expect(read()).toMatchObject({balance:base+award,visit_count:visits+1});await reconcileStampVisit(f.db,'restaurant','visit');expect(read()).toMatchObject({balance:base+award,visit_count:visits+1});f.raw.exec("UPDATE rt_reservations SET status='confirmed' WHERE id='visit'");await reconcileStampVisit(f.db,'restaurant','visit');expect(read()).toMatchObject({balance:base,visit_count:visits});
f.raw.exec("INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status,line_uid) VALUES('visit2','store','walk_in','fixture',1,datetime('now','+1 day'),datetime('now','+25 hours'),'visited','U-fixture')");await reconcileStampVisit(f.db,'restaurant','visit2');const second=read();
expect(first).toMatchObject({balance:base+award,visit_count:visits+1});expect(undone).toMatchObject({balance:base,visit_count:visits,last_visit_at:null});expect(second).toMatchObject({balance:base+award,visit_count:visits+1});
}finally{f.raw.close();vi.unstubAllGlobals();}
});
