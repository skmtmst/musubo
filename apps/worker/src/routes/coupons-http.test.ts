import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { liffCouponRoutes } from './liff-coupons.js';
import { couponRoutes } from './coupons.js';
import { legacyCouponTapReply } from '../services/coupon-legacy-tap.js';
import { listFriendCoupons } from '../services/coupon-wallet.js';
import { availableEntryCoupon } from '../services/entry-route-coupon.js';

let caller: { lineUserId: string; lineAccountId: string } | null = { lineUserId: 'u', lineAccountId: 'a' };
vi.mock('../services/liff-auth.js', () => ({
  verifyCallerLineIdentity: async (auth?: string) => auth === 'Bearer valid' ? caller : null,
  verifyCallerLineUserId: vi.fn(),
}));
vi.mock('../services/account-access.js', () => ({
  canAccessAllLineAccounts: async (_db: unknown, _staff: unknown, ids: Array<string | null>) => ids.every(id => id === 'a'),
  getVisibleLineAccountScope: async () => ({ allowedAccountIds: ['a'], canSeeUnassigned: false }),
}));

const C1 = '11111111-1111-4111-8111-111111111111', C2 = '22222222-2222-4222-8222-222222222222', C3 = '33333333-3333-4333-8333-333333333333';
const base = { description: '内容', title: 'お客さま向けの名前', couponType: 'discount', discount: { mode: 'percent', percent: 20 }, startsAt: '2020-01-01T00:00', endsAt: '2099-01-01T00:00', oncePerFriend: true, instructions: 'お会計で見せてください' };
let d1: SqliteD1;
let app: Hono<Env>;
let role: 'owner' | 'staff' = 'owner';
const card = (id: string) => JSON.stringify({ footer: { contents: [{ action: { type: 'uri', uri: `https://liff.line.me/liff-a/?page=coupons&couponId=${id}` } }] } });
function asset(id: string, account: string, payload: Record<string, unknown>, published = 1) {
  d1.raw.prepare(`INSERT INTO broadcast_message_assets(id,line_account_id,kind,name,payload_json,published_version,created_at,updated_at)
    VALUES(?,?,'coupon','管理の名前',?,?,'2026-10-01','2026-10-01')`).run(id, account, JSON.stringify(payload), published);
}
function deliver(id: string, friend: string, account = 'a', values: { delivery_type?: string } = {}) {
  d1.raw.prepare(`INSERT INTO messages_log(id,friend_id,direction,message_type,content,delivery_type,source,line_account_id,created_at)
    VALUES(?,?,'outgoing','flex',?,?,'broadcast',?,'2026-12-04T10:00:00.000+09:00')`).run(crypto.randomUUID(), friend, card(id), values.delivery_type ?? null, account);
}
beforeEach(() => {
  caller = { lineUserId: 'u', lineAccountId: 'a' }; role = 'owner';
  d1 = createTestD1();
  d1.raw.exec(`INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret,liff_id) VALUES('a','店','ch','token','secret','liff-a'),('b','別の店','ch2','token','secret','liff-b');
    INSERT INTO friends(id,line_user_id,line_account_id,is_following,display_name) VALUES('f','u','a',1,'山田'),('g','u2','a',1,'佐藤'),('other','u3','b',1,'別の店の人');`);
  asset(C1, 'a', base);
  asset(C2, 'a', { ...base, title: '何回でも', oncePerFriend: false, endsAt: '2099-06-01T00:00' });
  asset(C3, 'b', base);
  app = new Hono<Env>();
  app.use('*', async (c, next) => { c.set('staff', { id: 's', name: '担当', role, readOnly: false } as never); return next(); });
  app.route('/', liffCouponRoutes);
  app.route('/', couponRoutes);
});
afterEach(() => d1.raw.close());
function request(path: string, method = 'GET', body?: unknown, auth: string | null = 'Bearer valid') {
  return app.request(`https://worker.example${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: auth } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  }, { DB: d1.db } as Env['Bindings']);
}
const data = async <T>(response: Response) => (await response.json() as { data: T }).data;
type Wallet = { usable: Array<{ id: string; state: string; title: string; usedCount: number; remainingUses: number | null }>; past: Array<{ id: string; state: string }> };

describe('お客さまのクーポン（LIFF）', () => {
  it('本人確認なし・友だちでない人・ブロック中には何も渡さない', async () => {
    expect((await request('/api/liff/coupons', 'GET', undefined, null)).status).toBe(401);
    caller = { lineUserId: 'nobody', lineAccountId: 'a' };
    expect((await request('/api/liff/coupons')).status).toBe(404);
    caller = { lineUserId: 'u', lineAccountId: 'a' };
    d1.raw.exec("UPDATE friends SET is_following=0 WHERE id='f'");
    expect((await request('/api/liff/coupons')).status).toBe(404);
    expect((await request(`/api/liff/coupons/${C1}/use`, 'POST', { requestId: 'r1' })).status).toBe(404);
  });

  it('届いた人の一覧にだけ出る。試し送り・別アカウントの分は出ない。2回届いても1枚', async () => {
    deliver(C1, 'f'); deliver(C1, 'f'); deliver(C2, 'g'); deliver(C2, 'f', 'a', { delivery_type: 'test' }); deliver(C3, 'other', 'b');
    const mine = await data<Wallet>(await request('/api/liff/coupons'));
    expect(mine.usable.map(item => item.id)).toEqual([C1]);
    expect(mine.usable[0]).toMatchObject({ state: 'usable', title: 'お客さま向けの名前', usedCount: 0, remainingUses: 1 });
    expect(await data<{ usable: number }>(await request('/api/liff/coupons/count'))).toEqual({ usable: 1 });
    caller = { lineUserId: 'u2', lineAccountId: 'a' };
    expect((await data<Wallet>(await request('/api/liff/coupons'))).usable.map(item => item.id)).toEqual([C2]);
    expect(d1.raw.prepare('SELECT COUNT(*) AS n FROM coupon_receipts').get()).toEqual({ n: 3 });
  });

  it('「友だち全員」のクーポンは配らなくても出る。開く前から数え、開いたら受け取りが1枚だけ残る', async () => {
    const count = async () => (await data<{ usable: number }>(await request('/api/liff/coupons/count'))).usable;
    const receipts = () => Number((d1.raw.prepare('SELECT COUNT(*) AS n FROM coupon_receipts').get() as { n: number }).n);
    expect(await count()).toBe(0);
    d1.raw.prepare('UPDATE broadcast_message_assets SET payload_json=? WHERE id IN (?,?)').run(JSON.stringify({ ...base, openToAll: true }), C1, C3);
    expect(await count()).toBe(1);
    expect(receipts()).toBe(0);
    for (let i = 0; i < 2; i++) expect((await data<Wallet>(await request('/api/liff/coupons'))).usable.map(item => item.id)).toEqual([C1]);
    expect(d1.raw.prepare('SELECT friend_id, source FROM coupon_receipts').all()).toEqual([{ friend_id: 'f', source: 'open' }]);
    expect(await count()).toBe(1);
    // あとから配信で届いても増えず、1人1回の決まりも変わらない。
    deliver(C1, 'f');
    expect((await request(`/api/liff/coupons/${C1}/use`, 'POST', { requestId: 'r1' })).status).toBe(200);
    expect((await request(`/api/liff/coupons/${C1}/use`, 'POST', { requestId: 'r2' })).status).toBe(409);
    expect([await count(), receipts()]).toEqual([0, 1]);
  });

  it('「友だち全員」でも、下書き・止めた・期限切れは出さず、これからの分は数えない。「配った人だけ」に戻しても開いた人の分は残る', async () => {
    const open = { ...base, openToAll: true };
    const draft = '77777777-7777-4777-8777-777777777777', ended = '88888888-8888-4888-8888-888888888888', later = '99999999-9999-4999-8999-999999999999';
    asset(draft, 'a', open, 0); asset(ended, 'a', { ...open, endsAt: '2020-02-01T00:00' }); asset(later, 'a', { ...open, startsAt: '2098-01-01T00:00' });
    d1.raw.prepare('UPDATE broadcast_message_assets SET payload_json=? WHERE id=?').run(JSON.stringify(open), C1);
    expect((await request(`/api/coupons/${C1}/stop`, 'POST')).status).toBe(200);
    expect(await data<{ usable: number }>(await request('/api/liff/coupons/count'))).toEqual({ usable: 0 });
    expect((await data<Wallet>(await request('/api/liff/coupons'))).usable.map(item => [item.id, item.state])).toEqual([[later, 'upcoming']]);
    expect((await request(`/api/coupons/${C1}/resume`, 'POST')).status).toBe(200);
    expect((await data<Wallet>(await request('/api/liff/coupons'))).usable.map(item => item.id)).toEqual([C1, later]);
    d1.raw.prepare('UPDATE broadcast_message_assets SET payload_json=? WHERE id=?').run(JSON.stringify({ ...base, openToAll: false }), C1);
    expect((await data<Wallet>(await request('/api/liff/coupons'))).usable.map(item => item.id)).toEqual([C1, later]);
    caller = { lineUserId: 'u2', lineAccountId: 'a' };
    expect((await data<Wallet>(await request('/api/liff/coupons'))).usable.map(item => item.id)).toEqual([later]);
  });

  it('期限の近い順。まだ始まっていないクーポンは後ろ。期限切れは過去へ', async () => {
    const soon = '44444444-4444-4444-8444-444444444444', later = '55555555-5555-4555-8555-555555555555', old = '66666666-6666-4666-8666-666666666666';
    asset(soon, 'a', { ...base, title: 'もうすぐ', endsAt: '2026-12-06T00:00' });
    asset(later, 'a', { ...base, title: 'これから', startsAt: '2026-12-10T00:00', endsAt: '2026-12-11T00:00' });
    asset(old, 'a', { ...base, title: '終わり', endsAt: '2026-12-01T00:00' });
    for (const id of [C1, C2, soon, later]) deliver(id, 'f');
    d1.raw.prepare(`INSERT INTO coupon_receipts(id,line_account_id,asset_id,friend_id,source,asset_name,payload_snapshot,created_at,received_at)
      VALUES('old-r','a',?,'f','broadcast','終わり',?,'2026-11-01','2026-11-01')`).run(old, JSON.stringify({ ...base, title: '終わり', endsAt: '2026-12-01T00:00' }));
    const wallet = await listFriendCoupons(d1.db, { id: 'f', line_account_id: 'a' }, 'a', new Date('2026-12-04T12:00:00+09:00'));
    expect(wallet.usable.map(item => [item.title, item.state])).toEqual([
      ['もうすぐ', 'usable'], ['お客さま向けの名前', 'usable'], ['何回でも', 'usable'], ['これから', 'upcoming'],
    ]);
    expect(wallet.usable[0].daysLeft).toBe(1);
    expect(wallet.usable[3]).toMatchObject({ daysLeft: 6, startShort: '12/10', periodShort: '12/11 0:00 まで' });
    const lastDay = await listFriendCoupons(d1.db, { id: 'f', line_account_id: 'a' }, 'a', new Date('2026-12-05T23:00:00+09:00'));
    expect(lastDay.usable[0]).toMatchObject({ title: 'もうすぐ', daysLeft: 0 });
    expect(wallet.past.map(item => [item.title, item.state])).toEqual([['終わり', 'expired']]);
  });

  it('確認のあとだけ使用を記録し、二重押しは1回。上限に達したら使用済みへ移る', async () => {
    deliver(C1, 'f');
    expect((await request(`/api/liff/coupons/${C1}/use`, 'POST', {})).status).toBe(400);
    expect(d1.raw.prepare('SELECT COUNT(*) AS n FROM coupon_redemptions').get()).toEqual({ n: 0 });
    const [first, second] = await Promise.all([request(`/api/liff/coupons/${C1}/use`, 'POST', { requestId: 'r1' }), request(`/api/liff/coupons/${C1}/use`, 'POST', { requestId: 'r1' })]);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(d1.raw.prepare('SELECT COUNT(*) AS n, MAX(coupon_receipt_id) IS NOT NULL AS linked FROM coupon_redemptions').get()).toEqual({ n: 1, linked: 1 });
    const again = await request(`/api/liff/coupons/${C1}/use`, 'POST', { requestId: 'r2' });
    expect(again.status).toBe(409);
    expect((await again.json() as { error: string }).error).toBe('このクーポンは使える回数に達しています');
    const wallet = await data<Wallet>(await request('/api/liff/coupons'));
    expect(wallet.usable).toEqual([]);
    expect(wallet.past.map(item => [item.id, item.state])).toEqual([[C1, 'used']]);
  });

  it('何回でも使えるクーポンは使っても「使える」に残る', async () => {
    deliver(C2, 'f');
    for (const requestId of ['a1', 'a2']) expect((await request(`/api/liff/coupons/${C2}/use`, 'POST', { requestId })).status).toBe(200);
    expect((await data<Wallet>(await request('/api/liff/coupons'))).usable[0]).toMatchObject({ id: C2, usedCount: 2, remainingUses: null });
  });

  it('受け取り済みの人は、あとから変えた内容ではなく受け取った時点の内容で使う', async () => {
    deliver(C1, 'f');
    d1.raw.prepare('UPDATE broadcast_message_assets SET payload_json=?, published_version=2 WHERE id=?').run(JSON.stringify({ ...base, title: '変えたあと', endsAt: '2021-01-01T00:00' }), C1);
    expect((await data<{ title: string }>(await request(`/api/liff/coupons/${C1}`))).title).toBe('お客さま向けの名前');
    expect((await request(`/api/liff/coupons/${C1}/use`, 'POST', { requestId: 'r1' })).status).toBe(200);
  });

  it('止めたクーポンは受け取り済みなら使える。新しく開いた人は受け取れない。削除したら誰も使えない', async () => {
    deliver(C1, 'f');
    expect((await request(`/api/coupons/${C1}/stop`, 'POST')).status).toBe(200);
    expect((await request(`/api/liff/coupons/${C1}`)).status).toBe(200);
    caller = { lineUserId: 'u2', lineAccountId: 'a' };
    expect((await request(`/api/liff/coupons/${C1}`)).status).toBe(404);
    expect(await availableEntryCoupon(d1.db, C1, 'a')).toBeNull();
    expect((await request(`/api/coupons/${C1}/resume`, 'POST')).status).toBe(200);
    expect((await availableEntryCoupon(d1.db, C1, 'a'))?.id).toBe(C1);
    expect((await request(`/api/liff/coupons/${C1}`)).status).toBe(200);
    d1.raw.prepare('DELETE FROM broadcast_message_assets WHERE id=?').run(C1);
    caller = { lineUserId: 'u', lineAccountId: 'a' };
    expect((await request(`/api/liff/coupons/${C1}`)).status).toBe(404);
    expect((await data<Wallet>(await request('/api/liff/coupons'))).usable).toEqual([]);
    expect((await request(`/api/liff/coupons/${C1}/use`, 'POST', { requestId: 'r9' })).status).toBe(409);
    expect(d1.raw.prepare('SELECT COUNT(*) AS n FROM coupon_receipts WHERE asset_id=?').get(C1)).toEqual({ n: 2 });
  });

  it('別のアカウント・下書き・期限切れのクーポンはカードから開いても受け取れない', async () => {
    asset('77777777-7777-4777-8777-777777777777', 'a', base, 0);
    asset('88888888-8888-4888-8888-888888888888', 'a', { ...base, endsAt: '2021-01-01T00:00' });
    for (const id of [C3, '77777777-7777-4777-8777-777777777777', '88888888-8888-4888-8888-888888888888', 'x y']) expect((await request(`/api/liff/coupons/${encodeURIComponent(id)}`)).status).toBe(404);
    expect(d1.raw.prepare('SELECT COUNT(*) AS n FROM coupon_receipts').get()).toEqual({ n: 0 });
  });

  it('以前のカードの「使う」は使用済みにせず、受け取りを残して詳細への案内を返す', async () => {
    const reply = await legacyCouponTapReply(d1.db, { id: 'f', line_account_id: 'a' }, 'a', C1) as unknown as { type: string; template: { text: string; actions: Array<{ uri: string }> } };
    expect(reply.type).toBe('template');
    expect(reply.template.text).toBe('クーポンの画面を開いて、お店の方の前で使用済みにしてください');
    expect(reply.template.actions[0].uri).toBe(`https://liff.line.me/liff-a/?page=coupons&couponId=${C1}`);
    expect(d1.raw.prepare('SELECT COUNT(*) AS n FROM coupon_redemptions').get()).toEqual({ n: 0 });
    expect(d1.raw.prepare('SELECT source FROM coupon_receipts').all()).toEqual([{ source: 'card' }]);
    expect(await legacyCouponTapReply(d1.db, { id: 'f', line_account_id: 'a' }, 'a', C3)).toEqual({ type: 'text', text: 'このクーポンは使えません' });
  });
});

