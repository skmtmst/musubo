import { Hono } from 'hono';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { authMiddleware } from '../middleware/auth.js';
import { createStyleScheduleFixture } from '../test-utils/style-schedule-fixture.js';
import type { Env } from '../worker-env.js';
import { styles } from './styles.js';

let fixture: ReturnType<typeof createStyleScheduleFixture>;
let app: Hono<Env>;
const path='/api/dashboard/style/new-bookings/acknowledgements';
const operationId='00000000-0000-4000-8000-000000000001';
function post(suffix:string,permissions:string[],view:string[]=[]) {
 fixture.raw.prepare("UPDATE staff_members SET permission_keys=?,view_permission_keys=? WHERE id='ack-staff'").run(JSON.stringify(permissions),JSON.stringify(view));
 return app.request(path+suffix+'?account_id=a',{method:'POST',headers:{Authorization:'Bearer ack-test-key','Content-Type':'application/json'},body:JSON.stringify({storeId:'store',operationId,bookingId:'r'})},{DB:fixture.db,RESTAURANT_TEST_ENABLED:'true',DEPLOY_ENV:'test'} as Env['Bindings']);
}
beforeEach(()=>{
 fixture=createStyleScheduleFixture();
 fixture.raw.exec(`INSERT INTO staff_members(id,name,role,api_key,tenant_id,account_scope,permission_keys,view_permission_keys) SELECT 'ack-staff','予約担当','staff','ack-test-key',tenant_id,'all','[]','[]' FROM line_accounts WHERE id='a';
 INSERT INTO account_styles(line_account_id,style,selection_mode,selected_at,updated_at) VALUES('a','restaurant','configured','2026-11-01','2026-11-01'); UPDATE rt_reservations SET created_at='2026-11-01 00:00:00' WHERE id='r'`);
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-11-01T03:00:00Z'));
 app=new Hono<Env>();app.use('*',authMiddleware);app.route('/',styles);
});
afterEach(()=>{fixture.raw.close();vi.useRealTimers()});
it('予約の編集だけで実認証を通して確認と取消ができる',async()=>{
 const response=await post('',['/restaurant-test/reservations']);
 expect(response.status,await response.clone().text()).toBe(200);
 expect(await response.json()).toMatchObject({data:{acknowledgedCount:1}});
 const undone=await post(`/${operationId}/undo`,['/restaurant-test/reservations']);
 expect(undone.status).toBe(200);
 expect(await undone.json()).toMatchObject({data:{undoneCount:1}});
});
it.each([
 ['ホームの編集だけ',['/'],[]],
 ['権限なし',[],[]],
 ['予約は閲覧のみ',[],['/restaurant-test/reservations','/']],
] as const)('%sでは実認証が確認と取消を拒否する',async(_label,permissions,view)=>{
 for(const suffix of ['',`/${operationId}/undo`]) expect((await post(suffix,[...permissions],[...view])).status).toBe(403);
 expect(fixture.raw.prepare('SELECT COUNT(*) n FROM restaurant_booking_ack_operations').get()).toEqual({n:0});
});
it('閲覧専用の担当者は編集の鍵が保存されていても確認と取消を拒否する',async()=>{
 fixture.raw.prepare("UPDATE staff_members SET access_level='read_only' WHERE id='ack-staff'").run();
 for(const suffix of ['',`/${operationId}/undo`])expect((await post(suffix,['/restaurant-test/reservations'])).status).toBe(403);
});
it('予約の編集の鍵ではほかのdashboard書き込みはできない',async()=>{
 fixture.raw.prepare("UPDATE staff_members SET permission_keys=? WHERE id='ack-staff'").run(JSON.stringify(['/restaurant-test/reservations']));
 for(const target of ['/api/dashboard/style','/api/dashboard/style/presentation','/api/dashboard/style/new-bookings/acknowledgements-extra']) {
  const response=await app.request(target+'?account_id=a',{method:'POST',headers:{Authorization:'Bearer ack-test-key','Content-Type':'application/json'},body:'{}'},{DB:fixture.db,DEPLOY_ENV:'test'} as Env['Bindings']);
  expect(response.status).toBe(403);
 }
});
