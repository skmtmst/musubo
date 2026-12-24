import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { decideConversionApproval, setConversionApproval } from '../src/affiliate-offers.js';
import { closeAffiliateAccountSettlement, previewAffiliateAccountSettlement } from '../src/affiliate-payouts.js';
import { ensureConversionRewardSnapshot, reverseSettledRewardOnRejection } from '../src/affiliate-settlements.js';
import { asD1 } from './d1-test-helper.js';

/* 締めた成果の、取り消し→再承認→取り消し。台帳と次の締めの金額を、本物の表で確かめる。 */
const TENANT = '00000000-0000-4000-8000-000000000001';
const month = (from: string, to: string) => ({ tenantId: TENANT, lineAccountId: 'account-1', periodFrom: `${from}T00:00:00.000Z`, periodTo: `${to}T23:59:59.000Z` });
const AUG = month('2026-08-01', '2026-08-31');
const SEPT = month('2026-09-01', '2026-09-30');
const OCT = month('2026-10-01', '2026-10-31');
let sqlite: Database.Database;
let db: D1Database;

const add = async (id: string, approvedAt: string, amount: number, who = '1') => {
  sqlite.prepare(`INSERT INTO affiliate_offers (id, name, reward_amount, line_account_id, created_at) VALUES (?, ?, ?, 'account-1', '2026-08-01')`).run(`o-${id}`, id, amount);
  sqlite.prepare(`INSERT INTO affiliate_links (id, affiliate_id, ref_code, line_account_id, offer_id, created_at) VALUES (?, ?, ?, 'account-1', ?, '2026-08-01')`).run(`l-${id}`, `affiliate-${who}`, `r-${id}`, `o-${id}`);
  sqlite.prepare(`INSERT INTO conversion_events (id, conversion_point_id, friend_id, affiliate_id, attributed_ref_code, approval_status, approved_at, value_snapshot)
    VALUES (?, 'point-1', ?, ?, ?, 'approved', ?, 10000)`).run(id, `friend-${who}`, `affiliate-${who}`, `r-${id}`, `${approvedAt}T00:00:00.000Z`);
  await ensureConversionRewardSnapshot(db, id, `${approvedAt}T00:00:00.000Z`);
};
const reject = (on = db) => decideConversionApproval(on, 'old', 'rejected', 'approved');
const reapprove = (on = db) => decideConversionApproval(on, 'old', 'approved', 'rejected');
const preview = (period: typeof AUG) => previewAffiliateAccountSettlement(db, period);
const close = async (period: typeof AUG) => closeAffiliateAccountSettlement(db, {
  ...period, actorId: 'staff-1', expectedPreviewVersion: (await preview(period)).previewVersion,
  idempotencyKey: `key-${period.periodFrom}`, requestFingerprint: 'fp', now: period.periodTo,
});
const forecast = async (period: typeof AUG) => { const it = await preview(period); return [it.totalAmount, it.totalDeduction, it.carriedDeduction.amount]; };
const entries = () => sqlite.prepare(`SELECT entry_type AS type, amount_minor AS amount, status FROM affiliate_reward_entries WHERE conversion_event_id = 'old' ORDER BY entry_type`).all();
const REVERSED = [{ type: 'credit', amount: 300, status: 'reversed' }, { type: 'debit', amount: 300, status: 'reversed' }];
const RESTORED = [{ type: 'credit', amount: 300, status: 'settled' }, REVERSED[1]];
const approval = () => (sqlite.prepare(`SELECT approval_status AS s FROM conversion_events WHERE id = 'old'`).get() as { s: string }).s;

/** 関数を1つだけ差し替えた DB。 */
const withDb = (over: Partial<D1Database>): D1Database => new Proxy(db, { get: (target, name) => Reflect.get(over, name) ?? Reflect.get(target, name) });
/** 台帳へまとめて書く直前か直後に、1回だけ割り込む。 */
const around = (when: 'before' | 'after', step: () => Promise<unknown>): D1Database => {
  let done = false;
  const once = async () => { if (!done) { done = true; await step(); } };
  return withDb({ batch: (async (statements: D1PreparedStatement[]) => {
    if (when === 'before') await once();
    const result = await db.batch(statements);
    if (when === 'after') await once();
    return result;
  }) as D1Database['batch'] });
};
const failing = (message: string) => withDb({ batch: async () => { throw new Error(message); } });

