import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { VisitStampCardInput, VisitStampSettings } from '@line-crm/shared';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';
import { saveGroupCard } from '../services/visit-stamp-group.js';
import { prepareGroupStamp } from '../services/visit-stamp-group-transfer.js';
import { grantStamps, saveStampCard, stampWallet } from '../services/visit-stamps.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import { groupVisitStamps } from './hq-visit-stamps.js';
import { visitStamps } from './visit-stamps.js';

/*
 * 友だちの詳細の「来店スタンプ」は、見るだけの画面。そこで呼ぶ口が、財布・カード・本人の結び付けを1行も書かないことを守る。
 * 共通カードを使う店の wallet は開いた時に数を移して書き込むので、友だちの詳細は issues だけを使う。
 */
const settings: VisitStampSettings = { mode: 'visit', amountUnit: 1000, maxPerVisit: 10, firstVisitBonus: 0, expiryBasis: 'none', expiryMonths: null, timezone: 'Asia/Tokyo', slotCount: 10,
  multipliers: [], rankMultipliers: [], stampInterval: { mode: 'none' }, rewards: [{ id: 'five', name: '5個の特典', stamps: 5 }, { id: 'goal', name: 'ゴール', stamps: 10 }] };
let f: SqliteD1, n = 0;

async function get(path: string) {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => { c.set('staff', { id: 'hq', name: 'x', role: 'admin', tenantId: 'a', readOnly: false } as AuthenticatedStaff); return next(); });
  app.route('/', visitStamps); app.route('/', groupVisitStamps);
  const response = await app.request(`https://localhost/api/visit-stamps${path}`, { headers: { 'X-Visit-Stamp-Contract': 'milestone-v1' } }, { DB: f.db, VISIT_STAMP_MILESTONE_ENABLED: 'true' } as unknown as Env['Bindings']);
  return { status: response.status, body: await response.json() as { data: any } };
}
/** 来店スタンプの全部の表の中身。 */
function everything(): string {
  const tables = f.raw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'visit_stamp%' ORDER BY name").all() as Array<{ name: string }>;
  return JSON.stringify(tables.map(({ name }) => [name, f.raw.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all()]));
}
async function unchanged<T>(read: () => Promise<T>): Promise<T> {
  const before = everything(), result = await read();
  expect(everything()).toBe(before);
  return result;
}
const storeCard = async (over: Partial<VisitStampCardInput> = {}) =>
  (await saveStampCard(f.db, 'a', { name: '本館のカード', active: true, accountIds: ['main'], expectedVersion: 0, settings, rewardRule: 'milestone', ...over } as VisitStampCardInput)).id;
const group = (accounts: string[]) => saveGroupCard(f.db, 'a', { name: 'グループ', settings, active: true, expectedVersion: 0,
  policy: { minAmountUnit: 500, maxAmountUnit: 2000, allowVisitMode: true, allowStoreRewards: true, maxStampsPerVisit: 10 }, stores: accounts.map(accountId => ({ accountId, transferMode: 'move' as const })) });
const push = (cardId: string, friendId: string, accountId: string, count: number) =>
  grantStamps(f.db, { cardId, friendId, accountId, count, reason: '店員の押印', actorId: 'hq', requestId: `r${++n}`, kind: 'manual' });
const who = (friendId: string, accountId = 'main') => `accountId=${accountId}&friendId=${friendId}`;

beforeEach(() => {
  f = createTestD1({ foreignKeys: true });
  f.raw.exec(`INSERT INTO tenants(id,name) VALUES('a','A');
    INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('main','c1','本館','','','a'),('cafe','c2','カフェ','','','a');
    INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('hq','統括','admin','k1','a');
    INSERT INTO friends(id,line_user_id,line_account_id) VALUES('m1','musubo-scope:m1:U1','main'),('m2','musubo-scope:m2:U2','main'),('c1','musubo-scope:c1:U1','cafe');`);
});
afterEach(() => f.raw.close());

