import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { getAutomationExecutionRun, getAutomationExecutionRunSteps, publishScenarioVersion, restoreFollowFromContact, updateFriendFollowStatus } from '@line-crm/db';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { createAutomationActionExecutors } from '../features/automations/automation-action-executors.js';
import { AutomationActionError, processDueAutomationRuns, processAutomationRun, retryAutomationRun, startAutomationRun } from '../features/automations/automation-engine.js';
import { getFriendUpcomingItems } from '../features/friends/friend-upcoming-items.js';
import { automationSendTiming } from '../features/automations/automation-send-timing.js';
import { processBroadcastAfterActions } from '../features/broadcasts/broadcast-after-actions.js';
import { processFriendBulkRun, startFriendBulkRun } from '../features/friends/friend-bulk-runs.js';
import { retryAutoReplyActionRuns } from '../features/auto-replies/auto-reply.js';
import { runAutoReplyAction } from '../features/auto-replies/auto-reply-operator-action.js';
import { runActionRows, type ScenarioActionRow } from '../features/scenarios/scenario-actions.js';
import { runWebinarTriggerActions } from '../features/webinars/webinar-action-runner.js';
import { isBlockedForSend } from './blocked-friend-send-stop.js';
import { handleCarouselTap } from './carousel-tap.js';
import { COUPON_DELIVERY_MESSAGE, CouponDeliveryBlockedError } from './coupon-delivery-error.js';
import { fireEvent } from './event-bus.js';
import { processReminderDeliveries } from './reminder-delivery.js';
import { processStepDeliveries } from './step-delivery.js';
import type { LineClient } from '@line-crm/line-sdk';
import { executeIncomingWebhookActions } from './incoming-webhook-actions.js';

const line = vi.hoisted(() => ({
  pushMessage: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ requestId: 'accepted' })),
  replyMessage: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({})),
}));
vi.mock('@line-crm/line-sdk', async (original) => ({
  ...await original<typeof import('@line-crm/line-sdk')>(),
  LineClient: class { pushMessage = line.pushMessage; replyMessage = line.replyMessage; },
}));

const NOW = '2026-12-23T05:00:00.000Z';
const LATER = '2026-12-23T08:00:00.000Z';
const NOT_SENT = '送らなかった（ブロック中）';
const SEND_THEN_TAG = [
  { id: 'send', type: 'send_message', params: { content: 'こんにちは' }, onFailure: 'stop' },
  { id: 'tag', type: 'add_tag', params: { tagId: 't' }, onFailure: 'stop' },
];
let db: SqliteD1;

beforeEach(() => {
  vi.clearAllMocks();
  line.pushMessage.mockImplementation(async () => ({ requestId: 'accepted' }));
  db = createTestD1();
  db.raw.exec(`INSERT OR IGNORE INTO tenants(id,name) VALUES('default','本部');
    INSERT INTO line_accounts(id,channel_id,name,tenant_id,channel_access_token,channel_secret,is_active)
      VALUES('a','channel','店','default','token','secret',1);
    INSERT INTO friends(id,line_user_id,line_account_id,display_name,is_following) VALUES('f','U-f','a','花子',1);
    INSERT INTO tags(id,line_account_id,name) VALUES('t','a','案内済み');`);
});
afterEach(() => { db.raw.close(); });

const block = (at = '2026-12-23T13:00:00.000+09:00') =>
  db.raw.prepare('UPDATE friends SET is_following=0,last_unfollowed_at=? WHERE id=?').run(at, 'f');
const follow = () => db.raw.exec("UPDATE friends SET is_following=1 WHERE id='f'");
const logs = () => (db.raw.prepare("SELECT COUNT(*) n FROM messages_log WHERE direction='outgoing'").get() as { n: number }).n;
const tagged = () => db.raw.prepare("SELECT 1 FROM friend_tags WHERE friend_id='f' AND tag_id='t'").get() !== undefined;
const reservations = () => db.raw.prepare('SELECT status,failure_code FROM outbound_send_requests').all();
const openReservations = () => (db.raw.prepare("SELECT COUNT(*) n FROM outbound_send_requests WHERE status='in_progress'").get() as { n: number }).n;

async function start(type = 'friend_add', actions: unknown[] = SEND_THEN_TAG, now = NOW) {
  db.raw.exec("INSERT INTO automation_definitions(id,line_account_id,name,status) VALUES('d','a','案内','active')");
  db.raw.prepare(`INSERT INTO automation_versions(id,automation_id,version_number,status,trigger_type,action_config,published_at)
    VALUES('v','d',1,'published',?,?,?)`).run(type, JSON.stringify(actions), now);
  db.raw.exec("UPDATE automation_definitions SET current_published_version_id='v' WHERE id='d'");
  const started = await startAutomationRun(db.db, {
    lineAccountId: 'a', automationId: 'd', friendId: 'f', sourceEventId: 'e', idempotencyKey: 'e',
    inputEvent: { type }, conditionMatched: true, now,
  });
  return started.runId!;
}
const run = (runId: string, now = NOW) =>
  processAutomationRun(db.db, runId, { now, executors: createAutomationActionExecutors({ now: () => now }) });
const steps = () => db.raw.prepare('SELECT step_key,status,error_code,error_message FROM automation_run_steps ORDER BY rowid').all();

test('ブロック中の人には送らず、理由を残して後ろの処理を続ける', async () => {
  block();
  const runId = await start();
  expect(await run(runId)).toBe('success');
  expect(line.pushMessage).not.toHaveBeenCalled();
  expect(logs()).toBe(0);
  expect(tagged()).toBe(true);
  expect(steps()).toEqual([
    { step_key: 'send', status: 'skipped', error_code: 'friend_not_following', error_message: NOT_SENT },
    { step_key: 'tag', status: 'success', error_code: null, error_message: null },
  ]);
  expect(reservations()).toEqual([{ status: 'failed', failure_code: 'friend_not_following' }]);
  expect(await getAutomationExecutionRun(db.db, { runId, allowedAccountIds: ['a'] }))
    .toMatchObject({ successful_actions: 'add_tag', skipped_actions: 'send_message', blocked_actions: 'send_message' });
});

test('フォロー中の人には今までどおり送る', async () => {
  expect(await run(await start())).toBe('success');
  expect(line.pushMessage).toHaveBeenCalledTimes(1);
  expect(logs()).toBe(1);
  expect(steps()[0]).toMatchObject({ status: 'success', error_code: null });
});

test('送信枠を取った後にブロックされても送らず、枠を閉じる', async () => {
  const runId = await start();
  const executors = createAutomationActionExecutors({
    now: () => NOW, resolveLineAccessToken: async () => { block(); return 'token'; },
  });
  expect(await processAutomationRun(db.db, runId, { now: NOW, executors })).toBe('success');
  expect(line.pushMessage).not.toHaveBeenCalled();
  expect(openReservations()).toBe(0);
});

