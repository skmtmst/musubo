/** 出前館・ロケットナウの注文の操作は、結果が分からない時に普通の操作で送り直さない。実 SQLite で印と版を確かめ、外部通信だけを差し替える。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { restaurantDelivery } from './restaurant-delivery.js';

const TENANT = '00000000-0000-4000-8000-000000000001';
const NOW = new Date('2026-10-09T03:00:00.000Z');
const NOW_SEC = Math.floor(NOW.getTime() / 1000);
const CANCEL_CONFIRM_TOKEN = 'delivery-order-cancel';
/** サービスが返してくる自由文。台帳にも画面にも出てはいけない。 */
const PROVIDER_FREE_TEXT = 'merchant token expired for partner store 99812';
let testDb: SqliteD1;
let env: Env['Bindings'];
let deliveryCalls: Array<{ url: string; init?: RequestInit }>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  testDb = createTestD1({ loginPolicy: 'off' });
  testDb.raw.prepare(`UPDATE tenants SET feature_packs = '["restaurant"]' WHERE id = ?`).run(TENANT);
  testDb.raw.prepare(`INSERT INTO line_accounts
    (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id)
    VALUES ('account-2', 'ch-account-2', '渋谷店', 'token', 'secret', 1, ?)`).run(TENANT);
  testDb.raw.prepare(`INSERT INTO rt_organizations (id, account_id, tenant_id, name)
    VALUES ('org-1', 'account-2', ?, '飲食店LAB')`).run(TENANT);
  testDb.raw.prepare(`INSERT INTO rt_stores
    (id, organization_id, name, code, area, capacity, status, line_account_id)
    VALUES ('store-shibuya', 'org-1', 'こもれび食堂 渋谷店', 'SHIBUYA', '東京', 20, 'active', 'account-2')`).run();
  deliveryCalls = [];
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Unexpected external request'); }));
  env = {
    DB: testDb.db,
    DEPLOY_ENV: 'test',
    RESTAURANT_TEST_ENABLED: 'true',
    RT_DELIVERY_SEND_ENABLED: 'true',
    RT_DELIVERY_DEMAECAN_API_BASE_URL: 'https://demaecan.example.test',
    RT_DELIVERY_DEMAECAN_API_TOKEN: 'demaecan-token',
  } as unknown as Env['Bindings'];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  testDb.raw.close();
});

function seedOrder(overrides: { status?: string; service?: string; version?: number } = {}): void {
  testDb.raw.prepare(`INSERT INTO rt_delivery_orders
    (id, account_id, store_id, service, external_order_id, order_number, status,
     total_amount, currency, item_count, pickup_method, wanted_at, urgency,
     received_at, version, created_at, updated_at)
    VALUES ('order-1', 'account-2', 'store-shibuya', ?, 'DM-order-1', '#DM-order-1', ?,
      3200, 'JPY', 2, '配達', ?, 'normal', ?, ?, ?, ?)`)
    .run(overrides.service ?? 'demaecan', overrides.status ?? 'new', NOW_SEC + 1800,
      NOW_SEC - 60, overrides.version ?? 1, NOW_SEC - 60, NOW_SEC - 60);
}
function dispatchRows(): Array<Record<string, unknown>> {
  return testDb.raw.prepare('SELECT * FROM rt_delivery_dispatches ORDER BY created_at, id').all() as Array<Record<string, unknown>>;
}
function auditRows(): Array<Record<string, unknown>> {
  return testDb.raw.prepare("SELECT * FROM audit_events WHERE action = 'restaurant.delivery.order.confirm_result'").all() as Array<Record<string, unknown>>;
}
/** 注文と送信の記録の全部。409 の前後で1行も変わっていないことを比べる。 */
function snapshot(): string {
  return JSON.stringify([
    testDb.raw.prepare('SELECT * FROM rt_delivery_orders ORDER BY id').all(),
    testDb.raw.prepare('SELECT * FROM rt_delivery_dispatches ORDER BY id').all(),
  ]);
}
function orderRow(): Record<string, unknown> | undefined {
  return testDb.raw.prepare("SELECT * FROM rt_delivery_orders WHERE id = 'order-1'").get() as Record<string, unknown> | undefined;
}
/** 上流の認証は重ねず、登録済みの route へ利用者を渡して呼ぶ。 */
function call(path: string, init: { body: unknown; confirm?: string; role?: 'owner' | 'admin' | 'staff' }) {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => {
    c.set('staff', { id: `${init.role ?? 'owner'}-1`, name: '運営', role: init.role ?? 'owner', readOnly: false, tenantId: TENANT });
    return next();
  });
  app.route('/', restaurantDelivery);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (init.confirm !== undefined) headers['x-confirm-irreversible'] = init.confirm;
  return app.request(`${path}?account_id=account-2`, { method: 'POST', headers, body: JSON.stringify(init.body) }, env);
}

