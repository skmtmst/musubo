import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { countD1Calls } from '../test-utils/d1-call-counter.js';
import { createSwitchFixture, projectedAndActual, slotSettings, walletShape, type SwitchFixture } from '../test-utils/visit-stamp-switch-fixture.js';
import { grantStamps, inspectStampWallet, stampWallet } from './visit-stamps.js';
import { LEGACY_TRANSFER_PAGES_PER_TOUCH } from './visit-stamp-awards.js';

let fx: SwitchFixture;
beforeEach(async () => { fx = await createSwitchFixture(); });
afterEach(() => { fx.f.raw.close(); });

const issuedTotal = (friendId: string) =>
  (fx.f.raw.prepare(`SELECT COALESCE(SUM(i.progress),0) n FROM visit_stamp_issued_cards i JOIN visit_stamp_series_members m ON m.id=i.member_id WHERE m.friend_id=?`).get(friendId) as { n: number }).n;
const pendingCount = () => (fx.f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_award_operations WHERE status='pending'").get() as { n: number }).n;

describe('旧カードの残りが多い人の最初の接触', () => {
  it('分けて移す必要がある残りでも、最初の読取で最後まで移し、計算して見せた値と同じになる', async () => {
    fx.friend('many');
    const card = await fx.legacyCard('小さなカード', slotSettings(5));
    await fx.grant(card, 'many', 96);
    await fx.upgrade();
    const { projected, actual } = await projectedAndActual(fx, card, 'many');
    expect(actual).toEqual(projected);
    expect(issuedTotal('many')).toBe(96);
    expect(pendingCount()).toBe(0);
  });

  it('最初の接触が押印でも失敗を見せず、移した後に1回だけ押す', async () => {
    fx.friend('many');
    const card = await fx.legacyCard('小さなカード', slotSettings(5));
    await fx.grant(card, 'many', 96);
    await fx.upgrade();
    const before = walletShape(await inspectStampWallet(fx.f.db, card, 'many', 'shop'));
    const after = await fx.grant(card, 'many', 3, 'visit-after-switch');
    expect(after.progress).toBe(((before.progress ?? 0) + 3) % 5 || 5);
    expect(issuedTotal('many')).toBe(99);
    const again = await fx.grant(card, 'many', 3, 'visit-after-switch');
    expect(again.progress).toBe(after.progress);
    expect(issuedTotal('many')).toBe(99);
  });

  it('1回の接触で進める引継は決めた回数で止まり、読み書きの回数と1回の書き込みの文の数が上限に収まる', async () => {
    fx.friend('huge');
    const card = await fx.legacyCard('大きなカード', slotSettings(20));
    await fx.grant(card, 'huge', 10000);
    await fx.grant(card, 'huge', 10000);
    await fx.upgrade();
    const counter = countD1Calls(fx.f.db);
    await expect(stampWallet(counter.db, card, 'huge', 'shop')).rejects.toMatchObject({ status: 409, code: 'operation_pending' });
    const statementsPerBatch = counter.queries.filter(q => q.includes(' | ')).map(q => q.split(' | ').length);
    expect(Math.max(...statementsPerBatch)).toBeLessThanOrEqual(76);
    expect(counter.count).toBeLessThanOrEqual(80 * LEGACY_TRANSFER_PAGES_PER_TOUCH);
    // Workers Free の1回の起動の上限 1,000 回の内側に、画面の読み込みの分を残す。
    expect(counter.count).toBeLessThanOrEqual(800);
    expect(pendingCount()).toBe(1);
    expect(issuedTotal('huge')).toBeLessThan(20000);
  });

  it('20マスで5,000個（250枚分）の人は、最初の1回の表示で移し終わる', async () => {
    fx.friend('many');
    const card = await fx.legacyCard('大きなカード', slotSettings(20));
    await fx.grant(card, 'many', 5000);
    await fx.upgrade();
    await stampWallet(fx.f.db, card, 'many', 'shop');
    expect(pendingCount()).toBe(0);
    expect(issuedTotal('many')).toBe(5000);
  });

  it('上限を超える極端な残りでも押印は受けて引継の後ろに並べ、次の接触で続きから進み、二重に移さない', async () => {
    fx.friend('huge');
    const card = await fx.legacyCard('小さなカード', slotSettings(2));
    await fx.grant(card, 'huge', 3000);
    await fx.upgrade();
    const projected = walletShape(await inspectStampWallet(fx.f.db, card, 'huge', 'shop'));
    // 押印は受けて引継の後ろに並べるが、途中の数を本当の数として返さず「処理中」で返す。
    await expect(fx.grant(card, 'huge', 1, 'visit-during-transfer')).rejects.toMatchObject({ status: 409, code: 'operation_pending' });
    expect(fx.f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE idempotency_key='visit-during-transfer'").get()).toEqual({ n: 1 });
    expect(pendingCount()).toBeGreaterThan(0);
    await expect(fx.grant(card, 'huge', 1, 'visit-during-transfer')).rejects.toMatchObject({ status: 409, code: 'operation_pending' });
    expect(fx.f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE idempotency_key='visit-during-transfer'").get()).toEqual({ n: 1 });
    for (let touch = 0; touch < 200 && pendingCount() > 0; touch++) {
      await stampWallet(fx.f.db, card, 'huge', 'shop').catch(error => expect(error).toMatchObject({ status: 409, code: 'operation_pending' }));
    }
    expect(pendingCount()).toBe(0);
    expect(issuedTotal('huge')).toBe(3001);
    const done = walletShape(await stampWallet(fx.f.db, card, 'huge', 'shop'));
    expect(done.ordinal).toBe((projected.ordinal ?? 0) + (projected.progress === 2 ? 1 : 0));
  });

  it('移す途中で書き込みが落ちても、次の接触で続きから進み、二重に移さない', async () => {
    fx.friend('many');
    const card = await fx.legacyCard('小さなカード', slotSettings(5));
    await fx.grant(card, 'many', 300);
    await fx.upgrade();
    const projected = walletShape(await inspectStampWallet(fx.f.db, card, 'many', 'shop'));
    const original = fx.f.db.batch.bind(fx.f.db);
    let calls = 0;
    (fx.f.db as { batch: D1Database['batch'] }).batch = (statements => {
      calls += 1;
      if (calls === 3) return Promise.reject(new Error('D1_ERROR: network connection lost'));
      return original(statements);
    }) as D1Database['batch'];
    await expect(stampWallet(fx.f.db, card, 'many', 'shop')).rejects.toThrow();
    (fx.f.db as { batch: D1Database['batch'] }).batch = original;
    expect(walletShape(await stampWallet(fx.f.db, card, 'many', 'shop'))).toEqual(projected);
    expect(issuedTotal('many')).toBe(300);
  });
});

describe('移す時の種類の上がり方', () => {
  async function tiers(receiptBonus = 0) {
    const silver = await fx.legacyCard('シルバー', slotSettings(5, { tier: 'silver', receiptBonus }));
    const normal = await fx.legacyCard('ノーマル', slotSettings(5, { tier: 'normal', completion: 'next_card', nextCardId: silver, upgradeAfterGoals: 1 }));
    return { silver, normal };
  }

  it('最後の種類で溢れた人の前のカードの並びは、計算値と実物で同じ', async () => {
    fx.friend('overflow');
    const { normal } = await tiers();
    await fx.grant(normal, 'overflow', 42);
    await fx.upgrade();
    const { projected, actual } = await projectedAndActual(fx, normal, 'overflow');
    expect(actual.previous).toEqual(projected.previous);
    expect(actual).toEqual(projected);
    expect(actual.previous.length).toBeGreaterThan(2);
  });

  it('移す処理で上の種類へ上がる人には受け取りボーナスを付けず、計算値もそろう', async () => {
    fx.friend('moved');
    const { normal } = await tiers(3);
    await fx.grant(normal, 'moved', 7);
    await fx.upgrade();
    const { projected, actual } = await projectedAndActual(fx, normal, 'moved');
    expect(actual).toEqual(projected);
    expect(actual.progress).toBe(2);
    expect(fx.f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE idempotency_key='@receipt-bonus' AND delta>0").get()).toEqual({ n: 0 });
  });

  it('移した後に普通の来店で上がった時は、受け取りボーナスを今までどおり付ける', async () => {
    fx.friend('later');
    const { normal } = await tiers(3);
    await fx.grant(normal, 'later', 3);
    await fx.upgrade();
    expect((await stampWallet(fx.f.db, normal, 'later', 'shop')).progress).toBe(3);
    const after = await grantStamps(fx.f.db, { cardId: normal, friendId: 'later', accountId: 'shop', count: 4, kind: 'manual', reason: '来店', actorId: 'staff', requestId: 'later-visit' });
    expect(after.progress).toBe(2 + 3);
  });
});