test('お客さまの受信が起点なら、フォローの記録が古くても返事を止めない', async () => {
  block();
  expect(await run(await start('message_received'))).toBe('success');
  expect(line.pushMessage).toHaveBeenCalledTimes(1);
});

test('ブロックの時刻が分からない人の受信でも返事を止めない', async () => {
  db.raw.exec("UPDATE friends SET is_following=0,last_unfollowed_at=NULL WHERE id='f'");
  expect(await run(await start('message_received'))).toBe('success');
  expect(line.pushMessage).toHaveBeenCalledTimes(1);
});

test('受信の後、待っている間にブロックした人には送らない', async () => {
  const runId = await start('message_received', [
    { id: 'wait', type: 'wait', params: { durationMinutes: 60 }, onFailure: 'stop' }, ...SEND_THEN_TAG,
  ]);
  expect(await run(runId)).toBe('waiting');
  block('2026-12-23T14:30:00.000+09:00');
  expect(await run(runId, LATER)).toBe('success');
  expect(line.pushMessage).not.toHaveBeenCalled();
  expect(tagged()).toBe(true);
});

test('前の回が届いた見込みなら、送らなかったと書かずに要確認で残す', async () => {
  const runId = await start();
  line.pushMessage.mockRejectedValueOnce(Object.assign(new Error('LINE API error: 500'), { status: 500 }));
  expect(await run(runId)).toBe('waiting');
  block();
  expect(await run(runId, LATER)).toBe('failed');
  expect(line.pushMessage).toHaveBeenCalledTimes(1);
  expect(steps()[0]).toMatchObject({ status: 'failed', error_code: 'delivery_unconfirmed' });
  expect(reservations()).toEqual([{ status: 'unknown', failure_code: 'DELIVERY_UNKNOWN' }]);
});

test('すでに送れた処理は、後でブロックされても記録を書き換えない', async () => {
  const runId = await start();
  await run(runId);
  block();
  db.raw.exec("UPDATE automation_runs SET status='queued',current_step=0; UPDATE automation_run_steps SET status='queued'");
  expect(await run(runId, LATER)).toBe('success');
  expect(line.pushMessage).toHaveBeenCalledTimes(1);
  expect(logs()).toBe(1);
  expect(steps()[0]).toMatchObject({ status: 'success', error_code: null });
  expect(reservations()).toEqual([{ status: 'succeeded', failure_code: null }]);
});

const context = {
  runId: 'r', lineAccountId: 'a', automationId: 'm', automationVersionId: 'm', friendId: 'f', sourceEventId: 'e',
  inputEvent: {}, stepExecutionId: 's', idempotencyKey: 's', attemptNumber: 1, commonActionVersionId: null, isTest: false,
  action: { id: 'send', type: 'send_message', params: { content: '特典です' }, onFailure: 'stop' as const },
};
test('送らなかった後に同じ処理をやり直すと、フォローが戻っていれば1通だけ届く', async () => {
  const send = createAutomationActionExecutors().send_message!;
  block();
  expect(await send({ db: db.db, ...context })).toMatchObject({ notSent: { code: 'friend_not_following' } });
  follow();
  expect(await send({ db: db.db, ...context })).not.toHaveProperty('notSent');
  await send({ db: db.db, ...context });
  expect(line.pushMessage).toHaveBeenCalledTimes(1);
  expect(reservations()).toEqual([{ status: 'succeeded', failure_code: null }]);
});

const sendRow: ScenarioActionRow = {
  id: 'send', scenario_id: '', hook: 'choice_selected', step_id: null, choice_index: null, sort_order: 0,
  action_type: 'send_message', config_json: JSON.stringify({ content: '受付しました' }), condition_json: null, repeat_on_refire: 1,
};
test('シナリオの処理は止め、自動応答の返事は止めない', async () => {
  block();
  expect(await runActionRows(db.db, [sendRow], 'f', { sourceEventId: 'step' })).toMatchObject({ executed: 0, failed: 0, notSent: 1 });
  expect(line.pushMessage).not.toHaveBeenCalled();
  expect(await runAutoReplyAction(db.db, sendRow, 'f', { lineAccountId: 'a', sourceEventId: 'reply', customerReceivedAt: '2026-12-23T13:00:01.000+09:00' }))
    .toMatchObject({ executed: 1, failed: 0 });
  expect(line.pushMessage).toHaveBeenCalledTimes(1);
});

test('1回だけのシナリオの処理は、送らなかった時は済みにせず、フォローが戻れば1回だけ送る', async () => {
  block();
  db.raw.exec(`INSERT INTO scenarios(id,name,trigger_type) VALUES('s','案内','manual');
    INSERT INTO scenario_actions(id,scenario_id,hook,action_type,config_json,repeat_on_refire,created_at) VALUES('once','s','step_sent','send_message','{}',0,'2026-12-23')`);
  const once = { ...sendRow, id: 'once', repeat_on_refire: 0 };
  const fires = () => (db.raw.prepare('SELECT COUNT(*) n FROM scenario_action_fires').get() as { n: number }).n;
  expect(await runActionRows(db.db, [once], 'f', { sourceEventId: 'one' })).toMatchObject({ executed: 0, notSent: 1 });
  expect(fires()).toBe(0);
  follow();
  expect(await runActionRows(db.db, [once], 'f', { sourceEventId: 'two' })).toMatchObject({ executed: 1 });
  expect(await runActionRows(db.db, [once], 'f', { sourceEventId: 'three' })).toMatchObject({ executed: 0, skippedByOnce: 1 });
  expect(fires()).toBe(1);
  expect(line.pushMessage).toHaveBeenCalledTimes(1);
});

test.each([
  ['受信の後にブロック', '2026-12-23T12:59:59.000+09:00', true], ['ブロックの後に受信', '2026-12-23T13:00:01.000+09:00', false],
  ['時差の印が無い受信の後にブロック', '2026-12-23T12:59:59.000', true], ['時差の印が無い、ブロックの後の受信', '2026-12-23T13:00:01.000', false],
  ['空の時刻', '', true], ['読めない時刻', 'いつか', true],
])('受信とブロックの前後を時刻で見分ける（%s）', async (_label, customerReceivedAt, blocked) => {
  block();
  expect(await isBlockedForSend(db.db, { friendId: 'f', customerReceivedAt })).toBe(blocked);
});

