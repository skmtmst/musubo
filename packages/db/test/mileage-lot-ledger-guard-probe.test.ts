/**
 * 書けなかった時の理由の見分けと、期限が読めない山の扱い。
 *
 * - 山の計画が書く直前に一瞬だけ合わなくなり、書き終えた直後に元へ戻っても、やり直して書く（誤った理由で落ちない）。
 *   付与・手の増額・確定・利用可能分の取消・取消の条件・返却の照合の6つの入口で確かめる。
 * - 期限が読めない山は、画面の残高・手の減算・交換のどれでも使えない物として同じ数を見る。台帳だけが減る道は無い。
 * - 再送の取り直しは、期限を書き方（UTC と日本時間）によらず時刻として比べる。
 * - 確定待ちの確定の途中で友だちが二度結び直されても、台帳と山の持ち主がそろう。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLotWorld, EXPIRED, interruptAroundBatchOnce, interruptEveryBatch, interruptReadOnce, type LotWorld } from './mileage-lot-fixture.js';
import { applyMileageRulesForEvent, createMileageRule, postMileageEntry, processPendingMileageEvents } from '../src/mileage/index.js';
import { publishMileageEarningRule, saveMileageEarningRuleDraft } from '../src/mileage/admin-operations.js';
import { repairAdjustmentLotShortfall } from '../src/mileage/adjustments-lots.js';
import type { MileageLedgerEntry } from '../src/mileage/types.js';

const UNREADABLE = 'not-a-date';

/** 台帳の使える合計が、閉じていない山の残りから引けなかった分を引いた量と同じで、山に壊れた物が無いこと。 */
const balanced = (w: LotWorld) => {
  expect(w.brokenLots()).toEqual([]);
  expect(w.ledger()).toBe(w.lots() - w.uncovered());
};

const errorOf = async (run: () => Promise<unknown>): Promise<{ name?: string; code?: string; message?: string } | null> => {
  try { await run(); return null; } catch (error) { return error as { name?: string; code?: string; message?: string }; }
};

