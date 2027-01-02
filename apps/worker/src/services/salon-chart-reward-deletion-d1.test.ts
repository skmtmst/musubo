import { afterEach, describe, expect, it } from 'vitest';
import { deletedCustomerId, SALON_VISIT_CHART_CREATE_ACTION, salonChartAuditStatement } from '@line-crm/db';
import { all, financialSnapshot, ins, privateLeaks, rewardDeletionFixture } from '../test-utils/customer-reward-deletion-fixture.js';
import { deleteCustomerData } from './customer-data-deletion.js';
import { processTenantDataPurge } from './tenant-data-purge.js';

let fixture: Awaited<ReturnType<typeof rewardDeletionFixture>>;
afterEach(async () => { await fixture?.mf.dispose(); });

const photoKey = 'private/salon-charts/buyer';
const payoutKey = 'affiliate-payouts/acc1/batch-1.csv';
const chartTables = ['salon_friend_chart_notes', 'salon_visit_charts', 'salon_visit_chart_photos'];
const target = { kind: 'friend_data' as const, id: 'buyer', friendId: 'buyer', accountId: 'acc1', lineUserId: 'ERASE-ME-line' };

function bucket(...keys: string[]) {
  const objects = new Set(keys);
  return { objects, images: {
    list: async ({ prefix = '' }: R2ListOptions = {}) => ({ objects: [...objects].filter(key => key.startsWith(prefix)).map(key => ({ key })), truncated: false }),
    delete: async (removed: string | string[]) => { for (const key of [removed].flat()) objects.delete(key); },
    head: async () => null,
  } as unknown as R2Bucket };
}

async function addChart(db: D1Database, status: 'active' | 'uploading') {
  await ins(db, 'salon_friend_chart_notes', { friend_id: 'buyer', line_account_id: 'acc1', caution_note: 'ERASE-ME-caution' });
  await ins(db, 'salon_visit_charts', { id: 'chart', line_account_id: 'acc1', friend_id: 'buyer', visit_date: '2026-12-30', treatment_summary: 'ERASE-ME-treatment' });
  await ins(db, 'media_file_scans', { id: 'chart-scan', line_account_id: 'acc1', subject_kind: 'generic_image', subject_id: photoKey, filename: 'ERASE-ME.jpg', mime_type: 'image/jpeg', size_bytes: 10, status: 'clean' });
  await ins(db, 'salon_visit_chart_photos', { id: 'chart-photo', line_account_id: 'acc1', friend_id: 'buyer', r2_key: photoKey, filename: 'ERASE-ME.jpg', mime_type: 'image/jpeg', size_bytes: 10,
    scan_id: 'chart-scan', purge_status: status, upload_expires_at: status === 'uploading' ? '2999-01-01' : null, chart_id: status === 'uploading' ? null : 'chart' });
  await ins(db, 'operation_request_receipts', { action: SALON_VISIT_CHART_CREATE_ACTION, actor_id: 'staff', idempotency_key: 'chart-request', request_hash: 'hash', resource_id: 'chart' });
  await salonChartAuditStatement(db, { friendId: 'buyer', lineAccountId: 'acc1', category: 'business', action: 'salon_chart.view', targetId: 'chart', after: { friendId: 'buyer', chartId: 'chart' } }).run();
}

describe('紹介報酬とサロンカルテの両方があるお客さまの削除', () => {
  it('カルテ・写真・監査の本人情報を消し、報酬の金額記録は変えない', async () => {
    fixture = await rewardDeletionFixture();
    const { db } = fixture;
    await addChart(db, 'active');
    const { objects, images } = bucket(photoKey);
    const before = await financialSnapshot(db);

    expect(await deleteCustomerData({ DB: db, IMAGES: images }, target, 'staff')).toMatchObject({ replayed: false });

    expect(await financialSnapshot(db)).toEqual(before);
    expect(await all(db, 'SELECT id FROM conversion_events WHERE friend_id=?', deletedCustomerId('acc1'))).toHaveLength(5);
    for (const table of chartTables) expect(await all(db, `SELECT * FROM ${table}`), table).toEqual([]);
    expect(await all(db, "SELECT id FROM media_file_scans WHERE id='chart-scan'")).toEqual([]);
    expect(await all(db, 'SELECT * FROM operation_request_receipts WHERE action=?', SALON_VISIT_CHART_CREATE_ACTION)).toEqual([]);
    expect(await all(db, "SELECT target_id FROM audit_events WHERE action='salon_chart.view'")).toEqual([{ target_id: null }]);
    expect(objects.size).toBe(0);
    expect(await privateLeaks(db)).toEqual([]);
  }, 120_000);

  it('写真の送信中は報酬の付け替えもカルテの消去も始めず、終わった後に両方を行う', async () => {
    fixture = await rewardDeletionFixture();
    const { db } = fixture;
    await addChart(db, 'uploading');
    const { objects, images } = bucket(photoKey);
    const before = await financialSnapshot(db);

    await expect(deleteCustomerData({ DB: db, IMAGES: images }, target, 'staff')).rejects.toMatchObject({ status: 503 });
    expect(objects.has(photoKey)).toBe(true);
    expect(await all(db, "SELECT id FROM friends WHERE id='buyer'")).toHaveLength(1);
    expect(await all(db, 'SELECT id FROM friends WHERE id=?', deletedCustomerId('acc1'))).toEqual([]);

    await db.prepare("UPDATE salon_visit_chart_photos SET purge_status='deleting'").run();
    await deleteCustomerData({ DB: db, IMAGES: images }, target, 'staff');
    expect(objects.size).toBe(0);
    expect(await financialSnapshot(db)).toEqual(before);
    for (const table of chartTables) expect(await all(db, `SELECT * FROM ${table}`), table).toEqual([]);
  }, 120_000);

  it('会社の退会でも、写真の送信中は振込データを消さずに待ち、次の回で両方を消す', async () => {
    fixture = await rewardDeletionFixture();
    const { db } = fixture;
    await addChart(db, 'uploading');
    const { objects, images } = bucket(photoKey, payoutKey);
    await db.prepare("UPDATE tenants SET plan_status='canceled',retention_anchor_at='2026-01-01T00:00:00.000Z' WHERE id='t1'").run();
    const env = { DB: db, IMAGES: images, TENANT_PERSONAL_DATA_PURGE_ENABLED: 'true' };

    expect((await processTenantDataPurge(env, { now: '2026-12-30T00:00:00.000Z' })).failedTenants).toBe(1);
    expect([...objects].sort()).toEqual([payoutKey, photoKey].sort());

    await db.prepare("UPDATE salon_visit_chart_photos SET purge_status='deleting'").run();
    const result = await processTenantDataPurge(env, { now: '2027-01-01T00:00:00.000Z' });
    expect(result.completed).toBe(1);
    expect(objects.size).toBe(0);
    for (const table of [...chartTables, 'conversion_events', 'affiliate_reward_entries']) expect(await all(db, `SELECT * FROM ${table}`), table).toEqual([]);
  }, 180_000);
});
