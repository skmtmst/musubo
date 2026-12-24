import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { closeAffiliateAccountSettlement, previewAffiliateAccountSettlement } from '../src/affiliate-payouts.js';
import { ensureConversionRewardSnapshot, restoreSettledRewardOnReapproval, reverseSettledRewardOnRejection } from '../src/affiliate-settlements.js';
import { asD1 } from './d1-test-helper.js';

/* 店の締めで、対象を読んで版を比べた後・書く前に、ほかの操作が割り込む場面。 */
const TENANT = '00000000-0000-4000-8000-000000000001';
const AUG = { tenantId: TENANT, lineAccountId: 'account-1', periodFrom: '2026-08-01T00:00:00.000Z', periodTo: '2026-08-31T23:59:59.000Z' };
const SEPT = { ...AUG, periodFrom: '2026-09-01T00:00:00.000Z', periodTo: '2026-09-30T23:59:59.000Z' };
let sqlite: Database.Database;
let db: D1Database;

const addEvent = async (id: string, approvedAt: string, ref = 'ref-1') => {
  sqlite.prepare(`INSERT INTO conversion_events (id, conversion_point_id, friend_id, affiliate_id, attributed_ref_code, approval_status, approved_at, value_snapshot)
    VALUES (?, 'point-1', 'friend-1', 'affiliate-1', ?, 'approved', ?, 10000)`).run(id, ref, approvedAt);
  await ensureConversionRewardSnapshot(db, id, approvedAt);
};
const setApproval = (id: string, status: string) => sqlite.prepare('UPDATE conversion_events SET approval_status = ? WHERE id = ?').run(status, id);
const reject = async (id: string) => { setApproval(id, 'rejected'); await reverseSettledRewardOnRejection(db, id, '2026-09-21T10:00:00.000Z'); };
const reapprove = async (id: string) => { setApproval(id, 'approved'); expect(await restoreSettledRewardOnReapproval(db, id)).toBeTruthy(); };

