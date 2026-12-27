import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { closeAffiliateAccountSettlement, getClosedAccountSettlement, previewAffiliateAccountSettlement } from '../src/affiliate-payouts.js';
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

  it('記録を読んだ後に元の締めが済み、成果が増えても、同じキーなら元の締めの額と件数を返し、増えた分は締めない', async () => {
    const shown = await preview();
    const ledger = () => getClosedAccountSettlement(db, { tenantId: TENANT, lineAccountId: 'account-1', periodFrom: SEPT.periodFrom, periodTo: SEPT.periodTo });
    expect(await ledger()).toBeNull();
    const landed = await close(shown.previewVersion);
    await addEvent('new-2', '2026-09-22T00:00:00.000Z', 'ref-2');
    const latest = await preview();
    expect(latest.totalAmount).toBe(300);
    const before = rows();
    for (const version of [shown.previewVersion, latest.previewVersion]) {
      expect(await close(version)).toEqual({ ...landed, kind: 'duplicate' });
    }
    expect(rows()).toEqual(before);
    expect(await ledger()).toMatchObject({ settlementId: 'settlementId' in landed ? landed.settlementId : '', totalAmount: 1000, conversionCount: 1, affiliates: [{ amount: 1000 }] });
  });

  it('保留日数が延びて対象から外れた成果を締めない', async () => {
    const { previewVersion } = await preview();
    expect(await close(previewVersion, { on: beforeWrite(() => { sqlite.exec('UPDATE affiliates SET hold_days = 30'); }) })).toEqual({ kind: 'changed' });
    expect(rows()).toEqual([0, 0, 0]);
    expect(await preview()).toMatchObject({ totalAmount: 0, conversionCount: 0 });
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

describe('画面の版と、書く瞬間の照合は、同じ物を見る', () => {
  beforeEach(async () => {
    await addEvent('old-1', '2026-08-20T00:00:00.000Z', 'ref-2');
    expect(await close((await preview(AUG)).previewVersion, { key: 'aug-key-1', period: AUG })).toMatchObject({ kind: 'created' });
    await reject('old-1');
    expect(await preview()).toMatchObject({ totalAmount: 700, totalDeduction: 300 });
  });
  const CHANGES: Array<[string, string]> = [
    ['同じ額のまま、計算だけ', `UPDATE affiliate_reward_calculations SET id = 'calc-other' WHERE conversion_event_id = 'new-1'`],
    ['同じ額のまま、承認の版だけ', `UPDATE conversion_events SET approval_revision = approval_revision + 1 WHERE id = 'new-1'`],
    ['成果の額', `UPDATE affiliate_reward_calculations SET amount_minor = 1001 WHERE conversion_event_id = 'new-1'`],
    ['承認の時刻', `UPDATE conversion_events SET approved_at = '2026-09-21T00:00:00.000Z' WHERE id = 'new-1'`],
    ['対象が変わらない保留日数', `UPDATE affiliates SET hold_days = 1`],
    ['差し引きの残り', `UPDATE affiliate_reward_entries SET amount_minor = 301 WHERE entry_type = 'debit'`],
    ['差し引きの順番', `UPDATE affiliate_reward_entries SET created_at = '2026-09-22T10:00:00.000Z' WHERE entry_type = 'debit'`],
    ['差し引く人', `INSERT INTO affiliates (id, name, code, commission_rate, tenant_id, line_account_id) VALUES ('affiliate-2', '佐藤', 'sato', 0, '${TENANT}', 'account-1');
      UPDATE affiliate_reward_entries SET affiliate_id = 'affiliate-2' WHERE entry_type = 'debit'`],
  ];

  it.each(CHANGES)('%sが変わったら、画面の版が変わり、前の版では締めない', async (_name, sql) => {
    const shown = await preview();
    sqlite.exec(sql);
    const before = rows();
    expect((await preview()).previewVersion).not.toBe(shown.previewVersion);
    expect(await close(shown.previewVersion)).toEqual({ kind: 'changed' });
    expect(rows()).toEqual(before);
    expect(await close((await preview()).previewVersion)).toMatchObject({ kind: 'created' });
  });

  it.each(CHANGES)('版を比べた後・書く前に%sが変わっても締めない', async (_name, sql) => {
    const shown = await preview();
    const before = rows();
    expect(await close(shown.previewVersion, { on: beforeWrite(() => { sqlite.exec(sql); }) })).toEqual({ kind: 'changed' });
    expect(rows()).toEqual(before);
  });

  it('期間の始まりだけが違う版でも締めない', async () => {
    const wider = { ...SEPT, periodFrom: '2026-08-15T00:00:00.000Z' };
    expect((await preview(wider)).totalAmount).toBe((await preview()).totalAmount);
    expect(await close((await preview(wider)).previewVersion)).toEqual({ kind: 'changed' });
  });
});

describe('D1が書き込みを断った時', () => {
  const failing = (message: string) => new Proxy(db, { get: (target, name) => name === 'batch' ? async () => { throw new Error(message); } : (Reflect.get(target, name) as (...args: never[]) => unknown).bind(target) });

  it.each(['D1_ERROR: string or blob too big: SQLITE_TOOBIG', 'D1_ERROR: too many SQL variables at offset 10: SQLITE_ERROR'])('実行の前に断られたと分かる時（%s）は、多すぎて締めていないと返す', async (message) => {
    const { previewVersion } = await preview();
    expect(await close(previewVersion, { on: failing(message) })).toEqual({ kind: 'too_many' });
    expect(rows()).toEqual([0, 0, 0]);
  });

  it('大きさで断られる間に、同じ操作の先の送信が締めていたら、その締めの中身を返す', async () => {
    const { previewVersion } = await preview();
    let first: unknown;
    const late = new Proxy(db, { get: (target, name) => name === 'batch' ? async () => {
      first = await close(previewVersion);
      throw new Error('D1_ERROR: string or blob too big: SQLITE_TOOBIG');
    } : (Reflect.get(target, name) as (...args: never[]) => unknown).bind(target) });
    const second = await close(previewVersion, { on: late });
    expect(first).toMatchObject({ kind: 'created', totalAmount: 1000 });
    expect(second).toEqual({ ...(first as object), kind: 'duplicate' });
  });

  it('大きさで断られた後に先の締めを確かめられなければ、多すぎて締めていないとは返さない', async () => {
    const { previewVersion } = await preview();
    let refused = false;
    const down = new Proxy(db, { get: (target, name) => {
      if (name === 'batch') return async () => { refused = true; throw new Error('SQLITE_TOOBIG'); };
      if (name === 'prepare' && refused) return () => { throw new Error('D1_ERROR: Network connection lost.'); };
      return (Reflect.get(target, name) as (...args: never[]) => unknown).bind(target);
    } });
    await expect(close(previewVersion, { on: down })).rejects.toThrow('Network connection lost');
  });

  it.each(['D1_ERROR: Network connection lost.', 'D1 DB storage operation exceeded timeout which caused object to be reset.', 'D1_ERROR: internal error'])('書けたか分からない時（%s）は、締めていないと言い切らない', async (message) => {
    const { previewVersion } = await preview();
    await expect(close(previewVersion, { on: failing(message) })).rejects.toThrow(message);
  });
});

it('成果が2,000件の店でも、D1の上限（文10万バイト・値100個・1つの値200万バイト）の中で締める', async () => {
  const count = 2000;
  sqlite.transaction(() => {
    const event = sqlite.prepare(`INSERT INTO conversion_events (id, conversion_point_id, friend_id, affiliate_id, attributed_ref_code, approval_status, approved_at, value_snapshot)
      VALUES (?, 'point-1', 'friend-1', 'affiliate-1', 'ref-1', 'approved', '2026-09-21T00:00:00.000Z', 10000)`);
    const calc = sqlite.prepare(`INSERT INTO affiliate_reward_calculations SELECT ?, organization_id, line_account_id, affiliate_id, ?, offer_id, formula, commission_rate_snapshot, base_amount_snapshot, fixed_reward_snapshot, offer_name_snapshot, amount_minor, currency, created_at
      FROM affiliate_reward_calculations WHERE conversion_event_id = 'new-1'`);
    for (let index = 1; index < count; index += 1) { const id = crypto.randomUUID(); event.run(id); calc.run(crypto.randomUUID(), id); }
  })();
  const bytes = (value: unknown) => new TextEncoder().encode(String(value)).length;
  const most = { sql: 0, binds: 0, value: 0 };
  const measured = new Proxy(db, { get: (target, name) => name !== 'prepare' ? (Reflect.get(target, name) as (...args: never[]) => unknown).bind(target) : (sql: string) => {
    most.sql = Math.max(most.sql, bytes(sql));
    const real = target.prepare(sql);
    return new Proxy(real, { get: (statement, key) => key !== 'bind' ? Reflect.get(statement, key) : (...values: unknown[]) => {
      most.binds = Math.max(most.binds, values.length);
      most.value = Math.max(most.value, ...values.map(bytes));
      return statement.bind(...values);
    } });
  } });
  const shown = await preview();
  expect(await close(shown.previewVersion, { on: measured })).toMatchObject({ kind: 'created', totalAmount: count * 1000, conversionCount: count });
  expect(most.sql).toBeLessThan(100_000 / 10);
  expect(most.binds).toBeLessThan(100);
  expect(most.value / count).toBeLessThan(200);
  expect(count * 200).toBeLessThan(2_000_000);
}, 60_000);
