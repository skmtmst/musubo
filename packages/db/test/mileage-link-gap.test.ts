/**
 * 友だちを本人へ結ぶ処理の途中（書き込みと書き込みの間）に、別のマイルの操作が割り込んでも、
 * 台帳・山・財布が同じ持ち主でそろい、画面の残高と使える量が合うことを見る。
 *
 * 割り込む場所: 結び付けの最初の書き込みの前／最初と次の書き込みの間／引けなかった分を埋める前。
 * 割り込む操作: 返却・交換・付与・決めごとの取消・期限切れの付与・2人の承認・スタッフの取消・確定待ちの確定。
 * 初めての結び付けと、結んだ後の結び替えの両方。途中で落ちた後の続き、本人の山と財布が先に有る時も見る。
 */
import { describe, expect, it } from 'vitest';
import { createLotWorld, EXPIRED, interruptBatchAt, interruptReadOnce, type LotWorld } from './mileage-lot-fixture.js';
import { approveMileageAdjustmentRequest, createMileageAdjustmentApprovalRequest } from '../src/mileage/approvals.js';
import { linkFriendToUser } from '../src/users.js';

type Step = { name: string; prepare: (w: LotWorld) => Promise<() => Promise<unknown>> };

/** 割り込む操作。prepare で前の状態を作り、返した関数が割り込みの中で走る（どれも、結び付けが無くても通る操作）。 */
const STEPS: Step[] = [
  { name: '返却', prepare: async (w) => { await w.grantTo('fa-2', 50, 1); const id = await w.redeemAs('fa-2', 50); return () => w.refund(id); } },
  { name: '交換', prepare: async (w) => { await w.grantTo('fa-2', 60, 1); return () => w.redeemAs('fa-2', 50); } },
  { name: '付与', prepare: async (w) => { await w.grantTo('fa-2', 30, 1); return () => w.grantTo('fa-2', 20, 2); } },
  { name: '決めごとの取消', prepare: async (w) => { const g = await w.grantTo('fa-2', 50, 1); await w.grantTo('fa-2', 20, 2); return () => w.cancelByRule(g); } },
  { name: '期限切れの付与', prepare: async (w) => { await w.grantTo('fa-2', 30, 1); return () => w.grantTo('fa-2', 40, 2, EXPIRED); } },
  {
    name: '2人の承認',
    prepare: async (w) => {
      await w.grantTo('fa-2', 30, 1);
      const { request } = await createMileageAdjustmentApprovalRequest(w.db, {
        lineAccountId: 'acc-a', friendId: 'fa-2', direction: 'increase', amount: 25, reasonCategory: 'grant_correction',
        reason: '補填', idempotencyKey: `req-${Math.random()}`, staffId: 'staff-1', staffName: '担当A',
      });
      return () => approveMileageAdjustmentRequest(w.db, { requestId: request.id, lineAccountId: 'acc-a', staffId: 'staff-2', staffName: '担当B' });
    },
  },
  { name: 'スタッフの取消', prepare: async (w) => { const g = await w.grantTo('fa-2', 50, 1); await w.grantTo('fa-2', 20, 2); return () => w.revoke(g.id); } },
  { name: '確定待ちの確定', prepare: async (w) => { await w.grantTo('fa-2', 10, 1); const p = await w.pendingFor('fa-2', 40); return () => w.confirm(p.id); } },
];

/** 結び付けの中の割り込む場所。 */
const GAPS: Array<{ name: string; wrap: (db: D1Database, step: () => Promise<unknown>) => D1Database }> = [
  { name: '最初の書き込みの前', wrap: (db, step) => interruptBatchAt(db, 0, step) },
  { name: '最初と次の書き込みの間', wrap: (db, step) => interruptBatchAt(db, 1, step) },
  { name: '引けなかった分を埋める前', wrap: (db, step) => interruptReadOnce(db, /SELECT DISTINCT sl\.program_id/, step) },
];

/** 持ち主ごとの「台帳の使える合計 = 山の残り − 引けなかった分」がずれている持ち主。 */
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

/** 財布の表（交換の守りが読む）が、その持ち主の台帳の使える合計と合わない物と、結んだ友だちの名義に残った物。 */
function walletGaps(w: LotWorld) {
  return w.sqlite.prepare(`SELECT wallet.beneficiary_key AS k, wallet.available AS wallet,
      COALESCE((SELECT SUM(ml.amount) FROM mileage_ledger ml LEFT JOIN friends f ON f.id = ml.beneficiary_friend_id
        WHERE ml.status = 'available' AND ml.program_id = wallet.program_id
          AND CASE WHEN COALESCE(ml.beneficiary_user_id, f.user_id) IS NOT NULL
                THEN 'user:' || COALESCE(ml.beneficiary_user_id, f.user_id) ELSE 'friend:' || ml.beneficiary_friend_id END = wallet.beneficiary_key), 0) AS ledger
    FROM mileage_wallets wallet`).all()
    .filter((row) => {
      const { k, wallet, ledger } = row as { k: string; wallet: number; ledger: number };
      return wallet !== ledger || k === 'friend:fa-2';
    });
}

