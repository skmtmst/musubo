import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { decideConversionApproval, setConversionApproval } from '../src/affiliate-offers.js';
import { closeAffiliateAccountSettlement, previewAffiliateAccountSettlement } from '../src/affiliate-payouts.js';
import { ensureConversionRewardSnapshot } from '../src/affiliate-settlements.js';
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

type Decision = 'approved' | 'rejected';
const other = (status: Decision): Decision => status === 'approved' ? 'rejected' : 'approved';
const decide = (status: Decision, expected: Decision, on = db) => decideConversionApproval(on, 'old', status, expected);
/** 8月に締めた300円を、[credit の状態, debit があるか] の台帳にする。credit が無い時は、まだ締めていない成果。 */
type Ledger = [credit: 'none' | 'settled' | 'reversed', debit: boolean];
const LEDGERS: Ledger[] = [['none', false], ['settled', false], ['settled', true], ['reversed', false], ['reversed', true]];
const seedLedger = (decision: Decision, [credit, debit]: Ledger) => {
  sqlite.prepare(`UPDATE conversion_events SET approval_status = ? WHERE id = 'old'`).run(decision);
  if (credit === 'none') sqlite.exec('DELETE FROM affiliate_settlement_lines; DELETE FROM affiliate_settlements; DELETE FROM affiliate_reward_entries;');
  else sqlite.prepare(`UPDATE affiliate_reward_entries SET status = ? WHERE conversion_event_id = 'old'`).run(credit);
  if (debit) sqlite.exec(`INSERT INTO affiliate_reward_entries (id, organization_id, line_account_id, affiliate_id, conversion_event_id, entry_type, amount_minor, status, idempotency_key)
    SELECT 'debit-old', organization_id, line_account_id, affiliate_id, conversion_event_id, 'debit', amount_minor, 'reversed', 'reversal:' || id FROM affiliate_reward_entries WHERE conversion_event_id = 'old'`);
};
const ledger = (): Ledger => {
  const rows = entries() as Array<{ type: string; status: string }>;
  return [(rows.find((row) => row.type === 'credit')?.status ?? 'none') as Ledger[0], rows.some((row) => row.type === 'debit')];
};
/** 判断が最後にこうなった時の台帳。取り消しの記録が無いまま取り消し済みの行には、差し引きを足さない。 */
const settledAs = (status: Decision, [credit, debit]: Ledger): Ledger => {
  if (credit === 'none') return ['none', false];
  if (status === 'approved') return ['settled', debit];
  return ['reversed', debit || credit === 'settled'];
};
/** 9月の新しい1,000円との合計。この試験の中で承認すると、承認の日が9月を過ぎるので入らない。 */
const septemberTotal = (status: Decision, [credit, debit]: Ledger, approvedInAugust: boolean) =>
  1000 + (credit === 'none' && status === 'approved' && approvedInAugust ? 300 : 0) - (status === 'rejected' && debit ? 300 : 0);

const CELLS = (['approved', 'rejected'] as const).flatMap((from) => LEDGERS.flatMap((start) => (['approved', 'rejected'] as const).map((to) => ({
  from, start, to, name: `${from}・credit ${start[0]}・debit ${start[1] ? 'あり' : 'なし'} → ${to}`,
}))));

