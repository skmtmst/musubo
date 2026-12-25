import { describe, expect, it } from 'vitest';
import type { VisitStampSettings } from '@line-crm/shared';
import { createSwitchFixture, projectedAndActual, slotSettings, type SwitchFixture } from '../test-utils/visit-stamp-switch-fixture.js';
import { currentStampTierCardId, offerStampReward, stampWallet, useStampReward } from './visit-stamps.js';

/**
 * いつも流すのは、残りの多い人・移して上の種類へ上がる人・期限切れの人をそれぞれ含む種だけ（約10秒）。
 * VISIT_STAMP_RANDOM_SEEDS=all で 1〜300 の全部、数を入れると 1〜その数を流す。
 */
const DEFAULT_SEEDS = [
  3, 5, 7, 12, 13, 22, 42, 44, 45, 50, 51, 55,
  6, 19, 20, 21, 24, 29, 35, 53,
  11, 33, 40, 48, 49, 61,
  9, 16, 17, 18, 41, 43,
  10, 30, 46, 60,
  1, 2, 14, 15,
];
const ALL_SEEDS = 300;
const requested = process.env.VISIT_STAMP_RANDOM_SEEDS;
const SEEDS = requested === 'all' ? range(ALL_SEEDS) : requested ? range(Number(requested)) : DEFAULT_SEEDS;
const HOLDERS = 4;

function range(count: number) {
  return Array.from({ length: count }, (_, i) => i + 1);
}

function random(seed: number) {
  let state = seed * 2654435761 >>> 0 || 1;
  return () => {
    state ^= state << 13; state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5; state >>>= 0;
    return state / 0x100000000;
  };
}

/** 種類1〜3枚の組を作る。上の種類ほど後に作り、下の種類からつなぐ。 */
async function program(fx: SwitchFixture, next: () => number) {
  const tiers = 1 + Math.floor(next() * 3);
  const names = ['ノーマル', 'シルバー', 'ゴールド'];
  const slots: number[] = [];
  let upper: string | undefined;
  const ids: string[] = [];
  for (let t = tiers - 1; t >= 0; t--) {
    const slot = 2 + Math.floor(next() * 19);
    const extra: Partial<VisitStampSettings> = {
      tier: (['normal', 'silver', 'gold'] as const)[t],
      receiptBonus: t > 0 ? Math.floor(next() * 4) : 0,
      ...(upper ? { completion: 'next_card' as const, nextCardId: upper, upgradeAfterGoals: 1 + Math.floor(next() * 2) } : {}),
    };
    upper = await fx.legacyCard(names[t], slotSettings(slot, extra));
    ids.unshift(upper);
    slots.unshift(slot);
  }
  return { first: ids[0], slots };
}

/** 旧ルールのまま押す・ゴールの特典を使うを乱数で繰り返し、残りの多い人も混ぜる（1回の接触を超える量は別の試験で見る）。 */
async function history(fx: SwitchFixture, first: string, slots: number[], friendId: string, next: () => number) {
  const steps = 1 + Math.floor(next() * 4);
  for (let step = 0; step < steps; step++) {
    const card = await currentStampTierCardId(fx.f.db, first, friendId);
    const slot = (JSON.parse((fx.f.raw.prepare('SELECT settings_json FROM visit_stamp_cards WHERE id=?').get(card) as { settings_json: string }).settings_json) as VisitStampSettings).slotCount!;
    const large = next() < 0.35;
    // 多い人は1回で最小のマスの最大12枚分。4回重なっても、どの種類で移しても1回の接触で移し切れる量（約60枚）に収める。
    const smallest = Math.min(...slots);
    const count = large ? smallest * (3 + Math.floor(next() * 10)) + Math.floor(next() * slot) : 1 + Math.floor(next() * slot * 2);
    await fx.grant(card, friendId, Math.min(count, 10000));
    const wallet = await stampWallet(fx.f.db, card, friendId, 'shop');
    if (next() < 0.4 && wallet.balance >= slot) {
      const offer = await offerStampReward(fx.f.db, card, friendId, 'shop', 'goal', `goal-${friendId}-${step}`);
      await useStampReward(fx.f.db, offer.id, friendId, 'shop', 'staff', '1234');
    }
  }
}

describe('切り替え後に書き込まずに見せる値と、実際に移した後の値', () => {
  it(`乱数の${SEEDS.length}通り・各${HOLDERS}人で、失敗0・値のずれ0・並びのずれ0`, async () => {
    const failures: string[] = [];
    const mismatches: string[] = [];
    const seen = { large: 0, movedUp: 0, expired: 0 };
    let holders = 0;
    for (const seed of SEEDS) {
      const fx = await createSwitchFixture();
      const kinds = new Set<string>();
      try {
        const next = random(seed);
        const { first, slots } = await program(fx, next);
        const friends = Array.from({ length: HOLDERS }, (_, i) => `s${seed}-h${i}`);
        const before = new Map<string, string>();
        const expired = new Set<string>();
        for (const friendId of friends) {
          fx.friend(friendId);
          await history(fx, first, slots, friendId, next);
          before.set(friendId, await currentStampTierCardId(fx.f.db, first, friendId));
          // 旧カードの期限が切れた人も混ぜる。
          if (next() < 0.15) {
            fx.f.raw.prepare("UPDATE visit_stamp_wallets SET expires_at=datetime('now','-1 day') WHERE friend_id=? AND balance>0").run(friendId);
            expired.add(friendId);
          }
        }
        await fx.upgrade();
        for (const friendId of friends) {
          holders += 1;
          const balance = (fx.f.raw.prepare('SELECT COALESCE(MAX(balance),0) n FROM visit_stamp_wallets WHERE friend_id=?').get(friendId) as { n: number }).n;
          if (balance > Math.max(...slots) * 3 && !expired.has(friendId)) { seen.large += 1; kinds.add('large'); }
          if (expired.has(friendId)) { seen.expired += 1; kinds.add('expired'); }
          try {
            const { projected, actual } = await projectedAndActual(fx, first, friendId);
            if (actual.cardId !== before.get(friendId)) { seen.movedUp += 1; kinds.add('movedUp'); }
            if (JSON.stringify(projected) !== JSON.stringify(actual)) mismatches.push(`seed ${seed} ${friendId}: ${JSON.stringify(projected)} / ${JSON.stringify(actual)}`);
          } catch (error) {
            failures.push(`seed ${seed} ${friendId}: ${String(error)}`);
          }
        }
      } finally {
        fx.f.raw.close();
      }
      if (process.env.VISIT_STAMP_RANDOM_REPORT) process.stderr.write(`SEED ${seed} ${[...kinds].sort().join(',')}\n`);
    }
    expect(failures).toEqual([]);
    expect(mismatches).toEqual([]);
    expect(holders).toBe(SEEDS.length * HOLDERS);
    expect(seen.large).toBeGreaterThan(0);
    expect(seen.movedUp).toBeGreaterThan(0);
    expect(seen.expired).toBeGreaterThan(0);
  }, 600_000);
});
