/*
 * 成果の判断と報酬の台帳を、本物の表と本物のルートで確かめる。
 * 判断 × credit × debit × 操作 × 割り込みの升ごとに、返事・台帳・マイルと知らせの回数を見る。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { decideConversionApproval, previewAffiliateAccountSettlement } from '@line-crm/db';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';

const notifyAffiliateApproval = vi.fn().mockResolvedValue(undefined);
vi.mock('../services/affiliate-notifier.js', () => ({ notifyAffiliateApproval }));
const { conversions } = await import('./conversions.js');

type Decision = 'approved' | 'rejected';
type Ledger = [credit: 'none' | 'settled' | 'reversed', debit: boolean];
const other = (status: Decision): Decision => status === 'approved' ? 'rejected' : 'approved';
let sqlite: SqliteD1;

const app = new Hono<Env>();
app.use('*', async (c, next) => {
  c.env = { DB: sqlite.db } as Env['Bindings'];
  c.set('staff', { id: 'owner-1', name: 'オーナー', role: 'owner', readOnly: false, tenantId: 'tenant-1' });
  await next();
});
app.route('/', conversions);
const send = (path: string, method: string, body: unknown) => app.request(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** 単体とまとめてを、同じ形の結果にそろえる。 */
const mouths = {
  単体: async (to: Decision, from: Decision | 'pending') => (await send('/api/conversions/events/ev/approval', 'PATCH', { status: to, expectedStatus: from })).status === 200 ? 'done' : 'refused',
  まとめて: async (to: Decision, from: Decision | 'pending') => {
    const response = await send('/api/conversions/approvals/bulk', 'POST', { items: [{ id: 'ev', status: to, expectedStatus: from }] });
    const { data } = await response.json() as { data: { succeeded: unknown[] } };
    return data.succeeded.length === 1 ? 'done' : 'refused';
  },
};
const count = (sql: string) => (sqlite.raw.prepare(sql).get() as { n: number }).n;
const followups = () => ({
  grants: count(`SELECT COUNT(*) AS n FROM mileage_ledger WHERE source = 'affiliate_conversion' AND entry_type = 'grant'`),
  reversals: count(`SELECT COUNT(*) AS n FROM mileage_ledger WHERE source = 'affiliate_conversion' AND entry_type = 'reversal'`),
  notices: notifyAffiliateApproval.mock.calls.length,
});
const ledger = (): Ledger => {
  const rows = sqlite.raw.prepare(`SELECT entry_type AS type, status FROM affiliate_reward_entries`).all() as Array<{ type: string; status: string }>;
  return [(rows.find((row) => row.type === 'credit')?.status ?? 'none') as Ledger[0], rows.some((row) => row.type === 'debit')];
};
const seedLedger = ([credit, debit]: Ledger) => {
  sqlite.raw.exec('DELETE FROM affiliate_settlement_lines; DELETE FROM affiliate_reward_entries');
  const add = (type: string, status: string) => sqlite.raw.prepare(`INSERT INTO affiliate_reward_entries (id, organization_id, line_account_id, affiliate_id, conversion_event_id, entry_type, amount_minor, status, idempotency_key)
    VALUES (?, 'tenant-1', 'acc-1', 'aff-1', 'ev', ?, 300, ?, ?)`).run(type, type, status, type);
  if (credit !== 'none') {
    add('credit', credit);
    sqlite.raw.exec(`INSERT INTO affiliate_settlement_lines (id, settlement_id, affiliate_id, entry_id, amount_minor) VALUES ('line', 'closed', 'aff-1', 'credit', 300)`);
  }
  if (debit) add('debit', 'reversed');
};
const settledAs = (status: Decision, [credit, debit]: Ledger): Ledger => credit === 'none' ? ['none', false]
  : status === 'approved' ? ['settled', debit] : ['reversed', debit || credit === 'settled'];

/** 判断と台帳を書くまとまりの前か後に、ほかの人の判断を1回だけ割り込ませる。 */
const interrupt = (when: 'before' | 'after', step: () => Promise<unknown>) => {
  const batch = sqlite.db.batch.bind(sqlite.db);
  let done = false;
  vi.spyOn(sqlite.db, 'batch').mockImplementation((async (statements: D1PreparedStatement[]) => {
    if (done) return batch(statements);
    done = true;
    if (when === 'before') await step();
    const result = await batch(statements);
    if (when === 'after') await step();
    return result;
  }) as D1Database['batch']);
};

