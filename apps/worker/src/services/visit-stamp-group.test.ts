import { stampReadScope } from './visit-stamp-read-scope.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { VisitStampCardInput, VisitStampSettings, VisitStampWallet } from '@line-crm/shared';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { readStoreGroupCard, saveGroupCard, saveStoreRules } from './visit-stamp-group.js';
import { stampPlacesAt } from './visit-stamp-group-places.js';
import { stampCardViewAt } from './visit-stamp-group-read.js';
import { hasLeftoverRewards } from './visit-stamp-group-leftover.js';
import { prepareGroupStamp, processGroupStampTransfers } from './visit-stamp-group-transfer.js';
import { issueStampQr, redeemStampQr, stampQrStatus } from './visit-stamp-qr.js';
import { deleteCustomerData } from './customer-data-deletion.js';
import { env } from '../test-utils/cloudflare-workers-stub.js';
import { processVisitStampQueue } from './visit-stamps.js';
import { inspectStampWallet, stampEntries } from './visit-stamps.js';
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

describe('店の決まりの読み書き', () => {
  const seat = async (accountId: string) => (await readStoreGroupCard(f.db, 'a', accountId))!;
  it('店の画面には、統括の値ではなく、その店が決めた値を返す', async () => {
    await group();
    await saveStoreRules(f.db, 'a', 'cafe', { ...(await seat('cafe')).store.rules, mode: 'amount', amountUnit: 500, receiptBonus: 2, maxPerVisit: 8 }, 1);
    expect((await seat('cafe')).settings).toMatchObject({ mode: 'amount', amountUnit: 500, receiptBonus: 2, maxPerVisit: 8, slotCount: 10 });
  });
  it('統括が決める項目や知らない項目を混ぜても、保存しない', async () => {
    const { id } = await group();
    const rules = { ...(await seat('cafe')).store.rules, slotCount: 3, expiryMonths: 1, completion: 'next_card', nextCardId: 'nothing', backgroundImageUrl: 'https://evil.example/x.png', extra: 1, rewards: [{ id: 'own', name: 'コーヒー', stamps: 2, accountIds: ['main'] }] };
    await saveStoreRules(f.db, 'a', 'cafe', rules as never, 1).catch(() => undefined);
    const stored = f.raw.prepare("SELECT rules_json AS j FROM visit_stamp_group_stores WHERE line_account_id='cafe'").get() as { j: string };
    expect(stored.j).not.toMatch(/slotCount|expiryMonths|nextCardId|backgroundImageUrl|extra|accountIds/);
    await open(id, 'c1', 'cafe'); await push(id, 'c1', 'cafe', 1);
  });
  it('店員のQRは、その店のたまり方で数える', async () => {
    f.raw.exec("UPDATE line_accounts SET liff_id='123-'||id");
    const { id } = await group({ settings: { ...base, mode: 'amount', amountUnit: 1000 } });
    await saveStoreRules(f.db, 'a', 'cafe', { ...(await seat('cafe')).store.rules, mode: 'amount', amountUnit: 500 }, 1);
    expect((await issueStampQr(f.db, id, 'cafe', 'hq', 'staff', { requestId: 'q1', sessionId: 's1', amount: 3000 })).count).toBe(6);
    expect((await issueStampQr(f.db, id, 'main', 'hq', 'staff', { requestId: 'q2', sessionId: 's2', amount: 3000 })).count).toBe(3);
  });
  it('マスを減らして店だけの特典がゴールに掛かる時は、店の名前を出して断る', async () => {
    const { id } = await group();
    await saveStoreRules(f.db, 'a', 'cafe', { ...(await seat('cafe')).store.rules, rewards: [{ id: 'own', name: 'コーヒー', stamps: 5 }] }, 1);
    const small = { ...base, slotCount: 5, rewards: [{ id: 'goal', name: 'ゴール', stamps: 5 }] };
    await expect(group({ settings: small, expectedVersion: 1 }, id)).rejects.toThrow('カフェ');
  });
  it('統括が範囲を確かめている間に店が決まりを変えたら、統括の保存を止める', async () => {
    const { id } = await group();
    const batch = f.db.batch.bind(f.db); let first = true;
    f.db.batch = (async (list: D1PreparedStatement[]) => {
      if (first) { first = false; f.raw.exec("UPDATE visit_stamp_group_stores SET rules_json=json_set(rules_json,'$.amountUnit',500),version=version+1 WHERE line_account_id='cafe'"); }
      return batch(list);
    }) as typeof f.db.batch;
    await expect(group({ policy: { ...policy, minAmountUnit: 1000 }, expectedVersion: 1 }, id)).rejects.toMatchObject({ status: 409 });
  });
  it('ほかの店で押した分の番号・店員・理由と、ほかの店だけの特典は、店の口へ出さない', async () => {
    const { id } = await group({ settings: { ...base, rewards: [...base.rewards, { id: 'm', name: '本館だけ', stamps: 3, accountIds: ['main'] }] } });
    expect(JSON.stringify(await inspectStampWallet(f.db, id, 'c2', 'cafe'))).not.toMatch(/本館だけ|main/);
    await open(id, 'm1', 'main'); await open(id, 'c1', 'cafe'); await push(id, 'm1', 'main', 2); await push(id, 'c1', 'cafe', 1);
    const rows = await stampEntries(f.db, id, 'c1', 'cafe', 'c1');
    expect(rows.filter(row => row.delta === 2)).toMatchObject([{ accountId: '', actorId: null, reason: '' }]);
    expect(rows.find(row => row.delta === 1)).toMatchObject({ accountId: 'cafe', actorId: 'hq' });
  });
});