describe('クーポンの数・履歴・取り消し（管理）', () => {
  it('配った数は受け取りの人数、使われた数は取り消しを除く。取り消すとお客さまの一覧で使えるに戻る', async () => {
    deliver(C1, 'f'); deliver(C1, 'g');
    expect((await request(`/api/liff/coupons/${C1}/use`, 'POST', { requestId: 'r1' })).status).toBe(200);
    type Stats = Record<string, { receivedCount: number | null; usedCount: number; stoppedAt: string | null }>;
    expect((await data<Stats>(await request(`/api/coupons/stats?ids=${C1},${C2},${C3},bad id`)))).toEqual({
      [C1]: { receivedCount: 2, usedCount: 1, stoppedAt: null }, [C2]: { receivedCount: 0, usedCount: 0, stoppedAt: null },
    });
    const history = await data<{ items: Array<{ id: string; friendName: string; revokedAt: string | null }>; nextOffset: number | null }>(await request(`/api/coupons/${C1}/redemptions`));
    expect(history.items).toMatchObject([{ friendName: '山田', revokedAt: null }]);
    expect(history.nextOffset).toBeNull();
    role = 'staff';
    expect((await request(`/api/coupons/${C1}/redemptions/${history.items[0].id}/revoke`, 'POST')).status).toBe(403);
    role = 'owner';
    expect((await request(`/api/coupons/${C2}/redemptions/${history.items[0].id}/revoke`, 'POST')).status).toBe(404);
    expect(await data<{ expired: boolean }>(await request(`/api/coupons/${C1}/redemptions/${history.items[0].id}/revoke`, 'POST'))).toMatchObject({ expired: false });
    expect((await data<Stats>(await request(`/api/coupons/stats?ids=${C1}`)))[C1]).toMatchObject({ receivedCount: 2, usedCount: 0 });
    expect(d1.raw.prepare('SELECT COUNT(*) AS n, MAX(revoked_by) AS by FROM coupon_redemptions').get()).toEqual({ n: 1, by: 's' });
    expect((await data<Wallet>(await request('/api/liff/coupons'))).usable.map(item => item.id)).toEqual([C1]);
    expect((await request(`/api/liff/coupons/${C1}/use`, 'POST', { requestId: 'r2' })).status).toBe(200);
  });

  it('見えないアカウントのクーポンは履歴も停止もできない。下書きは止められない', async () => {
    expect((await request(`/api/coupons/${C3}/redemptions`)).status).toBe(404);
    expect((await request(`/api/coupons/${C3}/stop`, 'POST')).status).toBe(404);
    asset('99999999-9999-4999-8999-999999999999', 'a', base, 0);
    expect((await request('/api/coupons/99999999-9999-4999-8999-999999999999/stop', 'POST')).status).toBe(409);
    role = 'staff';
    expect((await request(`/api/coupons/${C1}/stop`, 'POST')).status).toBe(403);
  });
});