describe('判断 × credit × debit × 操作 × 割り込みの、全部の升', () => {
  beforeEach(() => add('new', '2026-09-20', 1000));
  const settle = async (status: Decision, expected: Ledger, approvedInAugust: boolean) => {
    expect([approval(), ledger()]).toEqual([status, expected]);
    const totalAmount = septemberTotal(status, expected, approvedInAugust);
    expect(await preview(SEPT)).toMatchObject({ totalAmount, unsyncedRewards: { count: 0, unfixableCount: 0, friendNames: [] } });
    expect(await close(SEPT)).toMatchObject({ kind: 'created', totalAmount });
  };

  it.each(CELLS)('割り込み無し：$name', async ({ from, start, to }) => {
    seedLedger(from, start);
    expect(await decide(to, from)).toEqual({ outcome: from === to ? 'already_set' : 'updated', currentStatus: to });
    await settle(to, settledAs(to, start), from === 'approved' && to === 'approved');
  });

  it.each(CELLS)('古い口・割り込み無し：$name', async ({ from, start, to }) => {
    seedLedger(from, start);
    expect(await setConversionApproval(db, 'old', to)).toBe(from === to ? 'already_set' : true);
    await settle(to, settledAs(to, start), from === 'approved' && to === 'approved');
  });

  it.each(CELLS)('書く前に、ほかの人が判断を変えた：$name', async ({ from, start, to }) => {
    seedLedger(from, start);
    /* 変える操作には同じ判断が先に届き、送り直しには逆の判断が先に届く。 */
    const first = other(from);
    const middle = settledAs(first, start);
    const result = await decide(to, from, around('before', () => decide(first, from)));
    expect(result).toEqual({ outcome: from === to ? 'conflict' : 'already_set', currentStatus: first });
    await settle(first, middle, false);
  });

  it.each(CELLS)('古い口で、書く前に、ほかの人が判断を変えた：$name', async ({ from, start, to }) => {
    seedLedger(from, start);
    const first = other(from);
    /* 古い口は今の判断を見ないので、送り直しは、変えられた判断をもう一度変える操作になる。 */
    expect(await setConversionApproval(around('before', () => decide(first, from)), 'old', to)).toBe(from === to ? true : 'already_set');
    await settle(to, settledAs(to, settledAs(first, start)), false);
  });

  it.each(CELLS)('書いた後に、ほかの人が逆へ変えた：$name', async ({ from, start, to }) => {
    seedLedger(from, start);
    const last = other(to);
    const result = await decide(to, from, around('after', () => decide(last, to)));
    expect(result).toEqual({ outcome: 'conflict', currentStatus: last });
    await settle(last, settledAs(last, settledAs(to, start)), false);
  });

  it.each(CELLS)('古い口で、書いた後に、ほかの人が逆へ変えた：$name', async ({ from, start, to }) => {
    seedLedger(from, start);
    const last = other(to);
    expect(await setConversionApproval(around('after', () => decide(last, to)), 'old', to)).toBe('conflict');
    await settle(last, settledAs(last, settledAs(to, start)), false);
  });

  it.each(CELLS)('書けない時は、判断も台帳も変わらず、成功にしない：$name', async ({ from, start, to }) => {
    seedLedger(from, start);
    for (const message of ['D1_ERROR: database is locked: SQLITE_BUSY', 'D1_ERROR: CHECK constraint failed: status', 'D1_ERROR: UNIQUE constraint failed: affiliate_reward_entries.idempotency_key']) {
      await expect(decide(to, from, failing(message))).rejects.toThrow(message);
      await expect(setConversionApproval(failing(message), 'old', to)).rejects.toThrow(message);
      expect([approval(), ledger()]).toEqual([from, start]);
    }
  });

  it.each(CELLS.filter((cell) => cell.from === cell.to))('締めの守り：$name の前', async ({ from, start }) => {
    seedLedger(from, start);
    const unsynced = from === 'rejected' ? start[0] === 'settled' : start[0] === 'reversed' && start[1];
    expect((await preview(SEPT)).unsyncedRewards).toEqual(unsynced ? { count: 1, unfixableCount: 0, friendNames: ['田中'] } : { count: 0, unfixableCount: 0, friendNames: [] });
    if (!unsynced) { expect(await close(SEPT)).toMatchObject({ kind: 'created' }); return; }
    const before = closedRows();
    expect(await close(SEPT)).toEqual({ kind: 'unsynced_rewards', count: 1, unfixableCount: 0, friendNames: ['田中'] });
    expect(closedRows()).toEqual(before);
  });
});

const closedRows = () => ['affiliate_settlements', 'affiliate_settlement_lines', 'affiliate_reward_entries'].map((table) => sqlite.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get());

