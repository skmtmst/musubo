import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {gapOwner} from '../../../test-utils/gap1.js';
import {makeupFixture,staff,testMode} from './test-fixture.js';
let f:ReturnType<typeof makeupFixture>;
beforeEach(()=>{f=makeupFixture();});afterEach(()=>{f.raw.close();vi.useRealTimers();vi.unstubAllGlobals();vi.restoreAllMocks();});
it('手動付与を同じキーで同時に送っても券と履歴は1件',async()=>{
 const r=await Promise.all([f.call(),f.call()]);expect(r.map(v=>v.status)).toEqual([201,201]);
 const data=await Promise.all(r.map(async v=>await v.json() as {data:{credit:{id:string}}}));expect(data[0].data.credit.id).toBe(data[1].data.credit.id);
 expect(f.raw.prepare('SELECT COUNT(*) n FROM booking_makeup_credits').get()).toEqual({n:1});
 expect(f.raw.prepare('SELECT COUNT(*) n FROM booking_makeup_operations').get()).toEqual({n:1});expect(fetch).not.toHaveBeenCalled();
});
it('同じキーの別入力と別操作者は409で、元の結果を壊さない',async()=>{
 await f.grant();expect((await f.call('',{...f.input,reason:'違う理由'})).status).toBe(409);expect((await f.call('',f.input,'grant',staff)).status).toBe(409);
 expect(f.raw.prepare('SELECT COUNT(*) n FROM booking_makeup_credits').get()).toEqual({n:1});
});
it.each([{reason:''},{reason:'x'.repeat(501)},{sourceEventId:undefined},{expiresAt:'not-a-date'},{expiresAt:'2029-12-01T00:00:00Z'},{overrideMonthlyCap:'yes'},{friendId:'missing'}])('付与の入力不足・不正を拒否する %j',async change=>{
 expect([400,404]).toContain((await f.call('',{...f.input,...change})).status);expect(f.raw.prepare('SELECT COUNT(*) n FROM booking_makeup_credits').get()).toEqual({n:0});
});
it.each([{DEPLOY_ENV:'production',BOOKING_MAKEUP_TEST_ENABLED:'true'},{DEPLOY_ENV:'staging'},{DEPLOY_ENV:'test',BOOKING_MAKEUP_TEST_ENABLED:'true'},{}])('stagingの明示ON以外は操作しない %j',async env=>{
 expect((await f.call('',f.input,'grant',gapOwner,env)).status).toBe(503);expect(f.raw.prepare('SELECT COUNT(*) n FROM booking_makeup_credits').get()).toEqual({n:0});
});
it.each([{...gapOwner,readOnly:true},{...gapOwner,role:'viewer' as never}])('閲覧のみ・不許可役割は付与しない %j',async who=>{expect((await f.call('',f.input,'grant',who)).status).toBe(403);});
it('代理ログイン・別店舗・削除中・権限変更を拒否する',async()=>{
 expect((await f.call('',f.input,'im',gapOwner,testMode,true)).status).toBe(403);
 f.raw.exec("UPDATE events SET line_account_id='b' WHERE id='class'");expect((await f.call()).status).toBe(404);f.raw.exec("UPDATE events SET line_account_id='a' WHERE id='class'");
 f.raw.exec("INSERT INTO operation_audit(id,target_kind,target_id,friend_id,action,actor_id) VALUES('customer-delete:friend_data:f','customer_deletion','f','f','retryable','o')");expect((await f.call()).status).toBe(409);
 f.raw.exec("DELETE FROM operation_audit;UPDATE staff_members SET is_active=0 WHERE id='o'");expect((await f.call()).status).toBe(403);
});
it('スタッフは付与できるが延長・取消と上限例外はできない',async()=>{
 const r=await f.call('',f.input,'staff-grant',staff);expect(r.status).toBe(201);const id=(await r.json() as {data:{credit:{id:string}}}).data.credit.id;
 for(const action of ['extend','revoke'])expect((await f.call('/'+id+'/operations',{action,expectedVersion:1,reason:'調整',expiresAt:'2030-03-01T00:00:00Z'},action,staff)).status).toBe(403);
 expect((await f.call('',{...f.input,overrideMonthlyCap:true},'override',staff)).status).toBe(403);
});
it('月上限の同時付与は1件だけ、管理者の明示した例外は理由を履歴に残す',async()=>{
 f.raw.prepare('UPDATE events SET makeup_rule_json=?').run(JSON.stringify({...f.rule,monthlyCap:1}));
 const r=await Promise.all([f.call('',f.input,'one',staff),f.call('',f.input,'two',staff)]);expect(r.map(v=>v.status).sort()).toEqual([201,409]);
 expect((await f.call('',{...f.input,overrideMonthlyCap:true},'override')).status).toBe(201);
 expect(f.raw.prepare('SELECT COUNT(*) n FROM booking_makeup_operations').get()).toEqual({n:2});
});
it('古い版と短縮を止め、同じ延長キーの再送は1回だけ更新する',async()=>{
 const {credit}=await f.grant(),path='/'+credit.id+'/operations',b={action:'extend',expectedVersion:1,expiresAt:'2030-03-01T00:00:00Z',reason:'休講'};
 expect((await f.call(path,{...b,expiresAt:f.input.expiresAt},'short')).status).toBe(400);
 const r=await Promise.all([f.call(path,b,'extend'),f.call(path,b,'extend')]);expect(r.map(v=>v.status)).toEqual([200,200]);
 expect((await f.call(path,{...b,action:'revoke'},'stale')).status).toBe(409);
 expect(f.raw.prepare('SELECT version,expires_at FROM booking_makeup_credits').get()).toEqual({version:2,expires_at:new Date(b.expiresAt).toISOString()});
 expect(f.raw.prepare('SELECT COUNT(*) n FROM booking_makeup_operations').get()).toEqual({n:2});
});
it('履歴保存の失敗は付与も延長も原子的に戻す',async()=>{
 f.raw.exec("CREATE TRIGGER fail_history BEFORE INSERT ON booking_makeup_operations BEGIN SELECT RAISE(ABORT,'storage_failure'); END");
 expect((await f.call()).status).toBe(503);expect(f.raw.prepare('SELECT COUNT(*) n FROM booking_makeup_credits').get()).toEqual({n:0});
 f.raw.exec('DROP TRIGGER fail_history');const {credit}=await f.grant();
 f.raw.exec("CREATE TRIGGER fail_history BEFORE INSERT ON booking_makeup_operations BEGIN SELECT RAISE(ABORT,'storage_failure'); END");
 expect((await f.call('/'+credit.id+'/operations',{action:'extend',expectedVersion:1,expiresAt:'2030-03-01T00:00:00Z',reason:'休講'},'extend')).status).toBe(503);
 expect(f.raw.prepare('SELECT version,expires_at FROM booking_makeup_credits').get()).toEqual({version:1,expires_at:f.input.expiresAt});
});
it('使用済みと失効済みの券は操作で復活させない',async()=>{
 const {credit}=await f.grant(),path='/'+credit.id+'/operations';
 for(const status of ['used','expired','revoked']){
  f.raw.prepare('UPDATE booking_makeup_credits SET status=?').run(status);
  expect((await f.call(path,{action:'revoke',expectedVersion:1,reason:'取消'},status)).status).toBe(409);
 }
});
