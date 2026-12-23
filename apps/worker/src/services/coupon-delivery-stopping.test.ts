import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createScenario, createScenarioStep, enrollFriendInScenario, publishScenarioVersion } from '@line-crm/db';
import { createTestD1, insertFriend, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { useSqliteClock } from '../test-utils/sqlite-clock.js';
import { CouponDeliveryBlockedError, COUPON_DELIVERY_MESSAGE } from './coupon-delivery-error.js';
import { processStepDeliveries } from './step-delivery.js';
import { pushImmediateFirstStep } from './immediate-first-step.js';
import { pushViaHarnessProxy } from './line-proxy-send.js';

let t: SqliteD1;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
  t = createTestD1();
  useSqliteClock(t.raw, () => new Date());
});
afterEach(() => { t.raw.close(); vi.useRealTimers(); });

async function seed() {
  const scenario = await createScenario(t.db, { name: '案内', triggerType: 'manual' });
  await createScenarioStep(t.db, { scenarioId: scenario.id, stepOrder: 0, messageType: 'text', messageContent: '案内' });
  insertFriend(t.raw, 'friend');
  await publishScenarioVersion(t.db, scenario.id, { staffId: null, idempotencyKey: 'publish' });
  const enrollment = (await enrollFriendInScenario(t.db, 'friend', scenario.id))!;
  return { scenario, enrollment };
}

it('定期配信は未公開クーポンを1回で停止し、後続tickで再送しない', async () => {
  const { enrollment } = await seed();
  const pushMessage = vi.fn(async () => { throw new CouponDeliveryBlockedError(); });
  await processStepDeliveries(t.db, { pushMessage } as never);
  vi.setSystemTime(new Date('2026-12-01T00:06:00Z'));
  await processStepDeliveries(t.db, { pushMessage } as never);
  expect(pushMessage).toHaveBeenCalledTimes(1);
  expect(t.raw.prepare('SELECT status,pause_reason FROM friend_scenarios WHERE id=?').get(enrollment.id)).toEqual({ status: 'paused', pause_reason: 'coupon_not_deliverable' });
  expect(t.raw.prepare('SELECT status,failure_code,retryable FROM outbound_send_requests').get()).toEqual({ status: 'failed', failure_code: 'COUPON_NOT_DELIVERABLE_UNSENT', retryable: 0 });
});

it('即時1通目の未公開クーポンでcronへ戻さない', async () => {
  const { scenario, enrollment } = await seed();
  const replyMessage = vi.fn(async () => { throw new CouponDeliveryBlockedError(); });
  expect(await pushImmediateFirstStep(t.db, 'friend', scenario.id, { defaultAccessToken: 'mock', workerUrl: 'https://worker.invalid' }, { enrollment, reply: { client: { replyMessage } as never, replyToken: 'mock' } })).toBe(false);
  expect(t.raw.prepare('SELECT status,pause_reason FROM friend_scenarios WHERE id=?').get(enrollment.id)).toEqual({ status: 'paused', pause_reason: 'coupon_not_deliverable' });
});

it('プロキシの未公開拒否を同じ例外へ戻す', async () => {
  await expect(pushViaHarnessProxy('https://worker.invalid', 'token', 'friend', [{ type: 'text', text: 'test' }], 'key', async () => Response.json({ code: 'COUPON_NOT_DELIVERABLE', message: COUPON_DELIVERY_MESSAGE }, { status: 422 }))).rejects.toBeInstanceOf(CouponDeliveryBlockedError);
});

it('管理画面・予約送信・リマインド・自動化の失敗分類は理由付きで再試行しない', async () => {
  const { classifyLineOutboundFailure } = await import('./outbound-idempotency.js');
  const { classifyExternalDeliveryError } = await import('./external-delivery-retry.js');
  const { classifyLinePushError } = await import('../features/automations/automation-line-errors.js');
  const error = new CouponDeliveryBlockedError();
  expect(classifyLineOutboundFailure(error, new Date().toISOString())).toMatchObject({ code: 'COUPON_NOT_DELIVERABLE', httpStatus: 422, retryable: false });
  expect(classifyExternalDeliveryError(error)).toEqual({ code: 'coupon_not_deliverable', message: COUPON_DELIVERY_MESSAGE, retryable: false });
  expect(classifyLinePushError(error)).toMatchObject({ code: 'coupon_not_deliverable', message: COUPON_DELIVERY_MESSAGE, retryable: false });
});

