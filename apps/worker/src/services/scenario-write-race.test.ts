import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { Miniflare } from 'miniflare';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { friendOfOwnerCondition, publishScenarioVersion, resumeFriendScenarioById } from '@line-crm/db';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import { runActionRows, runScenarioActions } from '../features/scenarios/scenario-actions/index.js';
import { testSendSteps } from '../features/scenarios/scenario-test-send/index.js';
import { handleQuestionAnswer } from '../features/scenarios/scenario-question-answer/index.js';
import { executeConfiguredAction } from './action-execution-context.js';
import events from '../routes/events.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { pushImmediateFirstStep } from './immediate-first-step.js';
import { moveAfterCompletion } from './scenario-completion-move.js';
import { finishScenario, processStepDeliveries } from './step-delivery.js';

/*
 * 確かめてから書く・送るまでの間に変わり得る物と、シナリオの書き込みの口の表。
 * どのマスも、口が実際に書く（送る）直前に変更を割り込ませて確かめる。
 */
const hook = vi.hoisted(() => ({ beforeSend: null as null | (() => void), sends: [] as string[] }));
vi.mock('./auto-track.js', () => ({
  decorateForFriendPush: vi.fn(async (_db: unknown, messageType: string, content: string) => {
    hook.beforeSend?.();
    return { messageType, content };
  }),
}));
const push = vi.hoisted(() => async (to: string) => { hook.sends.push(to); return {}; });
vi.mock('@line-crm/line-sdk', async (importOriginal) => ({
  ...await importOriginal<typeof import('@line-crm/line-sdk')>(),
  LineClient: class { pushMessage = push; },
}));

let testDb: SqliteD1;
const run = (sql: string, ...args: unknown[]) => testDb.raw.prepare(sql).run(...args);
const has = (sql: string, ...args: unknown[]) => testDb.raw.prepare(sql).get(...args) !== undefined;
const publish = (id: string) => publishScenarioVersion(testDb.db, id, { staffId: null, idempotencyKey: crypto.randomUUID() });
const PAST = '2026-01-01T00:00:00+09:00';

/** pattern の書き込みを流す直前に、ほかの人の変更を1回だけ割り込ませる D1。 */
function racing(pattern: RegExp, change: () => unknown): { db: D1Database; reached: () => boolean } {
  let reached = false;
  const originals = new WeakMap<object, { sql: string; statement: D1PreparedStatement }>();
  const hit = async (sql: string) => { if (!reached && pattern.test(sql)) { reached = true; await change(); } };
  const wrap = (sql: string, statement: D1PreparedStatement): D1PreparedStatement => {
    const proxy = {
      bind: (...args: unknown[]) => wrap(sql, statement.bind(...args)),
      run: async () => { await hit(sql); return statement.run(); },
      all: async () => { await hit(sql); return statement.all(); },
      first: async (column?: string) => { await hit(sql); return column === undefined ? statement.first() : statement.first(column); },
    } as unknown as D1PreparedStatement;
    originals.set(proxy, { sql, statement });
    return proxy;
  };
  const db = {
    prepare: (sql: string) => wrap(sql, testDb.db.prepare(sql)),
    batch: async (items: D1PreparedStatement[]) => {
      const plain = items.map((item) => originals.get(item)!);
      for (const { sql } of plain) await hit(sql);
      return testDb.db.batch(plain.map(({ statement }) => statement));
    },
  } as unknown as D1Database;
  return { db, reached: () => reached };
}

function enroll(id: string, scenarioId: string, status: string, extra: { friend?: string; previous?: string } = {}) {
  run(`INSERT INTO friend_scenarios (id, friend_id, scenario_id, current_step_order, status, started_at, next_delivery_at, published_version_id, previous_scenario_id, updated_at)
       SELECT ?, ?, id, -1, ?, ?, ?, current_published_version_id, ?, ? FROM scenarios WHERE id = ?`,
    id, extra.friend ?? 'f', status, PAST, PAST, extra.previous ?? null, PAST, scenarioId);
}
const statusOf = (scenarioId: string) => (testDb.raw.prepare('SELECT status FROM friend_scenarios WHERE scenario_id = ?').get(scenarioId) as { status: string } | undefined)?.status;

