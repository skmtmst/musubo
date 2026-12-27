import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { VisitStampCardInput, VisitStampSettings, VisitStampWallet } from '@line-crm/shared';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { readStoreGroupCard, saveGroupCard, saveStoreRules } from './visit-stamp-group.js';
import { stampPlacesAt } from './visit-stamp-group-places.js';
import { stampCardViewAt } from './visit-stamp-group-read.js';
import { hasLeftoverRewards } from './visit-stamp-group-leftover.js';
import { prepareGroupStamp, processGroupStampTransfers } from './visit-stamp-group-transfer.js';
import { grantStamps, offerStampReward, reconcileStampVisit, reverseStampEntry, saveStampCard, setStampPin, stampWallet, useStampReward } from './visit-stamps.js';

const base: VisitStampSettings = { mode: 'visit', amountUnit: 1000, maxPerVisit: 10, firstVisitBonus: 0, expiryBasis: 'none', expiryMonths: null, timezone: 'Asia/Tokyo', slotCount: 10, multipliers: [], rankMultipliers: [],
  stampInterval: { mode: 'none' }, rewards: [{ id: 'five', name: '5個の特典', stamps: 5 }, { id: 'goal', name: 'ゴール', stamps: 10 }] };
const policy = { minAmountUnit: 500, maxAmountUnit: 2000, allowVisitMode: true, allowStoreRewards: true, maxStampsPerVisit: 10 };
let f: SqliteD1, n = 0;
const stores = (...ids: string[]) => ids.map(accountId => ({ accountId, transferMode: 'move' as const }));
const group = (over = {}, id?: string) => saveGroupCard(f.db, 'a', { name: 'グループ', settings: base, policy, active: true, expectedVersion: 0, stores: stores('main', 'cafe'), ...over }, id);
const storeCard = async (accountId: string, settings = base, over: Partial<VisitStampCardInput> = {}) =>
  (await saveStampCard(f.db, 'a', { name: `${accountId}のカード`, active: true, accountIds: [accountId], expectedVersion: 0, settings, rewardRule: 'milestone', ...over } as VisitStampCardInput)).id;
const push = (cardId: string, friendId: string, accountId: string, count: number, over: { at?: string; kind?: 'manual' | 'paper' } = {}) =>
  grantStamps(f.db, { cardId, friendId, accountId, count, reason: '店員の押印', actorId: 'hq', requestId: `r${++n}`, kind: 'manual', ...over });
async function use(cardId: string, friendId: string, accountId: string, rewardId: string) {
  const wallet = await stampWallet(f.db, cardId, friendId, accountId);
  const offer = await offerStampReward(f.db, cardId, friendId, accountId, rewardId, `o${++n}`, wallet.issuedCardId);
  return useStampReward(f.db, offer.id, friendId, accountId, 'hq', '1234');
}
async function open(cardId: string, friendId: string, accountId: string): Promise<VisitStampWallet> {
  await prepareGroupStamp(f.db, accountId, friendId);
  return stampWallet(f.db, cardId, friendId, accountId);
}
const status = (wallet: VisitStampWallet, stamps: number) => wallet.rewardGroups?.find(item => item.stamps === stamps)?.status;

beforeEach(async () => {
  f = createTestD1({ foreignKeys: true });
  f.raw.exec(`INSERT INTO tenants(id,name) VALUES('a','A');
    INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('main','c1','本館','','','a'),('cafe','c2','カフェ','','','a'),('spa','c3','スパ','','','a');
    INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('hq','統括','admin','k1','a');
    INSERT INTO friends(id,line_user_id,line_account_id) VALUES('m1','musubo-scope:m1:U1','main'),('c1','musubo-scope:c1:U1','cafe'),('m2','musubo-scope:m2:U2','main'),('c2','musubo-scope:c2:U2','cafe');`);
  for (const shop of ['main', 'cafe', 'spa']) await setStampPin(f.db, shop, 'hq', '1234');
});
afterEach(() => f.raw.close());