describe('書く直前に一瞬だけ山の計画が合わなくなった時', () => {
  /**
   * 使い切った付与があり、書く直前にそれが取り消されて引けなかった分ができ、書き終えた直後に別の付与がその分を埋める。
   * 書いた時は合わなかったので、読み直して組み直せば書ける。
   */
  const setup = async () => {
    const w = createLotWorld();
    const used = await w.grant(50, 1);
    await w.redeem(50);
    const wrap = () => interruptAroundBatchOnce(w.db, () => w.cancelByRule(used), () => w.grant(50, 2));
    return { w, wrap };
  };

  it('付与はやり直して書く', async () => {
    const { w, wrap } = await setup();
    const entry = await w.grant(100, 3, undefined, wrap());
    expect(entry.amount).toBe(100);
    balanced(w);
    expect(w.ledger()).toBe(100);
  });

  it('手の増額はやり直して書き、「残高が足りない」にしない', async () => {
    const { w, wrap } = await setup();
    const result = await w.adjust(100, wrap());
    expect(result.entry.amount).toBe(100);
    balanced(w);
    expect(w.ledger()).toBe(100);
  });

  it('確定待ちの確定はやり直して確定し、「取り消された記録」にしない', async () => {
    const { w, wrap } = await setup();
    const pending = await w.pendingFor('fa-1', 100);
    const result = await w.confirm(pending.id, wrap());
    expect(result.entry.status).toBe('available');
    expect(result.alreadyConfirmed).toBe(false);
    balanced(w);
    expect(w.ledger()).toBe(100);
  });

  /** 使われた付与を取り消すと、引き直し先の山が書く直前に交換で空になり、書き終えた直後に返却で戻る。 */
  const setupRecharge = async () => {
    const w = createLotWorld();
    const first = await w.grant(50, 1);
    await w.grant(50, 2);
    await w.redeem(50);
    expect(w.lot(first.id).remaining).toBe(0);
    let other = '';
    const wrap = () => interruptAroundBatchOnce(w.db, async () => { other = await w.redeem(50); }, () => w.refund(other));
    return { w, first, wrap };
  };

  it('利用可能分の取消はやり直して取り消し、「残高が足りない」にしない', async () => {
    const { w, first, wrap } = await setupRecharge();
    const result = await w.revoke(first.id, wrap());
    expect(result.replayed).toBe(false);
    expect(w.lot(first.id).status).toBe('void');
    balanced(w);
    expect(w.ledger()).toBe(0);
  });

  it('取消の条件はやり直して取り消す（書けないまま失敗にしない）', async () => {
    const { w, first, wrap } = await setupRecharge();
    const reversal = await w.cancelByRule(first, wrap());
    expect(reversal.amount).toBe(-50);
    expect(w.lot(first.id).status).toBe('void');
    balanced(w);
  });

  it('返却の照合（台帳はあるのにコードが放されていない残り）はやり直して山を戻し、コードを放す', async () => {
    const w = createLotWorld();
    const used = await w.grant(50, 1);
    const target = await w.grant(50, 2);
    await w.redeem(50);
    const redemption = await w.redeem(50);
    expect(w.lot(target.id).remaining).toBe(0);
    await w.refund(redemption);
    // 山を戻す前に止まった古い処理の残りを作る（台帳の返却の行はあり、コードは予約のまま、山は戻っていない）。
    w.sqlite.prepare(`UPDATE mileage_reward_codes SET status = 'reserved', redemption_id = ?
      WHERE id = (SELECT reward_code_id FROM mileage_redemptions WHERE id = ?)`).run(redemption, redemption);
    w.sqlite.prepare(`UPDATE mileage_grant_lots SET remaining_amount = 0, status = 'exhausted' WHERE ledger_entry_id = ?`).run(target.id);
    const wrapped = interruptAroundBatchOnce(w.db, () => w.cancelByRule(used), () => w.grant(50, 3));
    await w.refund(redemption, wrapped);
    const code = w.sqlite.prepare(`SELECT c.status FROM mileage_reward_codes c JOIN mileage_redemptions r ON r.reward_code_id = c.id WHERE r.id = ?`)
      .get(redemption) as { status: string };
    expect(code.status).toBe('available');
    expect(w.lot(target.id).remaining).toBe(50);
    balanced(w);
  });
});

describe('書けなかった理由が本当に業務の理由の時は、その理由で返す', () => {
  it('取消済みの確定待ちは「取り消された記録は確定できません」', async () => {
    const w = createLotWorld();
    const pending = await w.pendingFor('fa-1', 100);
    const wrapped = interruptAroundBatchOnce(w.db, () => w.revoke(pending.id), async () => undefined);
    const error = await errorOf(() => w.confirm(pending.id, wrapped));
    expect(error?.message).toBe('取り消された記録は確定できません');
    expect(w.ledger()).toBe(0);
    balanced(w);
  });

  it('利用可能分の取消で残高が本当に足りない時は「残高が足りない」', async () => {
    const w = createLotWorld();
    const first = await w.grant(50, 1);
    await w.redeem(50);
    const error = await errorOf(() => w.revoke(first.id));
    expect(error?.code).toBe('insufficient_balance');
    expect(w.lot(first.id).status).toBe('exhausted');
    balanced(w);
  });

  it('何度やり直しても合わない時は「もう一度お試しください」の形で返し、半端な行を残さない', async () => {
    const w = createLotWorld();
    // 使い切った付与を6つ用意し、毎回、書く直前に1つずつ取り消して引けなかった分の行を増やす。
    const used: MileageLedgerEntry[] = [];
    for (let day = 1; day <= 6; day += 1) used.push(await w.grant(10, day));
    await w.redeem(60);
    const churn = interruptEveryBatch(w.db, async () => { const next = used.shift(); if (next) await w.cancelByRule(next); });
    const error = await errorOf(() => w.adjust(100, churn));
    expect(error?.message).toBe('MILEAGE_LOTS_BUSY');
    expect(w.n(`SELECT COUNT(*) AS n FROM mileage_ledger WHERE entry_type = 'adjustment'`)).toBe(0);
    balanced(w);
  });
});