beforeEach(async () => {
  hook.sends.length = 0;
  hook.beforeSend = null;
  testDb = createTestD1({ loginPolicy: 'off' });
  run(`INSERT OR IGNORE INTO tenants (id, name) VALUES (?, '本社')`, DEFAULT_TENANT_ID);
  run(`INSERT INTO tenants (id, name) VALUES ('tenant-other', '別の統括')`);
  for (const [id, tenant] of [['acc-1', DEFAULT_TENANT_ID], ['acc-2', null], ['acc-3', DEFAULT_TENANT_ID], ['acc-other', 'tenant-other']]) {
    run(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id, is_active)
         VALUES (?, ?, ?, 'token', 'secret', ?, 1)`, id, `ch-${id}`, id, tenant);
  }
  for (const id of ['store', 'next']) {
    run(`INSERT INTO scenarios (id, name, trigger_type, line_account_id, is_active) VALUES (?, ?, 'manual', 'acc-1', 1)`, id, id);
    run(`INSERT INTO scenario_steps (id, scenario_id, step_order, delay_minutes, message_type, message_content) VALUES (?, ?, 0, 0, 'text', '本文')`, `${id}-step`, id);
  }
  run(`INSERT INTO tags (id, name, line_account_id, normalized_name) VALUES ('tag', 'タグ', 'acc-1', 'タグ')`);
  run(`INSERT INTO support_marks (id, name, color) VALUES ('mark', '印', '#444444')`);
  run(`INSERT INTO support_mark_scopes (mark_id, tenant_id, line_account_id, created_at) VALUES ('mark', ?, 'acc-1', '2026-09-01')`, DEFAULT_TENANT_ID);
  run(`INSERT INTO friend_fields (id, name, field_key, type, status) VALUES ('field', '欄', 'field', 'text', 'active')`);
  run(`INSERT INTO friend_field_scopes (field_id, tenant_id, line_account_id, created_at) VALUES ('field', ?, 'acc-1', '2026-09-01')`, DEFAULT_TENANT_ID);
  run(`INSERT INTO users (id) VALUES ('person')`);
  run(`INSERT INTO friends (id, line_user_id, display_name, is_following, line_account_id, user_id) VALUES ('f', 'U-f', 'f', 1, 'acc-1', 'person')`);
  for (const id of ['store', 'next']) await publish(id);
});

type Act = (db: D1Database) => Promise<unknown>;
const action = (type: string, config: unknown, sourceEventId?: string): Act => async (db) => {
  run(`INSERT INTO scenario_actions (id, scenario_id, hook, sort_order, action_type, config_json) VALUES ('a', 'store', 'scenario_completed', 0, ?, ?)`, type, JSON.stringify(config));
  await runScenarioActions(db, { scenarioId: 'store', hook: 'scenario_completed', friendId: 'f', accountId: 'acc-1', sourceEventId });
};
const answer = (choice: Record<string, unknown>): Act => async (db) => {
  run('UPDATE scenario_steps SET question_json = ? WHERE id = ?',
    JSON.stringify({ text: '選んでください', tapMode: 'single', choices: [{ label: 'はい', behavior: 'none', ...choice }] }), 'store-step');
  await press(db, undefined);
};
const press = (db: D1Database, replyToken: string | undefined) => handleQuestionAnswer(db,
  { replyMessage: async () => { hook.sends.push('reply'); return {}; }, pushMessage: push } as never, { id: 'f', line_user_id: 'U-f' },
  { kind: 'live', stepId: 'store-step', choiceIndex: 0, lineAccountId: 'acc-1' }, replyToken);
/** 質問への返信。先に1回押しておけば、もう一度押した時の返信になる。 */
const replies = (replyToken?: string): Pick<Mouth, 'prepare' | 'act' | 'done'> => ({
  prepare: () => run('UPDATE scenario_steps SET question_json = ? WHERE id = ?', JSON.stringify({ text: '選んでください', tapMode: 'single',
    choices: [{ label: 'はい', behavior: 'none', reply: 'ありがとう', repeatReply: 'もう受け付けました' }] }), 'store-step'),
  act: (db) => press(db, replyToken),
  done: () => hook.sends.includes(replyToken ? 'reply' : 'U-f'),
});
const pressedBefore = async () => { await replies().prepare!(); await press(testDb.db, undefined); hook.sends.length = 0; };
const deliver: Act = (db) => processStepDeliveries(db, { pushMessage: push } as never);
const immediate = (mode: 'once' | 'every-click'): Act => (db) => pushImmediateFirstStep(db, 'f', 'store', { defaultAccessToken: 'token' }, { mode });

const tagged = () => has(`SELECT 1 FROM friend_tags WHERE friend_id = 'f' AND tag_id = 'tag'`);
const giveTag = () => run(`INSERT INTO friend_tags (friend_id, tag_id) VALUES ('f', 'tag')`);
const value = () => (testDb.raw.prepare(`SELECT value FROM friend_field_values WHERE friend_id = 'f'`).get() as { value: string } | undefined)?.value;
const giveValue = () => run(`INSERT INTO friend_field_values (friend_id, field_id, value, updated_at) VALUES ('f', 'field', '1', '2026-01-01')`);

/** 友だちの店の値を足すので、移った先の店にも同じ名前の値を置く。 */
const giveVar = () => { for (const [id, first] of [['acc-1', '1'], ['acc-2', '1'], ['acc-other', '10']])
  run(`INSERT INTO common_vars (id, line_account_id, name, var_key, value) VALUES (?, ?, '在庫', 'stock', ?)`, `var-${id}`, id, first); };

/** 参照する物を別の統括の物にする変更。 */
const TAG = `UPDATE tags SET line_account_id = 'acc-other' WHERE id = 'tag'`;
const NEXT = `UPDATE scenarios SET line_account_id = 'acc-other' WHERE id = 'next'`;
const FIELD = `UPDATE friend_field_scopes SET tenant_id = 'tenant-other' WHERE field_id = 'field'`;
const MARK = `UPDATE support_mark_scopes SET tenant_id = 'tenant-other' WHERE mark_id = 'mark'`;
const LINKED = `UPDATE friends SET line_account_id = 'acc-other' WHERE id = 'linked'`;

/** 断る＝書かない・送らない。書く＝その変更は、この口の可否に関わらない。対象なし＝この口が使わない物。 */
type Cell = '断る' | '書く' | '対象なし';
interface Mouth {
  name: string;
  /** 口が書く文。null は、本文を組み立てた後・送る前に割り込む。 */
  write: RegExp | null;
  prepare?: () => unknown;
  act: Act;
  done: () => boolean;
  /** 参照する物の変更と、版が見えなくなるシナリオ。 */
  resource: string | (() => Promise<void>) | null;
  version?: 'store' | 'next';
  /** 統括の境界とは別の決まりで、書く先が無くなる時。 */
  stopsWhen?: '同じ統括の別の店' | '店が未定';
  cells: { 友だちの店: Cell; 参照する物の店: Cell; シナリオの統括: Cell; 公開版: Cell };
}
const USES_RESOURCE: Mouth['cells'] = { 友だちの店: '断る', 参照する物の店: '断る', シナリオの統括: '断る', 公開版: '書く' };
const STARTS: Mouth['cells'] = { 友だちの店: '断る', 参照する物の店: '断る', シナリオの統括: '断る', 公開版: '断る' };
const SENDS: Mouth['cells'] = { 友だちの店: '断る', 参照する物の店: '対象なし', シナリオの統括: '断る', 公開版: '書く' };
const ADD = /INTO friend_tags/, REMOVE = /DELETE FROM friend_tags/, START = /INTO friend_scenarios/;
const STOP = /UPDATE friend_scenarios SET[^;]*status\s*=\s*'paused'/, RESUME = /UPDATE friend_scenarios SET[^;]*status\s*=\s*'active'/;
/** 送る直前に相手を確かめる読み取り。ここを通らない送り方は、割り込みに届かず赤くなる。 */
const SEND_GATE = /SELECT f\.line_account_id AS account FROM friends f/;
const sendMessage = { messageType: 'text', content: 'お知らせ' };
const reach = async () => { run(`UPDATE scenario_steps SET on_reach_tag_id = 'tag' WHERE id = 'store-step'`); await publish('store'); enroll('e', 'store', 'active'); };

const BOOK = /INTO event_bookings/, CANCEL = /UPDATE event_bookings SET/, REMIND = /INTO friend_reminders/, UNREMIND = /UPDATE friend_reminders SET/;
const startReminder = { op: 'start', reminderId: 'reminder', targetDate: '2099-01-01' };
const giveEvent = () => {
  run(`INSERT INTO events (id, name, line_account_id, target_type, account_ids, is_published, lifecycle_status, requires_approval)
       VALUES ('event', '会', 'acc-1', 'multi-account-dedup', '["acc-1","acc-2"]', 1, 'published', 0)`);
  run(`INSERT INTO event_slots (id, event_id, starts_at, ends_at, is_active) VALUES ('slot', 'event', '2099-01-01T00:00:00.000Z', '2099-01-01T01:00:00.000Z', 1)`);
};
/** 管理画面のイベント編集。対象店の変更も、この口が書く。 */
const editEvent = async (body: Record<string, unknown>, from = 'acc-1') => {
  const app = new Hono<{ Variables: { staff: unknown } }>();
  app.use('*', async (c, next) => { c.set('staff', { id: 'staff', role: 'owner', tenantId: DEFAULT_TENANT_ID }); await next(); });
  app.route('/', events as never);
  const { version } = testDb.raw.prepare(`SELECT version FROM events WHERE id = 'event'`).get() as { version: number };
  const response = await app.request(`/api/events/admin/events/event?account_id=${from}`,
    { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, expected_version: version }) }, { DB: testDb.db });
  expect([response.status, await response.text()]).toEqual([200, expect.any(String)]);
};
const stores = (...ids: string[]) => ({ target_type: 'multi-account-dedup', account_ids: ids });
const leaveStore = () => editEvent(stores('acc-2', 'acc-3'));
const giveBooking = () => run(`INSERT INTO event_bookings (id, line_account_id, event_id, slot_id, friend_id, status, requested_at, identity_key, party_size)
  VALUES ('booking', 'acc-1', 'event', 'slot', 'f', 'confirmed', '2026-01-01', 'k', 1)`);
const giveReminder = () => run(`INSERT INTO reminders (id, name, line_account_id, lifecycle_status, is_active) VALUES ('reminder', '来店前日', 'acc-1', 'published', 1)`);
const giveReminding = () => run(`INSERT INTO friend_reminders (id, friend_id, reminder_id, target_date, status) VALUES ('fr', 'f', 'reminder', '2099-01-01', 'active')`);
const only = (table: string) => (testDb.raw.prepare(`SELECT status FROM ${table}`).get() as { status: string } | undefined)?.status;
const bookingStatus = () => only('event_bookings');
const reminderStatus = () => only('friend_reminders');

const MOUTHS: Mouth[] = [
  { name: 'アクションのタグ付与', write: ADD, act: action('tag', { op: 'add', tagIds: ['tag'] }), done: tagged, resource: TAG, cells: USES_RESOURCE },
  { name: 'アクションのタグ除去', write: REMOVE, prepare: giveTag, act: action('tag', { op: 'remove', tagIds: ['tag'] }), done: () => !tagged(), resource: TAG, cells: USES_RESOURCE },
  { name: 'アクションのタグ除去（受領の控えつき）', write: REMOVE, prepare: giveTag, act: action('tag', { op: 'remove', tagIds: ['tag'] }, 'event'), done: () => !tagged(), resource: TAG, cells: USES_RESOURCE },
  { name: '到達した時のタグ（定期）', write: ADD, prepare: reach, act: deliver, done: tagged, resource: TAG, cells: USES_RESOURCE },
  { name: '到達した時のタグ（1通目）', write: ADD, prepare: reach, act: immediate('once'), done: tagged, resource: TAG, cells: USES_RESOURCE },
  { name: '質問のタグ付与', write: ADD, act: answer({ addTagIds: ['tag'] }), done: tagged, resource: TAG, cells: USES_RESOURCE },
  { name: '質問のタグ除去', write: REMOVE, prepare: giveTag, act: answer({ removeTagIds: ['tag'] }), done: () => !tagged(), resource: TAG, cells: USES_RESOURCE },
  { name: '情報欄の書き換え', write: /INTO friend_field_values/, act: action('friend_field', { fieldId: 'field', op: 'set', value: '済' }), done: () => value() === '済', resource: FIELD, cells: USES_RESOURCE },
  { name: '情報欄の加算（受領の控えつき）', write: /INTO friend_field_values/, prepare: giveValue, act: action('friend_field', { fieldId: 'field', op: 'add', value: '1' }, 'event'), done: () => value() === '2', resource: FIELD, cells: USES_RESOURCE },
  { name: '情報欄を空にする', write: /DELETE FROM friend_field_values/, prepare: giveValue, act: action('friend_field', { fieldId: 'field', op: 'clear', value: '' }), done: () => value() === undefined, resource: FIELD, cells: USES_RESOURCE },
  { name: '質問の情報欄', write: /INTO friend_field_values/, act: answer({ field: { fieldId: 'field', value: '済' } }), done: () => value() === '済', resource: FIELD, cells: USES_RESOURCE },
  { name: '対応マーク', write: /UPDATE friends SET support_mark_id/, act: action('support_mark', { markId: 'mark' }), done: () => has(`SELECT 1 FROM friends WHERE support_mark_id = 'mark'`), resource: MARK, cells: USES_RESOURCE },
  { name: 'シナリオの停止', write: STOP, prepare: () => enroll('n', 'next', 'active'), act: action('scenario', { op: 'stop', scenarioId: 'next' }), done: () => statusOf('next') === 'paused', resource: NEXT, version: 'next', cells: USES_RESOURCE },
  { name: '質問のシナリオの停止', write: STOP, prepare: () => enroll('n', 'next', 'active'), act: answer({ behavior: 'scenario', scenario: { op: 'stop', scenarioId: 'next' } }), done: () => statusOf('next') === 'paused', resource: NEXT, version: 'next', cells: USES_RESOURCE },
  { name: 'シナリオの開始', write: START, act: action('scenario', { op: 'start', scenarioId: 'next' }), done: () => statusOf('next') === 'active', resource: NEXT, version: 'next', cells: STARTS },
  { name: '質問のシナリオの開始', write: START, act: answer({ behavior: 'scenario', scenario: { op: 'start', scenarioId: 'next' } }), done: () => statusOf('next') === 'active', resource: NEXT, version: 'next', cells: STARTS },
  { name: '読んだところからの再開', write: RESUME, prepare: () => enroll('n', 'next', 'paused'), act: action('scenario', { op: 'start', scenarioId: 'next', restart: 'from_read' }), done: () => statusOf('next') === 'active', resource: NEXT, version: 'next', cells: STARTS },
  { name: '1つ前のシナリオの再開', write: RESUME, prepare: () => { enroll('n', 'next', 'paused'); enroll('e', 'store', 'active', { previous: 'next' }); }, act: action('scenario', { op: 'resume_previous' }), done: () => statusOf('next') === 'active', resource: NEXT, version: 'next',
    cells: USES_RESOURCE },
  { name: '完了した後の1つ前のシナリオの再開', write: RESUME, prepare: () => { enroll('n', 'next', 'paused'); enroll('e', 'store', 'active', { previous: 'next' }); },
    act: (db) => finishScenario(db, 'e', 'store', 'f', { on_complete_mode: 'resume_previous', on_complete_scenario_id: null }), done: () => statusOf('next') === 'active', resource: NEXT, version: 'next', cells: USES_RESOURCE },
  // 移動先の店に、つながった友だちがいない。
  { name: '完了後の移動', stopsWhen: '同じ統括の別の店', write: START, prepare: () => enroll('e', 'store', 'completed'), act: (db) => moveAfterCompletion(db, { enrollmentId: 'e', scenarioId: 'store', targetId: 'next', friendId: 'f' }), done: () => statusOf('next') === 'active', resource: NEXT, version: 'next', cells: STARTS },
  { name: '定期の配信', write: null, prepare: () => enroll('e', 'store', 'active'), act: deliver, done: () => hook.sends.includes('U-f'), resource: null, cells: SENDS },
  { name: '定期の配信（つながった友だちへ）', write: null, prepare: () => {
    run(`UPDATE friends SET line_account_id = 'acc-2' WHERE id = 'f'`);
    run(`INSERT INTO friends (id, line_user_id, display_name, is_following, line_account_id, user_id) VALUES ('linked', 'U-linked', 'linked', 1, 'acc-1', 'person')`);
    enroll('e', 'store', 'active');
  }, act: deliver, done: () => hook.sends.includes('U-linked'), resource: LINKED, cells: { ...SENDS, 参照する物の店: '断る' } },
  { name: '再開した後の配信', write: null, prepare: async () => {
    enroll('e', 'store', 'paused');
    await resumeFriendScenarioById(testDb.db, 'e');
    run(`UPDATE friend_scenarios SET next_delivery_at = ?`, PAST);
  }, act: deliver, done: () => hook.sends.includes('U-f'), resource: null, cells: SENDS },
  { name: '質問への返信（返信トークン）', write: SEND_GATE, ...replies('token'), resource: null, cells: SENDS },
  { name: '質問への返信（プッシュ）', write: SEND_GATE, ...replies(), resource: null, cells: SENDS },
  { name: 'もう一度押した時の返信（返信トークン）', write: SEND_GATE, ...replies('token'), prepare: pressedBefore, resource: null, cells: SENDS },
  { name: 'もう一度押した時の返信（プッシュ）', write: SEND_GATE, ...replies(), prepare: pressedBefore, resource: null, cells: SENDS },
  { name: 'アクションのメッセージ', write: SEND_GATE, act: action('send_message', sendMessage), done: () => hook.sends.includes('U-f'), resource: null, cells: SENDS },
  { name: '質問のアクションのメッセージ', write: SEND_GATE, act: answer({ behavior: 'action', actions: [{ actionType: 'send_message', config: sendMessage, onFailure: 'continue' }] }), done: () => hook.sends.includes('U-f'), resource: null, cells: SENDS },
  { name: '試し送り', write: SEND_GATE, act: async (db) => {
    const steps = testDb.raw.prepare(`SELECT * FROM scenario_steps WHERE scenario_id = 'store'`).all() as never;
    await testSendSteps(db, undefined as never, steps, 'f', 'acc-1');
  }, done: () => hook.sends.includes('U-f'), resource: null, cells: SENDS },
  // 足す先は、友だちの店の値。
  { name: '共通情報の加算', stopsWhen: '店が未定', write: /UPDATE common_vars/, prepare: giveVar, act: action('common_var', { varKey: 'stock', op: 'add', value: 1 }), done: () => has(`SELECT 1 FROM common_vars WHERE value IN ('2', '11')`), resource: null, cells: SENDS },
  { name: '登録した時の1通目', write: null, prepare: () => enroll('e', 'store', 'active'), act: immediate('once'), done: () => hook.sends.includes('U-f'), resource: null, cells: SENDS },
  { name: '押すたびの1通目（はじめて）', write: null, act: immediate('every-click'), done: () => hook.sends.includes('U-f'), resource: null, cells: SENDS },
  { name: '押すたびの1通目（読んだ後の再訪）', write: null, prepare: () => { enroll('e', 'store', 'active'); run('UPDATE friend_scenarios SET current_step_order = 0'); }, act: immediate('every-click'), done: () => hook.sends.includes('U-f'), resource: null, cells: SENDS },
  { name: 'イベントの申し込み', write: BOOK, prepare: giveEvent, act: action('event_booking', { op: 'register', eventId: 'event' }), done: () => bookingStatus() === 'confirmed', resource: leaveStore, cells: USES_RESOURCE },
  { name: 'イベントの申し込みの取り消し', write: CANCEL, prepare: () => { giveEvent(); giveBooking(); }, act: action('event_booking', { op: 'cancel', eventId: 'event' }), done: () => bookingStatus() === 'cancelled', resource: leaveStore, cells: USES_RESOURCE },
  { name: 'リマインダの開始', write: REMIND, prepare: giveReminder, act: action('reminder', startReminder), done: () => reminderStatus() === 'active', resource: null, cells: SENDS },
  { name: 'リマインダの停止', write: UNREMIND, prepare: () => { giveReminder(); giveReminding(); }, act: action('reminder', { op: 'stop', reminderId: 'reminder' }), done: () => reminderStatus() === 'cancelled', resource: null, cells: SENDS },
];

describe.each(MOUTHS)('$name', (mouth) => {
  const attempt = async (change: Mouth['resource']) => {
    await mouth.prepare?.();
    const interrupt = () => (typeof change === 'function' ? change() : change ? run(change) : undefined);
    let reached = false;
    if (mouth.write === null) {
      hook.beforeSend = () => { hook.beforeSend = null; reached = true; void interrupt(); };
      await mouth.act(testDb.db);
    } else {
      const race = racing(mouth.write, interrupt);
      await mouth.act(race.db).catch(() => undefined);
      reached = race.reached();
    }
    // 直前の読み取りで止まったのではなく、書く・送る直前まで進んでいる。
    expect(reached).toBe(true);
    return mouth.done();
  };

  it('途中で何も変わらなければ書く', async () => { expect(await attempt(null)).toBe(true); });

  const changes = {
    友だちの店: `UPDATE friends SET line_account_id = 'acc-other' WHERE id = 'f'`,
    参照する物の店: mouth.resource,
    シナリオの統括: `UPDATE scenarios SET line_account_id = 'acc-other' WHERE id = 'store'`,
    公開版: `UPDATE scenarios SET current_published_version_id = NULL WHERE id = '${mouth.version ?? 'store'}'`,
  };
  // 統括が同じ・決められない友だちは、別の統括の物ではない。
  it.each([['同じ統括の別の店', 'acc-2'], ['店が未定', null]] as const)('友だちが%sになっても、別の統括の時のようには断らない', async (label, account) => {
    const written = await attempt(`UPDATE friends SET line_account_id = ${account ? `'${account}'` : 'NULL'} WHERE id = 'f'`);
    expect(written).toBe(mouth.stopsWhen !== label);
  });

  for (const [what, cell] of Object.entries(mouth.cells) as Array<[keyof Mouth['cells'], Cell]>) {
    if (cell === '対象なし') {
      it(`${what}：対象なし`, () => { expect(changes[what]).toBeNull(); });
      continue;
    }
    it(`${what}が変わったら${cell}`, async () => { expect(await attempt(changes[what])).toBe(cell === '書く'); });
  }
});

describe('断った時に残す状態', () => {
  const MOVED = `UPDATE friends SET line_account_id = 'acc-other' WHERE id = 'f'`;
  /** 送る直前に友だちの店が変わる。moves が false なら何も変わらない。 */
  const atSend = (moves: boolean) => racing(SEND_GATE, () => { if (moves) run(MOVED); });

  it.each([[true, false], [false, true]])('質問への返信：友だちの店が変わる=%s なら、返信トークンを使った扱いは%s', async (moves, consumed) => {
    replies('token').prepare!();
    const race = atSend(moves);
    expect(await press(race.db, 'token')).toMatchObject({ replyTokenConsumed: consumed });
    expect([race.reached(), hook.sends.includes('reply')]).toEqual([true, consumed]);
  });

  it('試し送りは断っても、配信中の購読を止めず、店へも知らせない', async () => {
    enroll('e', 'store', 'active');
    const steps = testDb.raw.prepare(`SELECT * FROM scenario_steps WHERE scenario_id = 'store'`).all() as never;
    const race = atSend(true);
    expect(await testSendSteps(race.db, undefined as never, steps, 'f', 'acc-1')).toMatchObject({ ok: false, sent: 0 });
    expect([race.reached(), statusOf('store'), has('SELECT 1 FROM notifications')]).toEqual([true, 'active', false]);
  });

  it.each([
    ['戻り先が全店共通', `UPDATE scenarios SET line_account_id = NULL WHERE id = 'next'`],
    ['友だちの店が未定', `UPDATE friends SET line_account_id = NULL WHERE id = 'f'`],
  ])('前のシナリオの再開：%sなら再開し、いまのシナリオが別の統括の物なら断る', async (_name, change) => {
    const resume = async () => { await action('scenario', { op: 'resume_previous' })(testDb.db); run('DELETE FROM scenario_actions'); return statusOf('next'); };
    enroll('n', 'next', 'paused');
    enroll('e', 'store', 'active', { previous: 'next' });
    run(change);
    run(`UPDATE scenarios SET line_account_id = 'acc-other' WHERE id = 'store'`);
    expect(await resume()).toBe('paused');
    run(`UPDATE scenarios SET line_account_id = 'acc-1' WHERE id = 'store'`);
    expect(await resume()).toBe('active');
  });

  it('前のシナリオの再開：いまのシナリオが全店共通でも、戻り先が別の統括の物なら断る', async () => {
    enroll('n', 'next', 'paused');
    enroll('e', 'store', 'active', { previous: 'next' });
    run(`UPDATE scenarios SET line_account_id = NULL WHERE id = 'store'`);
    run(NEXT);
    await action('scenario', { op: 'resume_previous' })(testDb.db);
    expect(statusOf('next')).toBe('paused');
  });

  it('シナリオの開始：もう読んでいても、友だちが別の統括へ移っていたら成功と数えない', async () => {
    enroll('n', 'next', 'active');
    run(MOVED);
    run(`INSERT INTO scenario_actions (id, scenario_id, hook, sort_order, action_type, config_json) VALUES ('a', 'store', 'scenario_completed', 0, 'scenario', '{"op":"start","scenarioId":"next"}')`);
    expect(await runScenarioActions(testDb.db, { scenarioId: 'store', hook: 'scenario_completed', friendId: 'f', accountId: 'acc-1' }))
      .toMatchObject({ executed: 0, failed: 1 });
  });

  describe.each([
    ['イベントの申し込みの取り消し', 'event_booking', { op: 'cancel', eventId: 'event' }, 'event_bookings', 'confirmed'],
    ['リマインダの停止', 'reminder', { op: 'stop', reminderId: 'reminder' }, 'friend_reminders', 'active'],
  ] as const)('%s', (_name, type, config, table, untouched) => {
    it.each([
      ['何も変わらなければ動かす', '', 'cancelled'],
      ['友だちが別の統括へ移っていたら動かさない', MOVED, untouched],
      ['シナリオが別の統括の物になっていたら動かさない', `UPDATE scenarios SET line_account_id = 'acc-other' WHERE id = 'store'`, untouched],
    ])('%s', async (_label, change, status) => {
      for (const give of [giveEvent, giveBooking, giveReminder, giveReminding]) give();
      // 実行器へ渡す前の、最後の照合の直前に変わる。
      const race = racing(/^SELECT 1 AS ok WHERE/, () => { if (change) run(change); });
      await action(type, config)(race.db);
      expect(race.reached()).toBe(true);
      expect(testDb.raw.prepare(`SELECT status FROM ${table}`).all()).toEqual([{ status }]);
    });
  });
});

describe('「1回だけ」の予約とリマインダ', () => {
  it.each([
    ['申し込み', 'event_booking', { op: 'register', eventId: 'event' }, giveEvent, BOOK],
    ['取り消し', 'event_booking', { op: 'cancel', eventId: 'event' }, () => { giveEvent(); giveBooking(); }, CANCEL],
    ['開始', 'reminder', startReminder, giveReminder, REMIND],
    ['停止', 'reminder', { op: 'stop', reminderId: 'reminder' }, () => { giveReminder(); giveReminding(); }, UNREMIND],
  ] as const)('%s：書く瞬間に断られた回は数えず、友だちが戻れば動く', async (_name, type, config, prepare, write) => {
    prepare();
    run(`INSERT INTO scenario_actions (id, scenario_id, hook, sort_order, action_type, config_json, repeat_on_refire) VALUES ('a', 'store', 'scenario_completed', 0, ?, ?, 0)`, type, JSON.stringify(config));
    const fire = (db: D1Database) => runScenarioActions(db, { scenarioId: 'store', hook: 'scenario_completed', friendId: 'f', accountId: 'acc-1' });
    const race = racing(write, () => run(`UPDATE friends SET line_account_id = 'acc-other' WHERE id = 'f'`));
    expect(await fire(race.db)).toMatchObject({ executed: 0, failed: 1 });
    expect(race.reached()).toBe(true);
    run(`UPDATE friends SET line_account_id = 'acc-1' WHERE id = 'f'`);
    expect(await fire(testDb.db)).toMatchObject({ executed: 1, failed: 0 });
    expect(await fire(testDb.db)).toMatchObject({ executed: 0, skippedByOnce: 1 });
  });
});

describe('シナリオから動かす予約：書く直前にイベントが編集される', () => {
  const register = { op: 'register', eventId: 'event' }, cancel = { op: 'cancel', eventId: 'event' };
  const WRITES = [['申し込み', register, BOOK, giveEvent, 'confirmed', undefined],
    ['取り消し', cancel, CANCEL, () => { giveEvent(); giveBooking(); }, 'cancelled', 'confirmed']] as const;
  /** 予約と、予約に続けて書く物。 */
  const left = () => Object.fromEntries(['event_bookings', 'event_booking_reminders', 'friend_reminders', 'event_booking_transition_runs', 'event_waitlist']
    .map((table) => [table, testDb.raw.prepare(`SELECT * FROM ${table}`).all()]));

  describe.each(WRITES)('%s', (_name, config, write, prepare, done, untouched) => {
    it.each([
      ['対象店の一覧から外れる', leaveStore, false],
      ['別の店だけのイベントになる', () => editEvent({ target_type: 'single', account_ids: null }, 'acc-2'), false],
      ['対象店の一覧に残る', () => editEvent(stores('acc-3', 'acc-1')), true],
      ['全部の店が対象になる', () => editEvent(stores('acc-1', 'acc-2', 'acc-3')), true],
      ['この店だけのイベントになる', () => editEvent({ target_type: 'single', account_ids: null }), true],
      ['説明だけが変わる', () => editEvent({ description: '持ち物' }), true],
      ['下書きに戻る', () => editEvent({ is_published: 0 }), config === cancel],
    ] as const)('%s', async (_label, edit, written) => {
      prepare();
      const before = left();
      const race = racing(write, edit);
      run(`INSERT INTO scenario_actions (id, scenario_id, hook, sort_order, action_type, config_json, repeat_on_refire) VALUES ('a', 'store', 'scenario_completed', 0, 'event_booking', ?, 0)`, JSON.stringify(config));
      const result = await runScenarioActions(race.db, { scenarioId: 'store', hook: 'scenario_completed', friendId: 'f', accountId: 'acc-1' });
      expect(race.reached()).toBe(true);
      expect(result).toMatchObject(written ? { executed: 1, failed: 0 } : { executed: 0, failed: 1 });
      expect(bookingStatus()).toBe(written ? done : untouched);
      // 断った時は何も残さず、「1回だけ」の控えも使わない。
      if (!written) expect([left(), has('SELECT 1 FROM scenario_action_fires')]).toEqual([before, false]);
    });

    it('対象の店でなくなった時の理由は、書く前に確かめた時と同じ', async () => {
      prepare();
      const attempt = (db: D1Database) => executeConfiguredAction(db, { friendId: 'f', accountId: 'acc-1', source: 'test', sourceEventId: 'e', actionId: 'a',
        type: 'event_booking', params: config, writeGuard: friendOfOwnerCondition('f', { scenarioId: 'store' }) }).catch((error: unknown) => error);
      const late = await attempt(racing(write, leaveStore).db) as { code: string; message: string };
      const early = await attempt(testDb.db) as { code: string; message: string };
      expect([late.code, late.message]).toEqual(['event_unavailable', early.message]);
      expect(early.code).toBe('event_unavailable');
    });
  });

  it('2件の取り消しの途中で対象の店でなくなったら、済んだ1件は後処理まで終え、残りは変えない', async () => {
    giveEvent();
    giveBooking();
    run(`INSERT INTO event_slots (id, event_id, starts_at, ends_at, is_active) VALUES ('slot-2', 'event', '2099-01-02T00:00:00.000Z', '2099-01-02T01:00:00.000Z', 1)`);
    run(`INSERT INTO event_bookings (id, line_account_id, event_id, slot_id, friend_id, status, requested_at, identity_key, party_size) VALUES ('booking-2', 'acc-1', 'event', 'slot-2', 'f', 'confirmed', '2026-01-02', 'k', 1)`);
    for (const id of ['booking', 'booking-2']) run(`INSERT INTO event_booking_reminders (id, booking_id, kind, scheduled_at, status) VALUES (?, ?, 'day_before', '2098-12-31', 'pending')`, `r-${id}`, id);
    let updates = 0;
    const race = racing({ test: (sql: string) => CANCEL.test(sql) && ++updates === 2 } as RegExp, leaveStore);
    await action('event_booking', cancel)(race.db);
    expect(race.reached()).toBe(true);
    expect(testDb.raw.prepare('SELECT b.status, r.status AS reminder FROM event_bookings b JOIN event_booking_reminders r ON r.booking_id = b.id ORDER BY b.status').all())
      .toEqual([{ status: 'cancelled', reminder: 'cancelled' }, { status: 'confirmed', reminder: 'pending' }]);
  });

  it('D1 の上限の中で動く（申し込み・取り消し）', async () => {
    giveEvent();
    const mf = new Miniflare({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', compatibilityDate: '2024-12-01', d1Databases: ['DB'] });
    try {
      const d1 = (await mf.getD1Database('DB')) as unknown as D1Database;
      const objects = testDb.raw.prepare(`SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid`).all() as Array<{ type: string; name: string; sql: string }>;
      const create = async (types: string[]) => {
        const wanted = objects.filter(({ type }) => types.includes(type));
        for (let from = 0; from < wanted.length; from += 200) await d1.batch(wanted.slice(from, from + 200).map(({ sql }) => d1.prepare(sql)));
      };
      await create(['table']);
      await create(['index']);
      const rows = objects.filter(({ type }) => type === 'table').flatMap(({ name }) => {
        const columns = (testDb.raw.prepare(`PRAGMA table_xinfo(${name})`).all() as Array<{ name: string; hidden: number }>).filter(({ hidden }) => hidden === 0).map((column) => column.name);
        return (testDb.raw.prepare(`SELECT * FROM ${name}`).all() as Array<Record<string, unknown>>).map((row) => d1.prepare(
          `INSERT OR IGNORE INTO ${name} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`).bind(...columns.map((column) => row[column])));
      });
      await d1.batch([d1.prepare('PRAGMA defer_foreign_keys = ON'), ...rows]);
      await create(['view']);
      await create(['trigger']);
      const fire = (id: string, config: unknown) => runActionRows(d1, [{ id, scenario_id: 'store', hook: 'scenario_completed', step_id: null, choice_index: null, sort_order: 0,
        action_type: 'event_booking', config_json: JSON.stringify(config), condition_json: null, repeat_on_refire: 1 }], 'f', { accountId: 'acc-1', referenceOwner: { scenarioId: 'store', ownerAccountId: 'acc-1' } });
      const status = async () => (await d1.prepare('SELECT status FROM event_bookings').first<{ status: string }>())?.status;
      expect([await fire('book', register), await status()]).toEqual([expect.objectContaining({ executed: 1, failed: 0 }), 'confirmed']);
      const aim = (ids: string) => d1.prepare(`UPDATE events SET account_ids = ? WHERE id = 'event'`).bind(ids).run();
      await aim('["acc-2","acc-3"]');
      expect([await fire('refused', cancel), await status()]).toEqual([expect.objectContaining({ executed: 0, failed: 1 }), 'confirmed']);
      await aim('["acc-1","acc-2"]');
      expect([await fire('cancel', cancel), await status()]).toEqual([expect.objectContaining({ executed: 1, failed: 0 }), 'cancelled']);
    } finally { await mf.dispose(); }
  }, 60_000);
});

describe('共通の実行器に渡す条件', () => {
  const MARK = `'渡した条件' = '渡した条件'`;
  const calls: Array<[string, string, Record<string, unknown>, () => unknown, RegExp]> = [
    ['申し込み', 'event_booking', { op: 'register', eventId: 'event' }, giveEvent, BOOK],
    ['取り消し', 'event_booking', { op: 'cancel', eventId: 'event' }, () => { giveEvent(); giveBooking(); }, CANCEL],
    ['開始', 'start_reminder', startReminder, giveReminder, REMIND],
    ['停止', 'stop_reminder', { reminderId: 'reminder' }, () => { giveReminder(); giveReminding(); }, UNREMIND],
  ];
  const written = async (type: string, params: Record<string, unknown>, writeGuard?: { sql: string; binds: unknown[] }) => {
    const statements: Array<{ sql: string; binds: number }> = [];
    const db = { ...testDb.db, prepare: (sql: string) => {
      const statement = testDb.db.prepare(sql);
      return { ...statement, bind: (...binds: unknown[]) => { statements.push({ sql, binds: binds.length }); return statement.bind(...binds); } };
    } } as unknown as D1Database;
    await executeConfiguredAction(db, { friendId: 'f', accountId: 'acc-1', source: 'test', sourceEventId: 'e', actionId: 'a', type, params, writeGuard });
    return statements;
  };

  it.each(calls)('%s：渡さなければ文も値の数も同じで、渡した時は書く文だけが条件付きになる', async (_name, type, params, prepare, write) => {
    prepare();
    const plain = await written(type, params);
    testDb.raw.exec('DELETE FROM event_booking_transition_runs; DELETE FROM event_booking_reminders; DELETE FROM event_bookings; DELETE FROM event_slots; DELETE FROM events; DELETE FROM friend_reminders; DELETE FROM reminders');
    prepare();
    const guarded = await written(type, params, { sql: `${MARK} AND ? = 1`, binds: [1] });
    expect(plain.map(({ sql }) => sql).join()).not.toContain(MARK);
    const changed = guarded.filter(({ sql }) => sql.includes(MARK));
    expect(changed).toHaveLength(1);
    expect(changed[0].sql).toMatch(write);
    // 条件を渡さない予約の文は、対象の店の照合も持たない。
    if (type === 'event_booking') expect(plain.filter(({ sql }) => write.test(sql)).map(({ sql }) => /EXISTS \(SELECT 1 FROM events WHERE id/.test(sql))).toEqual([false]);
    // リマインダの登録は、条件が付く時だけ VALUES を SELECT … WHERE にする。
    const strip = ({ sql, binds }: { sql: string; binds: number }) => sql.includes(MARK)
      ? { sql: write === REMIND ? plain.find((item) => REMIND.test(item.sql))!.sql : sql.slice(0, sql.indexOf(MARK)).replace(/ AND \(+$/, ''), binds: binds - (type === 'event_booking' ? 4 : 1) }
      : { sql, binds };
    expect(guarded.map(strip)).toEqual(plain);
  });
});

describe('「1回だけ」のアクション', () => {
  const FOREIGN_FRIEND = `UPDATE friends SET line_account_id = 'acc-other' WHERE id = 'f'`;
  const kinds: Array<[string, string, unknown, () => unknown, () => boolean, string]> = [
    ['タグ付与', 'tag', { op: 'add', tagIds: ['tag'] }, () => undefined, tagged, TAG],
    ['タグ除去', 'tag', { op: 'remove', tagIds: ['tag'] }, giveTag, () => !tagged(), TAG],
    ['情報欄', 'friend_field', { fieldId: 'field', op: 'set', value: '済' }, () => undefined, () => value() === '済', FIELD],
    ['対応マーク', 'support_mark', { markId: 'mark' }, () => undefined, () => has(`SELECT 1 FROM friends WHERE support_mark_id = 'mark'`), MARK],
    ['シナリオの停止', 'scenario', { op: 'stop', scenarioId: 'next' }, () => enroll('n', 'next', 'active'), () => statusOf('next') === 'paused', NEXT],
    ['シナリオの開始', 'scenario', { op: 'start', scenarioId: 'next' }, () => undefined, () => statusOf('next') === 'active', NEXT],
    ['1つ前の再開', 'scenario', { op: 'resume_previous' }, () => { enroll('n', 'next', 'paused'); enroll('e', 'store', 'active', { previous: 'next' }); }, () => statusOf('next') === 'active', NEXT],
    ['共通情報の加算', 'common_var', { varKey: 'stock', op: 'add', value: 1 }, giveVar, () => has(`SELECT 1 FROM common_vars WHERE value = '2'`), FOREIGN_FRIEND],
    ['メッセージ', 'send_message', sendMessage, () => undefined, () => hook.sends.includes('U-f'), FOREIGN_FRIEND],
  ];
  const back = `UPDATE friends SET line_account_id = 'acc-1' WHERE id = 'f'; UPDATE tags SET line_account_id = 'acc-1'; UPDATE scenarios SET line_account_id = 'acc-1';`
    + ['friend_field_scopes', 'support_mark_scopes'].map((table) => `UPDATE ${table} SET tenant_id = '${DEFAULT_TENANT_ID}'`).join(';');

  for (const [reason, change] of [['友だちの店', () => FOREIGN_FRIEND], ['参照する物の店', (resource: string) => resource]] as const) {
    it.each(kinds)(`%s：${reason}で断られた回は数えず、使えるようになれば1回だけ動く`, async (_name, type, config, prepare, done, resource) => {
      await prepare();
      run(`INSERT INTO scenario_actions (id, scenario_id, hook, sort_order, action_type, config_json, repeat_on_refire) VALUES ('a', 'store', 'scenario_completed', 0, ?, ?, 0)`, type, JSON.stringify(config));
      const fire = () => runScenarioActions(testDb.db, { scenarioId: 'store', hook: 'scenario_completed', friendId: 'f', accountId: 'acc-1' });
      run(change(resource));
      expect(await fire()).toMatchObject({ executed: 0, failed: 1 });
      expect(done()).toBe(false);
      testDb.raw.exec(back);
      expect(await fire()).toMatchObject({ executed: 1, failed: 0 });
      expect(done()).toBe(true);
      expect(await fire()).toMatchObject({ executed: 0, skippedByOnce: 1 });
    });
  }
});

describe('口の漏れ', () => {
  const root = join(import.meta.dirname, '..');
  const sources = (readdirSync(root, { recursive: true }) as string[])
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
    .map((file) => ({ file, text: readFileSync(join(root, file), 'utf8') }));

  /** シナリオの処理。名前にシナリオが付く物と、シナリオの記録や版を読み書きして送る物。 */
  const isScenarioCode = ({ file, text }: { file: string; text: string }) => /(^|\/)scenario/.test(file)
    || /\b(claimFriendScenarioForDelivery|getPinnedScenarioStep|getScenarioStepById|scenarioSendKey)\(|INTO messages_log[^;]*'outgoing'[^;]*'scenario/.test(text);
  /** 変数に入れて渡す形も拾えるよう、呼び出しではなく名前で探す。 */
  const DIRECT = /(?:\.|\?\.|\[['"])(?:push|reply|multicast|broadcast|narrowcast)(?:\w*Message\w*)?(?:['"]\])?\(/g;
  const direct = ({ text }: { text: string }) => (text.match(DIRECT) ?? []).filter((call) => !/^\??\.push\($/.test(call));

  it('シナリオの処理から LINE へ直接送る所は、共通の口の1か所だけ', () => {
    const scenario = sources.filter(isScenarioCode);
    expect(scenario.map(({ file }) => file)).toEqual(expect.arrayContaining([
      'services/step-delivery.ts', 'services/immediate-first-step.ts', 'features/scenarios/scenario-question-answer.ts',
      'features/scenarios/scenario-actions.ts', 'features/scenarios/scenario-test-send.ts',
    ]));
    expect(scenario.filter((source) => direct(source).length > 0).map((source) => [source.file, direct(source)]))
      .toEqual([['services/scenario-send.ts', ['.replyMessage(', '.pushMessage(']]]);
  });

  it('持ち主の決まりなしでシナリオを動かすのは、フォームだけ', () => {
    const unguarded = sources.filter(({ text }) => /runScenarioOp\([^;]*\}, null\b/.test(text)).map(({ file }) => file);
    expect(unguarded).toEqual(['features/forms/form-layout-effects.ts']);
  });
});

it('店の分からない呼び出しは、条件なしで動く', async () => {
  run(TAG);
  const row = { id: 'r', scenario_id: '', hook: 'scenario_completed' as const, step_id: null, choice_index: null, sort_order: 0,
    action_type: 'tag' as const, config_json: '{"op":"add","tagIds":["tag"]}', condition_json: null, repeat_on_refire: 1 };
  expect(await runActionRows(testDb.db, [row], 'f')).toMatchObject({ executed: 1 });
  expect(tagged()).toBe(true);
});
