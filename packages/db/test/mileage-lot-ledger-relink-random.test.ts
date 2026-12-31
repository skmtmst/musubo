/**
 * 友だち3人（本人1・まだ結んでいない友だち・本人2）に、付与（期限切れ・期限が読めない物を含む）・手の調整の足し引き・交換・返却・
 * スタッフの取消・取消の条件・確定待ちと確定・初めての結び付け・結び替え（本人1と本人2の往復）を乱数の順で混ぜ、毎手順のあとに次を守る。
 * - 山が壊れない。台帳の合計 ＝ 山の合計 − 引けなかった分。
 * - どの友だちも、使える山が画面の残高（負なら0）を超えない。引けなかった分が無い時は、画面の残高と使える山が同じ。
 * - 引けなかった分が無い時、財布ごとの画面の残高の合計 ＝ 台帳 − 期限切れ・期限が読めない山の残り（二重にも数えず、消えもしない）。
 */
import { describe, expect, it } from 'vitest';
import { MileageV6Error } from '../src/mileage/admin-operations.js';
import { MileageRewardError } from '../src/mileage/rewards.js';
import { MileageAdjustmentError } from '../src/mileage/index.js';
import { createLotWorld, EXPIRED, type LotWorld } from './mileage-lot-fixture.js';

const SEEDS = 200;
const STEPS = 18;
const FRIENDS = ['fa-1', 'fa-2', 'fa-3'] as const;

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

/** 断られるのは普通のこと（足りない・同時に動いた・もう取消済み）。それ以外の失敗は返して試験を落とす。 */
async function refusalOnly(run: () => Promise<unknown>): Promise<string | null> {
  try { await run(); return null; } catch (error) {
    if (error instanceof MileageV6Error || error instanceof MileageRewardError || error instanceof MileageAdjustmentError) return null;
    const message = error instanceof Error ? error.message : String(error);
    if (['MILEAGE_LOTS_BUSY', 'Failed to post mileage entry'].includes(message)) return null;
    if (message.includes('UNIQUE constraint failed: mileage_ledger.reverses_entry_id')) return null;
    return message;
  }
}

function world() {
  const w = createLotWorld();
  w.sqlite.exec(`INSERT INTO friends (id, line_user_id, display_name, user_id, line_account_id) VALUES ('fa-3', 'UA3', '三人目の友だち', 'user-2', 'acc-a')`);
  return w;
}

function moves(w: LotWorld, next: () => number) {
  const pick = <T>(items: readonly T[]): T | undefined => (items.length ? items[Math.floor(next() * items.length)] : undefined);
  const amount = () => 10 * (1 + Math.floor(next() * 10));
  const userOf = (friendId: string) => (w.sqlite.prepare('SELECT user_id AS u FROM friends WHERE id = ?').get(friendId) as { u: string | null }).u;
  const openGrants = () => w.sqlite.prepare(`SELECT g.id, g.amount FROM mileage_ledger g
    WHERE g.entry_type = 'grant' AND g.status = 'available'
      AND NOT EXISTS (SELECT 1 FROM mileage_ledger r WHERE r.reverses_entry_id = g.id)`).all() as Array<{ id: string; amount: number }>;
  const ids = (sql: string) => (w.sqlite.prepare(sql).all() as Array<{ id: string }>).map((row) => row.id);
  let day = 0;
  type Move = { label: string; run: () => Promise<unknown> } | null;
  return [
    (): Move => {
      const friendId = pick(FRIENDS)!; const miles = amount(); const roll = next(); day += 1; const d = day;
      const expiresAt = roll < 0.15 ? EXPIRED : roll < 0.2 ? '読めない期限' : undefined;
      return { label: `${friendId}へ付与${miles}${expiresAt ? `（${expiresAt === EXPIRED ? '期限切れ' : '読めない期限'}）` : ''}`, run: () => w.grantTo(friendId, miles, d, expiresAt) };
    },
    (): Move => { const f = pick(FRIENDS)!; const m = amount(); return { label: `${f}へ調整+${m}`, run: () => w.adjustAs(f, m) }; },
    (): Move => { const f = pick(FRIENDS)!; const m = pick([10, 20, 30, 50])!; return { label: `${f}から調整-${m}`, run: () => w.adjustAs(f, -m) }; },
    (): Move => { const f = pick(FRIENDS)!; const m = pick([10, 20, 30, 50])!; return { label: `${f}が交換${m}`, run: () => w.redeemAs(f, m) }; },
    (): Move => { const id = pick(ids(`SELECT id FROM mileage_redemptions WHERE status = 'reserved'`)); return id ? { label: '返却', run: () => w.refund(id) } : null; },
    (): Move => { const g = pick(openGrants()); return g ? { label: `スタッフの取消${g.amount}`, run: () => w.revoke(g.id) } : null; },
    (): Move => { const g = pick(openGrants()); return g ? { label: `取消の条件${g.amount}`, run: () => w.cancelByRule(g) } : null; },
    (): Move => { const f = pick(FRIENDS)!; const m = amount(); return { label: `${f}へ確定待ち${m}`, run: () => w.pendingFor(f, m) }; },
    (): Move => { const id = pick(ids(`SELECT id FROM mileage_ledger WHERE status = 'pending'`)); return id ? { label: '確定', run: () => w.confirm(id) } : null; },
    (): Move => {
      if (userOf('fa-2')) return null; const u = pick(['user-1', 'user-2'])!;
      return { label: `fa-2を${u}へ初めて結ぶ`, run: () => w.link('fa-2', u) };
    },
    (): Move => {
      const now = userOf('fa-2'); if (!now) return null; const u = now === 'user-1' ? 'user-2' : 'user-1';
      return { label: `fa-2を${now}から${u}へ結び替え`, run: () => w.link('fa-2', u) };
    },
  ];
}

