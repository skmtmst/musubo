import { afterEach, expect, test, vi } from 'vitest';
vi.mock('./liff-auth.js', () => ({ getIdToken: () => 'test-id-token', getLiffId: () => 'test-liff' }));
import { visitStampMilestoneApi, visitStampsApi } from './api.js';
afterEach(() => vi.unstubAllGlobals());

const headerOf = (init: RequestInit) => new Headers(init.headers as HeadersInit).get('X-Visit-Stamp-Contract');

test('QR の読み取りは来店スタンプの契約の印を付けて送る', async () => {
  vi.stubGlobal('window', { location: { origin: 'https://example.test' } });
  const fetcher = vi.fn(async () => new Response(JSON.stringify({ success: true, data: { status: 'invalid', reason: 'invalid' } })));
  vi.stubGlobal('fetch', fetcher);
  await visitStampsApi.redeemQr('acc-1', 'a'.repeat(64), 'req-1', 'visit-1');
  const [url, init] = fetcher.mock.calls[0] as unknown as [URL, RequestInit];
  expect(new URL(String(url)).pathname).toBe('/api/liff/visit-stamps/qr/redeem');
  expect(headerOf(init)).toBe('milestone-v1');
  expect(JSON.parse(String(init.body))).toEqual({ token: 'a'.repeat(64), requestId: 'req-1', visitId: 'visit-1' });
});

test('カードの一覧・詳細・特典を見せる・使うも同じ印を付ける', async () => {
  vi.stubGlobal('window', { location: { origin: 'https://example.test' } });
  const fetcher = vi.fn(async () => new Response(JSON.stringify({ success: true, data: [] })));
  vi.stubGlobal('fetch', fetcher);
  await visitStampMilestoneApi.cards('acc-1');
  await visitStampMilestoneApi.card('acc-1', 'card-1');
  await visitStampMilestoneApi.showReward('acc-1', 'card-1', 'r-1', 'req-1');
  await visitStampMilestoneApi.useReward('acc-1', 'red-1', '1234');
  const calls = fetcher.mock.calls as unknown as [URL, RequestInit][];
  expect(calls).toHaveLength(4);
  for (const [, init] of calls) expect(headerOf(init)).toBe('milestone-v1');
});