describe('台帳へ書く時に、失敗や締めが重なる', () => {
  it('取り消しの書き込みが途中で止まっても、判断は変わらず、間の締めも、送り直しに続く締めも、額が合う', async () => {
    await add('new', '2026-09-20', 1000);
    await reject();
    await reapprove();
    await expect(reject(failing('D1_ERROR: database is locked: SQLITE_BUSY'))).rejects.toThrow('SQLITE_BUSY');
    expect([approval(), entries()]).toEqual(['approved', RESTORED]);
    expect(await close(SEPT)).toMatchObject({ kind: 'created', totalAmount: 1000 });
    expect(await reject()).toEqual({ outcome: 'updated', currentStatus: 'rejected' });
    await add('later', '2026-10-05', 1000);
    expect(await close(OCT)).toMatchObject({ kind: 'created', totalAmount: 700 });
  });

  it('台帳の文だけが失敗しても、判断は巻き戻る', async () => {
    sqlite.exec(`CREATE TRIGGER stop_debit BEFORE INSERT ON affiliate_reward_entries WHEN NEW.entry_type = 'debit' BEGIN SELECT RAISE(ABORT, 'stopped'); END`);
    await expect(reject()).rejects.toThrow('stopped');
    expect([approval(), entries()]).toEqual(['approved', [RESTORED[0]]]);
  });

  it.each([['取り消し', 'rejected', 'approved'], ['再承認', 'approved', 'rejected']] as const)('%sの後の台帳が判断と合わなければ、成功にしない', async (_name, to, from) => {
    seedLedger(from, from === 'approved' ? ['settled', false] : ['reversed', true]);
    const broken = around('after', async () => { sqlite.prepare(`UPDATE affiliate_reward_entries SET status = ? WHERE conversion_event_id = 'old' AND entry_type = 'credit'`).run(to === 'rejected' ? 'settled' : 'reversed'); });
    await expect(decide(to, from, broken)).rejects.toThrow('affiliate reward ledger does not match the decision');
  });

  it('見込みを読んだ後、締めを書く直前に食い違っても、1行も締めない', async () => {
    await add('new', '2026-09-20', 1000);
    const before = closedRows();
    const { previewVersion } = await preview(SEPT);
    expect(await closeAffiliateAccountSettlement(around('before', async () => seedLedger('rejected', ['settled', false])), {
      ...SEPT, actorId: 'staff-1', expectedPreviewVersion: previewVersion, idempotencyKey: 'key-race', requestFingerprint: 'fp', now: SEPT.periodTo,
    })).toEqual({ kind: 'changed' });
    expect(closedRows()).toEqual(before);
  });

  it('同じ操作で締めた後に食い違いが起きても、送り直しには前の締めを返す', async () => {
    await add('new', '2026-09-20', 1000);
    expect(await close(SEPT)).toMatchObject({ kind: 'created' });
    seedLedger('rejected', ['settled', false]);
    expect(await close(SEPT)).toMatchObject({ kind: 'duplicate', totalAmount: 1000 });
  });

  it('ほかの店の食い違いでは止めない。友だちの名前を3件まで添える', async () => {
    seedLedger('rejected', ['settled', false]);
    expect((await previewAffiliateAccountSettlement(db, { ...SEPT, lineAccountId: 'account-2' })).unsyncedRewards.count).toBe(0);
    await decide('rejected', 'rejected');
    for (const id of ['m1', 'm2', 'm3', 'm4']) await add(id, '2026-08-25', 1000, '2');
    expect(await close(SEPT)).toMatchObject({ kind: 'created' });
    sqlite.exec(`UPDATE conversion_events SET approval_status = 'rejected' WHERE id LIKE 'm%'`);
    expect((await preview(OCT)).unsyncedRewards).toEqual({ count: 4, unfixableCount: 0, friendNames: ['佐藤', '佐藤', '佐藤'] });
  });
});

it('古い口は、無い成果と、紹介者の付いていない成果を断る', async () => {
  expect(await setConversionApproval(db, 'none', 'rejected')).toBe(false);
  sqlite.exec(`UPDATE conversion_events SET affiliate_id = NULL WHERE id = 'old'`);
  expect(await setConversionApproval(db, 'old', 'rejected')).toBe(false);
  expect(entries()).toEqual([RESTORED[0]]);
});

describe('前からある食い違い', () => {
  it.each([
    ['取り消し済みで確定が有効・取り消しをもう一度送る', 'rejected', ['settled', true], () => decide('rejected', 'rejected')],
    ['取り消し済みで確定が有効・認めてから取り消す', 'rejected', ['settled', true], async () => { await reapprove(); await reject(); }],
    ['承認済みで確定が取り消し済み・承認をもう一度送る', 'approved', ['reversed', true], () => decide('approved', 'approved')],
  ] as Array<[string, Decision, Ledger, () => Promise<unknown>]>)('%sと直り、締められる', async (_name, status, start, repair) => {
    await add('new', '2026-09-20', 1000);
    seedLedger(status, start);
    expect(await close(SEPT)).toMatchObject({ kind: 'unsynced_rewards', count: 1 });
    await repair();
    expect(await close(SEPT)).toMatchObject({ kind: 'created', totalAmount: status === 'rejected' ? 700 : 1000 });
  });
});

