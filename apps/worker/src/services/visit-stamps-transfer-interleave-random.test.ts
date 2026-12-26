import { describe, expect, it } from 'vitest';
import { createSwitchFixture, slotSettings, switchTenant, type SwitchFixture } from '../test-utils/visit-stamp-switch-fixture.js';
import { StampError } from './visit-stamp-rules.js';
import { offerStampReward, reconcileStampVisit, reverseStampEntry, stampWallet, useStampReward } from './visit-stamps.js';
import { stampOwnedOperation } from './visit-stamp-history.js';

/**
 * 旧カードから分けて移している途中に、来店の取消・再確認、店の押印、手での取消、特典、［続ける］、お客さまの画面を開く、
 * を乱数の順で割り込ませ、移し終わった後の合計が必ず合うことを見る。
 * いつも流すのは DEFAULT_SEEDS（約10秒）。VISIT_STAMP_RANDOM_SEEDS=all で 1〜200、数を入れると 1〜その数を流す。
 */
const DEFAULT_SEEDS = Array.from({ length: 24 }, (_, i) => i + 1);
const ALL_SEEDS = 200;
const requested = process.env.VISIT_STAMP_RANDOM_SEEDS;
const SEEDS = requested === 'all' ? range(ALL_SEEDS) : requested ? range(Number(requested)) : DEFAULT_SEEDS;

function range(count: number) {
  return Array.from({ length: count }, (_, i) => i + 1);
}

function random(seed: number) {
  let state = (seed * 2246822519) >>> 0 || 1;
  return () => {
    state ^= state << 13; state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5; state >>>= 0;
    return state / 0x100000000;
  };
}

type Step = 'touch' | 'resume' | 'cancel' | 'reconfirm' | 'grant' | 'reverse' | 'reward';
const STEPS: Step[] = ['touch', 'resume', 'cancel', 'reconfirm', 'grant', 'grant', 'reverse', 'reward'];

function setup(fx: SwitchFixture) {
  fx.friend('friend');
  fx.f.raw.exec(`INSERT INTO rt_organizations(id,account_id,name) VALUES('org','shop','試験');
    INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','試験','STORE','shop');
    INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status,line_uid) VALUES
    ('visit-1','store','walk_in','試験',1,datetime('now'),datetime('now','+1 hour'),'visited','U-friend');`);
}

/** 割り込みで許すのは 409 だけ（処理中・ほかで変わった・使える特典が無い など）。それ以外は失敗として数える。 */
async function attempt(work: () => Promise<unknown>) {
  try { await work(); return 'done'; } catch (error) {
    if (error instanceof StampError && error.status === 409) return error.code === 'operation_pending' ? 'pending' : 'refused';
    throw error;
  }
}