beforeEach(async () => {
  sqlite = new Database(':memory:');
  sqlite.exec(readFileSync(join(import.meta.dirname, '..', 'bootstrap.sql'), 'utf8'));
  sqlite.exec(`
    INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id) VALUES ('account-1', 'channel-1', '本店', 'token', 'secret', '${TENANT}');
    INSERT INTO friends (id, line_user_id, display_name, line_account_id) VALUES ('friend-1', 'U1', '田中', 'account-1'), ('friend-2', 'U2', '佐藤', 'account-1');
    INSERT INTO affiliates (id, name, code, commission_rate, friend_id, tenant_id, line_account_id, hold_days) VALUES
      ('affiliate-1', '田中', 'tanaka', 0, 'friend-1', '${TENANT}', 'account-1', 0), ('affiliate-2', '佐藤', 'sato', 0, 'friend-2', '${TENANT}', 'account-1', 0);
    INSERT INTO conversion_points (id, name, event_type, value, line_account_id) VALUES ('point-1', '購入', 'purchase', 10000, 'account-1');
    INSERT INTO mileage_programs (id, code, name, created_at, updated_at) VALUES ('default', 'default', 'マイル', '2026-08-01', '2026-08-01');
  `);
  db = asD1(sqlite);
  await add('old', '2026-08-20', 300);
  expect(await close(AUG)).toMatchObject({ kind: 'created', totalAmount: 300 });
});

describe('締めた成果の、取り消し→再承認→取り消し', () => {
  it('差し引く前：2回目の取り消しでも次の締めから1回だけ引く', async () => {
    await add('new', '2026-09-20', 1000);
    await reject();
    expect([entries(), await forecast(SEPT)]).toEqual([REVERSED, [700, 300, 0]]);
    await reapprove();
    expect([entries(), await forecast(SEPT)]).toEqual([RESTORED, [1000, 0, 0]]);
    expect(await reject()).toEqual({ outcome: 'updated', currentStatus: 'rejected' });
    expect([entries(), await forecast(SEPT)]).toEqual([REVERSED, [700, 300, 0]]);
    expect(await close(SEPT)).toMatchObject({ kind: 'created', totalAmount: 700 });
    await add('later', '2026-10-05', 1000);
    expect(await forecast(OCT)).toEqual([1000, 0, 0]);
  });

  it('全額を差し引いた後：2回目の取り消しで、もう一度は引かない', async () => {
    await add('new', '2026-09-20', 1000);
    await reject();
    expect(await close(SEPT)).toMatchObject({ totalAmount: 700 });
    await add('later', '2026-10-05', 1000);
    await reapprove();
    expect([entries(), await forecast(OCT)]).toEqual([RESTORED, [1000, 0, 0]]);
    await reject();
    expect([entries(), await forecast(OCT)]).toEqual([REVERSED, [1000, 0, 0]]);
    expect(await close(OCT)).toMatchObject({ kind: 'created', totalAmount: 1000 });
  });

  it('一部だけ差し引いた後：2回目の取り消しで、残りだけを次の見込みから引く', async () => {
    await add('new', '2026-09-20', 200);
    await reject();
    expect(await close(SEPT)).toMatchObject({ totalAmount: 0 });
    await add('later', '2026-10-05', 1000);
    expect(await forecast(OCT)).toEqual([900, 100, 0]);
    await reapprove();
    expect([entries(), await forecast(OCT)]).toEqual([RESTORED, [1000, 0, 0]]);
    await reject();
    expect([entries(), await forecast(OCT)]).toEqual([REVERSED, [900, 100, 0]]);
  });

  it('残りを引けない締めは、払いすぎの金額で通さず、店の締めを1行も書かない', async () => {
    await add('new', '2026-09-20', 200);
    await reject();
    await close(SEPT);
    await reapprove();
    await reject();
    await add('later', '2026-10-05', 1000);
    await add('other', '2026-10-06', 500, '2');
    const counts = () => ['affiliate_settlements', 'affiliate_settlement_lines', 'affiliate_reward_entries'].map((table) => sqlite.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get());
    const before = counts();
    expect(await forecast(OCT)).toEqual([1400, 100, 0]);
    expect(await close(OCT)).toEqual({ kind: 'debit_left', affiliateCount: 1, amount: 100 });
    expect(counts()).toEqual(before);
  });

  it('差し引きの残りがある人に、今回の報酬が無ければ、ほかの人の締めは通す', async () => {
    await add('new', '2026-09-20', 200);
    await reject();
    await close(SEPT);
    await add('other', '2026-10-06', 500, '2');
    expect(await forecast(OCT)).toEqual([500, 0, 100]);
    expect(await close(OCT)).toMatchObject({ kind: 'created', totalAmount: 500 });
  });

  it('3往復しても、反対の行は1件のままで、次の締めから1回だけ引く', async () => {
    await add('new', '2026-09-20', 1000);
    for (let round = 0; round < 3; round += 1) {
      await reject();
      expect([entries(), await forecast(SEPT)]).toEqual([REVERSED, [700, 300, 0]]);
      await reapprove();
      expect([entries(), await forecast(SEPT)]).toEqual([RESTORED, [1000, 0, 0]]);
    }
    await reject();
    expect(await close(SEPT)).toMatchObject({ totalAmount: 700 });
  });

  it('版を見ない古い口でも、2回目の取り消しが台帳に効く', async () => {
    for (const status of ['rejected', 'approved', 'rejected'] as const) expect(await setConversionApproval(db, 'old', status)).toBe(true);
    expect(entries()).toEqual(REVERSED);
  });
});