test('自動応答の失敗した処理をやり直す時、元の受信の後にブロックした人には送らない', async () => {
  block();
  db.raw.exec("INSERT INTO auto_replies(id,keyword,match_type,response_type,response_content,line_account_id,is_active) VALUES('ar','予約','exact','text','はい','a',1)");
  const insert = (id: string, at: string) => {
    db.raw.prepare(`INSERT INTO auto_reply_evaluations(id,incoming_event_id,line_account_id,friend_id,message_kind,normalized_text_hash,evaluated_at,winning_auto_reply_id,status,reply_status,completed_at,created_at,updated_at)
      VALUES(?,?,'a','f','text','h',?,'ar','partial_failed','accepted',?,?,?)`).run(id, id, at, at, at, at);
    db.raw.prepare(`INSERT INTO auto_reply_action_runs(id,evaluation_id,action_stable_id,action_type,action_snapshot,idempotency_key,status,created_at,updated_at)
      VALUES(?,?,'send','send_message',?,?,'permanent_failed',?,?)`).run(`${id}-run`, id, JSON.stringify(sendRow), id, at, at);
  };
  insert('before', '2026-12-23T12:59:00.000+09:00');
  insert('after', '2026-12-23T13:01:00.000+09:00');
  const retry = (evaluationId: string) => retryAutoReplyActionRuns(db.db, { evaluationId, allowedAccountIds: ['a'], canSeeUnassigned: false });
  await retry('before');
  expect(line.pushMessage).not.toHaveBeenCalled();
  expect(db.raw.prepare("SELECT status,last_error_code FROM auto_reply_action_runs WHERE id='before-run'").get())
    .toEqual({ status: 'skipped', last_error_code: 'friend_not_following' });
  const evaluation = db.raw.prepare("SELECT status,action_summary FROM auto_reply_evaluations WHERE id='before'").get() as { status: string; action_summary: string };
  expect(evaluation.status).toBe('completed');
  expect(JSON.parse(evaluation.action_summary)).toMatchObject({ executed: 0, notSent: 1 });
  await retry('after');
  expect(line.pushMessage).toHaveBeenCalledTimes(1);
});

test('カルーセルを押した人への返事は、フォローの記録が古くても止めない', async () => {
  block();
  db.raw.prepare(`INSERT INTO templates(id,name,message_type,message_content,line_account_id,carousel_actions_json)
    VALUES('tp','案内','carousel','{}','a',?)`).run(JSON.stringify([[[{ actionType: 'send_message', config: { content: '受付しました' } }]]]));
  const client = { pushMessage: line.pushMessage, replyMessage: line.replyMessage };
  await handleCarouselTap(db.db, client as never, { id: 'f', line_user_id: 'U-f' },
    { templateId: 'tp', columnIndex: 0, actionIndex: 0 }, { lineAccountId: 'a', sourceEventId: 'tap' });
  expect(line.pushMessage).toHaveBeenCalledTimes(1);
});

test('遅れて処理したカルーセルの返事は、押した後にブロックした人へ送らない', async () => {
  block();
  db.raw.prepare(`INSERT INTO templates(id,name,message_type,message_content,line_account_id,carousel_actions_json)
    VALUES('tp','案内','carousel','{}','a',?)`).run(JSON.stringify([[[{ actionType: 'send_message', config: { content: '受付しました' } }]]]));
  expect(await handleCarouselTap(db.db, { pushMessage: line.pushMessage } as never, { id: 'f', line_user_id: 'U-f' },
    { templateId: 'tp', columnIndex: 0, actionIndex: 0 }, { lineAccountId: 'a', sourceEventId: 'tap', occurredAt: '2026-12-23T12:59:00.000+09:00' }))
    .toEqual({ kind: 'ran', executed: 0 });
  expect(line.pushMessage).not.toHaveBeenCalled();
});

test('ウェビナーの後の処理は、見送りと理由を残す', async () => {
  block();
  db.raw.exec(`INSERT INTO webinars(id,account_id,title,slug,created_at,updated_at) VALUES('w','a','相談','consultation','2026-10-09','2026-10-09');
    INSERT INTO webinar_actions(id,webinar_id,trigger,action_type,config_json,position,version,enabled,created_at,updated_at)
      VALUES('wa','w','completed','send_message','{"content":"お礼"}',0,1,1,'2026-10-09','2026-10-09');`);
  await runWebinarTriggerActions(db.db, { webinarId: 'w', friendId: 'f', sessionStartAt: 1, trigger: 'completed' });
  expect(line.pushMessage).not.toHaveBeenCalled();
  expect(db.raw.prepare('SELECT status,last_error FROM webinar_action_executions').all())
    .toEqual([{ status: 'skipped', last_error: NOT_SENT }]);
});

test('一斉配信の後の処理は、送った数に入れず後ろを続ける', async () => {
  block();
  db.raw.exec(`INSERT INTO common_actions(id,line_account_id,name,status) VALUES('ca','a','お礼','published');
    INSERT INTO broadcasts(id,title,message_type,message_content,target_type,status,line_account_id) VALUES('b','案内','text','本文','tag','sending','a');
    INSERT INTO broadcast_send_claims(broadcast_id,friend_id,line_account_id,attempt_no,state) VALUES('b','f','a',1,'sent');`);
  db.raw.prepare(`INSERT INTO common_action_versions(id,common_action_id,version_number,status,action_config)
    VALUES('cav','ca',1,'published',?)`).run(JSON.stringify(SEND_THEN_TAG));
  db.raw.exec("UPDATE broadcasts SET after_action_version_id='cav' WHERE id='b'");
  expect(await processBroadcastAfterActions(db.db, { broadcastId: 'b' })).toEqual({ done: 1, failed: 0, skipped: 1 });
  expect(db.raw.prepare('SELECT action_id,status,error_code FROM broadcast_after_action_runs ORDER BY action_id').all()).toEqual([
    { action_id: 'send', status: 'done', error_code: 'friend_not_following' }, { action_id: 'tag', status: 'done', error_code: null },
  ]);
  expect(line.pushMessage).not.toHaveBeenCalled();
});

test('一括操作は、対象を決めた後にブロックした人を見送りと理由で残す', async () => {
  const staff = { id: 'env-owner', name: '管理者', role: 'owner' as const, readOnly: false, tenantId: 'default' };
  const created = await startFriendBulkRun(db.db, staff, {
    selection: { kind: 'explicit', friendIds: ['f'] }, operation: { kind: 'send_message', content: 'お知らせ' },
    idempotencyKey: crypto.randomUUID(), confirmIrreversible: true, now: NOW,
  });
  block();
  await processFriendBulkRun(db.db, created.run.id, { now: NOW });
  expect(line.pushMessage).not.toHaveBeenCalled();
  expect(db.raw.prepare('SELECT status,error_code,error_message FROM friend_bulk_run_items').get())
    .toEqual({ status: 'skipped', error_code: 'friend_not_following', error_message: NOT_SENT });
});

