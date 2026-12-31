/**
 * 付与の取消をした時、交換や手の調整で使われていた分の山を、台帳と同じだけ減らすことを守る。
 * 山が台帳より多く残ると、期限切れが重なった時に、画面の残高より多く交換できたり、
 * 使えるのに画面が「足りない」と出したりする。
 */
import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getMileageSummaryForFriend, postMileageAdjustment, postMileageEntry } from '../src/mileage/index.js';
import { voidMileageLedgerEntry } from '../src/mileage/approvals.js';
import { settleReversedGrantLot } from '../src/mileage/reversal-lots.js';
import {
  createMileageRewardDraft, importMileageRewardCodes, MileageRewardError, publishMileageReward,
  refundMileageRewardRedemption, reserveMileageRewardRedemption,
} from '../src/mileage/rewards.js';
import { asD1 } from './d1-test-helper.js';

let sqlite: Database.Database;
let db: D1Database;
beforeEach(() => {
  sqlite = new Database(':memory:');
  sqlite.exec(readFileSync(join(import.meta.dirname, '..', 'bootstrap.sql'), 'utf8'));
  sqlite.exec(`
    INSERT INTO users (id, display_name) VALUES ('user-1', '本人');
    INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret) VALUES ('acc-a', 'ch-a', 'A', 'token', 'secret');
    INSERT INTO friends (id, line_user_id, display_name, user_id, line_account_id) VALUES ('fa-1', 'UA1', '見本の友だち', 'user-1', 'acc-a');
    INSERT INTO mileage_programs (id, code, name, status, created_at, updated_at) VALUES ('default', 'default', 'マイル', 'active', '2026-01-01', '2026-01-01');`);
  db = asD1(sqlite);
});
afterEach(() => sqlite.close());

const EXPIRED = '2026-10-01T00:00:00.000+09:00';
let seq = 0;
/** 付与。day で使える日をずらし、交換の山の選ばれ方を毎回同じにする。 */
const grant = (amount: number, day: number, expiresAt?: string) => postMileageEntry(db, {
  beneficiaryUserId: 'user-1', beneficiaryFriendId: 'fa-1', entryType: 'grant', status: 'available', amount,
  reason: '付与', source: 'test', sourceEventId: `g${++seq}`, idempotencyKey: `test:g${seq}`,
  occurredAt: `2026-09-${String(day).padStart(2, '0')}T00:00:00.000+09:00`, ...(expiresAt ? { metadata: { expiresAt } } : {}),
});
const adjust = (amount: number) => postMileageAdjustment(db, {
  friendId: 'fa-1', amount, reason: '手の調整', reasonCategory: 'grant_correction', idempotencyKey: `adj${++seq}`,
  executedByStaffId: 'staff-1', executedByStaffName: '担当者', lineAccountId: 'acc-a',
});
const revoke = (entryId: string) => voidMileageLedgerEntry(db, { entryId, lineAccountId: 'acc-a', staffId: 'staff-1', staffName: '担当者', reason: '誤りのため' });
/** 決めごとの取消の条件と同じ道（逆向きの行を書いて山を閉じる）。 */
const cancelByRule = (entry: { id: string; amount: number }) => postMileageEntry(db, {
  beneficiaryUserId: 'user-1', beneficiaryFriendId: 'fa-1', entryType: 'reversal', status: 'available', amount: -entry.amount,
  reason: '取消の条件', source: 'test', sourceEventId: 'cancel', idempotencyKey: `mileage-rule-reversal:${entry.id}`,
  reversesEntryId: entry.id, voidReversedGrantLot: true,
});
const reward = async (requiredMiles: number) => {
  const draft = await createMileageRewardDraft(db, { lineAccountId: 'acc-a', draft: { name: `見本の特典${++seq}`, rewardKind: 'coupon', requiredMiles, customerMessage: 'どうぞ' } });
  await importMileageRewardCodes(db, { rewardId: draft.id, lineAccountId: 'acc-a', codes: [{ ciphertext: `c${seq}`, fingerprint: `f${seq}` }] });
  await publishMileageReward(db, { id: draft.id, lineAccountId: 'acc-a' });
  return draft.id;
};
const redeem = async (requiredMiles: number) => (await reserveMileageRewardRedemption(db, {
  lineAccountId: 'acc-a', friendId: 'fa-1', rewardId: await reward(requiredMiles), idempotencyKey: `r${++seq}`, requestFingerprint: `fp${seq}`,
})).redemption.id;
const n = (sql: string) => (sqlite.prepare(sql).get() as { n: number }).n;
/** 台帳の使える合計と、閉じていない山の残りの合計（期限切れを含む）、画面の残高、交換に使える山。 */
const books = async () => ({
  ledger: n(`SELECT COALESCE(SUM(amount), 0) AS n FROM mileage_ledger WHERE status = 'available'`),
  lots: n(`SELECT COALESCE(SUM(remaining_amount), 0) AS n FROM mileage_grant_lots WHERE status = 'available'`),
  display: (await getMileageSummaryForFriend(db, 'fa-1')).available,
  usable: n(`SELECT COALESCE(SUM(remaining_amount), 0) AS n FROM mileage_grant_lots WHERE status = 'available' AND (expires_at IS NULL OR julianday(expires_at) > julianday('now'))`),
});
const lot = (id: string) => sqlite.prepare('SELECT remaining_amount AS remaining, status FROM mileage_grant_lots WHERE ledger_entry_id = ?').get(id) as { remaining: number; status: string };

