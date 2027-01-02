import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { VisitStampCardInput, VisitStampSettings } from '@line-crm/shared';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';
import { saveGroupCard } from '../services/visit-stamp-group.js';
import { prepareGroupStamp } from '../services/visit-stamp-group-transfer.js';
import { grantStamps, offerStampReward, saveStampCard, setStampPin, stampWallet, useStampReward } from '../services/visit-stamps.js';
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

async function get(path: string, tenantId = 'a', access: Partial<AuthenticatedStaff> = {}) {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => { c.set('staff', { id: 'hq', name: 'x', role: 'admin', tenantId, readOnly: false, ...access } as AuthenticatedStaff); return next(); });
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
const group = (accounts: string[], transferMode: 'move' | 'zero' = 'move') => saveGroupCard(f.db, 'a', { name: 'グループ', settings, active: true, expectedVersion: 0,
  policy: { minAmountUnit: 500, maxAmountUnit: 2000, allowVisitMode: true, allowStoreRewards: true, maxStampsPerVisit: 10 }, stores: accounts.map(accountId => ({ accountId, transferMode })) });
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

  it.each([
    { readOnly: true },
    { role: 'staff' as const, permissionKeys: [], viewPermissionKeys: ['/visit-stamps'] },
    { role: 'staff' as const, hqRole: 'viewer' as const },
    { role: 'staff' as const, permissionKeys: ['store.device'], viewPermissionKeys: ['/restaurant-test/reservations'] },
    { role: 'staff' as const, readOnly: true, permissionKeys: ['store.device', '/restaurant-test/reservations'] },
  ])('書けない役割はwallet/currentで共通カードへ移さない: %j', async access => {
    const old = await storeCard();
    await push(old, 'm1', 'main', 4);
    const { id } = await group(['main', 'cafe']);
    await unchanged(async () => {
      for (const endpoint of ['wallet', 'current']) {
        const result = await get(`/cards/${id}/${endpoint}?${who('m1')}`, 'a', access);
        expect(result.status).toBe(200);
        expect(endpoint === 'wallet' ? result.body.data.wallet.balance : result.body.data.balance).toBe(0);
      }
    });
    // 書ける人が開いた後は、閲覧のみの人にも移した数が出る。
    expect((await get(`/cards/${id}/wallet?${who('m1')}`)).body.data.wallet.balance).toBe(4);
    await unchanged(async () => {
      expect((await get(`/cards/${id}/wallet?${who('m1')}`, 'a', access)).body.data.wallet.balance).toBe(4);
    });
  });

  it.each(['wallet', 'current'])('書けるiPadは%sでも移す', async endpoint => {
    const old = await storeCard();
    await push(old, 'm1', 'main', 4);
    const { id } = await group(['main', 'cafe']);
    const result = await get(`/cards/${id}/${endpoint}?${who('m1')}`, 'a', {
      role: 'staff', assignedLineAccountId: 'main', permissionKeys: ['store.device', '/restaurant-test/reservations'],
    });
    expect(result.status).toBe(200);
    expect(endpoint === 'wallet' ? result.body.data.wallet.balance : result.body.data.balance).toBe(4);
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

describe('前の店のカードに残った特典', () => {
  const leftovers = async (friendId: string, accountId = 'main', tenantId = 'a') => get(`/leftover-rewards?${who(friendId, accountId)}`, tenantId);
  const usable = (body: { data: any }) => body.data.flatMap((item: any) => item.issued.rewardGroups.filter((g: any) => g.status === 'available' || g.status === 'selected').map((g: any) => `${item.name}:${item.issued.ordinal}:${g.rewards[0].name}`));
  async function use(cardId: string, rewardId: string, issuedCardId: string) {
    const offer = await offerStampReward(f.db, cardId, 'm1', 'main', rewardId, `left-${rewardId}`, issuedCardId);
    await useStampReward(f.db, offer.id, 'm1', 'main', 'hq', '1234');
  }
  beforeEach(() => setStampPin(f.db, 'main', 'hq', '1234'));

  it('12個から移した人の2特典を返し、使うたびに減って、使い終わると空になる。読んでも何も書かない', async () => {
    const old = await storeCard();
    await push(old, 'm1', 'main', 12);
    const { id } = await group(['main', 'cafe']);
    await prepareGroupStamp(f.db, 'main', 'm1');
    const { body } = await unchanged(() => leftovers('m1'));
    expect(usable(body)).toEqual(['本館のカード:1:5個の特典', '本館のカード:1:ゴール']);
    expect(body.data).toMatchObject([{ tier: null, issued: { cardId: old, expiresAt: null } }]);
    // 前の店のカードは、今までどおり一覧には出さない。
    expect((await get('/cards?accountId=main')).body.data.map((card: { id: string }) => card.id)).toEqual([id]);
    await use(old, 'five', body.data[0].issued.issuedCardId);
    expect(usable((await leftovers('m1')).body)).toEqual(['本館のカード:1:ゴール']);
    await use(old, 'goal', body.data[0].issued.issuedCardId);
    expect((await unchanged(() => leftovers('m1'))).body.data).toEqual([]);
  });

  it('まだ移していない人には、移しても前のカードに残る特典だけを返し、移した後と同じになる', async () => {
    const old = await storeCard();
    await push(old, 'm1', 'main', 17);
    await group(['main', 'cafe']);
    const before = (await unchanged(() => leftovers('m1'))).body;
    expect(usable(before)).toEqual(['本館のカード:1:5個の特典', '本館のカード:1:ゴール']);
    await prepareGroupStamp(f.db, 'main', 'm1');
    expect(usable((await leftovers('m1')).body)).toEqual(usable(before));
  });

  it('0個から始める店では、前のカードの今の1枚の特典も残る', async () => {
    const old = await storeCard();
    await push(old, 'm1', 'main', 7);
    await group(['main', 'cafe'], 'zero');
    await prepareGroupStamp(f.db, 'main', 'm1');
    expect(usable((await unchanged(() => leftovers('m1'))).body)).toEqual(['本館のカード:1:5個の特典']);
  });

  it('20枚を超えて残っていても全部を返し、期限が切れた分は返さない', async () => {
    const old = await storeCard();
    for (let card = 0; card < 23; card++) await push(old, 'm1', 'main', 10);
    await push(old, 'm1', 'main', 1);
    await group(['main', 'cafe']);
    await prepareGroupStamp(f.db, 'main', 'm1');
    expect((await unchanged(() => leftovers('m1'))).body.data).toHaveLength(23);
    f.raw.exec(`UPDATE visit_stamp_issued_cards SET expires_at='2020-01-01T00:00:00.000Z' WHERE ordinal<=20 AND card_id='${old}'`);
    expect((await leftovers('m1')).body.data).toHaveLength(3);
  });

  it('種類のあるカードは、前の種類に残った分も1回だけ、その種類の名前で返す', async () => {
    const silver = await storeCard({ name: 'シルバー', settings: { ...settings, tier: 'silver' } });
    const normal = await storeCard({ name: 'ノーマル', settings: { ...settings, tier: 'normal', completion: 'next_card', nextCardId: silver, upgradeAfterGoals: 1 } });
    await push(normal, 'm1', 'main', 12);
    await group(['main', 'cafe']);
    await prepareGroupStamp(f.db, 'main', 'm1');
    const { body } = await unchanged(() => leftovers('m1'));
    expect(usable(body)).toEqual(['ノーマル:1:5個の特典', 'ノーマル:1:ゴール']);
    expect(body.data[0].tier).toBe('normal');
    // お客さまの画面と同じく、特典のあるカードか今の種類のカードが止まっていれば使えない。
    for (const stopped of [normal, silver]) {
      f.raw.prepare('UPDATE visit_stamp_cards SET active=(id<>?)').run(stopped);
      expect((await leftovers('m1')).body.data).toEqual([]);
    }
  });

  it('止めたカードの特典は使えないので返さない。共通カードを使わない店も空', async () => {
    const old = await storeCard();
    await push(old, 'm1', 'main', 12);
    expect((await unchanged(() => leftovers('m1'))).body.data).toEqual([]);
    await group(['main', 'cafe']);
    await prepareGroupStamp(f.db, 'main', 'm1');
    f.raw.prepare('UPDATE visit_stamp_cards SET active=0 WHERE id=?').run(old);
    expect((await leftovers('m1')).body.data).toEqual([]);
  });

  it('同じ店のほかの人には出さず、別の店・別の会社からは断る', async () => {
    f.raw.exec(`INSERT INTO tenants(id,name) VALUES('b','B');
      INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('other','c9','別会社','','','b');
      INSERT INTO friends(id,line_user_id,line_account_id) VALUES('o1','musubo-scope:o1:U1','other');`);
    await push(await storeCard(), 'm1', 'main', 12);
    await group(['main', 'cafe']);
    await prepareGroupStamp(f.db, 'main', 'm1');
    await unchanged(async () => {
      expect((await leftovers('m2')).body.data).toEqual([]);
      expect((await leftovers('c1', 'cafe')).body.data).toEqual([]);
      for (const [friend, account, tenant] of [['m1', 'cafe', 'a'], ['o1', 'main', 'a'], ['m1', 'other', 'a'], ['m1', 'main', 'b'], ['m1', 'other', 'b']] as const)
        expect((await leftovers(friend, account, tenant)).status, `${friend} ${account} ${tenant}`).toBe(403);
    });
  });
});