describe('数を移す', () => {
  it('店の個数・使い終わった特典・ゴールの回数を引き継ぎ、開き直しても増えない', async () => {
    const old = await storeCard('main');
    await push(old, 'm1', 'main', 10); await use(old, 'm1', 'main', 'goal');
    await push(old, 'm1', 'main', 7); await use(old, 'm1', 'main', 'five');
    const { id } = await group();
    const wallet = await open(id, 'm1', 'main');
    expect(wallet).toMatchObject({ progress: 7, ordinal: 1 });
    expect(status(wallet, 5)).toBe('used');
    expect((await open(id, 'm1', 'main')).progress).toBe(7);
    expect(f.raw.prepare('SELECT completed_goals AS n FROM visit_stamp_series_members WHERE series_id=?').get(id)).toEqual({ n: 1 });
    expect(f.raw.prepare('SELECT amount,used_stamps_json AS used,applied_at IS NOT NULL AS done FROM visit_stamp_transfers').all()).toEqual([{ amount: 7, used: '[5]', done: 1 }]);
  });
  it('マスが少ない共通カードへは、超えた分を次の1枚へ送り、使用済みの印は1枚目だけに付ける', async () => {
    const old = await storeCard('main', { ...base, slotCount: 20, rewards: [...base.rewards, { id: 'big', name: '20個', stamps: 20 }] });
    await push(old, 'm1', 'main', 17); await use(old, 'm1', 'main', 'five');
    const { id } = await group(), wallet = await open(id, 'm1', 'main');
    expect(wallet).toMatchObject({ progress: 7, ordinal: 2 });
    expect(status(wallet, 5)).toBe('available');
    expect(wallet.previousCards![0].rewardGroups.map(item => item.status)).toEqual(['used', 'available']);
  });
  it('同時に開いても1度だけ移り、押した分も消えない', async () => {
    const old = await storeCard('main'); await push(old, 'm1', 'main', 4);
    const { id } = await group();
    await Promise.allSettled([open(id, 'm1', 'main'), open(id, 'm1', 'main'), processGroupStampTransfers(f.db)]);
    await prepareGroupStamp(f.db, 'main', 'm1'); await push(id, 'm1', 'main', 2);
    expect((await open(id, 'm1', 'main')).progress).toBe(6);
  });
  it('途中で止まっても、次に開いた時に続きから1度だけ載せる', async () => {
    const old = await storeCard('main'); await push(old, 'm1', 'main', 4);
    const { id } = await group(); await open(id, 'm1', 'main');
    f.raw.exec('UPDATE visit_stamp_transfers SET applied_at=NULL');
    expect((await open(id, 'm1', 'main')).progress).toBe(4);
  });
  it('お客さまが開かなくても裏の処理で移す。0個から始める店は移さない', async () => {
    const old = await storeCard('main'), cafe = await storeCard('cafe');
    await push(old, 'm1', 'main', 3); await push(old, 'm2', 'main', 5); await push(cafe, 'c2', 'cafe', 9);
    const { id } = await group({ stores: [...stores('main'), { accountId: 'cafe', transferMode: 'zero' }] });
    expect(await processGroupStampTransfers(f.db)).toBe(2);
    expect(await processGroupStampTransfers(f.db)).toBe(0);
    expect((await open(id, 'm2', 'main')).progress).toBe(5);
    expect((await open(id, 'c2', 'cafe')).progress).toBe(5);
  });
  it('ランクを引き継ぎ、上のランクのカードから始まる。受け取りのボーナスは付けない', async () => {
    const bonus = { ...base, receiptBonus: 1 };
    const oldGold = await storeCard('main', bonus), old = await storeCard('main', { ...bonus, completion: 'next_card', nextCardId: oldGold, upgradeAfterGoals: 1 });
    await push(old, 'm1', 'main', 9); await use(old, 'm1', 'main', 'goal'); await push(old, 'm1', 'main', 2);
    const before = await stampWallet(f.db, old, 'm1', 'main');
    expect(before.cardId).toBe(oldGold);
    const gold = await group({ stores: [], name: 'ゴールド' }), root = await group({ settings: { ...base, completion: 'next_card', nextCardId: gold.id, upgradeAfterGoals: 1 } });
    expect(await open(root.id, 'm1', 'main')).toMatchObject({ cardId: gold.id, progress: before.progress });
  });
});

