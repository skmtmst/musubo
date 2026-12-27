/**
 * 付与の取消でほかの山が足りず引けなかった量（台帳だけが少ない分）を、あとから来た付与・返却で先に埋めること、
 * 本人統合をまたぐ返却・旧処理の中断からの回復でも山と台帳がずれないこと、
 * 交換の予約が画面の残高を超えて通らないことを守る。
 * 見る式は「使える量 ≤ 画面の残高（負なら0）」と「交換で画面の残高が負にならない」。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { postMileageEntry } from '../src/mileage/index.js';
import { linkFriendToUser } from '../src/users.js';
import { confirmPendingMileageEntry } from '../src/mileage/approvals.js';
import { MileageRewardError, recoverIncompleteMileageRefunds } from '../src/mileage/rewards.js';
import { createLotWorld, EXPIRED, interruptBatchAt, interruptBatchOnce, type LotWorld } from './mileage-lot-fixture.js';

let w: LotWorld;
beforeEach(() => { w = createLotWorld(); });
afterEach(() => w.sqlite.close());

const balanced = () => ({ ledger: w.ledger(), lots: w.lots() - w.uncovered(), broken: w.brokenLots() });

/** 交換が断られることを確かめ、そのあとも画面の残高が負になっていないことを返す。 */
async function refusedWithoutNegative(miles: number, friendId = 'fa-1') {
  let code: string | null = null;
  try { await w.redeemAs(friendId, miles); } catch (error) {
    if (!(error instanceof MileageRewardError)) throw error;
    code = error.code;
  }
  return { refused: code !== null, displayNotNegative: (await w.display(friendId)) >= 0 };
}

describe('引き直しで足りない時に、読んだ後で使える山が増えた', () => {
  it('スタッフの取消の間に新しい付与が来ても、引けなかった分にせず、その付与の山から引き直す', async () => {
    const a = await w.grant(50, 1);
    await w.redeem(50);
    let b: { id: string } | null = null;
    await w.revoke(a.id, interruptBatchOnce(w.db, async () => { b = await w.grant(100, 2); }));
    expect(w.lot(b!.id)).toEqual({ remaining: 50, status: 'available' });
    expect({ ...balanced(), uncovered: w.uncovered() }).toEqual({ ledger: 50, lots: 50, broken: [], uncovered: 0 });
    expect((await w.usableWithinDisplay()).ok).toBe(true);
  });

  it('取消の条件の間に別の交換の返却で山が戻っても、その山から引き直す', async () => {
    const a = await w.grant(50, 1);
    const b = await w.grant(50, 2);
    await w.redeem(50);
    const second = await w.redeem(50);
    await w.cancelByRule(a, interruptBatchOnce(w.db, () => w.refund(second)));
    expect(w.lot(b.id)).toEqual({ remaining: 0, status: 'exhausted' });
    expect({ ...balanced(), uncovered: w.uncovered() }).toEqual({ ledger: 0, lots: 0, broken: [], uncovered: 0 });
  });
});