describe('期限が読めない山', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('決めごとの付与で、きっかけの付属情報から期限が入らない（期限は決めごとの設定だけから決まる）', async () => {
    const w = createLotWorld();
    const rule = await createMileageRule(w.db, {
      name: '期限なしの決めごと', eventType: 'message_received', source: 'line',
      amount: 40, initialStatus: 'available', lineAccountId: 'acc-a',
    });
    const saved = await saveMileageEarningRuleDraft(w.db, {
      ruleId: rule.id, lineAccountId: 'acc-a', expectedVersion: null,
      draft: {
        name: '期限なしの決めごと', eventType: 'message_received', source: 'line', amount: 40,
        initialStatus: 'available', validFrom: null, validUntil: null,
        expiresAfterDays: null, cancellationEventTypes: [], targetConditions: null,
        sortOrder: 0, notification: { enabled: false, messageTemplate: '' },
      },
      updatedByStaffId: 'staff-1',
    });
    await publishMileageEarningRule(w.db, {
      ruleId: rule.id, lineAccountId: 'acc-a', expectedVersion: saved.version, staffId: 'staff-1', idempotencyKey: 'pub-no-expiry',
    });
    await applyMileageRulesForEvent(w.db, {
      eventType: 'message_received', source: 'line', sourceEventId: 'unreadable-1', friendId: 'fa-1',
      metadata: { expiresAt: UNREADABLE },
    });
    await processPendingMileageEvents(w.db, {});
    const lots = w.sqlite.prepare(`SELECT expires_at FROM mileage_grant_lots`).all() as Array<{ expires_at: string | null }>;
    expect(lots).toEqual([{ expires_at: null }]);
    expect(await w.display()).toBe(40);
    expect(w.usable()).toBe(40);
  });

  /** この仕組みより前の行や、別の道で書かれた行の、読めない期限の山。 */
  const unreadableLot = (w: LotWorld, amount: number, day: number) => w.grant(amount, day, UNREADABLE);

  it('読めない期限の山だけの人は、画面の残高も交換に使える量も 0 で、手の減算は台帳を減らさず断る', async () => {
    const w = createLotWorld();
    const bad = await unreadableLot(w, 50, 1);
    expect(await w.display()).toBe(0);
    expect(w.usable()).toBe(0);
    const error = await errorOf(() => w.adjust(-30));
    expect(error?.code).toBe('insufficient_balance');
    expect(w.ledger()).toBe(50);
    expect(w.lot(bad.id).remaining).toBe(50);
    balanced(w);
  });

  it('読めない期限の山と使える山がある人は、使える分だけ画面に出し、それを超える減算は断り、範囲内の減算と交換は通る', async () => {
    const w = createLotWorld();
    const bad = await unreadableLot(w, 50, 1);
    const good = await w.grant(50, 2);
    expect(await w.display()).toBe(50);
    expect(w.usable()).toBe(50);
    expect((await errorOf(() => w.adjust(-80)))?.code).toBe('insufficient_balance');
    expect(w.ledger()).toBe(100);
    await w.adjust(-20);
    expect(await w.display()).toBe(30);
    expect(w.usable()).toBe(30);
    await w.redeem(30);
    expect(await w.display()).toBe(0);
    expect(w.usable()).toBe(0);
    expect(w.lot(good.id).remaining).toBe(0);
    balanced(w);
    // 読めない期限の山を取り消しても、台帳と山はそろったまま。
    await w.cancelByRule(bad);
    balanced(w);
    expect(await w.display()).toBe(0);
  });

  it('期限切れの山だけの人への減算も、台帳を減らさず断る', async () => {
    const w = createLotWorld();
    const old = await w.grant(50, 1, EXPIRED);
    expect(await w.display()).toBe(0);
    expect((await errorOf(() => w.adjust(-30)))?.code).toBe('insufficient_balance');
    expect(w.ledger()).toBe(50);
    expect(w.lot(old.id).remaining).toBe(50);
  });

  it('台帳だけ減った古い行がある人は、山が残っていても画面の残高を超えて減らせない', async () => {
    const w = createLotWorld();
    await w.grant(100, 1);
    // 山を減らさずに台帳だけ 30 減った、この仕組みより前の行。
    await postMileageEntry(w.db, {
      beneficiaryUserId: 'user-1', beneficiaryFriendId: 'fa-1', entryType: 'adjustment', status: 'available', amount: -30,
      reason: '手の調整', source: 'admin_adjustment', idempotencyKey: 'old-ledger-only',
    });
    expect(await w.display()).toBe(70);
    expect(w.usable()).toBe(100);
    expect((await errorOf(() => w.adjust(-80)))?.code).toBe('insufficient_balance');
    expect(w.ledger()).toBe(70);
    await w.adjust(-70);
    expect(await w.display()).toBe(0);
  });

  it('山が台帳より少ない古い不整合では、山にある分を超えて減らさない（台帳だけ減らない）', async () => {
    const w = createLotWorld();
    const lot = await w.grant(50, 1);
    w.sqlite.prepare(`UPDATE mileage_grant_lots SET remaining_amount = 20 WHERE ledger_entry_id = ?`).run(lot.id);
    expect(await w.display()).toBe(50);
    expect(w.usable()).toBe(20);
    expect((await errorOf(() => w.adjust(-30)))?.code).toBe('insufficient_balance');
    expect(w.ledger()).toBe(50);
    expect(w.lot(lot.id).remaining).toBe(20);
    await w.adjust(-20);
    expect(w.ledger()).toBe(30);
    expect(w.lot(lot.id).remaining).toBe(0);
  });

  it('減算が読んだ山を書く直前に交換が使っても、台帳だけ減らない（読み直して足りなければ断る）', async () => {
    const w = createLotWorld();
    await w.grant(50, 1);
    const wrapped = interruptAroundBatchOnce(w.db, () => w.redeem(50), async () => undefined);
    expect((await errorOf(() => w.adjust(-30, wrapped)))?.code).toBe('insufficient_balance');
    expect(w.ledger()).toBe(0);
    balanced(w);
  });

  it('減算が読んだ山を書く直前に交換が使い、ほかの山が残っていれば、やり直してほかの山から減らす', async () => {
    const w = createLotWorld();
    const first = await w.grant(50, 1);
    const second = await w.grant(50, 2);
    const wrapped = interruptAroundBatchOnce(w.db, () => w.redeem(50), async () => undefined);
    await w.adjust(-30, wrapped);
    expect(w.lot(first.id).remaining).toBe(0);
    expect(w.lot(second.id).remaining).toBe(20);
    expect(w.ledger()).toBe(20);
    balanced(w);
  });

  it('減算が書く直前に台帳だけが減っても、画面の残高を超えて減らさない（読み直して足りなければ断る）', async () => {
    const w = createLotWorld();
    // 期限切れ 50 と使える 50。台帳の合計は 100 でも、画面の残高（使える分）は 50。
    await w.grant(50, 1, EXPIRED);
    await w.grant(50, 2);
    expect(await w.display()).toBe(50);
    // 山には触らず台帳だけを減らす書き込み（この仕組みより前の減算と同じ形）が、書く直前に入る。
    // 台帳の合計は 70 で 50 を減らせるが、画面の残高は 20 なので減らせない。
    const wrapped = interruptAroundBatchOnce(w.db, () => postMileageEntry(w.db, {
      beneficiaryUserId: 'user-1', beneficiaryFriendId: 'fa-1', entryType: 'adjustment', status: 'available', amount: -30,
      reason: '手の調整', source: 'admin_adjustment', idempotencyKey: 'ledger-only-race',
    }), async () => undefined);
    expect((await errorOf(() => w.adjust(-50, wrapped)))?.code).toBe('insufficient_balance');
    expect(w.ledger()).toBe(70);
    expect(w.lots()).toBe(100);
    expect(await w.display()).toBe(20);
  });

  it('減算が何度やり直しても合わない時は「もう一度お試しください」の形で返し、台帳も山も動かさない', async () => {
    const w = createLotWorld();
    await w.grant(10, 1);
    let n = 0;
    const churn = interruptEveryBatch(w.db, async () => { n += 1; await w.grant(10, 2 + n); await w.redeem(10); });
    const before = w.ledger();
    // 毎回、書く直前に新しい山が入り、交換が読んだ山を使い切る。使える量は足りたまま、読んだ山だけが合わない。
    const error = await errorOf(() => w.adjust(-10, churn));
    expect(error?.message).toBe('MILEAGE_LOTS_BUSY');
    expect(w.n(`SELECT COUNT(*) AS n FROM mileage_ledger WHERE entry_type = 'adjustment'`)).toBe(0);
    expect(w.ledger()).toBe(before);
    balanced(w);
  });
});

