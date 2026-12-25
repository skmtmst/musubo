/**
 * マイルの山と台帳を照らす試験の共通の場。作り物の友だち1人と店1つで、付与・交換・手の調整・取消・返却を呼ぶ。
 * どの口も、割り込みを入れるための別の DB を渡せる。
 */
import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { postMileageAdjustment, postMileageEntry } from '../src/mileage/index.js';
import { voidMileageLedgerEntry } from '../src/mileage/approvals.js';
import {
  createMileageRewardDraft, importMileageRewardCodes, publishMileageReward,
  refundMileageRewardRedemption, reserveMileageRewardRedemption,
} from '../src/mileage/rewards.js';
import { asD1 } from './d1-test-helper.js';

export const EXPIRED = '2026-10-01T00:00:00.000+09:00';

let template: Buffer | null = null;
/** 表を作った空の DB の写し。種ごとに作り直すと遅いので、1回作って写す。 */
function freshDatabase(): Database.Database {
  if (!template) {
    const first = new Database(':memory:');
    first.exec(readFileSync(join(import.meta.dirname, '..', 'bootstrap.sql'), 'utf8'));
    template = first.serialize();
    first.close();
  }
  return new Database(template);
}

export function createLotWorld() {
  const sqlite = freshDatabase();
  sqlite.exec(`
    INSERT INTO users (id, display_name) VALUES ('user-1', '本人');
    INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret) VALUES ('acc-a', 'ch-a', 'A', 'token', 'secret');
    INSERT INTO friends (id, line_user_id, display_name, user_id, line_account_id) VALUES ('fa-1', 'UA1', '見本の友だち', 'user-1', 'acc-a');
    INSERT INTO mileage_programs (id, code, name, status, created_at, updated_at) VALUES ('default', 'default', 'マイル', 'active', '2026-01-01', '2026-01-01');`);
  const db = asD1(sqlite);
  let seq = 0;
  const rewards = new Map<number, string>();

  /** 付与。day で使える日をずらし、交換と引き直しの山の選ばれ方を毎回同じにする。 */
  const grant = (amount: number, day: number, expiresAt?: string, on: D1Database = db) => postMileageEntry(on, {
    beneficiaryUserId: 'user-1', beneficiaryFriendId: 'fa-1', entryType: 'grant', status: 'available', amount,
    reason: '付与', source: 'test', sourceEventId: `g${++seq}`, idempotencyKey: `test:g${seq}`,
    occurredAt: `2026-09-${String(Math.min(day, 28)).padStart(2, '0')}T00:00:${String(day % 60).padStart(2, '0')}.000+09:00`,
    ...(expiresAt ? { metadata: { expiresAt } } : {}),
  });
  const adjust = (amount: number, on: D1Database = db) => postMileageAdjustment(on, {
    friendId: 'fa-1', amount, reason: '手の調整', reasonCategory: 'grant_correction', idempotencyKey: `adj${++seq}`,
    executedByStaffId: 'staff-1', executedByStaffName: '担当者', lineAccountId: 'acc-a',
  });
  const revoke = (entryId: string, on: D1Database = db) => voidMileageLedgerEntry(on, {
    entryId, lineAccountId: 'acc-a', staffId: 'staff-1', staffName: '担当者', reason: '誤りのため',
  });
  /** 決めごとの取消の条件と同じ道（残高を確かめずに逆向きの行を書き、山を閉じる）。 */
  const cancelByRule = (entry: { id: string; amount: number }, on: D1Database = db) => postMileageEntry(on, {
    beneficiaryUserId: 'user-1', beneficiaryFriendId: 'fa-1', entryType: 'reversal', status: 'available', amount: -entry.amount,
    reason: '取消の条件', source: 'test', sourceEventId: 'cancel', idempotencyKey: `mileage-rule-reversal:${entry.id}`,
    reversesEntryId: entry.id, voidReversedGrantLot: true,
  });
  const rewardFor = async (requiredMiles: number) => {
    const known = rewards.get(requiredMiles);
    if (known) return known;
    const draft = await createMileageRewardDraft(db, { lineAccountId: 'acc-a', draft: { name: `見本の特典${requiredMiles}`, rewardKind: 'coupon', requiredMiles, customerMessage: 'どうぞ' } });
    await importMileageRewardCodes(db, {
      rewardId: draft.id, lineAccountId: 'acc-a',
      codes: Array.from({ length: 60 }, (_, index) => ({ ciphertext: `c${requiredMiles}-${index}`, fingerprint: `f${requiredMiles}-${index}` })),
    });
    await publishMileageReward(db, { id: draft.id, lineAccountId: 'acc-a' });
    rewards.set(requiredMiles, draft.id);
    return draft.id;
  };
  const redeem = async (requiredMiles: number, on: D1Database = db) => {
    const rewardId = await rewardFor(requiredMiles);
    return (await reserveMileageRewardRedemption(on, {
      lineAccountId: 'acc-a', friendId: 'fa-1', rewardId, idempotencyKey: `r${++seq}`, requestFingerprint: `fp${seq}`,
    })).redemption.id;
  };
  const refund = (redemptionId: string, on: D1Database = db) => refundMileageRewardRedemption(on, { redemptionId, reason: '返す' });

  const n = (sql: string, ...binds: unknown[]) => Number((sqlite.prepare(sql).get(...binds) as { n: number | null }).n ?? 0);
  /** 台帳の使える合計と、閉じていない山の残りの合計（期限切れも含む）。 */
  const ledger = () => n(`SELECT SUM(amount) AS n FROM mileage_ledger WHERE status = 'available'`);
  const lots = () => n(`SELECT SUM(remaining_amount) AS n FROM mileage_grant_lots WHERE status IN ('available', 'exhausted')`);
  /** 取消の時にほかの山が足りず引けなかった量のうち、まだ返却で埋まっていない分（台帳だけがその分少ない）。 */
  const uncovered = () => n(`SELECT SUM(COALESCE(json_extract(metadata, '$.lotShortfall'), 0) - COALESCE(json_extract(metadata, '$.lotShortfallReturned'), 0)) AS n
    FROM mileage_ledger WHERE entry_type = 'reversal' AND json_valid(metadata)`);
  const lot = (id: string) => sqlite.prepare('SELECT remaining_amount AS remaining, status FROM mileage_grant_lots WHERE ledger_entry_id = ?').get(id) as { remaining: number; status: string };
  /** 山が元の量を超えた物・負の物・閉じたのに残りがある物。 */
  const brokenLots = () => sqlite.prepare(`SELECT ledger_entry_id AS id, original_amount AS original, remaining_amount AS remaining, status FROM mileage_grant_lots
    WHERE remaining_amount < 0 OR remaining_amount > original_amount OR (status = 'void' AND remaining_amount != 0)
       OR (status = 'exhausted' AND remaining_amount != 0)`).all();

  return { sqlite, db, grant, adjust, revoke, cancelByRule, redeem, refund, ledger, lots, uncovered, lot, brokenLots, n };
}

export type LotWorld = ReturnType<typeof createLotWorld>;

/** batch を呼ぶ直前に1回だけ割り込む DB。before は本物の DB で別の操作をする。 */
export function interruptBatchOnce(db: D1Database, before: () => Promise<unknown>): D1Database {
  let done = false;
  return new Proxy(db, {
    get(target, name) {
      const value = Reflect.get(target, name);
      if (name !== 'batch') return typeof value === 'function' ? value.bind(target) : value;
      return async (statements: D1PreparedStatement[]) => {
        if (!done) { done = true; await before(); }
        return target.batch(statements);
      };
    },
  });
}

/** batch を呼ぶたびに必ず割り込む DB（やり直しても合わない場面）。 */
export function interruptEveryBatch(db: D1Database, before: () => Promise<unknown> | unknown): D1Database {
  return new Proxy(db, {
    get(target, name) {
      const value = Reflect.get(target, name);
      if (name !== 'batch') return typeof value === 'function' ? value.bind(target) : value;
      return async (statements: D1PreparedStatement[]) => { await before(); return target.batch(statements); };
    },
  });
}
