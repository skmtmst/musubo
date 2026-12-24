import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { publishScenarioVersion, restoreFollowFromContact, updateFriendFollowStatus } from '@line-crm/db';
import { createAutomationActionExecutors } from '../features/automations/automation-action-executors.js';
import { AutomationActionDeferred, AutomationActionError, processAutomationRun, retryAutomationRun, startAutomationRun } from '../features/automations/automation-engine.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';

/*
 * 自動化の処理が、書き込みの境目のどこで止まって動き直しても、止まらなかった時と
 * 同じ人に送り、同じ人には送らないことの総当たり。
 */
vi.mock('./feature-enforcement.js', async (original) => ({ ...await original<typeof import('./feature-enforcement.js')>(), featureJobCanRun: async () => true }));

const START = Date.parse('2026-12-23T05:00:00.000Z');
const at = (minutes: number) => new Date(START + minutes * 60_000).toISOString();
const minutesOf = (value: string) => (Date.parse(value) - START) / 60_000;

type Action = { id: string; type: string; params: Record<string, unknown>; onFailure: 'stop' | 'continue' };
const step = (id: string, type: string, params: Record<string, unknown> = {}): Action => ({ id, type, params, onFailure: 'stop' });
const wait = (id: string, durationMinutes: number) => step(id, 'wait', { durationMinutes });
const SEND = step('send', 'send_message', { content: '案内です' });
const branch = (then: Action[]) => step('branch', 'branch', { condition: { operator: 'AND', rules: [{ type: 'is_following', value: true }] }, then, else: [] });

interface Case {
  name: string;
  actions: Action[];
  /** もとの予定（分）。この前後で復元した時に、送らない・送るが分かれる。 */
  due: number;
  event?: string;
  /** 失敗させる処理が、何回目まで失敗するか。 */
  failures?: number;
  /** 送信そのものが、混み合いで失敗する回数。 */
  sendFailures?: number;
  fail?: () => Error;
  /** 最後まで失敗した後、担当者がこの分にやり直す。 */
  retryAt?: number;
}
const temporary = () => new Error('一時的な失敗');
const CASES: Case[] = [
  { name: 'すぐ送信', actions: [SEND], due: 0 },
  { name: '待つ→送信', actions: [wait('w1', 60), SEND], due: 60 },
  { name: '待つ→待つ→送信', actions: [wait('w1', 60), wait('w2', 5), SEND], due: 65 },
  { name: '待つ→別の処理→待つ→送信', actions: [wait('w1', 60), step('flaky', 'flaky'), wait('w2', 5), SEND], due: 65 },
  { name: '失敗→再試行→待つ→送信', actions: [step('flaky', 'flaky'), wait('w1', 60), SEND], due: 61, failures: 1 },
  { name: '失敗2回→再試行→待つ→送信', actions: [step('flaky', 'flaky'), wait('w1', 60), SEND], due: 66, failures: 2 },
  { name: '待つ→失敗→再試行→待つ→送信', actions: [wait('w1', 60), step('flaky', 'flaky'), wait('w2', 5), SEND], due: 66, failures: 1 },
  { name: '外の受理待ち→待つ→送信', actions: [step('flaky', 'flaky'), wait('w1', 60), SEND], due: 65, failures: 1, fail: () => new AutomationActionDeferred() },
  { name: '待つ→送信が失敗→再試行', actions: [wait('w1', 60), SEND], due: 60, sendFailures: 1 },
  { name: '待つ→シナリオ登録', actions: [wait('w1', 60), step('begin', 'start_scenario', { scenarioId: 'sc' })], due: 60 },
  { name: '待つ→待つ→リマインダ開始', actions: [wait('w1', 60), wait('w2', 5), step('begin', 'start_reminder', { reminderId: 'rem', targetDate: at(5000) })], due: 65 },
  { name: '待つ→分岐→待つ→送信', actions: [wait('w1', 60), branch([wait('w2', 5), SEND])], due: 65 },
  { name: '分岐→失敗→再試行→送信', actions: [branch([step('flaky', 'flaky'), wait('w2', 60), SEND])], due: 61, failures: 1 },
  { name: '予約の確定：待つ→送信', actions: [wait('w1', 60), SEND], due: 60, event: 'restaurant.reservation.created' },
];

let db: SqliteD1;
beforeAll(async () => {
  db = createTestD1();
  db.raw.exec(`INSERT OR IGNORE INTO tenants(id,name) VALUES('default','本部');
    INSERT INTO line_accounts(id,channel_id,name,tenant_id,channel_access_token,channel_secret,is_active) VALUES('a','c','店','default','token','secret',1);
    INSERT INTO scenarios(id,name,trigger_type,is_active,delivery_mode,line_account_id,allow_concurrent) VALUES('sc','案内','manual',1,'relative','a',1);
    INSERT INTO scenario_steps(id,scenario_id,step_order,delay_minutes,message_type,message_content) VALUES('ss','sc',1,0,'text','案内です');
    INSERT INTO reminders(id,name,line_account_id,is_active,trigger_type,delivery_mode,lifecycle_status) VALUES('rem','案内','a',1,'manual','countdown','published');
    INSERT INTO reminder_steps(id,reminder_id,offset_minutes,message_type,message_content) VALUES('rs','rem',0,'text','案内です')`);
  await publishScenarioVersion(db.db, 'sc', { staffId: null, idempotencyKey: 'pub' });
});
afterAll(() => { db.raw.close(); });
afterEach(() => { vi.useRealTimers(); });

