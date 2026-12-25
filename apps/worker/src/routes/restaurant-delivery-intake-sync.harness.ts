/**
 * 受付の停止・再開の試験の共通の準備。実 SQLite で状態と台帳を確かめ、外部通信だけを差し替える。
 * 相手の受付（remote）は、届いた順に最後の操作が勝つ相手として真似る。
 */
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { restaurantDelivery } from './restaurant-delivery.js';
import { sweepIntakeSync } from '../services/restaurant-delivery-intake-sync.js';

export const TENANT = '00000000-0000-4000-8000-000000000001';
export const NOW = new Date('2026-10-09T03:00:00.000Z');
export const NOW_SEC = Math.floor(NOW.getTime() / 1000);
export const STOP_CONFIRM = 'delivery-intake-stop';
export const EXPIRES = NOW_SEC + 30 * 60;
export type Service = 'demaecan' | 'rocketnow';
export type Reply = () => Promise<Response>;

export let testDb: SqliteD1;
export let env: Env['Bindings'];
/** 相手に届いた操作（返事を返す前に記録する）。 */
export let sent: Array<{ service: Service; action: 'stop' | 'resume'; stopUntil?: number }>;
export let remote: Record<Service, 'open' | 'stopped'>;
/** 試験が書き換える値。replies は次の送信への返し方（先頭から1つずつ使う。空なら 200）。 */
export const io: { role: 'owner' | 'admin' | 'staff'; readOnly: boolean; replies: Reply[] } = { role: 'owner', readOnly: false, replies: [] };

export const ok: Reply = async () => new Response('{}', { status: 200 });
export const busy: Reply = async () => new Response('{}', { status: 503 });
/** はっきり断られた返事（許可の一覧にある 429）。 */
export const refused: Reply = async () => new Response('{}', { status: 429 });
export const timeout: Reply = async () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); };
export function gated(): { reply: Reply; release: () => void } {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  return { reply: async () => { await gate; return new Response('{}', { status: 200 }); }, release };
}

