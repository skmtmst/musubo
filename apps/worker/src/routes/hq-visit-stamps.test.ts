import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import type { VisitStampSettings } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { grantStamps, offerStampReward, reverseStampEntry, saveStampCard, setStampPin, stampWallet, useStampReward } from '../services/visit-stamps.js';
import { groupVisitStamps } from './hq-visit-stamps.js';
import { visitStamps } from './visit-stamps.js';

const settings: VisitStampSettings = { mode: 'visit', amountUnit: 1000, maxPerVisit: 10, firstVisitBonus: 0, expiryMonths: null, timezone: 'Asia/Tokyo', slotCount: 10, multipliers: [], rankMultipliers: [], stampInterval: { mode: 'none' }, rewards: [{ id: 'goal', name: 'ゴール', stamps: 5 }, { id: 'cafe-only', name: 'カフェの特典', stamps: 2, accountIds: ['cafe'] }] };
const policy = { minAmountUnit: 500, maxAmountUnit: 2000, allowVisitMode: true, allowStoreRewards: true, maxStampsPerVisit: 10 };
const card = (over = {}) => ({ name: 'グループ', settings, policy, active: true, expectedVersion: 0, stores: [{ accountId: 'main', transferMode: 'move' }, { accountId: 'cafe', transferMode: 'move' }], ...over });
let f: SqliteD1, published = true;
type Json = { data: any; error?: string };
async function call(staff: Partial<AuthenticatedStaff> & { accountScope?: 'accounts' }, path: string, method = 'GET', body?: unknown) {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => { c.set('staff', { name: 'x', role: 'admin', tenantId: 'a', readOnly: false, ...staff } as AuthenticatedStaff); return next(); });
  app.route('/', visitStamps); app.route('/', groupVisitStamps);
  const response = await app.request(`https://localhost${path}`, { method, headers: { 'Content-Type': 'application/json', 'X-Visit-Stamp-Contract': 'milestone-v1' }, ...(body ? { body: JSON.stringify(body) } : {}) }, { DB: f.db, VISIT_STAMP_MILESTONE_ENABLED: published ? 'true' : undefined } as Env['Bindings']);
  return { status: response.status, body: await response.json() as Json };
}
const hq = { id: 'hq' }, HQ = '/api/hq/visit-stamps/cards';

beforeEach(() => {
  published = true;
  f = createTestD1({ foreignKeys: true });
  f.raw.exec(`INSERT INTO tenants(id,name) VALUES('a','A'),('b','B');
    INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('main','c1','本館','','','a'),('cafe','c2','カフェ','','','a'),('foreign','c3','よそ','','','b');
    INSERT INTO staff_members(id,name,role,api_key,tenant_id,account_scope,access_level,role_bundle) VALUES
      ('hq','統括','admin','k1','a','all','full',NULL),('hq-b','別の統括','admin','k2','b','all','full',NULL),('store','店の管理者','admin','k3','a','accounts','full',NULL),
      ('store-staff','店の担当者','staff','k4','a','accounts','full',NULL),('operator','統括の担当者','staff','k5','a','all','full','hq_operator');
    INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at) VALUES('store','cafe','2026-12-25'),('store-staff','cafe','2026-12-25');
    INSERT INTO friends(id,line_user_id,line_account_id) VALUES('m','U-1','main'),('c','U-2','cafe');`);
});
afterEach(() => f.raw.close());