async function settled(w: LotWorld, label: string) {
  expect(w.brokenLots(), label).toEqual([]);
  expect(ownerGaps(w), label).toEqual([]);
  expect(walletGaps(w), label).toEqual([]);
  for (const friend of ['fa-1', 'fa-2', 'fa-3']) {
    const shown = await w.display(friend);
    expect({ friend, usable: w.usable(friend) }, label).toEqual({ friend, usable: Math.max(0, shown) });
  }
}

function world(linkedFirst: boolean) {
  const w = createLotWorld();
  w.sqlite.exec(`INSERT INTO friends (id, line_user_id, display_name, user_id, line_account_id) VALUES ('fa-3', 'UA3', '三人目の友だち', 'user-2', 'acc-a')`);
  return { w, ready: linkedFirst ? w.link('fa-2', 'user-1') : Promise.resolve(true) };
}

describe('結び付けの途中に別の操作が割り込んだ時', () => {
  for (const relink of [false, true]) {
    for (const gap of GAPS) {
      for (const step of STEPS) {
        it(`${relink ? '結び替え' : '初めての結び付け'}・${gap.name}・${step.name}`, async () => {
          const { w, ready } = world(relink);
          await ready;
          const run = await step.prepare(w);
          let outcome = '';
          const target = relink ? 'user-2' : 'user-1';
          const linked = await linkFriendToUser(gap.wrap(w.db, async () => {
            await run().then(() => { outcome = 'done'; }, (error: unknown) => { outcome = `refused:${(error as Error).message}`; });
          }), 'fa-2', target);
          expect(linked).toBe(true);
          // 結び替えでは、前の本人と結ばれている間に得たマイルは前の本人に残る。結び付きが今回の本人へ移った後の交換は、
          // 今回の本人の残高（0）で見るので断られるのが正しい。移る前（最初の書き込みの前）の交換は前の本人の残高で通る。
          const refusedAfterMove = relink && step.name === '交換' && gap !== GAPS[0];
          expect(outcome).toBe(refusedAfterMove ? 'refused:交換に必要なマイルが足りません' : 'done');
          await settled(w, `${gap.name}・${step.name}`);
        });
      }
    }
  }
});

describe('結び付けが途中で落ちた時', () => {
  const failAt = (db: D1Database, index: number) => {
    let count = 0;
    return new Proxy(db, {
      get(target, name) {
        const value = Reflect.get(target, name);
        if (name !== 'batch') return typeof value === 'function' ? value.bind(target) : value;
        return async (statements: D1PreparedStatement[]) => {
          if (count++ === index) throw new Error('D1_DOWN');
          return target.batch(statements);
        };
      },
    });
  };

  for (const relink of [false, true]) {
    for (const index of [0, 1, 2]) {
      it(`${relink ? '結び替え' : '初めての結び付け'}：${index + 1}回目の書き込みで落ちても、もう一度結ぶと続きからそろう`, async () => {
        const { w, ready } = world(relink);
        await ready;
        await w.grantTo('fa-2', 50, 1);
        const used = await w.grantTo('fa-2', 30, 2);
        await w.redeemAs('fa-2', 40);
        await w.cancelByRule(used);
        const target = relink ? 'user-2' : 'user-1';
        await linkFriendToUser(failAt(w.db, index), 'fa-2', target).catch(() => undefined);
        expect(await w.link('fa-2', target)).toBe(true);
        await settled(w, `落ちた後の続き ${index}`);
      });
    }
  }
});

describe('本人の山と財布が先に有る時', () => {
  it('同じ本人の印の山と財布が有っても、結び付けは1回で通り、2回目も変わらない', async () => {
    const { w } = world(false);
    await w.grant(40, 1);
    await w.grantTo('fa-2', 50, 2);
    await w.redeemAs('fa-2', 20);
    expect(await w.link('fa-2', 'user-1')).toBe(true);
    await settled(w, '1回目');
    const before = w.sqlite.prepare('SELECT beneficiary_key, available FROM mileage_wallets ORDER BY beneficiary_key').all();
    expect(await w.link('fa-2', 'user-1')).toBe(true);
    expect(w.sqlite.prepare('SELECT beneficiary_key, available FROM mileage_wallets ORDER BY beneficiary_key').all()).toEqual(before);
    expect([await w.display('fa-1'), await w.display('fa-2')]).toEqual([70, 70]);
    await settled(w, '2回目');
  });
});
