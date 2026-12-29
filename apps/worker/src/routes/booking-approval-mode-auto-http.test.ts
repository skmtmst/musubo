/**
 * 予約のルール「お店が承認してから確定する」(approvalMode) の route 試験。
 *
 * 実 SQLite（bootstrap.sql）＋実 route/DB で通し、外部だけを置き換える。
 * - LINE idToken 検証は fetch stub
 * - 空き枠計算 getAvailability だけ mock（要求 instant と一致する候補を返す）
 * - Google 同期は未接続店舗なので skipped（外部呼び出しなし）
 * - LINE 送信は代役で数え、waitUntil の完了を待ってから DB を閉じる。
 *
 * 見ること:
 * 1. manual の店は今までどおり requested で作られる
 * 2. automatic の店は未承認を通さず confirmed＋decided_at になる
 * 3. automatic の店は確定の付随物（前日・当日のお知らせ・カレンダー台帳）がそろう
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import Database from 'better-sqlite3';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { sendBookingNotification } from '../features/booking/booking-notifier.js';
import { cancelByTrigger } from '../services/reminder-trigger.js';
import { runExpirer } from '../features/booking/booking-expirer.js';
import type { Env } from '../worker-env.js';

vi.mock('../services/account-access.js', () => ({
  canAccessAllLineAccounts: vi.fn(async () => true),
}));

const availabilityMocks = vi.hoisted(() => ({
  getAvailability: vi.fn(),
}));
vi.mock('../services/availability.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/availability.js')>()),
  ...availabilityMocks,
}));

vi.mock('../features/booking/booking-notifier.js', async original => ({
  ...await original<typeof import('../features/booking/booking-notifier.js')>(),
  sendBookingNotification: vi.fn(async () => {}),
}));
vi.mock('../services/reminder-trigger.js', async original => ({
  ...await original<typeof import('../services/reminder-trigger.js')>(),
  cancelByTrigger: vi.fn((...args: Parameters<typeof cancelByTrigger>) => original<typeof import('../services/reminder-trigger.js')>().then(module => module.cancelByTrigger(...args))),
}));

const { bookingPayments } = await import('./booking-payments.js');
const { default: booking } = await import('./booking.js');

function asD1(sqlite: Database.Database): D1Database {
  function call<T>(run: (...args: unknown[]) => T, params: unknown[]): T {
    try {
      return run(...params);
    } catch (error) {
      if (!/parameter/i.test(String((error as Error)?.message))) throw error;
      return run(Object.fromEntries(params.map((value, index) => [String(index + 1), value])));
    }
  }
  const db = {
    prepare(sql: string) {
      const statement = sqlite.prepare(sql);
      const bound = (params: unknown[]): D1PreparedStatement => ({
        bind: (...next: unknown[]) => bound(next),
        all: async <T>() => ({
          success: true,
          results: call((...a) => statement.all(...a), params) as T[],
          meta: {},
        }),
        first: async <T>() => (call((...a) => statement.get(...a), params) as T | undefined) ?? null,
        run: async <T>() => {
          const changes = statement.reader
            ? (call((...a) => statement.all(...a), params) as unknown[]).length
            : call((...a) => statement.run(...a), params).changes;
          return { success: true, results: [], meta: { changes } } as T;
        },
        raw: async () => [],
      } as unknown as D1PreparedStatement);
      return bound([]);
    },
    async batch(statements: D1PreparedStatement[]) {
      const out = [];
      for (const statement of statements) out.push(await statement.run());
      return out;
    },
  };
  return db as unknown as D1Database;
}

const pending: Promise<unknown>[] = [];
async function flush() { while (pending.length) await Promise.all(pending.splice(0)); }
const execCtx = {
  waitUntil: (task: Promise<unknown>) => { pending.push(task); },
  passThroughOnException: () => undefined,
} as unknown as ExecutionContext;

/** 2026-10-26 10:00 JST。fake now（10-20）の 6 日後。 */
const STARTS_AT = '2026-10-26T01:00:00.000Z';

function matchingSlot() {
  return {
    date: '2026-10-26',
    start: '10:00',
    end: '11:00',
    timeZone: 'Asia/Tokyo',
    startUtc: STARTS_AT,
    endUtc: '2026-10-26T02:00:00.000Z',
    capacity: 1,
    remaining: 1,
    state: 'available',
  };
}

