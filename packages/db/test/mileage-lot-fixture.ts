/**
 * マイルの山と台帳を照らす試験の共通の場。作り物の友だち1人と店1つで、付与・交換・手の調整・取消・返却を呼ぶ。
 * どの口も、割り込みを入れるための別の DB を渡せる。
 */
import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getMileageSummaryForFriend, postMileageAdjustment, postMileageEntry } from '../src/mileage/index.js';
import { linkFriendToUser } from '../src/users.js';
import { confirmPendingMileageEntry, voidMileageLedgerEntry } from '../src/mileage/approvals.js';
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
    INSERT INTO users (id, display_name) VALUES ('user-1', '本人'), ('user-2', '別の本人'), ('user-3', '三人目の本人');
    INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret) VALUES ('acc-a', 'ch-a', 'A', 'token', 'secret');
    INSERT INTO friends (id, line_user_id, display_name, user_id, line_account_id) VALUES ('fa-1', 'UA1', '見本の友だち', 'user-1', 'acc-a');
    INSERT INTO friends (id, line_user_id, display_name, user_id, line_account_id) VALUES ('fa-2', 'UA2', 'まだ結んでいない友だち', NULL, 'acc-a');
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
  /** 付与の行の持ち主（取消の逆向きの行も同じ人へ書く）。 */
  const ownerOf = (entryId: string) => {
    const row = sqlite.prepare('SELECT beneficiary_user_id AS userId, beneficiary_friend_id AS friendId FROM mileage_ledger WHERE id = ?')
      .get(entryId) as { userId: string | null; friendId: string | null } | undefined;
    return row ? { beneficiaryUserId: row.userId, beneficiaryFriendId: row.friendId } : { beneficiaryUserId: 'user-1', beneficiaryFriendId: 'fa-1' };
  };
  /** 決めごとの取消の条件と同じ道（残高を確かめずに逆向きの行を書き、山を閉じる）。 */
  const cancelByRule = (entry: { id: string; amount: number }, on: D1Database = db) => postMileageEntry(on, {
    ...ownerOf(entry.id), entryType: 'reversal', status: 'available', amount: -entry.amount,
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
  /** 友だちを決めて付与する（本人は友だちの今の結び付きから決まる）。 */
  const grantTo = (friendId: string, amount: number, day: number, expiresAt?: string, on: D1Database = db) => postMileageEntry(on, {
    beneficiaryFriendId: friendId, entryType: 'grant', status: 'available', amount,
    reason: '付与', source: 'test', sourceEventId: `g${++seq}`, idempotencyKey: `test:g${seq}`,
    occurredAt: `2026-09-${String(Math.min(day, 28)).padStart(2, '0')}T00:00:${String(day % 60).padStart(2, '0')}.000+09:00`,
    ...(expiresAt ? { metadata: { expiresAt } } : {}),
  });
  const redeemAs = async (friendId: string, requiredMiles: number, on: D1Database = db) => {
    const rewardId = await rewardFor(requiredMiles);
    return (await reserveMileageRewardRedemption(on, {
      lineAccountId: 'acc-a', friendId, rewardId, idempotencyKey: `r${++seq}`, requestFingerprint: `fp${seq}`,
    })).redemption.id;
  };
  const link = (friendId: string, userId: string, on: D1Database = db) => linkFriendToUser(on, friendId, userId);
  /** 友だちを決めて手の調整をする。 */
  const adjustAs = (friendId: string, amount: number, on: D1Database = db) => postMileageAdjustment(on, {
    friendId, amount, reason: '手の調整', reasonCategory: 'grant_correction', idempotencyKey: `adj${++seq}`,
    executedByStaffId: 'staff-1', executedByStaffName: '担当者', lineAccountId: 'acc-a',
  });
  /** 確定待ちの付与を作る（本人は友だちの今の結び付きから決まる）。 */
  const pendingFor = (friendId: string, amount: number) => postMileageEntry(db, {
    beneficiaryFriendId: friendId, entryType: 'grant', status: 'pending', amount,
    reason: '確定待ちの付与', source: 'test', sourceEventId: `p${++seq}`, idempotencyKey: `test:p${seq}`,
  });
  const confirm = (entryId: string, on: D1Database = db) => confirmPendingMileageEntry(on, {
    entryId, lineAccountId: 'acc-a', staffId: 'staff-1', staffName: '担当者', reason: '確定',
  });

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

  /** 画面に出す残高（台帳の使える合計 − 期限切れの山の残り）。 */
  const display = async (friendId = 'fa-1') => (await getMileageSummaryForFriend(db, friendId)).available;
  /** 交換に使える量（その人の、期限内で使える山の残り）。 */
  const usable = (friendId = 'fa-1') => n(`SELECT SUM(remaining_amount) AS n FROM mileage_grant_lots
    WHERE status = 'available' AND remaining_amount > 0 AND (expires_at IS NULL OR julianday(expires_at) > julianday('now'))
      AND beneficiary_key = (SELECT CASE WHEN user_id IS NOT NULL THEN 'user:' || user_id ELSE 'friend:' || id END FROM friends WHERE id = ?)`, friendId);
  /** 使える量が画面の残高（負なら0）を超えないこと。超えると画面より多く交換でき、残高が負になる。 */
  const usableWithinDisplay = async (friendId = 'fa-1') => {
    const shown = await display(friendId);
    return { usable: usable(friendId), display: shown, ok: usable(friendId) <= Math.max(0, shown) };
  };

  return {
    sqlite, db, grant, grantTo, adjust, adjustAs, pendingFor, confirm, revoke, cancelByRule, redeem, redeemAs, refund, link,
    ledger, lots, uncovered, lot, brokenLots, n, display, usable, usableWithinDisplay,
  };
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

/** n 回目（0 から数える）の batch を呼ぶ直前に1回だけ割り込む DB。 */
export function interruptBatchAt(db: D1Database, index: number, before: () => Promise<unknown>): D1Database {
  let count = 0;
  return new Proxy(db, {
    get(target, name) {
      const value = Reflect.get(target, name);
      if (name !== 'batch') return typeof value === 'function' ? value.bind(target) : value;
      return async (statements: D1PreparedStatement[]) => {
        if (count++ === index) await before();
        return target.batch(statements);
      };
    },
  });
}

/** 指定した SQL を初めて読む直前に1回だけ割り込む DB（読み取りの前に別の操作を済ませる）。 */
export function interruptReadOnce(db: D1Database, match: RegExp, before: () => Promise<unknown>): D1Database {
  let done = false;
  const wrap = (sql: string, statement: D1PreparedStatement): D1PreparedStatement => new Proxy(statement, {
    get(target, name) {
      const value = Reflect.get(target, name);
      if (name === 'bind') return (...args: unknown[]) => wrap(sql, target.bind(...args));
      if ((name === 'first' || name === 'all') && !done && match.test(sql)) {
        return async (...args: unknown[]) => {
          done = true;
          await before();
          return (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
        };
      }
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return new Proxy(db, {
    get(target, name) {
      const value = Reflect.get(target, name);
      if (name === 'prepare') return (sql: string) => wrap(sql, target.prepare(sql));
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/** batch を呼ぶ直前と、batch が終わった直後（呼び出し側が次に読むより前）に1回ずつ割り込む DB。 */
export function interruptAroundBatchOnce(db: D1Database, before: () => Promise<unknown>, after: () => Promise<unknown>): D1Database {
  let done = false;
  return new Proxy(db, {
    get(target, name) {
      const value = Reflect.get(target, name);
      if (name !== 'batch') return typeof value === 'function' ? value.bind(target) : value;
      return async (statements: D1PreparedStatement[]) => {
        if (done) return target.batch(statements);
        done = true;
        await before();
        const results = await target.batch(statements);
        await after();
        return results;
      };
    },
  });
}