/** 書き込みのまとまりを送る直前に1回だけ割り込む。 */
const beforeWrite = (step: () => Promise<void> | void): D1Database => {
  let done = false;
  return new Proxy(db, { get: (target, name) => name === 'batch'
    ? async (statements: D1PreparedStatement[]) => { if (!done) { done = true; await step(); } return target.batch(statements); }
    : (typeof Reflect.get(target, name) === 'function' ? (Reflect.get(target, name) as (...args: never[]) => unknown).bind(target) : Reflect.get(target, name)) });
};
const preview = (period = SEPT) => previewAffiliateAccountSettlement(db, period);
const close = (version: string, over: { key?: string; fingerprint?: string; on?: D1Database; period?: typeof SEPT } = {}) => closeAffiliateAccountSettlement(over.on ?? db, {
  ...(over.period ?? SEPT), actorId: 'staff-1', expectedPreviewVersion: version,
  idempotencyKey: over.key ?? 'sept-key-1', requestFingerprint: over.fingerprint ?? 'fp', now: '2026-10-01T00:00:00.000Z',
});
const count = (table: string) => (sqlite.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c;
const rows = () => [count('affiliate_settlements'), count('affiliate_settlement_lines'), count('affiliate_reward_entries')];

beforeEach(async () => {
  sqlite = new Database(':memory:');
  sqlite.exec(readFileSync(join(import.meta.dirname, '..', 'bootstrap.sql'), 'utf8'));
  sqlite.exec(`
    INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id) VALUES ('account-1', 'channel-1', '本店', 'token', 'secret', '${TENANT}');
    INSERT INTO friends (id, line_user_id, display_name, line_account_id) VALUES ('friend-1', 'U1', '田中', 'account-1');
    INSERT INTO affiliates (id, name, code, commission_rate, friend_id, tenant_id, line_account_id, hold_days) VALUES ('affiliate-1', '田中', 'tanaka', 0, 'friend-1', '${TENANT}', 'account-1', 0);
    INSERT INTO conversion_points (id, name, event_type, value, line_account_id) VALUES ('point-1', '購入', 'purchase', 10000, 'account-1');
    INSERT INTO mileage_programs (id, code, name, created_at, updated_at) VALUES ('default', 'default', 'マイル', '2026-08-01', '2026-08-01');
    INSERT INTO affiliate_offers (id, name, reward_amount, line_account_id, created_at) VALUES ('offer-1', '定期便', 1000, 'account-1', '2026-08-01'), ('offer-2', 'お試し', 300, 'account-1', '2026-08-01');
    INSERT INTO affiliate_links (id, affiliate_id, ref_code, line_account_id, offer_id, created_at) VALUES ('link-1', 'affiliate-1', 'ref-1', 'account-1', 'offer-1', '2026-08-01'), ('link-2', 'affiliate-1', 'ref-2', 'account-1', 'offer-2', '2026-08-01');
  `);
  db = asD1(sqlite);
  await addEvent('new-1', '2026-09-20T00:00:00.000Z');
});

describe('店の締めと、同時に起きたほかの操作', () => {
  it('締めた後に新しいキーで送っても、二重に締めない', async () => {
    const { previewVersion } = await preview();
    expect(await close(previewVersion)).toMatchObject({ kind: 'created' });
    const before = rows();
    const again = await close(previewVersion, { key: 'sept-key-2' });
    expect(rows()).toEqual(before);
    expect(again.kind).toBe('empty');
  });

  it('同じキーで版だけ新しい送り直しは、済んだ締めの中身を返す', async () => {
    const { previewVersion } = await preview();
    await close(previewVersion);
    const before = rows();
    expect(await close('b'.repeat(64))).toMatchObject({ kind: 'duplicate', totalAmount: 1000 });
    expect(rows()).toEqual(before);
  });

  it('保留日数が延びて対象から外れた成果を締めない', async () => {
    const { previewVersion } = await preview();
    expect(await close(previewVersion, { on: beforeWrite(() => { sqlite.exec('UPDATE affiliates SET hold_days = 30'); }) })).toEqual({ kind: 'changed' });
    expect(rows()).toEqual([0, 0, 0]);
  });

  it('新しい成果が増えていたら締めない', async () => {
    const { previewVersion } = await preview();
    expect(await close(previewVersion, { on: beforeWrite(() => addEvent('new-2', '2026-09-22T00:00:00.000Z')) })).toEqual({ kind: 'changed' });
    expect(rows()).toEqual([0, 0, 0]);
  });

  it('見ていた成果が取り消されていたら締めない', async () => {
    const { previewVersion } = await preview();
    expect(await close(previewVersion, { on: beforeWrite(() => { setApproval('new-1', 'rejected'); }) })).toEqual({ kind: 'changed' });
    expect(rows()).toEqual([0, 0, 0]);
  });

  describe('前の月に締めた300円がある時', () => {
    beforeEach(async () => {
      await addEvent('old-1', '2026-08-20T00:00:00.000Z', 'ref-2');
      expect(await close((await preview(AUG)).previewVersion, { key: 'aug-key-1', period: AUG })).toMatchObject({ kind: 'created', totalAmount: 300 });
    });

    it('疑い①：差し引く予定の取り消しが、認め直されて無くなっていたら、差し引いて締めない', async () => {
      await reject('old-1');
      const { previewVersion, totalAmount } = await preview();
      expect(totalAmount).toBe(700);
      const before = rows();
      expect(await close(previewVersion, { on: beforeWrite(() => reapprove('old-1')) })).toEqual({ kind: 'changed' });
      expect(rows()).toEqual(before);
      expect(await preview()).toMatchObject({ totalAmount: 1000 });
    });

    it('差し引きのある締めを同じキーで送り直しても、件数は成果だけを数える', async () => {
      await reject('old-1');
      const { previewVersion } = await preview();
      const first = await close(previewVersion);
      expect(first).toMatchObject({ kind: 'created', totalAmount: 700, conversionCount: 1 });
      expect(await close(previewVersion)).toMatchObject({ kind: 'duplicate', totalAmount: 700, conversionCount: 1 });
    });

    it('差し引く取り消しが、同じ件数・同じ額の別の物に入れ替わっていたら締めない', async () => {
      await addEvent('old-2', '2026-08-21T00:00:00.000Z', 'ref-2');
      expect(await close((await preview(AUG)).previewVersion, { key: 'aug-key-2', period: AUG })).toMatchObject({ kind: 'created', totalAmount: 300 });
      await reject('old-1');
      const { previewVersion } = await preview();
      expect(await close(previewVersion, { on: beforeWrite(async () => { await reapprove('old-1'); await reject('old-2'); }) })).toEqual({ kind: 'changed' });
      expect(await preview()).toMatchObject({ totalAmount: 700, totalDeduction: 300 });
    });

    it('疑い②：差し引くべき取り消しが増えていたら、差し引かずに締めない', async () => {
      const { previewVersion, totalAmount } = await preview();
      expect(totalAmount).toBe(1000);
      expect(await close(previewVersion, { on: beforeWrite(() => reject('old-1')) })).toEqual({ kind: 'changed' });
      expect(await preview()).toMatchObject({ totalAmount: 700 });
    });
  });
});
