import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { verifyLineIdToken } from './line-id-token-verify.js';

describe('LINE の ID トークンの確認', () => {
  let verify: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    verify = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const b = new URLSearchParams(String(init?.body));
      return Response.json({ sub: 'U' + b.get('id_token'), aud: b.get('client_id'), exp: Date.now() / 1000 + 3600, name: '本人' });
    });
    vi.stubGlobal('fetch', verify);
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('確かめ済みの同じトークンとチャネルは、LINE へ1回だけ問い合わせる', async () => {
    expect(await verifyLineIdToken('one', 'ch1')).toMatchObject({ sub: 'Uone', aud: 'ch1', name: '本人' });
    expect(await verifyLineIdToken('one', 'ch1')).toMatchObject({ sub: 'Uone' });
    expect(verify).toHaveBeenCalledTimes(1);
  });

  it('チャネルが違えば別に問い合わせる', async () => {
    await verifyLineIdToken('one', 'ch1');
    await verifyLineIdToken('one', 'ch2');
    expect(verify).toHaveBeenCalledTimes(2);
  });

  it('断られた・通信に失敗した・aud が違う・期限切れのトークンは null で、覚えない', async () => {
    verify.mockResolvedValueOnce(new Response('{}', { status: 400 }));
    expect(await verifyLineIdToken('bad', 'ch1')).toBeNull();
    verify.mockRejectedValueOnce(new Error('network'));
    expect(await verifyLineIdToken('bad', 'ch1')).toBeNull();
    verify.mockResolvedValueOnce(Response.json({ sub: 'Ubad', aud: 'other', exp: Date.now() / 1000 + 60 }));
    expect(await verifyLineIdToken('bad', 'ch1')).toBeNull();
    verify.mockResolvedValueOnce(Response.json({ sub: 'Ubad', aud: 'ch1', exp: 1 }));
    expect(await verifyLineIdToken('bad', 'ch1')).toBeNull();
    expect(await verifyLineIdToken('bad', 'ch1')).toMatchObject({ sub: 'Ubad' });
    expect(verify).toHaveBeenCalledTimes(5);
  });

  it('覚えるのは最長10分。過ぎたらもう一度問い合わせる', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-18T03:00:00Z'), toFake: ['Date'] });
    await verifyLineIdToken('one', 'ch1');
    vi.setSystemTime(Date.parse('2026-12-18T03:09:00Z'));
    await verifyLineIdToken('one', 'ch1');
    expect(verify).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.parse('2026-12-18T03:11:00Z'));
    await verifyLineIdToken('one', 'ch1');
    expect(verify).toHaveBeenCalledTimes(2);
  });

  it('トークンが空・チャネルが空なら問い合わせない', async () => {
    expect(await verifyLineIdToken('', 'ch1')).toBeNull();
    expect(await verifyLineIdToken('one', '')).toBeNull();
    expect(verify).not.toHaveBeenCalled();
  });
});
