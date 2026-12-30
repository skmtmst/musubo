import {afterEach,expect,it} from 'vitest';
import {Hono} from 'hono';
import {friends} from './friends.js';
import {createTestD1} from '../test-utils/d1-sqlite.js';
import type {Env} from '../worker-env.js';
let fixture:ReturnType<typeof createTestD1>;
afterEach(()=>fixture?.raw.close());
it('削除前の確認は管理者と所属店を照合し、未払い額を返す',async()=>{
 fixture=createTestD1();
 const {seedDeletionRecords}=await import('../../../../packages/db/test/fixtures/customer-deletion.mjs');
 seedDeletionRecords(fixture.raw,'notice','notice-friend');
 fixture.raw.exec("UPDATE affiliate_payout_results SET result='failed'");
 const call=(role:'owner'|'staff',tenantId='fixture-tenant')=>{
  const app=new Hono<Env>();
  app.use('*',async(c,next)=>{c.set('staff',{id:'fixture-staff',name:'Fixture',role,tenantId,readOnly:false});await next();});
  app.route('/',friends);
  return app.request('/api/friends/notice-friend/data',{}, {DB:fixture.db} as Env['Bindings']);
 };
 expect((await call('staff')).status).toBe(403);
 expect((await call('owner','different')).status).toBe(404);
 const response=await call('owner');expect(response.status).toBe(200);
 expect(await response.json()).toEqual({success:true,data:{amount:900,pendingCount:1,failedAmount:900}});
});