class Stopped extends Error {}

/** 書き込みを crashAfter 回終えた所で、その後の DB の操作を全部止める。 */
function stopAfterWrites(crashAfter: number | null): { db: D1Database; writes: () => number; stopped: () => boolean } {
  let writes = 0;
  let stopped = false;
  const guard = () => { if (stopped) throw new Stopped('処理が止まった'); };
  const wrote = () => { writes += 1; if (writes === crashAfter) { stopped = true; throw new Stopped('処理が止まった'); } };
  const wrapStatement = (statement: D1PreparedStatement, write: boolean): D1PreparedStatement => new Proxy(statement, {
    get(target, key) {
      if (key === '__inner') return target;
      const value = Reflect.get(target, key) as unknown;
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        if (key === 'bind') return wrapStatement((value as (...a: unknown[]) => D1PreparedStatement).apply(target, args), write);
        guard();
        const result = (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
        return write ? result.then((done) => { wrote(); return done; }) : result;
      };
    },
  });
  const wrapped = new Proxy(db.db, {
    get(target, key) {
      if (key === 'prepare') return (sql: string) => { guard(); return wrapStatement(target.prepare(sql), /^\s*(INSERT|UPDATE|DELETE|REPLACE)/i.test(sql)); };
      if (key === 'batch') return async (statements: D1PreparedStatement[]) => {
        guard();
        const done = await target.batch(statements.map((item) => (item as unknown as { __inner: D1PreparedStatement }).__inner));
        wrote();
        return done;
      };
      const value = Reflect.get(target, key) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { db: wrapped, writes: () => writes, stopped: () => stopped };
}

async function prepare(input: Case): Promise<string> {
  // 前の回の跡を消す。設定は使い回し、DB を作り直さない。
  db.raw.exec(`PRAGMA foreign_keys=OFF; DELETE FROM automation_run_steps; DELETE FROM automation_runs; DELETE FROM friend_scenarios;
    DELETE FROM friend_reminders; DELETE FROM workflow_steps; DELETE FROM outbound_send_requests; DELETE FROM messages_log; DELETE FROM friends; PRAGMA foreign_keys=ON;
    INSERT INTO friends(id,line_user_id,line_account_id,display_name,is_following) VALUES('f','U-f','a','花子',1)`);
  // 公開した版は消せないので、並びごとに別の自動化を作る。
  const actions = JSON.stringify(input.actions);
  const known = db.raw.prepare('SELECT automation_id id FROM automation_versions WHERE action_config=?').get(actions) as { id: string } | undefined;
  const automationId = known?.id ?? crypto.randomUUID();
  if (!known) {
    db.raw.prepare("INSERT INTO automation_definitions(id,line_account_id,name,status) VALUES(?,'a','案内','active')").run(automationId);
    db.raw.prepare("INSERT INTO automation_versions(id,automation_id,version_number,status,trigger_type,action_config,published_at) VALUES(?,?,1,'published','form_submitted',?,?)")
      .run(`v-${automationId}`, automationId, actions, at(0));
    db.raw.prepare('UPDATE automation_definitions SET current_published_version_id=? WHERE id=?').run(`v-${automationId}`, automationId);
  }
  const started = await startAutomationRun(db.db, {
    lineAccountId: 'a', automationId, friendId: 'f', sourceEventId: 'e', idempotencyKey: 'e',
    inputEvent: { type: input.event ?? 'form_submitted' }, conditionMatched: true, now: at(0),
  });
  return started.runId!;
}

/**
 * 実行を最後まで動かす。Worker は firstAt 分まで動かず（0 の時は、最初の1回だけ動いて100分まで止まる）、
 * その間に、お客さまは10分にブロックし、restoredAt 分の受信でフォロー中へ戻る。
 */
async function drive(input: Case, firstAt: 0 | 100, restoredAt: number, crashAfter: number | null) {
  const runId = await prepare(input);
  const sent = new Set<string>();
  const engine = stopAfterWrites(crashAfter);
  let failures = input.failures ?? 0;
  let sendFailures = input.sendFailures ?? 0;
  const executorsAt = (now: string) => ({
    ...createAutomationActionExecutors({
      now: () => now, resolveLineAccessToken: async () => 'token', emitEvent: async () => {},
      createLineClient: () => ({ pushMessage: async (_to: string, _messages: unknown, key: string) => {
        if (sendFailures > 0) { sendFailures -= 1; throw Object.assign(new Error('LINE API error: 429'), { status: 429 }); }
        sent.add(key);
        return { requestId: 'ok' };
      } }) as never,
    }),
    flaky: async () => { if (failures > 0) { failures -= 1; throw (input.fail ?? temporary)(); } },
  });
  let returned = false;
  let now: number = firstAt;
  for (let turn = 0; turn < 60; turn += 1) {
    if (now > 0 && !returned) {
      now = Math.max(now, 100);
      vi.setSystemTime(START + restoredAt * 60_000);
      await updateFriendFollowStatus(db.db, 'U-f', false, 'a', at(10));
      expect(await restoreFollowFromContact(db.db, { lineUserId: 'U-f', lineAccountId: 'a', occurredAt: at(restoredAt), firstDelivery: true })).toBe(true);
      returned = true;
    }
    vi.setSystemTime(START + now * 60_000);
    // 止まった後は、新しく起きた Worker（止まらない DB）が続きを拾う。
    const current = engine.stopped() ? db.db : engine.db;
    await processAutomationRun(current, runId, { now: at(now), executors: executorsAt(at(now)) }).catch((error: unknown) => {
      if (!engine.stopped()) throw error;
    });
    const row = db.raw.prepare('SELECT status,resume_at,lease_expires_at FROM automation_runs').get() as { status: string; resume_at: string | null; lease_expires_at: string | null };
    if (!['queued', 'running', 'waiting'].includes(row.status)) {
      const begun = (db.raw.prepare("SELECT (SELECT COUNT(*) FROM friend_scenarios)+(SELECT COUNT(*) FROM friend_reminders) n").get() as { n: number }).n;
      return { status: row.status, delivered: sent.size + begun, writes: engine.writes() };
    }
    const next = row.status === 'waiting' ? row.resume_at : row.status === 'running' ? row.lease_expires_at : at(now + 1);
    now = Math.max(now, Math.ceil(minutesOf(next!)));
  }
  throw new Error('最後まで終わらない');
}

describe.each(CASES)('$name', (input) => {
  // 待たない並びは、0分に動けばブロックの前に届く。遅れた時だけを見る。
  describe.each(input.due === 0 ? [100] as const : [0, 100] as const)('最初に動くのが %d 分', (firstAt) => {
    const returns: [string, number, number][] = input.due === 0 ? [['後', 11, 0]] : [['1分後', input.due + 1, 0], ['1分前', input.due - 1, 1]];
    test.each(returns)('復元が、もとの予定の%sの時（%d 分・%d 通）', async (_side, restoredAt, count) => {
      vi.useFakeTimers({ toFake: ['Date'], now: START });
      const again = (crashAfter: number | null) => drive(input, firstAt, restoredAt, crashAfter);
      const straight = await again(null);
      expect(straight).toMatchObject({ status: 'success', delivered: count });
      expect(straight.writes).toBeGreaterThan(3);
      const different: string[] = [];
      for (let boundary = 1; boundary <= straight.writes; boundary += 1) {
        const result = await again(boundary);
        if (result.delivered !== straight.delivered) different.push(`${boundary}回目の書き込みの後：${result.delivered}通`);
      }
      expect(different).toEqual([]);
    });
  });
});

test('担当者のやり直しは、その時刻から数え直し、どこで止まっても送る', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: START });
  const input: Case = { name: '', actions: [wait('w1', 60), step('flaky', 'flaky'), wait('w2', 5), SEND], due: 0 };
  const attempt = async (crashAfter: number | null) => {
    const runId = await prepare(input);
    const sent = new Set<string>();
    let broken = true;
    const executors = { ...createAutomationActionExecutors({ resolveLineAccessToken: async () => 'token', emitEvent: async () => {},
      createLineClient: () => ({ pushMessage: async (_to: string, _messages: unknown, key: string) => { sent.add(key); return {}; } }) as never }),
      flaky: async () => { if (broken) throw new AutomationActionError('bad', '直せない失敗', false); } };
    for (const minutes of [0, 60]) await processAutomationRun(db.db, runId, { now: at(minutes), executors });
    expect(db.raw.prepare('SELECT status FROM automation_runs').get()).toEqual({ status: 'failed' });
    broken = false;
    vi.setSystemTime(START + 110 * 60_000);
    await updateFriendFollowStatus(db.db, 'U-f', false, 'a', at(100));
    await restoreFollowFromContact(db.db, { lineUserId: 'U-f', lineAccountId: 'a', occurredAt: at(110), firstDelivery: true });
    await retryAutomationRun(db.db, { runId, allowedAccountIds: ['a'], now: at(120) });
    const engine = stopAfterWrites(crashAfter);
    for (const minutes of [121, 130, 140, 150]) {
      await processAutomationRun(engine.stopped() ? db.db : engine.db, runId, { now: at(minutes), executors }).catch((error: unknown) => { if (!engine.stopped()) throw error; });
    }
    return { sent: sent.size, writes: engine.writes() };
  };
  const straight = await attempt(null);
  expect(straight.sent).toBe(1);
  for (let boundary = 1; boundary <= straight.writes; boundary += 1) expect([boundary, (await attempt(boundary)).sent]).toEqual([boundary, 1]);
});
