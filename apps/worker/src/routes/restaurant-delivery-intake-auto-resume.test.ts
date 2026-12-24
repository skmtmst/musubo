/**
 * 期限の過ぎた受付停止の自動再開。はっきり断られた時だけ 1分→5分→15分 と間をあけて送り直し、
 * 結果が分からない・つながりの鍵が無効の時は送り直さず「確かめて」にする。実 SQLite で台帳と状態を確かめ、外部通信だけを差し替える。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { restaurantDelivery } from './restaurant-delivery.js';
import { INTAKE_CHECK_MESSAGES, intakeRetrySeconds as autoResumeDelaySeconds } from '../services/restaurant-delivery-intake-sync.js';
import { deliveryIntegrationFailures } from '../services/operations-health-delivery.js';

const TENANT = '00000000-0000-4000-8000-000000000001';
const NOW = new Date('2026-10-09T03:00:00.000Z');
const NOW_SEC = Math.floor(NOW.getTime() / 1000);
const STOP_CONFIRM = 'delivery-intake-stop';
/** 30分の停止の期限（停止を NOW にかけた時）。 */
const EXPIRES = NOW_SEC + 30 * 60;
type Service = 'demaecan' | 'rocketnow' | 'ubereats';

let testDb: SqliteD1;
let env: Env['Bindings'];
let resumeCalls: string[];
/** 再開の送信への返し方。null は 200。 */
let respond: (() => Promise<Response>) | null;