describe('引けなかった分が残っている時に、ほかの交換の返却や新しい付与が来た', () => {
  it('生きている山へ戻す返却は、先に引けなかった分を埋め、画面の残高より多くは交換できない', async () => {
    const a = await w.grant(100, 1);
    const b = await w.grant(100, 2);
    await w.redeem(100);
    const second = await w.redeem(50);
    await w.cancelByRule(a);
    expect(w.uncovered()).toBe(50);
    await w.refund(second);
    expect(w.lot(b.id)).toEqual({ remaining: 0, status: 'exhausted' });
    expect({ ...balanced(), uncovered: w.uncovered() }).toEqual({ ledger: 0, lots: 0, broken: [], uncovered: 0 });
    await w.grant(50, 3, EXPIRED);
    expect(await w.usableWithinDisplay()).toEqual({ usable: 0, display: 0, ok: true });
    expect(await refusedWithoutNegative(50)).toEqual({ refused: true, displayNotNegative: true });
  });

  it.each([
    ['自動の付与', (amount: number) => w.grant(amount, 5)],
    ['手の調整で足す', async (amount: number) => (await w.adjust(amount)).entry],
    ['確定待ちの付与の確定', async (amount: number) => {
      const pending = await postMileageEntry(w.db, {
        beneficiaryUserId: 'user-1', beneficiaryFriendId: 'fa-1', entryType: 'grant', status: 'pending', amount,
        reason: '確定待ち', source: 'test', sourceEventId: `p${amount}`, idempotencyKey: `test:pending:${amount}`,
      });
      return (await confirmPendingMileageEntry(w.db, {
        entryId: pending.id, lineAccountId: 'acc-a', staffId: 'staff-1', staffName: '担当者', reason: '確かめた',
      })).entry;
    }],
  ])('%sの山は、先に引けなかった分を埋めた残りだけ使える', async (_name, give) => {
    const a = await w.grant(100, 1);
    await w.redeem(100);
    await w.cancelByRule(a);
    expect(w.uncovered()).toBe(100);
    const small = await give(30);
    expect(w.lot(small.id)).toEqual({ remaining: 0, status: 'exhausted' });
    expect(await w.usableWithinDisplay()).toEqual({ usable: 0, display: -70, ok: true });
    const big = await give(100);
    expect(w.lot(big.id)).toEqual({ remaining: 30, status: 'available' });
    expect({ ...balanced(), uncovered: w.uncovered() }).toEqual({ ledger: 30, lots: 30, broken: [], uncovered: 0 });
    expect(await w.usableWithinDisplay()).toEqual({ usable: 30, display: 30, ok: true });
  });

  it('付与の読み取りと書き込みの間に取消で引けなかった分ができても、その分を埋めてから山を作る', async () => {
    const a = await w.grant(100, 1);
    await w.redeem(100);
    const fresh = await w.grant(60, 2, undefined, interruptBatchOnce(w.db, () => w.cancelByRule(a)));
    // 付与が先に書けた時は取消が新しい山から引き直し、取消が先に書けた時は付与が引けなかった分を埋める。どちらでも同じ量になる。
    expect(w.lot(fresh.id).remaining).toBe(0);
    expect({ ...balanced(), uncovered: w.uncovered() }).toEqual({ ledger: -40, lots: -40, broken: [], uncovered: 40 });
    expect((await w.usableWithinDisplay()).ok).toBe(true);
  });
});

describe('引けなかった分を埋めた後に、取消済みの付与の交換が返された', () => {
  it('新しい付与の山が代わりに埋めていた分は、その付与の山へ戻す（お客さまが損をしない）', async () => {
    const a = await w.grant(100, 1);
    const redemption = await w.redeem(100);
    await w.cancelByRule(a);
    const fresh = await w.grant(100, 2);
    expect(w.lot(fresh.id).remaining).toBe(0);
    await w.refund(redemption);
    expect(w.lot(fresh.id)).toEqual({ remaining: 100, status: 'available' });
    expect({ ...balanced(), uncovered: w.uncovered() }).toEqual({ ledger: 100, lots: 100, broken: [], uncovered: 0 });
    expect(await w.usableWithinDisplay()).toEqual({ usable: 100, display: 100, ok: true });
  });

  it('一部だけ返された時は、その付与の引けなかった分を先に埋めてから、引き直し先の山へ戻す', async () => {
    const g = await w.grant(70, 1);
    const h = await w.grant(40, 2);
    const first = await w.redeem(40);
    await w.redeem(30);
    await w.cancelByRule(g);
    expect([w.lot(h.id).remaining, w.uncovered()]).toEqual([0, 30]);
    await w.refund(first);
    expect(w.lot(h.id)).toEqual({ remaining: 10, status: 'available' });
    expect({ ...balanced(), uncovered: w.uncovered() }).toEqual({ ledger: 10, lots: 10, broken: [], uncovered: 0 });
    expect(await w.usableWithinDisplay()).toEqual({ usable: 10, display: 10, ok: true });
  });
});

describe('本人統合で山がまとまった', () => {
  it('引けなかった分が残る人へ、使える山を持つ友だちを統合すると、まとまった山で先に埋める', async () => {
    const a = await w.grant(100, 1);
    await w.redeem(100);
    await w.cancelByRule(a);
    const other = await w.grantTo('fa-2', 60, 2);
    expect(await w.link('fa-2', 'user-1')).toBe(true);
    expect(w.lot(other.id)).toEqual({ remaining: 0, status: 'exhausted' });
    expect({ ...balanced(), uncovered: w.uncovered() }).toEqual({ ledger: -40, lots: -40, broken: [], uncovered: 40 });
    expect(await w.usableWithinDisplay('fa-1')).toEqual({ usable: 0, display: -40, ok: true });
    expect(await w.usableWithinDisplay('fa-2')).toEqual({ usable: 0, display: -40, ok: true });
  });
});