describe('分けて移している途中に操作が割り込んだ時の合計', () => {
  it(`乱数の${SEEDS.length}通りで、失敗0・合計のずれ0・途中の書き込み0`, async () => {
    const failures: string[] = [];
    let interleaved = 0;
    const seenPending = new Set<Step>();
    for (const seed of SEEDS) {
      const fx = await createSwitchFixture();
      try {
        const next = random(seed);
        setup(fx);
        const slot = 1 + Math.floor(next() * 2);
        const card = await fx.legacyCard('来店カード', slotSettings(slot, { firstVisitBonus: 0, receiptBonus: 0 }));
        const base = 700 + Math.floor(next() * 900);
        await fx.grant(card, 'friend', base);
        await fx.grant(card, 'friend', 2, 'manual-before');
        await reconcileStampVisit(fx.f.db, 'restaurant', 'visit-1');
        // 閉じる前に来店を取り消していた人も混ぜる。
        let visited = next() < 0.5;
        if (!visited) {
          fx.f.raw.prepare("UPDATE rt_reservations SET status='confirmed',customer_version=customer_version+1 WHERE id='visit-1'").run();
          await reconcileStampVisit(fx.f.db, 'restaurant', 'visit-1');
        }
        await fx.upgrade();
        const raw = fx.f.raw;
        const transferPending = () => !!raw.prepare("SELECT 1 FROM visit_stamp_award_operations WHERE status='pending' AND operation_key LIKE '@legacy-transfer:%'").get();
        const touch = () => stampWallet(fx.f.db, card, 'friend', 'shop', undefined, true);
        await attempt(touch);
        if (!transferPending()) throw new Error('1回の接触で移し終わった');
        const grants: Array<{ key: string; count: number }> = [];
        const steps = 6 + Math.floor(next() * 8);
        for (let s = 0; s < steps; s++) {
          const step = STEPS[Math.floor(next() * STEPS.length)];
          const mid = transferPending();
          const legacyBefore = raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries e JOIN visit_stamp_cards c ON c.id=e.card_id WHERE c.reward_rule='balance'").get();
          let result: string;
          if (step === 'touch') result = await attempt(touch);
          else if (step === 'resume') {
            const root = raw.prepare("SELECT id FROM visit_stamp_award_operations WHERE operation_key LIKE '@legacy-transfer:%'").get() as { id: string };
            result = await attempt(() => stampOwnedOperation(fx.f.db, card, 'friend', 'shop', root.id, true));
          } else if (step === 'cancel' || step === 'reconfirm') {
            visited = step === 'reconfirm';
            raw.prepare('UPDATE rt_reservations SET status=?,customer_version=customer_version+1 WHERE id=?').run(visited ? 'visited' : 'confirmed', 'visit-1');
            result = await attempt(() => reconcileStampVisit(fx.f.db, 'restaurant', 'visit-1'));
          } else if (step === 'grant') {
            const key = `grant-${seed}-${s}`, count = 1 + Math.floor(next() * 3);
            grants.push({ key, count });
            result = await attempt(() => fx.grant(card, 'friend', count, key));
          } else if (step === 'reverse') {
            const id = (raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key='manual-before'").get() as { id: string }).id;
            result = await attempt(() => reverseStampEntry(fx.f.db, id, switchTenant, 'staff', '取消'));
          } else {
            const issue = raw.prepare("SELECT id FROM visit_stamp_issued_cards WHERE progress=slot_count AND status IN('full','closed') ORDER BY ordinal LIMIT 1").get() as { id: string } | undefined;
            result = issue ? await attempt(async () => {
              const offer = await offerStampReward(fx.f.db, card, 'friend', 'shop', 'goal', `goal-${seed}-${s}`, issue.id);
              await useStampReward(fx.f.db, offer.id, 'friend', 'shop', 'staff', '1234');
            }) : 'skipped';
          }
          if (mid) {
            interleaved += 1;
            if (result === 'pending') seenPending.add(step);
            // 途中は旧カードに1行も書かない（引継を進める処理は旧カードの台帳に書かない）。
            const legacyAfter = raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries e JOIN visit_stamp_cards c ON c.id=e.card_id WHERE c.reward_rule='balance'").get();
            if (JSON.stringify(legacyAfter) !== JSON.stringify(legacyBefore)) failures.push(`seed ${seed} step ${s} ${step}: 途中に旧カードへ書いた`);
          }
        }
        for (let i = 0; i < 60 && transferPending(); i++) await attempt(touch);
        if (transferPending()) throw new Error('引継が終わらない');
        // 待たせた来店の取消・再確認は、移し終わった後の自動処理で1回だけ反映する。
        await reconcileStampVisit(fx.f.db, 'restaurant', 'visit-1');
        await reconcileStampVisit(fx.f.db, 'restaurant', 'visit-1');
        for (const g of grants) {
          const pending = raw.prepare("SELECT o.* FROM visit_stamp_award_operations o JOIN visit_stamp_entries e ON e.id=o.source_entry_id WHERE e.idempotency_key=? AND o.status='pending'").get(g.key);
          if (pending) await attempt(() => fx.grant(card, 'friend', g.count, g.key));
        }
        const accepted = grants.filter(g => raw.prepare('SELECT 1 FROM visit_stamp_entries WHERE idempotency_key=?').get(g.key)).reduce((n, g) => n + g.count, 0);
        const reversed = raw.prepare("SELECT 1 FROM visit_stamp_entries inverse JOIN visit_stamp_entries e ON e.id=inverse.original_id WHERE e.idempotency_key='manual-before'").get() ? 2 : 0;
        const expected = base + 2 + (visited ? 1 : 0) + accepted - reversed;
        const total = (raw.prepare('SELECT COALESCE(SUM(progress),0) n FROM visit_stamp_issued_cards').get() as { n: number }).n;
        if (total !== expected) failures.push(`seed ${seed}: 合計 ${total} / 期待 ${expected}`);
        const pendingLeft = (raw.prepare("SELECT COUNT(*) n FROM visit_stamp_award_operations WHERE status='pending'").get() as { n: number }).n;
        if (pendingLeft) failures.push(`seed ${seed}: 待ちの操作が ${pendingLeft} 件残った`);
      } catch (error) {
        failures.push(`seed ${seed}: ${String(error)}`);
      } finally {
        fx.f.raw.close();
      }
    }
    expect(failures).toEqual([]);
    expect(interleaved).toBeGreaterThan(SEEDS.length);
    if (SEEDS === DEFAULT_SEEDS) expect([...seenPending]).toEqual(expect.arrayContaining(['cancel', 'grant', 'reconfirm', 'reverse', 'reward']));
  }, 600_000);
});