describe('統括の口', () => {
  it('統括のオーナー・管理者だけが作り、店の管理者・統括の担当者・別の統括からは触れない', async () => {
    const made = await call(hq, HQ, 'POST', card());
    expect(made.status).toBe(201);
    expect(made.body.data.stores.map((store: { accountId: string }) => store.accountId)).toEqual(['cafe', 'main']);
    for (const staff of [{ id: 'store', accountScope: 'accounts' as const }, { id: 'operator', role: 'staff' as const }]) {
      expect((await call(staff, HQ)).status).toBe(403);
      expect((await call(staff, HQ, 'POST', card())).status).toBe(403);
    }
    const other = { id: 'hq-b', tenantId: 'b' };
    expect((await call(other, HQ)).body.data).toEqual([]);
    expect((await call(other, `${HQ}/${made.body.data.id}`)).status).toBe(404);
    expect((await call(other, `${HQ}/${made.body.data.id}`, 'PUT', card({ expectedVersion: 1, stores: [], settings: { ...settings, rewards: [settings.rewards[0]] } }))).status).toBe(404);
  });
  it('別の統括の店は選べず、閲覧だけの人は保存できない', async () => {
    expect((await call(hq, HQ, 'POST', card({ stores: [{ accountId: 'foreign', transferMode: 'move' }] }))).status).toBe(403);
    expect((await call({ ...hq, readOnly: true }, HQ, 'POST', card())).status).toBe(403);
    expect((await call(hq, HQ, 'POST', card({ stores: null }))).status).toBe(400);
    expect(f.raw.prepare('SELECT COUNT(*) AS n FROM visit_stamp_cards').get()).toEqual({ n: 0 });
  });
  it('止めて再開でき、古い版の保存は止める', async () => {
    const { id } = (await call(hq, HQ, 'POST', card())).body.data;
    expect((await call(hq, `${HQ}/${id}`, 'PUT', card({ active: false, expectedVersion: 1 }))).body.data).toMatchObject({ active: false, version: 2 });
    expect((await call(hq, `${HQ}/${id}`, 'PUT', card({ expectedVersion: 1 }))).status).toBe(409);
  });
});

it('新しい決まりを公開していない環境では、共通カードを作れない', async () => {
  published = false;
  expect((await call(hq, HQ, 'POST', card())).status).toBe(409);
  expect(f.raw.prepare('SELECT COUNT(*) AS n FROM visit_stamp_cards').get()).toEqual({ n: 0 });
});
it('使っている店を保管しても、統括から止めることも外すこともできる', async () => {
  const { id } = (await call(hq, HQ, 'POST', card())).body.data;
  f.raw.exec("UPDATE line_accounts SET archived_at='2026-12-27' WHERE id='cafe'");
  expect((await call(hq, '/api/hq/visit-stamps/stores')).body.data.find((store: { accountId: string }) => store.accountId === 'cafe')).toMatchObject({ state: 'group', archivedName: 'カフェ' });
  expect((await call(hq, `${HQ}/${id}`, 'PUT', card({ active: false, expectedVersion: 1 }))).body.data).toMatchObject({ active: false, version: 2 });
  const alone = card({ expectedVersion: 2, settings: { ...settings, rewards: [settings.rewards[0]] }, stores: [{ accountId: 'main', transferMode: 'move' }] });
  expect((await call(hq, `${HQ}/${id}`, 'PUT', alone)).status).toBe(200);
  expect((await call(hq, `${HQ}/${id}`, 'PUT', { ...alone, expectedVersion: 3, stores: card().stores })).status).toBe(403);
});