async function problems(w: LotWorld): Promise<string[]> {
  const found: string[] = [];
  const uncovered = w.uncovered();
  const held = w.n(`SELECT SUM(remaining_amount) AS n FROM mileage_grant_lots
    WHERE status = 'available' AND remaining_amount > 0 AND expires_at IS NOT NULL
      AND (julianday(expires_at) IS NULL OR julianday(expires_at) <= julianday('now'))`);
  if (w.brokenLots().length) found.push('山が壊れた');
  if (w.ledger() !== w.lots() - uncovered) found.push(`台帳${w.ledger()}≠山${w.lots()}−引けなかった分${uncovered}`);
  for (const friendId of FRIENDS) {
    const shown = await w.display(friendId);
    const usable = w.usable(friendId);
    if (usable > Math.max(0, shown)) found.push(`${friendId} 使える${usable}>画面${shown}`);
    else if (uncovered === 0 && shown !== usable) found.push(`${friendId} 画面${shown}≠使える${usable}`);
  }
  const wallets = (w.sqlite.prepare(`SELECT MIN(id) AS id FROM friends GROUP BY COALESCE('user:' || user_id, 'friend:' || id)`).all() as Array<{ id: string }>);
  const total = (await Promise.all(wallets.map((row) => w.display(row.id)))).reduce((sum, value) => sum + value, 0);
  if (uncovered === 0 && total !== w.ledger() - held) found.push(`画面の合計${total}≠台帳${w.ledger()}−控え${held}`);
  return found;
}

describe('結び替え・往復・初めての結び付けを乱数で混ぜる', () => {
  it(`${SEEDS}個の種で、どの手順のあとも画面の残高・使える山・台帳・合計がそろう`, async () => {
    const failures: string[] = [];
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const w = world();
      const next = random(seed);
      const all = moves(w, next);
      const log: string[] = [];
      try {
        for (const friendId of FRIENDS) await w.grantTo(friendId, 50, 1);
        for (let step = 0; step < STEPS; step += 1) {
          const move = all[Math.floor(next() * all.length)]!();
          if (!move) continue;
          log.push(move.label);
          const crashed = await refusalOnly(move.run);
          const found = crashed ? [`想定外の失敗 ${crashed}`] : await problems(w);
          if (found.length) { failures.push(`seed ${seed}: ${log.join(' → ')} => ${found.join(' / ')}`); break; }
        }
      } finally {
        w.sqlite.close();
      }
    }
    expect(failures).toEqual([]);
  }, 600_000);
});
