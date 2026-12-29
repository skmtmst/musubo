import { beforeEach, expect, test, vi } from 'vitest';
const transport = vi.hoisted(() => ({ request: vi.fn(), blob: vi.fn() }));
vi.mock('./api', () => ({ fetchApi: transport.request, fetchApiBlob: transport.blob }));
import { visitStampsApi } from './visit-stamps-api';

beforeEach(() => { transport.request.mockReset(); transport.request.mockResolvedValue({ success: true, data: {} }); });
test('店の記録一覧は案Aの契約の印を付けて読む（旧特典の返却分の印を受け取るため）', async () => {
  await visitStampsApi.entries({ accountId: 'shop', page: 2, pageSize: 20 });
  expect(transport.request).toHaveBeenLastCalledWith('/api/visit-stamps/entries?accountId=shop&page=2&pageSize=20', { headers: { 'X-Visit-Stamp-Contract': 'milestone-v1' } });
});

test('カードの読取・新規作成・保存・次の種類の作成は契約の印を付けて送る', async () => {
  const input = {
    name: '来店カード',
    accountIds: ['shop'],
    active: true,
    expectedVersion: 0,
    rewardRule: 'milestone' as const,
    settings: {
      mode: 'visit' as const,
      amountUnit: 1000,
      maxPerVisit: 5,
      firstVisitBonus: 0,
      expiryMonths: 6,
      timezone: 'Asia/Tokyo',
      slotCount: 10,
      multipliers: [],
      rankMultipliers: [],
      rewards: [{ id: 'r1', name: '特典', stamps: 10 }],
    },
  };
  await visitStampsApi.cards();
  expect(transport.request).toHaveBeenLastCalledWith('/api/visit-stamps/cards', {
    headers: { 'X-Visit-Stamp-Contract': 'milestone-v1' },
  });

  await visitStampsApi.create(input);
  expect(transport.request).toHaveBeenLastCalledWith('/api/visit-stamps/cards', {
    method: 'POST',
    body: JSON.stringify(input),
    headers: { 'X-Visit-Stamp-Contract': 'milestone-v1' },
  });

  await visitStampsApi.save('card-1', { ...input, expectedVersion: 2 });
  expect(transport.request).toHaveBeenLastCalledWith('/api/visit-stamps/cards/card-1', {
    method: 'PUT',
    body: JSON.stringify({ ...input, expectedVersion: 2 }),
    headers: { 'X-Visit-Stamp-Contract': 'milestone-v1' },
  });

  await visitStampsApi.nextTier('card-1', { card: { ...input, expectedVersion: 2 }, next: input });
  expect(transport.request).toHaveBeenLastCalledWith('/api/visit-stamps/cards/card-1/next-tier', {
    method: 'POST',
    body: JSON.stringify({ card: { ...input, expectedVersion: 2 }, next: input }),
    headers: { 'X-Visit-Stamp-Contract': 'milestone-v1' },
  });
});

test('店ごとの押印通知設定の読み書きは accountId と expectedVersion を付けて送る', async () => {
  await visitStampsApi.notificationSettings('shop-a');
  expect(transport.request).toHaveBeenLastCalledWith('/api/visit-stamps/notification-settings?accountId=shop-a');

  await visitStampsApi.saveNotificationSettings('shop-a', true, 0);
  expect(transport.request).toHaveBeenLastCalledWith('/api/visit-stamps/notification-settings', {
    method: 'PUT',
    body: JSON.stringify({ accountId: 'shop-a', enabled: true, expectedVersion: 0 }),
  });
});
