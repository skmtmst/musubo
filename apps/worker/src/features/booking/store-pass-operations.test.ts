import {afterEach,expect,it} from 'vitest';
import {gapFixture} from '../../test-utils/gap1.js';
import {operateStorePass} from './store-pass-operations.js';
import {operateEntitlement,grantEntitlement} from './booking-entitlements.js';
import {passPlanInput} from './booking-pass-plans.js';
import {isAllowedForStoreDevice} from '../../middleware/store-device-guard.js';
const opened:Array<{close:()=>void}>=[];afterEach(()=>{for(const db of opened.splice(0))db.close();});
async function fixture(){
 const d=gapFixture();opened.push(d.raw);
 d.raw.exec(`INSERT INTO rt_organizations(id,account_id,name,tenant_id) VALUES('org','a','店','t');
 INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','本店','main','a'),('other-store','org','別店','other','b');
 INSERT INTO booking_pass_plans(id,line_account_id,kind,name,price,count,valid_days,created_by,created_at,idempotency_key,request_json,target_kind,store_id,status)
 VALUES('plan','a','ticket','ランチ',1000,2,180,'o','2026-12-01','plan','{}','store_checkout','store','on_sale');`);
 const e=await grantEntitlement(d.db,'a','o','grant',{planId:'plan',friendId:'f',reason:'店頭',validFrom:new Date().toISOString()});
 const b={account:'a',store:'store',friend:'f',entitlement:e.data.id,actor:'o',operator:'o',key:'use',original:null};
 return {d,b};
}
it('同じ操作は再送しても1回、取消も1回だけで残数と履歴が戻る',async()=>{
 const {d,b}=await fixture();const one=await operateStorePass(d.db,b);expect(one.operation.remaining_after).toBe(1);
 expect((await operateStorePass(d.db,b)).replayed).toBe(true);
 const original=String(one.operation.id);const undo={...b,key:'undo',original};
 expect((await operateStorePass(d.db,undo)).operation.remaining_after).toBe(2);
 expect((await operateStorePass(d.db,undo)).replayed).toBe(true);
 await expect(operateStorePass(d.db,{...undo,key:'undo2'})).rejects.toThrow('store_pass_unavailable');
 expect(d.raw.prepare('SELECT remaining FROM booking_entitlements WHERE id=?').get(b.entitlement)).toEqual({remaining:2});
 expect(d.raw.prepare('SELECT count(*) n FROM booking_store_pass_operations').get()).toEqual({n:2});
});
it('最後の1回へ同時要求しても負にならない',async()=>{
 const {d,b}=await fixture();d.raw.prepare('UPDATE booking_entitlements SET remaining=1 WHERE id=?').run(b.entitlement);
 const results=await Promise.allSettled([operateStorePass(d.db,b),operateStorePass(d.db,{...b,key:'other'})]);
 expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(1);
 expect(d.raw.prepare('SELECT remaining FROM booking_entitlements WHERE id=?').get(b.entitlement)).toEqual({remaining:0});
});
it.each([{store:'other-store'},{account:'b'},{friend:'f2'}])('別店・別会社・別人は照会対象と一致しなければ拒否 %j',async patch=>{
 const {d,b}=await fixture();await expect(operateStorePass(d.db,{...b,...patch})).rejects.toThrow('store_pass_unavailable');
});
it.each(["status='revoked'","billing_status='stopped'","expires_at='2000-01-02',valid_from='2000-01-01'","remaining=0"] )('使えない券を減らさない %s',async set=>{
 const {d,b}=await fixture();d.raw.exec(`UPDATE booking_entitlements SET ${set}`);await expect(operateStorePass(d.db,b)).rejects.toThrow('store_pass_unavailable');
 expect(d.raw.prepare('SELECT count(*) n FROM booking_store_pass_operations').get()).toEqual({n:0});
});
it('同じキーで対象が違えば拒否し、手動調整の後も元の枚数を超えて戻さない',async()=>{
 const {d,b}=await fixture();const used=await operateStorePass(d.db,b);
 await expect(operateStorePass(d.db,{...b,friend:'f2'})).rejects.toThrow('idempotency_conflict');
 await operateEntitlement(d.db,'a',b.entitlement,'o','adjust',{action:'adjust',remaining:2,expectedVersion:2,reason:'補正'});
 await expect(operateStorePass(d.db,{...b,key:'undo',original:String(used.operation.id)})).rejects.toThrow('store_pass_restore_limit');
});
it('販売停止や対象店舗の設定変更で発行済みの店が変わらない',async()=>{
 const {d,b}=await fixture();d.raw.exec("UPDATE booking_pass_plans SET status='stopped'");
 expect((await operateStorePass(d.db,b)).operation.remaining_after).toBe(1);
});
it('必要な3口だけ端末に開き、既存の予約管理口は開かない',()=>{
 expect(isAllowedForStoreDevice('GET','/api/restaurant-test/reservations/customer-passes')).toBe(true);
 expect(isAllowedForStoreDevice('POST','/api/restaurant-test/reservations/customer-passes/e/use')).toBe(true);
 expect(isAllowedForStoreDevice('POST','/api/restaurant-test/reservations/customer-passes/e/operations/o/reverse')).toBe(true);
 expect(isAllowedForStoreDevice('GET','/api/booking/admin/entitlements')).toBe(false);
});
it('店頭用とLINE販売だけ180日を上限にし、既存のプランは維持する',()=>{
 const base={kind:'ticket',name:'券',price:1000,count:2,validDays:365,menuIds:[],allowWithoutPass:true};
 expect(passPlanInput(base).validDays).toBe(365);
 expect(()=>passPlanInput({...base,targetKind:'store_checkout',storeId:'store'})).toThrow();
 expect(()=>passPlanInput({...base,lineSalesEnabled:true})).toThrow();
 expect(passPlanInput({...base,targetKind:'store_checkout',storeId:'store',validDays:180}).targetKind).toBe('store_checkout');
});