beforeEach(() => {
  vi.restoreAllMocks();
  notifyAffiliateApproval.mockReset().mockResolvedValue(undefined);
  sqlite = createTestD1();
  sqlite.raw.exec(`
    INSERT INTO tenants (id, name) VALUES ('tenant-1', '統括');
    INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id) VALUES ('acc-1', 'ch-1', '本店', 'token', 'secret', 1, 'tenant-1');
    INSERT INTO staff_members (id, name, role, api_key, tenant_id, account_scope, permission_keys) VALUES ('owner-1', 'オーナー', 'owner', 'key', 'tenant-1', 'all', '[]');
    INSERT INTO friends (id, line_user_id, display_name, line_account_id) VALUES ('fr-1', 'U-1', '利用者', 'acc-1'), ('fr-2', 'U-2', '紹介者', 'acc-1');
    INSERT INTO affiliates (id, name, code, friend_id, tenant_id, line_account_id, notify_on_conversion) VALUES ('aff-1', '紹介者', 'CODE1', 'fr-2', 'tenant-1', 'acc-1', 1);
    INSERT INTO conversion_points (id, name, event_type, value, line_account_id) VALUES ('cp-1', '購入', 'purchase', 10000, 'acc-1');
    INSERT INTO affiliate_offers (id, name, reward_amount, reward_miles, line_account_id, created_at) VALUES ('offer', '定期便', 300, 50, 'acc-1', '2026-08-01');
    INSERT INTO affiliate_links (id, affiliate_id, ref_code, line_account_id, offer_id, created_at) VALUES ('link', 'aff-1', 'ref', 'acc-1', 'offer', '2026-08-01');
    INSERT OR IGNORE INTO mileage_programs (id, code, name, created_at, updated_at) VALUES ('default', 'default', 'マイル', '2026-08-01', '2026-08-01');
    INSERT INTO affiliate_settlements (id, organization_id, line_account_id, period_from, period_to, total_amount_minor, state, closed_by, idempotency_key, closed_at) VALUES ('closed', 'tenant-1', 'acc-1', '2026-07-01', '2026-07-31', 300, 'closed', 'owner-1', 'closed', '2026-07-31');
    INSERT INTO conversion_events (id, conversion_point_id, friend_id, affiliate_id, attributed_ref_code, created_at) VALUES ('ev', 'cp-1', 'fr-1', 'aff-1', 'ref', '2026-09-01T00:00:00.000Z');
  `);
});

const DECISIONS = ['approved', 'rejected'] as const;
const LEDGERS: Ledger[] = [['none', false], ['settled', false], ['settled', true], ['reversed', false], ['reversed', true]];
const CELLS = (['単体', 'まとめて'] as const).flatMap((mouth) => DECISIONS.flatMap((from) => LEDGERS.flatMap((start) => DECISIONS.flatMap((to) => (['none', 'before', 'after'] as const).map((when) => ({ mouth, from, start, to, when }))))));