const WAIT = { id: 'wait', type: 'wait', params: { durationMinutes: 60 }, onFailure: 'stop' };
const [SEND, TAG] = SEND_THEN_TAG;
test.each([
  ['送るだけ', [SEND], 'skipped', 0, 1], ['送る・タグ', [SEND, TAG], 'success', 1, 0],
  ['送る・待つ', [SEND, WAIT], 'skipped', 0, 1], ['タグ・待つ・送る', [TAG, WAIT, SEND], 'success', 1, 0],
  ['送る・待つ・タグ', [SEND, WAIT, TAG], 'success', 1, 0], ['送る・待つ・送る', [SEND, WAIT, { ...SEND, id: 'send2' }], 'skipped', 0, 1],
  ['送る・タグ・待つ・待つ', [SEND, TAG, WAIT, { ...WAIT, id: 'wait2' }], 'success', 1, 0],
])('一括操作の共通アクションは、1つも実行できなかった人を成功に数えない（%s）', async (_label, plan, status, success, skipped) => {
  const staff = { id: 'env-owner', name: '管理者', role: 'owner' as const, readOnly: false, tenantId: 'default' };
  db.raw.exec("INSERT INTO common_actions(id,line_account_id,name,status) VALUES('ca','a','お礼','published')");
  db.raw.prepare(`INSERT INTO common_action_versions(id,common_action_id,version_number,status,action_config,published_at)
    VALUES('cav','ca',1,'published',?,?)`).run(JSON.stringify(plan), NOW);
  db.raw.exec("UPDATE common_actions SET current_published_version_id='cav' WHERE id='ca'");
  const created = await startFriendBulkRun(db.db, staff, {
    selection: { kind: 'explicit', friendIds: ['f'] }, operation: { kind: 'run_common_action', commonActionId: 'ca' } as never,
    idempotencyKey: crypto.randomUUID(), confirmIrreversible: true, now: NOW,
  });
  block();
  for (const now of [NOW, LATER, '2026-12-23T11:00:00.000Z']) await processFriendBulkRun(db.db, created.run.id, { now });
  expect(line.pushMessage).not.toHaveBeenCalled();
  expect(db.raw.prepare('SELECT status,error_code FROM friend_bulk_run_items').get()).toEqual({ status, error_code: 'friend_not_following' });
  expect(db.raw.prepare('SELECT success_count,skipped_count FROM friend_bulk_runs').get()).toEqual({ success_count: success, skipped_count: skipped });
});

test('外からの受信の処理は、失敗にせず送らなかった数を返す', async () => {
  block();
  db.raw.exec("INSERT INTO common_actions(id,line_account_id,name,status) VALUES('ca','a','お礼','published')");
  db.raw.prepare(`INSERT INTO common_action_versions(id,common_action_id,version_number,status,action_config)
    VALUES('cav','ca',1,'published',?)`).run(JSON.stringify(SEND_THEN_TAG));
  const result = await executeIncomingWebhookActions(db.db, {
    lineAccountId: 'a', webhookId: 'h', sourceEventId: 'in', payload: { id: 'f' },
    identityMatching: { methods: [{ kind: 'harness_friend_id', path: '$.id' }], onNotFound: 'do_nothing' },
    actions: [{ refKind: 'common_action', refId: 'ca', refVersionId: 'cav' }],
  } as unknown as Parameters<typeof executeIncomingWebhookActions>[1]);
  expect(result).toMatchObject({ matchStatus: 'matched', executed: 1, failed: 0, notSent: 1 });
  expect(tagged()).toBe(true);
  expect(line.pushMessage).not.toHaveBeenCalled();
});

test.each([
  ['friend_add', undefined, undefined, 0], ['message_received', undefined, undefined, 1], ['postback_received', undefined, undefined, 1],
  ['friend_add', 'reply-token', undefined, 1], ['message_received', undefined, '2026-12-23T03:59:00.000Z', 0], ['message_received', undefined, '2026-12-23T04:01:00.000Z', 1],
])('古い自動化も同じ守りで動く（%s・返信の鍵=%s・受信=%s）', async (eventType, replyToken, occurredAt, sent) => {
  block();
  db.raw.prepare(`INSERT INTO automations(id,line_account_id,name,event_type,conditions,actions,is_active) VALUES('old','a','古い案内',?,'{}',?,1)`)
    .run(eventType, JSON.stringify(SEND_THEN_TAG));
  await fireEvent(db.db, eventType, { friendId: 'f', replyToken, occurredAt }, 'token', 'a');
  expect(line.pushMessage.mock.calls.length + line.replyMessage.mock.calls.length).toBe(sent);
  expect(logs()).toBe(sent);
  expect(tagged()).toBe(true);
  const log = db.raw.prepare('SELECT status,actions_result FROM automation_logs').get() as { status: string; actions_result: string };
  expect(log.status).toBe('success');
  expect(log.actions_result.includes(NOT_SENT)).toBe(sent === 0);
});

test('古い自動化は、クーポンの停止を失敗、ブロック中を送らなかったとして分けて残す', async () => {
  line.pushMessage.mockImplementation(async () => { throw new CouponDeliveryBlockedError(); });
  db.raw.prepare(`INSERT INTO automations(id,line_account_id,name,event_type,conditions,actions,is_active) VALUES('old','a','古い案内','friend_add','{}',?,1)`)
    .run(JSON.stringify(SEND_THEN_TAG));
  const fire = async () => {
    await fireEvent(db.db, 'friend_add', { friendId: 'f' }, 'token', 'a');
    const log = db.raw.prepare('SELECT status,actions_result FROM automation_logs ORDER BY rowid DESC LIMIT 1').get() as { status: string; actions_result: string };
    return { status: log.status, send: JSON.parse(log.actions_result)[0] };
  };
  expect(await fire()).toEqual({ status: 'partial', send: { action: 'send_message', success: false, error: COUPON_DELIVERY_MESSAGE } });
  block();
  expect(await fire()).toEqual({ status: 'success', send: { action: 'send_message', success: true, notSent: NOT_SENT } });
  expect(line.pushMessage).toHaveBeenCalledTimes(1);
  expect(tagged()).toBe(true);
});

test('自動化は、クーポンの停止を失敗として残し、送信の枠を閉じる', async () => {
  line.pushMessage.mockImplementation(async () => { throw new CouponDeliveryBlockedError(); });
  await run(await start());
  expect(steps()[0]).toMatchObject({ status: 'failed', error_code: 'coupon_not_deliverable', error_message: COUPON_DELIVERY_MESSAGE });
  expect(openReservations()).toBe(0);
  expect(logs()).toBe(0);
});

