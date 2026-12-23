import { beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import { authMiddleware } from '../middleware/auth.js';
import { tenantScopeMiddleware } from '../middleware/tenant-scope.js';
import { scenarios } from '../routes/scenarios.js';
import { reminders } from '../routes/reminders.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';

const KEY = 'copy-owner-key';
let testDb: SqliteD1;

const run = (sql: string, ...args: unknown[]) => testDb.raw.prepare(sql).run(...args);
const get = <T>(sql: string, ...args: unknown[]) => testDb.raw.prepare(sql).get(...args) as T;

async function api(path: string, method: string, body?: unknown, headers?: Record<string, string>) {
  const app = new Hono<Env>();
  app.use('*', authMiddleware);
  app.use('*', tenantScopeMiddleware);
  app.route('/', scenarios);
  app.route('/', reminders);
  const response = await app.request(path, {
    method,
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, { DB: testDb.db, WORKER_URL: 'https://worker.example.com', API_KEY: 'unused' } as unknown as Env['Bindings']);
  return { status: response.status, body: await response.json() as { data: Record<string, unknown>; error?: string; reason?: string } };
}

const all = (...rules: unknown[]) => ({ operator: 'AND', rules });
const mark = (id: string) => ({ type: 'support_mark', value: { markIds: [id], exclude: false } });
const form = (id: string) => ({ type: 'form_answered', value: id });
const field = (id: string) => ({ type: 'friend_field', value: { fieldId: id, op: 'exists' } });
const tag = { type: 'tag_exists', value: 'tag-1' };

const audience = all(mark('mark-old'), tag);
const stepTarget = all(form('form-old'));
const actionCondition = all(field('field-old'));

beforeEach(() => {
  testDb = createTestD1({ loginPolicy: 'off' });
  run(`INSERT OR IGNORE INTO tenants (id, name) VALUES (?, '本社')`, DEFAULT_TENANT_ID);
  for (const n of [1, 2]) {
    run(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id, is_active)
         VALUES (?, ?, ?, 'token', 'secret', ?, 1)`, `acc-${n}`, `ch-${n}`, `店${n}`, DEFAULT_TENANT_ID);
  }
  run(`INSERT INTO staff_members (id, name, role, api_key, is_active, invite_status, tenant_id, permission_keys, access_level)
       VALUES ('owner-1', 'owner', 'owner', ?, 1, 'active', ?, '[]', 'full')`, KEY, DEFAULT_TENANT_ID);
  run(`INSERT INTO tags (id, name, color, line_account_id, normalized_name) VALUES ('tag-1', '常連', '#00aa00', 'acc-1', '常連')`);
  // mark-other は店1の保管済みだが、複製元の条件には入っていない。mark-shop2 は店2の保管済み。
  for (const [id, account] of [['mark-old', 'acc-1'], ['mark-other', 'acc-1'], ['mark-shop2', 'acc-2']]) {
    run(`INSERT INTO support_marks (id, name, color, archived_at) VALUES (?, ?, '#444444', '2026-09-10T00:00:00Z')`, id, id);
    run(`INSERT INTO support_mark_scopes (mark_id, tenant_id, line_account_id, created_at) VALUES (?, ?, ?, '2026-09-01')`, id, DEFAULT_TENANT_ID, account);
  }
  run(`INSERT INTO forms (id, name, status, archived_at) VALUES ('form-old', '旧アンケート', 'archived', '2026-09-10T00:00:00Z')`);
  run(`INSERT INTO form_accounts (form_id, line_account_id) VALUES ('form-old', 'acc-1')`);
  run(`INSERT INTO friend_fields (id, name, field_key, type, status) VALUES ('field-old', '旧項目', 'old_field', 'text', 'archived')`);
  run(`INSERT INTO friend_field_scopes (field_id, tenant_id, line_account_id, created_at) VALUES ('field-old', ?, 'acc-1', '2026-09-01')`, DEFAULT_TENANT_ID);
});

function insertScenario(id: string, account: string, active: number) {
  run(`INSERT INTO scenarios (id, name, trigger_type, line_account_id, is_active, audience_condition_json)
       VALUES (?, ?, 'manual', ?, ?, ?)`, id, id, account, active, JSON.stringify(audience));
  run(`INSERT INTO scenario_steps (id, scenario_id, step_order, delay_minutes, message_type, message_content, target_condition_json)
       VALUES (?, ?, 1, 0, 'text', '1通目', ?)`, `${id}-step`, id, JSON.stringify(stepTarget));
  run(`INSERT INTO scenario_actions (id, scenario_id, hook, sort_order, action_type, config_json, condition_json)
       VALUES (?, ?, 'scenario_completed', 0, 'tag', '{"op":"add","tagIds":["tag-1"]}', ?)`, `${id}-action`, id, JSON.stringify(actionCondition));
}

async function newScenario(account = 'acc-1') {
  const created = await api('/api/scenarios', 'POST', { name: 'コピー', triggerType: 'manual', lineAccountId: account, isActive: false });
  expect(created.status).toBe(201);
  return created.body.data.id as string;
}

const putAudience = (id: string, condition: unknown, from?: unknown) =>
  api(`/api/scenarios/${id}`, 'PUT', { audienceCondition: condition, copiedFromScenarioId: from });
const addStep = (id: string, condition: unknown, from?: unknown) =>
  api(`/api/scenarios/${id}/steps`, 'POST', {
    stepOrder: 1, delayMinutes: 0, messageType: 'text', messageContent: '1通目', targetCondition: condition, copiedFromScenarioId: from,
  });
const addAction = (id: string, condition: unknown, from?: unknown) =>
  api(`/api/scenarios/${id}/actions`, 'POST', {
    hook: 'scenario_completed', actionType: 'tag', config: { op: 'add', tagIds: ['tag-1'] }, condition, copiedFromScenarioId: from,
  });
const places = [
  ['配信対象', putAudience, audience],
  ['各通', addStep, stepTarget],
  ['アクション', addAction, actionCondition],
] as const;

describe('シナリオの複製で保管済みの項目を引き継ぐ', () => {
  it('配信対象・各通・アクションの保管済みを引き継ぎ、停止中のまま編集と公開ができる', async () => {
    insertScenario('source', 'acc-1', 1);
    const id = await newScenario();
    expect((await putAudience(id, audience, 'source')).status).toBe(200);
    const step = await addStep(id, stepTarget, 'source');
    expect(step.status).toBe(201);
    const action = await addAction(id, actionCondition, 'source');
    expect(action.status).toBe(200);

    const row = get<{ is_active: number; audience_condition_json: string }>(`SELECT is_active, audience_condition_json FROM scenarios WHERE id = ?`, id);
    expect(row.is_active).toBe(0);
    expect(JSON.parse(row.audience_condition_json)).toEqual(audience);
    expect(get(`SELECT COUNT(*) AS n FROM friend_scenarios WHERE scenario_id = ?`, id)).toEqual({ n: 0 });

    // 複製元を渡さないふつうの編集でも、引き継いだ項目は新しく足した扱いにならない。
    expect((await putAudience(id, all(mark('mark-old')))).status).toBe(200);
    expect((await api(`/api/scenarios/${id}/steps/${step.body.data.id}`, 'PUT', { targetCondition: all(form('form-old'), tag) })).status).toBe(200);
    const actionId = get<{ id: string }>(`SELECT id FROM scenario_actions WHERE scenario_id = ?`, id).id;
    expect((await api(`/api/scenarios/${id}/actions/${actionId}`, 'PUT', { condition: all(field('field-old'), tag) })).status).toBe(200);
    expect((await putAudience(id, all(mark('mark-old'), mark('mark-other')))).body.reason).toBe('archived');
    expect((await api(`/api/scenarios/${id}/publish`, 'POST', {}, { 'Idempotency-Key': 'copy-publish-0001' })).status).toBe(200);
  });

  it.each(places)('%s：複製元が無い・元に入っていない保管済みは断る', async (_label, save, condition) => {
    insertScenario('source', 'acc-1', 1);
    const id = await newScenario();
    for (const from of [undefined, null, 'no-such-scenario']) {
      const refused = await save(id, condition, from);
      expect(refused.status).toBe(422);
      expect(refused.body.reason).toBe('archived');
    }
    const added = await save(id, all(...condition.rules, mark('mark-other')), 'source');
    expect(added.status).toBe(422);
    expect(added.body.reason).toBe('archived');
    expect(added.body.error).toContain('保管済みの対応マーク');
  });

  it.each(places)('%s：別の店の複製元は根拠にしない', async (_label, save, condition) => {
    insertScenario('source-2', 'acc-2', 1);
    const refused = await save(await newScenario(), condition, 'source-2');
    expect(refused.status).toBe(422);
    expect(refused.body.reason).toBe('archived');
  });

  it.each(places)('%s：動いているシナリオへは複製元を渡しても足せない', async (_label, save, condition) => {
    insertScenario('source', 'acc-1', 1);
    run(`INSERT INTO scenarios (id, name, trigger_type, line_account_id, is_active) VALUES ('live', '配信中', 'manual', 'acc-1', 1)`);
    const refused = await save('live', condition, 'source');
    expect(refused.status).toBe(422);
    expect(refused.body.reason).toBe('archived');
  });

  it.each(places)('%s：元に入っていても削除済み・別の店の項目は理由を返して断る', async (_label, save) => {
    insertScenario('source', 'acc-1', 1);
    const bad = (id: string) => all(mark(id));
    const id = await newScenario();
    for (const [markId, reason] of [['mark-deleted', 'missing'], ['mark-shop2', 'cross_account']]) {
      const json = JSON.stringify(bad(markId));
      run(`UPDATE scenarios SET audience_condition_json = ? WHERE id = 'source'`, json);
      run(`UPDATE scenario_steps SET target_condition_json = ? WHERE scenario_id = 'source'`, json);
      run(`UPDATE scenario_actions SET condition_json = ? WHERE scenario_id = 'source'`, json);
      const refused = await save(id, bad(markId), 'source');
      expect(refused.status).toBe(422);
      expect(refused.body.reason).toBe(reason);
      expect(refused.body.error).toBeTruthy();
    }
  });
});

const markAction = (markId: string) => ({ actionType: 'support_mark', config: { markId } });
const fieldAction = (fieldId: string) => ({ actionType: 'friend_field', config: { fieldId, op: 'set', value: '済' } });
const question = (...actions: Array<ReturnType<typeof markAction> | ReturnType<typeof fieldAction>>) =>
  ({ text: '選んでください', tapMode: 'single', choices: [{ label: 'はい', behavior: 'action', actions: actions.map((a) => ({ ...a, onFailure: 'continue' })) }] });
const setSourceActions = (...actions: Array<ReturnType<typeof markAction> | ReturnType<typeof fieldAction>>) => {
  run(`DELETE FROM scenario_actions WHERE scenario_id = 'source'`);
  actions.forEach((a, i) => run(`INSERT INTO scenario_actions (id, scenario_id, hook, sort_order, action_type, config_json)
    VALUES (?, 'source', 'scenario_completed', ?, ?, ?)`, `source-config-${i}`, i, a.actionType, JSON.stringify(a.config)));
};
const saveConfig = (id: string, action: ReturnType<typeof markAction> | ReturnType<typeof fieldAction>, from?: unknown) =>
  api(`/api/scenarios/${id}/actions`, 'POST', { hook: 'scenario_completed', ...action, copiedFromScenarioId: from });
const saveQuestion = (id: string, value: unknown, from: Record<string, unknown> = {}, stepOrder = 1) =>
  api(`/api/scenarios/${id}/steps`, 'POST', { stepOrder, delayMinutes: 0, messageType: 'text', messageContent: '質問', question: value, ...from });

describe('アクションの中身が指す保管済みの項目を引き継ぐ', () => {
  it.each([['対応マーク', markAction, 'mark-old', 'mark-other'], ['友だち情報欄', fieldAction, 'field-old', 'field-other']] as const)(
    '%s：元に入っていた保管済みだけを引き継ぎ、編集と公開ができる', async (label, action, old, other) => {
      run(`INSERT INTO friend_fields (id, name, field_key, type, status) VALUES ('field-other', '別の旧項目', 'other_field', 'text', 'archived')`);
      run(`INSERT INTO friend_field_scopes (field_id, tenant_id, line_account_id, created_at) VALUES ('field-other', ?, 'acc-1', '2026-09-01')`, DEFAULT_TENANT_ID);
      insertScenario('source', 'acc-1', 1);
      setSourceActions(action(old));
      const id = await newScenario();
      for (const from of [undefined, 'no-such-scenario']) {
        const refused = await saveConfig(id, action(old), from);
        expect(refused.status).toBe(400);
        expect(refused.body.error).toContain(label);
      }
      expect((await saveConfig(id, action(other), 'source')).status).toBe(400);
      expect((await saveConfig(id, action(old), 'source')).status).toBe(200);

      const actionId = get<{ id: string }>(`SELECT id FROM scenario_actions WHERE scenario_id = ?`, id).id;
      expect((await api(`/api/scenarios/${id}/actions/${actionId}`, 'PUT', { config: action(old).config })).status).toBe(200);
      expect((await api(`/api/scenarios/${id}/actions/${actionId}`, 'PUT', { config: action(other).config })).status).toBe(400);
      expect((await addStep(id, null)).status).toBe(201);
      expect((await api(`/api/scenarios/${id}/publish`, 'POST', {}, { 'Idempotency-Key': 'copy-publish-0002' })).status).toBe(200);
    });

  it('元に入っていても削除済み・別の店・別の種類で使っていた項目は断る', async () => {
    insertScenario('source', 'acc-1', 1);
    const id = await newScenario();
    for (const [markId, reason] of [['mark-deleted', '見つかりません'], ['mark-shop2', '対応マーク']]) {
      setSourceActions(markAction(markId));
      const refused = await saveConfig(id, markAction(markId), 'source');
      expect(refused.status).toBe(400);
      expect(refused.body.error).toContain(reason);
    }
    setSourceActions({ actionType: 'friend_field', config: { fieldId: 'mark-old', op: 'set', value: '', markId: 'mark-old' } } as ReturnType<typeof fieldAction>);
    expect((await saveConfig(id, markAction('mark-old'), 'source')).status).toBe(400);
  });

  it('別の店の複製元・動いている複製先では引き継がない', async () => {
    insertScenario('source', 'acc-2', 1);
    setSourceActions(markAction('mark-old'));
    expect((await saveConfig(await newScenario(), markAction('mark-old'), 'source')).status).toBe(400);
    run(`UPDATE scenarios SET line_account_id = 'acc-1' WHERE id = 'source'`);
    run(`INSERT INTO scenarios (id, name, trigger_type, line_account_id, is_active) VALUES ('live', '配信中', 'manual', 'acc-1', 1)`);
    expect((await saveConfig('live', markAction('mark-old'), 'source')).status).toBe(400);
  });

  it('質問の選択肢の中のアクションも、元に入っていた保管済みだけを引き継いで編集できる', async () => {
    insertScenario('source', 'acc-1', 1);
    const value = question(markAction('mark-old'), fieldAction('field-old'));
    run(`UPDATE scenario_steps SET question_json = ? WHERE scenario_id = 'source'`, JSON.stringify(value));
    const id = await newScenario();
    expect((await saveQuestion(id, value)).status).toBe(422);
    expect((await saveQuestion(id, question(markAction('mark-other')), { copiedFromScenarioId: 'source' })).status).toBe(422);
    const copied = await saveQuestion(id, value, { copiedFromScenarioId: 'source' });
    expect(copied.status).toBe(201);
    const path = `/api/scenarios/${id}/steps/${copied.body.data.id}`;
    expect((await api(path, 'PUT', { question: { ...value, text: '選び直してください' } })).status).toBe(200);
    expect((await api(path, 'PUT', { question: question(markAction('mark-other')) })).status).toBe(422);
  });
});

describe('この通を複製で保管済みの項目を引き継ぐ', () => {
  const copyStep = (id: string, condition: unknown, copiedFromStepId?: unknown, value: unknown = null) =>
    api(`/api/scenarios/${id}/steps`, 'POST', { stepOrder: 2, delayMinutes: 0, messageType: 'text', messageContent: '1通目', targetCondition: condition, question: value, copiedFromStepId });

  it('配信中のシナリオでも、元の通の条件と質問に入っていた保管済みを引き継ぐ', async () => {
    insertScenario('source', 'acc-1', 1);
    const value = question(markAction('mark-old'));
    run(`UPDATE scenario_steps SET question_json = ? WHERE id = 'source-step'`, JSON.stringify(value));
    expect((await copyStep('source', stepTarget, 'source-step', value)).status).toBe(201);
  });

  it('元の通が無い・別のシナリオの通・元の通に入っていない保管済みは断る', async () => {
    insertScenario('source', 'acc-1', 1);
    insertScenario('neighbor', 'acc-1', 1);
    for (const from of [undefined, 'no-such-step', 'neighbor-step']) {
      expect((await copyStep('source', stepTarget, from)).body.reason).toBe('archived');
    }
    // 配信対象にある保管済みでも、元の通に無ければ引き継がない。
    expect((await copyStep('source', all(mark('mark-old')), 'source-step')).body.reason).toBe('archived');
    expect((await copyStep('source', null, 'source-step', question(markAction('mark-old')))).status).toBe(422);
  });

  it.each([['mark-deleted', 'missing'], ['mark-shop2', 'cross_account']])('元の通に入っていても %s は理由を返して断る', async (markId, reason) => {
    insertScenario('source', 'acc-1', 1);
    const condition = all(mark(markId));
    run(`UPDATE scenario_steps SET target_condition_json = ? WHERE id = 'source-step'`, JSON.stringify(condition));
    expect((await copyStep('source', condition, 'source-step')).body.reason).toBe(reason);
  });
});

const settings = (condition: unknown, account = 'acc-1') => ({
  name: 'リマインダのコピー', lineAccountId: account, triggerType: 'manual', deliveryMode: 'time', targetCondition: condition,
  stopConditions: {},
  steps: [{ stableStepId: 's-1', offsetMinutes: 0, offsetDays: 1, sendAtTime: '10:00', messageType: 'text', messageContent: 'ご案内', targetCondition: {}, action: {} }],
});

async function sourceReminder(account = 'acc-1', condition: unknown = audience) {
  const created = await api('/api/reminders/drafts', 'POST', settings(all(), account));
  expect(created.status).toBe(201);
  const id = created.body.data.reminderId as string;
  run(`UPDATE reminder_versions SET settings_snapshot = json_set(settings_snapshot, '$.targetCondition', json(?)) WHERE reminder_id = ?`,
    JSON.stringify(condition), id);
  return id;
}
const copyReminder = (condition: unknown, from?: unknown) =>
  api('/api/reminders/drafts', 'POST', { ...settings(condition), copiedFromReminderId: from });

describe('リマインダの複製で保管済みの項目を引き継ぐ', () => {
  it('保管済みを引き継いだ下書きを作り、編集と公開ができる', async () => {
    const copied = await copyReminder(audience, await sourceReminder());
    expect(copied.status).toBe(201);
    const id = copied.body.data.reminderId as string;
    expect(copied.body.data.status).toBe('draft');
    expect(get(`SELECT current_published_version_id AS published FROM reminders WHERE id = ?`, id)).toEqual({ published: null });

    expect((await api(`/api/reminders/${id}/draft`, 'PUT', settings(all(mark('mark-old'))))).status).toBe(200);
    const added = await api(`/api/reminders/${id}/draft`, 'PUT', settings(all(mark('mark-old'), mark('mark-other'))));
    expect(added.status).toBe(422);
    expect(added.body.error).toContain('保管済みの対応マーク');
    // テスト送信だけは済んだことにして、公開の口をそのまま通す。
    run(`UPDATE reminder_versions SET last_test_status = 'succeeded' WHERE reminder_id = ?`, id);
    const published = await api(`/api/reminders/${id}/publish`, 'POST');
    expect(published.body).toMatchObject({ success: true, data: { status: 'published' } });
    expect(get(`SELECT current_published_version_id IS NOT NULL AS published FROM reminders WHERE id = ?`, id)).toEqual({ published: 1 });
  });

  it('複製元が無い・元に入っていない保管済みは断る', async () => {
    const source = await sourceReminder();
    for (const from of [undefined, null, 42, 'no-such-reminder']) {
      const refused = await copyReminder(audience, from);
      expect(refused.status).toBe(422);
      expect(refused.body.error).toContain('保管済みの対応マーク');
    }
    expect((await copyReminder(all(mark('mark-other')), source)).status).toBe(422);
  });

  it('別の店の複製元は根拠にしない', async () => {
    const refused = await copyReminder(audience, await sourceReminder('acc-2'));
    expect(refused.status).toBe(422);
    expect(refused.body.error).toContain('保管済みの対応マーク');
  });

  it.each([['mark-deleted', '見つかりません'], ['mark-shop2', '別のLINEアカウント']])('元に入っていても %s は理由を返して断る', async (id, reason) => {
    const refused = await copyReminder(all(mark(id)), await sourceReminder('acc-1', all(mark(id))));
    expect(refused.status).toBe(422);
    expect(refused.body.error).toContain(reason);
  });
});
