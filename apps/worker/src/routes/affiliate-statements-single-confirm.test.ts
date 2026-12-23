import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LineClient } from '@line-crm/line-sdk';
import { ensureConversionRewardSnapshot } from '@line-crm/db';
import { asD1 } from '@line-crm/db/test/d1-test-helper.js';
import type { Env } from '../worker-env.js';
import { affiliatePayouts } from './affiliate-payouts.js';
import { affiliates } from './affiliates.js';

/* 1件ずつの確定から明細・知らせまでを、本物の口と本物の表で通す。偽物は LINE への送信とファイル置き場だけ。 */
const TENANT = '00000000-0000-4000-8000-000000000001';
const BOOTSTRAP = readFileSync(join(import.meta.dirname, '../../../../packages/db/bootstrap.sql'), 'utf8');

describe('1件ずつ確定した支払いの明細', () => {
  const originalPush = LineClient.prototype.pushMessage;
  let sqlite: Database.Database;
  let db: D1Database;
  let pushes: Array<{ to: string; text: string; retryKey?: string }>;
  let pushFailure: null | (() => Error);
  let files: Map<string, Uint8Array>;

  beforeEach(async () => {
    sqlite = new Database(':memory:');
    sqlite.exec(BOOTSTRAP);
    sqlite.exec(`
      INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id, is_active)
      VALUES ('account-1', 'channel-1', '本店', 'token-1', 'secret', '${TENANT}', 1),
             ('account-2', 'channel-2', '別の店', 'token-2', 'secret', '${TENANT}', 1);
      INSERT INTO friends (id, line_user_id, display_name, line_account_id)
      VALUES ('friend-1', 'U_ONE', '田中', 'account-1'), ('friend-buyer', 'U_BUYER', '購入者', 'account-1');
      INSERT INTO affiliates (id, name, code, commission_rate, friend_id, tenant_id, line_account_id, hold_days, is_active)
      VALUES ('affiliate-1', '田中', 'tanaka', 0, 'friend-1', '${TENANT}', 'account-1', 0, 1),
             ('affiliate-2', '鈴木', 'suzuki', 0, NULL, '${TENANT}', 'account-1', 0, 1);
      INSERT INTO conversion_points (id, name, event_type, value, line_account_id) VALUES ('point-1', '購入', 'purchase', 10000, 'account-1');
      INSERT INTO mileage_programs (id, code, name, created_at, updated_at) VALUES ('default', 'default', 'マイル', '2026-08-01', '2026-08-01');
      INSERT INTO affiliate_offers (id, name, reward_amount, line_account_id, created_at) VALUES ('offer-1', '定期便', 5000, 'account-1', '2026-08-01');
      INSERT INTO affiliate_links (id, affiliate_id, ref_code, line_account_id, offer_id, created_at)
      VALUES ('link-1', 'affiliate-1', 'ref-1', 'account-1', 'offer-1', '2026-08-01'),
             ('link-2', 'affiliate-2', 'ref-2', 'account-1', 'offer-1', '2026-08-01');
      INSERT INTO conversion_events (id, conversion_point_id, friend_id, affiliate_id, attributed_ref_code, approval_status, approved_at, value_snapshot)
      VALUES ('cv-1', 'point-1', 'friend-buyer', 'affiliate-1', 'ref-1', 'approved', '2026-08-10T00:00:00.000Z', 10000),
             ('cv-2', 'point-1', 'friend-buyer', 'affiliate-2', 'ref-2', 'approved', '2026-08-10T00:00:00.000Z', 10000);
    `);
    db = asD1(sqlite);
    await ensureConversionRewardSnapshot(db, 'cv-1', '2026-08-10T00:00:00.000Z');
    await ensureConversionRewardSnapshot(db, 'cv-2', '2026-08-10T00:00:00.000Z');
    pushes = [];
    pushFailure = null;
    files = new Map();
    LineClient.prototype.pushMessage = async function (to: string, messages: unknown[], retryKey?: string): Promise<unknown> {
      if (pushFailure) throw pushFailure();
      pushes.push({ to, text: (messages[0] as { text: string }).text, retryKey });
      return {};
    } as typeof originalPush;
  });
  afterEach(() => {
    LineClient.prototype.pushMessage = originalPush;
    sqlite.close();
  });

  type Who = { role?: 'owner' | 'admin' | 'staff'; hqRole?: 'operator'; permissionKeys?: string[]; tenantId?: string };
  async function call(path: string, init: { method?: string; body?: unknown; key?: string; who?: Who } = {}) {
    const app = new Hono<Env>();
    app.use('*', async (c, next) => {
      c.set('staff', { id: 'staff-1', name: '担当', role: 'owner', readOnly: false, tenantId: TENANT, permissionKeys: [], ...init.who });
      await next();
    });
    app.route('/', affiliates);
    app.route('/', affiliatePayouts);
    const response = await app.fetch(new Request(`https://worker.example.com${path}`, {
      method: init.method ?? 'GET',
      headers: { 'content-type': 'application/json', ...(init.key ? { 'Idempotency-Key': init.key } : {}) },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    }), {
      DB: db, LINE_CHANNEL_ACCESS_TOKEN: 'fallback', WORKER_PUBLIC_URL: 'https://worker.example.com', API_KEY: 'k',
      IMAGES: {
        put: async (key: string, body: Uint8Array) => { files.set(key, body); },
        head: async (key: string) => (files.has(key) ? { key } : null),
        get: async (key: string) => (files.has(key) ? { body: files.get(key) } : null),
        delete: async (key: string) => { files.delete(key); },
      },
    } as unknown as Env['Bindings']);
    return { status: response.status, body: await response.json() as Record<string, any> };
  }
  const confirm = (affiliateId = 'affiliate-1', key = `confirm-key-${affiliateId}`) => call(`/api/affiliate-payments/${affiliateId}/confirm`, {
    method: 'POST', body: { lineAccountId: 'account-1', expectedAmount: 5000, idempotencyKey: key },
  });
  const issue = (settlementId: string, over: { affiliateId?: string; lineAccountId?: string; key?: string; who?: Who } = {}) => call('/api/affiliate-statements', {
    method: 'POST', key: over.key ?? 'statement-key-1', who: over.who,
    body: { lineAccountId: over.lineAccountId ?? 'account-1', settlementId, affiliateId: over.affiliateId ?? 'affiliate-1', expectedVersion: 1 },
  });
  const records = (query = '', affiliateId = 'affiliate-1', who?: Who) => call(`/api/affiliate-payments/${affiliateId}/settlements?lineAccountId=account-1${query}`, { who });
  const count = (table: string) => (sqlite.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c;

  it('確定 → 明細 → 知らせが1回ずつ通り、押し直しても明細も知らせも増えない', async () => {
    const confirmed = await confirm();
    expect(confirmed.status).toBe(201);
    const settlementId = confirmed.body.data.settlementId as string;
    expect(sqlite.prepare('SELECT state FROM affiliate_settlements').get()).toEqual({ state: 'partial' });

    const before = await records();
    expect(before.body.data.items).toMatchObject([{ settlementId, kind: 'single', amount: 5000, conversionCount: 1, version: 1, statement: null, statementIssuable: true }]);
    expect(before.body.data.items[0]).not.toHaveProperty('notificationStatus');

    const issued = await issue(settlementId);
    expect(issued.status).toBe(201);
    expect(issued.body).toMatchObject({ created: true, notificationStatus: 'sent', data: { totalAmount: 5000, affiliateId: 'affiliate-1', settlementId } });
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toMatchObject({ to: 'U_ONE', text: expect.stringContaining('支払明細を発行しました。確定額: ¥5,000') });

    expect((await issue(settlementId)).body).toMatchObject({ created: false, alreadyIssued: true, notificationStatus: 'sent' });
    expect((await issue(settlementId, { key: 'statement-key-2' })).body).toMatchObject({ created: false, alreadyIssued: true });
    expect([count('affiliate_statements'), pushes.length, files.size]).toEqual([1, 1, 1]);
    expect((await records()).body.data.items[0]).toMatchObject({ statement: { id: issued.body.data.id }, notificationStatus: 'sent', notificationRetryable: false });
  });

  it('別の画面から同時に押しても、明細1枚・知らせ1通に収まる', async () => {
    const { body } = await confirm();
    const results = await Promise.all(['tab-a-key-1', 'tab-b-key-1'].map((key) => issue(body.data.settlementId, { key })));
    expect(results.map((result) => result.status).sort()).toEqual([200, 201]);
    expect([count('affiliate_statements'), pushes.length]).toEqual([1, 1]);
  });

  it('確定の返事が途切れても、確定の鍵からその記録を見つけて明細を出せる', async () => {
    await confirm();
    const found = (await records('&settlementKey=confirm-key-affiliate-1')).body.data.items;
    expect(found).toHaveLength(1);
    expect(found[0].matchesKey).toBe(true);
    expect((await records('&settlementKey=another-key-0001')).body.data.items[0].matchesKey).toBe(false);
    expect((await records()).body.data.items[0].matchesKey).toBe(false);
    expect((await records('&settlementKey=short')).status).toBe(400);
    expect((await issue(found[0].settlementId)).status).toBe(201);
  });

  it('知らせだけ送れなかった時は、明細を増やさず知らせだけを1回送り直せる', async () => {
    const { body } = await confirm();
    pushFailure = () => Object.assign(new Error('LINE API error: 429'), { status: 429 });
    const first = await issue(body.data.settlementId);
    expect(first.body).toMatchObject({ created: true, notificationStatus: 'failed', notificationRetryable: true });
    expect((await records()).body.data.items[0]).toMatchObject({ notificationStatus: 'failed', notificationRetryable: true });
    pushFailure = null;
    expect((await issue(body.data.settlementId, { key: 'statement-key-2' })).body).toMatchObject({ created: false, notificationStatus: 'sent' });
    await issue(body.data.settlementId, { key: 'statement-key-3' });
    expect([count('affiliate_statements'), pushes.length]).toEqual([1, 1]);
  });

  it('知らせが届いたか分からない時は、送り直さない', async () => {
    const { body } = await confirm();
    pushFailure = () => new TypeError('network lost');
    expect((await issue(body.data.settlementId)).body).toMatchObject({ created: true, notificationStatus: 'unknown' });
    pushFailure = null;
    await issue(body.data.settlementId, { key: 'statement-key-2' });
    expect(pushes).toHaveLength(0);
    expect((await records()).body.data.items[0]).toMatchObject({ notificationStatus: 'unknown', notificationRetryable: false });
  });

  it('LINEにつながっていない人は、明細だけ作り、知らせていないと返す', async () => {
    const { body } = await confirm('affiliate-2');
    expect((await issue(body.data.settlementId, { affiliateId: 'affiliate-2' })).body).toMatchObject({ created: true, notificationStatus: 'skipped' });
    expect((await records('', 'affiliate-2')).body.data.items[0]).toMatchObject({ notificationStatus: 'skipped', notificationRetryable: false });
  });

  it('別の人・別の店・別の組織からは、明細を作れず記録も読めない', async () => {
    const { body } = await confirm();
    const id = body.data.settlementId as string;
    expect((await issue(id, { affiliateId: 'affiliate-2' })).status).toBe(404);
    expect((await issue(id, { lineAccountId: 'account-2' })).status).toBe(404);
    expect((await issue(id, { who: { tenantId: 'tenant-other' } })).status).toBe(404);
    expect((await records('', 'affiliate-2')).body.data.items).toEqual([]);
    expect((await call('/api/affiliate-payments/affiliate-1/settlements?lineAccountId=account-2')).status).toBe(404);
    expect((await records('', 'affiliate-1', { tenantId: 'tenant-other' })).status).toBe(404);
    expect([count('affiliate_statements'), pushes.length]).toEqual([0, 0]);
  });

  it('1件ずつの確定に別の人の行が混ざっていたら、明細を作らない', async () => {
    const { body } = await confirm();
    const other = await confirm('affiliate-2');
    sqlite.prepare('UPDATE affiliate_settlement_lines SET settlement_id = ? WHERE settlement_id = ?').run(body.data.settlementId, other.body.data.settlementId);
    expect((await issue(body.data.settlementId)).status).toBe(404);
    expect((await issue(body.data.settlementId, { affiliateId: 'affiliate-2' })).status).toBe(404);
  });

  it.each(['preview', 'failed'])('確定していない記録（%s）には明細を作らない', async (state) => {
    const { body } = await confirm();
    sqlite.prepare('UPDATE affiliate_settlements SET state = ?').run(state);
    expect((await issue(body.data.settlementId)).status).toBe(404);
    expect((await records()).body.data.items).toEqual([]);
  });

  it('明細を出せるのはオーナーと管理者だけ', async () => {
    const { body } = await confirm();
    const keys = ['affiliate.settlement.close', 'affiliate.report.view'];
    expect((await issue(body.data.settlementId, { who: { role: 'staff', permissionKeys: keys } })).status).toBe(403);
    expect((await issue(body.data.settlementId, { who: { role: 'staff', hqRole: 'operator', permissionKeys: keys } })).status).toBe(403);
    expect((await records('', 'affiliate-1', { role: 'staff', permissionKeys: keys })).status).toBe(403);
    expect(pushes).toHaveLength(0);
    expect((await issue(body.data.settlementId, { who: { role: 'admin' } })).status).toBe(201);
  });

  it('店の締めも同じ一覧に出て、多い時は50件で切れたと伝える', async () => {
    const insert = sqlite.transaction(() => {
      for (let i = 0; i < 51; i += 1) {
        const day = `2026-07-01T00:00:${String(i).padStart(2, '0')}.000Z`;
        sqlite.prepare(`INSERT INTO conversion_events (id, conversion_point_id, friend_id, affiliate_id, approval_status) VALUES (?, 'point-1', 'friend-buyer', 'affiliate-1', 'pending')`).run(`old-${i}`);
        sqlite.prepare(`INSERT INTO affiliate_settlements (id, organization_id, line_account_id, period_from, period_to, total_amount_minor, state, closed_by, idempotency_key, closed_at) VALUES (?, ?, 'account-1', ?, ?, 10, 'closed', 's', ?, ?)`).run(`set-${i}`, TENANT, day, day, `old-key-${i}`, day);
        sqlite.prepare(`INSERT INTO affiliate_reward_entries (id, organization_id, line_account_id, affiliate_id, conversion_event_id, entry_type, amount_minor, status, idempotency_key) VALUES (?, ?, 'account-1', 'affiliate-1', ?, 'credit', 10, 'settled', ?)`).run(`entry-${i}`, TENANT, `old-${i}`, `entry-key-${i}`);
        sqlite.prepare(`INSERT INTO affiliate_settlement_lines (id, settlement_id, affiliate_id, entry_id, amount_minor) VALUES (?, ?, 'affiliate-1', ?, 10)`).run(`line-${i}`, `set-${i}`, `entry-${i}`);
      }
    });
    insert();
    const { data } = (await records()).body;
    expect(data.truncated).toBe(true);
    expect(data.items).toHaveLength(50);
    expect(data.items[0]).toMatchObject({ settlementId: 'set-50', kind: 'period', statementIssuable: true });
  });
});