describe('本人統合をまたぐ返却', () => {
  it('統合の後も同じ人だと確かめられる時は、引き直し先の山へ戻す', async () => {
    await w.grantTo('fa-2', 50, 1);
    const b = await w.grantTo('fa-2', 100, 2);
    const a = (w.sqlite.prepare(`SELECT id FROM mileage_ledger WHERE beneficiary_friend_id = 'fa-2' AND amount = 50`).get() as { id: string });
    const redemption = await w.redeemAs('fa-2', 50);
    expect(await w.link('fa-2', 'user-2')).toBe(true);
    await w.revoke(a.id);
    expect(w.lot(b.id).remaining).toBe(50);
    await w.refund(redemption);
    expect(w.lot(b.id)).toEqual({ remaining: 100, status: 'available' });
    expect(await w.usableWithinDisplay('fa-2')).toEqual({ usable: 100, display: 100, ok: true });
  });

  it('別の本人へ結び直された後は、元の本人の山へ戻さず、戻せなかった量を返却の記録に残す', async () => {
    await w.grantTo('fa-2', 50, 1);
    const b = await w.grantTo('fa-2', 100, 2);
    const a = (w.sqlite.prepare(`SELECT id FROM mileage_ledger WHERE beneficiary_friend_id = 'fa-2' AND amount = 50`).get() as { id: string });
    const redemption = await w.redeemAs('fa-2', 50);
    expect(await w.link('fa-2', 'user-2')).toBe(true);
    await w.revoke(a.id);
    expect(await w.link('fa-2', 'user-3')).toBe(true);
    const user2Lots = () => w.n(`SELECT SUM(remaining_amount) AS n FROM mileage_grant_lots WHERE beneficiary_key = 'user:user-2'`);
    const before = user2Lots();
    await w.refund(redemption);
    expect([w.lot(b.id).remaining, user2Lots()]).toEqual([50, before]);
    const row = w.sqlite.prepare(`SELECT json_extract(metadata, '$.lotReturnUnverified') AS skipped FROM mileage_ledger
      WHERE idempotency_key = ?`).get(`mileage-redemption-refund:${redemption}`) as { skipped: number | null };
    expect(row.skipped).toBe(50);
    expect(w.brokenLots()).toEqual([]);
  });
});

describe('返却の読み取りと書き込みの間に本人の結び付きが変わった', () => {
  it('別の本人へ結び直されたら、読み直して、元の本人の山へは戻さない', async () => {
    await w.grantTo('fa-2', 50, 1);
    const b = await w.grantTo('fa-2', 100, 2);
    const a = (w.sqlite.prepare(`SELECT id FROM mileage_ledger WHERE beneficiary_friend_id = 'fa-2' AND amount = 50`).get() as { id: string });
    const redemption = await w.redeemAs('fa-2', 50);
    expect(await w.link('fa-2', 'user-2')).toBe(true);
    await w.revoke(a.id);
    await w.refund(redemption, interruptBatchOnce(w.db, () => w.link('fa-2', 'user-3')));
    expect(w.lot(b.id).remaining).toBe(50);
    expect(w.brokenLots()).toEqual([]);
  });

  it('友だちが引けなかった分の残る本人へ統合されたら、読み直して、その分を先に埋める', async () => {
    const a = await w.grant(100, 1);
    await w.redeem(100);
    await w.cancelByRule(a);
    const own = await w.grantTo('fa-2', 50, 2);
    const redemption = await w.redeemAs('fa-2', 50);
    await w.refund(redemption, interruptBatchOnce(w.db, () => w.link('fa-2', 'user-1')));
    expect(w.lot(own.id)).toEqual({ remaining: 0, status: 'exhausted' });
    expect({ ...balanced(), uncovered: w.uncovered() }).toEqual({ ledger: -50, lots: -50, broken: [], uncovered: 50 });
    expect((await w.usableWithinDisplay('fa-2')).ok).toBe(true);
  });
});

