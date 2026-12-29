import { describe, expect, it, vi } from 'vitest';
import { stripeApi } from './stripe-api.js';

const env = { STRIPE_SECRET_KEY: 'sk_test_x' };
const sent = async (call: (fetchImpl: typeof fetch) => Promise<unknown>) => {
  const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => Response.json({ id: 'sub_1' }));
  await call(fetchImpl as typeof fetch);
  const init = fetchImpl.mock.calls[0]![1]!;
  return { url: String(fetchImpl.mock.calls[0]![0]), body: Object.fromEntries(new URLSearchParams(String(init.body))), headers: new Headers(init.headers) };
};

describe('請求を止める・戻す時に、決済サービスへ送る中身', () => {
  it('止める時は、請求日の請求を取り消す形にし、戻す時は印だけを外す', async () => {
    expect((await sent((f) => stripeApi.setMusuboCollectionPaused(env, 'sub_1', true, f))).body).toEqual({ 'pause_collection[behavior]': 'void' });
    expect((await sent((f) => stripeApi.setMusuboCollectionPaused(env, 'sub_1', false, f))).body).toEqual({ pause_collection: '' });
  });

  it('始め直す時は、印を外すのと同時に、今日から日割りなしの新しい期間にする', async () => {
    const request = await sent((f) => stripeApi.restartMusuboCollection(env, 'sub_1', 'key-1', f));
    expect(request.url).toContain('/v1/subscriptions/sub_1');
    expect(request.body).toEqual({ pause_collection: '', billing_cycle_anchor: 'now', proration_behavior: 'none', payment_behavior: 'allow_incomplete' });
    expect(request.headers.get('idempotency-key')).toBe('key-1');
  });
});