const ok = async () => new Response('{}', { status: 200 });
const busy = async () => new Response('{}', { status: 503 });
const refused = async () => new Response('{}', { status: 400 });
const timeout = async (): Promise<Response> => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  testDb = createTestD1({ loginPolicy: 'off' });
  testDb.raw.prepare(`UPDATE tenants SET feature_packs = '["restaurant"]' WHERE id = ?`).run(TENANT);
  testDb.raw.prepare(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id)
    VALUES ('account-2', 'ch-account-2', '渋谷店', 'token', 'secret', 1, ?)`).run(TENANT);
  testDb.raw.prepare(`INSERT INTO rt_organizations (id, account_id, tenant_id, name) VALUES ('org-1', 'account-2', ?, '飲食店LAB')`).run(TENANT);
  testDb.raw.prepare(`INSERT INTO rt_stores (id, organization_id, name, code, area, capacity, status, line_account_id)
    VALUES ('store-shibuya', 'org-1', 'こもれび食堂 渋谷店', 'SHIBUYA', '東京', 20, 'active', 'account-2')`).run();
  resumeCalls = [];
  respond = null;
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/intake/resume')) {
      resumeCalls.push(url);
      return (respond ?? ok)();
    }
    return ok();
  }));
  env = {
    DB: testDb.db,
    DEPLOY_ENV: 'test',
    RESTAURANT_TEST_ENABLED: 'true',
    RT_DELIVERY_SEND_ENABLED: 'true',
    RT_DELIVERY_DEMAECAN_API_BASE_URL: 'https://demaecan.example.test',
    RT_DELIVERY_DEMAECAN_API_TOKEN: 'demaecan-token',
    RT_DELIVERY_ROCKETNOW_API_BASE_URL: 'https://rocketnow.example.test',
    RT_DELIVERY_ROCKETNOW_API_TOKEN: 'rocketnow-token',
  } as unknown as Env['Bindings'];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  testDb.raw.close();
});

function app() {
  const instance = new Hono<Env>();
  instance.use('*', async (c, next) => {
    c.set('staff', { id: 'owner-1', name: '運営', role: 'owner', readOnly: false, tenantId: TENANT });
    return next();
  });
  instance.route('/', restaurantDelivery);
  return instance;
}
function post(path: string, body: unknown, confirm?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (confirm) headers['x-confirm-irreversible'] = confirm;
  return app().request(`/api/restaurant-test/delivery${path}?account_id=account-2`, { method: 'POST', headers, body: JSON.stringify(body) }, env);
}
/** 注文一覧を読む（画面の30秒ごとの読み直しと同じ）。ctx を渡すと、本番と同じく送信を後ろで走らせる。 */
async function readList(ctx?: ExecutionContext): Promise<Record<string, string>> {
  const response = await app().request('/api/restaurant-test/delivery/orders?account_id=account-2', {}, env, ctx);
  expect(response.status).toBe(200);
  const body = await response.json() as { services: Array<{ service: string; intakeStatus: string }> };
  return Object.fromEntries(body.services.map((state) => [state.service, state.intakeStatus]));
}
/** 一覧の1サービス分（そろい具合と「確かめて」の理由・文）。 */
async function readEntry(service: Service): Promise<{ intakeStatus: string; sync?: string; checkReason?: string | null; checkMessage?: string | null }> {
  const response = await app().request('/api/restaurant-test/delivery/orders?account_id=account-2', {}, env);
  const body = await response.json() as { services: Array<{ service: string; intakeStatus: string; sync?: string; checkReason?: string | null; checkMessage?: string | null }> };
  return body.services.find((entry) => entry.service === service)!;
}
function at(seconds: number): void {
  vi.setSystemTime(new Date(seconds * 1000));
}
async function stop(service: Service, preset = '30m') {
  const response = await post('/intake/stop', { preset, services: [service] }, STOP_CONFIRM);
  expect(response.status).toBe(200);
}
/** Uber は今の送り方では受付の停止を送れないので、停止の状態と届いた停止の行を直接置く（前の記録などで残っている場合）。 */
function seedStopped(service: Service, stopUntil: number, updatedAt = NOW_SEC): void {
  testDb.raw.prepare(`INSERT INTO rt_delivery_service_states
    (account_id, store_id, service, intake_status, stop_until, stop_requested_at, version, created_at, updated_at)
    VALUES ('account-2', 'store-shibuya', ?, 'stopped', ?, ?, 2, ?, ?)`).run(service, stopUntil, updatedAt, updatedAt, updatedAt);
  testDb.raw.prepare(`INSERT INTO rt_delivery_dispatches
    (id, account_id, store_id, service, action, target_kind, target_id, status, reach, attempts, requested_at, created_at, updated_at, completed_at,
     target_version, sent_stop_until, started_at_ms, completed_at_ms)
    VALUES (?, 'account-2', 'store-shibuya', ?, 'intake_stop', 'service', ?, 'succeeded', 'delivered', 1, ?, ?, ?, ?, 2, ?, 1, 2)`)
    .run(`seed-stop-${service}`, service, service, updatedAt, updatedAt, updatedAt, updatedAt, stopUntil);
}
function state(service: Service) {
  return testDb.raw.prepare('SELECT intake_status, stop_until, version, updated_at FROM rt_delivery_service_states WHERE store_id = ? AND service = ?')
    .get('store-shibuya', service) as { intake_status: string; stop_until: number | null; version: number; updated_at: number } | undefined;
}
function resumeRows(service: Service) {
  return testDb.raw.prepare(`SELECT status, error_code, attempts, created_at FROM rt_delivery_dispatches
    WHERE action = 'intake_resume' AND target_id = ? ORDER BY created_at, rowid`).all(service) as Array<{ status: string; error_code: string | null; attempts: number; created_at: number }>;
}

describe('自動の再開の間隔（はっきり断られた時だけ 1分→5分→15分、以後15分）', () => {
  it('間隔の表', () => {
    expect([0, 1, 2, 3, 4, 10].map(autoResumeDelaySeconds)).toEqual([0, 60, 300, 900, 900, 900]);
  });

  for (const service of ['demaecan', 'rocketnow'] as const) {
    it(`${service}：断られ続けると、境界の1秒前は送らず、境界ちょうどで1回だけ送る`, async () => {
      await stop(service);
      respond = refused;
      let t = EXPIRES;
      at(t - 1);
      await readList();
      expect(resumeCalls).toHaveLength(0);
      at(t);
      expect((await readList())[service]).toBe('stopped');
      expect(resumeCalls).toHaveLength(1);
      for (const [n, gap] of [[1, 60], [2, 300], [3, 900], [4, 900]] as const) {
        at(t + gap - 1);
        await readList();
        await readList();
        expect(resumeCalls, `断られて${n}回の後、${gap}秒より前`).toHaveLength(n);
        t += gap;
        at(t);
        await readList();
        await readList();
        expect(resumeCalls, `断られて${n}回の後、${gap}秒ちょうど`).toHaveLength(n + 1);
      }
      expect(state(service)).toMatchObject({ intake_status: 'stopped' });
      // 4回断られたら「何度も断られています」と知らせる（以後も15分おきに送る）。
      expect(await readEntry(service)).toMatchObject({ sync: 'needs_check', checkReason: 'auto_refused' });
      // 通ったら受付中へ戻し、それ以上は送らない。
      respond = ok;
      at(t + 900);
      expect((await readList())[service]).toBe('open');
      at(t + 3600);
      await readList();
      expect(resumeCalls).toHaveLength(6);
      expect(state(service)).toMatchObject({ intake_status: 'open', stop_until: null });
    });
  }

  it('ubereats：外へは出さず（今の送り方では受付の操作を送れない）、台帳の記録も同じ間隔でしか増やさない', async () => {
    seedStopped('ubereats', EXPIRES);
    at(EXPIRES);
    await readList();
    await readList();
    at(EXPIRES + 59);
    await readList();
    expect(resumeRows('ubereats')).toEqual([expect.objectContaining({ status: 'failed', error_code: 'delivery_action_unsupported' })]);
    at(EXPIRES + 60);
    await readList();
    expect(resumeRows('ubereats')).toHaveLength(2);
    expect(resumeCalls).toHaveLength(0);
    expect(state('ubereats')).toMatchObject({ intake_status: 'stopped' });
  });

  it('3回断られた間は「確認中」、4回目に断られた時に「何度も断られています」を出す', async () => {
    await stop('demaecan');
    respond = refused;
    for (const later of [0, 60, 360]) {
      at(EXPIRES + later);
      await readList();
    }
    expect(resumeCalls).toHaveLength(3);
    expect(await readEntry('demaecan')).toMatchObject({ sync: 'sending', checkReason: null });
    at(EXPIRES + 1260);
    await readList();
    expect(resumeCalls).toHaveLength(4);
    const entry = await readEntry('demaecan');
    expect(entry).toMatchObject({ sync: 'needs_check', checkReason: 'auto_refused' });
    expect(entry.checkMessage).toContain('［再開］を押してください');
  });

  it.each([
    { name: '400', reply: async () => new Response('{}', { status: 400 }) },
    { name: '404', reply: async () => new Response('{}', { status: 404 }) },
    { name: '429', reply: async () => new Response('{}', { status: 429 }) },
  ])('はっきり断られた（$name）時は、1分あけて送り直す', async ({ reply }) => {
    await stop('demaecan');
    respond = reply;
    at(EXPIRES);
    await readList();
    respond = ok;
    at(EXPIRES + 59);
    expect((await readList()).demaecan).toBe('stopped');
    at(EXPIRES + 60);
    expect((await readList()).demaecan).toBe('open');
    expect(resumeCalls).toHaveLength(2);
  });

  it.each([
    { name: '時間切れ', reply: timeout },
    { name: '通信失敗', reply: async (): Promise<Response> => { throw new TypeError('fetch failed'); } },
    { name: '408', reply: async () => new Response('{}', { status: 408 }) },
    { name: '500', reply: async () => new Response('{}', { status: 500 }) },
    { name: '503', reply: busy },
  ])('結果が分からない（$name）時は開いたと決めつけず停止のまま、その停止にはもう送らず「再開が届いたか分からない」', async ({ reply }) => {
    await stop('demaecan');
    respond = reply;
    at(EXPIRES);
    expect((await readList()).demaecan).toBe('stopped');
    expect(state('demaecan')).toMatchObject({ intake_status: 'stopped' });
    respond = ok;
    for (const later of [60, 300, 900, 3600]) {
      at(EXPIRES + later);
      await readList();
    }
    expect(resumeCalls).toHaveLength(1);
    expect(await readEntry('demaecan')).toMatchObject({
      intakeStatus: 'stopped', sync: 'needs_check', checkReason: 'resume_unconfirmed', checkMessage: INTAKE_CHECK_MESSAGES.resume_unconfirmed,
    });
  });

  it.each([401, 403])('つながりの鍵が無効（%s）の時は送り直さず「つながりを確かめて」', async (status) => {
    await stop('demaecan');
    respond = async () => new Response('{}', { status });
    at(EXPIRES);
    await readList();
    respond = ok;
    at(EXPIRES + 3600);
    await readList();
    expect(resumeCalls).toHaveLength(1);
    const entry = await readEntry('demaecan');
    expect(entry).toMatchObject({ intakeStatus: 'stopped', sync: 'needs_check', checkReason: 'connection' });
    expect(entry.checkMessage).toContain('つながりを確かめて');
  });

  it('つながりが設定されていない時も、自動では送り直さず「つながりを確かめて」', async () => {
    await stop('rocketnow');
    env = { ...env, RT_DELIVERY_ROCKETNOW_API_TOKEN: undefined } as unknown as Env['Bindings'];
    at(EXPIRES);
    await readList();
    at(EXPIRES + 3600);
    await readList();
    expect(resumeCalls).toHaveLength(0);
    expect(resumeRows('rocketnow')).toEqual([expect.objectContaining({ error_code: 'delivery_not_configured' })]);
    expect(await readEntry('rocketnow')).toMatchObject({ sync: 'needs_check', checkReason: 'connection' });
  });
});

describe('数え直し', () => {
  /** 断られた試みを2回重ね、次は5分後まで送らない状態にする。 */
  async function twoFailures(): Promise<number> {
    await stop('demaecan');
    respond = refused;
    at(EXPIRES);
    await readList();
    at(EXPIRES + 60);
    await readList();
    expect(resumeCalls).toHaveLength(2);
    return EXPIRES + 60;
  }

  it('手動の再開は自動の間隔を待たずにすぐ送り、断られても自動の間隔は縮めない', async () => {
    const last = await twoFailures();
    at(last + 10);
    expect((await post('/intake/resume', { services: ['demaecan'] })).status).toBe(502);
    expect(resumeCalls).toHaveLength(3);
    at(last + 11);
    await readList();
    expect(resumeCalls).toHaveLength(3);
    at(last + 300);
    await readList();
    expect(resumeCalls).toHaveLength(4);
  });

  it('手動で止め直す（期限を変える）と数え直し、新しい期限まで自動では開けない', async () => {
    const last = await twoFailures();
    respond = ok;
    at(last + 30);
    await stop('demaecan', '60m');
    const newExpiry = last + 30 + 60 * 60;
    at(newExpiry - 1);
    expect((await readList()).demaecan).toBe('stopped');
    expect(resumeCalls).toHaveLength(2);
    at(newExpiry);
    expect((await readList()).demaecan).toBe('open');
    expect(resumeCalls).toHaveLength(3);
  });

  it('通った後にもう一度止めたら、次の期限の後は間をあけずに試す', async () => {
    const last = await twoFailures();
    respond = ok;
    at(last + 300);
    expect((await readList()).demaecan).toBe('open');
    at(last + 400);
    await stop('demaecan');
    respond = refused;
    at(last + 400 + 30 * 60);
    await readList();
    expect(resumeCalls).toHaveLength(4);
  });
});

describe('同時に読んだ時・送っている間', () => {
  it('2つの画面が同時に一覧を読んでも、再開を送るのは1回だけ', async () => {
    await stop('demaecan');
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    respond = async () => { await gate; return new Response('{}', { status: 200 }); };
    at(EXPIRES);
    const first = readList();
    await vi.waitFor(() => expect(resumeCalls).toHaveLength(1));
    const second = await readList();
    expect(second.demaecan).toBe('stopped');
    release();
    expect((await first).demaecan).toBe('open');
    expect(resumeCalls).toHaveLength(1);
    expect(resumeRows('demaecan')).toEqual([expect.objectContaining({ status: 'succeeded' })]);
  });

  it('自動の再開を送っている間に手動でもう一度止めたら、送り終わっても受付中へ戻さない', async () => {
    await stop('demaecan');
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    respond = async () => { await gate; return new Response('{}', { status: 200 }); };
    at(EXPIRES);
    const reading = readList();
    await vi.waitFor(() => expect(resumeCalls).toHaveLength(1));
    at(EXPIRES + 5);
    await stop('demaecan', '60m');
    release();
    expect((await reading).demaecan).toBe('stopped');
    expect(state('demaecan')).toMatchObject({ intake_status: 'stopped', stop_until: EXPIRES + 5 + 60 * 60 });
  });

  it('本番と同じく後ろで走らせる口がある時は、一覧の応答は送信を待たない', async () => {
    await stop('demaecan');
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    respond = async () => { await gate; return new Response('{}', { status: 200 }); };
    const tasks: Promise<unknown>[] = [];
    const ctx = { waitUntil: (task: Promise<unknown>) => { tasks.push(task); }, passThroughOnException: () => {} } as unknown as ExecutionContext;
    at(EXPIRES);
    const listed = await readList(ctx);
    expect(listed.demaecan).toBe('stopped');
    await vi.waitFor(() => expect(resumeCalls).toHaveLength(1));
    expect(state('demaecan')).toMatchObject({ intake_status: 'stopped' });
    release();
    await Promise.all(tasks);
    expect(state('demaecan')).toMatchObject({ intake_status: 'open' });
    expect((await readList(ctx)).demaecan).toBe('open');
  });

  /** 読み終えた後、送る権利の行を書く直前に、割り込みを1回だけ起こす。 */
  function interruptBeforeClaim(interrupt: () => void) {
    const original = testDb.db.prepare.bind(testDb.db);
    let fired = false;
    return vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
      if (!fired && sql.startsWith('INSERT INTO rt_delivery_dispatches') && sql.includes("'intake_resume'")) {
        fired = true;
        interrupt();
      }
      return original(sql);
    });
  }

  it('読んだ後にほかの画面が先に試していたら（送り終わっていても）、こちらは送らない', async () => {
    await stop('demaecan');
    respond = refused;
    at(EXPIRES);
    const spy = interruptBeforeClaim(() => {
      testDb.raw.prepare(`INSERT INTO rt_delivery_dispatches
        (id, account_id, store_id, service, action, target_kind, target_id, status, error_code, attempts, requested_at, created_at, updated_at)
        VALUES ('other', 'account-2', 'store-shibuya', 'demaecan', 'intake_resume', 'service', 'demaecan', 'retryable_failed', 'delivery_temporary_failure', 1, ?, ?, ?)`)
        .run(EXPIRES, EXPIRES, EXPIRES);
    });
    try {
      await readList();
    } finally { spy.mockRestore(); }
    expect(resumeCalls).toHaveLength(0);
    expect(resumeRows('demaecan')).toHaveLength(1);
  });

  it('読んだ後に手動で止め直されていたら（期限が先でも過去でも）、こちらは送らない', async () => {
    await stop('demaecan');
    at(EXPIRES);
    const spy = interruptBeforeClaim(() => {
      // 停止の期限だけ過去のまま、数え始め（更新時刻）が動いた状態。
      testDb.raw.prepare(`UPDATE rt_delivery_service_states SET updated_at = ?, version = version + 1 WHERE store_id = 'store-shibuya' AND service = 'demaecan'`)
        .run(EXPIRES);
    });
    try {
      await readList();
    } finally { spy.mockRestore(); }
    expect(resumeCalls).toHaveLength(0);
    expect(resumeRows('demaecan')).toHaveLength(0);
  });

  it('前の要求が落ちて送信中の行が残ったら、60秒たっても送り直さず「再開が届いたか分からない」にする', async () => {
    await stop('demaecan');
    at(EXPIRES);
    testDb.raw.prepare(`INSERT INTO rt_delivery_dispatches
      (id, account_id, store_id, service, action, target_kind, target_id, status, attempts, requested_at, created_at, updated_at,
       target_version, sent_stop_until, started_at_ms)
      SELECT 'crashed', 'account-2', 'store-shibuya', 'demaecan', 'intake_resume', 'service', 'demaecan', 'pending', 0, ?, ?, ?, 2, ?, MAX(completed_at_ms) + 1
      FROM rt_delivery_dispatches`)
      .run(EXPIRES, EXPIRES, EXPIRES, EXPIRES);
    at(EXPIRES + 59);
    expect(await readEntry('demaecan')).toMatchObject({ intakeStatus: 'stopped', sync: 'sending' });
    at(EXPIRES + 60);
    expect(await readEntry('demaecan')).toMatchObject({ intakeStatus: 'stopped', sync: 'needs_check', checkReason: 'resume_unconfirmed' });
    at(EXPIRES + 3600);
    await readList();
    expect(resumeCalls).toHaveLength(0);
  });
});

describe('知らせ', () => {
  it('断られ続けても、運用状態の外部連携は「1サービスの失敗」のまま（重くならず、知らせは1回）', async () => {
    await stop('demaecan');
    respond = refused;
    let t = EXPIRES;
    for (const gap of [0, 60, 300, 900, 900]) {
      t += gap;
      at(t);
      await readList();
    }
    expect(resumeCalls).toHaveLength(5);
    const totals = await deliveryIntegrationFailures(testDb.db, 'account-2', new Date(t * 1000).toISOString());
    expect(totals).toMatchObject({ failingCount: 1, maxFailures: 1 });
  });
});


describe('独立: 自動再開と手動停止の競合', () => {
  it('遅れて相手に適用された再開の後も、手動の停止を DB で保ち、相手とずれ得ることを「確かめて」で知らせる', async () => {
    await stop('demaecan');
    let remote: 'open' | 'stopped' = 'stopped';
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const stops: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/intake/resume')) {
        resumeCalls.push(url); await gate; remote = 'open';
      } else if (url.endsWith('/intake/stop')) {
        stops.push(url); remote = 'stopped';
      }
      return ok();
    }));
    const tasks: Promise<unknown>[] = [];
    const ctx = { waitUntil: (task: Promise<unknown>) => { tasks.push(task); }, passThroughOnException: () => {} } as unknown as ExecutionContext;
    at(EXPIRES);
    expect((await readList(ctx)).demaecan).toBe('stopped');
    await vi.waitFor(() => expect(resumeCalls).toHaveLength(1));
    at(EXPIRES + 5);
    await stop('demaecan', '60m');
    expect(stops).toHaveLength(1);
    release();
    await Promise.all(tasks);
    await readList();
    expect(state('demaecan')).toMatchObject({ intake_status: 'stopped', stop_until: EXPIRES + 5 + 3600 });
    // 自動では止め直さない（相手は後から届いた再開で開いている）。どちらが後に届いたか分からないと知らせる。
    expect(stops).toHaveLength(1);
    expect(remote).toBe('open');
    expect(await readEntry('demaecan')).toMatchObject({ sync: 'needs_check', checkReason: 'overlap' });
  });

  it('手動再開が断られた秒でも自動再開の送る権利は1つだけ', async () => {
    await stop('demaecan');
    at(EXPIRES);
    respond = refused;
    expect((await post('/intake/resume', {services:['demaecan']})).status).not.toBe(200);
    expect(resumeCalls).toHaveLength(1);
    const tasks: Promise<unknown>[] = [];
    const ctx = { waitUntil: (task: Promise<unknown>) => { tasks.push(task); }, passThroughOnException: () => {} } as unknown as ExecutionContext;
    await Promise.all([readList(ctx),readList(ctx)]);
    await Promise.all(tasks);
    expect(resumeCalls).toHaveLength(2);
    await readList();
    expect(resumeCalls).toHaveLength(2);
  });

  it('同じ秒に止め直すと古い自動再開の成功で期限が消えない', async () => {
    await stop('demaecan');
    at(EXPIRES);
    respond = refused;
    expect((await post('/intake/resume', {services:['demaecan']})).status).not.toBe(200);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    respond = async () => { await gate; return ok(); };
    const tasks: Promise<unknown>[] = [];
    const ctx = { waitUntil: (task: Promise<unknown>) => { tasks.push(task); }, passThroughOnException: () => {} } as unknown as ExecutionContext;
    await readList(ctx);
    await vi.waitFor(() => expect(resumeCalls).toHaveLength(2));
    await stop('demaecan', '60m');
    release();
    await Promise.all(tasks);
    expect(state('demaecan')).toMatchObject({ intake_status: 'stopped', stop_until: EXPIRES+3600 });
  });
});
