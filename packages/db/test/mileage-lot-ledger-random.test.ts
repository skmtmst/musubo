/**
 * 付与（2人の友だち）・交換・手の調整・取消（スタッフ・取消の条件）・別の交換の返却・期限切れ・本人統合を乱数の順番で混ぜ、
 * ときどき2つを同時に走らせても、毎回次を守る。
 * - どの友だちも、交換に使える量（期限内の山の残り）が画面の残高（負なら0）を超えない（超えると画面より多く交換できる）。
 * - 交換だけが走った手順で、画面の残高が下がって負になっていない（交換で残高をマイナスにしない）。
 * - お客さまが損をしない：台帳の合計 ＝ 山の合計（期限切れも含む）− 取消の時に引けずにまだ埋まっていない量。
 * - 山は元の量を超えず、負にもならない。
 * 手の調整の減算は、期限内の山で足りる量だけを1つずつ走らせる（期限切れの山を減らさない扱いは、この試験の外）。
 */
import { describe, expect, it } from 'vitest';
import { MileageV6Error } from '../src/mileage/admin-operations.js';
import { MileageRewardError } from '../src/mileage/rewards.js';
import { MileageAdjustmentError } from '../src/mileage/index.js';
import { createLotWorld, EXPIRED, type LotWorld } from './mileage-lot-fixture.js';

const SEEDS = 300;
const FRIENDS = ['fa-1', 'fa-2'];
const STEPS = 16;
const FUTURE = '2099-01-01T00:00:00.000+09:00';

function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 断られるのは普通のこと（足りない・同時に動いた・もう取消済み）。それ以外の失敗は試験を落とす。 */
async function allowRefusal(run: () => Promise<unknown>): Promise<void> {
  try { await run(); } catch (error) {
    if (error instanceof MileageV6Error || error instanceof MileageRewardError || error instanceof MileageAdjustmentError) return;
    if (error instanceof Error && ['MILEAGE_LOTS_BUSY', 'Failed to post mileage entry'].includes(error.message)) return;
    if (error instanceof Error && error.message.includes('UNIQUE constraint failed: mileage_ledger.reverses_entry_id')) return;
    throw error;
  }
}

function steps(w: LotWorld, next: () => number) {
  const pick = <T>(items: T[]): T | undefined => (items.length ? items[Math.floor(next() * items.length)] : undefined);
  const openGrants = () => w.sqlite.prepare(`SELECT g.id, g.amount FROM mileage_ledger g
    WHERE g.entry_type = 'grant' AND g.status = 'available'
      AND NOT EXISTS (SELECT 1 FROM mileage_ledger r WHERE r.reverses_entry_id = g.id)`).all() as Array<{ id: string; amount: number }>;
  const linked = () => w.n(`SELECT COUNT(*) AS n FROM friends WHERE id = 'fa-2' AND user_id IS NOT NULL`) > 0;
  const refundable = () => (w.sqlite.prepare(`SELECT id FROM mileage_redemptions WHERE status = 'reserved'`).all() as Array<{ id: string }>).map((row) => row.id);
  let day = 0;
  const ops: Array<{ name: string; make: () => (() => Promise<unknown>) | null; alone?: boolean }> = [
    { name: '付与', make: () => {
      const amount = 10 * (1 + Math.floor(next() * 10));
      const roll = next();
      const expiresAt = roll < 0.2 ? EXPIRED : roll < 0.5 ? FUTURE : undefined;
      day += 1;
      return () => w.grant(amount, day, expiresAt);
    } },
    { name: 'もう一人へ付与', make: () => {
      const amount = 10 * (1 + Math.floor(next() * 10));
      const expiresAt = next() < 0.2 ? EXPIRED : undefined;
      day += 1;
      return () => w.grantTo('fa-2', amount, day, expiresAt);
    } },
    { name: '交換', make: () => { const miles = pick([10, 20, 30, 50])!; return () => w.redeem(miles); } },
    { name: 'もう一人の交換', make: () => { const miles = pick([10, 20, 30, 50])!; return () => w.redeemAs('fa-2', miles); } },
    { name: '本人統合', alone: true, make: () => (linked() ? null : () => w.link('fa-2', 'user-1')) },
    { name: '手の調整で足す', make: () => { const amount = 10 * (1 + Math.floor(next() * 5)); return () => w.adjust(amount); } },
    { name: '手の調整で減らす', alone: true, make: () => {
      const share = next();
      return async () => {
        // この友だちの期限内の山と画面の残高の、どちらでも足りる量だけ減らす。
        const room = Math.min(w.usable('fa-1'), await w.display('fa-1'));
        if (room < 10) return;
        await w.adjust(-10 * (1 + Math.floor(share * Math.min(5, Math.floor(room / 10)))));
      };
    } },
    { name: 'スタッフの取消', make: () => { const grant = pick(openGrants()); return grant ? () => w.revoke(grant.id) : null; } },
    { name: '取消の条件', make: () => { const grant = pick(openGrants()); return grant ? () => w.cancelByRule(grant) : null; } },
    { name: '返却', make: () => { const id = pick(refundable()); return id ? () => w.refund(id) : null; } },
    { name: '期限切れ', make: () => {
      const lot = pick(w.sqlite.prepare(`SELECT ledger_entry_id AS id FROM mileage_grant_lots WHERE status = 'available' AND expires_at IS NOT ?`).all(EXPIRED) as Array<{ id: string }>);
      return lot ? async () => { w.sqlite.prepare('UPDATE mileage_grant_lots SET expires_at = ? WHERE ledger_entry_id = ?').run(EXPIRED, lot.id); } : null;
    } },
  ];
  return { ops, pick };
}

