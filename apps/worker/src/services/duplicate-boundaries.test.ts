import { beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import { authMiddleware } from '../middleware/auth.js';
import { tenantScopeMiddleware } from '../middleware/tenant-scope.js';
import { reminders } from '../routes/reminders.js';
import { scenarios } from '../routes/scenarios.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { recordReads } from './recorded-reads.js';

/*
 * 複製の境界：参照の統括、公開中のリマインダ、送り直しの時の店、D1 の上限。
 */
const KEY = 'boundary-owner-key';
const EDITOR = 'boundary-editor-key';
let testDb: SqliteD1;
/** 書き込みの batch の直前に1回だけ割り込む編集。 */
let beforeWrite: (() => void) | null = null;
let batchSizes: number[] = [];

const run = (sql: string, ...args: unknown[]) => testDb.raw.prepare(sql).run(...args);
const get = <T>(sql: string, ...args: unknown[]) => testDb.raw.prepare(sql).get(...args) as T;
const list = <T = Record<string, unknown>>(sql: string, ...args: unknown[]) => testDb.raw.prepare(sql).all(...args) as T[];
const snapshot = () => JSON.stringify([
  'scenarios', 'scenario_steps', 'scenario_actions', 'scenario_triggers', 'template_references', 'operation_request_receipts',
  'reminders', 'reminder_versions', 'reminder_version_steps', 'friend_reminders',
].map((table) => list(`SELECT * FROM ${table} ORDER BY 1, 2, 3`)));

function database(): D1Database {
  return new Proxy(testDb.db, {
    get(target, key) {
      if (key !== 'batch') return Reflect.get(target, key);
      return (statements: Array<D1PreparedStatement & { sql?: string }>) => {
        if (statements.some((statement) => /operation_request_receipts/.test(String(statement.sql)))) {
          batchSizes.push(statements.length);
          const edit = beforeWrite;
          beforeWrite = null;
          edit?.();
        }
        return target.batch(statements);
      };
    },
  });
}

async function api(path: string, method: string, body?: unknown, options: { key?: string; as?: string } = {}) {
  const app = new Hono<Env>();
  app.use('*', authMiddleware);
  app.use('*', tenantScopeMiddleware);
  app.route('/', scenarios);
  app.route('/', reminders);
  const response = await app.request(path, {
    method,
    headers: { Authorization: `Bearer ${options.as ?? KEY}`, 'Content-Type': 'application/json', 'Idempotency-Key': options.key ?? crypto.randomUUID() },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, { DB: database(), WORKER_URL: 'https://worker.example.com', API_KEY: 'unused' } as unknown as Env['Bindings']);
  return { status: response.status, body: await response.json().catch(() => ({})) as { data: Record<string, unknown>; error?: string; code?: string } };
}
type Options = { key?: string; as?: string };
const copyScenario = (id: string, options: Options = {}) => api(`/api/scenarios/${id}/duplicate`, 'POST', { name: 'コピー' }, options);
const copyStep = (id: string, options: Options = {}) => api(`/api/scenarios/${id}/steps/${id}-step/duplicate`, 'POST',
  { expectedContentRevision: get<{ n: number }>('SELECT content_revision AS n FROM scenarios WHERE id = ?', id).n }, options);
const copyReminder = (id: string, options: Options = {}) => api(`/api/reminders/${id}/duplicate`, 'POST', { name: 'コピー' }, options);

function insertResources(suffix: string, account: string | null, tenant: string) {
  run('INSERT INTO tag_groups (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)', `group-${suffix}`, `組${suffix}`, 'x', 'x');
  run('INSERT INTO tags (id, name, line_account_id, normalized_name, group_id) VALUES (?, ?, ?, ?, ?)', `tag-${suffix}`, `タグ${suffix}`, account, `タグ${suffix}`, `group-${suffix}`);
  run(`INSERT INTO scenarios (id, name, trigger_type, line_account_id, is_active) VALUES (?, ?, 'manual', ?, 1)`, `scen-${suffix}`, suffix, account);
  run(`INSERT INTO templates (id, name, message_type, message_content, line_account_id) VALUES (?, ?, 'text', '文', ?)`, `tpl-${suffix}`, suffix, account);
  run('INSERT INTO reminders (id, name, line_account_id) VALUES (?, ?, ?)', `rem-${suffix}`, suffix, account);
  run('INSERT INTO events (id, line_account_id, name) VALUES (?, ?, ?)', `event-${suffix}`, account ?? 'acc-1', suffix);
  run(`INSERT INTO support_marks (id, name, color) VALUES (?, ?, '#444444')`, `mark-${suffix}`, suffix);
  run(`INSERT INTO support_mark_scopes (mark_id, tenant_id, line_account_id, created_at) VALUES (?, ?, ?, 'x')`, `mark-${suffix}`, tenant, account);
  run(`INSERT INTO friend_fields (id, name, field_key, type, status) VALUES (?, ?, ?, 'date', 'active')`, `field-${suffix}`, suffix, `key_${suffix}`);
  run(`INSERT INTO friend_field_scopes (field_id, tenant_id, line_account_id, created_at) VALUES (?, ?, ?, 'x')`, `field-${suffix}`, tenant, account);
  run(`INSERT INTO common_vars (id, name, var_key, value, line_account_id) VALUES (?, ?, ?, '1', ?)`, `var-${suffix}`, suffix, `var_${suffix}`, account);
  run('INSERT INTO forms (id, name) VALUES (?, ?)', `form-${suffix}`, suffix);
  if (account) run('INSERT INTO form_accounts (form_id, line_account_id) VALUES (?, ?)', `form-${suffix}`, account);
}
const insertBroadcast = (id: string, accountIds: string | null) =>
  run(`INSERT INTO broadcasts (id, title, message_type, message_content, target_type, line_account_id, account_ids) VALUES (?, ?, 'text', '文', ?, NULL, ?)`,
    id, id, accountIds === null ? 'all' : 'multi-account-dedup', accountIds);

beforeEach(() => {
  beforeWrite = null;
  batchSizes = [];
  testDb = createTestD1({ loginPolicy: 'off' });
  testDb.raw.pragma('foreign_keys = ON');
  run(`INSERT OR IGNORE INTO tenants (id, name) VALUES (?, '本社')`, DEFAULT_TENANT_ID);
  run(`INSERT INTO tenants (id, name) VALUES ('tenant-other', '別の統括')`);
  for (const [id, tenant] of [['acc-1', DEFAULT_TENANT_ID], ['acc-2', null], ['acc-other', 'tenant-other']]) {
    run(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id, is_active)
         VALUES (?, ?, ?, 'token', 'secret', ?, 1)`, id, `ch-${id}`, id, tenant);
  }
  run(`INSERT INTO staff_members (id, name, role, api_key, is_active, invite_status, tenant_id, permission_keys, access_level, account_scope)
       VALUES ('owner-1', 'owner', 'owner', ?, 1, 'active', ?, '[]', 'full', 'all'),
              ('editor-1', '店1担当', 'staff', ?, 1, 'active', ?, '["/scenarios","scenario.definition.edit","/reminders","reminder.definition.edit"]', 'full', 'accounts')`,
  KEY, DEFAULT_TENANT_ID, EDITOR, DEFAULT_TENANT_ID);
  run(`INSERT INTO staff_account_scopes (staff_id, line_account_id, created_at) VALUES ('editor-1', 'acc-1', 'x')`);
  insertResources('own', 'acc-1', DEFAULT_TENANT_ID);
  insertResources('shop2', 'acc-2', DEFAULT_TENANT_ID);
  insertResources('other', 'acc-other', 'tenant-other');
  for (const [id, account] of [['shared', null], ['store', 'acc-1']]) {
    run(`INSERT INTO scenarios (id, name, trigger_type, line_account_id, is_active) VALUES (?, ?, 'manual', ?, 1)`, id, id, account);
    run(`INSERT INTO scenario_steps (id, scenario_id, step_order, delay_minutes, message_type, message_content) VALUES (?, ?, 0, 0, 'text', '本文')`, `${id}-step`, id);
  }
  insertBroadcast('bc-own', '["acc-1","acc-other"]');
  insertBroadcast('bc-tenant', '["acc-1","acc-2"]');
  insertBroadcast('bc-shop2', '["acc-2"]');
  insertBroadcast('bc-other', '["acc-other"]');
  insertBroadcast('bc-mixed', '["acc-2","acc-other"]');
  insertBroadcast('bc-common', null);
});

/** 断られ、何も増えないこと。 */
async function expectRefused(send: () => ReturnType<typeof api>) {
  const before = snapshot();
  const refused = await send();
  expect(refused.status, JSON.stringify(refused.body)).toBe(422);
  expect(snapshot()).toBe(before);
  return refused.body.error;
}

const ACTIONS: Array<[string, (suffix: string) => Record<string, unknown>]> = [
  ['tag', (s) => ({ op: 'add', tagIds: [`tag-${s}`] })],
  ['tag', (s) => ({ op: 'add', folderId: `group-${s}` })],
  ['scenario', (s) => ({ op: 'start', scenarioId: `scen-${s}` })],
  ['send_template', (s) => ({ templateId: `tpl-${s}` })],
  ['reminder', (s) => ({ op: 'start', reminderId: `rem-${s}` })],
  ['event_booking', (s) => ({ eventId: `event-${s}` })],
  ['support_mark', (s) => ({ markId: `mark-${s}` })],
  ['friend_field', (s) => ({ fieldId: `field-${s}`, op: 'set', value: '2026-01-01' })],
  ['common_var', (s) => ({ varKey: `var_${s}`, op: 'add', value: '1' })],
];
const setAction = (scenarioId: string, type: string, config: unknown, condition: unknown = null) => {
  run('DELETE FROM scenario_actions WHERE scenario_id = ?', scenarioId);
  run(`INSERT INTO scenario_actions (id, scenario_id, hook, sort_order, action_type, config_json, condition_json) VALUES (?, ?, 'scenario_completed', 0, ?, ?, ?)`,
    `action-${scenarioId}`, scenarioId, type, JSON.stringify(config), condition === null ? null : JSON.stringify(condition));
};

describe('参照の統括', () => {
  it.each(ACTIONS)('アクション %s（%#）：全店共通は同じ統括のどの店の物でも写し、別の統括の物と消えた物は同じ文で断る', async (type, config) => {
    setAction('shared', type, config('shop2'));
    expect((await copyScenario('shared')).status).toBe(201);
    setAction('shared', type, config('other'));
    const other = await expectRefused(() => copyScenario('shared'));
    expect(other).toContain('見つかりません');
    if (!('folderId' in config('x'))) {
      setAction('shared', type, config('gone'));
      expect(await expectRefused(() => copyScenario('shared'))).toBe(other);
    }
    setAction('store', type, config('own'));
    expect((await copyScenario('store')).status).toBe(201);
    setAction('store', type, config('other'));
    expect(await expectRefused(() => copyScenario('store'))).toBe(other);
  });

  it('タグのフォルダに別の統括のタグが混ざった時も断る', async () => {
    run(`UPDATE tags SET group_id = 'group-shop2' WHERE id = 'tag-other'`);
    setAction('shared', 'tag', { op: 'add', folderId: 'group-shop2' });
    await expectRefused(() => copyScenario('shared'));
  });

  it.each([
    ['開始のタグ', 'trigger_tag_id', 'tag'],
    ['移動先', 'on_complete_scenario_id', 'scen'],
  ])('本体の%s', async (_label, column, prefix) => {
    run(`UPDATE scenarios SET ${column} = ? WHERE id = 'shared'`, `${prefix}-shop2`);
    expect((await copyScenario('shared')).status).toBe(201);
    for (const id of ['shared', 'store']) {
      run(`UPDATE scenarios SET ${column} = ? WHERE id = ?`, `${prefix}-other`, id);
      expect(await expectRefused(() => copyScenario(id))).toContain('見つかりません');
    }
  });

  it('開始のきっかけのタグ', async () => {
    run(`INSERT INTO scenario_triggers (id, scenario_id, kind, tag_id) VALUES ('trigger', 'shared', 'tag_added', 'tag-shop2')`);
    expect((await copyScenario('shared')).status).toBe(201);
    run(`UPDATE scenario_triggers SET tag_id = 'tag-other' WHERE id = 'trigger'`);
    expect(await expectRefused(() => copyScenario('shared'))).toContain('見つかりません');
  });

  const CHOICES: Array<[string, (suffix: string) => Record<string, unknown>]> = [
    ['付けるタグ', (s) => ({ addTagIds: [`tag-${s}`] })],
    ['外すタグ', (s) => ({ removeTagIds: [`tag-${s}`] })],
    ['友だち情報欄', (s) => ({ field: { fieldId: `field-${s}`, value: '2026-01-01' } })],
    ['シナリオ', (s) => ({ behavior: 'scenario', scenario: { scenarioId: `scen-${s}` } })],
    ['フォーム', (s) => ({ behavior: 'form', formId: `form-${s}`, url: 'https://example.com/f' })],
  ];
  it.each(CHOICES)('質問の選択肢が直接指す%s：全体と、この通の複製', async (_label, choice) => {
    const set = (id: string, suffix: string) => run('UPDATE scenario_steps SET question_json = ? WHERE id = ?', JSON.stringify({
      text: '選んでください', tapMode: 'single', choices: [{ label: 'はい', behavior: 'none', ...choice(suffix) }],
    }), `${id}-step`);
    for (const [id, usable] of [['shared', 'shop2'], ['store', 'own']]) {
      set(id, 'other');
      expect(await expectRefused(() => copyScenario(id))).toContain('見つかりません');
      expect(await expectRefused(() => copyStep(id))).toContain('見つかりません');
      set(id, usable);
      expect((await copyScenario(id)).status).toBe(201);
      expect((await copyStep(id)).status).toBe(201);
      run('DELETE FROM scenario_steps WHERE scenario_id = ? AND id != ?', id, `${id}-step`);
    }
  });
});

describe.each([
  ['template_id', 'tpl', '使っているテンプレートが見つかりません。元の通で選び直してください。'],
  ['on_reach_tag_id', 'tag', '届いたときに付けるタグが見つかりません。元の通で選び直してください。'],
])('通の %s', (column, prefix, text) => {
  const set = (id: string, suffix: string) => run(`UPDATE scenario_steps SET ${column} = ? WHERE id = ?`, `${prefix}-${suffix}`, `${id}-step`);
  beforeEach(() => insertResources('common', null, DEFAULT_TENANT_ID));

  it.each([['store', 'own'], ['store', 'common'], ['shared', 'common'], ['shared', 'shop2']])('%s のシナリオは %s の物をそのまま写す', async (id, suffix) => {
    set(id, suffix);
    const whole = await copyScenario(id);
    expect(whole.status, JSON.stringify(whole.body)).toBe(201);
    expect(list(`SELECT ${column} AS used FROM scenario_steps WHERE scenario_id = ?`, whole.body.data.id)).toEqual([{ used: `${prefix}-${suffix}` }]);
    const one = await copyStep(id);
    expect(one.status, JSON.stringify(one.body)).toBe(201);
    expect(get(`SELECT ${column} AS used FROM scenario_steps WHERE id = ?`, one.body.data.id)).toEqual({ used: `${prefix}-${suffix}` });
  });

  it.each([['store', 'shop2'], ['store', 'other'], ['shared', 'other']])('%s のシナリオが %s の物を使っていたら、どの通で何を選び直すかを伝えて断る', async (id, suffix) => {
    set(id, suffix);
    expect(await expectRefused(() => copyScenario(id))).toBe(`0通目：${text}`);
    expect(await expectRefused(() => copyStep(id))).toBe(`0通目：${text}`);
  });

  it('検査の後で別の統括の物になったら、何も書かずに断る', async () => {
    set('shared', 'shop2');
    const table = column === 'template_id' ? 'templates' : 'tags';
    beforeWrite = () => run(`UPDATE ${table} SET line_account_id = 'acc-other' WHERE id = ?`, `${prefix}-shop2`);
    const count = get('SELECT COUNT(*) AS n FROM scenarios');
    expect((await copyScenario('shared')).status).toBe(409);
    expect(get('SELECT COUNT(*) AS n FROM scenarios')).toEqual(count);
  });
});

const clicked = (broadcastId: string) => ({ operator: 'AND', rules: [], groups: [{ operator: 'OR', rules: [{ type: 'broadcast_link_clicked', value: { broadcastId } }] }] });
const reminderSettings = (over: Record<string, unknown> = {}) => ({
  name: '元', lineAccountId: 'acc-1', triggerType: 'manual', deliveryMode: 'time', targetCondition: { operator: 'AND', rules: [] }, stopConditions: {},
  steps: [{ stableStepId: 's-1', offsetMinutes: 0, offsetDays: 1, sendAtTime: '10:00', messageType: 'text', messageContent: 'ご案内', targetCondition: {}, action: {} }], ...over,
});
async function createReminder(): Promise<string> {
  const created = await api('/api/reminders/drafts', 'POST', reminderSettings());
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.data.reminderId as string;
}
const patchReminder = (id: string, path: string, value: unknown) =>
  run('UPDATE reminder_versions SET settings_snapshot = json_set(settings_snapshot, ?, json(?)) WHERE reminder_id = ?', path, JSON.stringify(value), id);

describe('条件の「配信のリンクを押した」：複数の店へまとめて送った配信', () => {
  const places: Array<[string, (id: string, condition: unknown) => void, (id: string) => ReturnType<typeof api>]> = [
    ['全体', (id, c) => { run('UPDATE scenarios SET audience_condition_json = ? WHERE id = ?', JSON.stringify(c), id); }, copyScenario],
    ['各通', (id, c) => { run('UPDATE scenario_steps SET target_condition_json = ? WHERE scenario_id = ?', JSON.stringify(c), id); }, copyScenario],
    ['アクション', (id, c) => setAction(id, 'support_mark', { markId: null }, c), copyScenario],
    ['この通', (id, c) => { run('UPDATE scenario_steps SET target_condition_json = ? WHERE id = ?', JSON.stringify(c), `${id}-step`); }, copyStep],
  ];
  it.each(places)('シナリオの%s', async (_label, set, copy) => {
    for (const id of ['bc-other', 'bc-shop2', 'bc-mixed']) {
      set('store', clicked(id));
      expect(await expectRefused(() => copy('store')), id).toContain('見つかりません');
    }
    for (const id of ['bc-other', 'bc-mixed', 'bc-own']) {
      set('shared', clicked(id));
      expect(await expectRefused(() => copy('shared')), id).toContain('見つかりません');
    }
    for (const [scenario, id] of [['store', 'bc-own'], ['store', 'bc-tenant'], ['store', 'bc-common'], ['shared', 'bc-tenant'], ['shared', 'bc-common']]) {
      set(scenario, clicked(id));
      expect((await copy(scenario)).status, `${scenario} ${id}`).toBe(201);
      run('DELETE FROM scenario_steps WHERE scenario_id = ? AND id != ?', scenario, `${scenario}-step`);
    }
  });

  it.each([['全体', '$.targetCondition'], ['各通', '$.steps[0].targetCondition']])('リマインダの%s', async (_label, path) => {
    const id = await createReminder();
    patchReminder(id, path, clicked('bc-other'));
    expect(await expectRefused(() => copyReminder(id))).toContain('見つかりません');
    patchReminder(id, path, clicked('bc-tenant'));
    expect((await copyReminder(id)).status).toBe(201);
  });

  const expectStale = async (copy: () => ReturnType<typeof api>) => {
    const before = snapshot();
    beforeWrite = () => run(`UPDATE broadcasts SET account_ids = '["acc-other"]' WHERE id = 'bc-tenant'`);
    expect((await copy()).status).toBe(409);
    expect(snapshot()).toBe(before);
  };
  it.each(places)('シナリオの%s：検査の後に配信の店が変わったら、何も書かずに断る', async (_label, set, copy) => {
    set('store', clicked('bc-tenant'));
    await expectStale(() => copy('store'));
  });
  it('リマインダ：検査の後に配信の店が変わったら、何も書かずに断る', async () => {
    const id = await createReminder();
    patchReminder(id, '$.targetCondition', clicked('bc-tenant'));
    await expectStale(() => copyReminder(id));
  });
});

it('リマインダの基準日に使う友だち情報欄が、別の統括の共通の欄なら断る', async () => {
  run(`UPDATE friend_field_scopes SET line_account_id = NULL WHERE field_id IN ('field-other', 'field-shop2')`);
  const id = await createReminder();
  patchReminder(id, '$.triggerType', 'friend_field');
  patchReminder(id, '$.triggerFieldId', 'field-shop2');
  expect((await copyReminder(id)).status).toBe(201);
  patchReminder(id, '$.triggerFieldId', 'field-other');
  expect(await expectRefused(() => copyReminder(id))).toContain('見つかりません');
});

describe('公開中・停止中のリマインダの複製', () => {
  async function published(): Promise<string> {
    const id = await createReminder();
    run(`UPDATE reminder_versions SET last_test_status = 'succeeded' WHERE reminder_id = ?`, id);
    const result = await api(`/api/reminders/${id}/publish`, 'POST');
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    return id;
  }
  const versionsOf = (id: string) => JSON.stringify([list('SELECT * FROM reminders WHERE id = ?', id), list('SELECT * FROM reminder_versions WHERE reminder_id = ? ORDER BY id', id)]);

  it.each([['公開中', 1], ['停止中', 0]])('%s：公開した内容から、配信されない下書きを作る。元は変えない', async (_label, active) => {
    const id = await published();
    run('UPDATE reminders SET is_active = ? WHERE id = ?', active, id);
    const before = versionsOf(id);
    const copied = await copyReminder(id);
    expect(copied.status, JSON.stringify(copied.body)).toBe(201);
    expect(copied.body.data).toMatchObject({ copiedFrom: 'published', status: 'draft', versionNumber: 1, settings: { name: 'コピー', steps: [{ messageContent: 'ご案内' }] } });
    expect(get('SELECT is_active, lifecycle_status, current_published_version_id AS published FROM reminders WHERE id = ?', copied.body.data.reminderId))
      .toEqual({ is_active: 0, lifecycle_status: 'draft', published: null });
    expect(versionsOf(id)).toBe(before);
  });

  it('編集中の下書きがあれば、下書きの方を写す', async () => {
    const id = await published();
    expect((await api(`/api/reminders/${id}/draft`, 'PUT', reminderSettings({ name: '書きかけ', description: '書きかけの説明' }))).status).toBe(200);
    expect((await copyReminder(id)).body.data).toMatchObject({ copiedFrom: 'draft', settings: { description: '書きかけの説明' } });
  });

  it('送り直しても、元がその後に編集されていても、同じ物と同じ出どころを返す', async () => {
    const id = await published(), key = crypto.randomUUID();
    const first = await copyReminder(id, { key });
    expect(first.status).toBe(201);
    expect(get('SELECT resource_id FROM operation_request_receipts WHERE action = ? AND idempotency_key = ?', 'duplicate', key))
      .toEqual({ resource_id: `${first.body.data.versionId}#published` });
    expect(first.body.data.versionId).not.toContain('#');
    expect((await api(`/api/reminders/${id}/draft`, 'PUT', reminderSettings())).status).toBe(200);
    const again = await copyReminder(id, { key });
    expect([again.status, again.body.data.versionId, again.body.data.copiedFrom]).toEqual([200, first.body.data.versionId, 'published']);
  });

  it.each([
    ['公開した版が入れ替わった', `UPDATE reminder_versions SET updated_at = '2099-01-01' WHERE reminder_id = ?`],
    ['公開をやめた', 'UPDATE reminders SET current_published_version_id = NULL WHERE id = ?'],
    ['別の店へ移った', `UPDATE reminders SET line_account_id = 'acc-2' WHERE id = ?`],
    ['下書きが作られた', `UPDATE reminders SET current_draft_version_id = 'new-draft' WHERE id = ?`],
  ])('読んだ後に%s時は、何も作らずに断る', async (_label, sql) => {
    const id = await published();
    run(`INSERT INTO reminder_versions (id, reminder_id, version_number, status, settings_snapshot, created_at, updated_at)
      SELECT 'new-draft', reminder_id, 99, 'draft', settings_snapshot, 'x', 'x' FROM reminder_versions WHERE reminder_id = ?`, id);
    const count = get('SELECT COUNT(*) AS n FROM reminders');
    beforeWrite = () => run(sql, id);
    expect((await copyReminder(id)).status).toBe(409);
    expect(get('SELECT COUNT(*) AS n FROM reminders')).toEqual(count);
  });

  it('下書きも公開した版も無い古いリマインダは、次にすることを添えて断る', async () => {
    const refused = await copyReminder('rem-own');
    expect([refused.status, refused.body.code]).toEqual([404, 'reminder_draft_not_found']);
    expect(refused.body.error).toContain('一度保存してから');
  });
});

describe('送り直しの時の店', () => {
  const secret = '店2の非公開メモ';
  it.each([['1つの店の担当', EDITOR], ['両方の店の担当', KEY]])('%s：複製した物が別の店へ移っていたら、中身を返さない', async (_label, as) => {
    const reminder = await createReminder();
    for (const [copy, move] of [
      [(o: Options) => copyScenario('store', o), (d: Record<string, unknown>) => run(`UPDATE scenarios SET line_account_id = 'acc-2', description = ? WHERE id = ?`, secret, d.id)],
      [(o: Options) => copyReminder(reminder, o), (d: Record<string, unknown>) => run(`UPDATE reminders SET line_account_id = 'acc-2', description = ? WHERE id = ?`, secret, d.reminderId)],
    ] as const) {
      const options = { key: crypto.randomUUID(), as };
      const first = await copy(options);
      expect(first.status, JSON.stringify(first.body)).toBe(201);
      expect((await copy(options)).status).toBe(200);
      move(first.body.data);
      const again = await copy(options);
      expect([again.status, again.body.data]).toEqual([404, undefined]);
      expect(again.body.error).toContain('いまこの店にはありません');
      expect(JSON.stringify(again.body)).not.toContain(secret);
    }
  });

  it.each([EDITOR, KEY])('この通の複製は、写した後にシナリオが移っていたら中身を返さない（%s）', async (as) => {
    const options = { key: crypto.randomUUID(), as };
    testDb.raw.exec(`CREATE TRIGGER move_after AFTER INSERT ON operation_request_receipts BEGIN UPDATE scenarios SET line_account_id = 'acc-2' WHERE id = 'store'; END`);
    const first = await copyStep('store', options);
    expect([first.status, first.body.data]).toEqual([404, undefined]);
  });
});

describe('D1 の上限', () => {
  const manyActions = (count: number) => {
    for (let n = 0; n < count; n += 1) {
      run(`INSERT INTO scenario_actions (id, scenario_id, hook, sort_order, action_type, config_json) VALUES (?, 'store', 'scenario_completed', ?, 'support_mark', '{"markId":null}')`, `many-${n}`, n);
    }
  };
  it('まとめて流す文が2,000までなら写し、超えるなら書く前に断る', async () => {
    manyActions(10);
    expect((await copyScenario('store')).status).toBe(201);
    const extra = batchSizes[0] - 10;
    run(`DELETE FROM scenario_actions WHERE scenario_id = 'store'`);
    manyActions(2_000 - extra);
    batchSizes = [];
    expect([(await copyScenario('store')).status, batchSizes]).toEqual([201, [2_000]]);
    run(`INSERT INTO scenario_actions (id, scenario_id, hook, sort_order, action_type, config_json) VALUES ('one-more', 'store', 'scenario_completed', 9999, 'support_mark', '{"markId":null}')`);
    batchSizes = [];
    const before = snapshot();
    const refused = await copyScenario('store');
    expect([refused.status, refused.body.code, batchSizes, snapshot() === before]).toEqual([422, 'duplicate_too_large', [], true]);
  });

  it('リマインダは、版の行に入る値の合計が2MBを超えるなら書く前に断る', async () => {
    const id = await createReminder();
    const first = await copyReminder(id);
    const row = (target: unknown) => get<{ settings: number; total: number }>(`SELECT length(CAST(settings_snapshot AS BLOB)) AS settings,
      length(CAST(settings_snapshot AS BLOB)) + length(id) + length(reminder_id) + length(status) + 8 + length(created_at) + length(updated_at) AS total
      FROM reminder_versions WHERE reminder_id = ?`, target);
    const empty = row(first.body.data.reminderId);
    const fill = (settings: number) => patchReminder(id, '$.steps[0].action', { note: 'a'.repeat(settings - empty.settings - '"note":""'.length) });
    fill(2_000_000 - (empty.total - empty.settings));
    const exact = await copyReminder(id);
    expect([exact.status, row(exact.body.data.reminderId).total]).toEqual([201, 2_000_000]);
    fill(2_000_000 - (empty.total - empty.settings) + 1);
    const before = snapshot();
    const refused = await copyReminder(id);
    expect([refused.status, refused.body.code, snapshot() === before]).toEqual([422, 'duplicate_too_large', true]);
  });
});

it('検査で読んだ行の照合は、行の数が同じで中身の重なり方だけが変わった時も見分ける', async () => {
  testDb.raw.exec('CREATE TABLE pairs (id INTEGER PRIMARY KEY, name TEXT)');
  const unchanged = async (before: string[], after: string[]) => {
    const fill = (names: string[]) => { run('DELETE FROM pairs'); names.forEach((name) => run('INSERT INTO pairs (name) VALUES (?)', name)); };
    fill(before);
    const reads = recordReads(testDb.db);
    await reads.db.prepare('SELECT name FROM pairs WHERE name != ?').bind('z').all();
    fill(after);
    const [check] = reads.unchanged((condition, binds, source) => testDb.db.prepare(`WITH seen AS (${source}) SELECT ${condition} AS same`).bind(...binds));
    return (await check.first<{ same: number }>())!.same === 1;
  };
  expect(await unchanged(['A', 'B'], ['B', 'A'])).toBe(true);
  expect(await unchanged(['A', 'A', 'B'], ['A', 'B', 'A'])).toBe(true);
  expect(await unchanged(['A', 'B'], ['A', 'A'])).toBe(false);
  expect(await unchanged(['A', 'A', 'B'], ['A', 'B', 'B'])).toBe(false);
  expect(await unchanged(['A'], ['A', 'A'])).toBe(false);
  expect(await unchanged(['A', 'B'], ['A'])).toBe(false);
});