describe('台帳へ書く時に、ほかの操作や失敗が重なる', () => {
  it.each(['1回目', '2回目'])('%sの取り消しが同時に2つ来ても、反対の行は1件で結果は同じ', async (round) => {
    if (round === '2回目') { await reject(); await reapprove(); }
    let second: unknown;
    expect(await reject(around('before', async () => { second = await decideConversionApproval(db, 'old', 'rejected', 'rejected'); }))).toEqual({ outcome: 'updated', currentStatus: 'rejected' });
    expect(second).toEqual({ outcome: 'already_set', currentStatus: 'rejected' });
    expect(entries()).toEqual(REVERSED);
  });

  it.each(['before', 'after'] as const)('2回目の取り消しの書き込みの%sに再承認されたら、確定を有効なまま残し、取り消せたとは返さない', async (when) => {
    await reject();
    await reapprove();
    expect(await reject(around(when, () => reapprove()))).toEqual({ outcome: 'conflict', currentStatus: 'approved' });
    expect([approval(), entries()]).toEqual(['approved', RESTORED]);
  });

  it('1回目の取り消しの書き込みの前に再承認されたら、反対の行を足さない', async () => {
    expect(await reject(around('before', () => reapprove()))).toEqual({ outcome: 'conflict', currentStatus: 'approved' });
    expect([approval(), entries()]).toEqual(['approved', [RESTORED[0]]]);
  });

  it('台帳を見る前に再承認されていたら、同じ取り消しがまた届いても、取り消せたとは返さない', async () => {
    await reject();
    await reapprove();
    expect(await reverseSettledRewardOnRejection(db, 'old')).toBe('reapproved');
    expect(entries()).toEqual(RESTORED);
    await reject();
    sqlite.exec(`UPDATE conversion_events SET approval_status = 'approved' WHERE id = 'old'`);
    expect(await reverseSettledRewardOnRejection(db, 'old')).toBe('reapproved');
  });

  it('再承認の書き込みの前にもう一度取り消されたら、取り消し済みのまま残す', async () => {
    await reject();
    let raced = false;
    const on = withDb({ prepare: ((sql: string) => {
      const real = db.prepare(sql);
      if (raced || !sql.includes("SET status = 'settled'")) return real;
      return { bind: (...args: unknown[]) => ({ run: async () => { raced = true; await reject(); return real.bind(...args).run(); } }) };
    }) as D1Database['prepare'] });
    await reapprove(on);
    expect(raced).toBe(true);
    expect([approval(), entries()]).toEqual(['rejected', REVERSED]);
  });

  it.each([
    'D1_ERROR: UNIQUE constraint failed: affiliate_reward_entries.idempotency_key',
    'D1_ERROR: CHECK constraint failed: status',
    'D1_ERROR: database is locked: SQLITE_BUSY',
  ])('台帳へ書けない時（%s）は成功にせず、同じ取り消しをまた送ると残りが済む', async (message) => {
    await reject();
    await reapprove();
    await expect(reject(failing(message))).rejects.toThrow(message);
    expect([approval(), entries()]).toEqual(['rejected', RESTORED]);
    expect(await decideConversionApproval(db, 'old', 'rejected', 'rejected')).toEqual({ outcome: 'already_set', currentStatus: 'rejected' });
    expect(entries()).toEqual(REVERSED);
  });

  it('書いたはずの行が変わっていない時は、成功にしない', async () => {
    await reject();
    await reapprove();
    await expect(reject(withDb({ batch: (async () => []) as D1Database['batch'] }))).rejects.toThrow('affiliate reward reversal was not recorded');
  });
});

describe('取り消し済みで、確定が有効なままの成果', () => {
  beforeEach(async () => {
    await add('new', '2026-09-20', 1000);
    await reject();
    await reapprove();
    sqlite.exec(`UPDATE conversion_events SET approval_status = 'rejected' WHERE id = 'old'`);
    expect([entries(), await forecast(SEPT)]).toEqual([RESTORED, [1000, 0, 0]]);
  });

  it.each([
    ['取り消しをもう一度送る', async () => { await decideConversionApproval(db, 'old', 'rejected', 'rejected'); }],
    ['再承認してから取り消す', async () => { await reapprove(); await reject(); }],
  ])('%sと直る', async (_name, repair) => {
    await repair();
    expect([entries(), await forecast(SEPT)]).toEqual([REVERSED, [700, 300, 0]]);
  });
});