describe('乱数の順番でも画面の残高より多く使えず、台帳と山がそろう', () => {
  it(`${SEEDS}個の種で、毎回の操作の後に使える量が画面の残高を超えず、交換で残高が負にならず、台帳と山がそろう`, async () => {
    const failures: string[] = [];
    for (let seed = 1; seed <= SEEDS && failures.length === 0; seed += 1) {
      const w = createLotWorld();
      const next = random(seed);
      const { ops } = steps(w, next);
      const log: string[] = [];
      try {
        for (let step = 0; step < 3; step += 1) await w.grant(50 + 10 * step, 100 + step);
        for (let step = 0; step < STEPS; step += 1) {
          const together = next() < 0.3;
          const first = ops[Math.floor(next() * ops.length)]!;
          const second = together ? ops[Math.floor(next() * ops.length)]! : null;
          if (second && (first.alone || second.alone)) continue;
          const runs = [first, ...(second ? [second] : [])].map((op) => ({ name: op.name, run: op.make() }))
            .filter((item): item is { name: string; run: () => Promise<unknown> } => item.run !== null);
          log.push(runs.map((item) => item.name).join(' と '));
          const shownBefore = await Promise.all(FRIENDS.map((friendId) => w.display(friendId)));
          await Promise.all(runs.map((item) => allowRefusal(item.run)));
          const people = await Promise.all(FRIENDS.map((friendId) => w.usableWithinDisplay(friendId)));
          const onlyExchanges = runs.length > 0 && runs.every((item) => item.name.includes('交換'));
          const books = {
            people,
            // 交換だけが走った手順で残高が下がるのは、交換が通った時だけ。通った交換が残高を負にしていないこと。
            negativeAfterExchange: onlyExchanges && people.some((person, index) => person.display < 0 && person.display < shownBefore[index]!),
            ledger: w.ledger(), lots: w.lots() - w.uncovered(), broken: w.brokenLots(),
          };
          if (people.some((person) => !person.ok) || books.negativeAfterExchange || books.ledger !== books.lots || books.broken.length) {
            failures.push(`seed ${seed}: ${log.join(' → ')} => ${JSON.stringify(books)}`);
            break;
          }
        }
      } finally {
        w.sqlite.close();
      }
    }
    expect(failures).toEqual([]);
  }, 600_000);
});
