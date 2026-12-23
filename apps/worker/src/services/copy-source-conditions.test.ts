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
  it('保管済みを引き継いだ下書きを作り、編集と公開前の確かめができる', async () => {
    const copied = await copyReminder(audience, await sourceReminder());
    expect(copied.status).toBe(201);
    const id = copied.body.data.reminderId as string;
    expect(copied.body.data.status).toBe('draft');
    expect(get(`SELECT current_published_version_id AS published FROM reminders WHERE id = ?`, id)).toEqual({ published: null });

    expect((await api(`/api/reminders/${id}/draft`, 'PUT', settings(all(mark('mark-old'))))).status).toBe(200);
    const added = await api(`/api/reminders/${id}/draft`, 'PUT', settings(all(mark('mark-old'), mark('mark-other'))));
    expect(added.status).toBe(422);
    expect(added.body.error).toContain('保管済みの対応マーク');
    const checked = await api(`/api/reminders/${id}/validate`, 'POST');
    expect(checked.status).toBe(200);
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