describe('旧処理で中断した返却の回復', () => {
  it('返却の台帳だけ書けてコードが予約のまま残った交換は、取消済みの付与の引き直し先へ戻してからコードを放す', async () => {
    const a = await w.grant(50, 1);
    const b = await w.grant(100, 2);
    const redemption = await w.redeem(50);
    await w.revoke(a.id);
    expect(w.lot(b.id).remaining).toBe(50);
    // 旧処理の中断：状態は返却済み、返却の台帳だけがあり、山は戻っておらず、コードは予約のまま。
    w.sqlite.prepare(`UPDATE mileage_redemptions SET status = 'refunded', refunded_at = '2026-12-01T00:00:00.000Z' WHERE id = ?`).run(redemption);
    w.sqlite.prepare(`INSERT INTO mileage_ledger (id, program_id, beneficiary_user_id, beneficiary_friend_id, entry_type, amount, status,
        source, source_event_id, reason, idempotency_key, occurred_at, created_at, metadata)
      VALUES ('legacy-refund', 'default', 'user-1', 'fa-1', 'reversal', 50, 'available', 'mileage_reward_refund', ?, '返す',
        ?, '2026-12-01T09:00:00.000+09:00', '2026-12-01T09:00:00.000+09:00', '{}')`).run(redemption, `mileage-redemption-refund:${redemption}`);
    const result = await recoverIncompleteMileageRefunds(w.db);
    expect(result).toEqual({ recovered: 1, failed: 0 });
    expect(w.lot(b.id)).toEqual({ remaining: 100, status: 'available' });
    expect(balanced()).toEqual({ ledger: 100, lots: 100, broken: [] });
    const code = w.sqlite.prepare(`SELECT status FROM mileage_reward_codes WHERE redemption_id IS ? OR id = (SELECT reward_code_id FROM mileage_redemptions WHERE id = ?)`)
      .get(redemption, redemption) as { status: string };
    expect(code.status).toBe('available');
  });
});

describe('旧処理で中断した返却の回復の途中で山が動いた', () => {
  it('読んだ後に引き直し先の山が交換で減っていたら、コードだけ放さず、読み直して戻す', async () => {
    const a = await w.grant(50, 1);
    const b = await w.grant(100, 2);
    const redemption = await w.redeem(50);
    await w.revoke(a.id);
    w.sqlite.prepare(`UPDATE mileage_redemptions SET status = 'refunded', refunded_at = '2026-12-01T00:00:00.000Z' WHERE id = ?`).run(redemption);
    w.sqlite.prepare(`INSERT INTO mileage_ledger (id, program_id, beneficiary_user_id, beneficiary_friend_id, entry_type, amount, status,
        source, source_event_id, reason, idempotency_key, occurred_at, created_at, metadata)
      VALUES ('legacy-refund', 'default', 'user-1', 'fa-1', 'reversal', 50, 'available', 'mileage_reward_refund', ?, '返す',
        ?, '2026-12-01T09:00:00.000+09:00', '2026-12-01T09:00:00.000+09:00', '{}')`).run(redemption, `mileage-redemption-refund:${redemption}`);
    const result = await recoverIncompleteMileageRefunds(interruptBatchOnce(w.db, () => w.redeem(10)));
    expect(result).toEqual({ recovered: 1, failed: 0 });
    expect(w.lot(b.id)).toEqual({ remaining: 90, status: 'available' });
    expect(balanced()).toEqual({ ledger: 90, lots: 90, broken: [] });
  });
});

describe('本人統合の後の埋め直しの途中で引けなかった分が動いた', () => {
  it('読んだ後にほかの付与が引けなかった分を埋めていたら、埋めた記録を上書きせず、読み直して埋める', async () => {
    const a = await w.grant(100, 1);
    await w.redeem(100);
    await w.cancelByRule(a);
    await w.grantTo('fa-2', 60, 2);
    // 結び付きの書き換え・山の移し替えの後の、3回目の batch（埋め直し）の直前に付与が割り込む。
    const linked = await linkFriendToUser(interruptBatchAt(w.db, 2, () => w.grant(30, 3)), 'fa-2', 'user-1');
    expect(linked).toBe(true);
    expect({ ...balanced(), uncovered: w.uncovered() }).toEqual({ ledger: -10, lots: -10, broken: [], uncovered: 10 });
    expect((await w.usableWithinDisplay('fa-1')).ok).toBe(true);
  });
});

