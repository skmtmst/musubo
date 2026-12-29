import type Database from 'better-sqlite3';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LineClient } from '@line-crm/line-sdk';
import { extendAffiliateStatement, getAffiliateStatementDownload, getClosedAccountSettlement } from '@line-crm/db';
import type { Env } from '../worker-env.js';
import { deliverAffiliateStatementNotice } from '../services/affiliate-notifier.js';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { affiliatePayouts } from './affiliate-payouts.js';
import { affiliates } from './affiliates.js';

/* 期限が切れた明細を延ばす口を、本物の口と本物の表で動かす。偽物は LINE への送信とファイル置き場だけ。 */
const TENANT = '00000000-0000-4000-8000-000000000001';
const PERIOD = { periodFrom: '2026-10-01T00:00:00.000Z', periodTo: '2026-10-31T00:00:00.000Z' };
const ISSUED = '2026-10-31T03:00:00.000Z';
const EXPIRED = '2026-11-30T03:00:00.000Z';
const NOW = '2026-12-24T03:00:00.000Z';
/** 12/24 12:00（日本時間）に延ばした時の新しい期限。30日後の 1/23 の日本時間の終わり。 */
const UNTIL = '2027-01-23T14:59:59.999Z';

describe('期限が切れた明細を30日延ばす', () => {
  const originalPush = LineClient.prototype.pushMessage;
  let sqlite: Database.Database;
  let db: D1Database;
  let pushes: Array<{ text: string; key: string }>;
  let files: Map<string, Uint8Array>;
  let onPush: () => Promise<void>;
  let id: string;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(ISSUED) });
    ({ raw: sqlite, db } = createTestD1({ foreignKeys: true }));
    sqlite.exec(`
      INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id, is_active)
      VALUES ('account-1', 'channel-1', '本店', 'token-1', 'secret', '${TENANT}', 1), ('account-2', 'channel-2', '別の店', 'token-2', 'secret', '${TENANT}', 1);
      UPDATE line_accounts SET liff_id = '1234567890-abcdefgh', login_channel_id = '1234567890' WHERE id = 'account-1';
      INSERT INTO friends (id, line_user_id, display_name, line_account_id) VALUES ('friend-1', 'U_ONE', '田中', 'account-1');
      INSERT INTO affiliates (id, name, code, commission_rate, friend_id, tenant_id, line_account_id, hold_days, is_active)
      VALUES ('affiliate-1', '田中', 'tanaka', 0, 'friend-1', '${TENANT}', 'account-1', 0, 1);
      INSERT INTO affiliate_settlements (id, organization_id, line_account_id, period_from, period_to, total_amount_minor, state, closed_by, idempotency_key, closed_at)
      VALUES ('stl-1', '${TENANT}', 'account-1', '${PERIOD.periodFrom}', '${PERIOD.periodTo}', 30000, 'closed', 'staff-1', 'close-key-1', '2026-10-31T00:00:00.000Z');
      INSERT INTO affiliate_settlement_lines (id, settlement_id, affiliate_id, entry_id_history, amount_minor, status)
      VALUES ('line-1', 'stl-1', 'affiliate-1', 'e-1', 30000, 'included');
    `);
    pushes = [];
    files = new Map();
    onPush = async () => {};
    LineClient.prototype.pushMessage = async function (_to: string, messages: Array<{ text: string }>, key: string): Promise<unknown> {
      await onPush();
      pushes.push({ text: messages[0]!.text, key });
      return {};
    } as typeof originalPush;
    const issued = await call('/api/affiliate-statements', {
      method: 'POST', key: 'issue-key-1', body: { lineAccountId: 'account-1', settlementId: 'stl-1', affiliateId: 'affiliate-1', expectedVersion: 1 },
    });
    id = issued.body.data.id;
    vi.setSystemTime(new Date(NOW));
  });
  afterEach(() => {
    LineClient.prototype.pushMessage = originalPush;
    vi.useRealTimers();
    sqlite.close();
  });

  const env = (database = db) => ({
    DB: database, LINE_CHANNEL_ACCESS_TOKEN: 'fallback', WORKER_PUBLIC_URL: 'https://worker.example.com', API_KEY: 'k',
    IMAGES: {
      put: async (key: string, body: Uint8Array) => { files.set(key, body); },
      head: async (key: string) => (files.has(key) ? { key } : null),
      delete: async (key: string) => { files.delete(key); },
    },
  } as unknown as Env['Bindings']);
  type Who = { role?: 'owner' | 'staff'; tenantId?: string; stores?: string[] };
  async function call(path: string, init: Who & { method?: string; body?: unknown; key?: string; db?: D1Database } = {}) {
    const app = new Hono<Env>();
    app.use('*', async (c, next) => {
      c.set('staff', { id: 'staff-1', name: '担当', role: init.role ?? 'owner', readOnly: false, tenantId: init.tenantId ?? TENANT, permissionKeys: [], ...(init.stores ? { featureEnabledLineAccountIds: init.stores } : {}) });
      await next();
    });
    app.onError((error, c) => c.json({ crashed: String(error) }, 500));
    app.route('/', affiliates);
    app.route('/', affiliatePayouts);
    const response = await app.fetch(new Request(`https://worker.example.com${path}`, {
      method: init.method ?? 'GET',
      headers: { 'content-type': 'application/json', ...(init.key ? { 'Idempotency-Key': init.key } : {}) },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    }), env(init.db));
    return { status: response.status, body: await response.json() as Record<string, any> };
  }
  const extend = (over: Record<string, unknown> = {}, who: Who & { db?: D1Database } = {}) => call(`/api/affiliate-statements/${id}/extend`, {
    method: 'POST', body: { lineAccountId: 'account-1', settlementId: 'stl-1', affiliateId: 'affiliate-1', expectedExpiresAt: EXPIRED, ...over }, ...who,
  });
  const resend = () => call(`/api/affiliate-statements/${id}/resend-notice`, {
    method: 'POST', body: { lineAccountId: 'account-1', settlementId: 'stl-1', affiliateId: 'affiliate-1' },
  });
  const record = async () => (await call('/api/affiliate-payments/affiliate-1/settlements?lineAccountId=account-1')).body.data.items[0];
  const statement = () => sqlite.prepare('SELECT * FROM affiliate_statements').all() as Array<Record<string, unknown>>;
  const expiry = () => statement()[0]!.expires_at;
  const logs = (result = 'success') => sqlite.prepare(`SELECT actor_principal_id, actor_role, line_account_id, target_id, result, before_json, after_json
    FROM audit_events WHERE action = 'affiliate.statement.extend' AND result = ?`).all(result) as Array<Record<string, unknown>>;
  const temporary = () => Object.assign(new Error('LINE API error: 503'), { status: 503 });
  const opens = async () => (await getAffiliateStatementDownload(db, { tenantId: TENANT, lineAccountId: 'account-1', affiliateId: 'affiliate-1', statementId: id }))?.statement.id === id;

  it('期限だけが30日後の日本時間のその日の終わりになり、番号・金額・ファイルは変わらず、前のリンクも開け、1回だけ知らせる', async () => {
    expect(await record()).toMatchObject({ statementExpired: true, notificationStatus: 'sent' });
    expect(await opens()).toBe(false);
    const [before] = statement();
    const beforeFiles = [...files];
    const done = await extend();

    expect([done.status, done.body]).toEqual([200, expect.objectContaining({ success: true, data: { statementId: id, expiresAt: UNTIL }, notificationStatus: 'sent' })]);
    expect(statement()).toEqual([{ ...before, expires_at: UNTIL }]);
    expect([...files]).toEqual(beforeFiles);
    expect(await opens()).toBe(true);
    expect(pushes).toHaveLength(2);
    expect(pushes[1]!.text).toMatch(/^前にお知らせした支払明細を、2027\/1\/23まで開けるようにしました。確定額: ¥30,000。/);
    expect(pushes[1]!.text).toContain(id);
    expect(pushes[1]!.key).not.toBe(pushes[0]!.key);
    expect(logs()).toEqual([expect.objectContaining({
      actor_principal_id: 'staff-1', actor_role: 'owner', line_account_id: 'account-1', target_id: id, result: 'success',
      before_json: JSON.stringify({ expiresAt: EXPIRED }), after_json: JSON.stringify({ expiresAt: UNTIL, extendedAt: NOW }),
    })]);
    const after = await record();
    expect(after).toMatchObject({ statement: { id, expiresAt: UNTIL }, statementExtendedAt: NOW, notificationStatus: 'sent' });
    expect(after).not.toHaveProperty('statementExpired');
  });

  it.each([
    ['同じ年', '2026-12-01T03:00:00.000Z', '2026-12-31T14:59:59.999Z', '12/31'],
    ['日本時間0時の直前に延ばす', '2026-12-01T14:59:59.000Z', '2026-12-31T14:59:59.999Z', '12/31'],
    ['日本時間0時ちょうどに延ばすと、次の日から数える', '2026-12-01T15:00:00.000Z', '2027-01-01T14:59:59.999Z', '2027/1/1'],
    ['大みそかに延ばし、年が明けてから送り直す', '2026-12-31T14:30:00.000Z', '2027-01-30T14:59:59.999Z', '2027/1/30'],
    ['日本時間の元日に延ばす', '2026-12-31T15:00:00.000Z', '2027-01-31T14:59:59.999Z', '1/31'],
    ['月末の31日に延ばす', '2027-01-31T03:00:00.000Z', '2027-03-02T14:59:59.999Z', '3/2'],
  ])('期限は30日後の日本時間のその日の終わりで、知らせの日付は年をまたぐ時だけ年を付け、後で送り直しても同じ文になる（%s）', async (_name, now, expiresAt, until) => {
    vi.setSystemTime(new Date(now));
    onPush = async () => { onPush = async () => {}; throw temporary(); };
    expect((await extend()).body.data.expiresAt).toBe(expiresAt);
    expect(expiry()).toBe(expiresAt);
    vi.setSystemTime(new Date(Date.parse(now) + 60 * 60_000));
    expect((await resend()).status).toBe(200);
    expect(pushes.slice(1).map((item) => item.text.split('\n')[0])).toEqual([`前にお知らせした支払明細を、${until}まで開けるようにしました。確定額: ¥30,000。LINEで本人確認して確認できます。`]);
  });

  it('確定額は前の知らせと同じ値で、お金の記録は1行も動かない', async () => {
    const money = () => ['affiliate_settlements', 'affiliate_settlement_lines', 'affiliate_reward_entries', 'affiliate_reward_calculations', 'affiliate_payout_batches', 'affiliate_payout_batch_lines', 'affiliate_payout_results', 'mileage_ledger', 'mileage_wallets']
      .map((table) => [table, sqlite.prepare(`SELECT * FROM ${table}`).all()]);
    const before = money();
    const yen = (text: string) => /確定額: (¥[\d,]+)/.exec(text)![1];
    sqlite.exec("UPDATE affiliates SET commission_rate = 99, hold_days = 9 WHERE id = 'affiliate-1'");
    await extend();
    expect(pushes.map((item) => yen(item.text))).toEqual(['¥30,000', '¥30,000']);
    expect(money()).toEqual(before);
  });

  it('2人が同時に押しても、延びるのも記録も知らせも1回だけで、もう1人には変わったと伝える', async () => {
    const results = await Promise.all([extend(), extend(), extend()]);
    expect(results.map((item) => item.body.code ?? item.status).sort()).toEqual([200, 'STATEMENT_EXPIRY_CHANGED', 'STATEMENT_EXPIRY_CHANGED']);
    expect([expiry(), logs().length, pushes.length]).toEqual([UNTIL, 1, 2]);
    expect((await extend()).body.code).toBe('STATEMENT_EXPIRY_CHANGED');
    expect((await extend({ expectedExpiresAt: UNTIL })).body.code).toBe('STATEMENT_NOT_EXPIRED');
    expect([logs().length, pushes.length]).toEqual([1, 2]);
  });

  describe('同じ日に2人が延ばし、負けた人が勝った人の書いた後に知らせを選ぶ', () => {
    /** 勝った人（A）が書き終えた後に、負けた人（B）が前の知らせを選び、まとめて書く順にする。 */
    function race(options: { holdWinnerUntilLoserDone: boolean }) {
      let winnerWrote!: () => void;
      const wrote = new Promise<void>((resolve) => { winnerWrote = resolve; });
      let loserDone!: () => void;
      const done = new Promise<void>((resolve) => { loserDone = resolve; });
      let winner: Promise<Awaited<ReturnType<typeof extend>>> | null = null;
      const winnerDb = new Proxy(db, {
        get(target, name) {
          const value = Reflect.get(target, name);
          if (name !== 'batch') return typeof value === 'function' ? value.bind(target) : value;
          return async (statements: D1PreparedStatement[]) => {
            const results = await target.batch(statements);
            winnerWrote();
            if (options.holdWinnerUntilLoserDone) await done;
            return results;
          };
        },
      });
      let started = false;
      const loserDb = new Proxy(db, {
        get(target, name) {
          const value = Reflect.get(target, name);
          if (name !== 'prepare') return typeof value === 'function' ? value.bind(target) : value;
          return (text: string) => {
            const prepared = target.prepare(text);
            const picksNotice = text.includes('SELECT expires_at FROM affiliate_statements WHERE id = ?') || text.includes('SELECT 1 AS found FROM outbound_send_requests WHERE idempotency_key = ?');
            if (started || !picksNotice) return prepared;
            started = true;
            return { bind: (...values: unknown[]) => ({ first: async () => {
              winner = extend({}, { db: winnerDb });
              if (options.holdWinnerUntilLoserDone) await wrote; else await winner;
              return prepared.bind(...values).first();
            } }) };
          };
        },
      });
      const loser = extend({}, { db: loserDb }).finally(loserDone);
      return { loser, winner: async () => { await loser; return winner!; } };
    }

    it('勝った人がまだ送っていなくても、負けた人は勝った人の知らせを閉じない（勝った人が送る）', async () => {
      const { loser, winner } = race({ holdWinnerUntilLoserDone: true });
      expect((await loser).body.code).toBe('STATEMENT_EXPIRY_CHANGED');
      const won = await winner();
      expect([won.status, won.body.notificationStatus]).toEqual([200, 'sent']);
      expect([expiry(), logs().length]).toEqual([UNTIL, 1]);
      expect(pushes.map((item) => item.text.split('\n')[0])).toEqual([expect.any(String), expect.stringContaining('2027/1/23まで')]);
    });

    it('負けた人が先に知らせを選び、勝った人が書いて送る前に負けた人が書いても、勝った人の知らせは閉じない', async () => {
      let reachedPush!: () => void;
      const pushing = new Promise<void>((resolve) => { reachedPush = resolve; });
      let releasePush!: () => void;
      const released = new Promise<void>((resolve) => { releasePush = resolve; });
      onPush = async () => { onPush = async () => {}; reachedPush(); await released; };
      let winner: ReturnType<typeof extend> | null = null;
      const loserDb = new Proxy(db, {
        get(target, name) {
          const value = Reflect.get(target, name);
          if (name !== 'batch') return typeof value === 'function' ? value.bind(target) : value;
          return async (statements: D1PreparedStatement[]) => {
            winner = extend();
            await pushing;
            return target.batch(statements);
          };
        },
      });
      const lost = await extend({}, { db: loserDb });
      expect(lost.body.code).toBe('STATEMENT_EXPIRY_CHANGED');
      releasePush();
      const won = await winner!;
      expect([won.status, won.body.notificationStatus]).toEqual([200, 'sent']);
      expect([expiry(), logs().length]).toEqual([UNTIL, 1]);
      expect(pushes.map((item) => item.text.split('\n')[0])).toEqual([expect.any(String), expect.stringContaining('2027/1/23まで')]);
    });

    it('同じ人が古い画面のままもう一度押しても、送れなかった知らせは閉じず、知らせだけ送り直せる', async () => {
      onPush = async () => { onPush = async () => {}; throw temporary(); };
      expect((await extend()).body).toMatchObject({ notificationStatus: 'failed', notificationRetryable: true });
      expect((await extend()).body.code).toBe('STATEMENT_EXPIRY_CHANGED');
      expect(await record()).toMatchObject({ notificationStatus: 'failed', notificationRetryable: true });
      expect((await resend()).status).toBe(200);
      expect([logs().length, pushes.length]).toEqual([1, 2]);
    });

    it('期限を書けなかった延長は、勝った人と同じ期限の知らせを前の知らせとして渡されても閉じない', async () => {
      onPush = async () => { onPush = async () => {}; throw temporary(); };
      expect((await extend()).body).toMatchObject({ notificationStatus: 'failed', notificationRetryable: true });
      const won = sqlite.prepare(`SELECT idempotency_key AS key, resource_id AS resourceId, payload_hash AS payloadHash
        FROM outbound_send_requests WHERE status = 'failed' AND retryable = 1`).get() as { key: string; resourceId: string; payloadHash: string };
      expect(await extendAffiliateStatement(db, {
        tenantId: TENANT, lineAccountId: 'account-1', statementId: id, expectedExpiresAt: EXPIRED, expiresAt: UNTIL, now: NOW,
        actorId: 'staff-2', actorRole: 'owner', notice: won, previousNotice: won,
      })).toBe(false);
      expect(sqlite.prepare('SELECT retryable FROM outbound_send_requests WHERE idempotency_key = ?').get(won.key)).toEqual({ retryable: 1 });
      expect((await resend()).status).toBe(200);
      expect([logs().length, pushes.length]).toEqual([1, 2]);
    });

    it('勝った人の知らせが一時的に送れなかった後でも、負けた人は閉じず、知らせだけ送り直せる', async () => {
      onPush = async () => { onPush = async () => {}; throw temporary(); };
      const { loser, winner } = race({ holdWinnerUntilLoserDone: false });
      expect((await loser).body.code).toBe('STATEMENT_EXPIRY_CHANGED');
      expect((await winner()).body).toMatchObject({ notificationStatus: 'failed', notificationRetryable: true });
      expect(await record()).toMatchObject({ notificationStatus: 'failed', notificationRetryable: true });
      expect((await resend()).status).toBe(200);
      expect(pushes.map((item) => item.text.split('\n')[0])).toEqual([expect.any(String), expect.stringContaining('2027/1/23まで')]);
    });
  });

  it.each([
    ['操作の記録', "CREATE TRIGGER stop_log BEFORE INSERT ON audit_events WHEN NEW.action = 'affiliate.statement.extend' BEGIN SELECT RAISE(ABORT, 'log down'); END"],
    ['知らせの用意', "CREATE TRIGGER stop_notice BEFORE INSERT ON outbound_send_requests BEGIN SELECT RAISE(ABORT, 'notice down'); END"],
  ])('%sを書けなければ、期限も延びず、知らせない', async (_name, sql) => {
    sqlite.exec(sql);
    expect((await extend()).status).toBe(500);
    expect([expiry(), logs().length, pushes.length]).toEqual([EXPIRED, 0, 1]);
  });

  it('知らせだけ送れなかった時は、期限は延びたまま、知らせだけを1回送り直せる', async () => {
    onPush = async () => { onPush = async () => {}; throw temporary(); };
    expect((await extend()).body).toMatchObject({ success: true, notificationStatus: 'failed', notificationRetryable: true });
    expect([expiry(), pushes.length]).toEqual([UNTIL, 1]);
    expect(await record()).toMatchObject({ statementExtendedAt: NOW, notificationStatus: 'failed', notificationRetryable: true });
    expect((await getClosedAccountSettlement(db, { tenantId: TENANT, lineAccountId: 'account-1', ...PERIOD }))!.affiliates[0])
      .toMatchObject({ statementNotificationStatus: 'failed', statementNotificationRetryable: true });

    const again = await Promise.all([resend(), resend()]);
    expect(again.map((item) => item.status)).toEqual([200, 200]);
    expect(pushes).toHaveLength(2);
    expect(pushes[1]!.text).toContain('2027/1/23まで');
    await resend();
    expect([pushes.length, logs().length]).toEqual([2, 1]);
  });

  describe('発行の時の知らせが送れていない明細', () => {
    beforeEach(() => {
      pushes.length = 0;
      sqlite.exec("UPDATE outbound_send_requests SET status = 'failed', failure_code = 'LINE_RATE_LIMITED', retryable = 1, response_id = NULL, completed_at = NULL");
    });
    const deliver = () => deliverAffiliateStatementNotice({
      db, env: env(), lineAccountId: 'account-1', affiliateId: 'affiliate-1', statementId: id, text: (until) => `知らせ ${until}`, mode: 'retry_failed_only',
    });

    it('延ばすのと送り直しが重なっても、知らせは1通だけ', async () => {
      await Promise.all([extend(), deliver(), resend(), deliver()]);
      await deliver();
      expect([expiry(), pushes.length]).toEqual([UNTIL, 1]);
    });

    it.each([['記録がある', ''], ['記録が消えている', 'DELETE FROM outbound_send_requests']])('前の知らせを選んだ後に期限が延びても、前の知らせは送らない（%s）', async (_name, sql) => {
      sqlite.exec(sql);
      let held = true;
      const slow = new Proxy(db, {
        get(target, name) {
          const value = Reflect.get(target, name);
          if (name !== 'prepare') return typeof value === 'function' ? value.bind(target) : value;
          return (text: string) => {
            const prepared = target.prepare(text);
            if (!held || !text.includes('SELECT status, failure_code, retryable, next_retry_at')) return prepared;
            held = false;
            return { bind: (...values: unknown[]) => ({ first: async () => {
              const row = await prepared.bind(...values).first();
              expect((await extend()).status).toBe(200);
              return row;
            } }) };
          };
        },
      });
      await deliverAffiliateStatementNotice({
        db: slow, env: env(), lineAccountId: 'account-1', affiliateId: 'affiliate-1', statementId: id, text: () => '前の知らせ', mode: 'initial',
      });
      expect(pushes.map((item) => item.text)).toEqual([expect.stringContaining('2027/1/23まで')]);
      expect(sqlite.prepare("SELECT retryable, next_retry_at FROM outbound_send_requests WHERE failure_code = 'STATEMENT_NOTICE_REPLACED'").all()).toEqual([{ retryable: 0, next_retry_at: null }]);
    });
  });

  it.each([
    ['送り終わった', "status = 'succeeded', failure_code = NULL, response_id = 'r', completed_at = '2026-12-24T03:00:00.000Z'", 'sent'],
    ['届いたか分からない', "status = 'unknown', failure_code = 'LINE_DELIVERY_UNKNOWN', retryable = 0", 'unknown'],
  ] as const)('LINE につながっていない時に、ほかの操作で知らせが%s状態へ変わっていたら、「送っていません」と返さず今の状態を返す', async (_name, after, expected) => {
    pushes.length = 0;
    sqlite.exec("UPDATE outbound_send_requests SET status = 'failed', failure_code = 'STATEMENT_NOTICE_PENDING', retryable = 1, response_id = NULL, completed_at = NULL");
    sqlite.exec("UPDATE affiliates SET friend_id = NULL WHERE id = 'affiliate-1'");
    let held = true;
    const racing = new Proxy(db, {
      get(target, name) {
        const value = Reflect.get(target, name);
        if (name !== 'prepare') return typeof value === 'function' ? value.bind(target) : value;
        return (text: string) => {
          const prepared = target.prepare(text);
          if (!held || !text.includes('SELECT status, failure_code, retryable, next_retry_at')) return prepared;
          held = false;
          // 送る前の記録を読んだ直後に、ほかの操作が送り終えた形にする。
          return { bind: (...values: unknown[]) => ({ first: async () => {
            const row = await prepared.bind(...values).first();
            sqlite.exec(`UPDATE outbound_send_requests SET ${after}, last_failed_at = COALESCE(last_failed_at, '2026-12-24T03:00:00.000Z')`);
            return row;
          } }) };
        };
      },
    });
    const result = await deliverAffiliateStatementNotice({
      db: racing, env: env(), lineAccountId: 'account-1', affiliateId: 'affiliate-1', statementId: id, text: () => '知らせ', mode: 'initial',
    });
    expect(result).toMatchObject({ attempted: false, status: expected });
    expect(pushes).toHaveLength(0);
    expect(sqlite.prepare('SELECT status FROM outbound_send_requests').all()).toEqual([{ status: expected === 'sent' ? 'succeeded' : 'unknown' }]);
  });

  it.each([
    ['店のLINEの設定が無い', "UPDATE line_accounts SET liff_id = NULL WHERE id = 'account-1'", 'STATEMENT_LINK_STORE_UNREADY', 'store_unready'],
    ['LINEにつながっていない', "UPDATE affiliates SET friend_id = NULL", 'STATEMENT_NOT_LINKED', 'not_linked'],
    ['別の店の友だちになった', "UPDATE friends SET line_account_id = 'account-2'", 'STATEMENT_LINK_UNOPENABLE', undefined],
    ['ファイルが無い', '', 'STATEMENT_LINK_UNOPENABLE', undefined],
  ])('%s時は、延ばさず、知らせず、理由を返す', async (name, sql, code, blocked) => {
    if (sql) sqlite.exec(sql); else files.clear();
    expect((await record()).statementExtendBlocked, name).toBe(blocked);
    const refused = await extend();
    expect([refused.status, refused.body.code]).toEqual([409, code]);
    expect(refused.body.error).toContain('期限は延ばしていません');
    expect([expiry(), logs().length, pushes.length]).toEqual([EXPIRED, 0, 1]);
  });

  it.each<[string, Record<string, unknown>, Who, number]>([
    ['スタッフ', {}, { role: 'staff' }, 403],
    ['別の組織', {}, { tenantId: '00000000-0000-4000-8000-000000000002' }, 404],
    ['見られない店', {}, { stores: ['account-2'] }, 404],
    ['別の店の指定', { lineAccountId: 'account-2' }, {}, 404],
    ['別の締めの指定', { settlementId: 'stl-9' }, {}, 404],
    ['別の人の指定', { affiliateId: 'affiliate-9' }, {}, 404],
    ['見た期限が違う', { expectedExpiresAt: '2026-11-29T03:00:00.000Z' }, {}, 409],
    ['期限が無い', { expectedExpiresAt: undefined }, {}, 400],
  ])('%sは断り、何も変えない', async (_name, over, who, status) => {
    expect((await extend(over, who)).status).toBe(status);
    expect([expiry(), logs().length, pushes.length]).toEqual([EXPIRED, 0, 1]);
  });

  it('書く直前に期限が別の値へ変わっていたら、切れたままでも延ばさず、知らせない', async () => {
    const slow = new Proxy(db, {
      get(target, name) {
        const value = Reflect.get(target, name);
        if (name !== 'batch') return typeof value === 'function' ? value.bind(target) : value;
        return (statements: D1PreparedStatement[]) => {
          sqlite.exec("UPDATE affiliate_statements SET expires_at = '2026-12-01T03:00:00.000Z'");
          return target.batch(statements);
        };
      },
    });
    expect((await extend({}, { db: slow })).body.code).toBe('STATEMENT_EXPIRY_CHANGED');
    expect([expiry(), logs().length, pushes.length]).toEqual(['2026-12-01T03:00:00.000Z', 0, 1]);
  });

  it('まだ切れていない明細は延ばさない', async () => {
    vi.setSystemTime(new Date('2026-11-30T02:59:59.000Z'));
    expect((await extend()).body.code).toBe('STATEMENT_NOT_EXPIRED');
    expect([expiry(), pushes.length]).toEqual([EXPIRED, 1]);
  });

  it('延ばした期限の日のうちは夜でも開け、次の日の日本時間0時に切れる', async () => {
    await extend();
    vi.setSystemTime(new Date('2027-01-23T23:59:59.000+09:00'));
    expect(await opens()).toBe(true);
    expect(await record()).not.toHaveProperty('statementExpired');
    vi.setSystemTime(new Date('2027-01-24T00:00:00.000+09:00'));
    expect(await opens()).toBe(false);
    expect(await record()).toMatchObject({ statementExpired: true });
  });

  it('また切れたら、もう一度だけ延ばせて、その時も1回知らせる', async () => {
    await extend();
    vi.setSystemTime(new Date('2027-02-01T03:00:00.000Z'));
    expect(await record()).toMatchObject({ statementExpired: true });
    expect((await extend({ expectedExpiresAt: UNTIL })).body.data.expiresAt).toBe('2027-03-03T14:59:59.999Z');
    expect([logs().length, pushes.length, new Set(pushes.map((item) => item.key)).size]).toEqual([2, 3, 3]);
    expect(await record()).toMatchObject({ statementExtendedAt: '2027-02-01T03:00:00.000Z', notificationStatus: 'sent' });
  });

  it('断った操作は失敗として1件だけ記録に残し、延ばした日としては読まない', async () => {
    await extend({ expectedExpiresAt: '2026-11-29T03:00:00.000Z' });
    await vi.waitFor(() => expect(logs('failed')).toHaveLength(1));
    expect(logs('failed')[0]).toMatchObject({ target_id: id, line_account_id: 'account-1' });
    expect(await record()).not.toHaveProperty('statementExtendedAt');
    await extend();
    expect([logs('failed').length, logs().length]).toEqual([1, 1]);
  });
});