it('実際の公開状態検査で監査は一件、48時間後の公開後も自動送信せず手動再送で一度だけ届く', async () => {
  const { withCouponDeliveryGuard } = await import('./coupon-delivery-guard.js');
  const { retryFailedFriendScenario } = await import('@line-crm/db');
  const { LineClient } = await import('@line-crm/line-sdk');
  t.raw.exec(`INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token) VALUES('store','店','ch','secret','token');
    INSERT INTO broadcast_message_assets(id,line_account_id,kind,name,payload_json,published_version,created_at,updated_at) VALUES('coupon','store','coupon','見本','{}',0,datetime('now'),datetime('now'));`);
  const scenario = await createScenario(t.db,{name:'案内',triggerType:'manual'});
  t.raw.prepare("UPDATE scenarios SET line_account_id='store' WHERE id=?").run(scenario.id);
  const content={type:'bubble',body:{type:'box',layout:'vertical',contents:[{type:'button',action:{type:'uri',label:'開く',uri:'https://liff.line.me/fixture/?page=coupons&couponId=coupon'}}]}};
  await createScenarioStep(t.db,{scenarioId:scenario.id,stepOrder:0,messageType:'flex',messageContent:JSON.stringify(content)});
  insertFriend(t.raw,'customer',{line_account_id:'store',line_user_id:'mock-customer'});
  await publishScenarioVersion(t.db,scenario.id,{staffId:null,idempotencyKey:'coupon-publish'});
  const enrollment=(await enrollFriendInScenario(t.db,'customer',scenario.id))!;
  const fetchMock=vi.fn(async()=>Response.json({}));
  vi.stubGlobal('fetch',fetchMock);
  try {
    const tick=()=>withCouponDeliveryGuard({DB:t.db},()=>processStepDeliveries(t.db,new LineClient('token')));
    await tick();
    vi.setSystemTime(new Date('2026-12-01T00:06:00Z'));
    await tick();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(t.raw.prepare("SELECT COUNT(*) n FROM audit_events WHERE action='coupon.delivery_skipped'").get()).toEqual({n:1});
    const { listOutboundSendFailures } = await import('./outbound-idempotency.js');
    expect(await listOutboundSendFailures(t.db,{lineAccountId:'store',limit:10})).toMatchObject([
      {status:'failed',failureCode:'COUPON_NOT_DELIVERABLE',retryable:false},
    ]);
    vi.setSystemTime(new Date('2026-12-03T00:00:00Z'));
    expect(await retryFailedFriendScenario(t.db,enrollment.id)).toMatchObject({status:'active'});
    await tick();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(t.raw.prepare('SELECT status,pause_reason FROM friend_scenarios WHERE id=?').get(enrollment.id)).toEqual({status:'paused',pause_reason:'coupon_not_deliverable'});
    vi.setSystemTime(new Date('2026-12-05T00:00:00Z'));
    t.raw.prepare("UPDATE broadcast_message_assets SET published_version=1 WHERE id='coupon'").run();
    await tick();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await retryFailedFriendScenario(t.db,enrollment.id)).toMatchObject({status:'active'});
    await tick();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(t.raw.prepare('SELECT created_at FROM outbound_send_requests').get()).toEqual({created_at:'2026-12-05T00:00:00.000Z'});
    await tick();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(t.raw.prepare('SELECT status FROM friend_scenarios WHERE id=?').get(enrollment.id)).toEqual({status:'completed'});
    expect(t.raw.prepare("SELECT COUNT(*) n FROM audit_events WHERE action='coupon.delivery_skipped'").get()).toEqual({n:1});
  } finally { vi.unstubAllGlobals(); }
});

it('送達不明の回復中にクーポンが拒否されても、未送信の証明にしない', async () => {
  const { enrollment } = await seed();
  const { retryFailedFriendScenario } = await import('@line-crm/db');
  const pushMessage = vi.fn()
    .mockRejectedValueOnce(new Error('network timeout'))
    .mockRejectedValueOnce(new CouponDeliveryBlockedError());
  await processStepDeliveries(t.db, { pushMessage } as never);
  vi.setSystemTime(new Date('2026-12-01T00:06:00Z'));
  await processStepDeliveries(t.db, { pushMessage } as never);
  expect(pushMessage).toHaveBeenCalledTimes(2);
  expect(t.raw.prepare('SELECT status,pause_reason FROM friend_scenarios WHERE id=?').get(enrollment.id)).toEqual({status:'paused',pause_reason:'delivery_unconfirmed'});
  expect(t.raw.prepare('SELECT status,retryable FROM outbound_send_requests').get()).toEqual({status:'unknown',retryable:0});
  vi.setSystemTime(new Date('2026-12-03T00:00:00Z'));
  expect(await retryFailedFriendScenario(t.db,enrollment.id)).toBeNull();
  await processStepDeliveries(t.db, { pushMessage } as never);
  expect(pushMessage).toHaveBeenCalledTimes(2);
});

