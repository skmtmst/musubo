import type Database from 'better-sqlite3';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LineClient } from '@line-crm/line-sdk';
import { getClosedAccountSettlement } from '@line-crm/db';
import type { Env } from '../worker-env.js';
import { affiliatePayouts } from './affiliate-payouts.js';
import { affiliates } from './affiliates.js';
import { createTestD1 } from '../test-utils/d1-sqlite.js';

/* 知らせだけの送り直しと明細の発行を、本物の口と本物の表で重ねる。偽物は LINE への送信とファイル置き場だけ。 */
const TENANT = '00000000-0000-4000-8000-000000000001';
const PERIOD = { periodFrom: '2026-08-01T00:00:00.000Z', periodTo: '2026-08-31T00:00:00.000Z' };
const NOTICE_READ = 'SELECT status, failure_code, retryable, next_retry_at';

/** 通りかかった処理を1回だけ止める。reached で着いたことが分かり、release で進む。 */
function gate() {
  let reach!: () => void;
  let release!: () => void;
  const reached = new Promise<void>((resolve) => { reach = resolve; });
  const opened = new Promise<void>((resolve) => { release = resolve; });
  let used = false;
  return { reached, release, pass: async () => { if (used) return; used = true; reach(); await opened; } };
}
type Gate = ReturnType<typeof gate>;

