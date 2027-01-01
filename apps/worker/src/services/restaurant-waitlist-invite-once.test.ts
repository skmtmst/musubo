import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { startAutomationRun, processAutomationRun } from '../features/automations/automation-engine.js';
import { createAutomationActionExecutors } from '../features/automations/automation-action-executors.js';
import { dispatchWaitlistInvites } from '../features/booking/booking-waitlist.js';
import { readFollowupEngineSnapshot } from './restaurant-followup-engine-approval.js';
import { isRestaurantFollowupSending } from './restaurant-followup-enabled.js';
import { COUPON_DELIVERY_CODE, CouponDeliveryBlockedError } from './coupon-delivery-error.js';
import type { Env } from '../worker-env.js';

// フォローが実際に送信中ならフォローの1通だけ、送信中でない間は決まった案内を必ず1通。
// 1つの招待で2通にも0通にもしない。ここでは今の来店フォロー（行ごとの送り方＝オートメーション）で確かめる。
const standardSend = vi.hoisted(() => vi.fn(async () => true));
vi.mock('../features/booking/booking-automatic-line.js', () => ({ sendAutomaticBookingLine: standardSend }));
vi.mock('./feature-enforcement.js', async importOriginal => ({ ...await importOriginal<typeof import('./feature-enforcement.js')>(), featureJobCanRun: vi.fn(async () => true) }));
let t: SqliteD1;
const env = () => ({ DB: t.db, DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true', LIFF_URL: 'https://liff.example/app' }) as unknown as Env['Bindings'];
const lineFetch = vi.fn(async (..._args: unknown[]) => new Response('{}', { status: 200 }));
beforeEach(() => {
  standardSend.mockClear();lineFetch.mockClear();vi.stubGlobal('fetch', lineFetch);
  t = createTestD1();
  t.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,liff_id) VALUES('a','a','店舗','t','s','liff-a');
  INSERT INTO friends(id,line_account_id,line_user_id,display_name,is_following) VALUES('f','a','UID','友だち',1);
  INSERT INTO rt_organizations(id,account_id,name) VALUES('org','a','組織');
  INSERT INTO rt_stores(id,organization_id,name,code,line_account_id,timezone) VALUES('store','org','食堂','S','a','Asia/Tokyo');`);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); t.raw.close(); });

async function followup(sending = true, bubbles = 1, waitMinutes = 0) {
  // 来店フォローの「キャンセル待ちの案内」は、予約・見送りの入口を2つ目の吹き出しとして足す（message-1・message-2）。
  const actions: Array<Record<string, unknown>> = waitMinutes ? [{ id: 'wait', type: 'wait', params: { durationMinutes: waitMinutes }, onFailure: 'stop' }] : [];
  actions.push(...Array.from({ length: bubbles }, (_, i) => ({ id: `message-${i + 1}`, type: 'send_message', params: { content: i === 0 ? 'フォローの案内 {{var.store_name}}' : '予約の入口 {{var.store_name}}' }, onFailure: 'stop' })));
  t.raw.exec("INSERT INTO automation_definitions(id,line_account_id,name,status) VALUES('auto','a','空きの案内','active')");
  t.raw.prepare("INSERT INTO automation_versions(id,automation_id,version_number,status,trigger_type,action_config) VALUES('v','auto',1,'published','restaurant.waitlist.invited',?)").run(JSON.stringify(actions));
  t.raw.exec("UPDATE automation_definitions SET current_published_version_id='v' WHERE id='auto'");
  const snapshot = await readFollowupEngineSnapshot(t.db, { engine: 'automation', targetId: 'auto', lineAccountId: 'a', storeId: 'store' });
  t.raw.prepare("INSERT INTO rt_approval_requests(id,organization_id,store_id,kind,title,status,payload_json) VALUES('approval','org','store','line_message','開始',?,?)")
    .run(sending ? 'approved' : 'pending', JSON.stringify({ operation: 'start_restaurant_followup_engines', lineAccountId: 'a', targets: [{ trigger: 'waitlist_invited', engine: 'automation', targetId: 'auto', versionId: 'v', contentHash: snapshot!.contentHash }] }));
  t.raw.prepare(`INSERT INTO rt_store_followup_targets(store_id,trigger,engine,automation_id,enabled,sending_status,approved_version_id,approved_content_hash,approval_id)
    VALUES('store','waitlist_invited','automation','auto',1,?,'v',?,'approval')`).run(sending ? 'active' : 'stopped', snapshot!.contentHash);
}
function invite() {
  const starts = new Date(Date.now() + 6 * 3600_000).toISOString(), ends = new Date(Date.now() + 8 * 3600_000).toISOString();
  t.raw.prepare("INSERT INTO rt_seat_waitlist(id,store_id,starts_at,ends_at,guest_count,customer_name,line_uid,identity_key,status) VALUES('w','store',?,?,2,'友だち','UID','uid','waiting')").run(starts, ends);
  t.raw.prepare("UPDATE rt_seat_waitlist SET status='invited',invited_at=?,hold_expires_at=?,notification_retry_key='wait-retry' WHERE id='w'").run(new Date().toISOString(), new Date(Date.now() + 1800_000).toISOString());
}
/** フォローの実行を作って動かす（見回り・承認の後の出来事の処理で起きるのと同じ実行）。 */
async function runFollowup(push = vi.fn(async (): Promise<unknown> => ({}))) {
  const event = t.raw.prepare("SELECT id FROM rt_reservation_events WHERE event_type='restaurant.waitlist.invited'").get() as { id: string };
  const run = await startAutomationRun(t.db, { lineAccountId: 'a', automationId: 'auto', friendId: 'f', sourceEventId: event.id, idempotencyKey: `event:${event.id}`, inputEvent: { type: 'restaurant.waitlist.invited' }, conditionMatched: true, now: new Date().toISOString() });
  if (run.runId) await processAutomationRun(t.db, run.runId, { now: new Date().toISOString(), executors: createAutomationActionExecutors({ now: () => new Date().toISOString(), resolveLineAccessToken: async () => 'token', createLineClient: () => ({ pushMessage: push, linkRichMenuToUser: vi.fn(), unlinkRichMenuFromUser: vi.fn() }) as never }) });
  return push;
}
const notified = () => (t.raw.prepare("SELECT notified_at IS NOT NULL n FROM rt_seat_waitlist WHERE id='w'").get() as { n: number }).n;

it('フォローが1通送ったあと仮押さえ中に店が止めても、見回りで決まった案内を重ねない（2通にしない）', async () => {
  await followup(true);invite();
  // 見回りは送信中のフォローに任せ、出来事の処理からフォローの実行が LINE へ1通送る。
  await dispatchWaitlistInvites(env(), 'a');
  expect(standardSend).not.toHaveBeenCalled();
  expect(lineFetch).toHaveBeenCalledTimes(1);
  expect(notified()).toBe(1);
  t.raw.exec("UPDATE rt_store_followup_targets SET enabled=0");
  await dispatchWaitlistInvites(env(), 'a');
  expect(standardSend).not.toHaveBeenCalled();
});

it('送信中でない間に決まった案内を送った招待は、直後にフォローが始まってもフォローから重ねない（2通にしない）', async () => {
  await followup(false);invite();
  await dispatchWaitlistInvites(env(), 'a');
  expect(standardSend).toHaveBeenCalledTimes(1);
  expect(notified()).toBe(1);
  t.raw.exec("UPDATE rt_approval_requests SET status='approved';UPDATE rt_store_followup_targets SET sending_status='active'");
  expect(await isRestaurantFollowupSending(t.db, 'store', 'waitlist_invited')).toBe(true);
  const push = await runFollowup();
  expect(push).not.toHaveBeenCalled();
  expect(lineFetch).not.toHaveBeenCalled();
  // 送れない招待の実行は作らない（失敗の実行を画面に残さない）。
  expect(t.raw.prepare('SELECT count(*) n FROM automation_runs').get()).toEqual({ n: 0 });
});

it('フォローの送信が LINE に断られて届かなかった招待は、フォローを止めたあと見回りで決まった案内を1通送る（0通にしない）', async () => {
  await followup(true);invite();
  const push = await runFollowup(vi.fn(async () => { throw Object.assign(new Error('LINE API error: 400'), { status: 400 }); }));
  expect(push).toHaveBeenCalledTimes(1);
  expect(notified()).toBe(0);
  t.raw.exec("UPDATE rt_store_followup_targets SET enabled=0");
  await dispatchWaitlistInvites(env(), 'a');
  expect(standardSend).toHaveBeenCalledTimes(1);
});

it('フォローの送信が未公開クーポンで断られた招待は、送信台帳を失敗で止めつつ招待のつかみを戻し、決まった案内を1通送る（0通にしない）', async () => {
  await followup(true);invite();
  const push = await runFollowup(vi.fn(async () => { throw new CouponDeliveryBlockedError(); }));
  expect(push).toHaveBeenCalledTimes(1);
  expect(notified()).toBe(0);
  expect(t.raw.prepare('SELECT status, failure_code, retryable FROM outbound_send_requests').all()).toEqual([
    { status: 'failed', failure_code: COUPON_DELIVERY_CODE, retryable: 0 },
  ]);
  t.raw.exec("UPDATE rt_store_followup_targets SET enabled=0");
  await dispatchWaitlistInvites(env(), 'a');
  expect(standardSend).toHaveBeenCalledTimes(1);
  expect(notified()).toBe(1);
});

it('フォローの送信の応答が分からない（届いた見込みがある）招待には、決まった案内を重ねない（2通にしない）', async () => {
  await followup(true);invite();
  const push = await runFollowup(vi.fn(async () => { throw Object.assign(new Error('LINE API error: 503'), { status: 503 }); }));
  expect(push).toHaveBeenCalledTimes(1);
  expect(notified()).toBe(1);
  t.raw.exec("UPDATE rt_store_followup_targets SET enabled=0");
  await dispatchWaitlistInvites(env(), 'a');
  expect(standardSend).not.toHaveBeenCalled();
});

it('決まった案内を送る途中（つかみ中）の招待には、フォローが割り込んで送らない', async () => {
  await followup(true);invite();
  expect(lineFetch).not.toHaveBeenCalled();
  t.raw.prepare("UPDATE rt_seat_waitlist SET notification_claim_until=? WHERE id='w'").run(new Date(Date.now() + 60_000).toISOString());
  const push = await runFollowup();
  expect(push).not.toHaveBeenCalled();
  expect(notified()).toBe(0);
});

it.each([
  ['オートメーションの本体を止めた', "UPDATE automation_definitions SET status='stopped'"],
  ['承認を取り消した', "UPDATE rt_approval_requests SET status='returned'"],
  ['本体の文を直して承認と食い違う', "INSERT INTO automation_versions(id,automation_id,version_number,status,trigger_type,action_config) SELECT 'v2','auto',2,'draft',trigger_type,replace(action_config,'フォローの案内','別の文') FROM automation_versions WHERE id='v';UPDATE automation_definitions SET current_draft_version_id='v2'"],
  ['店を止めた', "UPDATE rt_stores SET status='paused'"],
])('対応表は送信中のままでも実物が止まっていれば送信中と見ず、決まった案内を1通送る（0通にしない）: %s', async (_label, sql) => {
  await followup(true);
  expect(await isRestaurantFollowupSending(t.db, 'store', 'waitlist_invited')).toBe(true);
  t.raw.exec(sql);
  expect(await isRestaurantFollowupSending(t.db, 'store', 'waitlist_invited')).toBe(false);
  if (!sql.includes('rt_stores')) {
    invite();
    await dispatchWaitlistInvites(env(), 'a');
    expect(standardSend).toHaveBeenCalledTimes(1);
    expect(notified()).toBe(1);
  }
});

it('吹き出しが2つの案内は、フォローの1回の実行で2つ目（予約の入口）まで届き、決まった案内は重ねない', async () => {
  await followup(true, 2);invite();
  await dispatchWaitlistInvites(env(), 'a');
  expect(lineFetch).toHaveBeenCalledTimes(2);
  expect(String(lineFetch.mock.calls[1]?.[1] && (lineFetch.mock.calls[1][1] as RequestInit).body)).toContain('予約の入口');
  expect(t.raw.prepare("SELECT status FROM automation_runs").all()).toEqual([{ status: 'success' }]);
  expect(notified()).toBe(1);
  await dispatchWaitlistInvites(env(), 'a');
  expect(standardSend).not.toHaveBeenCalled();
  expect(lineFetch).toHaveBeenCalledTimes(2);
});

it('別の実行は、同じ招待へ1通目を送った実行がいても重ねて送らない（つかみは実行ごと）', async () => {
  await followup(true, 2);invite();
  await dispatchWaitlistInvites(env(), 'a');
  expect(lineFetch).toHaveBeenCalledTimes(2);
  const push = await runFollowup();
  expect(push).not.toHaveBeenCalled();
});

it('フォローが止まっている間に出来事の処理が済み、そのあと送信中になっても、決まった案内を1通送る（0通にしない）', async () => {
  await followup(false);invite();
  const { processRestaurantEvents } = await import('./restaurant-events.js');
  await processRestaurantEvents(env(), 'store');
  expect(t.raw.prepare("SELECT count(*) n FROM rt_reservation_event_receipts WHERE status<>'succeeded'").get()).toEqual({ n: 0 });
  expect(notified()).toBe(0);
  t.raw.exec("UPDATE rt_approval_requests SET status='approved';UPDATE rt_store_followup_targets SET sending_status='active'");
  expect(await isRestaurantFollowupSending(t.db, 'store', 'waitlist_invited')).toBe(true);
  await dispatchWaitlistInvites(env(), 'a');
  expect(standardSend).toHaveBeenCalledTimes(1);
  expect(lineFetch).not.toHaveBeenCalled();
  expect(notified()).toBe(1);
});

it('フォローの実行が待ちの途中（あとで送る）なら、見回りは決まった案内を送らずフォローに任せる', async () => {
  await followup(true, 1, 5);invite();
  await dispatchWaitlistInvites(env(), 'a');
  expect(t.raw.prepare("SELECT status FROM automation_runs").all()).toEqual([{ status: 'waiting' }]);
  expect(standardSend).not.toHaveBeenCalled();
  expect(lineFetch).not.toHaveBeenCalled();
});

it('出来事のフォローの受け取りがまだ終わっていない（ほかの処理が持っている）間は、見回りは決まった案内を送らない', async () => {
  await followup(true);invite();
  t.raw.prepare("UPDATE rt_reservation_event_receipts SET status='running',lease_until=?,lease_owner='other'").run(new Date(Date.now() + 300_000).toISOString());
  await dispatchWaitlistInvites(env(), 'a');
  expect(standardSend).not.toHaveBeenCalled();
  expect(lineFetch).not.toHaveBeenCalled();
});

it('2つ目の吹き出しだけ LINE に断られても、1つ目は届いているので決まった案内を重ねない（2通にしない）', async () => {
  await followup(true, 2);invite();
  let calls = 0;
  const push = await runFollowup(vi.fn(async () => { calls += 1; if (calls === 2) throw Object.assign(new Error('LINE API error: 400'), { status: 400 }); return {}; }));
  expect(push).toHaveBeenCalledTimes(2);
  expect(notified()).toBe(1);
  t.raw.exec("UPDATE rt_store_followup_targets SET enabled=0");
  await dispatchWaitlistInvites(env(), 'a');
  expect(standardSend).not.toHaveBeenCalled();
});

it('標準の案内の応答が不明でも、再オンでフォローへ切り替えず同じキーで再送する',async()=>{
 await followup(true);invite();
 t.raw.exec("INSERT INTO account_settings(line_account_id,key,value) VALUES('a','feature.automations','false')");
 standardSend.mockRejectedValueOnce(new Error('unknown'));
 await dispatchWaitlistInvites(env(),'a');
 expect(standardSend).toHaveBeenCalledTimes(1);expect(notified()).toBe(0);
 t.raw.exec("UPDATE account_settings SET value='true' WHERE key='feature.automations'; UPDATE rt_seat_waitlist SET notification_claim_until='2000-01-01T00:00:00Z' WHERE id='w'");
 const push=await runFollowup();expect(push).not.toHaveBeenCalled();
 await dispatchWaitlistInvites(env(),'a');
 expect(standardSend).toHaveBeenCalledTimes(2);expect(notified()).toBe(1);
 const calls=standardSend.mock.calls as unknown as Array<[unknown,{retryKey:string}]>;
 expect(calls[1]![1].retryKey).toBe(calls[0]![1].retryKey);
});
