import { expect, it } from 'vitest';
import { Hono } from 'hono';
import { createMileageAdjustmentApprovalRequest } from '@line-crm/db';
import { createTestD1, insertFriend } from '../test-utils/d1-sqlite.js';
import { post__api_mileage_adjustment_approvals_id_approve_8 } from './scoring-earning-ledger-handlers.js';
import type { Env } from '../worker-env.js';
it('残高不足の承認は理由を返し依頼を確定しない', async () => {
 const { db, raw } = createTestD1();
 try {
 raw.exec("INSERT INTO line_accounts (id,channel_id,name,channel_access_token,channel_secret) VALUES ('account-1','ch','店','token','secret')");
 insertFriend(raw, 'friend-1', {line_account_id:'account-1'});
 const {request} = await createMileageAdjustmentApprovalRequest(db, {lineAccountId:'account-1',friendId:'friend-1',direction:'decrease',amount:500,reasonCategory:'correction',reason:'補正',idempotencyKey:'decrease',staffId:'owner-a',staffName:'A'});
 const app = new Hono<Env>();
 app.use('*', async (c,next) => { c.set('staff',{id:'owner-b',name:'B',role:'owner',readOnly:false,tenantId:'00000000-0000-4000-8000-000000000001',permissionKeys:[]}); await next(); });
 app.post('/api/mileage/adjustment-approvals/:id/approve', post__api_mileage_adjustment_approvals_id_approve_8);
 const response = await app.request(`/api/mileage/adjustment-approvals/${request.id}/approve`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({accountId:'account-1'})},{DB:db} as Env['Bindings']);
 expect(response.status).toBe(400);
 expect(await response.json()).toMatchObject({code:'insufficient_balance',error:expect.stringContaining('残高')});
 expect(raw.prepare('SELECT status FROM mileage_adjustment_approval_requests WHERE id = ?').get(request.id)).toEqual({status:'pending'});
 } finally {raw.close();}
});