describe('再送の取り直しの期限の比べ方', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('UTC で書いた期限も時刻として比べ、まだ使える山から取り直す', async () => {
    // 日本時間 12/26 0:30。山の期限は UTC 12/25 20:00（日本時間 12/26 5:00）で、まだ使える。
    // 文字のまま比べると、UTC で書いた期限の方が文字として小さく、期限切れに見える。
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-26T00:30:00.000+09:00'));
    const w = createLotWorld();
    const lot = await w.grant(100, 1, '2026-12-25T20:00:00.000Z');
    expect(w.n(`SELECT COUNT(*) AS n FROM mileage_grant_lots WHERE julianday(expires_at) > julianday('2026-12-26T00:30:00.000+09:00')`)).toBe(1);
    // 山を減らす前に止まった古い減算の行（台帳だけ 30 減っている）。
    const entry = await postMileageEntry(w.db, {
      beneficiaryUserId: 'user-1', beneficiaryFriendId: 'fa-1', entryType: 'adjustment', status: 'available', amount: -30,
      reason: '手の調整', source: 'admin_adjustment', idempotencyKey: 'old-adjustment',
    }) as MileageLedgerEntry;
    expect(w.ledger()).toBe(70);
    await repairAdjustmentLotShortfall(w.db, entry, 30);
    expect(w.lot(lot.id).remaining).toBe(70);
    balanced(w);
  });
});

describe('確定待ちの確定の途中で友だちが二度結び直された時', () => {
  it('台帳の持ち主と山の持ち主がそろう', async () => {
    const w = createLotWorld();
    const pending = await w.pendingFor('fa-2', 100);
    // 確定が友だちの結び付きを読む直前に、別の人へ結び、さらに別の人へ結び直す。
    const wrapped = interruptReadOnce(w.db, /SELECT user_id FROM friends WHERE id = \?/, async () => {
      await w.link('fa-2', 'user-1');
      await w.link('fa-2', 'user-2');
    });
    await w.confirm(pending.id, wrapped);
    const ledgerRow = w.sqlite.prepare(`SELECT beneficiary_user_id AS userId, status FROM mileage_ledger WHERE id = ?`).get(pending.id) as { userId: string | null; status: string };
    const lotRow = w.sqlite.prepare(`SELECT beneficiary_key AS key FROM mileage_grant_lots WHERE ledger_entry_id = ?`).get(pending.id) as { key: string };
    expect(ledgerRow.status).toBe('available');
    expect(lotRow.key).toBe(`user:${ledgerRow.userId ?? ''}`);
    balanced(w);
  });
});
