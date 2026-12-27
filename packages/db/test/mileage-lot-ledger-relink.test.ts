/**
 * 台帳と山を一緒に書く口ごとに、書く直前に友だちを別の本人へ結び直して、台帳の持ち主と山の持ち主がそろうことを確かめる。
 *
 * 見本: 本人1（見本の友だち・まだ結んでいない友だちを本人1へ結んだ物）と本人2（三人目の友だち）。
 * 口: 付与・決めごとの付与・手の増額・手の減算・交換・利用可能分の取消・決めごとの取消・返却・確定・期限切れの山がある人の減算。
 * 持ち主ごとに「台帳の使える合計 = 山の残り − 引けなかった分」が成り立ち、画面の残高が負にならず、使える量が画面の残高を超えないこと。
 */
import { describe, expect, it } from 'vitest';
import { createLotWorld, EXPIRED, interruptBatchOnce, interruptEveryBatch, interruptReadOnce, type LotWorld } from './mileage-lot-fixture.js';
import { approveMileageAdjustmentRequest, createMileageAdjustmentApprovalRequest } from '../src/mileage/approvals.js';
import { applyMileageRulesForEvent, createMileageRule, postMileageEntry, processPendingMileageEvents } from '../src/mileage/index.js';
import { publishMileageEarningRule, saveMileageEarningRuleDraft } from '../src/mileage/admin-operations.js';

/** 本人1に見本の友だちとまだ結んでいない友だち、本人2に三人目の友だちを結んだ場。 */
async function world() {
  const w = createLotWorld();
  w.sqlite.exec(`INSERT INTO friends (id, line_user_id, display_name, user_id, line_account_id) VALUES ('fa-3', 'UA3', '三人目の友だち', 'user-2', 'acc-a')`);
  await w.link('fa-2', 'user-1');
  return w;
}

/** 書く直前に、まだ結んでいない友だちだった fa-2 を本人2へ結び直す DB。 */
const relinkBeforeBatch = (w: LotWorld) => interruptBatchOnce(w.db, () => w.link('fa-2', 'user-2'));

/** 持ち主ごとの台帳の使える合計と、山の残り − 引けなかった分。ずれている持ち主だけを返す。 */
function ownerGaps(w: LotWorld) {
  const ledger = w.sqlite.prepare(`SELECT CASE WHEN COALESCE(ml.beneficiary_user_id, f.user_id) IS NOT NULL
        THEN 'user:' || COALESCE(ml.beneficiary_user_id, f.user_id) ELSE 'friend:' || ml.beneficiary_friend_id END AS k,
      SUM(ml.amount) AS n
    FROM mileage_ledger ml LEFT JOIN friends f ON f.id = ml.beneficiary_friend_id
    WHERE ml.status = 'available' GROUP BY k`).all() as Array<{ k: string; n: number }>;
  const lots = w.sqlite.prepare(`SELECT beneficiary_key AS k, SUM(remaining_amount) AS n FROM mileage_grant_lots
    WHERE status IN ('available', 'exhausted') GROUP BY k`).all() as Array<{ k: string; n: number }>;
  const uncovered = w.sqlite.prepare(`SELECT sl.beneficiary_key AS k,
      SUM(COALESCE(json_extract(sr.metadata, '$.lotShortfall'), 0) - COALESCE(json_extract(sr.metadata, '$.lotShortfallReturned'), 0)) AS n
    FROM mileage_ledger sr JOIN mileage_grant_lots sl ON sl.ledger_entry_id = sr.reverses_entry_id
    WHERE sr.entry_type = 'reversal' AND json_valid(sr.metadata) GROUP BY sl.beneficiary_key`).all() as Array<{ k: string; n: number }>;
  const keys = new Set([...ledger, ...lots, ...uncovered].map((row) => row.k));
  const of = (rows: Array<{ k: string; n: number }>, k: string) => Number(rows.find((row) => row.k === k)?.n ?? 0);
  return [...keys].map((k) => ({ k, ledger: of(ledger, k), lots: of(lots, k), uncovered: of(uncovered, k) }))
    .filter((row) => row.ledger !== row.lots - row.uncovered);
}

async function settled(w: LotWorld) {
  expect(w.brokenLots()).toEqual([]);
  expect(ownerGaps(w)).toEqual([]);
  for (const friend of ['fa-1', 'fa-3']) {
    const view = await w.usableWithinDisplay(friend);
    expect(view.display, friend).toBeGreaterThanOrEqual(0);
    expect(view.ok, friend).toBe(true);
  }
}

