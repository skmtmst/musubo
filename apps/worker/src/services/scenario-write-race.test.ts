import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { publishScenarioVersion, resumeFriendScenarioById } from '@line-crm/db';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import { runActionRows, runScenarioActions } from '../features/scenarios/scenario-actions/index.js';
import { handleQuestionAnswer } from '../features/scenarios/scenario-question-answer/index.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { pushImmediateFirstStep } from './immediate-first-step.js';
import { moveAfterCompletion } from './scenario-completion-move.js';
import { processStepDeliveries } from './step-delivery.js';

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
function racing(pattern: RegExp, change: () => void): { db: D1Database; reached: () => boolean } {
  let reached = false;
  const originals = new WeakMap<object, { sql: string; statement: D1PreparedStatement }>();
  const hit = (sql: string) => { if (!reached && pattern.test(sql)) { reached = true; change(); } };
  const wrap = (sql: string, statement: D1PreparedStatement): D1PreparedStatement => {
    const proxy = {
      bind: (...args: unknown[]) => wrap(sql, statement.bind(...args)),
      run: () => { hit(sql); return statement.run(); },
      all: () => { hit(sql); return statement.all(); },
      first: (column?: string) => { hit(sql); return column === undefined ? statement.first() : statement.first(column); },
    } as unknown as D1PreparedStatement;
    originals.set(proxy, { sql, statement });
    return proxy;
  };
  const db = {
    prepare: (sql: string) => wrap(sql, testDb.db.prepare(sql)),
    batch: (items: D1PreparedStatement[]) => {
      const plain = items.map((item) => originals.get(item)!);
      plain.forEach(({ sql }) => hit(sql));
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
  for (const [id, tenant] of [['acc-1', DEFAULT_TENANT_ID], ['acc-2', null], ['acc-other', 'tenant-other']]) {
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
  await handleQuestionAnswer(db, { replyMessage: async () => ({}), pushMessage: async () => ({}) } as never, { id: 'f', line_user_id: 'U-f' },
    { kind: 'live', stepId: 'store-step', choiceIndex: 0, lineAccountId: 'acc-1' }, undefined);
};
const deliver: Act = (db) => processStepDeliveries(db, { pushMessage: push } as never);
const immediate = (mode: 'once' | 'every-click'): Act => (db) => pushImmediateFirstStep(db, 'f', 'store', { defaultAccessToken: 'token' }, { mode });

const tagged = () => has(`SELECT 1 FROM friend_tags WHERE friend_id = 'f' AND tag_id = 'tag'`);
const giveTag = () => run(`INSERT INTO friend_tags (friend_id, tag_id) VALUES ('f', 'tag')`);
const value = () => (testDb.raw.prepare(`SELECT value FROM friend_field_values WHERE friend_id = 'f'`).get() as { value: string } | undefined)?.value;
const giveValue = () => run(`INSERT INTO friend_field_values (friend_id, field_id, value, updated_at) VALUES ('f', 'field', '1', '2026-01-01')`);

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
  resource: string | null;
  version?: 'store' | 'next';
  cells: { 友だちの店: Cell; 参照する物の店: Cell; シナリオの統括: Cell; 公開版: Cell };
}
const USES_RESOURCE: Mouth['cells'] = { 友だちの店: '書く', 参照する物の店: '断る', シナリオの統括: '断る', 公開版: '書く' };
const STARTS: Mouth['cells'] = { 友だちの店: '断る', 参照する物の店: '断る', シナリオの統括: '断る', 公開版: '断る' };
const SENDS: Mouth['cells'] = { 友だちの店: '断る', 参照する物の店: '対象なし', シナリオの統括: '断る', 公開版: '書く' };
const ADD = /INTO friend_tags/, REMOVE = /DELETE FROM friend_tags/, START = /INTO friend_scenarios/;
const STOP = /UPDATE friend_scenarios SET[^;]*status\s*=\s*'paused'/, RESUME = /UPDATE friend_scenarios SET[^;]*status\s*=\s*'active'/;
const reach = async () => { run(`UPDATE scenario_steps SET on_reach_tag_id = 'tag' WHERE id = 'store-step'`); await publish('store'); enroll('e', 'store', 'active'); };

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
  // 戻り先は、友だちが前に読んでいたシナリオ。いまのシナリオの持ち主には左右されない。
  { name: '1つ前のシナリオの再開', write: RESUME, prepare: () => { enroll('n', 'next', 'paused'); enroll('e', 'store', 'active', { previous: 'next' }); }, act: action('scenario', { op: 'resume_previous' }), done: () => statusOf('next') === 'active', resource: NEXT, version: 'next',
    cells: { 友だちの店: '断る', 参照する物の店: '断る', シナリオの統括: '書く', 公開版: '書く' } },
  { name: '完了後の移動', write: START, prepare: () => enroll('e', 'store', 'completed'), act: (db) => moveAfterCompletion(db, { enrollmentId: 'e', scenarioId: 'store', targetId: 'next', friendId: 'f' }), done: () => statusOf('next') === 'active', resource: NEXT, version: 'next', cells: STARTS },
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
  { name: '登録した時の1通目', write: null, prepare: () => enroll('e', 'store', 'active'), act: immediate('once'), done: () => hook.sends.includes('U-f'), resource: null, cells: SENDS },
  { name: '押すたびの1通目（はじめて）', write: null, act: immediate('every-click'), done: () => hook.sends.includes('U-f'), resource: null, cells: SENDS },
  { name: '押すたびの1通目（読んだ後の再訪）', write: null, prepare: () => { enroll('e', 'store', 'active'); run('UPDATE friend_scenarios SET current_step_order = 0'); }, act: immediate('every-click'), done: () => hook.sends.includes('U-f'), resource: null, cells: SENDS },
];

describe.each(MOUTHS)('$name', (mouth) => {
  const attempt = async (change: string | null) => {
    await mouth.prepare?.();
    const interrupt = () => { if (change) run(change); };
    let reached = false;
    if (mouth.write === null) {
      hook.beforeSend = () => { hook.beforeSend = null; reached = true; interrupt(); };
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
  for (const [what, cell] of Object.entries(mouth.cells) as Array<[keyof Mouth['cells'], Cell]>) {
    if (cell === '対象なし') {
      it(`${what}：対象なし`, () => { expect(changes[what]).toBeNull(); });
      continue;
    }
    it(`${what}が変わったら${cell}`, async () => { expect(await attempt(changes[what])).toBe(cell === '書く'); });
  }
});

describe('口の漏れ', () => {
  const root = join(import.meta.dirname, '..');
  const sources = (readdirSync(root, { recursive: true }) as string[])
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
    .map((file) => ({ file, text: readFileSync(join(root, file), 'utf8') }));

  it('シナリオの本文を送る処理は、どれも sendScenarioMessages だけで LINE へ送る', () => {
    const senders = sources.filter(({ text }) => /INTO messages_log[^;]*'outgoing'[^;]*'scenario'|\bclaimFriendScenarioForDelivery\(/.test(text));
    expect(senders.map(({ file }) => file).sort()).toEqual(['services/immediate-first-step.ts', 'services/step-delivery.ts']);
    for (const { text } of senders) {
      expect(text).toContain('await sendScenarioMessages(');
      expect(text).not.toMatch(/\.(pushMessage|replyMessage|multicast|broadcast)\(/);
    }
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