describe('受信でフォロー中へ戻した後の自動化', () => {
  const at = (minutes: number) => new Date(Date.parse(NOW) + minutes * 60_000).toISOString();
  const WAIT = { id: 'wait', type: 'wait', params: { durationMinutes: 60 }, onFailure: 'stop' };
  type Return = '受信で復元' | '友だち追加' | '記録なし';
  /** 開始の10分後にブロックし、restoredAt 分に戻る。 */
  async function comeBack(how: Return, restoredAt: number): Promise<void> {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(at(restoredAt)) });
    try {
      await updateFriendFollowStatus(db.db, 'U-f', false, 'a', at(10));
      if (how === '受信で復元') {
        expect(await restoreFollowFromContact(db.db, { lineUserId: 'U-f', lineAccountId: 'a', occurredAt: at(restoredAt), firstDelivery: true })).toBe(true);
      } else if (how === '友だち追加') await updateFriendFollowStatus(db.db, 'U-f', true, 'a', at(restoredAt));
      else follow();
    } finally { vi.useRealTimers(); }
  }
  const sent = () => line.pushMessage.mock.calls.length;
  const last = () => db.raw.prepare("SELECT status,error_message FROM automation_run_steps WHERE step_key='send' ORDER BY rowid DESC").get();
  const followed = (after: number) => db.raw.prepare(`INSERT INTO friend_add_events(id,line_account_id,friend_id,webhook_event_id,friend_kind,occurred_at)
    VALUES('fe','a','f','e','first_time',?)`).run(at(after));

  test.each([
    ['待つの後の予定が復元より前', 'form_submitted', '受信で復元', 90, 0], ['待つの後の予定が復元より後', 'form_submitted', '受信で復元', 30, 1],
    ['友だち追加で始まり、予定は復元より後', 'friend_add', '受信で復元', 30, 0],
    ['友だち追加で始まり、本人がもう一度追加した', 'friend_add', '友だち追加', 30, 1], ['もう一度追加し、予定はその前', 'form_submitted', '友だち追加', 90, 1],
    ['友だち追加で始まり、復元の記録が無い', 'friend_add', '記録なし', 30, 1], ['復元の記録が無く、予定はその前', 'form_submitted', '記録なし', 90, 1],
  ] as const)('%s', async (_name, type, how, restoredAt, count) => {
    const runId = await start(type, [WAIT, ...SEND_THEN_TAG]);
    expect(await run(runId)).toBe('waiting');
    await comeBack(how, restoredAt);
    expect(await run(runId, LATER)).toBe('success');
    expect(sent()).toBe(count);
    expect(last()).toEqual(count ? { status: 'success', error_message: null } : { status: 'skipped', error_message: NOT_SENT });
    // 送らない時も、後ろの処理は続け、送信の枠を残さない。
    expect(tagged()).toBe(true);
    expect(openReservations()).toBe(0);
  });

  const NEXT_DAY = { ...WAIT, params: { mode: 'next_day', sendAtTime: '10:00' } };
  test.each([
    ['60分待つ：1分前', WAIT, 60, 61, 0], ['60分待つ：1分後', WAIT, 60, 59, 1],
    ['翌日の10時：1分前', NEXT_DAY, 1200, 1201, 0], ['翌日の10時：1分後', NEXT_DAY, 1200, 1199, 1],
  ] as const)('「待つ」が明ける予定が復元の前後1分でも決まりどおり：%s', async (_name, wait, due, restoredAt, count) => {
    const runId = await start('form_submitted', [wait, ...SEND_THEN_TAG]);
    await run(runId);
    expect(db.raw.prepare("SELECT json_extract(output_json,'$.resumeAt') due FROM automation_run_steps WHERE step_key='wait'").get()).toEqual({ due: at(due) });
    await comeBack('受信で復元', restoredAt);
    expect(await run(runId, at(due + 5))).toBe('success');
    expect(sent()).toBe(count);
  });

  test.each([['1分前', 29, true], ['1分後', 31, false]] as const)('もとの友だち追加（日本時間の印つき）とやり直しの予定が、復元の%sの時', async (_name, minutes, blocked) => {
    const jst = new Date(Date.parse(at(minutes)) + 9 * 3_600_000).toISOString().replace('Z', '+09:00');
    const runId = await start('friend_add', SEND_THEN_TAG, at(minutes));
    await comeBack('受信で復元', 30);
    followed(minutes);
    db.raw.prepare('UPDATE friend_add_events SET occurred_at=?').run(jst);
    const stopped = async (type: string) =>
      isBlockedForSend(db.db, { friendId: 'f', ...await automationSendTiming({ db: db.db, runId, inputEvent: { type } }) });
    expect([await stopped('friend_add'), await stopped('form_submitted')]).toEqual([blocked, blocked]);
  });

  test('2つ目の「待つ」が復元の後に明ける分は送る', async () => {
    const runId = await start('form_submitted', [WAIT, { ...WAIT, id: 'wait2' }, ...SEND_THEN_TAG]);
    await run(runId);
    await comeBack('受信で復元', 90);
    expect(await run(runId, at(91))).toBe('waiting');
    expect(await run(runId, LATER)).toBe('success');
    expect(sent()).toBe(1);
  });

  test.each([['form_submitted', 0], ['restaurant.reservation.created', 1], ['restaurant.waitlist.invited', 1]] as const)(
    '復元より前に始まった実行の時：%s は %d 通', async (type, count) => {
      const context = { db: db.db, runId: await start('form_submitted'), inputEvent: { type } };
      await comeBack('受信で復元', 30);
      expect(await isBlockedForSend(db.db, { friendId: 'f', ...await automationSendTiming(context) })).toBe(count === 0);
    });

  test('やり直しの予定を、本物の失敗から引き継いで止める', async () => {
    line.pushMessage.mockRejectedValueOnce(Object.assign(new Error('LINE API error: 429'), { status: 429 }));
    const runId = await start('form_submitted');
    expect(await run(runId)).toBe('waiting');
    await comeBack('受信で復元', 90);
    await run(runId, LATER);
    expect(sent()).toBe(1);
  });

  test('復元の後に担当者がやり直す分は送る', async () => {
    const runId = await start('form_submitted', [WAIT, ...SEND_THEN_TAG]);
    await run(runId);
    line.pushMessage.mockRejectedValueOnce(Object.assign(new Error('LINE API error: 400'), { status: 400 }));
    expect(await run(runId, at(61))).toBe('failed');
    await comeBack('受信で復元', 90);
    await retryAutomationRun(db.db, { runId, allowedAccountIds: ['a'], now: at(100) });
    await run(runId, LATER);
    expect(sent()).toBe(2);
  });

  test('遅れて再試行する古い友だち追加では、新しい自動化も古い自動化も送らない', async () => {
    followed(0);
    await comeBack('受信で復元', 30);
    // 実行の開始は復元の後でも、もとの友だち追加はブロックより前。
    const runId = await start('friend_add', SEND_THEN_TAG, at(60));
    expect(await run(runId, at(60))).toBe('success');
    db.raw.exec(`INSERT INTO automations(id,line_account_id,name,event_type,conditions,actions,is_active)
      VALUES('old','a','古い案内','friend_add','{}','[{"type":"send_message","params":{"content":"ようこそ"}}]',1)`);
    await fireEvent(db.db, 'friend_add', { friendId: 'f', occurredAt: at(0) }, 'token', 'a');
    expect(sent()).toBe(0);
    await fireEvent(db.db, 'friend_add', { friendId: 'f', occurredAt: at(60) }, 'token', 'a');
    expect(sent()).toBe(1);
  });

  test('独立レビュー：リース切れの再実行予定が復元より前なら送らない', async () => {
    const runId = await start('form_submitted');
    // Workerが送信処理をつかんで止まり、予定されたリースの期限がブロック中に来た。
    db.raw.prepare("UPDATE automation_runs SET status='running',lease_expires_at=? WHERE id=?").run(at(20),runId);
    db.raw.prepare("UPDATE automation_run_steps SET status='running',started_at=?,lease_expires_at=? WHERE automation_run_id=? AND step_key='send'").run(at(15),at(20),runId);
    await comeBack('受信で復元',30);
    expect(await run(runId,at(60))).toBe('success');
    expect(sent()).toBe(0);
    expect(last()).toMatchObject({status:'skipped',error_message:NOT_SENT});
    expect(tagged()).toBe(true);
  });

  test('独立レビュー：台帳の行を読めないまま遅い友だち追加をイベントバスで受けても古い案内を送らない', async () => {
    await start('friend_add'); // 公開済みの自動化を用意する
    await comeBack('受信で復元',30);
    // 友だち追加イベントの台帳を作れなかった場合も、発生時刻はイベントにある。
    await fireEvent(db.db,'friend_add',{friendId:'f',sourceEventId:'old-no-ledger',occurredAt:at(0)},'token','a');
    expect(sent()).toBe(0);
    await fireEvent(db.db,'friend_add',{friendId:'f',sourceEventId:'new-no-ledger',occurredAt:at(60)},'token','a');
    expect(sent()).toBe(1);
  });

  /** 送る処理をつかんだまま止まった実行にする。つかんだのは minutes 分、期限はその5分後。 */
  const stuck = (runId: string, minutes: number) => {
    db.raw.prepare("UPDATE automation_runs SET status='running',lease_expires_at=? WHERE id=?").run(at(minutes + 5), runId);
    db.raw.prepare("UPDATE automation_run_steps SET status='running',started_at=?,lease_expires_at=? WHERE automation_run_id=? AND step_key='send'").run(at(0), at(minutes + 5), runId);
  };
  test.each([['前に作った実行を、前につかんだ', 0, 29, 0], ['前に作った実行を、後につかんだ', 0, 31, 0], ['後に作った実行を、後につかんだ', 31, 32, 1]] as const)('送る途中で止まった実行の取り直し：復元より%s分は %4$d 通', async (_name, created, minutes, count) => {
    const runId = await start('form_submitted', SEND_THEN_TAG, at(created));
    stuck(runId, minutes);
    await comeBack('受信で復元', 30);
    expect(await run(runId, at(60))).toBe('success');
    expect(sent()).toBe(count);
    expect(tagged()).toBe(true);
    expect(openReservations()).toBe(0);
  });

  test.each([
    ['復元より前に作った', '受信で復元', 'form_submitted', 0, 0], ['復元より後に作った', '受信で復元', 'form_submitted', 31, 1],
    ['復元の記録が無い', '記録なし', 'form_submitted', 0, 1], ['もう一度友だち追加した', '友だち追加', 'form_submitted', 0, 1],
  ] as const)('始める前に止まった実行：%s人には決まりどおり', async (_name, how, type, created, count) => {
    const runId = await start(type, SEND_THEN_TAG, at(created));
    await comeBack(how, 30);
    expect(await run(runId, at(60))).toBe('success');
    expect(sent()).toBe(count);
  });

  test('台帳に行が無い友だち追加の時刻は実行に残し、送信Webhookの本文には出さない', async () => {
    await start('friend_add', [{ id: 'hook', type: 'send_webhook', params: { webhookId: 'w' }, onFailure: 'stop' }]);
    db.raw.exec("DELETE FROM automation_run_steps; DELETE FROM automation_runs; INSERT INTO outgoing_webhooks(id,line_account_id,name,url,event_types,is_active) VALUES('w','a','外部','https://example.test/hook','[]',1)");
    await fireEvent(db.db, 'friend_add', { friendId: 'f', sourceEventId: 'hooked', occurredAt: at(0), eventData: { displayName: '花子' } }, 'token', 'a');
    const input = JSON.parse((db.raw.prepare('SELECT input_event_json j FROM automation_runs').get() as { j: string }).j);
    expect(input).toMatchObject({ displayName: '花子', type: 'friend_add', __followedAt: at(0) });
    const bodies = JSON.stringify(db.raw.prepare('SELECT * FROM outgoing_webhook_deliveries').all());
    expect(bodies).toContain('花子');
    expect(bodies).not.toContain('__followedAt');
  });

  const plannedAt = () => (db.raw.prepare("SELECT json_extract(input_event_json,'$.__plannedAt') at FROM automation_runs").get() as { at: unknown }).at;
  /** 案内のシナリオ（すぐ配信）とリマインダ（目標の時刻に配信）を用意する。 */
  async function guides(): Promise<void> {
    db.raw.exec(`INSERT INTO scenarios(id,name,trigger_type,is_active,delivery_mode,line_account_id,allow_concurrent) VALUES('sc','案内','manual',1,'relative','a',1);
      INSERT INTO scenario_steps(id,scenario_id,step_order,delay_minutes,message_type,message_content) VALUES('ss','sc',1,0,'text','案内です');
      INSERT INTO reminders(id,name,line_account_id,is_active,trigger_type,delivery_mode,lifecycle_status) VALUES('rem','案内','a',1,'manual','countdown','published');
      INSERT INTO reminder_steps(id,reminder_id,offset_minutes,message_type,message_content) VALUES('rs','rem',0,'text','案内です');`);
    await publishScenarioVersion(db.db, 'sc', { staffId: null, idempotencyKey: 'pub' });
  }
  const begin = (type: string) => ({ id: 'begin', type, params: { scenarioId: 'sc', reminderId: 'rem', targetDate: at(180) }, onFailure: 'stop' });
  const begun = (type: string) => (db.raw.prepare(`SELECT COUNT(*) n FROM ${type === 'start_scenario' ? 'friend_scenarios' : 'friend_reminders'}`).get() as { n: number }).n;
  const beginStep = () => db.raw.prepare("SELECT status,error_message FROM automation_run_steps WHERE step_key='begin'").get();
  /** minutes 分に実行を動かし、181分に、登録した物を配る処理まで動かす。 */
  async function runAndDeliver(type: string, runId: string, minutes: number): Promise<void> {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(at(minutes)) });
    try {
      expect(await run(runId, at(minutes))).toBe('success');
      vi.setSystemTime(Date.parse(at(181)));
      const client = { pushMessage: line.pushMessage, pushMessageWithRequestId: line.pushMessage } as unknown as LineClient;
      if (type === 'start_scenario') await processStepDeliveries(db.db, client);
      else await processReminderDeliveries(db.db, client, { now: new Date(at(181)), pause: async () => {}, resolveClient: async () => client });
    } finally { vi.useRealTimers(); }
  }

  describe.each(['start_scenario', 'start_reminder'])('案内を始める処理（%s）', (type) => {
    beforeEach(guides);
    test.each([
      ['待つの後の予定が復元より前', 'form_submitted', '受信で復元', 90, 0], ['待つの後の予定が復元より後', 'form_submitted', '受信で復元', 30, 1],
      ['友だち追加で始まり、予定は復元より後', 'friend_add', '受信で復元', 30, 0], ['友だち追加で始まり、本人がもう一度追加した', 'friend_add', '友だち追加', 30, 1],
      ['復元の記録が無く、予定はその前', 'form_submitted', '記録なし', 90, 1],
    ] as const)('%s', async (_name, event, how, restoredAt, count) => {
      const runId = await start(event, [WAIT, begin(type), TAG]);
      expect(await run(runId)).toBe('waiting');
      await comeBack(how, restoredAt);
      await runAndDeliver(type, runId, 100);
      expect(begun(type)).toBe(count);
      expect(sent()).toBe(count);
      expect(beginStep()).toEqual(count ? { status: 'success', error_message: null } : { status: 'skipped', error_message: '始めなかった（ブロック中に予定が過ぎたため）' });
      expect(tagged()).toBe(true);
    });

    test.each([['前', 0, 0], ['後', 91, 1]] as const)('復元の%sに始まった実行（待つ無し）', async (_name, created, count) => {
      const runId = await start('form_submitted', [begin(type), TAG], at(created));
      await comeBack('受信で復元', 90);
      await runAndDeliver(type, runId, 100);
      expect([begun(type), sent()]).toEqual([count, count]);
    });

    test('復元の後に担当者が再開した分は始める', async () => {
      const runId = await start('form_submitted', [{ ...begin(type), params: {} }]);
      expect(await run(runId)).toBe('failed');
      db.raw.prepare('UPDATE automation_runs SET execution_plan_json=?').run(JSON.stringify([begin(type)]));
      await comeBack('受信で復元', 90);
      await retryAutomationRun(db.db, { runId, allowedAccountIds: ['a'], now: at(95) });
      await runAndDeliver(type, runId, 100);
      expect([begun(type), sent()]).toEqual([1, 1]);
    });
  });

  test('明けた「待つ」を復元の後に拾い、送る直前に止まっても、もとの予定で判断する', async () => {
    const runId = await start('form_submitted', [WAIT, ...SEND_THEN_TAG]);
    expect(await run(runId)).toBe('waiting');
    await comeBack('受信で復元', 90);
    db.raw.prepare("UPDATE automation_run_steps SET status='success',completed_at=? WHERE step_key='wait'").run(at(100));
    db.raw.exec('UPDATE automation_runs SET current_step=1');
    stuck(runId, 100);
    expect(await run(runId, at(110))).toBe('success');
    expect(sent()).toBe(0);
    expect(last()).toMatchObject({ status: 'skipped' });
    expect(tagged()).toBe(true);
  });

  test('復元の後に拾った古い送信が、送る前に失敗して再試行になっても送らない', async () => {
    const runId = await start('form_submitted', [WAIT, ...SEND_THEN_TAG]);
    await run(runId);
    await comeBack('受信で復元', 90);
    const executors = createAutomationActionExecutors({ createLineClient: () => line as never, resolveLineAccessToken: async () => { throw new Error('一時的な失敗'); } });
    expect(await processAutomationRun(db.db, runId, { now: at(100), executors })).toBe('waiting');
    // 前の回が送信の枠を取っているので、送らなかったとは言い切らず、要確認で終える。
    expect(await run(runId, at(102))).toBe('failed');
    expect(last()).toMatchObject({ status: 'failed', error_message: '送信結果は要確認です。自動では送り直しません' });
    expect(sent()).toBe(0);
  });

  test.each([['予定どおりなら復元より前', 5, false, 0], ['予定どおりなら復元より前（間に再試行）', 5, true, 0], ['予定どおりでも復元より後', 40, false, 1]] as const)(
    '遅れて拾った「待つ」の次の「待つ」：%s', async (_name, minutes, retried, count) => {
      const hook = { id: 'hook', type: 'flaky', params: {}, onFailure: 'stop' };
      const runId = await start('form_submitted', [WAIT, hook, { ...WAIT, id: 'wait2', params: { durationMinutes: minutes } }, ...SEND_THEN_TAG]);
      await run(runId);
      await comeBack('受信で復元', 90);
      let failures = retried ? 1 : 0;
      const executors = { ...createAutomationActionExecutors({ createLineClient: () => line as never, resolveLineAccessToken: async () => 'token', emitEvent: async () => {} }),
        flaky: async () => { if (failures-- > 0) throw new Error('一時的な失敗'); } };
      for (const now of [100, 102, 200]) await processAutomationRun(db.db, runId, { now: at(now), executors });
      expect(db.raw.prepare('SELECT status FROM automation_runs').get()).toEqual({ status: 'success' });
      expect(sent()).toBe(count);
    });

  test.each([['再試行', 0], ['担当者の再開', 1]] as const)('復元より前の案内の送り直しが、復元の後に来た時：%s は %d 通', async (how, count) => {
    const runId = await start('form_submitted');
    line.pushMessage.mockImplementation(async () => { throw Object.assign(new Error('LINE API error: 429'), { status: 429 }); });
    // 0・1・6分に失敗し、次の再試行は36分。
    for (const now of [0, 1, 6]) expect(await run(runId, at(now))).toBe('waiting');
    expect(db.raw.prepare('SELECT resume_at FROM automation_runs').get()).toEqual({ resume_at: at(36) });
    if (how === '担当者の再開') expect(await run(runId, at(36))).toBe('failed');
    line.pushMessage.mockReset().mockImplementation(async () => ({ requestId: 'accepted' }));
    await comeBack('受信で復元', how === '再試行' ? 20 : 40);
    if (how === '担当者の再開') await retryAutomationRun(db.db, { runId, allowedAccountIds: ['a'], now: at(50) });
    await run(runId, at(51));
    expect(sent()).toBe(count);
  });

  test('担当者が再開した時刻を、送信Webhookの本文には出さない', async () => {
    db.raw.exec("INSERT INTO outgoing_webhooks(id,line_account_id,name,url,event_types,is_active) VALUES('w','a','外部','https://example.test/hook','[]',1)");
    const runId = await start('form_submitted', [{ id: 'hook', type: 'send_webhook', params: { webhookId: 'none' }, onFailure: 'stop' }]);
    expect(await run(runId)).toBe('failed');
    db.raw.prepare('UPDATE automation_runs SET execution_plan_json=?').run(JSON.stringify([{ id: 'hook', type: 'send_webhook', params: { webhookId: 'w' }, onFailure: 'stop' }]));
    await retryAutomationRun(db.db, { runId, allowedAccountIds: ['a'], now: at(5) });
    await run(runId, at(6));
    expect((db.raw.prepare('SELECT input_event_json j FROM automation_runs').get() as { j: string }).j).toContain('__plannedAt');
    const bodies = JSON.stringify(db.raw.prepare('SELECT * FROM outgoing_webhook_deliveries').all());
    expect(bodies).toContain('form_submitted');
    expect(bodies).not.toContain('__plannedAt');
  });


  test.each([30,90])('独立試験：古い待機記録（dueAtなし）復元%d分', async (restore) => {
    const id=await start('form_submitted',[WAIT,...SEND_THEN_TAG]);
    expect(await run(id)).toBe('waiting');
    db.raw.exec("UPDATE automation_run_steps SET output_json=json_remove(output_json,'$.dueAt') WHERE step_key='wait'; UPDATE automation_runs SET input_event_json=json_remove(input_event_json,'$.__plannedAt')");
    await comeBack('受信で復元',restore);
    expect(await run(id,at(100))).toBe('success');
    expect(sent()).toBe(restore===30?1:0);
  });

  test('独立試験：担当者の再開時刻を後続処理へ持ち越し、API詳細には出さない', async () => {
    await guides();
    const hook={id:'hook',type:'flaky',params:{},onFailure:'stop'};
    const id=await start('form_submitted',[WAIT,hook,SEND,begin('start_scenario'),{...begin('start_reminder'),id:'reminder'},TAG]);
    const executors={...createAutomationActionExecutors({now:()=>at(100)}),flaky:async()=>{throw new AutomationActionError('bad','見本の失敗',false)}};
    expect(await processAutomationRun(db.db,id,{now:at(0),executors})).toBe('waiting');
    expect(await processAutomationRun(db.db,id,{now:at(61),executors})).toBe('failed');
    await comeBack('受信で復元',90);
    await retryAutomationRun(db.db,{runId:id,allowedAccountIds:['a'],now:at(95)});
    expect(await processAutomationRun(db.db,id,{now:at(100),executors:{...executors,flaky:async()=>{}}})).toBe('success');
    expect([sent(),begun('start_scenario'),begun('start_reminder'),tagged()]).toEqual([1,1,1,true]);
    expect(JSON.stringify(await getAutomationExecutionRun(db.db,{runId:id,allowedAccountIds:['a']}))).not.toContain('__plannedAt');
    expect(JSON.stringify(await getAutomationExecutionRunSteps(db.db,id))).not.toContain('__plannedAt');
  });

  test('独立試験：予定を保持する実行は二重取得されず一覧も正しい', async () => {
    const id=await start('form_submitted',[WAIT,...SEND_THEN_TAG]);
    expect(await run(id)).toBe('waiting');
    const list=async()=>(await getFriendUpcomingItems(db.db,'f','a',at(30))).find(x=>x.id===id);
    expect((await list())?.scheduledAt).toBe(at(60));
    db.raw.prepare("UPDATE automation_runs SET status='running',lease_expires_at=? WHERE id=?").run(at(70),id);
    expect((await list())?.scheduledAt).toBeNull();
    const executors=createAutomationActionExecutors({now:()=>at(75)});
    expect((await processDueAutomationRuns(db.db,{now:at(65),executors})).processed).toBe(0);
    expect((await processDueAutomationRuns(db.db,{now:at(75),executors})).processed).toBe(1);
    expect((await processDueAutomationRuns(db.db,{now:at(80),executors})).processed).toBe(0);
    expect(await list()).toBeUndefined();
    expect(sent()).toBe(1);
  });

  test('独立試験：遅れて始めた待つが明けた直後に停止しても次の待つの本来の予定を維持', async () => {
    const id=await start('form_submitted',[WAIT,{...WAIT,id:'wait2',params:{durationMinutes:5}},...SEND_THEN_TAG]);
    // 0分作成、100分に初回待機を始める。予定60分、実際の再開160分。
    expect(await run(id,at(100))).toBe('waiting');
    expect(plannedAt()).toBe(at(60));
    await comeBack('受信で復元',90);
    // 160分に待機を完了し、次の待ちを確保する前に停止した状態。
    db.raw.prepare("UPDATE automation_run_steps SET status='success',completed_at=? WHERE step_key='wait'").run(at(160));
    db.raw.prepare("UPDATE automation_runs SET status='running',current_step=1,lease_expires_at=? WHERE id=?").run(at(165),id);
    expect(await run(id,at(170))).toBe('waiting');
    expect(await run(id,at(180))).toBe('success');
    expect(sent()).toBe(0);
  });

  test('独立試験：遅れて拾った自動再試行完了直後の停止でも次の待つの本来の予定を維持', async () => {
    const hook={id:'hook',type:'flaky',params:{},onFailure:'stop'};
    const id=await start('form_submitted',[hook,WAIT,...SEND_THEN_TAG]);
    const executors={...createAutomationActionExecutors({now:()=>at(200)}),flaky:async()=>{throw new Error('一時失敗')}};
    // 0分作成。遅れて100分に実行し失敗、再試行の予定1分、実際101分。
    expect(await processAutomationRun(db.db,id,{now:at(100),executors})).toBe('waiting');
    await comeBack('受信で復元',90);
    // 再試行成功直後（output_jsonは結果に置き換わる）に停止。
    db.raw.prepare("UPDATE automation_run_steps SET status='success',output_json='null',completed_at=?,retry_at=NULL WHERE step_key='hook'").run(at(101));
    db.raw.prepare("UPDATE automation_runs SET status='running',current_step=1,lease_expires_at=? WHERE id=?").run(at(106),id);
    expect(await run(id,at(110))).toBe('waiting');
    expect(await run(id,at(200))).toBe('success');
    expect(sent()).toBe(0);
  });
});
