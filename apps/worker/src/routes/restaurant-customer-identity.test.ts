import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../worker-env.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';

vi.mock('@line-crm/db', async (o) => ({
  ...(await o<Record<string, unknown>>()),
  isAccountFeatureEnabled: vi.fn(async () => true),
}));
import { identity, resetVerifiedTokensForTest } from './restaurant-customer-identity.js';

let db: SqliteD1;
let verify: ReturnType<typeof vi.fn>;

function app() {
  const a = new Hono<Env>();
  a.use('*', async (c, next) => {
    c.env = { DB: db.db, DEPLOY_ENV: 'test' } as Env['Bindings'];
    await next();
  });
  a.get('/who', async (c) => {
    const self = await identity(c);
    return self instanceof Response ? self : c.json({ friendId: self.friendId });
  });
  return a;
}
const who = (token: string) => app().request('/who?liffId=liff1', { headers: { Authorization: `Bearer ${token}` } });

describe('お店の予約画面の本人確認', () => {
  beforeEach(() => {
    resetVerifiedTokensForTest();
    db = createTestD1();
    db.raw.exec(`
      INSERT INTO tenants(id,name) VALUES('t1','1');
      INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,login_channel_id,liff_id,tenant_id) VALUES('a1','1','1','','','login1','liff1','t1');
      INSERT INTO friends(id,line_user_id,line_account_id,display_name,is_following) VALUES('f1','Uone','a1','本人',1);`);
    verify = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const b = new URLSearchParams(String(init?.body));
      return Response.json({ sub: 'U' + b.get('id_token'), aud: b.get('client_id'), exp: Date.now() / 1000 + 3600 });
    });
    vi.stubGlobal('fetch', verify);
  });
  afterEach(() => { vi.unstubAllGlobals(); db.raw.close(); });

  it('確かめ済みの同じトークンは、続けて読んでも LINE へ何度も問い合わせない', async () => {
    expect((await who('one')).status).toBe(200);
    expect((await who('one')).status).toBe(200);
    expect((await who('one')).status).toBe(200);
    expect(verify).toHaveBeenCalledTimes(1);
  });

  it('LINE が断ったトークンは覚えず、毎回問い合わせて断る', async () => {
    verify.mockResolvedValue(new Response('{}', { status: 400 }));
    expect((await who('bad')).status).toBe(401);
    expect((await who('bad')).status).toBe(401);
    expect(verify).toHaveBeenCalledTimes(2);
  });

  it('期限が切れたら覚えたものは使わず、もう一度問い合わせる', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-18T03:00:00Z'), toFake: ['Date'] });
    try {
      expect((await who('one')).status).toBe(200);
      vi.setSystemTime(Date.parse('2026-12-18T03:11:00Z'));
      expect((await who('one')).status).toBe(200);
      expect(verify).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('友だちをやめた人は、確かめ済みのトークンでも断る', async () => {
    expect((await who('one')).status).toBe(200);
    db.raw.exec(`UPDATE friends SET is_following=0 WHERE id='f1'`);
    expect((await who('one')).status).toBe(403);
  });
});