describe('書く直前に友だちを別の本人へ結び替えた時', () => {
  it('付与（友だちだけを決めた付与）', async () => {
    const w = await world();
    await w.grantTo('fa-2', 50, 1, undefined, relinkBeforeBatch(w));
    await settled(w);
  });

  it('決めごとの付与', async () => {
    const w = await world();
    const rule = await createMileageRule(w.db, {
      name: '見本の決めごと', eventType: 'message_received', source: 'line', amount: 40, initialStatus: 'available', lineAccountId: 'acc-a',
    });
    const saved = await saveMileageEarningRuleDraft(w.db, {
      ruleId: rule.id, lineAccountId: 'acc-a', expectedVersion: null,
      draft: {
        name: '見本の決めごと', eventType: 'message_received', source: 'line', amount: 40, initialStatus: 'available',
        validFrom: null, validUntil: null, expiresAfterDays: null, cancellationEventTypes: [], targetConditions: null,
        sortOrder: 0, notification: { enabled: false, messageTemplate: '' },
      },
      updatedByStaffId: 'staff-1',
    });
    await publishMileageEarningRule(w.db, { ruleId: rule.id, lineAccountId: 'acc-a', expectedVersion: saved.version, staffId: 'staff-1', idempotencyKey: 'pub-relink' });
    await applyMileageRulesForEvent(w.db, { eventType: 'message_received', source: 'line', sourceEventId: 'relink-1', friendId: 'fa-2' });
    // 決めごとが友だちの本人を読んだ後、台帳へ書く前に結び直す。
    const wrapped = interruptReadOnce(w.db, /SELECT DISTINCT line_account_id FROM friends/, () => w.link('fa-2', 'user-2'));
    await processPendingMileageEvents(wrapped, {});
    expect(w.n(`SELECT COUNT(*) AS n FROM mileage_ledger WHERE mileage_rule_id = ?`, rule.id)).toBe(1);
    await settled(w);
  });

  /** 結び替える先の本人2に、取消で引けなかった分が 50 ある場。 */
  const withShortfall = async () => {
    const w = await world();
    const used = await w.grantTo('fa-3', 50, 1);
    await w.redeemAs('fa-3', 50);
    await w.cancelByRule(used);
    expect(w.uncovered()).toBe(50);
    return w;
  };

  it('付与は、結び替えた先の本人の引けなかった分を先に埋める', async () => {
    const w = await withShortfall();
    await w.grantTo('fa-2', 50, 2, undefined, relinkBeforeBatch(w));
    expect(w.uncovered()).toBe(0);
    await settled(w);
  });

  it('手の増額は、結び替えた先の本人の引けなかった分を先に埋める', async () => {
    const w = await withShortfall();
    await w.adjustAs('fa-2', 50, relinkBeforeBatch(w));
    expect(w.uncovered()).toBe(0);
    await settled(w);
  });

  it('前の本人と結ばれている間の確定待ちは、確定しても前の本人の物で、結び替えた先の本人の引けなかった分には使わない', async () => {
    const w = await withShortfall();
    const pending = await w.pendingFor('fa-2', 50);
    await w.confirm(pending.id, relinkBeforeBatch(w));
    expect(w.uncovered()).toBe(50);
    expect(w.sqlite.prepare('SELECT beneficiary_key AS k FROM mileage_grant_lots WHERE ledger_entry_id = ?').get(pending.id)).toEqual({ k: 'user:user-1' });
    expect([await w.display('fa-1'), w.usable('fa-1')]).toEqual([50, 50]);
    // 本人2の引けなかった分は残る（本人2の画面は -50 のまま、使える山は 0）。
    expect([await w.display('fa-3'), w.usable('fa-3')]).toEqual([-50, 0]);
    expect(w.brokenLots()).toEqual([]);
    expect(ownerGaps(w)).toEqual([]);
  });

  it('友だちのままで交換した分の返却は、結び替えで持ち主を確かめられない山へ戻さない', async () => {
    const w = createLotWorld();
    w.sqlite.exec(`INSERT INTO friends (id, line_user_id, display_name, user_id, line_account_id) VALUES ('fa-3', 'UA3', '三人目の友だち', 'user-2', 'acc-a')`);
    await w.grantTo('fa-2', 50, 1);
    const redemption = await w.redeemAs('fa-2', 50);
    await w.link('fa-2', 'user-1');
    await w.refund(redemption, relinkBeforeBatch(w));
    expect(w.brokenLots()).toEqual([]);
    for (const friend of ['fa-1', 'fa-3']) expect((await w.usableWithinDisplay(friend)).ok, friend).toBe(true);
  });

  it('手の増額', async () => {
    const w = await world();
    await w.adjustAs('fa-2', 50, relinkBeforeBatch(w));
    await settled(w);
  });

  it('手の減算は、結び替えた後の本人の山から減らす（前の本人の山を減らさない）', async () => {
    const w = await world();
    await w.grantTo('fa-2', 50, 1);
    await w.grantTo('fa-3', 50, 2);
    await w.adjustAs('fa-2', -50, relinkBeforeBatch(w));
    expect(w.usable('fa-1')).toBe(50);
    await settled(w);
  });

  it('期限切れの山がある人の手の減算も、結び替えた後の本人の使える山だけから減らす', async () => {
    const w = await world();
    await w.grantTo('fa-2', 50, 1, EXPIRED);
    await w.grantTo('fa-2', 50, 2);
    await w.grantTo('fa-3', 30, 3, EXPIRED);
    await w.grantTo('fa-3', 50, 4);
    await w.adjustAs('fa-2', -50, relinkBeforeBatch(w));
    expect(w.usable('fa-1')).toBe(50);
    await settled(w);
  });

  it('交換は、読んだ本人の残高で確かめて書く（結び替えた後の本人の残高で通さない）', async () => {
    const w = await world();
    await w.grantTo('fa-2', 50, 1);
    await w.grantTo('fa-3', 100, 2);
    // 結び直すのと同時に、本人1の台帳だけが 30 減る（画面の残高は 20 になり、50 の交換は通らない）。
    const wrapped = interruptBatchOnce(w.db, async () => {
      await w.link('fa-2', 'user-2');
      await postMileageEntry(w.db, {
        beneficiaryUserId: 'user-1', beneficiaryFriendId: 'fa-1', entryType: 'adjustment', status: 'available', amount: -30,
        reason: '手の調整', source: 'admin_adjustment', idempotencyKey: 'relink-ledger-only',
      });
    });
    await w.redeemAs('fa-2', 50, wrapped).catch(() => undefined);
    expect(await w.display('fa-1')).toBeGreaterThanOrEqual(0);
    expect(w.brokenLots()).toEqual([]);
  });

  it('利用可能分の取消は、付与と同じ持ち主に逆向きの行を書く', async () => {
    const w = await world();
    const grant = await w.grantTo('fa-2', 50, 1);
    await w.grantTo('fa-3', 50, 2);
    await w.revoke(grant.id, relinkBeforeBatch(w));
    expect(w.lot(grant.id).status).toBe('void');
    await settled(w);
  });

  it('結び替えた後の利用可能分の取消も、付与と同じ持ち主に逆向きの行を書く', async () => {
    const w = await world();
    const grant = await w.grantTo('fa-2', 50, 1);
    await w.grantTo('fa-3', 50, 2);
    await w.link('fa-2', 'user-2');
    await w.revoke(grant.id);
    await settled(w);
  });

  it('決めごとの取消', async () => {
    const w = await world();
    const grant = await w.grantTo('fa-2', 50, 1);
    await w.cancelByRule(grant, relinkBeforeBatch(w));
    await settled(w);
  });

  it('返却', async () => {
    const w = await world();
    await w.grantTo('fa-2', 50, 1);
    const redemption = await w.redeemAs('fa-2', 50);
    await w.refund(redemption, relinkBeforeBatch(w));
    await settled(w);
  });

  it('確定待ちの確定', async () => {
    const w = await world();
    const pending = await w.pendingFor('fa-2', 60);
    await w.confirm(pending.id, relinkBeforeBatch(w));
    await settled(w);
  });
});