describe('明細の知らせだけを送り直す', () => {
  const originalPush = LineClient.prototype.pushMessage;
  let sqlite: Database.Database;
  let db: D1Database;
  let pushes: string[];
  let files: Map<string, Uint8Array>;
  let onPut: () => Promise<void>;
  let onPush: () => Promise<void>;
  let noticeGate: Gate | null;

  beforeEach(() => {
    ({ raw: sqlite, db } = createTestD1({ foreignKeys: true }));
    sqlite.exec(`
      INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id, is_active)
      VALUES ('account-1', 'channel-1', '本店', 'token-1', 'secret', '${TENANT}', 1), ('account-2', 'channel-2', '別の店', 'token-2', 'secret', '${TENANT}', 1);
      UPDATE line_accounts SET liff_id = '1234567890-abcdefgh' WHERE id = 'account-1';
      INSERT INTO friends (id, line_user_id, display_name, line_account_id) VALUES ('friend-1', 'U_ONE', '田中', 'account-1');
      INSERT INTO affiliates (id, name, code, commission_rate, friend_id, tenant_id, line_account_id, hold_days, is_active)
      VALUES ('affiliate-1', '田中', 'tanaka', 0, 'friend-1', '${TENANT}', 'account-1', 0, 1), ('affiliate-2', '鈴木', 'suzuki', 0, NULL, '${TENANT}', 'account-1', 0, 1);
      INSERT INTO affiliate_settlements (id, organization_id, line_account_id, period_from, period_to, total_amount_minor, state, closed_by, idempotency_key, closed_at)
      VALUES ('stl-1', '${TENANT}', 'account-1', '${PERIOD.periodFrom}', '${PERIOD.periodTo}', 5000, 'closed', 'staff-1', 'close-key-1', '2026-08-31T00:00:00.000Z'),
             ('stl-2', '${TENANT}', 'account-1', '2026-07-01', '2026-07-31', 5000, 'closed', 'staff-1', 'close-key-2', '2026-07-31T00:00:00.000Z');
      INSERT INTO affiliate_settlement_lines (id, settlement_id, affiliate_id, entry_id_history, amount_minor, status)
      VALUES ('line-1', 'stl-1', 'affiliate-1', 'e-1', 5000, 'included'), ('line-2', 'stl-2', 'affiliate-1', 'e-2', 5000, 'included');
    `);
    pushes = [];
    files = new Map();
    onPut = async () => {};
    onPush = async () => {};
    noticeGate = null;
    LineClient.prototype.pushMessage = async function (to: string): Promise<unknown> {
      await onPush();
      pushes.push(to);
      return {};
    } as typeof originalPush;
  });
  afterEach(() => {
    LineClient.prototype.pushMessage = originalPush;
    sqlite.close();
  });

  const gatedDb = () => new Proxy(db, {
    get(target, name) {
      if (name !== 'prepare') { const value = Reflect.get(target, name); return typeof value === 'function' ? value.bind(target) : value; }
      return (sql: string) => {
        const statement = target.prepare(sql);
        const held = noticeGate;
        if (!held || !sql.includes(NOTICE_READ)) return statement;
        return { bind: (...values: unknown[]) => ({ first: async () => { await held.pass(); return statement.bind(...values).first(); } }) };
      };
    },
  });
  async function call(path: string, init: { method?: string; body?: unknown; key?: string; role?: 'owner' | 'staff'; tenantId?: string; stores?: string[] } = {}) {
    const app = new Hono<Env>();
    app.use('*', async (c, next) => {
      c.set('staff', { id: 'staff-1', name: '担当', role: init.role ?? 'owner', readOnly: false, tenantId: init.tenantId ?? TENANT, permissionKeys: [], ...(init.stores ? { featureEnabledLineAccountIds: init.stores } : {}) });
      await next();
    });
    app.onError((error, c) => c.json({ crashed: String(error.stack) }, 500));
    app.route('/', affiliates);
    app.route('/', affiliatePayouts);
    const response = await app.fetch(new Request(`https://worker.example.com${path}`, {
      method: init.method ?? 'GET',
      headers: { 'content-type': 'application/json', ...(init.key ? { 'Idempotency-Key': init.key } : {}) },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    }), {
      DB: gatedDb(), LINE_CHANNEL_ACCESS_TOKEN: 'fallback', WORKER_PUBLIC_URL: 'https://worker.example.com', API_KEY: 'k',
      IMAGES: {
        put: async (key: string, body: Uint8Array) => { await onPut(); files.set(key, body); },
        head: async (key: string) => (files.has(key) ? { key } : null),
        delete: async (key: string) => { files.delete(key); },
      },
    } as unknown as Env['Bindings']);
    const body = await response.json() as Record<string, any>;
    if (response.status === 500) throw new Error(body.crashed);
    return { status: response.status, body };
  }
  const issue = (key = 'issue-key-1') => call('/api/affiliate-statements', {
    method: 'POST', key, body: { lineAccountId: 'account-1', settlementId: 'stl-1', affiliateId: 'affiliate-1', expectedVersion: 1 },
  });
  const resend = (id: string, over: Record<string, unknown> = {}, who: { role?: 'owner' | 'staff'; tenantId?: string; stores?: string[] } = {}) =>
    call(`/api/affiliate-statements/${id}/resend-notice`, {
      method: 'POST', body: { lineAccountId: 'account-1', settlementId: 'stl-1', affiliateId: 'affiliate-1', ...over }, ...who,
    });
  const record = async () => (await call('/api/affiliate-payments/affiliate-1/settlements?lineAccountId=account-1')).body.data.items
    .find((item: { settlementId: string }) => item.settlementId === 'stl-1');
  const ledger = async () => (await getClosedAccountSettlement(db, { tenantId: TENANT, lineAccountId: 'account-1', ...PERIOD }))!.affiliates[0]!;
  const statementId = () => (sqlite.prepare('SELECT id FROM affiliate_statements').get() as { id: string }).id;
  const count = (table: string) => (sqlite.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c;
  const totals = () => ({ statements: count('affiliate_statements'), pushes: pushes.length, files: files.size });
  const failOnce = (failure: () => Error) => { onPush = async () => { onPush = async () => {}; throw failure(); }; };
  const temporary = () => Object.assign(new Error('LINE API error: 503'), { status: 503 });
  const longAgo = () => sqlite.exec("UPDATE affiliate_statements SET created_at = '2026-08-31T00:00:00.000Z'");

  /* 発行を1か所で止め、その間に2つの画面から送り直しを押し、発行を先へ進める。 */
  it.each([
    { stop: '保存の前', then: '保存できた', during: [409, 'STATEMENT_PREPARING'], issued: 201, after: [200, 'sent'], end: { statements: 1, pushes: 1, files: 1 } },
    { stop: '保存の前', then: '保存に失敗', during: [409, 'STATEMENT_PREPARING'], issued: 502, after: [404, 'STATEMENT_NOT_FOUND'], end: { statements: 0, pushes: 0, files: 0 } },
    { stop: '保存の後・知らせの前', then: '送れた', during: [409, 'STATEMENT_PREPARING'], issued: 201, after: [200, 'sent'], end: { statements: 1, pushes: 1, files: 1 } },
    { stop: '知らせの送信中', then: '送れた', during: [200, 'unknown'], issued: 201, after: [200, 'sent'], end: { statements: 1, pushes: 1, files: 1 } },
    { stop: '知らせの送信中', then: '一時的に失敗', during: [200, 'unknown'], issued: 201, after: [200, 'sent'], end: { statements: 1, pushes: 1, files: 1 } },
  ] as const)('$stopで止まった発行に送り直しを重ねても、$thenあとの明細と知らせは1つまで', async ({ stop, then, during, issued, after, end }) => {
    const held = gate();
    if (stop === '保存の前') onPut = async () => { await held.pass(); if (then === '保存に失敗') throw new Error('R2 down'); };
    else if (stop === '知らせの送信中') onPush = async () => { onPush = async () => {}; await held.pass(); if (then === '一時的に失敗') throw temporary(); };
    else noticeGate = held;
    const first = issue();
    await held.reached;
    const id = statementId();
    const before = totals();

    expect(before.pushes).toBe(0);
    if (stop !== '知らせの送信中') {
      const row = await record();
      expect(row).toMatchObject({ statement: { id }, statementState: 'preparing' });
      expect(row).not.toHaveProperty('notificationStatus');
      expect(await ledger()).toMatchObject({ statementPreparing: true, statementIssued: stop !== '保存の前' });
      expect((await ledger()).statementNotificationRetryable ?? false).toBe(false);
    }
    for (const result of await Promise.all([resend(id), resend(id)])) {
      expect([result.status, result.body.code ?? result.body.notificationStatus]).toEqual(during);
    }
    expect(totals()).toEqual(before);

    held.release();
    expect((await first).status).toBe(issued);
    const late = await Promise.all([resend(id), resend(id)]);
    expect(late.map((result) => result.status)).toEqual([after[0], after[0]]);
    expect(late.map((result) => result.body.code ?? result.body.notificationStatus)).toContain(after[1]);
    expect(totals()).toEqual(end);
    expect(count('outbound_send_requests')).toBe(end.statements);
  });

  it('送れなかった知らせは、保存済みの明細のIDで1回だけ送り直せる', async () => {
    failOnce(temporary);
    expect((await issue()).body).toMatchObject({ notificationStatus: 'failed', notificationRetryable: true, notificationRecorded: true });
    const id = statementId();
    expect(await record()).toMatchObject({ statementState: 'ready', notificationStatus: 'failed', notificationRetryable: true, notificationRecorded: true });
    expect(await ledger()).toMatchObject({ statementId: id, statementIssued: true, statementNotificationStatus: 'failed', statementNotificationRetryable: true });
    expect((await resend(id)).body).toMatchObject({ notificationAttempted: true, notificationStatus: 'sent' });
    expect((await resend(id)).body).toMatchObject({ notificationAttempted: false, notificationStatus: 'sent' });
    expect(totals()).toEqual({ statements: 1, pushes: 1, files: 1 });
  });

  it.each([
    ['無い明細', 'no-such', {}, {}, 404],
    ['別の確定', null, { settlementId: 'stl-2' }, {}, 404],
    ['別の人', null, { affiliateId: 'affiliate-2' }, {}, 404],
    ['別の店', null, { lineAccountId: 'account-2' }, {}, 404],
    ['別の組織', null, {}, { tenantId: 'other-tenant' }, 404],
    ['その店を見られない人', null, {}, { stores: ['account-2'] }, 404],
    ['権限の無い担当者', null, {}, { role: 'staff' as const }, 403],
    ['確定の指定が無い送信', null, { settlementId: undefined }, {}, 400],
  ])('%sでは、明細を作らず知らせも送らず断る', async (_name, wrongId, over, who, status) => {
    failOnce(temporary);
    await issue();
    expect((await resend(wrongId ?? statementId(), over, who)).status).toBe(status);
    expect(totals()).toEqual({ statements: 1, pushes: 0, files: 1 });
  });

  it('取り消された確定と、無効になった明細の知らせは送り直さない', async () => {
    failOnce(temporary);
    await issue();
    const id = statementId();
    sqlite.exec("UPDATE affiliate_settlements SET state = 'failed' WHERE id = 'stl-1'");
    expect((await resend(id)).status).toBe(404);
    sqlite.exec("UPDATE affiliate_settlements SET state = 'closed' WHERE id = 'stl-1'; UPDATE affiliate_statements SET status = 'revoked'");
    expect((await resend(id)).status).toBe(404);
    expect(totals()).toEqual({ statements: 1, pushes: 0, files: 1 });
  });

  it('保存の途中で処理が落ちたまま時間がたった明細は、送り直せず、発行をやり直すと1枚・1通で済む', async () => {
    const held = gate();
    onPut = held.pass;
    void issue();
    await held.reached;
    const id = statementId();
    longAgo();
    expect(await record()).toMatchObject({ statementState: 'stalled' });
    expect(await ledger()).toMatchObject({ statementIssued: false });
    expect((await resend(id)).body.code).toBe('STATEMENT_NOT_STORED');
    expect(totals()).toEqual({ statements: 1, pushes: 0, files: 0 });
    expect((await issue('issue-key-2')).body).toMatchObject({ created: false, data: { id }, notificationStatus: 'sent' });
    expect(totals()).toEqual({ statements: 1, pushes: 1, files: 1 });
  });

  it('知らせる前に処理が落ちたまま時間がたった保存済みの明細は、知らせだけを1回送れる', async () => {
    noticeGate = gate();
    void issue();
    await noticeGate.reached;
    noticeGate = null;
    longAgo();
    expect(await record()).toMatchObject({ statementState: 'ready', notificationStatus: 'failed', notificationRetryable: true });
    expect((await resend(statementId())).body).toMatchObject({ notificationStatus: 'sent' });
    expect(totals()).toEqual({ statements: 1, pushes: 1, files: 1 });
  });

  /*
   * 知らせを送れる口は3つだけで、どれも同じ送信処理を通る。
   * 1件ずつの「明細を作る」・まとめて出す・確定の窓は発行の口（同じ鍵か新しい鍵）、
   * 1件ずつ・まとめて・確定の窓の「知らせだけ送り直す」は送り直しの口を呼ぶ。
   */
  const doors = {
    発行を同じ鍵で: () => issue('issue-key-1'),
    発行を新しい鍵で: () => issue('issue-key-2'),
    知らせだけの送り直し: () => resend(statementId()),
  };
  const expiresIn = (hours: number) => sqlite.prepare('UPDATE affiliate_statements SET expires_at = ?')
    .run(new Date(Date.now() + hours * 60 * 60_000).toISOString());
  /* 知らせる前に処理が落ちた、保存済みの明細。 */
  const crashed = async () => {
    noticeGate = gate();
    void issue();
    await noticeGate.reached;
    noticeGate = null;
  };
  const crashedLongAgo = async () => { await crashed(); longAgo(); };
  const failedOnce = async () => { failOnce(temporary); await issue(); };
  type Expected = { door: [number, string]; resend: [number, string]; pushes: number; link?: string };
  const states: Array<[string, () => Promise<unknown>, Expected]> = [
    ['知らせの前に中断・期限切れ', async () => { await crashedLongAgo(); expiresIn(-1); }, { door: [200, 'failed'], resend: [409, 'STATEMENT_LINK_EXPIRED'], pushes: 0, link: 'expired' }],
    ['知らせの前に中断・残り23時間', async () => { await crashedLongAgo(); expiresIn(23); }, { door: [200, 'failed'], resend: [409, 'STATEMENT_LINK_EXPIRED'], pushes: 0, link: 'ending' }],
    ['知らせの前に中断・残り25時間', async () => { await crashedLongAgo(); expiresIn(25); }, { door: [200, 'sent'], resend: [200, 'sent'], pushes: 1 }],
    ['一度送れなかった・期限切れ', async () => { await failedOnce(); expiresIn(-1); }, { door: [200, 'failed'], resend: [409, 'STATEMENT_LINK_EXPIRED'], pushes: 0, link: 'expired' }],
    ['一度送れなかった・残り25時間', async () => { await failedOnce(); expiresIn(25); }, { door: [200, 'sent'], resend: [200, 'sent'], pushes: 1 }],
    ['保存の後・知らせの前で処理中', crashed, { door: [409, 'STATEMENT_PREPARING'], resend: [409, 'STATEMENT_PREPARING'], pushes: 0 }],
    ['記録なし', async () => { await issue(); sqlite.exec('DELETE FROM outbound_send_requests'); pushes = []; }, { door: [200, 'unknown'], resend: [200, 'unknown'], pushes: 0 }],
    ['記録なし・期限切れ', async () => { await issue(); sqlite.exec('DELETE FROM outbound_send_requests'); pushes = []; expiresIn(-1); }, { door: [200, 'unknown'], resend: [200, 'unknown'], pushes: 0 }],
    ['送信済み', async () => { await issue(); pushes = []; }, { door: [200, 'sent'], resend: [200, 'sent'], pushes: 0 }],
    ['送信済み・期限切れ', async () => { await issue(); pushes = []; expiresIn(-1); }, { door: [200, 'sent'], resend: [200, 'sent'], pushes: 0 }],
  ];
  it.each(states.flatMap(([state, arrange, expected]) => Object.keys(doors).map((door) => ({ state, arrange, expected, door: door as keyof typeof doors }))))(
    '「$state」の明細を$door求めた時の返事と、送る数', async ({ arrange, expected, door }) => {
      await arrange();
      const result = await doors[door]();
      expect([result.status, result.body.code ?? result.body.notificationStatus]).toEqual(door === '知らせだけの送り直し' ? expected.resend : expected.door);
      expect(pushes).toHaveLength(expected.pushes);
      expect(count('affiliate_statements')).toBe(1);
      if (door !== '知らせだけの送り直し') expect(result.body.statementLinkState).toBe(expected.link);
      if (expected.link) {
        expect(await record()).toMatchObject({ notificationStatus: 'failed', notificationRetryable: false, statementLinkState: expected.link });
        expect(await ledger()).toMatchObject({ statementNotificationRetryable: false, statementLinkState: expected.link });
      } else {
        expect(await record()).not.toHaveProperty('statementLinkState');
        expect(await ledger()).not.toHaveProperty('statementLinkState');
      }
    },
  );

  it.each(Object.keys(doors) as Array<keyof typeof doors>)('ファイルを保存している途中の明細を%s求めても、保存も知らせも重ねない', async (door) => {
    const held = gate();
    let puts = 0;
    onPut = async () => { puts += 1; await held.pass(); };
    const first = issue();
    await held.reached;
    const results = await Promise.all([doors[door](), doors[door]()]);
    expect(results.map((result) => [result.status, result.body.code])).toEqual([[409, 'STATEMENT_PREPARING'], [409, 'STATEMENT_PREPARING']]);
    expect(puts).toBe(1);
    held.release();
    expect((await first).body).toMatchObject({ created: true, notificationStatus: 'sent' });
    expect(puts).toBe(1);
    expect(totals()).toEqual({ statements: 1, pushes: 1, files: 1 });
  });

  it.each([
    ['ファイルが置き場に無い', () => { files.clear(); }],
    ['受取人が別の店に移っている', () => { sqlite.exec("UPDATE friends SET line_account_id = 'account-2'"); }],
    ['お店の LIFF の設定が無い', () => { sqlite.exec('UPDATE line_accounts SET liff_id = NULL'); }],
    ['期限の記録が無い', () => { sqlite.exec('UPDATE affiliate_statements SET expires_at = NULL'); }],
  ])('%s明細は、開けないリンクを送らない', async (_name, breakLink) => {
    await failedOnce();
    breakLink();
    const result = await resend(statementId());
    expect([result.status, result.body.code]).toEqual([409, 'STATEMENT_LINK_UNOPENABLE']);
    expect(pushes).toHaveLength(0);
  });

  it('開けるか確かめられない時は送らず、確かめられるようになれば1回だけ送れる', async () => {
    await failedOnce();
    const has = files.has.bind(files);
    files.has = () => { throw new Error('R2 down'); };
    expect((await resend(statementId())).body).toMatchObject({ notificationAttempted: false, notificationStatus: 'failed', notificationRetryable: true });
    expect(pushes).toHaveLength(0);
    files.has = has;
    expect((await resend(statementId())).body).toMatchObject({ notificationStatus: 'sent' });
    expect(pushes).toHaveLength(1);
  });

  it('送信の記録が無い古い明細は、どの口でも「不明・記録なし」と返し、送り直しも発行のやり直しも知らせを送らない', async () => {
    await issue();
    sqlite.exec('DELETE FROM outbound_send_requests');
    pushes = [];
    const unknown = { notificationStatus: 'unknown', notificationRetryable: false, notificationRecorded: false };
    expect(await record()).toMatchObject({ statementState: 'ready', ...unknown });
    expect(await ledger()).toMatchObject({ statementIssued: true, statementNotificationStatus: 'unknown', statementNotificationRetryable: false, statementNotificationRecorded: false });
    expect((await resend(statementId())).body).toMatchObject({ notificationAttempted: false, ...unknown });
    expect((await issue()).body).toMatchObject({ created: false, ...unknown });
    expect((await issue('issue-key-2')).body).toMatchObject({ created: false, ...unknown });
    expect(totals()).toEqual({ statements: 1, pushes: 0, files: 1 });
  });
});