describe('判断・台帳・マイル・知らせ', () => {
  it.each(CELLS)('$mouth：$from・$start → $to（割り込み $when）', async ({ mouth, from, start, to, when }) => {
    /* 前の判断は本物の口で済ませ、マイルと知らせを1回分そろえておく。 */
    expect(await mouths[mouth]('approved', 'pending')).toBe('done');
    if (from === 'rejected') expect(await mouths[mouth]('rejected', 'approved')).toBe('done');
    expect(followups()).toEqual({ grants: 1, reversals: from === 'rejected' ? 1 : 0, notices: 1 });
    seedLedger(start);
    const before = followups();

    /* 変える操作の前には同じ判断が、送り直しの前と、どの操作の後にも逆の判断が割り込む。 */
    if (when === 'before') interrupt('before', () => decideConversionApproval(sqlite.db, 'ev', other(from), from));
    if (when === 'after') interrupt('after', () => decideConversionApproval(sqlite.db, 'ev', other(to), to));
    const beaten = when === 'after' || (when === 'before' && from === to);
    const final = beaten ? other(to) : to;
    expect(await mouths[mouth](to, from)).toBe(beaten ? 'refused' : 'done');

    expect((sqlite.raw.prepare(`SELECT approval_status AS s FROM conversion_events`).get() as { s: string }).s).toBe(final);
    const expected = when === 'after' ? settledAs(final, settledAs(to, start)) : settledAs(final, start);
    expect(ledger()).toEqual(expected);
    const moved = !beaten && from !== to;
    expect(followups()).toEqual({
      grants: before.grants + (moved && to === 'approved' ? 1 : 0),
      reversals: before.reversals + (moved && to === 'rejected' ? 1 : 0),
      notices: before.notices + (moved && to === 'approved' ? 1 : 0),
    });
    const preview = await previewAffiliateAccountSettlement(sqlite.db, { tenantId: 'tenant-1', lineAccountId: 'acc-1', periodFrom: '2026-08-01T00:00:00.000Z', periodTo: '2026-08-31T23:59:59.000Z' });
    expect([preview.unsyncedRewards.count, preview.carriedDeduction.amount]).toEqual([0, final === 'rejected' && expected[1] ? 300 : 0]);
  });

  it.each(['単体', 'まとめて'] as const)('%s：書けない時は判断を変えず、マイルも知らせも動かさない。送り直すと1回だけ済む', async (mouth) => {
    await mouths[mouth]('approved', 'pending');
    seedLedger(['settled', false]);
    const spy = vi.spyOn(sqlite.db, 'batch').mockRejectedValueOnce(new Error('D1_ERROR: database is locked: SQLITE_BUSY'));
    expect(await mouths[mouth]('rejected', 'approved')).toBe('refused');
    spy.mockRestore();
    expect([ledger(), followups()]).toEqual([['settled', false], { grants: 1, reversals: 0, notices: 1 }]);
    expect(await mouths[mouth]('rejected', 'approved')).toBe('done');
    expect([ledger(), followups()]).toEqual([['reversed', true], { grants: 1, reversals: 1, notices: 1 }]);
  });
});

describe('差し引いた分をもう一度返す必要がある認め直し', () => {
  const MESSAGE = '認め直せませんでした。この成果は、差し引いた分を一度返しているため、もう一度は自動で返せません。払う場合は、¥300 を手で振り込んでください。';
  const approve = { status: 'approved', expectedStatus: 'rejected' };
  /** 差し引き → 返す → 差し引き、まで済んだ締めの行。 */
  const deductedTwice = async () => {
    await mouths.単体('approved', 'pending');
    await mouths.単体('rejected', 'approved');
    seedLedger(['reversed', true]);
    for (const [index, amount] of [-300, 300, -300].entries()) {
      sqlite.raw.exec(`INSERT INTO affiliate_settlements (id, organization_id, line_account_id, period_from, period_to, total_amount_minor, state, closed_by, idempotency_key, closed_at) VALUES ('s${index}', 'tenant-1', 'acc-1', '2026-08-01', '2026-08-31', 0, 'closed', 'owner-1', 's${index}', '2026-08-31');
        INSERT INTO affiliate_settlement_lines (id, settlement_id, affiliate_id, entry_id, amount_minor) VALUES ('${amount > 0 ? 'return:' : ''}${index}', 's${index}', 'aff-1', 'debit', ${amount})`);
    }
  };

  it('単体：理由と手で払う額を返し、判断・台帳・マイル・知らせを動かさない', async () => {
    await deductedTwice();
    const before = [ledger(), followups()];
    const response = await send('/api/conversions/events/ev/approval', 'PATCH', approve);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ success: false, code: 'approval_return_limit', error: MESSAGE, data: { id: 'ev', currentStatus: 'rejected', amount: 300 } });
    expect([ledger(), followups()]).toEqual(before);
  });

  it('まとめて：その1件だけ理由を付けて断り、残りは認める', async () => {
    await deductedTwice();
    sqlite.raw.exec(`INSERT INTO conversion_events (id, conversion_point_id, friend_id, affiliate_id, attributed_ref_code, created_at) VALUES ('ev-2', 'cp-1', 'fr-1', 'aff-1', 'ref', '2026-09-02T00:00:00.000Z')`);
    const response = await send('/api/conversions/approvals/bulk', 'POST', { items: [{ id: 'ev', ...approve }, { id: 'ev-2', status: 'approved', expectedStatus: 'pending' }] });
    expect((await response.json() as { data: unknown }).data).toMatchObject({ succeeded: ['ev-2'], failed: [{ id: 'ev', error: MESSAGE }] });
    expect((sqlite.raw.prepare(`SELECT approval_status AS s FROM conversion_events ORDER BY id`).all() as Array<{ s: string }>).map((row) => row.s)).toEqual(['rejected', 'approved']);
  });
});
