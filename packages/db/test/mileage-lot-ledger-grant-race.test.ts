/**
 * 付与の山を作る口（自動の付与・手の調整で足す・確定待ちの確定）が、同時の確定や本人統合と重なっても、
 * 台帳の合計 ＝ 山の合計 − 引けずにまだ埋まっていない量 がそろい、使える量が画面の残高を超えないことを守る。
 * 手の調整で減らす時は、期限を時刻として比べて近い順に減らす。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { grantLotWrite } from '../src/mileage/reversal-lots.js';
import { createLotWorld, interruptBatchOnce, interruptReadOnce, type LotWorld } from './mileage-lot-fixture.js';

let w: LotWorld;
beforeEach(() => { w = createLotWorld(); });
afterEach(() => w.sqlite.close());

const books = () => ({ ledger: w.ledger(), lots: w.lots() - w.uncovered(), broken: w.brokenLots() });

describe('確定待ちの付与を同時に確定する', () => {
  it('負けた確定は、あとから増えた引けなかった分の印を動かさず、次の付与がその分を埋める', async () => {
    const pending = await w.pendingFor('fa-1', 100);
    // 遅れた確定が引けなかった分を読む直前に、先の確定・交換・取消を済ませる。
    const late = interruptReadOnce(w.db, /JOIN mileage_grant_lots AS sl/, async () => {
      await w.confirm(pending.id);
      await w.redeem(100);
      const other = await w.grant(100, 2);
      await w.redeem(100);
      await w.cancelByRule(other);
    });

    const result = await w.confirm(pending.id, late);

    expect(result.alreadyConfirmed).toBe(true);
    expect({ ...books(), uncovered: w.uncovered() }).toEqual({ ledger: -100, lots: -100, broken: [], uncovered: 100 });
    await w.grant(100, 3);
    expect({ ...books(), uncovered: w.uncovered() }).toEqual({ ledger: 0, lots: 0, broken: [], uncovered: 0 });
    expect((await w.usableWithinDisplay()).ok).toBe(true);
  });
});

describe('付与の山の書き換えは、勝った呼び出しだけが動かす', () => {
  it('台帳を書けなかった呼び出しの書き換えは、まだ減っていない山も、引けなかった分の印も動かさない', async () => {
    const g = await w.grant(50, 1);
    await w.redeem(50);
    await w.cancelByRule(g);
    // 同じ確定待ちの山を、別の呼び出しがもう作った形（まだ1マイルも減っていない）。
    const pending = await w.pendingFor('fa-1', 100);
    w.sqlite.prepare(`INSERT INTO mileage_grant_lots (ledger_entry_id, program_id, beneficiary_key, original_amount, remaining_amount, available_at)
      VALUES (?, 'default', 'user:user-1', 100, 100, '2026-09-10T00:00:00.000+09:00')`).run(pending.id);
    const before = { lot: w.lot(pending.id), uncovered: w.uncovered() };

    const lots = await grantLotWrite(w.db, {
      lotId: pending.id, programId: 'default', amount: 100, beneficiaryUserId: 'user-1', beneficiaryFriendId: 'fa-1',
      won: { sql: '0 = 1', binds: [] },
    });
    expect(lots.statements.length).toBeGreaterThan(0);
    await w.db.batch(lots.statements);

    expect({ lot: w.lot(pending.id), uncovered: w.uncovered() }).toEqual(before);
    expect(before.uncovered).toBe(50);
  });
});

describe('付与と本人統合が重なる', () => {
  /** 統合先の本人に引けなかった分がある（A1）か、友だち側にある（A2）か。 */
  const scenarios = {
    統合先に引けなかった分: { target: 'user-1', seed: async () => { const g = await w.grant(50, 1); await w.redeem(50); await w.cancelByRule(g); } },
    友だち側に引けなかった分: { target: 'user-2', seed: async () => { const g = await w.grantTo('fa-2', 50, 1); await w.redeemAs('fa-2', 50); await w.cancelByRule(g); } },
  } as const;
  const entries = {
    自動の付与: async () => (on: D1Database) => w.grantTo('fa-2', 100, 5, undefined, on),
    手の調整で足す: async () => (on: D1Database) => w.adjustAs('fa-2', 100, on),
    確定待ちの確定: async () => { const pending = await w.pendingFor('fa-2', 100); return (on: D1Database) => w.confirm(pending.id, on); },
  } as const;
  const orders = ['統合が先', '統合が途中', '統合が後'] as const;
  const cases = (Object.keys(scenarios) as Array<keyof typeof scenarios>).flatMap((scenario) =>
    (Object.keys(entries) as Array<keyof typeof entries>).flatMap((entry) => orders.map((order) => [scenario, entry, order] as const)));

  it.each(cases)('%s・%s・%s でも、台帳と山がそろい、使える量が画面の残高を超えない', async (scenario, entry, order) => {
    const { target, seed } = scenarios[scenario];
    await seed();
    const run = await entries[entry]();
    const link = () => w.link('fa-2', target);

    if (order === '統合が先') { await link(); await run(w.db); }
    if (order === '統合が途中') await run(interruptBatchOnce(w.db, link));
    if (order === '統合が後') { await run(w.db); await link(); }

    expect(w.n(`SELECT COUNT(*) AS n FROM friends WHERE id = 'fa-2' AND user_id = ?`, target)).toBe(1);
    // 付与の100は引けなかった50より多いので、どの順番でも埋まり切る。
    expect({ ...books(), uncovered: w.uncovered() }).toEqual({ ledger: w.ledger(), lots: w.ledger(), broken: [], uncovered: 0 });
    for (const friendId of ['fa-1', 'fa-2']) expect((await w.usableWithinDisplay(friendId)).ok, friendId).toBe(true);
  });
});

describe('手の調整で減らす順番', () => {
  it('UTC 表記と日本時間の表記が混ざっても、期限の近い山から減らす', async () => {
    const later = await w.grant(50, 1, '2028-01-01T00:00:00.000Z');
    const earlier = await w.grant(50, 2, '2028-01-01T08:00:00.000+09:00');
    await w.adjust(-30);
    expect([w.lot(earlier.id).remaining, w.lot(later.id).remaining]).toEqual([20, 50]);
  });

  it('期限が読めない山は、交換と同じく使えない山として減らさない', async () => {
    const unreadable = await w.grant(50, 1, 'not-a-date');
    const plain = await w.grant(50, 2);
    await w.adjust(-30);
    expect([w.lot(unreadable.id).remaining, w.lot(plain.id).remaining]).toEqual([50, 20]);
  });
});