describe('結果が分からない送信は普通の操作で送り直さない（出前館・ロケットナウ）', () => {
  /** 外部への送信をその場で差し替える。返す値か投げる例外を指定する。 */
  function external(respond: () => Promise<Response>): void {
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      deliveryCalls.push({ url, init });
      return respond();
    }));
  }
  const ok = async () => new Response('{}', { status: 200 });
  const timeout = async (): Promise<Response> => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); };
  const network = async (): Promise<Response> => { throw new TypeError('fetch failed'); };
  const status = (code: number) => async () => new Response(JSON.stringify({ message: PROVIDER_FREE_TEXT }), { status: code });
  const accept = (body: Record<string, unknown> = { expectedVersion: 1 }) =>
    call('/api/restaurant-test/delivery/orders/order-1/accept', { body });

  for (const [name, respond] of [
    ['時間切れ', timeout],
    ['通信失敗', network],
    ['相手の 500', status(500)],
    ['相手の 503', status(503)],
    ['相手の 408', status(408)],
  ] as const) {
    it(`${name}の後は「確認できない」で返し、同じ注文をもう一度押しても外へ出さない`, async () => {
      seedOrder({ status: 'new', version: 1 });
      external(respond);
      const first = await accept();
      expect(first.status).toBe(409);
      const body = await first.json() as Record<string, unknown>;
      expect(body).toMatchObject({ success: false, code: 'delivery_result_unknown', outcome: 'unknown', retryable: false });
      // 今回の送信で分からなくなった（前からの印ではない）。確かめる印の id も返す。
      const firstMark = dispatchRows()[0];
      expect(body.data).toEqual({
        outcome: 'unknown', alreadyPending: false,
        pendingResult: { id: firstMark?.id, action: 'accept', state: 'unknown', since: NOW.toISOString() },
      });
      expect(String(body.error)).toContain('出前館');
      expect(JSON.stringify(body)).not.toContain(PROVIDER_FREE_TEXT);
      expect(dispatchRows()).toHaveLength(1);
      expect(dispatchRows()[0]).toMatchObject({ status: 'pending', error_code: 'delivery_result_unknown', action: 'accept' });
      expect(orderRow()).toMatchObject({ status: 'new', version: 1 });
      // 送信中の線（60秒）より後に押し直しても、外へは出ない。
      vi.setSystemTime(new Date(NOW.getTime() + 60_000));
      external(ok);
      const again = await accept();
      expect(again.status).toBe(409);
      // 前から残っている印で止まった（この要求では外へ送っていない）と分かる。
      expect(await again.json()).toMatchObject({
        code: 'delivery_result_unknown', outcome: 'unknown',
        data: { outcome: 'unknown', alreadyPending: true, pendingResult: { id: firstMark?.id, state: 'unknown' } },
      });
      expect(deliveryCalls).toHaveLength(1);
      expect(orderRow()).toMatchObject({ status: 'new', version: 1 });
    });
  }

  it('結果が分からない間は、断る・キャンセルなどほかの操作も外へ出さない', async () => {
    seedOrder({ status: 'new', version: 1 });
    external(timeout);
    expect((await accept()).status).toBe(409);
    vi.setSystemTime(new Date(NOW.getTime() + 60_000));
    external(ok);
    const reject = await call('/api/restaurant-test/delivery/orders/order-1/reject', { body: { expectedVersion: 1 } });
    expect(reject.status).toBe(409);
    expect(await reject.json()).toMatchObject({ code: 'delivery_result_unknown', outcome: 'unknown' });
    const cancel = await call('/api/restaurant-test/delivery/orders/order-1/cancel', {
      body: { reason_code: 'out_of_stock', expectedVersion: 1 }, confirm: CANCEL_CONFIRM_TOKEN,
    });
    expect(cancel.status).toBe(409);
    expect(deliveryCalls).toHaveLength(1);
  });

  it('注文の版が後から変わっても、結果が分からない操作が残る注文は外へ出さない', async () => {
    seedOrder({ status: 'new', version: 1 });
    external(timeout);
    expect((await accept()).status).toBe(409);
    testDb.raw.prepare("UPDATE rt_delivery_orders SET version = 2 WHERE id = 'order-1'").run();
    vi.setSystemTime(new Date(NOW.getTime() + 60_000));
    external(ok);
    const again = await accept({ expectedVersion: 2 });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ code: 'delivery_result_unknown' });
    expect(deliveryCalls).toHaveLength(1);
  });

  it('外へ出た後、記録の途中で処理が切れた注文も「確認できない」として送り直さない', async () => {
    seedOrder({ status: 'new', version: 1 });
    // 送信を始めた印だけが残り、結果を書く前に処理が消えた状態。
    testDb.raw.prepare(`INSERT INTO rt_delivery_dispatches
      (id, account_id, store_id, service, action, target_kind, target_id, status, error_code, attempts,
       requested_at, created_at, updated_at)
      VALUES ('cut-1', 'account-2', 'store-shibuya', 'demaecan', 'accept', 'order', 'order-1', 'pending',
       'delivery_send_started', 1, ?, ?, ?)`).run(NOW_SEC - 600, NOW_SEC - 600, NOW_SEC - 600);
    external(ok);
    const response = await accept();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'delivery_result_unknown', outcome: 'unknown' });
    expect(deliveryCalls).toHaveLength(0);
  });

  it('外で受け付けられた直後に注文がほかで変わったら、成功にも失敗にもせず「確認できない」で残す', async () => {
    seedOrder({ status: 'new', version: 1 });
    external(async () => {
      testDb.raw.prepare("UPDATE rt_delivery_orders SET version = 2 WHERE id = 'order-1'").run();
      return new Response('{}', { status: 200 });
    });
    const response = await accept();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'delivery_result_unknown', outcome: 'unknown' });
    expect(dispatchRows()[0]).toMatchObject({ status: 'pending', error_code: 'delivery_result_unknown' });
    expect(orderRow()).toMatchObject({ status: 'new', version: 2 });
  });

  for (const [name, code, expected] of [
    ['はっきり断られた（400）', 400, 'delivery_rejected'],
    ['処理できないと返された（422）', 422, 'delivery_rejected'],
    ['混み合いで受け付けられなかった（429）', 429, 'delivery_rate_limited'],
    ['認証が通らなかった（401）', 401, 'delivery_authentication_failed'],
  ] as const) {
    it(`${name}時は「失敗」で返し、押し直せば送れる`, async () => {
      seedOrder({ status: 'new', version: 1 });
      external(status(code));
      const first = await accept();
      expect(await first.json()).toMatchObject({ success: false, code: expected, outcome: 'failed' });
      expect(orderRow()).toMatchObject({ status: 'new', version: 1 });
      external(ok);
      const again = await accept();
      expect(again.status).toBe(200);
      expect(deliveryCalls).toHaveLength(2);
      expect(orderRow()).toMatchObject({ status: 'cooking', version: 2 });
    });
  }

  it('送信が止められている環境で断った分は送っていないので、設定後に押し直せる', async () => {
    seedOrder({ status: 'new', version: 1 });
    env = { ...env, RT_DELIVERY_SEND_ENABLED: 'false' } as Env['Bindings'];
    const first = await accept();
    expect(await first.json()).toMatchObject({ code: 'delivery_send_disabled', outcome: 'failed' });
    env = { ...env, RT_DELIVERY_SEND_ENABLED: 'true' } as Env['Bindings'];
    external(ok);
    expect((await accept()).status).toBe(200);
    expect(deliveryCalls).toHaveLength(1);
  });

  it('同時に2人が押しても、外へ出るのは1回だけ', async () => {
    seedOrder({ status: 'new', version: 1 });
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    external(async () => { await gate; return new Response('{}', { status: 200 }); });
    const first = accept();
    const second = accept();
    // 先に届いた方が外へ出るのを待つ間に、もう1人の押しが決着する。
    await vi.waitFor(() => expect(deliveryCalls.length).toBeGreaterThanOrEqual(1));
    const late = await second;
    release();
    const early = await first;
    const statuses = [early.status, late.status].sort();
    expect(statuses).toEqual([200, 409]);
    expect(await late.json()).toMatchObject({
      code: 'delivery_order_in_progress', outcome: 'in_progress',
      data: { outcome: 'in_progress', alreadyPending: true, pendingResult: { action: 'accept', state: 'in_progress' } },
    });
    expect(deliveryCalls).toHaveLength(1);
    expect(orderRow()).toMatchObject({ status: 'cooking', version: 2 });
  });

  it('同時に2人が押し、2人とも「印なし」を読んだ後でも、印を書けた1人だけが外へ出す', async () => {
    seedOrder({ status: 'new', version: 1 });
    // 先読みは通った直後に、ほかの端末が印を書いた状態を作る（印を書く文の直前に割り込む）。
    const original = testDb.db.prepare.bind(testDb.db);
    let fired = false;
    const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
      if (!fired && sql.startsWith('INSERT INTO rt_delivery_dispatches')) {
        fired = true;
        testDb.raw.prepare(`INSERT INTO rt_delivery_dispatches
          (id, account_id, store_id, service, action, target_kind, target_id, status, error_code, attempts,
           requested_at, created_at, updated_at)
          VALUES ('other-1', 'account-2', 'store-shibuya', 'demaecan', 'accept', 'order', 'order-1', 'pending',
           'delivery_send_started', 1, ?, ?, ?)`).run(NOW_SEC, NOW_SEC, NOW_SEC);
      }
      return original(sql);
    });
    try {
      external(ok);
      const response = await accept();
      expect(fired).toBe(true);
      expect(response.status).toBe(409);
      // 先読みでは印が無かったが、印を書く文で負けた。この要求は外へ送っていないので alreadyPending。
      expect(await response.json()).toMatchObject({
        code: 'delivery_order_in_progress', outcome: 'in_progress',
        data: { outcome: 'in_progress', alreadyPending: true, pendingResult: { id: 'other-1', state: 'in_progress' } },
      });
      expect(deliveryCalls).toHaveLength(0);
      expect(dispatchRows()).toHaveLength(1);
      expect(orderRow()).toMatchObject({ status: 'new', version: 1 });
    } finally { spy.mockRestore(); }
  });

  it('外で受け付けられた後、印がほかで閉じられていたら注文を進めない', async () => {
    seedOrder({ status: 'new', version: 1 });
    // 結果を書く直前に、送信の印がほかで閉じられた状態を作る。
    const original = testDb.db.prepare.bind(testDb.db);
    let fired = false;
    const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
      if (!fired && sql.startsWith('UPDATE rt_delivery_orders SET')) {
        fired = true;
        testDb.raw.prepare("UPDATE rt_delivery_dispatches SET status = 'failed' WHERE status = 'pending'").run();
      }
      return original(sql);
    });
    try {
      external(ok);
      const response = await accept();
      expect(fired).toBe(true);
      expect(response.status).toBe(409);
      expect(orderRow()).toMatchObject({ status: 'new', version: 1 });
      expect(deliveryCalls).toHaveLength(1);
    } finally { spy.mockRestore(); }
  });

  it('外で受け付けられた後、印の版がほかで変わっていたら注文を進めず「確認できない」で残す', async () => {
    seedOrder({ status: 'new', version: 1 });
    const original = testDb.db.prepare.bind(testDb.db);
    let fired = false;
    const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
      if (!fired && sql.startsWith('UPDATE rt_delivery_orders SET')) {
        fired = true;
        testDb.raw.prepare("UPDATE rt_delivery_dispatches SET version = version + 1 WHERE status = 'pending'").run();
      }
      return original(sql);
    });
    try {
      external(ok);
      const response = await accept();
      expect(fired).toBe(true);
      expect(response.status).toBe(409);
      expect(orderRow()).toMatchObject({ status: 'new', version: 1 });
      expect(dispatchRows()).toEqual([expect.objectContaining({ status: 'pending', error_code: 'delivery_result_unknown' })]);
    } finally { spy.mockRestore(); }
  });

  it('試した数は実際に外へ出た回数にそろえる', async () => {
    const attemptsAfter = async (respond: () => Promise<Response>, sendEnabled = 'true') => {
      testDb.raw.prepare('DELETE FROM rt_delivery_dispatches').run();
      testDb.raw.prepare('DELETE FROM rt_delivery_orders').run();
      seedOrder({ status: 'new', version: 1 });
      env = { ...env, RT_DELIVERY_SEND_ENABLED: sendEnabled } as Env['Bindings'];
      external(respond);
      await accept();
      return dispatchRows()[0]?.attempts;
    };
    expect(await attemptsAfter(ok)).toBe(1);
    expect(await attemptsAfter(status(400))).toBe(1);
    expect(await attemptsAfter(timeout)).toBe(1);
    expect(await attemptsAfter(ok, 'false')).toBe(0);
  });

  it('ロケットナウでも同じに止める', async () => {
    env = { ...env, RT_DELIVERY_ROCKETNOW_API_BASE_URL: 'https://rocketnow.example.test', RT_DELIVERY_ROCKETNOW_API_TOKEN: 'rn-token' } as Env['Bindings'];
    seedOrder({ status: 'cooking', version: 1, service: 'rocketnow' });
    external(timeout);
    const first = await call('/api/restaurant-test/delivery/orders/order-1/ready', { body: { expectedVersion: 1 } });
    expect(first.status).toBe(409);
    const body = await first.json() as Record<string, unknown>;
    expect(body).toMatchObject({ code: 'delivery_result_unknown', outcome: 'unknown' });
    expect(String(body.error)).toContain('ロケットナウ');
    vi.setSystemTime(new Date(NOW.getTime() + 60_000));
    external(ok);
    expect((await call('/api/restaurant-test/delivery/orders/order-1/ready', { body: { expectedVersion: 1 } })).status).toBe(409);
    expect(deliveryCalls).toHaveLength(1);
  });

  describe('相手の画面で確かめた後に進める', () => {
    const CONFIRM_RESULT = 'delivery-order-confirm-result';
    /** 画面が見ている送信の印（いちばん新しい確かめ待ち）。一覧・詳細の pendingResult.id と同じ。 */
    const pendingId = (): string | null => (testDb.raw.prepare(`SELECT id FROM rt_delivery_dispatches
        WHERE target_id = 'order-1' AND status = 'pending' ORDER BY updated_at DESC, id DESC LIMIT 1`).get() as { id: string } | undefined)?.id ?? null;
    const confirm = (body: Record<string, unknown>) =>
      call('/api/restaurant-test/delivery/orders/order-1/confirm-result', {
        body: 'expectedPendingId' in body ? body : { ...body, expectedPendingId: pendingId() ?? 'none' }, confirm: CONFIRM_RESULT,
      });

    async function unknownAccept(): Promise<void> {
      seedOrder({ status: 'new', version: 1 });
      external(timeout);
      expect((await accept()).status).toBe(409);
      vi.setSystemTime(new Date(NOW.getTime() + 60_000));
      external(ok);
    }

    it('「受け付けられていた」を選ぶと、外へ送らずに注文を進める', async () => {
      await unknownAccept();
      const response = await confirm({ expectedVersion: 1, outcome: 'applied' });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ success: true, order: { id: 'order-1', status: 'cooking' } });
      expect(deliveryCalls).toHaveLength(1);
      expect(orderRow()).toMatchObject({ status: 'cooking', version: 2 });
      expect(dispatchRows()[0]).toMatchObject({ status: 'succeeded', error_code: 'delivery_confirmed_applied' });
    });

    it('「受け付けられていなかった」を選ぶと、もう一度押して送れる', async () => {
      await unknownAccept();
      const response = await confirm({ expectedVersion: 1, outcome: 'not_applied' });
      expect(response.status).toBe(200);
      // 状態はそのまま、版だけ1つ進む（Uber と同じく、押し直しは新しい版で受ける）。
      expect(await response.json()).toMatchObject({ orderChanged: false, order: { status: 'new', version: 2 } });
      expect(orderRow()).toMatchObject({ status: 'new', version: 2 });
      expect(dispatchRows()[0]).toMatchObject({ status: 'failed', error_code: 'delivery_confirmed_not_applied' });
      expect((await accept({ expectedVersion: 1 })).status).toBe(409);
      expect((await accept({ expectedVersion: 2 })).status).toBe(200);
      expect(deliveryCalls).toHaveLength(2);
    });

    it('送っている途中（60秒未満）は確かめの記録を受け付けない', async () => {
      seedOrder({ status: 'new', version: 1 });
      // ほかの端末が10秒前に送り始め、まだ結果を待っている状態。
      testDb.raw.prepare(`INSERT INTO rt_delivery_dispatches
        (id, account_id, store_id, service, action, target_kind, target_id, status, error_code, attempts,
         requested_at, created_at, updated_at)
        VALUES ('busy-1', 'account-2', 'store-shibuya', 'demaecan', 'accept', 'order', 'order-1', 'pending',
         'delivery_send_started', 1, ?, ?, ?)`).run(NOW_SEC - 10, NOW_SEC - 10, NOW_SEC - 10);
      const response = await confirm({ expectedVersion: 1, outcome: 'not_applied' });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: 'delivery_order_in_progress' });
    });

    it('確かめることが無い注文・違う版・違う選び方は断る', async () => {
      seedOrder({ status: 'new', version: 1 });
      expect((await confirm({ expectedVersion: 1, outcome: 'applied' })).status).toBe(409);
      await (async () => {
        external(timeout);
        expect((await accept()).status).toBe(409);
        vi.setSystemTime(new Date(NOW.getTime() + 60_000));
      })();
      expect((await confirm({ expectedVersion: 2, outcome: 'applied' })).status).toBe(409);
      expect((await confirm({ expectedVersion: 1, outcome: 'maybe' })).status).toBe(400);
      expect(orderRow()).toMatchObject({ status: 'new', version: 1 });
    });

    it('取り消せない操作の確認なしでは記録しない', async () => {
      await unknownAccept();
      const response = await call('/api/restaurant-test/delivery/orders/order-1/confirm-result', {
        body: { expectedVersion: 1, expectedPendingId: pendingId(), outcome: 'applied' },
      });
      expect(response.status).toBe(428);
      expect(orderRow()).toMatchObject({ status: 'new', version: 1 });
      expect(dispatchRows()[0]).toMatchObject({ status: 'pending', error_code: 'delivery_result_unknown' });
    });

    it('取り消しの結果を「受け付けられていた」にするときは理由を求め、理由つきで進める', async () => {
      seedOrder({ status: 'cooking', version: 2 });
      external(timeout);
      expect((await call('/api/restaurant-test/delivery/orders/order-1/cancel', {
        body: { expectedVersion: 2, reason_code: 'store_busy' }, confirm: CANCEL_CONFIRM_TOKEN,
      })).status).toBe(409);
      vi.setSystemTime(new Date(NOW.getTime() + 60_000));
      expect((await confirm({ expectedVersion: 2, outcome: 'applied' })).status).toBe(400);
      const response = await confirm({ expectedVersion: 2, outcome: 'applied', reason_code: 'store_busy' });
      expect(response.status).toBe(200);
      expect(orderRow()).toMatchObject({ status: 'canceled', version: 3, cancel_reason_code: 'store_busy', canceled_by: 'store' });
      expect(deliveryCalls).toHaveLength(1);
    });

    it('記録の直前に注文がほかで変わったら、送信の印を成功にしない', async () => {
      await unknownAccept();
      const original = testDb.db.prepare.bind(testDb.db);
      let fired = false;
      const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
        if (!fired && sql.startsWith('UPDATE rt_delivery_orders SET')) {
          fired = true;
          testDb.raw.prepare("UPDATE rt_delivery_orders SET version = 2 WHERE id = 'order-1'").run();
        }
        return original(sql);
      });
      try {
        const response = await confirm({ expectedVersion: 1, outcome: 'applied' });
        expect(fired).toBe(true);
        expect(response.status).toBe(409);
        expect(orderRow()).toMatchObject({ status: 'new', version: 2 });
        expect(dispatchRows()[0]).toMatchObject({ status: 'pending', error_code: 'delivery_result_unknown' });
      } finally { spy.mockRestore(); }
    });

    for (const [name, moved] of [['相手から取り消しが届いた', 'canceled'], ['ほかの道で先へ進んだ', 'cooking']] as const) {
      it(`${name}注文でも「受け付けられていた」を事実どおり記録して印だけ閉じ、注文は巻き戻さない`, async () => {
        await unknownAccept();
        testDb.raw.prepare('UPDATE rt_delivery_orders SET status = ?, version = 2 WHERE id = ?').run(moved, 'order-1');
        const response = await confirm({ expectedVersion: 2, outcome: 'applied' });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ success: true, orderChanged: false, order: { status: moved } });
        expect(orderRow()).toMatchObject({ status: moved, version: 2 });
        expect(dispatchRows()).toEqual([expect.objectContaining({ status: 'succeeded', error_code: 'delivery_confirmed_applied' })]);
        expect(deliveryCalls).toHaveLength(1);
      });
    }

    it('印だけ閉じる記録でも、読んだ後に注文がほかで変わったら1行も書かずに 409 を返す', async () => {
      await unknownAccept();
      testDb.raw.prepare("UPDATE rt_delivery_orders SET status = 'canceled', version = 2 WHERE id = 'order-1'").run();
      const original = testDb.db.prepare.bind(testDb.db);
      let before = '';
      const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
        if (!before && sql.startsWith('UPDATE rt_delivery_dispatches')) {
          testDb.raw.prepare("UPDATE rt_delivery_orders SET version = 3 WHERE id = 'order-1'").run();
          before = snapshot();
        }
        return original(sql);
      });
      try {
        const response = await confirm({ expectedVersion: 2, outcome: 'applied' });
        expect(before).not.toBe('');
        expect(response.status).toBe(409);
        expect(snapshot()).toBe(before);
      } finally { spy.mockRestore(); }
    });

    it('同じ注文に印が複数残っていても、1回の確かめで全部閉じて次の操作へ進める', async () => {
      seedOrder({ status: 'new', version: 1 });
      for (const [id, at] of [['old-1', NOW_SEC - 900], ['old-2', NOW_SEC - 600]] as const) {
        testDb.raw.prepare(`INSERT INTO rt_delivery_dispatches
          (id, account_id, store_id, service, action, target_kind, target_id, status, error_code, attempts,
           requested_at, created_at, updated_at)
          VALUES (?, 'account-2', 'store-shibuya', 'demaecan', 'accept', 'order', 'order-1', 'pending',
           'delivery_result_unknown', 1, ?, ?, ?)`).run(id, at, at, at);
      }
      const response = await confirm({ expectedVersion: 1, outcome: 'applied' });
      expect(response.status).toBe(200);
      expect(orderRow()).toMatchObject({ status: 'cooking', version: 2 });
      expect(dispatchRows().map((row) => [row.id, row.status, row.error_code])).toEqual([
        ['old-1', 'succeeded', 'delivery_confirmed_applied'],
        ['old-2', 'succeeded', 'delivery_confirmed_applied'],
      ]);
      external(ok);
      expect((await call('/api/restaurant-test/delivery/orders/order-1/ready', { body: { expectedVersion: 2 } })).status).toBe(200);
      expect(deliveryCalls).toHaveLength(1);
    });

    /** 古い「受け付け」と新しい「断る」が、どちらも結果不明のまま残っている注文（この仕組みより前の記録など）。 */
    function seedAcceptThenReject(): void {
      seedOrder({ status: 'new', version: 1 });
      for (const [id, action, at] of [['old-accept', 'accept', NOW_SEC - 900], ['new-reject', 'reject', NOW_SEC - 600]] as const) {
        testDb.raw.prepare(`INSERT INTO rt_delivery_dispatches
          (id, account_id, store_id, service, action, target_kind, target_id, status, error_code, attempts,
           requested_at, created_at, updated_at)
          VALUES (?, 'account-2', 'store-shibuya', 'demaecan', ?, 'order', 'order-1', 'pending',
           'delivery_result_unknown', 1, ?, ?, ?)`).run(id, action, at, at, at);
      }
    }

    it('「通っていなかった」は同じ操作の印だけを閉じ、別の操作の印は結果不明のまま残して次に確かめてもらう', async () => {
      seedAcceptThenReject();
      const response = await confirm({ expectedVersion: 1, expectedPendingId: 'new-reject', outcome: 'not_applied' });
      expect(response.status).toBe(200);
      // 返事に残っている印を載せる。画面は「もう一度操作できます」ではなく、続けてこの印を確かめてもらう。
      expect(await response.json()).toMatchObject({
        orderChanged: false,
        order: { status: 'new', version: 2 },
        pendingResult: { id: 'old-accept', action: 'accept', state: 'unknown' },
      });
      expect(dispatchRows().map((row) => [row.id, row.status, row.error_code])).toEqual([
        ['old-accept', 'pending', 'delivery_result_unknown'],
        ['new-reject', 'failed', 'delivery_confirmed_not_applied'],
      ]);
      // 残りの印がある間は、押し直しても外へ出さない。
      external(ok);
      const again = await accept({ expectedVersion: 2 });
      expect(again.status).toBe(409);
      expect(await again.json()).toMatchObject({ data: { outcome: 'unknown', alreadyPending: true, pendingResult: { id: 'old-accept' } } });
      expect(deliveryCalls).toHaveLength(0);
      // 残った古い印の id で続けて記録できる。これも通っていなかったなら、印が無くなり、普通に送れるようになる。
      const next = await confirm({ expectedVersion: 2, expectedPendingId: 'old-accept', outcome: 'not_applied' });
      expect(next.status).toBe(200);
      expect(await next.json()).toMatchObject({ order: { status: 'new', version: 3 }, pendingResult: null });
      expect((await accept({ expectedVersion: 3 })).status).toBe(200);
      expect(deliveryCalls).toHaveLength(1);
      expect(orderRow()).toMatchObject({ status: 'cooking', version: 4 });
    });

    it('記録の後に残りの印を読み直せなかった時は、pendingResult を返さない（「残りなし」とは言わない）', async () => {
      seedAcceptThenReject();
      const original = testDb.db.prepare.bind(testDb.db);
      const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
        if (sql.includes('d.requested_at')) throw new Error('read failed');
        return original(sql);
      });
      try {
        const response = await confirm({ expectedVersion: 1, expectedPendingId: 'new-reject', outcome: 'not_applied' });
        expect(response.status).toBe(200);
        const body = await response.json() as Record<string, unknown>;
        expect(body).toMatchObject({ success: true, order: { version: 2 } });
        expect('pendingResult' in body).toBe(false);
      } finally { spy.mockRestore(); }
      expect(dispatchRows().find((row) => row.id === 'old-accept')).toMatchObject({ status: 'pending' });
    });

    it('「通っていた」はほかの操作の印も閉じるが、「通っていなかった」とは書かず、後の結果で決まったと残す', async () => {
      seedAcceptThenReject();
      const response = await confirm({ expectedVersion: 1, expectedPendingId: 'new-reject', outcome: 'applied' });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ orderChanged: true, order: { status: 'rejected' }, pendingResult: null });
      expect(dispatchRows().map((row) => [row.id, row.status, row.error_code])).toEqual([
        ['old-accept', 'succeeded', 'delivery_confirmed_superseded'],
        ['new-reject', 'succeeded', 'delivery_confirmed_applied'],
      ]);
    });

    it('読んだ後に印の版が変わったら、注文も印も1行も書かずに 409 を返す', async () => {
      await unknownAccept();
      const original = testDb.db.prepare.bind(testDb.db);
      let before = '';
      const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
        if (!before && sql.startsWith('UPDATE rt_delivery_orders SET')) {
          // 状態は pending のまま、印の版と更新時刻だけがほかで進んだ状態（遅れて届いた書き込みなど）。
          testDb.raw.prepare("UPDATE rt_delivery_dispatches SET version = version + 1, updated_at = updated_at + 1 WHERE status = 'pending'").run();
          before = snapshot();
        }
        return original(sql);
      });
      try {
        const response = await confirm({ expectedVersion: 1, outcome: 'applied' });
        expect(before).not.toBe('');
        expect(response.status).toBe(409);
        expect(snapshot()).toBe(before);
        expect(orderRow()).toMatchObject({ status: 'new', version: 1 });
      } finally { spy.mockRestore(); }
    });

    it('オーナーに加えて管理者も記録でき、結果・操作・誰が・いつを監査に残す（お客さまの情報は入れない）', async () => {
      await unknownAccept();
      const response = await call('/api/restaurant-test/delivery/orders/order-1/confirm-result', {
        body: { expectedVersion: 1, expectedPendingId: pendingId(), outcome: 'not_applied' }, role: 'admin', confirm: CONFIRM_RESULT,
      });
      expect(response.status).toBe(200);
      await vi.waitFor(() => expect(auditRows()).toHaveLength(1));
      const [audit] = auditRows();
      expect(audit).toMatchObject({ action: 'restaurant.delivery.order.confirm_result', actor_principal_id: 'admin-1', actor_role: 'admin', result: 'success', target_id: 'order-1' });
      expect(JSON.parse(String(audit?.after_json))).toEqual({ outcome: 'not_applied', action: 'accept', orderChanged: false, confirmedAt: new Date((NOW_SEC + 60) * 1000).toISOString() });
      expect(audit?.created_at).toBeTruthy();
      expect(String(audit?.after_json)).not.toContain('DM-order-1');
    });

    it('画面が見ていた送信の印を送らない記録は受け付けない', async () => {
      await unknownAccept();
      const before = snapshot();
      const response = await confirm({ expectedVersion: 1, outcome: 'applied', expectedPendingId: undefined });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'PENDING_ID_REQUIRED' });
      expect(snapshot()).toBe(before);
    });

    it('画面を開いた後に別の送信の印へ変わっていたら、1行も書かずに STALE_PENDING を返す', async () => {
      await unknownAccept();
      const seen = pendingId();
      // 画面を開いた後に、ほかの端末の送信で新しい印ができた（前の印は閉じた）。
      testDb.raw.prepare(`UPDATE rt_delivery_dispatches SET status = 'failed' WHERE id = ?`).run(seen);
      testDb.raw.prepare(`INSERT INTO rt_delivery_dispatches
        (id, account_id, store_id, service, action, target_kind, target_id, status, error_code, attempts,
         requested_at, created_at, updated_at)
        VALUES ('newer-1', 'account-2', 'store-shibuya', 'demaecan', 'accept', 'order', 'order-1', 'pending',
         'delivery_result_unknown', 1, ?, ?, ?)`).run(NOW_SEC - 120, NOW_SEC - 120, NOW_SEC - 120);
      const before = snapshot();
      const response = await confirm({ expectedVersion: 1, outcome: 'applied', expectedPendingId: seen });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: 'STALE_PENDING' });
      expect(snapshot()).toBe(before);
      expect(orderRow()).toMatchObject({ status: 'new', version: 1 });
    });

    it('担当者（staff）は確かめの記録をできない', async () => {
      await unknownAccept();
      const response = await call('/api/restaurant-test/delivery/orders/order-1/confirm-result', {
        body: { expectedVersion: 1, expectedPendingId: pendingId(), outcome: 'applied' }, role: 'staff', confirm: CONFIRM_RESULT,
      });
      expect(response.status).toBe(403);
      expect(orderRow()).toMatchObject({ status: 'new', version: 1 });
    });
  });
});
