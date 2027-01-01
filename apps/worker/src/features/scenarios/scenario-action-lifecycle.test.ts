import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { enrollFriendInScenario, parseScenarioVersionActions, publishScenarioVersion } from '@line-crm/db';
import cases from './scenario-action-contract-cases.json';
import { createTestD1, insertFriend, type SqliteD1 } from '../../test-utils/d1-sqlite.js';
import { saveScenarioDraft } from './scenario-contract.js';
import { pinnedActionsToRows, runScenarioActions } from './scenario-actions.js';
import { handleQuestionAnswer } from './scenario-question-answer.js';
import { scenarioDeliveryActionIssue } from '../../services/scenario-delivery-action-validation.js';

let store: SqliteD1;
const push = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock('@line-crm/line-sdk', async original => ({ ...await original<object>(), LineClient: class { pushMessage = push; replyMessage = push; } }));
beforeEach(() => {
  store = createTestD1();
  store.raw.exec(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret) VALUES ('a','a','店','token','');
    INSERT INTO scenarios (id, name, trigger_type, line_account_id) VALUES ('s','案内','manual','a');
    INSERT INTO scenario_steps (id, scenario_id, step_order, message_type, message_content) VALUES ('step','s',0,'text','案内');
    INSERT INTO tags (id,name,line_account_id) VALUES ('tag','対象','a');
    INSERT INTO friend_fields (id,name,field_key,type) VALUES ('field','名前','name','text');
    INSERT INTO support_marks (id,name) VALUES ('mark','対応中');
    UPDATE line_accounts SET tenant_id=(SELECT id FROM tenants LIMIT 1);
    INSERT INTO support_mark_scopes (mark_id,tenant_id,line_account_id,created_at) SELECT 'mark',tenant_id,'a','2027-01-01' FROM line_accounts WHERE id='a';
    INSERT INTO common_vars (id,name,var_key,type,value,line_account_id) VALUES ('var','回数','visits','number','0','a');
    INSERT INTO templates (id, name, line_account_id, message_type, message_content, published_at) VALUES ('t','案内','a','text','テンプレート','2027-01-01');
    INSERT INTO reminders (id, name, line_account_id, lifecycle_status, is_active) VALUES ('r','来店前','a','published',1);
    INSERT INTO events (id, name, line_account_id, is_published, lifecycle_status, reminder_day_before_enabled) VALUES ('e','相談会','a',1,'published',0);
    INSERT INTO event_slots (id, event_id, starts_at, ends_at, capacity) VALUES ('slot','e','2099-01-01T10:00:00Z','2099-01-01T11:00:00Z',10);`);
  insertFriend(store.raw, 'f', { line_account_id: 'a', line_user_id: 'Uf' });
});
afterEach(() => { store.raw.close(); vi.clearAllMocks(); });


async function verifyCase({ actionType, config, draftType }: (typeof cases)[number]) {
  const actions = (['step_sent', 'scenario_completed', 'choice_selected'] as const).map((hook, index) => ({
    id: `act-${index}`, scenarioId: 's', actionType, config, hook, stepId: hook === 'scenario_completed' ? null : 'step',
    choiceIndex: hook === 'choice_selected' ? 0 : null, sortOrder: index, condition: null, repeatOnRefire: true,
  }));
  expect(await scenarioDeliveryActionIssue(store.db, 'a', actionType, config)).toBeNull();
  const draft = actions.map((action) => ({ id: action.id, hook: action.hook, stepId: action.stepId, choiceKey: action.choiceIndex === null ? null : String(action.choiceIndex), type: draftType, params: config, condition: null, onFailure: 'stop', sortOrder: action.sortOrder * 10 }));
  expect(draft.map(action => action.type)).toEqual(draftType ? [draftType, draftType, draftType] : []);
  await saveScenarioDraft(store.db, { scenarioId: 's', lineAccountId: 'a', expectedVersion: 0, staffId: 'owner', afterActions: draft });
  for (const action of actions) {
    store.raw.prepare(`INSERT INTO scenario_actions (id,scenario_id,hook,step_id,choice_index,sort_order,action_type,config_json,repeat_on_refire)
      VALUES (?,'s',?,?,?,?,?,?,1)`).run(action.id, action.hook, action.stepId, action.choiceIndex, action.sortOrder, actionType, JSON.stringify(config));
  }
  store.raw.prepare('UPDATE scenario_steps SET question_json=? WHERE id=?').run(JSON.stringify({ text: '選んでください', tapMode: 'single', choices: [{ label: 'はい', behavior: 'none' }] }), 'step');
  const published = await publishScenarioVersion(store.db, 's', { staffId: null, idempotencyKey: 'matrix' });
  await enrollFriendInScenario(store.db, 'f', 's');
  const rows = pinnedActionsToRows(parseScenarioVersionActions(published));
  expect(rows.map(row => row.action_type)).toEqual([actionType, actionType, actionType]);
  for (const row of rows) {
    if (actionType === 'scenario') store.raw.exec("UPDATE friend_scenarios SET status='active'");
    const options = { fires: 'pinned' as const, accountId: 'a', sourceEventId: `event-${row.id}`,
      executorDependencies: { resolveLineAccessToken: async () => 'token', createLineClient: () => ({ pushMessage: push, linkRichMenuToUser: async () => ({}), unlinkRichMenuFromUser: async () => ({}) }) } };
    if (row.hook === 'choice_selected') {
      const answer = { kind: 'version' as const, stepId: `${published.id}:0`, choiceIndex: 0, lineAccountId: 'a' };
      expect(await handleQuestionAnswer(store.db, { pushMessage: push, replyMessage: push } as never, { id: 'f', line_user_id: 'Uf' }, answer, 'reply')).toMatchObject({ handled: true });
      expect(await handleQuestionAnswer(store.db, { pushMessage: push, replyMessage: push } as never, { id: 'f', line_user_id: 'Uf' }, answer, 'reply2')).toMatchObject({ repeat: true });
    } else {
      const execute = () => runScenarioActions(store.db, { ...options, scenarioId: 's', friendId: 'f', hook: row.hook, stepId: row.hook === 'step_sent' ? 'step' : null });
      expect((await execute()).failed).toBe(0);
      expect((await execute()).failed).toBe(0);
    }
    if (actionType === 'scenario') expect(store.raw.prepare('SELECT status FROM friend_scenarios').get()).toEqual({ status: 'paused' });
    if (actionType === 'event_booking') {
      expect(store.raw.prepare('SELECT COUNT(*) n FROM event_bookings').get()).toEqual({ n: 1 });
      store.raw.exec('DELETE FROM event_bookings');
    }
  }
  if (actionType.startsWith('send_')) {
    const body = actionType === 'send_template' ? 'テンプレート' : '本文';
    expect(push.mock.calls.filter(call => JSON.stringify(call).includes(body))).toHaveLength(3);
  }
  if (actionType === 'tag') expect(store.raw.prepare('SELECT tag_id FROM friend_tags').all()).toEqual([{ tag_id: 'tag' }]);
  if (actionType === 'friend_field') expect(store.raw.prepare('SELECT value FROM friend_field_values').get()).toEqual({ value: '値' });
  if (actionType === 'support_mark') expect(store.raw.prepare("SELECT support_mark_id FROM friends WHERE id='f'").get()).toEqual({ support_mark_id: 'mark' });
  if (actionType === 'common_var') expect(store.raw.prepare("SELECT value FROM common_vars WHERE id='var'").get()).toEqual({ value: '3' });
  if (actionType === 'reminder') expect(store.raw.prepare('SELECT COUNT(*) n FROM friend_reminders').get()).toEqual({ n: 3 });

}

it.each(cases)('$actionTypeは下書き・公開の写し・各発火点で同じ動作になり再実行で増えない', verifyCase);

it('複数店イベントは対象店でも通・完了・選択肢から実行できる', async () => {
  store.raw.exec(`INSERT INTO line_accounts (id,channel_id,name,channel_access_token,channel_secret,tenant_id) SELECT 'b','b','別店','','',tenant_id FROM line_accounts WHERE id='a';
    UPDATE events SET line_account_id='b',target_type='multi-account-dedup',account_ids='["a","b"]'`);
  await verifyCase(cases.find(item => item.actionType === 'event_booking')!);
});


it.each([
  ['template-deleted', "UPDATE templates SET deleted_at='2027-01-01'", 'send_template', { templateId: 't' }],
  ['template-multiple', `UPDATE templates SET message_bubbles_json='[{"id":"1","type":"text","content":{}}]'`, 'send_template', { templateId: 't' }],
  ['template-draft', 'UPDATE templates SET published_version=0', 'send_template', { templateId: 't' }],
  ['reminder-draft', "UPDATE reminders SET lifecycle_status='draft'", 'reminder', { reminderId: 'r' }],
  ['reminder-deleted', "UPDATE reminders SET deleted_at='2027-01-01'", 'reminder', { reminderId: 'r' }],
  ['reminder-foreign', "UPDATE reminders SET line_account_id=NULL", 'reminder', { reminderId: 'r' }],
  ['event-draft', "UPDATE events SET lifecycle_status='draft', is_published=0", 'event_booking', { eventId: 'e' }],
  ['event-deleted', "UPDATE events SET deleted_at='2027-01-01'", 'event_booking', { eventId: 'e' }],
  ['slot-mismatch', "UPDATE event_slots SET event_id='other'", 'event_booking', { eventId: 'e', slotId: 'slot' }],
] as const)('利用できない参照を断る: %s', async (_name, sql, type, config) => {
  store.raw.exec(sql);
  expect(await scenarioDeliveryActionIssue(store.db, 'a', type, config)).not.toBeNull();
});

it('停止済みリマインダの解除と未公開イベントの取消は保存できる', async () => {
  store.raw.exec("UPDATE reminders SET lifecycle_status='stopped'; UPDATE events SET lifecycle_status='draft', is_published=0");
  expect(await scenarioDeliveryActionIssue(store.db, 'a', 'reminder', { reminderId: 'r', op: 'stop' })).toBeNull();
  expect(await scenarioDeliveryActionIssue(store.db, 'a', 'event_booking', { eventId: 'e', op: 'cancel' })).toBeNull();
});

it.each(['missing', 'archived'])('共通情報が%sなら通常・選択肢とも値と履歴と受領記録を増やさない', async (state) => {
  const config = { op: 'add', varKey: 'visits', value: 1 };
  store.raw.prepare(`INSERT INTO scenario_actions (id,scenario_id,hook,step_id,action_type,config_json) VALUES ('numeric','s','step_sent','step','common_var',?)`).run(JSON.stringify(config));
  store.raw.prepare(`UPDATE scenario_steps SET question_json=? WHERE id='step'`).run(JSON.stringify({ text: '選んでください', tapMode: 'single', choices: [{ label: 'はい', behavior: 'action', actions: [{ actionType: 'common_var', config, onFailure: 'stop' }] }] }));
  const published = await publishScenarioVersion(store.db, 's', { staffId: null, idempotencyKey: 'numeric' });
  await enrollFriendInScenario(store.db, 'f', 's');
  store.raw.exec(state === 'missing' ? 'DELETE FROM common_vars' : "UPDATE common_vars SET archived_at='2027-01-01'");
  expect((await runScenarioActions(store.db, { scenarioId: 's', friendId: 'f', hook: 'step_sent', stepId: 'step', accountId: 'a', sourceEventId: 'numeric' })).failed).toBe(1);
  await handleQuestionAnswer(store.db, { pushMessage: push, replyMessage: push } as never, { id: 'f', line_user_id: 'Uf' }, { kind: 'version', stepId: `${published.id}:0`, choiceIndex: 0, lineAccountId: 'a' }, 'reply');
  expect(store.raw.prepare("SELECT COUNT(*) n FROM audit_events WHERE source_kind='scenario_numeric_action'").get()).toEqual({ n: 0 });
  expect(store.raw.prepare('SELECT COUNT(*) n FROM common_var_versions').get()).toEqual({ n: 0 });
  if (state === 'archived') expect(store.raw.prepare('SELECT value FROM common_vars').get()).toEqual({ value: '0' });
});