describe('交換の予約の最後の砦', () => {
  it('山が台帳より多く残っていても、画面の残高を超える交換は通らず、残高は負にならない', async () => {
    await w.grant(50, 1);
    await w.grant(50, 2, EXPIRED);
    // ずれた記録：台帳だけが50少ない（山は減っていない）。
    w.sqlite.prepare(`INSERT INTO mileage_ledger (id, program_id, beneficiary_user_id, beneficiary_friend_id, entry_type, amount, status,
        source, reason, idempotency_key, occurred_at, created_at)
      VALUES ('gap', 'default', 'user-1', 'fa-1', 'adjustment', -50, 'available', 'test', 'ずれ', 'test:gap',
        '2026-09-10T00:00:00.000+09:00', '2026-09-10T00:00:00.000+09:00')`).run();
    expect(await w.usableWithinDisplay()).toEqual({ usable: 50, display: 0, ok: false });
    expect(await refusedWithoutNegative(50)).toEqual({ refused: true, displayNotNegative: true });
  });

  it('台帳が山より多い時は、山の足りない交換は通らず、残高も負にならない', async () => {
    await w.grant(50, 1);
    w.sqlite.prepare(`INSERT INTO mileage_ledger (id, program_id, beneficiary_user_id, beneficiary_friend_id, entry_type, amount, status,
        source, reason, idempotency_key, occurred_at, created_at)
      VALUES ('extra', 'default', 'user-1', 'fa-1', 'reversal', 50, 'available', 'test', 'ずれ', 'test:extra',
        '2026-09-10T00:00:00.000+09:00', '2026-09-10T00:00:00.000+09:00')`).run();
    expect(await refusedWithoutNegative(100)).toEqual({ refused: true, displayNotNegative: true });
    expect(w.lots()).toBe(50);
  });

  it('予約の読み取りと書き込みの間に画面の残高だけが減っても、確定文が同じ式で止め、残高は負にならない', async () => {
    await w.grant(50, 1);
    await w.grant(50, 2);
    let code: string | null = null;
    try {
      await w.redeemAs('fa-1', 60, interruptBatchOnce(w.db, async () => {
        // 財布の版を動かさずに画面の残高だけを減らす記録（同じ友だちの、別の本人の印で書かれた行）。
        w.sqlite.prepare(`INSERT INTO mileage_ledger (id, program_id, beneficiary_user_id, beneficiary_friend_id, entry_type, amount, status,
            source, reason, idempotency_key, occurred_at, created_at)
          VALUES ('other-key', 'default', 'user-2', 'fa-1', 'adjustment', -50, 'available', 'test', 'ずれ', 'test:other-key',
            '2026-09-10T00:00:00.000+09:00', '2026-09-10T00:00:00.000+09:00')`).run();
      }));
    } catch (error) {
      if (!(error instanceof MileageRewardError)) throw error;
      code = error.code;
    }
    expect([code, await w.display()]).toEqual(['insufficient_miles', 50]);
  });

  it('内訳を読んだ後に山が減っていたら、内訳だけ書いて山が減らない形にせず、読み直して選び直す', async () => {
    const a = await w.grant(50, 1);
    const b = await w.grant(50, 2);
    const redemption = await w.redeemAs('fa-1', 50, interruptBatchOnce(w.db, async () => {
      w.sqlite.prepare(`UPDATE mileage_grant_lots SET remaining_amount = 20 WHERE ledger_entry_id = ?`).run(a.id);
    }));
    const allocated = w.sqlite.prepare(`SELECT grant_lot_id AS lot, amount FROM mileage_spend_allocations WHERE redemption_id = ? ORDER BY amount`)
      .all(redemption) as Array<{ lot: string; amount: number }>;
    expect(allocated).toEqual([{ lot: a.id, amount: 20 }, { lot: b.id, amount: 30 }]);
    expect([w.lot(a.id), w.lot(b.id)]).toEqual([{ remaining: 0, status: 'exhausted' }, { remaining: 20, status: 'available' }]);
  });
});
