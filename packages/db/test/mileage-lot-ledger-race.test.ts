/**
 * 付与の取消が続いた時・取消と交換が重なった時・返却が重なった時も、台帳の合計と山の合計がそろうことを守る。
 * 山は元の量を超えず、負にもならない。お客さまが損をする向きも、多く使える向きも見る。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLotWorld, interruptBatchOnce, interruptEveryBatch, type LotWorld } from './mileage-lot-fixture.js';

let w: LotWorld;
beforeEach(() => { w = createLotWorld(); });
afterEach(() => w.sqlite.close());

const balanced = () => ({ ledger: w.ledger(), lots: w.lots() - w.uncovered(), broken: w.brokenLots() });

describe('取消が続いた付与の交換を返す', () => {
  it('引き直し先の山まで取り消された後に交換を返すと、生きている山までたどって戻す', async () => {
    const a = await w.grant(50, 1);
    const b = await w.grant(100, 2);
    const c = await w.grant(100, 3);
    const redemption = await w.redeem(50);
    await w.revoke(a.id);
    await w.revoke(b.id);
    expect([w.lot(b.id).status, w.lot(c.id).remaining]).toEqual(['void', 50]);
    await w.refund(redemption);
    expect(balanced()).toEqual({ ledger: 100, lots: 100, broken: [] });
    expect(w.lot(c.id)).toEqual({ remaining: 100, status: 'available' });
  });

  it('引き直しが2つの山に分かれた後に、その先も取り消されても、返した量は分かれた先へそれぞれ戻る', async () => {
    const a = await w.grant(40, 1);
    const b = await w.grant(60, 2);
    const c = await w.grant(10, 3);
    const d = await w.grant(100, 4);
    const redemption = await w.redeem(60);
    await w.revoke(a.id);
    await w.revoke(b.id);
    expect([w.lot(c.id).remaining, w.lot(d.id).remaining]).toEqual([0, 50]);
    await w.refund(redemption);
    expect(balanced()).toEqual({ ledger: 110, lots: 110, broken: [] });
    expect([w.lot(c.id).remaining, w.lot(d.id).remaining]).toEqual([10, 100]);
  });

  it('取消の道が輪になる記録があっても、止まらずに終わり、山は元の量を超えない', async () => {
    const a = await w.grant(50, 1);
    const b = await w.grant(100, 2);
    await w.grant(100, 3);
    const redemption = await w.redeem(50);
    await w.revoke(a.id);
    await w.revoke(b.id);
    // 壊れた記録：b の引き直し先を a にする（a は b を指しているので輪になる）。
    w.sqlite.prepare(`UPDATE mileage_ledger SET metadata = json_set(metadata, '$.lotCharges', json(?)) WHERE reverses_entry_id = ?`)
      .run(JSON.stringify([{ lotId: a.id, amount: 50 }]), b.id);
    await w.refund(redemption);
    expect(w.brokenLots()).toEqual([]);
  });
  it('戻す先の山がすでに元の量まである時（ずれた記録）は、返却でも元の量を超えて増やさない', async () => {
    const a = await w.grant(50, 1);
    const redemption = await w.redeem(20);
    w.sqlite.prepare(`UPDATE mileage_grant_lots SET remaining_amount = 50 WHERE ledger_entry_id = ?`).run(a.id);
    await w.refund(redemption);
    expect(w.lot(a.id)).toEqual({ remaining: 50, status: 'available' });
  });
});

describe('取消の読み取りと書き込みの間に山が動いた時', () => {
  it.each([
    ['手の調整', () => w.adjust(-10)],
    ['交換', () => w.redeem(10)],
  ])('スタッフの取消の間に%sで山が減っても、記録だけ書けて山が引けない形にならず、返却で山が元の量を超えない', async (_name, other) => {
    const a = await w.grant(50, 1);
    const b = await w.grant(50, 2);
    const c = await w.grant(50, 3);
    const redemption = await w.redeem(50);
    await w.revoke(a.id, interruptBatchOnce(w.db, other));
    expect(balanced()).toEqual({ ledger: 40, lots: 40, broken: [] });
    await w.refund(redemption);
    expect(balanced()).toEqual({ ledger: 90, lots: 90, broken: [] });
    expect([w.lot(b.id).remaining <= 50, w.lot(c.id).remaining <= 50]).toEqual([true, true]);
  });

  it('取消の条件の間に手の調整で山が減っても、引けなかった分は台帳だけが少ない分として残り、返却で埋まる', async () => {
    const a = await w.grant(50, 1);
    const b = await w.grant(50, 2);
    const redemption = await w.redeem(50);
    await w.cancelByRule(a, interruptBatchOnce(w.db, () => w.adjust(-10)));
    expect({ ...balanced(), uncovered: w.uncovered() }).toEqual({ ledger: -10, lots: -10, broken: [], uncovered: 10 });
    await w.refund(redemption);
    expect({ ...balanced(), uncovered: w.uncovered() }).toEqual({ ledger: 40, lots: 40, broken: [], uncovered: 0 });
    expect(w.lot(b.id)).toEqual({ remaining: 40, status: 'available' });
  });

  it('やり直しても毎回山が動く時は、取消を失敗にし、逆向きの行も山も1つも書かない', async () => {
    const a = await w.grant(50, 1);
    const b = await w.grant(100, 2);
    await w.redeem(30);
    const before = { rows: w.n('SELECT COUNT(*) AS n FROM mileage_ledger'), a: w.lot(a.id) };
    const noisy = interruptEveryBatch(w.db, () => w.sqlite.prepare('UPDATE mileage_grant_lots SET remaining_amount = remaining_amount - 1 WHERE ledger_entry_id = ?').run(b.id));
    await expect(w.revoke(a.id, noisy)).rejects.toMatchObject({ code: 'mileage_lots_busy', status: 409 });
    await expect(w.cancelByRule(a, noisy)).rejects.toThrow('MILEAGE_LOTS_BUSY');
    expect({ rows: w.n('SELECT COUNT(*) AS n FROM mileage_ledger'), a: w.lot(a.id) }).toEqual(before);
  });
});

describe('返却が重なった時', () => {
  /** 先の返却が書く直前まで後の返却を進め、後の返却は先の返却が書いた後に古い読み取りのまま書く。 */
  function overlap() {
    let laterRead!: () => void;
    const read = new Promise<void>((resolve) => { laterRead = resolve; });
    let earlierWrote!: () => void;
    const wrote = new Promise<void>((resolve) => { earlierWrote = resolve; });
    const earlier = interruptBatchOnce(w.db, () => read);
    const later = interruptBatchOnce(w.db, async () => { laterRead(); await wrote; });
    return { earlier, later, earlierWrote };
  }

  it('取消済みの同じ付与の交換を2件同時に返しても、どちらも引き直し先の山へ戻る', async () => {
    const a = await w.grant(50, 1);
    const b = await w.grant(100, 2);
    const first = await w.redeem(20);
    const second = await w.redeem(20);
    await w.revoke(a.id);
    const { earlier, later, earlierWrote } = overlap();
    await Promise.all([w.refund(first, earlier).then(earlierWrote), w.refund(second, later)]);
    expect(balanced()).toEqual({ ledger: 100, lots: 100, broken: [] });
    expect(w.lot(b.id)).toEqual({ remaining: 100, status: 'available' });
  });

  it('同じ交換の返却を同時に2回送っても、1回だけ戻す', async () => {
    const a = await w.grant(50, 1);
    await w.grant(100, 2);
    const first = await w.redeem(20);
    await w.revoke(a.id);
    await Promise.all([w.refund(first), w.refund(first)]);
    expect(balanced()).toEqual({ ledger: 100, lots: 100, broken: [] });
    expect(w.n(`SELECT COUNT(*) AS n FROM mileage_ledger WHERE source = 'mileage_reward_refund'`)).toBe(1);
  });

  it('返却がやり直しても毎回山が動く時は、失敗を返して台帳も山も書かず、後で送り直すと同じ結果になる', async () => {
    const a = await w.grant(50, 1);
    const b = await w.grant(100, 2);
    const first = await w.redeem(20);
    await w.revoke(a.id);
    const before = { ledger: w.ledger(), b: w.lot(b.id) };
    let bump = 0;
    const noisy = interruptEveryBatch(w.db, () => {
      bump += 1;
      w.sqlite.prepare(`UPDATE mileage_ledger SET metadata = json_set(metadata, '$.lotReturnToken', ?) WHERE reverses_entry_id = ?`).run(`noise-${bump}`, a.id);
    });
    await expect(w.refund(first, noisy)).rejects.toMatchObject({ code: 'mileage_lots_busy', status: 409 });
    expect({ ledger: w.ledger(), b: w.lot(b.id) }).toEqual(before);
    await w.refund(first);
    expect(balanced()).toEqual({ ledger: 100, lots: 100, broken: [] });
  });
});