describe('付与の取消をした時の山と台帳', () => {
  it('手の調整で一部使われた付与を取り消しても、期限切れが重なった時に画面の残高より多く交換できない', async () => {
    const first = await grant(50, 1);
    await adjust(-30);
    await grant(100, 2);
    await revoke(first.id);
    expect(await books()).toEqual({ ledger: 70, lots: 70, display: 70, usable: 70 });
    await grant(60, 3, EXPIRED);
    expect(await books()).toEqual({ ledger: 130, lots: 130, display: 70, usable: 70 });
    await expect(redeem(100)).rejects.toBeInstanceOf(MileageRewardError);
    expect((await books()).ledger).toBe(130);
    await redeem(70);
    expect(await books()).toEqual({ ledger: 60, lots: 60, display: 0, usable: 0 });
  });

  it('期限切れの山を取消の不足に充てず、有効な残高が増えてから取消できる', async () => {
    const first = await grant(50, 1);
    await adjust(-30);
    await grant(100, 2, EXPIRED);
    await expect(revoke(first.id)).rejects.toMatchObject({ status: 409 });
    expect(await books()).toEqual({ ledger: 120, lots: 120, display: 20, usable: 20 });
    await grant(50, 3);
    await revoke(first.id);
    expect(await books()).toEqual({ ledger: 120, lots: 120, display: 20, usable: 20 });
  });

  it.each([
    ['スタッフの取消', (entry: { id: string; amount: number }) => revoke(entry.id)],
    ['取消の条件', cancelByRule],
  ])('%s：交換で一部使われた付与を取消をすると、使われた分をほかの山から引き、交換を返すとその山へ戻る', async (_name, cancel) => {
    const first = await grant(50, 1);
    const second = await grant(100, 2);
    const redemption = await redeem(30);
    expect(lot(first.id)).toEqual({ remaining: 20, status: 'available' });
    await cancel(first);
    expect(await books()).toEqual({ ledger: 70, lots: 70, display: 70, usable: 70 });
    expect([lot(first.id), lot(second.id)]).toEqual([{ remaining: 0, status: 'void' }, { remaining: 70, status: 'available' }]);
    await refundMileageRewardRedemption(db, { redemptionId: redemption, reason: '返す' });
    expect(await books()).toEqual({ ledger: 100, lots: 100, display: 100, usable: 100 });
    expect(lot(first.id).status).toBe('void');
  });

  it('交換で使い切った付与を取り消しても、交換を返した時に取消済みの付与は戻らず、台帳と山がそろう', async () => {
    const first = await grant(50, 1);
    const second = await grant(100, 2);
    const redemption = await redeem(50);
    expect(lot(first.id).status).toBe('exhausted');
    await revoke(first.id);
    expect(await books()).toEqual({ ledger: 50, lots: 50, display: 50, usable: 50 });
    await refundMileageRewardRedemption(db, { redemptionId: redemption, reason: '返す' });
    expect(await books()).toEqual({ ledger: 100, lots: 100, display: 100, usable: 100 });
    expect([lot(first.id).status, lot(second.id).remaining]).toEqual(['void', 100]);
  });

  it('同じ取消を送り直しても、ほかの山から二重に引かない', async () => {
    const first = await grant(50, 1);
    await adjust(-30);
    const second = await grant(100, 2);
    await revoke(first.id);
    expect((await revoke(first.id)).replayed).toBe(true);
    await settleReversedGrantLot(db, first.id);
    expect(lot(second.id).remaining).toBe(70);
    expect(await books()).toMatchObject({ ledger: 70, lots: 70 });
  });

  it('引き直す山が足りない時は、ある分だけ引き、山はマイナスにしない', async () => {
    const first = await grant(50, 1);
    await adjust(-30);
    const second = await grant(10, 2);
    await cancelByRule(first);
    expect([lot(first.id).status, lot(second.id)]).toEqual(['void', { remaining: 0, status: 'exhausted' }]);
    expect(await books()).toMatchObject({ ledger: -20, lots: 0 });
  });

  it('引き直しが足りなかった付与の交換を2件返しても、引き直しの分より多くは山へ戻さない', async () => {
    const first = await grant(50, 1);
    const second = await grant(10, 2);
    const a = await redeem(30);
    const b = await redeem(20);
    expect(lot(first.id).status).toBe('exhausted');
    await cancelByRule(first);
    expect(await books()).toMatchObject({ ledger: -40, lots: 0 });
    await refundMileageRewardRedemption(db, { redemptionId: a, reason: '返す' });
    await refundMileageRewardRedemption(db, { redemptionId: b, reason: '返す' });
    expect([lot(second.id).remaining, lot(first.id).status]).toEqual([10, 'void']);
    expect(await books()).toMatchObject({ ledger: 10, lots: 10 });
  });

  it('この仕組みの前に閉じた山（引き直しの記録が無い物）には触らず、交換を返しても今までどおり戻さない', async () => {
    const first = await grant(50, 1);
    const second = await grant(100, 2);
    const redemption = await redeem(30);
    // 前の仕組みで閉じた形：逆向きの行に引き直しの記録が無く、山だけが閉じている。
    sqlite.prepare(`INSERT INTO mileage_ledger (id, program_id, beneficiary_user_id, beneficiary_friend_id, entry_type, status, amount, reason, source, idempotency_key, reverses_entry_id, occurred_at, created_at)
      VALUES ('old-reversal', 'default', 'user-1', 'fa-1', 'reversal', 'available', -50, '前の取消', 'test', 'old-reversal', ?, '2026-09-05', '2026-09-05')`).run(first.id);
    sqlite.prepare(`UPDATE mileage_grant_lots SET remaining_amount = 0, status = 'void' WHERE ledger_entry_id = ?`).run(first.id);
    await revoke(first.id).catch(() => undefined);
    expect(lot(second.id).remaining).toBe(100);
    await refundMileageRewardRedemption(db, { redemptionId: redemption, reason: '返す' });
    expect(lot(second.id).remaining).toBe(100);
    expect(await books()).toMatchObject({ ledger: 100, lots: 100 });
  });
});
