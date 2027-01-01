/** オートメーションがオフの間の実行を、オンに戻した後に送らないことを、本物の保存の口・きっかけ・定期処理で確かめる。 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import { processDueAutomationRuns } from '../features/automations/automation-engine.js';
import { dispatchAutomationEvent } from '../features/automations/automation-triggers.js';
import { fireEvent } from '../services/event-bus.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { automations } from './automations.js';
import { featureSettings } from './feature-settings.js';

const BUNDLE = 'feature.settings_bundle_v1';
const OFF_DAY = '2026-08-26T00:00:00.000Z', LATER = '2026-09-05T00:00:00.000Z';
let f: SqliteD1;
let send: ReturnType<typeof vi.fn>;

beforeEach(() => {
  f = createTestD1();
  send = vi.fn(async () => ({ output: {} }));
  for (const id of ['a', 'b']) {
    f.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id,is_active) VALUES('${id}','c-${id}','店${id}','','','${DEFAULT_TENANT_ID}',1);
      INSERT INTO friends(id,line_user_id,display_name,line_account_id,metadata) VALUES('f-${id}','U-${id}','友だち','${id}','{}');
      INSERT INTO automation_definitions(id,line_account_id,name,status) VALUES('d-${id}','${id}','予約の案内','active');
      INSERT INTO automation_versions(id,automation_id,version_number,status,trigger_type,trigger_config,condition_config,action_config,published_at)
        VALUES('v-${id}','d-${id}',1,'published','calendar_booked','{}','{}','[{"id":"s","type":"send_message","params":{},"onFailure":"stop"}]','2026-08-01T00:00:00Z');
      UPDATE automation_definitions SET current_published_version_id='v-${id}' WHERE id='d-${id}'`);
    setAutomations(id, false);
  }
});
afterEach(() => f.raw.close());

function setAutomations(accountId: string, on: boolean) {
  f.raw.prepare(`INSERT INTO account_settings(id,line_account_id,key,value) VALUES(?,?,?,?) ON CONFLICT(line_account_id,key) DO UPDATE SET value=excluded.value`)
    .run(`set-${accountId}`, accountId, BUNDLE, JSON.stringify({ version: 1, data: { features: { automations: on }, sidebarOrder: null, sidebarItemOrder: null } }));
}
const isOn = (accountId: string) => JSON.parse((f.raw.prepare('SELECT value FROM account_settings WHERE line_account_id=? AND key=?').get(accountId, BUNDLE) as { value: string }).value).data.features.automations;
const book = (accountId: string, id: string, now: string) => dispatchAutomationEvent(f.db, { lineAccountId: accountId, eventType: 'calendar_booked', sourceEventId: id, friendId: `f-${accountId}`, eventData: {} }, { now, executors: { send_message: send as never } });
const tick = (now: string) => processDueAutomationRuns(f.db, { now, executors: { send_message: send as never } });
const runs = () => Object.fromEntries((f.raw.prepare('SELECT source_event_id id,status FROM automation_runs').all() as Array<{ id: string; status: string }>).map(row => [row.id, row.status]));

function addRun(accountId: string, id: string, status: string, times: { resumeAt?: string; lease?: string } = {}) {
  f.raw.prepare(`INSERT INTO automation_runs(id,line_account_id,automation_id,automation_version_id,friend_id,source_event_id,idempotency_key,status,resume_at,lease_expires_at,created_at,execution_plan_json)
    SELECT ?,?,?,?,?,?,?,?,?,?,?,action_config FROM automation_versions WHERE id=?`)
    .run(id, accountId, `d-${accountId}`, `v-${accountId}`, `f-${accountId}`, id, id, status, times.resumeAt ?? null, times.lease ?? null, OFF_DAY, `v-${accountId}`);
  f.raw.prepare(`INSERT INTO automation_run_steps(id,automation_run_id,step_key,action_type,idempotency_key,status) VALUES(?,?,'s','send_message',?,?)`).run(`st-${id}`, id, `st-${id}`, status);
}

function request(path: string, init?: RequestInit, db: D1Database = f.db) {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => { c.set('staff', { id: 'owner', name: '店長', role: 'owner', readOnly: false, tenantId: DEFAULT_TENANT_ID }); await next(); });
  app.onError((_error, c) => c.json({ success: false }, 500));
  app.route('/', featureSettings); app.route('/', automations);
  return app.request(path, init, { DB: db, DEPLOY_ENV: 'test' } as unknown as Env['Bindings']);
}
const save = (accountId: string, features: Record<string, boolean>, db?: D1Database) => request(`/api/settings/features?account_id=${accountId}`, {
  method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ features, expectedVersion: 1, reason: '試験' }),
}, db);

it('オフの間の予約は送らず見送りで残り、10日後にオンにしても送られない。オンの後の予約は動く', async () => {
  await book('a', 'while-off', OFF_DAY);
  expect(runs()).toEqual({ 'while-off': 'skipped_condition' });
  expect((await save('a', { automations: true })).status).toBe(200);
  await tick(LATER);
  expect(send).not.toHaveBeenCalled();

  await book('a', 'after-on', LATER);
  expect(send).toHaveBeenCalledTimes(1);
  expect(runs()).toEqual({ 'while-off': 'skipped_condition', 'after-on': 'success' });

  const list = await (await request('/api/automation-runs?line_account_id=a&from=2026-08-01&to=2026-09-30')).json() as { data: { items: Array<{ sourceEventId: string; status: string; detail: string }> } };
  expect(list.data.items.find(item => item.sourceEventId === 'while-off')).toMatchObject({ status: 'skipped', detail: 'オートメーションがオフの間だったため、送っていません' });
});

it('前からたまっていた待ち列と待ち途中は、オンにする保存と一緒に閉じる。動いている途中の実行とほかの店には触れない', async () => {
  addRun('a', 'queued', 'queued');
  addRun('a', 'waiting', 'waiting', { resumeAt: '2026-10-01T00:00:00.000Z' });
  addRun('a', 'running', 'running', { lease: '2099-01-01T00:00:00.000Z' });
  addRun('b', 'other', 'queued');
  expect((await save('a', { automations: true })).status).toBe(200);
  expect(isOn('a')).toBe(true);
  expect(runs()).toEqual({ queued: 'skipped_condition', waiting: 'skipped_condition', running: 'running', other: 'queued' });
  expect(f.raw.prepare(`SELECT automation_run_id id,status,error_code FROM automation_run_steps ORDER BY id`).all()).toEqual([
    { id: 'other', status: 'queued', error_code: null }, { id: 'queued', status: 'skipped', error_code: 'feature_disabled' },
    { id: 'running', status: 'running', error_code: null }, { id: 'waiting', status: 'skipped', error_code: 'feature_disabled' },
  ]);
  await tick('2026-10-02T00:00:00.000Z');
  expect(send).not.toHaveBeenCalled();
});

it('オフの間の定期処理は、たまっていた実行を送らず閉じる', async () => {
  addRun('a', 'queued', 'queued');
  await tick(LATER);
  expect(runs()).toEqual({ queued: 'skipped_condition' });
  expect(send).not.toHaveBeenCalled();
});

it('閉じられなければオンにもならない', async () => {
  addRun('a', 'queued', 'queued');
  f.raw.exec(`CREATE TRIGGER fail_close BEFORE UPDATE ON automation_runs BEGIN SELECT RAISE(ABORT,'close failed'); END`);
  expect((await save('a', { automations: true })).status).toBe(500);
  expect(isOn('a')).toBe(false);
  expect(runs()).toEqual({ queued: 'queued' });
  expect(f.raw.prepare('SELECT status,error_code FROM automation_run_steps').all()).toEqual([{ status: 'queued', error_code: null }]);
});

it('ほかの人の保存に負けた時は、何も閉じない', async () => {
  addRun('a', 'queued', 'queued');
  const raced = new Proxy(f.db, {
    get(target, key) {
      if (key === 'batch') return async (statements: D1PreparedStatement[]) => {
        f.raw.prepare(`UPDATE account_settings SET value=json_set(value,'$.version',2) WHERE line_account_id='a'`).run();
        return target.batch(statements);
      };
      const value = Reflect.get(target, key) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  expect((await save('a', { automations: true }, raced)).status).toBe(409);
  expect(runs()).toEqual({ queued: 'queued' });
});

it('もともとオンの店の保存では、待っている実行を閉じない', async () => {
  setAutomations('a', true);
  addRun('a', 'queued', 'queued');
  expect((await save('a', { automations: true, webinars: false })).status).toBe(200);
  expect(runs()).toEqual({ queued: 'queued' });
  await tick(LATER);
  expect(send).toHaveBeenCalledTimes(1);
});

/** 条件に合う SQL を最初に実行する直前で、1回だけ割り込む。 */
function interrupt(match: RegExp, action: () => Promise<void>): D1Database {
  let done = false;
  const wrap = (statement: D1PreparedStatement, hit: boolean): D1PreparedStatement => new Proxy(statement, {
    get(target, key) {
      const value = Reflect.get(target, key) as unknown;
      if (typeof value !== 'function') return value;
      if (key === 'bind') return (...args: unknown[]) => wrap(target.bind(...args), hit);
      return async (...args: unknown[]) => {
        if (hit && !done) { done = true; await action(); }
        return (value as (...input: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  return new Proxy(f.db, {
    get(target, key) {
      if (key === 'prepare') return (sql: string) => wrap(target.prepare(sql), match.test(sql));
      const value = Reflect.get(target, key) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
const turnOn = async () => { expect((await save('a', { automations: true })).status).toBe(200); };
const event = (id: string) => ({ lineAccountId: 'a', eventType: 'calendar_booked', sourceEventId: id, friendId: 'f-a', eventData: {} });
const options = () => ({ now: OFF_DAY, executors: { send_message: send as never } });

it.each([['候補を探す前', /FROM automation_definitions d/], ['実行を作る直前', /INSERT OR IGNORE INTO automation_runs/]])('オフ中に受けた出来事は、%sにオンの保存が終わっても送らない', async (_when, match) => {
  await dispatchAutomationEvent(interrupt(match, turnOn), event('crossed'), options());
  expect(isOn('a')).toBe(true);
  await tick(LATER);
  expect(send).not.toHaveBeenCalled();
  expect(runs()).toEqual({ crossed: 'skipped_condition' });
  expect(f.raw.prepare('SELECT status,error_code FROM automation_run_steps').all()).toEqual([{ status: 'skipped', error_code: 'feature_disabled' }]);

  await dispatchAutomationEvent(f.db, event('after-on'), options());
  await dispatchAutomationEvent(f.db, event('after-on'), options());
  await tick(LATER);
  expect(send).toHaveBeenCalledTimes(1);
});

it('受けた後のほかの処理を待つ間にオンになっても、受けた時点の判定で送らない', async () => {
  await fireEvent(interrupt(/FROM friend_scores|scoring_rules|outgoing_webhooks/, turnOn), 'calendar_booked', { friendId: 'f-a', sourceEventId: 'bus', eventData: {} }, undefined, 'a');
  expect(isOn('a')).toBe(true);
  expect(runs()).toEqual({ bus: 'skipped_condition' });
});

it('オンで受けても、送る前にオフになれば送らない', async () => {
  setAutomations('a', true);
  await dispatchAutomationEvent(interrupt(/INSERT OR IGNORE INTO automation_runs/, async () => setAutomations('a', false)), event('turned-off'), options());
  expect(send).not.toHaveBeenCalled();
  expect(runs()).toEqual({ 'turned-off': 'skipped_condition' });
});

it('受けた時の設定を読めなければ送らない', async () => {
  setAutomations('a', true);
  await dispatchAutomationEvent(interrupt(/FROM account_settings/, async () => { throw new Error('読めない'); }), event('unread'), options());
  await tick(LATER);
  expect(send).not.toHaveBeenCalled();
});
