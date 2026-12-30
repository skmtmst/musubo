import { Hono } from 'hono';
import { afterEach, expect, it } from 'vitest';
import { createFriendBulkRun, deletedCustomerId } from '@line-crm/db';
import type { Env } from '../worker-env.js';
import { friendFields } from '../routes/friend-fields.js';
import { friendAttributes } from '../routes/friend-attributes.js';
import { startFriendBulkRun, createFriendBulkUndoRun, processFriendBulkRun } from '../features/friends/friend-bulk-runs/index.js';
import { deleteCustomerData } from './customer-data-deletion.js';
import { all, ins, rewardDeletionFixture } from '../test-utils/customer-reward-deletion-fixture.js';
let fixture: Awaited<ReturnType<typeof rewardDeletionFixture>>;
const staff = { id: 'staff', name: '担当', role: 'owner' as const, tenantId: 't1', readOnly: false };
afterEach(async () => { await fixture?.mf.dispose(); });
async function setup() {
  fixture = await rewardDeletionFixture();
  await deleteCustomerData({ DB: fixture.db }, { kind: 'friend_data', id: 'buyer', friendId: 'buyer', accountId: 'acc1', lineUserId: 'ERASE-ME-line' }, 'staff');
  const app = new Hono<Env>();
  app.use('*', async (c, next) => { c.env = { DB: fixture.db } as Env['Bindings']; c.set('staff', staff); await next(); });
  app.route('/', friendFields); app.route('/', friendAttributes);
  return { db: fixture.db, app };
}
it('旧一括マークの入口でも付替え先を含む要求全体を拒む', async () => {
  const { db, app } = await setup();
  await ins(db, 'support_marks', { id: 'bulk-mark', name: '対応中' });
  await ins(db, 'support_mark_scopes', { mark_id: 'bulk-mark', tenant_id: 't1', line_account_id: 'acc1' });
  const before = await all(db, 'SELECT id,support_mark_id FROM friends ORDER BY id');
  const response = await app.request('/api/friends/support-mark/bulk?lineAccountId=acc1', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ friendIds: ['buyer2', deletedCustomerId('acc1')], markId: 'bulk-mark' }) });
  expect(response.status).toBe(409);
  expect(await all(db, 'SELECT id,support_mark_id FROM friends ORDER BY id')).toEqual(before);
}, 120_000);
it('旧一括情報欄の入口でも付替え先を含む要求全体を拒む', async () => {
  const { db, app } = await setup();
  await ins(db, 'friend_fields', { id: 'bulk-field', name: '項目', field_key: 'bulk_field', type: 'text' });
  await ins(db, 'friend_field_scopes', { field_id: 'bulk-field', tenant_id: 't1', line_account_id: 'acc1' });
  const before = await all(db, 'SELECT * FROM friend_field_values ORDER BY friend_id,field_id');
  const response = await app.request('/api/friend-fields/bulk', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lineAccountId: 'acc1', friendIds: ['buyer2', deletedCustomerId('acc1')], fieldId: 'bulk-field', value: '保存しない値' }) });
  expect(response.status).toBe(409);
  expect(await all(db, 'SELECT * FROM friend_field_values ORDER BY friend_id,field_id')).toEqual(before);
}, 120_000);
it('一括取消の作成と開始済みの取消でも付替え先を操作しない', async () => {
  const { db } = await setup();
  const { run: source } = await startFriendBulkRun(db, staff, { selection: { kind: 'explicit', friendIds: ['buyer2'] }, operation: { kind: 'set_visibility', hidden: true }, idempotencyKey: crypto.randomUUID() });
  await processFriendBulkRun(db, source.id);
  await db.prepare('UPDATE friend_bulk_run_items SET friend_id=? WHERE run_id=?').bind(deletedCustomerId('acc1'), source.id).run();
  await expect(createFriendBulkUndoRun(db, staff, source.id, crypto.randomUUID())).rejects.toMatchObject({ code: 'internal_customer' });
  // 既に確定して待っていた取消も、実行直前の共通検査を通す。
  const { run: queued } = await createFriendBulkRun(db, { tenantId: 't1', createdBy: 'staff', selection: { kind: 'explicit', friendIds: ['buyer2'] }, operation: { kind: 'set_visibility', hidden: true }, targets: [{ friendId: deletedCustomerId('acc1'), lineAccountId: 'acc1' }], excludedCount: 0, reversible: false, idempotencyKey: crypto.randomUUID(), undoOfRunId: source.id, now: new Date().toISOString() });
  await processFriendBulkRun(db, queued.id);
  expect(await db.prepare('SELECT is_hidden FROM friends WHERE id=?').bind(deletedCustomerId('acc1')).first()).toEqual({ is_hidden: 1 });
  expect(await db.prepare('SELECT status FROM friend_bulk_run_items WHERE run_id=?').bind(queued.id).first()).toEqual({ status: 'permanent_failure' });
}, 120_000);