describe('手の調整の結果に出す残高', () => {
  it('調整の前後の残高は、画面の残高と同じく期限切れを引いた数で出す', async () => {
    const w = createLotWorld();
    await w.grant(50, 1, EXPIRED);
    await w.grant(50, 2);
    expect(await w.display()).toBe(50);
    const up = await w.adjust(10);
    expect({ before: up.balanceBefore, after: up.balanceAfter }).toEqual({ before: 50, after: 60 });
    const down = await w.adjust(-20);
    expect({ before: down.balanceBefore, after: down.balanceAfter }).toEqual({ before: 60, after: 40 });
    expect(await w.display()).toBe(40);
  });
});

describe('二者承認の承認で手の調整がぶつかり続けた時', () => {
  it('「もう一度お試しください」の形（409）で返し、承認も台帳も書かない', async () => {
    const w = createLotWorld();
    await w.grant(10, 1);
    const request = await createMileageAdjustmentApprovalRequest(w.db, {
      lineAccountId: 'acc-a', friendId: 'fa-1', direction: 'decrease', amount: 10, reasonCategory: 'grant_correction',
      reason: '誤りの訂正', idempotencyKey: 'approval-busy', staffId: 'staff-1', staffName: '担当者',
    });
    let n = 0;
    // 毎回、書く直前に新しい山が入り、交換が読んだ山を使い切る。
    const churn = interruptEveryBatch(w.db, async () => { n += 1; await w.grant(10, 2 + n); await w.redeem(10); });
    const error = await approveMileageAdjustmentRequest(churn, {
      requestId: request.request.id, lineAccountId: 'acc-a', staffId: 'staff-2', staffName: '承認者',
    }).then(() => null, (caught: unknown) => caught as { code?: string; status?: number; message?: string });
    expect(error).toMatchObject({ code: 'mileage_lots_busy', status: 409 });
    expect(error?.message).toContain('もう一度お試しください');
    expect(w.n(`SELECT COUNT(*) AS n FROM mileage_ledger WHERE entry_type = 'adjustment'`)).toBe(0);
    expect(w.n(`SELECT COUNT(*) AS n FROM mileage_adjustment_approval_requests WHERE status = 'pending'`)).toBe(1);
  });
});