describe('成果の結び付きが変わった時', () => {
  const OTHER_SHOP = `INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id) VALUES ('account-2', 'channel-2', '別の店', 'token', 'secret', '${TENANT}');`;
  const detach = () => sqlite.exec(`UPDATE conversion_events SET affiliate_id = NULL WHERE id = 'old'`);
  const uncloseCredit = () => sqlite.exec(`DELETE FROM affiliate_settlement_lines WHERE entry_id IN (SELECT id FROM affiliate_reward_entries WHERE conversion_event_id = 'old')`);
  beforeEach(() => add('new', '2026-09-20', 1000));

  /* 差し引く額は、台帳の確定が前の締めに入ったかだけで決まる。成果の紹介者の有無では変えない。 */
  it.each([
    ['締めた確定の取り消し・紹介者あり', false, false, 700],
    ['締めた確定の取り消し・紹介者が外れた', true, false, 700],
    ['締めていない確定の取り消し・紹介者あり', false, true, 1000],
    ['締めていない確定の取り消し・紹介者が外れた', true, true, 1000],
  ])('差し引き：%s', async (_name, detached, neverClosed, totalAmount) => {
    await reject();
    if (neverClosed) uncloseCredit();
    if (detached) detach();
    expect(await forecast(SEPT)).toEqual([totalAmount, 1000 - totalAmount, 0]);
    expect(await close(SEPT)).toMatchObject({ kind: 'created', totalAmount });
    await add('later', '2026-10-05', 1000);
    expect(await forecast(OCT)).toEqual([1000, 0, 0]);
  });

  it.each([
    ['rejected', ['settled', false], 1], ['rejected', ['settled', true], 1], ['approved', ['reversed', true], 1],
    ['approved', ['settled', false], 0], ['approved', ['settled', true], 0], ['rejected', ['reversed', true], 0],
  ] as Array<[Decision, Ledger, number]>)('紹介者が外れた成果は、判断を送っても何も書かず、食い違いなら締めを止めて画面から直せない件数に入れる：%s・%s', async (from, start, count) => {
    seedLedger(from, start);
    detach();
    for (const to of ['approved', 'rejected'] as const) {
      expect(await setConversionApproval(db, 'old', to)).toBe(false);
      expect((await decide(to, from)).outcome).toBe('not_found');
      expect([approval(), ledger()]).toEqual([from, start]);
    }
    expect((await preview(SEPT)).unsyncedRewards).toEqual({ count, unfixableCount: count, friendNames: [] });
    expect((await close(SEPT)).kind).toBe(count ? 'unsynced_rewards' : 'created');
  });

  it.each([['まとめて書く直前', 'before'], ['書いた直後', 'after']] as const)('%sに紹介者が外れても、判断と台帳は食い違わない', async (_name, when) => {
    await reject(around(when, async () => detach())).catch(() => undefined);
    expect([approval(), ledger()]).toEqual(when === 'before' ? ['approved', ['settled', false]] : ['rejected', ['reversed', true]]);
  });

  it('友だちが別の店へ移ったら、件数は残して名前を伏せる。見込みにも断りにも出さない', async () => {
    sqlite.exec(OTHER_SHOP);
    seedLedger('rejected', ['settled', false]);
    sqlite.exec(`UPDATE friends SET line_account_id = 'account-2', display_name = '移った後の名前' WHERE id = 'friend-1'`);
    const hidden = { count: 1, unfixableCount: 0, friendNames: [] };
    expect((await preview(SEPT)).unsyncedRewards).toEqual(hidden);
    await add('new2', '2026-09-20', 1000, '2');
    expect(await close(SEPT)).toEqual({ kind: 'unsynced_rewards', ...hidden });
  });

  it.each([['店が無い', 'NULL'], ['別の店', `'account-2'`]])('成果地点に%s成果は、画面から直せない件数に分けて、名前を出さない', async (_name, shop) => {
    sqlite.exec(`${OTHER_SHOP} INSERT INTO conversion_points (id, name, event_type, value, line_account_id) VALUES ('point-2', '別', 'purchase', 1, ${shop});`);
    await add('mixed', '2026-08-25', 1000, '2');
    expect(await close(SEPT)).toMatchObject({ kind: 'created' });
    sqlite.exec(`UPDATE conversion_events SET approval_status = 'rejected' WHERE id IN ('old', 'mixed'); UPDATE conversion_events SET conversion_point_id = 'point-2' WHERE id = 'old';`);
    expect((await preview(OCT)).unsyncedRewards).toEqual({ count: 2, unfixableCount: 1, friendNames: ['佐藤'] });
  });
});
