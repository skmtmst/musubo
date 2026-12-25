import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { VisitStampGroupPolicy, VisitStampSettings } from '@line-crm/shared';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { currentStampTierCardId, grantStamps, offerStampReward, saveStampCard, setStampPin, stampEntries, stampWallet, useStampReward } from './visit-stamps.js';
import { listGroupCards, readGroupCard, saveGroupCard, saveStoreRules, type GroupCardInput } from './visit-stamp-group.js';
import { processStampTransfers } from './visit-stamp-transfer.js';
import { issueStampQr, redeemStampQr } from './visit-stamp-qr.js';

const tenant = '00000000-0000-4000-8000-000000000001';
const base: VisitStampSettings = { mode: 'visit', amountUnit: 1000, maxPerVisit: 3, firstVisitBonus: 0, expiryMonths: 6, expiryBasis: 'last_visit', timezone: 'Asia/Tokyo', multipliers: [], rankMultipliers: [], stampInterval: { mode: 'none' }, rewards: [{ id: 'goal', name: 'デザート', stamps: 10 }] };
const policy: VisitStampGroupPolicy = { minAmountUnit: 500, maxAmountUnit: 2000, allowVisitMode: true, allowStoreRewards: true, maxStampsPerVisit: 10 };
let f: SqliteD1, n = 0;
const group = (stores: GroupCardInput['stores'], over: Partial<GroupCardInput> = {}): GroupCardInput => ({ name: 'グループ', settings: base, policy, active: true, expectedVersion: 0, stores, ...over });
const both: GroupCardInput['stores'] = [{ accountId: 'cafe', transferMode: 'move' }, { accountId: 'main', transferMode: 'move' }];
const storeCard = async (account: string, settings: VisitStampSettings = base) => (await saveStampCard(f.db, tenant, { name: account, active: true, settings, accountIds: [account], expectedVersion: 0 })).id;
const push = (cardId: string, friendId: string, accountId: string, count: number) => grantStamps(f.db, { cardId, friendId, accountId, count, reason: '来店', actorId: 'staff', requestId: `r${++n}`, kind: 'manual' });
const balance = async (cardId: string, friendId: string, accountId: string) => (await stampWallet(f.db, cardId, friendId, accountId)).balance;

beforeEach(async () => {
  f = createTestD1({ foreignKeys: true });
  for (const [id, name] of [['main', '本館'], ['cafe', 'カフェ'], ['spa', 'スパ']]) f.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id,login_channel_id,liff_id) VALUES(?,?,?,'unused','unused',?,?,?)").run(id, name, id, tenant, `login-${id}`, `1-${id}`);
  // 同じプロバイダーの店では、同じ人のLINEのユーザーIDが同じになる。
  f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id,display_name) VALUES('main-a','U-a','main','A'),('cafe-a','musubo-scope:cafe-a:U-a','cafe','A'),('main-b','U-b','main','B'),('spa-a','musubo-scope:spa-a:U-a','spa','A')");
  f.raw.prepare("INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('staff','店員','admin','unused',?)").run(tenant);
});
afterEach(() => f.raw.close());

it('見本の友だちは、別の店でも同じLINEのユーザーIDを持つ', () => {
  expect(f.raw.prepare("SELECT COUNT(DISTINCT line_platform_user_id) AS n FROM friends WHERE id IN ('main-a','cafe-a','spa-a')").get()).toEqual({ n: 1 });
});
it('どの店で押しても同じ数にたまり、別の人とは混ざらない', async () => {
  const card = await saveGroupCard(f.db, tenant, group(both));
  await push(card.id, 'main-a', 'main', 2); await push(card.id, 'cafe-a', 'cafe', 3); await push(card.id, 'main-b', 'main', 1);
  expect(await balance(card.id, 'main-a', 'main')).toBe(5);
  expect(await balance(card.id, 'cafe-a', 'cafe')).toBe(5);
  expect(await balance(card.id, 'main-b', 'main')).toBe(1);
  expect(f.raw.prepare('SELECT COUNT(*) AS n FROM visit_stamp_wallets').get()).toEqual({ n: 2 });
});
it('店だけのカードは、LINEのユーザーIDが同じでも今までどおり店ごとに分ける', async () => {
  const main = await storeCard('main'), cafe = await storeCard('cafe');
  await push(main, 'main-a', 'main', 2);
  expect(await balance(cafe, 'cafe-a', 'cafe')).toBe(0);
});
it('共通カードに入っていない店の友だちは押せない', async () => {
  const card = await saveGroupCard(f.db, tenant, group(both));
  await expect(push(card.id, 'spa-a', 'spa', 1)).rejects.toMatchObject({ status: 403 });
});