it('回復でleaseを引き継いだ後、古い処理は未送信の証明を上書きできない', async () => {
  const { enrollment } = await seed();
  const { reserveOutboundSend, hashOutboundPayload } = await import('./outbound-idempotency.js');
  const { pauseScenarioForCoupon } = await import('./coupon-scenario-pause.js');
  const args = { key: crypto.randomUUID(), channel:'line' as const, resourceId:`scenario-step:${enrollment.id}:step`,
    payloadHash:await hashOutboundPayload('message'), retryInProgress:true, renewInProgressLease:true,
    now:new Date().toISOString() };
  const first = await reserveOutboundSend(t.db,args);
  expect(first.kind).toBe('acquired');
  if(first.kind !== 'acquired') throw new Error('first reservation failed');
  t.raw.prepare("UPDATE friend_scenarios SET status='delivering' WHERE id=?").run(enrollment.id);
  vi.setSystemTime(new Date('2026-12-01T00:06:00Z'));
  const recovered = await reserveOutboundSend(t.db,{...args,now:new Date().toISOString()});
  expect(recovered.kind).toBe('retry');
  if(recovered.kind !== 'retry') throw new Error('recovery reservation failed');
  await pauseScenarioForCoupon(t.db,enrollment.id,{key:args.key,leaseToken:first.leaseToken,neverSent:true});
  expect(t.raw.prepare('SELECT status,lease_token FROM outbound_send_requests').get()).toEqual({status:'in_progress',lease_token:recovered.leaseToken});
  expect(t.raw.prepare('SELECT status FROM friend_scenarios WHERE id=?').get(enrollment.id)).toEqual({status:'delivering'});
  expect(recovered.leaseToken).not.toBe(first.leaseToken);
});

it.each([
  ["旧記録", "failure_code='COUPON_NOT_DELIVERABLE'"],
  ["受理記録のある行", "response_id='accepted'"],
  ["完了時刻のある行", "completed_at='2026-12-01T00:00:00Z'"],
])('%sのクーポン拒否は過去のLINE送信を否定できないため24時間の制限を保つ', async (_name, update) => {
  const { enrollment } = await seed();
  const { retryFailedFriendScenario } = await import('@line-crm/db');
  const pushMessage = vi.fn().mockRejectedValueOnce(new CouponDeliveryBlockedError());
  await processStepDeliveries(t.db, { pushMessage } as never);
  t.raw.prepare(`UPDATE outbound_send_requests SET ${update}`).run();
  vi.setSystemTime(new Date('2026-12-03T00:00:00Z'));
  expect(await retryFailedFriendScenario(t.db,enrollment.id)).toMatchObject({status:'active'});
  await processStepDeliveries(t.db, { pushMessage } as never);
  expect(pushMessage).toHaveBeenCalledTimes(1);
  expect(t.raw.prepare('SELECT status,pause_reason FROM friend_scenarios WHERE id=?').get(enrollment.id)).toEqual({status:'paused',pause_reason:'delivery_unconfirmed'});
  expect(t.raw.prepare('SELECT status,failure_code FROM outbound_send_requests').get()).toEqual({status:'unknown',failure_code:'LINE_RETRY_KEY_EXPIRED'});
});

it('Webhookの子送信を拒否で確定し、親が回復しても同じ送信を繰り返さない', async () => {
  const { acquireWorkflow } = await import('./workflow-execution.js');
  const { workflowLineClient } = await import('./workflow-line-client.js');
  const { getWorkflowStep } = await import('@line-crm/db');
  const ref = { scopeId: 'line:store', processKind: 'line_event', subjectId: 'event' };
  const execution = (await acquireWorkflow(t.db,ref))!;
  const send = vi.fn(async()=>{throw new CouponDeliveryBlockedError();});
  const replay = () => workflowLineClient({pushMessage:send} as never,execution,{stepKey:'send'}).pushMessage('U-test',[{type:'text',text:'案内'}]);
  await expect(replay()).rejects.toBeInstanceOf(CouponDeliveryBlockedError);
  await expect(replay()).rejects.toBeInstanceOf(CouponDeliveryBlockedError);
  expect(send).toHaveBeenCalledTimes(1);
  expect(await getWorkflowStep(t.db,{...ref,stepKey:'send'})).toMatchObject({status:'canceled',error_code:'coupon_not_deliverable',attempt_count:1});
  await execution.complete();
});

it('回答後の送信拒否を完了印へ残し、別の回答後動作を保つ', async () => {
  const { emptyLayout } = await import('@line-crm/shared');
  const { applyFormLayoutEffects } = await import('../features/forms/form-layout-effects.js');
  const layout=emptyLayout();
  layout.options.afterActions=[{kind:'send_text',text:'coupon'},{kind:'send_text',text:'ご案内'}];
  insertFriend(t.raw,'form-friend');
  const completed=new Set<string>();
  const pushText=vi.fn(async(text:string)=>{if(text==='coupon')throw new CouponDeliveryBlockedError();});
  const args={db:t.db,layout,friendId:'form-friend',answers:{},pushText,skipEffect:(id:string)=>completed.has(id),onEffectComplete:async(id:string)=>{completed.add(id);}};
  expect((await applyFormLayoutEffects(args)).failedEffects).toEqual([]);
  await applyFormLayoutEffects(args);
  expect(pushText.mock.calls).toEqual([['coupon','afterAction:0'],['ご案内','afterAction:1']]);
});