describe('店だけのカード', () => {
  it.each(['milestone', 'balance'] as const)('%s：まだ持っていない人を見ても、財布も受け取りボーナスも作らない', async (rewardRule) => {
    const id = await storeCard({ rewardRule, settings: { ...settings, receiptBonus: 2 } });
    await unchanged(async () => {
      expect((await get('/cards?accountId=main')).body.data).toHaveLength(1);
      expect((await get('/group-card?accountId=main')).body.data).toBeNull();
      expect((await get(`/cards/${id}/current?${who('m1')}`)).body.data).toMatchObject({ balance: 0, hasWallet: false });
      expect((await get(`/cards/${id}/wallet?${who('m1')}`)).body.data.wallet).toMatchObject({ balance: 0, earnedTotal: 0 });
      expect((await get(`/entries?${who('m1')}&page=1&pageSize=10`)).body.data).toMatchObject({ total: 0, items: [] });
    });
  });

  it.each(['milestone', 'balance'] as const)('%s：期限が切れた人を見ても、失効の記録を書かない', async (rewardRule) => {
    const id = await storeCard({ rewardRule });
    await push(id, 'm1', 'main', 3);
    f.raw.exec("UPDATE visit_stamp_wallets SET expires_at='2020-01-01T00:00:00.000Z'; UPDATE visit_stamp_issued_cards SET expires_at='2020-01-01T00:00:00.000Z'");
    await unchanged(async () => {
      await get(`/cards/${id}/current?${who('m1')}`);
      expect((await get(`/cards/${id}/wallet?${who('m1')}`)).body.data.wallet).toMatchObject({ balance: 3, expiresAt: '2020-01-01T00:00:00.000Z' });
    });
  });

  it('同じ人として統合した友だちからも、同じ数と記録が見える', async () => {
    f.raw.exec("INSERT INTO users(id) VALUES('u'); UPDATE friends SET user_id='u' WHERE id IN('m1','m2')");
    const id = await storeCard();
    await push(id, 'm1', 'main', 3);
    await unchanged(async () => {
      const current = (await get(`/cards/${id}/current?${who('m2')}`)).body.data;
      expect(current).toMatchObject({ balance: 3, hasWallet: true });
      expect((await get(`/cards/${current.cardId}/wallet?${who('m2')}`)).body.data.wallet).toMatchObject({ progress: 3 });
      expect((await get(`/entries?${who('m2')}&page=1&pageSize=10`)).body.data.total).toBe(1);
    });
  });
});

describe('共通カードを使う店', () => {
  it('まだ移していない人を issues で見ても何も書かず、持っていないと答える。wallet は移して書き込む', async () => {
    const old = await storeCard();
    await push(old, 'm1', 'main', 4);
    const { id } = await group(['main', 'cafe']);
    await unchanged(async () => {
      expect((await get('/cards?accountId=main')).body.data).toMatchObject([{ id, shared: true }]);
      expect((await get('/group-card?accountId=main')).body.data).toMatchObject({ id });
      expect((await get(`/cards/${id}/issues?${who('m1')}`)).status).toBe(404);
    });
    const before = everything();
    await get(`/cards/${id}/wallet?${who('m1')}`);
    expect(everything()).not.toBe(before);
  });

  it('移した後は、issues のいちばん新しい使えるカードが wallet の今のカードと同じになる', async () => {
    const { id } = await group(['main', 'cafe']);
    for (const [friend, account] of [['m1', 'main'], ['c1', 'cafe']] as const) await prepareGroupStamp(f.db, account, friend);
    await push(id, 'm1', 'main', 8); await push(id, 'c1', 'cafe', 5);
    const wallet = await stampWallet(f.db, id, 'm1', 'main');
    await unchanged(async () => {
      const { items } = (await get(`/cards/${id}/issues?${who('m1')}`)).body.data;
      const now = items.find((item: { status: string }) => item.status === 'open' || item.status === 'full');
      expect(now).toMatchObject({ issuedCardId: wallet.issuedCardId, progress: 3, slotCount: 10, ordinal: 2 });
      expect(now.rewardGroups).toEqual(wallet.rewardGroups);
      // 履歴は、この店で押した分だけ。
      expect((await get(`/entries?${who('m1')}&page=1&pageSize=10`)).body.data).toMatchObject({ total: 1, items: [{ delta: 8 }] });
    });
  });
});