describe('予約のルール approvalMode', () => {
  let sqlite: Database.Database;
  let db: D1Database;
  let app: Hono<Env>;
  let env: { DB: D1Database };

  function seed(approvalMode: 'automatic' | 'manual') {
    sqlite.exec(`
      INSERT INTO line_accounts
        (id, channel_id, name, channel_access_token, channel_secret, liff_id, timezone)
      VALUES ('account-am', 'channel-am', '承認店', 'token-am', 'secret-am', 'liff-am-1', 'Asia/Tokyo');
      INSERT INTO booking_settings (id, line_account_id, timezone, approval_mode)
      VALUES ('settings-am', 'account-am', 'Asia/Tokyo', '${approvalMode}');
      INSERT INTO menus (id, line_account_id, name, duration_minutes, buffer_after_minutes, base_price)
      VALUES ('menu-am', 'account-am', '相談', 60, 0, 8000);
      INSERT INTO staff (id, line_account_id, name, display_name)
      VALUES ('staff-am', 'account-am', '担当AM', '担当AM');
      INSERT INTO staff_menus (staff_id, menu_id, is_offered)
      VALUES ('staff-am', 'menu-am', 1);
      INSERT INTO friends (id, line_user_id, display_name, line_account_id, is_following)
      VALUES ('friend-am', 'U-am-1', '予約者AM', 'account-am', 1);
      INSERT INTO staff_shifts (id, staff_id, work_date, start_time, end_time)
      VALUES ('shift-oct26', 'staff-am', '2026-10-26', '09:00', '23:00');
    `);
  }

  function setup(approvalMode: 'automatic' | 'manual') {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-20T12:00:00.000Z'));
    vi.clearAllMocks();

    sqlite = new Database(':memory:');
    sqlite.pragma('foreign_keys = ON');
    sqlite.exec(readFileSync(join(process.cwd(), '../../packages/db/bootstrap.sql'), 'utf8'));
    seed(approvalMode);
    db = asD1(sqlite);

    app = new Hono<Env>();
    app.use('*', async (c, next) => {
      c.set('staff', { id: 'staff-am', name: '担当AM', role: 'owner', readOnly: false });
      return next();
    });
    app.route('/', booking);
    app.route('/', bookingPayments);
    env = { DB: db };

    availabilityMocks.getAvailability.mockResolvedValue({
      by_staff: [{ staff_id: 'staff-am', display_name: '担当AM', slots: [matchingSlot()] }],
    });

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('api.line.me/oauth2/v2.1/verify')) {
        return new Response(JSON.stringify({ sub: 'U-am-1' }), { status: 200 });
      }
      throw new Error(`想定外の外部呼び出し: ${url}`);
    }));
  }

  afterEach(async () => {
    try { await flush(); } finally {
      sqlite.close();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  function liffCreate(key: string,extra:Record<string,unknown>={}) {
    return app.request(
      '/api/liff/booking/requests?liffId=liff-am-1',
      {
        method: 'POST',
        body: JSON.stringify({
          menu_id: 'menu-am',
          staff_id: 'staff-am',
          starts_at: STARTS_AT,
          ...extra,
        }),
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': key,
          Authorization: 'Bearer [REDACTED]',
        },
      },
      env,
      execCtx,
    );
  }

  function getBooking(id: string): Record<string, unknown> {
    return sqlite.prepare('SELECT * FROM bookings WHERE id = ?').get(id) as Record<string, unknown>;
  }

  test('BK-P01: 自動承認でも有料オンライン予約は支払い開始まで仮押さえ', async () => {
    setup('automatic');
    sqlite.exec(`INSERT INTO booking_payment_configs
      (line_account_id,mode,provider,hold_minutes,created_at,updated_at)
      VALUES ('account-am','online','stripe',10,'2026-10-01','2026-10-01')`);
    const response = await liffCreate('paid-auto');
    expect(response.status).toBe(201);
    const body = await response.json() as { booking_id: string; status: string };
    const started = await app.request('/api/liff/booking/payments/start?liffId=liff-am-1', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer fake' },
      body: JSON.stringify({ bookingId: body.booking_id }),
    }, { ...env, STRIPE_TEST_WEBHOOK_SECRET: 'fake-secret' }, execCtx);
    expect(started.status).toBe(201);
    expect(body.status).toBe('requested');
    expect(getBooking(body.booking_id).decided_at).toBeNull();
  });

  test('manual の店は今までどおり requested で作られる', async () => {
    setup('manual');
    const res = await liffCreate('am-manual');
    expect(res.status).toBe(201);
    const body = (await res.json()) as { booking_id: string; status: string };
    expect(body.status).toBe('requested');
    const row = getBooking(body.booking_id);
    expect(row.status).toBe('requested');
    expect(row.decided_at).toBeNull();
  });

  test('automatic の店は未承認を通さず confirmed になる', async () => {
    setup('automatic');
    const res = await liffCreate('am-auto');
    expect(res.status).toBe(201);
    const body = (await res.json()) as { booking_id: string; status: string };
    expect(body.status).toBe('confirmed');
    const row = getBooking(body.booking_id);
    expect(row.status).toBe('confirmed');
    expect(row.decided_at).not.toBeNull();
  });

  test('automatic の店は確定の付随物がそろう', async () => {
    setup('automatic');
    const res = await liffCreate('am-auto-side');
    const body = (await res.json()) as { booking_id: string; status: string };
    // 前日・当日のお知らせの行が作られる
    const reminders = sqlite
      .prepare('SELECT COUNT(*) AS n FROM booking_reminders WHERE booking_id = ?')
      .get(body.booking_id) as { n: number };
    expect(reminders.n).toBeGreaterThan(0);
    // カレンダー同期の台帳行も積まれる（未接続なので skipped の見込み）
    const ops = sqlite
      .prepare(`SELECT COUNT(*) AS n FROM booking_operation_runs WHERE booking_id = ? AND kind = 'google_calendar'`)
      .get(body.booking_id) as { n: number };
    expect(ops.n).toBe(1);
  });
  function savedForm(requireApproval:boolean,allowMenuSelection=false,menuId='menu-am') {
    const layout={version:1,header:[],sections:[{id:'page',title:'予約',blocks:[{id:'booking-block',kind:'input',type:'booking',name:'visit',label:'予約',booking:{menuId,staffId:'staff-am',daysAhead:14,allowMenuSelection,requireApproval}}]}],options:{}};
    sqlite.exec("INSERT INTO forms(id,name) VALUES('form-am','予約');INSERT INTO form_accounts(form_id,line_account_id) VALUES('form-am','account-am')");
    sqlite.prepare("INSERT INTO form_versions(id,form_id,version_number,source_content_revision,name,layout,save_to_metadata,published_at,created_at) VALUES('fv','form-am',2,2,'予約',?,0,'2026-10-20','2026-10-20')").run(JSON.stringify(layout));
    sqlite.prepare("INSERT INTO form_submissions(id,form_id,friend_id,form_version_id,data) VALUES('fs','form-am','friend-am','fv',?)").run(JSON.stringify({visit:{menuId:'menu-am',staffId:'staff-am',startsAt:STARTS_AT}}));
    sqlite.exec("INSERT INTO form_submit_claims(line_account_id,form_id,friend_id,idempotency_key,request_hash,status,submission_id,owner,created_at,updated_at,expires_at) VALUES('account-am','form-am','friend-am','answer-key','hash','completed','fs','owner','2026-10-20','2026-10-20','2026-10-20')");
    return {formId:'form-am',blockId:'booking-block',submissionKey:'answer-key'};
  }
  test('W01-05: フォームで確定したメニューの券必須を検査する',async()=>{
    setup('automatic');const formAnswer=savedForm(false);
    sqlite.prepare(`INSERT INTO booking_pass_plans(id,line_account_id,kind,name,price,count,valid_days,target_scope_json,allow_without_pass,status,created_by,created_at,idempotency_key,request_json)
      VALUES('required','account-am','ticket','必須券',10000,3,90,'["menu-am"]',0,'on_sale','owner','2026-10-20','required','{}')`).run();
    const res=await liffCreate('pass-form',{formAnswer,menu_id:'other-menu'});
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({error:'pass_required'});
    expect(sqlite.prepare('SELECT count(*) n FROM bookings').get()).toEqual({n:0});
  });

  test.each([['automatic',true,'requested'],['automatic',false,'confirmed'],['manual',false,'requested']] as const)('組5: 公開版の未承認=%s/%sと店設定から%sに決め、画面の承認指定を使わない',async(mode,approval,status)=>{
    setup(mode);const formAnswer=savedForm(approval);
    const result=await liffCreate('form-first',{formAnswer,requireApproval:false,menu_id:'other-menu',staff_id:'other-staff',starts_at:'2030-01-01T00:00:00Z'});
    expect(result.status,JSON.stringify(await result.clone().json())).toBe(201);
    const first=await result.json() as {booking_id:string;status:string};expect(first.status).toBe(status);
    const replay=await liffCreate('form-changed-key',{formAnswer});expect(await replay.json()).toMatchObject({booking_id:first.booking_id,status});
    expect(sqlite.prepare('SELECT COUNT(*) n FROM bookings').get()).toEqual({n:1});
  });
  test('組5: メニュー選択は受付中の同じ店だけを許し、固定メニュー・他人の回答・試しの回答を拒否する',async()=>{
    setup('automatic');const formAnswer=savedForm(false,true,'unused-fixed');
    expect((await liffCreate('choice',{formAnswer})).status).toBe(201);
    sqlite.exec("UPDATE menus SET is_active=0 WHERE id='menu-am'");
    expect((await liffCreate('inactive',{formAnswer})).status).toBe(422);
    sqlite.exec("UPDATE menus SET is_active=1 WHERE id='menu-am';UPDATE form_submissions SET is_test=1");
    expect((await liffCreate('test',{formAnswer})).status).toBe(404);
    expect((await liffCreate('missing',{formAnswer:{...formAnswer,submissionKey:'other'}})).status).toBe(404);
  });

  function hotel() {
    setup('manual');
    sqlite.exec("INSERT INTO account_styles(line_account_id,style,updated_at) VALUES('account-am','hotel','2026-10-20')");
  }
  function decision(id: string, action: string) {
    return app.request(`/api/booking/admin/requests/${id}?account_id=account-am`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    }, env, execCtx);
  }
  async function ledger(id: string, status: string) {
    const response = await app.request(`/api/booking/admin/requests?account_id=account-am&status=${status}`, {}, env, execCtx);
    expect(response.status).toBe(200);
    const body = await response.json() as { requests: { id: string; status: string }[] };
    expect(body.requests).toEqual(expect.arrayContaining([expect.objectContaining({ id, status })]));
  }
  test('hotel: 申込の再送は同じ予約、承認待ちの枠は別申込に渡さず、承認後の台帳に残る', async () => {
    hotel();
    const response = await liffCreate('hotel-request');
    expect(response.status).toBe(201);
    const body = await response.json() as { booking_id: string; status: string };
    expect(body.status).toBe('requested');
    await ledger(body.booking_id, 'requested');
    expect(await (await liffCreate('hotel-request')).json()).toMatchObject(body);
    expect((await liffCreate('another-request')).status).toBe(409);
    expect((await decision(body.booking_id, 'approve')).status).toBe(200);
    expect((await decision(body.booking_id, 'approve')).status).toBe(409);
    await ledger(body.booking_id, 'confirmed');
    expect(sqlite.prepare('SELECT COUNT(*) n FROM bookings').get()).toEqual({ n: 1 });
  });
  test('hotel: 却下の再送で状態を戻さず枠を解放する', async () => {
    hotel();
    const body = await (await liffCreate('hotel-reject')).json() as { booking_id: string };
    expect((await decision(body.booking_id, 'reject')).status).toBe(200);
    expect((await decision(body.booking_id, 'reject')).status).toBe(200);
    expect((await decision(body.booking_id, 'approve')).status).toBe(409);
    await ledger(body.booking_id, 'rejected');
    expect((await liffCreate('replacement')).status).toBe(201);
  });

  test('hotel: 24時間未満の枠を保持し、期限処理で一度だけ知らせ、枠と台帳を更新する', async () => {
    hotel();
    const body = await (await liffCreate('hotel-expire')).json() as { booking_id: string };
    const sender = vi.fn(async () => {});
    expect((await runExpirer(db, { now: new Date('2026-10-21T11:59:59Z'), sender })).expired).toBe(0);
    expect((await liffCreate('still-held')).status).toBe(409);
    expect((await runExpirer(db, { now: new Date('2026-10-21T12:00:01Z'), sender })).expired).toBe(1);
    expect(sender).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'expired', ctx: expect.objectContaining({ style: 'hotel' }) }));
    expect((await runExpirer(db, { now: new Date('2026-10-21T12:00:02Z'), sender })).expired).toBe(0);
    await ledger(body.booking_id, 'expired');
    expect((await decision(body.booking_id, 'approve')).status).toBe(409);
    expect((await liffCreate('after-expiry')).status).toBe(201);
  });

  test('hotel: 承認と本人の取消が競合しても最終状態を失わず、取消を再送できる', async () => {
    hotel();
    const body = await (await liffCreate('hotel-race')).json() as { booking_id: string };
    const cancel = () => app.request(`/api/liff/booking/${body.booking_id}/cancel?liffId=liff-am-1`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer fake' },
      body: JSON.stringify({ lock_version: getBooking(body.booking_id).lock_version }),
    }, env, execCtx);
    const results = await Promise.all([decision(body.booking_id, 'approve'), cancel()]);
    expect(results.map(response => response.status).sort()).toEqual([200, 409]);
    expect((await cancel()).status).toBe(200);
    await ledger(body.booking_id, 'cancelled');
    expect((await decision(body.booking_id, 'approve')).status).toBe(409);
    expect((await liffCreate('after-cancel')).status).toBe(201);
  });

  test('hotel: 申込・承認の二度押しでも、それぞれ一通だけ通知する', async () => {
    hotel();
    const body = await (await liffCreate('hotel-notice')).json() as { booking_id: string };
    await flush();
    expect(vi.mocked(sendBookingNotification).mock.calls.map(([input]) => input.kind)).toEqual(['requested']);
    expect((await decision(body.booking_id, 'approve')).status).toBe(200);
    await flush();
    expect((await decision(body.booking_id, 'approve')).status).toBe(409);
    await flush();
    expect(vi.mocked(sendBookingNotification).mock.calls.map(([input]) => input.kind)).toEqual(['requested', 'approved']);
  });
  test('hotel: 却下後の後処理が失敗しても押し直しで通知を回復し、二度送らない', async () => {
    hotel();
    const body = await (await liffCreate('hotel-reject-recovery')).json() as { booking_id: string };
    await flush();
    vi.mocked(cancelByTrigger).mockRejectedValueOnce(new Error('storage unavailable'));
    expect((await decision(body.booking_id, 'reject')).status).toBe(500);
    expect(getBooking(body.booking_id).status).toBe('rejected');
    expect((await decision(body.booking_id, 'reject')).status).toBe(200);
    await flush();
    expect((await decision(body.booking_id, 'reject')).status).toBe(200);
    await flush();
    expect(vi.mocked(sendBookingNotification).mock.calls.map(([input]) => input.kind)).toEqual(['requested', 'rejected']);
  });

  test('hotel: 却下通知の準備失敗を押し直しで回復する', async () => {
    hotel();
    const body = await (await liffCreate('hotel-preflight')).json() as { booking_id: string };
    await flush();
    sqlite.exec("UPDATE line_accounts SET channel_access_token='',channel_access_token_encrypted='broken'");
    expect((await decision(body.booking_id, 'reject')).status).toBe(200);
    await flush();
    const operation = () => sqlite.prepare("SELECT status,error_code FROM booking_operation_runs WHERE idempotency_key=?").get(`${body.booking_id}:confirmation-line:rejected`);
    expect(operation()).toMatchObject({ status: 'retry_wait' });
    sqlite.exec("UPDATE line_accounts SET channel_access_token='token-am',channel_access_token_encrypted=NULL");
    expect((await decision(body.booking_id, 'reject')).status).toBe(200);
    expect(operation()).toMatchObject({ status: 'succeeded' });
    expect(vi.mocked(sendBookingNotification).mock.calls.map(([input]) => input.kind)).toEqual(['requested', 'rejected']);
  });
  test('hotel: 却下通知の結果が不明なら押し直しても再送せず記録を残す', async () => {
    hotel();
    const body = await (await liffCreate('hotel-unknown')).json() as { booking_id: string };
    await flush();
    vi.mocked(sendBookingNotification).mockRejectedValueOnce(new Error('response lost'));
    expect((await decision(body.booking_id, 'reject')).status).toBe(200);
    await flush();
    expect((await decision(body.booking_id, 'reject')).status).toBe(200);
    expect(sqlite.prepare("SELECT status,error_code FROM booking_operation_runs WHERE idempotency_key=?").get(`${body.booking_id}:confirmation-line:rejected`)).toMatchObject({ status: 'permanent_failed', error_code: 'delivery_unknown' });
    expect(vi.mocked(sendBookingNotification).mock.calls.map(([input]) => input.kind)).toEqual(['requested', 'rejected']);
  });

  test.each(['ttl','start'] as const)('%s: 期限ちょうどの承認を拒み却下は許す', async kind => {
    hotel();
    const body=await (await liffCreate('deadline')).json() as {booking_id:string};
    const deadline=kind==='ttl'?'2026-10-21T12:00:00.000Z':STARTS_AT;
    if(kind==='start') sqlite.prepare('UPDATE bookings SET requested_at=? WHERE id=?').run('2026-10-26T00:00:00Z',body.booking_id);
    vi.setSystemTime(new Date(Date.parse(deadline)-1));
    // 期限の直前までrequestedを保ち、古い画面から境界で承認する。
    expect(getBooking(body.booking_id).status).toBe('requested');
    vi.setSystemTime(new Date(deadline));
    const response=await decision(body.booking_id,'approve');
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error:'approval_expired',message:'期限を過ぎたため承認できません'});
    expect(getBooking(body.booking_id).status).toBe('requested');
    expect((await decision(body.booking_id,'reject')).status).toBe(200);
  });
  test('支払い済みの申込は24時間を過ぎても承認できる', async () => {
    hotel();
    const body=await (await liffCreate('paid-late')).json() as {booking_id:string};
    sqlite.prepare(`INSERT INTO booking_payments
      (id,line_account_id,booking_id,amount,provider,provider_payment_id,idempotency_key,status,created_at,updated_at)
      VALUES ('pay-late','account-am',?,1000,'fake','fake-late','booking:late','paid','2026-10-20','2026-10-20')`).run(body.booking_id);
    vi.setSystemTime(new Date('2026-10-22T12:00:00.000Z'));
    expect((await runExpirer(db,{now:new Date(),sender:vi.fn(async()=>{})})).expired).toBe(0);
    expect((await decision(body.booking_id,'approve')).status).toBe(200);
    expect(getBooking(body.booking_id).status).toBe('confirmed');
  });
  test.each([['1日以内','2026-10-22T11:59:00Z',1,'succeeded'],['1日を過ぎた','2026-10-22T12:00:01Z',0,'skipped']] as const)('期限から%s期限切れの知らせの扱い', async (_label,now,sent,status) => {
    hotel();const body=await (await liffCreate('stale-'+status)).json() as {booking_id:string};
    await flush();
    const sender=vi.fn(async()=>{});
    expect((await runExpirer(db,{now:new Date(now),sender})).expired).toBe(1);
    expect(sender).toHaveBeenCalledTimes(sent);
    expect(sqlite.prepare("SELECT status FROM booking_operation_runs WHERE idempotency_key=?").get(body.booking_id+':confirmation-line:expired')).toEqual({status});
  });
  test('承認を同時に押しても一件だけ確定する',async()=>{
    hotel();const body=await (await liffCreate('approve-race')).json() as {booking_id:string};
    const responses=await Promise.all([decision(body.booking_id,'approve'),decision(body.booking_id,'approve')]);
    expect(responses.map(r=>r.status).sort()).toEqual([200,409]);
  });

  test('期限切れ通知の準備失敗を次の定期処理で回復し二度送らない',async()=>{
    hotel();const body=await (await liffCreate('expiry-recovery')).json() as {booking_id:string};
    await flush();
    sqlite.exec("UPDATE line_accounts SET channel_access_token='',channel_access_token_encrypted='broken' WHERE id='account-am'");
    const sender=vi.fn(async()=>{});
    const params={now:new Date('2026-10-21T12:00:00Z'),sender};
    expect((await runExpirer(db,params)).expired).toBe(1);
    expect(sender).not.toHaveBeenCalled();
    expect(sqlite.prepare("SELECT status FROM booking_operation_runs WHERE idempotency_key=?").get(body.booking_id+':confirmation-line:expired')).toEqual({status:'retry_wait'});
    sqlite.exec("UPDATE line_accounts SET channel_access_token='token-am',channel_access_token_encrypted=NULL WHERE id='account-am'");
    await runExpirer(db,params);await runExpirer(db,params);
    expect(sender).toHaveBeenCalledOnce();
    expect(sqlite.prepare("SELECT status FROM booking_operation_runs WHERE idempotency_key=?").get(body.booking_id+':confirmation-line:expired')).toEqual({status:'succeeded'});
  });
  test('期限切れ通知の結果不明は次の定期処理でも送り直さない',async()=>{
    hotel();await liffCreate('expiry-unknown');await flush();
    const sender=vi.fn(async()=>{throw new Error('lost response');});
    const params={now:new Date('2026-10-21T12:00:00Z'),sender};
    await runExpirer(db,params);await runExpirer(db,params);
    expect(sender).toHaveBeenCalledOnce();
    expect(sqlite.prepare("SELECT error_code FROM booking_operation_runs WHERE idempotency_key LIKE '%:expired'").get()).toEqual({error_code:'delivery_unknown'});
  });

});