describe('同じ人', () => {
  it('同じLINEのユーザーIDなら、どの店から開いても同じ1枚で、両方の店の数が合わさる', async () => {
    const main = await storeCard('main'), cafe = await storeCard('cafe');
    await push(main, 'm1', 'main', 3); await push(cafe, 'c1', 'cafe', 4); await push(cafe, 'c2', 'cafe', 1);
    const { id } = await group();
    expect((await open(id, 'm1', 'main')).progress).toBe(3);
    const both = await open(id, 'c1', 'cafe');
    expect(both.progress).toBe(7);
    await push(id, 'c1', 'cafe', 1);
    expect(await open(id, 'm1', 'main')).toMatchObject({ progress: 8, issuedCardId: both.issuedCardId });
    expect((await open(id, 'c2', 'cafe')).progress).toBe(1);
  });
});

it('ほかの店で押した分も、その店の記録から取り消せて、残りの数は変わらない', async () => {
  const { id } = await group(); await open(id, 'm1', 'main'); await open(id, 'c1', 'cafe');
  await push(id, 'm1', 'main', 3); await push(id, 'c1', 'cafe', 2); await use(id, 'c1', 'cafe', 'five');
  const entry = (kind: string) => (f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE line_account_id='cafe' AND kind=?").get(kind) as { id: string }).id;
  await reverseStampEntry(f.db, entry('redeem'), 'a', 'hq', '間違い');
  expect(status(await open(id, 'm1', 'main'), 5)).toBe('available');
  await reverseStampEntry(f.db, entry('manual'), 'a', 'hq', '間違い');
  expect((await open(id, 'm1', 'main')).progress).toBe(3);
  expect((await open(id, 'c1', 'cafe')).progress).toBe(3);
});

describe('店ごとの決まり', () => {
  it('間隔はその店で押した分だけを見て、ほかの店では続けて押せる', async () => {
    const day = { ...base, stampInterval: { mode: 'same_day' as const } };
    await storeCard('main', day); await storeCard('cafe', day);
    const { id } = await group(); await open(id, 'm1', 'main'); await open(id, 'c1', 'cafe');
    await push(id, 'm1', 'main', 1);
    await expect(push(id, 'm1', 'main', 1)).rejects.toThrow();
    await push(id, 'c1', 'cafe', 1);
    expect((await open(id, 'm1', 'main')).progress).toBe(2);
  });
  it('店を選んだ特典と店だけの特典は、その店だけに出て、ほかの店では使えない', async () => {
    const { id } = await group({ settings: { ...base, rewards: [...base.rewards, { id: 'main3', name: '本館の3個', stamps: 3, accountIds: ['main'] }] } });
    const cafe = (await readStoreGroupCard(f.db, 'a', 'cafe'))!;
    expect(JSON.stringify(cafe)).not.toMatch(/main|本館/);
    await saveStoreRules(f.db, 'a', 'cafe', { ...cafe.store.rules, rewards: [{ id: 'cafe2', name: 'カフェの2個', stamps: 2 }] }, 1);
    await open(id, 'm1', 'main'); await open(id, 'c1', 'cafe'); await push(id, 'm1', 'main', 3);
    expect((await open(id, 'm1', 'main')).rewardGroups!.map(item => item.stamps)).toEqual([3, 5, 10]);
    expect((await open(id, 'c1', 'cafe')).rewardGroups!.map(item => item.stamps)).toEqual([2, 5, 10]);
    await expect(use(id, 'c1', 'cafe', 'main3')).rejects.toThrow();
    await use(id, 'c1', 'cafe', 'cafe2');
  });
  it('お客さまの画面には、使える店の名前と、ほかの店だけの特典を店の名前つきで出す', async () => {
    const made = await group({ settings: { ...base, rewards: [...base.rewards, { id: 'cafe-only', name: 'カフェの特典', stamps: 5, accountIds: ['cafe'] }] } });
    const seat = (await readStoreGroupCard(f.db, 'a', 'cafe'))!.store;
    await saveStoreRules(f.db, 'a', 'cafe', { ...seat.rules, rewards: [{ id: 'own', name: 'コーヒー', stamps: 3 }] }, seat.version);
    await push(made.id, 'm1', 'main', 4);
    const look = async (accountId: string, friendId: string) => {
      const wallet = await open(made.id, friendId, accountId);
      return (await stampPlacesAt(f.db, accountId)).seen({ card: await stampCardViewAt(f.db, { id: made.id, name: made.name, settings: made.settings, accountIds: [], active: true, version: 1, expectedVersion: 1 }, accountId), wallet });
    };
    const main = await look('main', 'm1');
    expect(main.card.storeNames).toEqual(['本館', 'カフェ']);
    expect(main.wallet.rewardGroups!.map(item => [item.stamps, item.status, item.rewards.map(reward => reward.storeNames ?? null)])).toEqual([[3, 'available', [['カフェ']]], [5, 'unreached', [null, ['カフェ']]], [10, 'unreached', [null]]]);
    expect(JSON.stringify(main)).not.toContain('accountIds":["cafe');
    const cafe = await look('cafe', 'c1');
    expect(cafe.wallet.rewardGroups!.flatMap(item => item.rewards).every(reward => !reward.storeNames)).toBe(true);
    await expect(offerStampReward(f.db, made.id, 'm1', 'main', 'own', 'x1', main.wallet.issuedCardId)).rejects.toThrow();
    await use(made.id, 'c1', 'cafe', 'own');
    expect((await look('main', 'm1')).wallet.rewardGroups![0].status).toBe('used');
  });
  it('店だけの特典は、ゴールのマスには付けられない', async () => {
    await group();
    const seat = (await readStoreGroupCard(f.db, 'a', 'cafe'))!.store;
    await expect(saveStoreRules(f.db, 'a', 'cafe', { ...seat.rules, rewards: [{ id: 'own', name: 'コーヒー', stamps: 10 }] }, seat.version)).rejects.toThrow('ゴールより前');
  });
  it('統括の範囲の外の決まりは保存できない', async () => {
    await group(); const cafe = (await readStoreGroupCard(f.db, 'a', 'cafe'))!;
    await expect(saveStoreRules(f.db, 'a', 'cafe', { ...cafe.store.rules, mode: 'amount', amountUnit: 100 }, 1)).rejects.toMatchObject({ status: 422 });
  });
});

describe('店の出入り', () => {
  it('前のカードには押せないが、残った特典は使え、使い終わると出なくなる', async () => {
    const old = await storeCard('main'); await push(old, 'm1', 'main', 12);
    const { id } = await group(); await open(id, 'm1', 'main');
    await expect(push(old, 'm1', 'main', 1)).rejects.toMatchObject({ status: 409 });
    expect(await hasLeftoverRewards(f.db, old, 'm1', 'main')).toBe(true);
    const first = (await stampWallet(f.db, old, 'm1', 'main', undefined, true)).previousCards![0];
    for (const reward of ['five', 'goal']) {
      const offer = await offerStampReward(f.db, old, 'm1', 'main', reward, `left-${reward}`, first.issuedCardId);
      await useStampReward(f.db, offer.id, 'm1', 'main', 'hq', '1234');
    }
    expect(await hasLeftoverRewards(f.db, old, 'm1', 'main')).toBe(false);
    expect((await open(id, 'm1', 'main')).progress).toBe(2);
  });
  it('共通カードから外れた店は前のカードに戻り、数は共通カードに残る。また加わると、その間の分だけ移る', async () => {
    const old = await storeCard('main'); await push(old, 'm1', 'main', 10); await use(old, 'm1', 'main', 'goal'); await push(old, 'm1', 'main', 4);
    const { id } = await group(); await open(id, 'm1', 'main');
    await group({ expectedVersion: 1, stores: stores('cafe') }, id);
    await push(old, 'm1', 'main', 2);
    expect((await stampWallet(f.db, old, 'm1', 'main')).progress).toBe(2);
    expect((await open(id, 'c1', 'cafe')).progress).toBe(4);
    await group({ expectedVersion: 2 }, id);
    expect((await open(id, 'm1', 'main')).progress).toBe(6);
    expect(f.raw.prepare('SELECT completed_goals AS n FROM visit_stamp_series_members WHERE series_id=?').get(id)).toEqual({ n: 1 });
  });
  it('ほかの共通カードを使う店・古い版・ほかの店と分け合うカードは断り、何も変えない', async () => {
    await group();
    await expect(group()).rejects.toMatchObject({ status: 409 });
    await storeCard('spa'); const { id } = await group({ stores: stores('spa') });
    await expect(group({ stores: [], expectedVersion: 9 }, id)).rejects.toMatchObject({ status: 409 });
    expect(f.raw.prepare('SELECT COUNT(*) AS n FROM visit_stamp_group_stores').get()).toEqual({ n: 3 });
  });
  it('貼ってある店頭のQRは、加わっても外れても同じ紙のまま使うカードに付く', async () => {
    const old = await storeCard('main');
    f.raw.prepare(`INSERT INTO visit_stamp_qr_codes(id,card_id,line_account_id,kind,token,issued_by,issued_at,card_version,base_count,request_id,session_id,generation)
      VALUES('q',?,'main','storefront','t','hq','2026-12-27',1,1,'x','storefront',1)`).run(old);
    const at = () => (f.raw.prepare('SELECT card_id FROM visit_stamp_qr_codes').get() as { card_id: string }).card_id;
    const { id } = await group(); expect(at()).toBe(id);
    await group({ expectedVersion: 1, stores: stores('cafe') }, id); expect(at()).toBe(old);
  });
});

it('加わる前に前のカードへ付いた来店は、もう一度流れても共通カードに二重に付かず、新しい来店は共通カードにだけ付く', async () => {
  const old = await storeCard('main');
  f.raw.exec(`INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES('menu','main','M',60,0);
    INSERT INTO staff(id,line_account_id,name,display_name) VALUES('stylist','main','S','S');`);
  const visit = (id: string) => f.raw.prepare(`INSERT INTO bookings(id,line_account_id,friend_id,staff_id,menu_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at)
    VALUES(?,'main','m1','stylist','menu',?,?,?,'completed',0,'2026-12-01')`).run(id, `2026-12-0${id}T01:00:00Z`, `2026-12-0${id}T02:00:00Z`, `2026-12-0${id}T02:00:00Z`);
  visit('1'); await reconcileStampVisit(f.db, 'booking', '1');
  expect((await stampWallet(f.db, old, 'm1', 'main')).progress).toBe(1);
  const { id } = await group();
  await reconcileStampVisit(f.db, 'booking', '1');
  expect((await open(id, 'm1', 'main')).progress).toBe(1);
  visit('2'); await reconcileStampVisit(f.db, 'booking', '2');
  expect((await open(id, 'm1', 'main')).progress).toBe(2);
  expect(f.raw.prepare("SELECT COUNT(*) AS n FROM visit_stamp_entries WHERE kind='visit'").get()).toEqual({ n: 2 });
});
