import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { getAutomationExecutionRun } from '@line-crm/db';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { createAutomationActionExecutors } from '../features/automations/automation-action-executors.js';
import { processAutomationRun, startAutomationRun } from '../features/automations/automation-engine.js';
import { processBroadcastAfterActions } from '../features/broadcasts/broadcast-after-actions.js';
import { processFriendBulkRun, startFriendBulkRun } from '../features/friends/friend-bulk-runs.js';
import { runAutoReplyAction } from '../features/auto-replies/auto-reply-operator-action.js';
import { runActionRows, type ScenarioActionRow } from '../features/scenarios/scenario-actions.js';
import { runWebinarTriggerActions } from '../features/webinars/webinar-action-runner.js';
import { handleCarouselTap } from './carousel-tap.js';
import { fireEvent } from './event-bus.js';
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
  expect(await runActionRows(db.db, [sendRow], 'f', { sourceEventId: 'step' })).toMatchObject({ failed: 0 });
  expect(line.pushMessage).not.toHaveBeenCalled();
  expect(await runAutoReplyAction(db.db, sendRow, 'f', { lineAccountId: 'a', sourceEventId: 'reply' })).toMatchObject({ executed: 1, failed: 0 });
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
  ['friend_add', undefined, 0], ['message_received', undefined, 1], ['postback_received', undefined, 1], ['friend_add', 'reply-token', 1],
])('古い自動化も同じ守りで動く（%s・返信の鍵=%s）', async (eventType, replyToken, sent) => {
  block();
  db.raw.prepare(`INSERT INTO automations(id,line_account_id,name,event_type,conditions,actions,is_active) VALUES('old','a','古い案内',?,'{}',?,1)`)
    .run(eventType, JSON.stringify(SEND_THEN_TAG));
  await fireEvent(db.db, eventType, { friendId: 'f', replyToken }, 'token', 'a');
  expect(line.pushMessage.mock.calls.length + line.replyMessage.mock.calls.length).toBe(sent);
  expect(logs()).toBe(sent);
  expect(tagged()).toBe(true);
  const log = db.raw.prepare('SELECT status,actions_result FROM automation_logs').get() as { status: string; actions_result: string };
  expect(log.status).toBe('success');
  expect(log.actions_result.includes(NOT_SENT)).toBe(sent === 0);
});