describe('店を足す時の数', () => {
  it('2つの店の数を1個＝1個で足して1度だけ移し、元は0個。ボーナスは付けない', async () => {
    const main = await storeCard('main'), cafe = await storeCard('cafe');
    await push(main, 'main-a', 'main', 4); await push(cafe, 'cafe-a', 'cafe', 3);
    const card = await saveGroupCard(f.db, tenant, group(both, { settings: { ...base, receiptBonus: 5, firstVisitBonus: 5 } }));
    // 同時に2つの店から開いても、二重に移さない。
    await Promise.all([balance(card.id, 'main-a', 'main'), balance(card.id, 'cafe-a', 'cafe'), balance(card.id, 'main-a', 'main')]);
    expect(await balance(card.id, 'main-a', 'main')).toBe(7);
    expect(f.raw.prepare("SELECT SUM(balance) AS n FROM visit_stamp_wallets WHERE card_id IN (?,?)").get(main, cafe)).toEqual({ n: 0 });
    expect(f.raw.prepare('SELECT COUNT(*) AS n,SUM(amount) AS amount FROM visit_stamp_transfers').get()).toEqual({ n: 2, amount: 7 });
    expect((await stampEntries(f.db, card.id, (await stampWallet(f.db, card.id, 'main-a', 'main')).friendId)).map(entry => entry.reason)).toEqual(['店のカードから移した数', '店のカードから移した数']);
  });
  it('お客さまが開かなくても裏で移し、終わったら何もしない', async () => {
    const main = await storeCard('main'); await push(main, 'main-a', 'main', 4); await push(main, 'main-b', 'main', 2);
    const card = await saveGroupCard(f.db, tenant, group([both[1]]));
    expect(await processStampTransfers(f.db, 1)).toBe(1); expect(await processStampTransfers(f.db)).toBe(1); expect(await processStampTransfers(f.db)).toBe(0);
    expect(f.raw.prepare('SELECT SUM(balance) AS n FROM visit_stamp_wallets WHERE card_id=?').get(card.id)).toEqual({ n: 6 });
  });
  it('「0個から」は移さず、店を外すと前の数の続きになる', async () => {
    const main = await storeCard('main'); await push(main, 'main-a', 'main', 4);
    const card = await saveGroupCard(f.db, tenant, group([{ accountId: 'main', transferMode: 'zero' }]));
    expect(await balance(card.id, 'main-a', 'main')).toBe(0);
    await saveGroupCard(f.db, tenant, group([], { expectedVersion: card.version }), card.id);
    expect(await balance(main, 'main-a', 'main')).toBe(4);
    await expect(push(card.id, 'main-a', 'main', 1)).rejects.toMatchObject({ status: 403 });
  });
  it('期限は、店が加わった日から数え直す', async () => {
    const main = await storeCard('main', { ...base, expiryMonths: 1 }); await push(main, 'main-a', 'main', 1);
    const card = await saveGroupCard(f.db, tenant, group([both[1]])), joined = card.stores[0].joinedAt;
    const expires = Date.parse((await stampWallet(f.db, card.id, 'main-a', 'main')).expiresAt!);
    expect(Math.round((expires - Date.parse(joined)) / 86_400_000)).toBeGreaterThan(175);
  });
  it('お客さまのランクを引き継ぐ', async () => {
    const silver = await storeCard('main', { ...base, tier: 'silver' });
    await storeCard('main', { ...base, tier: 'normal', completion: 'next_card', nextCardId: silver });
    f.raw.prepare("INSERT INTO visit_stamp_wallets(card_id,friend_id,balance) VALUES(?,'main-a',2)").run(silver);
    const top = await saveGroupCard(f.db, tenant, group([], { name: 'シルバー', settings: { ...base, tier: 'silver' } }));
    const card = await saveGroupCard(f.db, tenant, group(both, { settings: { ...base, tier: 'normal', completion: 'next_card', nextCardId: top.id } }));
    expect(await currentStampTierCardId(f.db, card.id, 'main-a')).toBe(top.id);
    expect(await balance(top.id, 'main-a', 'main')).toBe(2);
    // カフェから開いても同じランク。
    expect(await currentStampTierCardId(f.db, card.id, 'cafe-a')).toBe(top.id);
  });
});