describe('店の出入り', () => {
  it('加わった日は、前のカードへ押した分も数えて、同じ店で続けて押せない', async () => {
    const day = { ...base, stampInterval: { mode: 'same_day' as const } }, old = await storeCard('main', day);
    await push(old, 'm1', 'main', 1);
    const { id } = await group(); await open(id, 'm1', 'main');
    await expect(push(id, 'm1', 'main', 1)).rejects.toMatchObject({ status: 409 });
    expect((await open(id, 'm1', 'main')).progress).toBe(1);
  });
  it('止めている間は移さずに待ち、再開したら同じ数を移す', async () => {
    const old = await storeCard('main'); await push(old, 'm1', 'main', 4);
    const { id } = await group({ active: false });
    await prepareGroupStamp(f.db, 'main', 'm1');
    expect(f.raw.prepare('SELECT COUNT(*) AS n FROM visit_stamp_transfers').get()).toEqual({ n: 0 });
    await group({ expectedVersion: 1 }, id);
    expect((await open(id, 'm1', 'main')).progress).toBe(4);
  });
  it('初めに開いた店が外れても、残った店で押印を取り消せる', async () => {
    const { id } = await group(); await open(id, 'm1', 'main'); await open(id, 'c1', 'cafe');
    await push(id, 'm1', 'main', 3); await push(id, 'c1', 'cafe', 2);
    await group({ expectedVersion: 1, stores: stores('cafe') }, id);
    const entry = (account: string) => (f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE line_account_id=? AND kind='manual' AND delta>0").get(account) as { id: string }).id;
    await reverseStampEntry(f.db, entry('cafe'), 'a', 'hq', '間違い');
    expect((await open(id, 'c1', 'cafe')).progress).toBe(3);
    await reverseStampEntry(f.db, entry('main'), 'a', 'hq', '間違い');
    expect((await open(id, 'c1', 'cafe')).progress).toBe(0);
  });
  it('同じ人が2つの店を同時に初めて開いても、1枚のまま', async () => {
    const { id } = await group();
    await Promise.all([prepareGroupStamp(f.db, 'main', 'm1'), prepareGroupStamp(f.db, 'cafe', 'c1')]);
    expect((await open(id, 'm1', 'main')).issuedCardId).toBe((await open(id, 'c1', 'cafe')).issuedCardId);
  });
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

it('共通カードに付いた来店は、店が外れた後も同じカードだけに反映し、前のカードへ二重に付けない', async () => {
  const old = await storeCard('main');
  f.raw.exec(`INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES('menu','main','M',60,0);
    INSERT INTO staff(id,line_account_id,name,display_name) VALUES('stylist','main','S','S');
    INSERT INTO bookings(id,line_account_id,friend_id,staff_id,menu_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at)
    VALUES('v','main','m1','stylist','menu','2026-12-01T01:00:00Z','2026-12-01T02:00:00Z','2026-12-01T02:00:00Z','completed',0,'2026-12-01')`);
  const { id } = await group();
  await reconcileStampVisit(f.db, 'booking', 'v');
  await open(id, 'c1', 'cafe'); await push(id, 'c1', 'cafe', 2);
  await group({ expectedVersion: 1, stores: stores('cafe') }, id);
  await reconcileStampVisit(f.db, 'booking', 'v');
  expect((await open(id, 'c1', 'cafe')).progress).toBe(3);
  expect((await stampWallet(f.db, old, 'm1', 'main')).progress).toBe(0);
  f.raw.exec("UPDATE bookings SET status='cancelled' WHERE id='v'");
  await reconcileStampVisit(f.db, 'booking', 'v');
  expect((await open(id, 'c1', 'cafe')).progress).toBe(2);
  await push(id, 'c1', 'cafe', 1);
  expect((await open(id, 'c1', 'cafe')).progress).toBe(3);
});

it('加わる前の来店を取り消しても、同じ人のカードが2枚に分かれない', async () => {
  await storeCard('cafe');
  f.raw.exec(`INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES('menu','cafe','M',60,0);
    INSERT INTO staff(id,line_account_id,name,display_name) VALUES('stylist','cafe','S','S');
    INSERT INTO bookings(id,line_account_id,friend_id,staff_id,menu_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at)
    VALUES('v','cafe','c1','stylist','menu','2026-12-01T01:00:00Z','2026-12-01T02:00:00Z','2026-12-01T02:00:00Z','completed',0,'2026-12-01')`);
  await reconcileStampVisit(f.db, 'booking', 'v');
  const { id } = await group(); await open(id, 'm1', 'main'); await push(id, 'm1', 'main', 3);
  f.raw.exec("UPDATE bookings SET status='cancelled' WHERE id='v'");
  await reconcileStampVisit(f.db, 'booking', 'v').catch(() => undefined);
  expect((await open(id, 'c1', 'cafe')).issuedCardId).toBe((await open(id, 'm1', 'main')).issuedCardId);
});

const booking = (id: string, friendId: string) => f.raw.exec(`INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES('menu','main','M',60,0);
  INSERT INTO staff(id,line_account_id,name,display_name) VALUES('st','main','S','S');
  INSERT INTO bookings(id,line_account_id,friend_id,staff_id,menu_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at)
  VALUES('${id}','main','${friendId}','st','menu','2026-12-01T01:00:00Z','2026-12-01T02:00:00Z','2026-12-01T02:00:00Z','completed',0,'2026-12-01')`);
const qrReady = () => f.raw.exec("UPDATE line_accounts SET liff_id='123-'||id; UPDATE friends SET is_following=1");
const tokenOf = (qr: { url: string }) => new URL(qr.url).searchParams.get('token')!;

it('個人情報の削除後に戻ってきた友だちは、新しいカードで始まり、押せる', async () => {
  env.CUSTOMER_DELETION_HMAC_SECRET = 'stamp-test-only-hmac-fixture-000000000000';
  const { id } = await group(); await open(id, 'm1', 'main'); await push(id, 'm1', 'main', 6);
  await deleteCustomerData({ DB: f.db } as never, { kind: 'friend_data', id: 'm1', friendId: 'm1', accountId: 'main', lineUserId: 'U1' } as never, 'hq');
  f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('m1b','musubo-scope:m1b:U1','main')");
  expect((await open(id, 'm1b', 'main')).progress).toBe(0);
  await push(id, 'm1b', 'main', 1);
  expect(await open(id, 'm1b', 'main')).toMatchObject({ progress: 1, previousCards: [] });
});
it('LINEの番号が違っても会員が同じ2人は、同時に初めて開いても1枚', async () => {
  f.raw.exec(`INSERT INTO users(id,tenant_id) VALUES('X','a'); INSERT INTO friends(id,line_user_id,line_account_id,user_id) VALUES('m9','musubo-scope:m9:U8','main','X'),('c9','musubo-scope:c9:U9','cafe','X')`);
  const { id } = await group();
  await Promise.all([prepareGroupStamp(f.db, 'main', 'm9'), prepareGroupStamp(f.db, 'cafe', 'c9')]);
  expect((await open(id, 'c9', 'cafe')).issuedCardId).toBe((await open(id, 'm9', 'main')).issuedCardId);
});
it('外れた店だけのお客さまの来店の取り消しは、店が戻った時に反映され、また押せる', async () => {
  const { id } = await group(); f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('solo','musubo-scope:s:US','main')");
  booking('v1', 'solo'); await reconcileStampVisit(f.db, 'booking', 'v1'); await push(id, 'solo', 'main', 2);
  await group({ expectedVersion: 1, stores: stores('cafe') }, id);
  f.raw.exec("UPDATE bookings SET status='cancelled' WHERE id='v1'");
  await processVisitStampQueue({ DB: f.db } as never);
  await group({ expectedVersion: 2 }, id);
  await processVisitStampQueue({ DB: f.db } as never);
  expect((await open(id, 'solo', 'main')).progress).toBe(2);
  await push(id, 'solo', 'main', 1);
  expect((await open(id, 'solo', 'main')).progress).toBe(3);
});
it('LINEの番号だけで結ばれた人が店員のQRを読んでも、店員とお客さまの両方に結果が出る', async () => {
  qrReady();
  const { id } = await group(); await open(id, 'm1', 'main'); await open(id, 'c1', 'cafe');
  const qr = await issueStampQr(f.db, id, 'cafe', 'hq', 'staff', { requestId: 'q1', sessionId: 's1', count: 1 });
  expect(await redeemStampQr(f.db, 'cafe', 'c1', tokenOf(qr), 'rq1')).toMatchObject({ status: 'success', awarded: 1 });
  expect(await redeemStampQr(f.db, 'cafe', 'c1', tokenOf(qr), 'rq1')).toMatchObject({ status: 'success', alreadyCounted: true });
  expect((await stampQrStatus(f.db, qr.id, 'cafe', 'hq')).result).toMatchObject({ status: 'success', awarded: 1 });
});
it('店が決まりを変えると、前に出した店員のQRでは押せず、次のQRへ替えられる', async () => {
  qrReady();
  const { id } = await group({ settings: { ...base, mode: 'amount' } }); await open(id, 'c1', 'cafe');
  const qr = await issueStampQr(f.db, id, 'cafe', 'hq', 'staff', { requestId: 'q1', sessionId: 's1', amount: 3000 });
  const { store } = (await readStoreGroupCard(f.db, 'a', 'cafe'))!;
  await saveStoreRules(f.db, 'a', 'cafe', { ...store.rules, amountUnit: 500 }, store.version);
  expect(await redeemStampQr(f.db, 'cafe', 'c1', tokenOf(qr), 'rq1')).toMatchObject({ status: 'invalid', reason: 'expired' });
  const next = await issueStampQr(f.db, id, 'cafe', 'hq', 'staff', { requestId: 'q2', sessionId: 's1', previousQrId: qr.id, amount: 3000 });
  expect(await redeemStampQr(f.db, 'cafe', 'c1', tokenOf(next), 'rq2')).toMatchObject({ status: 'success', awarded: 6 });
});
it('項目が抜けた店の決まりは受けず、省ける項目は店の初めの値で埋める', async () => {
  await group({ settings: { ...base, mode: 'amount' }, policy: { ...policy, allowVisitMode: false } });
  const { store } = (await readStoreGroupCard(f.db, 'a', 'cafe'))!, { mode: _mode, ...noMode } = store.rules, { receiptBonus: _bonus, ...noBonus } = store.rules;
  await expect(saveStoreRules(f.db, 'a', 'cafe', { ...noMode, amountUnit: 1 } as never, 1)).rejects.toMatchObject({ status: 400 });
  await expect(saveStoreRules(f.db, 'a', 'cafe', { rewards: [] } as never, 1)).rejects.toMatchObject({ status: 400 });
  expect((await saveStoreRules(f.db, 'a', 'cafe', noBonus, 1)).rules.receiptBonus).toBe(0);
});
describe('ランクのある共通カードの店の決まり', () => {
  const ranks = async (gold = base) => { const top = await group({ stores: [], name: 'ゴールド', settings: gold }); await group({ settings: { ...base, completion: 'next_card', nextCardId: top.id, upgradeAfterGoals: 1 } }); return top.id; };
  const five = { ...base, slotCount: 5, rewards: [{ id: 'g', name: 'ゴール', stamps: 5 }] };
  it('店だけの特典は、いちばんマスの少ないランクのゴールより前だけ', async () => {
    await ranks(five);
    const { store } = (await readStoreGroupCard(f.db, 'a', 'cafe'))!, own = (stamps: number) => ({ ...store.rules, rewards: [{ id: 'own', name: 'コーヒー', stamps }] });
    await expect(saveStoreRules(f.db, 'a', 'cafe', own(7), 1)).rejects.toMatchObject({ status: 400, message: '店だけの特典は、どのランクでもゴールより前のマスに付けてください' });
    await saveStoreRules(f.db, 'a', 'cafe', own(3), 1);
  });
  it('店の特典より短いランクは足せない', async () => {
    const root = await group(), top = await group({ stores: [], name: 'ゴールド', settings: five });
    const { store } = (await readStoreGroupCard(f.db, 'a', 'cafe'))!;
    await saveStoreRules(f.db, 'a', 'cafe', { ...store.rules, rewards: [{ id: 'own', name: 'コーヒー', stamps: 7 }] }, 1);
    await expect(group({ expectedVersion: 1, settings: { ...base, completion: 'next_card', nextCardId: top.id, upgradeAfterGoals: 1 } }, root.id)).rejects.toMatchObject({ status: 422 });
  });
  it('統括が上のランクの画面から範囲を狭めるのと同時に、店が範囲の外の決まりを保存しても通さない', async () => {
    const top = await ranks(), { store } = (await readStoreGroupCard(f.db, 'a', 'cafe'))!, batch = f.db.batch.bind(f.db);
    let armed = true;
    f.db.batch = (async (statements: D1PreparedStatement[]) => {
      if (armed) { armed = false; const { v } = f.raw.prepare('SELECT version v FROM visit_stamp_cards WHERE COALESCE(series_id,id)=? AND is_current=1').get(top) as { v: number };
        await group({ name: 'ゴールド', policy: { ...policy, minAmountUnit: 1000 }, expectedVersion: v }, top); }
      return batch(statements);
    }) as typeof f.db.batch;
    await expect(saveStoreRules(f.db, 'a', 'cafe', { ...store.rules, mode: 'amount', amountUnit: 500 }, store.version)).rejects.toMatchObject({ status: 409 });
  });
});

describe('共通カードへ移した後に、移す前の記録を訂正する', () => {
  const entryOf = (friendId: string, delta: number) => (f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE friend_id=? AND kind='manual' AND delta=? ORDER BY rowid DESC").get(friendId, delta) as { id: string }).id;
  const undo = (entryId: string) => reverseStampEntry(f.db, entryId, 'a', 'hq', '押し間違い');
  it('押し間違いを取り消すと、共通カードの数も同じだけ1回だけ減り、ほかの店で押した分は残る', async () => {
    const old = await storeCard('main'); await push(old, 'm1', 'main', 3); await push(old, 'm1', 'main', 2);
    const { id } = await group(); await open(id, 'm1', 'main'); await open(id, 'c1', 'cafe'); await push(id, 'c1', 'cafe', 2);
    expect((await open(id, 'm1', 'main')).progress).toBe(7);
    await undo(entryOf('m1', 2));
    expect((await open(id, 'm1', 'main')).progress).toBe(5);
    await expect(undo(entryOf('m1', 2))).resolves.toBeTruthy();
    expect((await open(id, 'c1', 'cafe')).progress).toBe(5);
    await undo(entryOf('m1', 3));
    expect((await open(id, 'c1', 'cafe')).progress).toBe(2);
    await push(id, 'm1', 'main', 1);
    expect((await open(id, 'm1', 'main')).progress).toBe(3);
  });
  it('共通カードが満了して次のカードへ進んだ後でも、移した分だけを減らす', async () => {
    const old = await storeCard('main'); await push(old, 'm1', 'main', 4); await push(old, 'm1', 'main', 2);
    const { id } = await group(); await open(id, 'm1', 'main'); await push(id, 'm1', 'main', 7);
    const total = async () => { const wallet = await open(id, 'm1', 'main'); return wallet.progress! + (wallet.previousCards ?? []).reduce((sum, card) => sum + card.progress!, 0); };
    expect(await total()).toBe(13);
    await undo(entryOf('m1', 2));
    expect(await total()).toBe(11);
  });
  it('移す前の取り消しでは減らさない。移した記録そのものの取り消しとも、二重に動かさない', async () => {
    const old = await storeCard('main'); await push(old, 'm1', 'main', 3); await push(old, 'm1', 'main', 2); await undo(entryOf('m1', 2));
    const { id } = await group();
    expect((await open(id, 'm1', 'main')).progress).toBe(3);
    const moved = f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key LIKE 'transfer:%'").get() as { id: string };
    await undo(moved.id);
    expect((await open(id, 'm1', 'main')).progress).toBe(0);
    await undo(entryOf('m1', 3));
    expect((await open(id, 'm1', 'main')).progress).toBe(0);
  });
  it('来店の取り消しで減らし、来店に戻すと同じだけ戻す。何度くり返しても増えない', async () => {
    await storeCard('main'); booking('v1', 'm1'); await reconcileStampVisit(f.db, 'booking', 'v1');
    const { id } = await group(); await open(id, 'm1', 'main'); await push(id, 'm1', 'main', 2);
    for (const [state, count] of [['cancelled', 2], ['completed', 3], ['cancelled', 2], ['completed', 3]] as const) {
      f.raw.exec(`UPDATE bookings SET status='${state}' WHERE id='v1'`);
      await reconcileStampVisit(f.db, 'booking', 'v1'); await reconcileStampVisit(f.db, 'booking', 'v1');
      expect((await open(id, 'm1', 'main')).progress).toBe(count);
    }
  });
  it('上のランクで始まった人も、カフェの分を残して、移した分だけを減らす', async () => {
    const oldGold = await storeCard('main'), old = await storeCard('main', { ...base, completion: 'next_card', nextCardId: oldGold, upgradeAfterGoals: 1 });
    await push(old, 'm1', 'main', 10); await push(old, 'm1', 'main', 4); await push(old, 'm1', 'main', 1);
    const gold = await group({ stores: [], name: 'ゴールド' }), root = await group({ settings: { ...base, completion: 'next_card', nextCardId: gold.id, upgradeAfterGoals: 1 } });
    await open(root.id, 'c1', 'cafe'); await push(root.id, 'c1', 'cafe', 2);
    expect(await open(root.id, 'm1', 'main')).toMatchObject({ cardId: gold.id, progress: 7 });
    await undo(entryOf('m1', 4));
    expect(await open(root.id, 'c1', 'cafe')).toMatchObject({ cardId: gold.id, progress: 3 });
  });
  it('共通カードへの反映だけが止まっても、次に開いた時に続きを行う', async () => {
    const old = await storeCard('main'); await push(old, 'm1', 'main', 3); await push(old, 'm1', 'main', 2);
    const { id } = await group(); await open(id, 'm1', 'main');
    f.raw.exec('UPDATE visit_stamp_transfers SET operation_id=operation_id||\'x\'');
    await undo(entryOf('m1', 2));
    f.raw.exec("UPDATE visit_stamp_transfers SET operation_id=substr(operation_id,1,length(operation_id)-1)");
    expect((await open(id, 'm1', 'main')).progress).toBe(3);
  });
  it('店が外れている間の取り消しでも、残った店のお客さまのカードから減る', async () => {
    const old = await storeCard('main'); await push(old, 'm1', 'main', 3); await push(old, 'm1', 'main', 2);
    const { id } = await group(); await open(id, 'm1', 'main'); await open(id, 'c1', 'cafe');
    await group({ expectedVersion: 1, stores: stores('cafe') }, id);
    await undo(entryOf('m1', 2));
    expect((await open(id, 'c1', 'cafe')).progress).toBe(3);
  });
  it('店が外れている間の取り消しは、また加わった時に共通カードへ届く', async () => {
    const old = await storeCard('main'); await push(old, 'm1', 'main', 5);
    const { id } = await group(); await open(id, 'm1', 'main');
    await group({ expectedVersion: 1, stores: [] }, id);
    await undo(entryOf('m1', 5));
    await group({ expectedVersion: 2, stores: stores('main') }, id);
    expect((await open(id, 'm1', 'main')).progress).toBe(0);
    expect((await open(id, 'm1', 'main')).progress).toBe(0);
    await push(id, 'm1', 'main', 2);
    expect((await open(id, 'm1', 'main')).progress).toBe(2);
  });
  it('数を移さない形でまた加わった時も、前に移した分の取り消しを拾う', async () => {
    const old = await storeCard('main'); await push(old, 'm1', 'main', 3); await push(old, 'm1', 'main', 2);
    const { id } = await group(); await open(id, 'm1', 'main');
    await group({ expectedVersion: 1, stores: [] }, id);
    await undo(entryOf('m1', 2));
    await group({ expectedVersion: 2, stores: [{ accountId: 'main', transferMode: 'zero' }] }, id);
    expect((await open(id, 'm1', 'main')).progress).toBe(3);
  });
  it('0個で移した後に来店へ戻すと、その分が載る。くり返しても、同時に来ても、増えすぎない', async () => {
    await storeCard('main'); booking('v1', 'm1'); await reconcileStampVisit(f.db, 'booking', 'v1');
    const set = async (state: string) => { f.raw.exec(`UPDATE bookings SET status='${state}' WHERE id='v1'`); await reconcileStampVisit(f.db, 'booking', 'v1'); };
    await set('cancelled');
    const { id } = await group();
    expect((await open(id, 'm1', 'main')).progress).toBe(0);
    for (const [state, count] of [['completed', 1], ['cancelled', 0], ['completed', 1]] as const) {
      await set(state); await Promise.allSettled([open(id, 'm1', 'main'), open(id, 'm1', 'main')]);
      expect((await open(id, 'm1', 'main')).progress).toBe(count);
    }
    await push(id, 'm1', 'main', 2);
    expect((await open(id, 'm1', 'main')).progress).toBe(3);
  });
  it('一部を取り消してから移し、その来店を戻すと、移した数より多くなった分も載る', async () => {
    const old = await storeCard('main'); await push(old, 'm1', 'main', 3); booking('v1', 'm1'); await reconcileStampVisit(f.db, 'booking', 'v1');
    const set = async (state: string) => { f.raw.exec(`UPDATE bookings SET status='${state}' WHERE id='v1'`); await reconcileStampVisit(f.db, 'booking', 'v1'); };
    await set('cancelled');
    const { id } = await group();
    expect((await open(id, 'm1', 'main')).progress).toBe(3);
    await undo(entryOf('m1', 3));
    expect((await open(id, 'm1', 'main')).progress).toBe(0);
    for (const [state, count] of [['completed', 1], ['cancelled', 0], ['completed', 1]] as const) {
      await set(state);
      expect((await open(id, 'm1', 'main')).progress).toBe(count);
    }
  });
  it('0個で移した店が外れている間に来店へ戻しても、また加わると載る', async () => {
    await storeCard('main'); booking('v1', 'm1'); await reconcileStampVisit(f.db, 'booking', 'v1');
    const set = async (state: string) => { f.raw.exec(`UPDATE bookings SET status='${state}' WHERE id='v1'`); await reconcileStampVisit(f.db, 'booking', 'v1'); };
    await set('cancelled');
    const { id } = await group(); await open(id, 'm1', 'main');
    await group({ expectedVersion: 1, stores: [] }, id);
    await set('completed');
    await group({ expectedVersion: 2, stores: stores('main') }, id);
    expect((await open(id, 'm1', 'main')).progress).toBe(1);
    expect((await open(id, 'm1', 'main')).progress).toBe(1);
  });
});

it('読み取りをまとめても共通カードの店舗別QRと特典使用は二重にならず数が残る', async () => {
  qrReady();
  const { id } = await group({ settings: { ...base, mode: 'amount' } });
  const { store } = (await readStoreGroupCard(f.db, 'a', 'cafe'))!;
  await saveStoreRules(f.db, 'a', 'cafe', { ...store.rules, amountUnit: 500 }, store.version);
  await open(id, 'c1', 'cafe');
  const db = stampReadScope(f.db);
  const qr = await issueStampQr(db, id, 'cafe', 'hq', 'staff', { requestId: 'shared-q', sessionId: 'shared-s', amount: 3000 });
  expect(qr.count).toBe(6);
  expect(await redeemStampQr(db, 'cafe', 'c1', tokenOf(qr), 'shared-r')).toMatchObject({ status: 'success', awarded: 6 });
  expect(await redeemStampQr(db, 'cafe', 'c1', tokenOf(qr), 'shared-r')).toMatchObject({ status: 'success', alreadyCounted: true });
  expect(await redeemStampQr(db, 'cafe', 'c2', tokenOf(qr), 'other-r')).toMatchObject({ status: 'invalid', reason: 'used' });
  const wallet = await stampWallet(db, id, 'c1', 'cafe');
  const offer = await offerStampReward(db, id, 'c1', 'cafe', 'five', 'shared-o', wallet.issuedCardId);
  await useStampReward(db, offer.id, 'c1', 'cafe', 'hq', '1234');
  await expect(useStampReward(db, offer.id, 'c1', 'cafe', 'hq', '1234')).rejects.toMatchObject({ status: 409 });
  expect(await stampWallet(db, id, 'c1', 'cafe')).toMatchObject({ progress: 6, issuedCardId: wallet.issuedCardId });
  expect(status(await stampWallet(db, id, 'c1', 'cafe'), 5)).toBe('used');
  expect((await open(id, 'm1', 'main')).progress).toBe(6);
  expect((await open(id, 'c2', 'cafe')).progress).toBe(0);
});