it('古い使用から順に取り消しても発行枚数へ戻せる',async()=>{
 const {d,b}=await fixture();const first=await operateStorePass(d.db,b);const second=await operateStorePass(d.db,{...b,key:'second'});
 await operateStorePass(d.db,{...b,key:'undo-first',original:String(first.operation.id)});
 expect((await operateStorePass(d.db,{...b,key:'undo-second',original:String(second.operation.id)})).operation.remaining_after).toBe(2);
});
it('友だち削除で利用履歴を消さず参照を外せる',async()=>{
 const {d,b}=await fixture();await operateStorePass(d.db,b);d.raw.pragma('foreign_keys=ON');d.raw.prepare('DELETE FROM friends WHERE id=?').run('f');
 expect(d.raw.prepare('SELECT friend_id,friend_id_history FROM booking_store_pass_operations').get()).toEqual({friend_id:null,friend_id_history:'f'});
});

it.each([{store_id:'other-store'},{line_account_id:'b'},{friend_id:'f2',friend_id_history:'f2'}])('保存層だけへ誤った所属を渡しても拒否する %j',async patch=>{
 const {d,b}=await fixture();const used=await operateStorePass(d.db,b);
 const row={...used.operation,id:'invalid',request_key:'invalid',remaining_before:1,remaining_after:0,...patch};
 const keys=Object.keys(row);expect(()=>d.raw.prepare(`INSERT INTO booking_store_pass_operations(${keys.join(',')}) VALUES(${keys.map(()=>'?').join(',')})`).run(...Object.values(row))).toThrow('store_pass_unavailable');
});
it('別の使用が残っていても同じ使用を二度取り消せない',async()=>{
 const {d,b}=await fixture();const first=await operateStorePass(d.db,b);await operateStorePass(d.db,{...b,key:'second'});
 await operateStorePass(d.db,{...b,key:'undo',original:String(first.operation.id)});
 await expect(operateStorePass(d.db,{...b,key:'undo-again',original:String(first.operation.id)})).rejects.toThrow('store_pass_unavailable');
});

it('保存層の操作キー制約だけでも二重記録を拒否する',async()=>{
 const {d,b}=await fixture();const used=await operateStorePass(d.db,b);
 const row={...used.operation,id:'duplicate-key',remaining_before:1,remaining_after:0};
 const keys=Object.keys(row);expect(()=>d.raw.prepare(`INSERT INTO booking_store_pass_operations(${keys.join(',')}) VALUES(${keys.map(()=>'?').join(',')})`).run(...Object.values(row))).toThrow('UNIQUE constraint failed');
});
it('残回数の非負制約だけでも直接の負数更新を拒否する',async()=>{
 const {d,b}=await fixture();expect(()=>d.raw.prepare('UPDATE booking_entitlements SET remaining=-1 WHERE id=?').run(b.entitlement)).toThrow('CHECK constraint failed');
});
it('元操作の一意制約は業務トリガーから独立して二重取消を拒否する',async()=>{
 const {d,b}=await fixture();const first=await operateStorePass(d.db,b);await operateStorePass(d.db,{...b,key:'second'});
 const undone=await operateStorePass(d.db,{...b,key:'undo',original:String(first.operation.id)});
 // 一意制約を独立して確かめるfixture。通常の製品定義には業務トリガーも残る。
 d.raw.exec('DROP TRIGGER store_pass_operation_guard');
 const row={...undone.operation,id:'duplicate-original',request_key:'duplicate-original',remaining_before:1,remaining_after:2};
 const keys=Object.keys(row);expect(()=>d.raw.prepare(`INSERT INTO booking_store_pass_operations(${keys.join(',')}) VALUES(${keys.map(()=>'?').join(',')})`).run(...Object.values(row))).toThrow('UNIQUE constraint failed');
});