export function setUp(options?: { now?: () => Date }) {
  testDb = createTestD1({ loginPolicy: 'off', ...(options?.now ? { now: options.now } : {}) });
  testDb.raw.prepare(`UPDATE tenants SET feature_packs = '["restaurant"]' WHERE id = ?`).run(TENANT);
  testDb.raw.prepare(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id)
    VALUES ('account-2', 'ch-account-2', '渋谷店', 'token', 'secret', 1, ?)`).run(TENANT);
  testDb.raw.prepare(`INSERT INTO rt_organizations (id, account_id, tenant_id, name) VALUES ('org-1', 'account-2', ?, '飲食店LAB')`).run(TENANT);
  testDb.raw.prepare(`INSERT INTO rt_stores (id, organization_id, name, code, area, capacity, status, line_account_id)
    VALUES ('store-shibuya', 'org-1', 'こもれび食堂 渋谷店', 'SHIBUYA', '東京', 20, 'active', 'account-2')`).run();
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
}

/** 各試験の前に偽の相手と実 SQLite を用意し、後で片づける（試験ファイルの最上位で1回呼ぶ）。 */
export function installIntakeHarness(): void {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    io.role = 'owner';
    io.readOnly = false;
    sent = [];
    remote = { demaecan: 'open', rocketnow: 'open' };
    io.replies = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
      const service: Service = url.hostname.startsWith('demaecan') ? 'demaecan' : 'rocketnow';
      const reply = io.replies.shift() ?? ok;
      if (url.pathname === '/intake/stop') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { stop_until?: number };
        sent.push({ service, action: 'stop', stopUntil: body.stop_until });
        const response = await reply();
        if (response.ok) remote[service] = 'stopped';
        return response;
      }
      if (url.pathname === '/intake/resume') {
        sent.push({ service, action: 'resume' });
        const response = await reply();
        if (response.ok) remote[service] = 'open';
        return response;
      }
      return ok();
    }));
    setUp();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    testDb.raw.close();
  });
}

export function app() {
  const instance = new Hono<Env>();
  instance.use('*', async (c, next) => {
    c.set('staff', { id: 'owner-1', name: '運営', role: io.role, readOnly: io.readOnly, tenantId: TENANT });
    return next();
  });
  instance.route('/', restaurantDelivery);
  return instance;
}
export function backgroundCtx() {
  const tasks: Promise<unknown>[] = [];
  const ctx = { waitUntil: (task: Promise<unknown>) => { tasks.push(task); }, passThroughOnException: () => {} } as unknown as ExecutionContext;
  return { ctx, done: () => Promise.all(tasks) };
}
export function post(path: string, body: unknown, confirm?: string, ctx?: ExecutionContext) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (confirm) headers['x-confirm-irreversible'] = confirm;
  return app().request(`/api/restaurant-test/delivery${path}?account_id=account-2`, { method: 'POST', headers, body: JSON.stringify(body) }, env, ctx);
}
export type ListedService = { service: string; intakeStatus: string; version: number; sync?: string; checkMark?: number; checkReason?: string | null; checkMessage?: string | null; autoRetryAt?: string | null };
export async function list(ctx?: ExecutionContext): Promise<Record<string, ListedService>> {
  const response = await app().request('/api/restaurant-test/delivery/orders?account_id=account-2', {}, env, ctx);
  expect(response.status).toBe(200);
  const body = await response.json() as { services: ListedService[] };
  return Object.fromEntries(body.services.map((entry) => [entry.service, entry]));
}
export function at(seconds: number): void {
  vi.setSystemTime(new Date(seconds * 1000));
}
export function stop(services: Service[], preset = '30m', ctx?: ExecutionContext) {
  return post('/intake/stop', { preset, services }, STOP_CONFIRM, ctx);
}
export function resume(services: Service[], ctx?: ExecutionContext) {
  return post('/intake/resume', { services }, undefined, ctx);
}
/** checkMark を渡さなければ、今の一覧の印（画面が今見ている物）を使う。 */
export async function ack(service: Service, expectedVersion: number, checkMark?: number) {
  const mark = checkMark ?? (await list())[service]?.checkMark;
  return post('/intake/check-confirmed', { service, expectedVersion, checkMark: mark });
}
export function state(service: Service) {
  return testDb.raw.prepare(`SELECT intake_status, stop_until, version, needs_check_since, checked_through_version
      FROM rt_delivery_service_states WHERE store_id = 'store-shibuya' AND service = ?`)
    .get(service) as { intake_status: string; stop_until: number | null; version: number; needs_check_since: number | null; checked_through_version: number | null } | undefined;
}
export function syncOf(listed: Record<string, ListedService>, service: Service) {
  return listed[service]?.sync;
}
/** 最後に相手へ届いた（200 を返した）操作は remote を見る。ここでは送った順の最後の操作。 */
export function lastSent(service: Service) {
  return sent.filter((entry) => entry.service === service).at(-1);
}

/** 相手で効いた後に返事が時間切れになる送信。release まで待つ。 */
export function appliesThenTimesOut(service: Service, applied: 'open' | 'stopped') {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const reply: Reply = async () => {
    await gate;
    remote[service] = applied;
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  };
  return { reply, release };
}
export async function sweep(allowed: (account: string) => Promise<boolean> = async () => true, limit?: number) {
  return sweepIntakeSync(env, allowed, { limit });
}
/** 画面が見た状態（一覧の版と確認の印）のまま［確かめました］を押す。 */
export async function ackSeen(service: Service, seen?: ListedService & { checkMark?: number }) {
  const entry = seen ?? (await list())[service] as ListedService & { checkMark?: number };
  return post('/intake/check-confirmed', { service, expectedVersion: entry.version, checkMark: entry.checkMark });
}
export function insertOp(input: { id: string; store?: string; account?: string; service?: Service; action: 'intake_stop' | 'intake_resume'; status: string; reach: string | null;
  target: number; until?: number | null; startedMs?: number | null; completedMs?: number | null; createdAt?: number }) {
  const created = input.createdAt ?? NOW_SEC;
  testDb.raw.prepare(`INSERT INTO rt_delivery_dispatches
    (id, account_id, store_id, service, action, target_kind, target_id, status, reach, attempts, requested_at, created_at, updated_at,
     completed_at, target_version, sent_stop_until, started_at_ms, completed_at_ms)
    VALUES (?, ?, ?, ?, ?, 'service', ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(input.id, input.account ?? 'account-2', input.store ?? 'store-shibuya', input.service ?? 'demaecan', input.action, input.service ?? 'demaecan',
      input.status, input.reach, created, created, created, input.status === 'pending' ? null : created, input.target, input.until ?? null,
      input.startedMs ?? null, input.completedMs ?? null);
}
export function seedState(input: { store?: string; account?: string; service?: Service; status: 'open' | 'stopped'; until?: number | null; version: number }) {
  testDb.raw.prepare(`INSERT INTO rt_delivery_service_states (account_id, store_id, service, intake_status, stop_until, version, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, 1)`).run(input.account ?? 'account-2', input.store ?? 'store-shibuya', input.service ?? 'demaecan', input.status, input.until ?? null, input.version);
}
/** 開いたか分からない再開が残る停止（要確認）を、行で直接置く。 */
export function seedNeedsCheck(store = 'store-shibuya', account = 'account-2', service: Service = 'demaecan') {
  seedState({ store, account, service, status: 'stopped', until: NOW_SEC + 3600, version: 2 });
  insertOp({ id: `${store}-${service}-stop`, store, account, service, action: 'intake_stop', status: 'succeeded', reach: 'delivered', target: 2, until: NOW_SEC + 3600, startedMs: 5000, completedMs: 6000, createdAt: NOW_SEC - 30 });
  insertOp({ id: `${store}-${service}-resume`, store, account, service, action: 'intake_resume', status: 'failed', reach: 'unknown', target: 2, startedMs: 1000, completedMs: 2000, createdAt: NOW_SEC - 60 });
}
export function addStoreWithTenant(id: string, account: string, pack: boolean) {
  const tenant = `tenant-${id}`;
  testDb.raw.prepare(`INSERT INTO tenants (id, name, feature_packs) VALUES (?, '別の統括', ?)`).run(tenant, pack ? '["restaurant"]' : '[]');
  testDb.raw.prepare(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id)
    VALUES (?, ?, '別の店', 'token', 'secret', 1, ?)`).run(account, `ch-${account}`, tenant);
  testDb.raw.prepare(`INSERT INTO rt_organizations (id, account_id, tenant_id, name) VALUES (?, ?, ?, '別の会社')`).run(`org-${id}`, account, tenant);
  testDb.raw.prepare(`INSERT INTO rt_stores (id, organization_id, name, code, area, capacity, status, line_account_id)
    VALUES (?, ?, '別の店', ?, '東京', 20, 'active', ?)`).run(id, `org-${id}`, id.toUpperCase(), account);
}

/**
 * 自動の再開の送る権利を取る文（台帳へ送信中の行を書く INSERT … SELECT）の前後に、ほかの処理を1回だけ割り込ませる。
 * before は権利を取る文を走らせる前、after は権利を取れた（行を書けた）直後に走らせる。
 */
export function aroundClaim(hooks: { before?: () => Promise<unknown>; after?: () => Promise<unknown> }) {
  const prepare = testDb.db.prepare.bind(testDb.db);
  let fired = false;
  const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
    const stmt = prepare(sql);
    if (!sql.startsWith('INSERT INTO rt_delivery_dispatches') || !sql.includes('FROM rt_delivery_service_states s')) return stmt;
    const bind = stmt.bind.bind(stmt);
    stmt.bind = (...values) => {
      const bound = bind(...values);
      const run = bound.run.bind(bound);
      bound.run = async <T = unknown>() => {
        const first = !fired;
        fired = true;
        if (first && hooks.before) await hooks.before();
        const result = await run<T>();
        if (first && hooks.after && result.meta.changes === 1) await hooks.after();
        return result;
      };
      return bound;
    };
    return stmt;
  });
  return () => spy.mockRestore();
}

/** この仕組みで受けた停止（状態の行と、届いた版つきの停止の行）を置く。 */
export function seedStop(input: { store?: string; account?: string; service?: Service; until: number; version?: number; createdAt?: number }) {
  const version = input.version ?? 1;
  const store = input.store ?? 'store-shibuya';
  const service = input.service ?? 'demaecan';
  seedState({ store, account: input.account, service, status: 'stopped', until: input.until, version });
  const startedMs = nextMs();
  insertOp({ id: `${store}-${service}-stop-${version}`, store, account: input.account, service, action: 'intake_stop', status: 'succeeded', reach: 'delivered',
    target: version, until: input.until, startedMs, completedMs: startedMs + 1, createdAt: input.createdAt ?? NOW_SEC - 60 });
}

/** 台帳のどの行の送り始め・返事よりも後の時刻（置いた行どうしが時間で重ならないように）。 */
function nextMs(): number {
  const row = testDb.raw.prepare(`SELECT COALESCE(MAX(MAX(COALESCE(started_at_ms, 0)), MAX(COALESCE(completed_at_ms, 0))), 0) AS last FROM rt_delivery_dispatches`).get() as { last: number };
  return row.last + 10;
}

/** 自動の再開の行（今の停止の期限を「どの停止への再開か」として持つ）を置く。 */
export function insertAutoResume(input: { id: string; until: number; status: string; reach: string | null; target?: number; createdAt?: number; errorCode?: string; startedMs?: number; completedMs?: number | null }) {
  const startedMs = input.startedMs ?? nextMs();
  insertOp({ id: input.id, action: 'intake_resume', status: input.status, reach: input.reach, target: input.target ?? 2, until: input.until,
    startedMs, completedMs: input.completedMs === undefined ? startedMs + 5 : input.completedMs, createdAt: input.createdAt });
  if (input.errorCode) testDb.raw.prepare('UPDATE rt_delivery_dispatches SET error_code = ? WHERE id = ?').run(input.errorCode, input.id);
}