describe('店が決めてよい範囲', () => {
  it('店ごとに違うたまり方を保存でき、範囲の外は止める', async () => {
    const card = await saveGroupCard(f.db, tenant, group(both)), cafe = card.stores.find(store => store.accountId === 'cafe')!;
    await saveStoreRules(f.db, tenant, 'cafe', { ...cafe.rules, mode: 'amount', amountUnit: 500 }, cafe.version);
    expect((await readGroupCard(f.db, tenant, card.id)).stores.map(store => store.rules.mode)).toEqual(['amount', 'visit']);
    await expect(saveStoreRules(f.db, tenant, 'cafe', { ...cafe.rules, mode: 'amount', amountUnit: 100 }, 2)).rejects.toMatchObject({ status: 422 });
    await expect(saveStoreRules(f.db, tenant, 'cafe', cafe.rules, cafe.version)).rejects.toMatchObject({ status: 409 });
  });
  it('範囲をせまくして外れる店があれば、名前を出して何も変えない', async () => {
    const card = await saveGroupCard(f.db, tenant, group(both));
    await expect(saveGroupCard(f.db, tenant, group(both, { expectedVersion: card.version, policy: { ...policy, allowVisitMode: false } }), card.id)).rejects.toThrow('カフェ・本館');
    expect((await readGroupCard(f.db, tenant, card.id)).policy.allowVisitMode).toBe(true);
  });
});

it('1つの店が使える共通カードは1枚で、統括には何枚でも作れる', async () => {
  await saveGroupCard(f.db, tenant, group(both)); await saveGroupCard(f.db, tenant, group([{ accountId: 'spa', transferMode: 'zero' }]));
  await expect(saveGroupCard(f.db, tenant, group([both[0]]))).rejects.toThrow('ほかの共通カード');
  expect(await listGroupCards(f.db, tenant)).toHaveLength(2);
});
it('同時に保存したら片方だけが勝ち、負けた方の店は変わらない', async () => {
  const card = await saveGroupCard(f.db, tenant, group([]));
  const results = await Promise.allSettled([saveGroupCard(f.db, tenant, group([both[0]], { expectedVersion: 1 }), card.id), saveGroupCard(f.db, tenant, group([both[1]], { expectedVersion: 1 }), card.id)]);
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
  expect((await readGroupCard(f.db, tenant, card.id)).stores).toHaveLength(1);
});
it('間隔の制限は店ごと。同じ日に2つの店で押せて、同じ店では押せない', async () => {
  const card = await saveGroupCard(f.db, tenant, group(both, { settings: { ...base, stampInterval: { mode: 'same_day' } } }));
  await push(card.id, 'main-a', 'main', 1); await push(card.id, 'cafe-a', 'cafe', 1);
  await expect(push(card.id, 'main-a', 'main', 1)).rejects.toMatchObject({ status: 409 });
  expect(await balance(card.id, 'main-a', 'main')).toBe(2);
});
it('使える店が決まった特典は、ほかの店では使えない。店だけの特典はその店だけ', async () => {
  const card = await saveGroupCard(f.db, tenant, group(both, { settings: { ...base, rewards: [...base.rewards, { id: 'main-only', name: '朝食', stamps: 2, accountIds: ['main'] }] } }));
  const cafe = card.stores.find(store => store.accountId === 'cafe')!;
  await saveStoreRules(f.db, tenant, 'cafe', { ...cafe.rules, rewards: [{ id: 'cake', name: 'ケーキ', stamps: 2 }] }, cafe.version);
  await push(card.id, 'main-a', 'main', 9);
  await expect(offerStampReward(f.db, card.id, 'cafe-a', 'cafe', 'main-only', 'x1')).rejects.toMatchObject({ status: 404 });
  await expect(offerStampReward(f.db, card.id, 'main-a', 'main', 'cake', 'x2')).rejects.toMatchObject({ status: 404 });
  await setStampPin(f.db, 'cafe', 'staff', '1234');
  const offer = await offerStampReward(f.db, card.id, 'cafe-a', 'cafe', 'cake', 'x3');
  expect((await useStampReward(f.db, offer.id, 'cafe-a', 'cafe', 'staff', '1234')).status).toBe('used');
  expect(await balance(card.id, 'main-a', 'main')).toBe(7);
});
it('前から貼ってある店頭のQRは、共通カードにたまる。止めている間は使えない', async () => {
  const main = await storeCard('main');
  const qr = await issueStampQr(f.db, main, 'main', 'admin', 'storefront', { requestId: 'posted' }), token = new URL(qr.url).searchParams.get('token');
  const card = await saveGroupCard(f.db, tenant, group([both[1]]));
  expect(await redeemStampQr(f.db, 'main', 'main-a', token, 'read')).toMatchObject({ status: 'success', awarded: 1, card: { id: card.id } });
  await saveGroupCard(f.db, tenant, group([both[1]], { expectedVersion: card.version, active: false }), card.id);
  expect(await redeemStampQr(f.db, 'main', 'main-b', token, 'read2')).toEqual({ status: 'invalid', reason: 'revoked' });
});