describe('店の口', () => {
  const store = { id: 'store', accountScope: 'accounts' as const }, STORE = '/api/visit-stamps/group-card';
  it('自分の店の決まりだけを見て変えられ、ほかの店の名前・決まり・特典は届かない', async () => {
    const made = (await call(hq, HQ, 'POST', card({ settings: { ...settings, rewards: [...settings.rewards, { id: 'main-only', name: '本館の特典', stamps: 3, accountIds: ['main'] }] } }))).body.data;
    const seen = await call(store, `${STORE}?accountId=cafe`);
    expect(seen.body.data).toMatchObject({ id: made.id, policy, store: { accountId: 'cafe', version: 1 } });
    expect(JSON.stringify(seen.body)).not.toMatch(/main|本館/);
    expect((await call(store, '/api/visit-stamps/cards')).body.data.map((row: { accountIds: string[] }) => row.accountIds)).toEqual([['cafe']]);
    const rules = { ...seen.body.data.store.rules, mode: 'amount', amountUnit: 500 };
    expect((await call(store, STORE, 'PUT', { accountId: 'cafe', rules, expectedVersion: 1 })).body.data).toMatchObject({ version: 2, rules: { amountUnit: 500 } });
    expect((await call(store, STORE, 'PUT', { accountId: 'cafe', rules: { ...rules, amountUnit: 100 }, expectedVersion: 2 })).status).toBe(422);
    expect((await call(store, STORE, 'PUT', { accountId: 'main', rules, expectedVersion: 1 })).status).toBe(403);
    expect((await call(store, `${STORE}?accountId=main`)).status).toBe(403);
    expect((await call({ id: 'store-staff', role: 'staff', accountScope: 'accounts' }, STORE, 'PUT', { accountId: 'cafe', rules, expectedVersion: 2 })).status).toBe(403);
  });
  it('共通カードを使っていない店は null', async () => {
    expect((await call(store, `${STORE}?accountId=cafe`)).body).toEqual({ success: true, data: null });
  });
  it('店の画面の口から共通カードを変えたり、店だけのカードを足したりできない', async () => {
    const { id } = (await call(hq, HQ, 'POST', card())).body.data;
    const own = { name: '店', settings: { ...settings, rewards: [settings.rewards[0]] }, active: true, accountIds: ['cafe', 'main'], expectedVersion: 1 };
    expect((await call(hq, `/api/visit-stamps/cards/${id}`, 'PUT', own)).status).toBe(403);
    expect((await call(store, '/api/visit-stamps/cards', 'POST', { ...own, accountIds: ['cafe'], expectedVersion: 0 })).status).toBe(409);
    expect((await call(hq, `${HQ}/${id}`)).body.data.version).toBe(1);
  });
});

it('店ごとの月の数は、移した数・紙・取り消しを入れず、日本時間の月で分ける', async () => {
  const before = (await saveStampCard(f.db, 'a', { name: '前', active: true, settings: { ...settings, rewards: [settings.rewards[0]] }, accountIds: ['main'], expectedVersion: 0, rewardRule: 'milestone' })).id;
  let n = 0;
  const push = (cardId: string, friendId: string, accountId: string, count: number, kind: 'manual' | 'paper' = 'manual') => grantStamps(f.db, { cardId, friendId, accountId, count, reason: 'x', actorId: 'hq', requestId: `r${++n}`, kind });
  await push(before, 'm', 'main', 4);
  const { id } = (await call(hq, HQ, 'POST', card())).body.data;
  await push(id, 'm', 'main', 3); await push(id, 'c', 'cafe', 2); await push(id, 'c', 'cafe', 1, 'paper');
  await push(id, 'm', 'main', 1);
  await reverseStampEntry(f.db, (f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key LIKE '%r5%'").get() as { id: string }).id, 'a', 'hq', '間違い');
  await setStampPin(f.db, 'cafe', 'hq', '1234');
  const offer = await offerStampReward(f.db, id, 'c', 'cafe', 'cafe-only', 'o1', (await stampWallet(f.db, id, 'c', 'cafe')).issuedCardId);
  await useStampReward(f.db, offer.id, 'c', 'cafe', 'hq', '1234');
  f.raw.exec("UPDATE visit_stamp_entries SET occurred_at='2026-12-31T15:00:00.000Z' WHERE kind='manual'");
  f.raw.exec("UPDATE visit_stamp_redemptions SET used_at='2026-12-31 14:59:59'");
  expect((await call(hq, `${HQ}/${id}/stats?month=2027-01`)).body.data).toEqual([{ accountId: 'cafe', given: 2, used: 0 }, { accountId: 'main', given: 3, used: 0 }]);
  expect((await call(hq, `${HQ}/${id}/stats?month=2026-12`)).body.data).toEqual([{ accountId: 'cafe', given: 0, used: 1 }, { accountId: 'main', given: 0, used: 0 }]);
  expect((await call(hq, `${HQ}/${id}/stats?month=2026-13`)).status).toBe(400);
});
