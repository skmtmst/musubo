import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import { authMiddleware } from '../middleware/auth.js';
import { tenantScopeMiddleware } from '../middleware/tenant-scope.js';
import { scenarios } from '../routes/scenarios.js';
import { reminders } from '../routes/reminders.js';
import { boundStatement } from './duplicate-operation.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';

const KEY = 'copy-owner-key';
let testDb: SqliteD1;
/** batch の直前に割り込む編集や、途中の文の失敗を差し込む。 */
let beforeBatch: ((statements: D1PreparedStatement[]) => D1PreparedStatement[] | void) | null = null;
/** 決めた問い合わせの直前に1回だけ割り込む編集。skip は、割り込まずに見送る回数。 */
let beforeQuery: { sql: RegExp; skip?: number; edit: () => void } | null = null;
/** 操作の控えを探す時。店の権限を確かめた後で、元を読み直す前に当たる。 */
const RECEIPT_LOOKUP = /SELECT request_hash/;

const run = (sql: string, ...args: unknown[]) => testDb.raw.prepare(sql).run(...args);
const get = <T>(sql: string, ...args: unknown[]) => testDb.raw.prepare(sql).get(...args) as T;

function database(): D1Database {
  return new Proxy(testDb.db, {
    get(target, key) {
      if (key === 'prepare') {
        return (sql: string) => {
          const hook = beforeQuery;
          if (hook?.sql.test(sql)) {
            if (hook.skip) hook.skip -= 1;
            else { beforeQuery = null; hook.edit(); }
          }
          return target.prepare(sql);
        };
      }
      if (key !== 'batch') return Reflect.get(target, key);
      return (statements: D1PreparedStatement[]) => target.batch(beforeBatch?.(statements) ?? statements);
    },
  });
}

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
  }, { DB: database(), WORKER_URL: 'https://worker.example.com', API_KEY: 'unused' } as unknown as Env['Bindings']);
  return { status: response.status, body: (response.status < 500 ? await response.json() : {}) as { data: Record<string, unknown>; error?: string; reason?: string; code?: string } };
}

const all = (...rules: unknown[]) => ({ operator: 'AND', rules });
const mark = (id: string) => ({ type: 'support_mark', value: { markIds: [id], exclude: false } });
const form = (id: string) => ({ type: 'form_answered', value: id });
const field = (id: string) => ({ type: 'friend_field', value: { fieldId: id, op: 'exists' } });
const tag = { type: 'tag_exists', value: 'tag-1' };

const audience = all(mark('mark-old'), tag);
const stepTarget = all(form('form-old'));
const actionCondition = all(field('field-old'));

const resetDatabase = () => {
  beforeBatch = null;
  beforeQuery = null;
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
};
beforeEach(resetDatabase);

function insertScenario(id: string, account: string, active: number) {
  run(`INSERT INTO scenarios (id, name, trigger_type, line_account_id, is_active, audience_condition_json)
       VALUES (?, ?, 'manual', ?, ?, ?)`, id, id, account, active, JSON.stringify(audience));
  run(`INSERT INTO scenario_steps (id, scenario_id, step_order, delay_minutes, message_type, message_content, target_condition_json)
       VALUES (?, ?, 1, 0, 'text', '1通目', ?)`, `${id}-step`, id, JSON.stringify(stepTarget));
  run(`INSERT INTO scenario_actions (id, scenario_id, hook, sort_order, action_type, config_json, condition_json)
       VALUES (?, ?, 'scenario_completed', 0, 'tag', '{"op":"add","tagIds":["tag-1"]}', ?)`, `${id}-action`, id, JSON.stringify(actionCondition));
}

const markAction = (markId: string) => ({ actionType: 'support_mark', config: { markId } });
const fieldAction = (fieldId: string) => ({ actionType: 'friend_field', config: { fieldId, op: 'set', value: '済' } });
const question = (...actions: Array<ReturnType<typeof markAction> | ReturnType<typeof fieldAction>>) =>
  ({ text: '選んでください', tapMode: 'single', choices: [{ label: 'はい', behavior: 'action', actions: actions.map((a) => ({ ...a, onFailure: 'continue' })) }] });
const setSourceActions = (...actions: Array<ReturnType<typeof markAction> | ReturnType<typeof fieldAction>>) => {
  run(`DELETE FROM scenario_actions WHERE scenario_id = 'source'`);
  actions.forEach((a, i) => run(`INSERT INTO scenario_actions (id, scenario_id, hook, sort_order, action_type, config_json)
    VALUES (?, 'source', 'scenario_completed', ?, ?, ?)`, `source-config-${i}`, i, a.actionType, JSON.stringify(a.config)));
};

const newKey = () => crypto.randomUUID();
const duplicate = (id: string, key: string = newKey(), name = 'コピー') =>
  api(`/api/scenarios/${id}/duplicate`, 'POST', { name }, { 'Idempotency-Key': key });
const revisionOf = (id: string) => get<{ n: number }>('SELECT content_revision AS n FROM scenarios WHERE id = ?', id).n;
const duplicateStep = (id: string, stepId: string, key: string = newKey(), expectedContentRevision: unknown = revisionOf(id)) =>
  api(`/api/scenarios/${id}/steps/${stepId}/duplicate`, 'POST', { expectedContentRevision }, { 'Idempotency-Key': key });
const list = <T = Record<string, unknown>>(sql: string, ...args: unknown[]) => testDb.raw.prepare(sql).all(...args) as T[];
/** 複製で増える表の中身をそのまま取り、何も残らないことを比べる。 */
const snapshot = () => JSON.stringify([
  'scenarios', 'scenario_steps', 'scenario_actions', 'scenario_triggers', 'template_references', 'operation_request_receipts',
  'reminders', 'reminder_versions', 'reminder_version_steps',
].map((table) => list(`SELECT * FROM ${table} ORDER BY 1, 2, 3`)));
const orders = (id: string) => list<{ id: string; step_order: number; next: number | null }>(
  'SELECT id, step_order, next_step_on_false AS next FROM scenario_steps WHERE scenario_id = ? ORDER BY step_order', id);
/** 条件が保管済みを指す3か所を、同じ条件へ差し替える。 */
const setConditions = (id: string, condition: unknown) => {
  const json = JSON.stringify(condition);
  run('UPDATE scenarios SET audience_condition_json = ? WHERE id = ?', json, id);
  run('UPDATE scenario_steps SET target_condition_json = ? WHERE scenario_id = ?', json, id);
  run('UPDATE scenario_actions SET condition_json = ? WHERE scenario_id = ?', json, id);
};


describe('シナリオの複製', () => {
  it('保管済みを引き継いで停止中で作り、編集と公開ができる。新しく足す保管済みは断る', async () => {
    insertScenario('source', 'acc-1', 1);
    const value = question(markAction('mark-old'), fieldAction('field-old'));
    run('INSERT INTO scenario_steps (id, scenario_id, step_order, message_type, message_content, question_json) VALUES (?, ?, 2, ?, ?, ?)', 'source-q', 'source', 'text', '質問', JSON.stringify(value));
    run(`INSERT INTO scenario_actions (id, scenario_id, hook, step_id, choice_index, sort_order, action_type, config_json) VALUES ('source-mark', 'source', 'choice_selected', 'source-q', 0, 3, 'support_mark', '{"markId":"mark-old"}')`);
    run(`INSERT INTO scenario_triggers (id, scenario_id, kind, tag_id) VALUES ('source-trigger', 'source', 'tag_added', 'tag-1')`);
    const before = [revisionOf('source'), orders('source')];

    const copied = await duplicate('source');
    expect(copied.status).toBe(201);
    const id = copied.body.data.id as string;
    expect(copied.body.data).toMatchObject({ name: 'コピー', isActive: false, lineAccountId: 'acc-1', audienceCondition: audience });
    expect([revisionOf('source'), orders('source')]).toEqual(before);
    const steps = list<Record<string, unknown>>('SELECT * FROM scenario_steps WHERE scenario_id = ? ORDER BY step_order', id);
    expect(steps.map((step) => [step.step_order, step.message_content])).toEqual([[1, '1通目'], [2, '質問']]);
    expect(JSON.parse(steps[0].target_condition_json as string)).toEqual(stepTarget);
    expect(list('SELECT hook, step_id, choice_index, sort_order, action_type FROM scenario_actions WHERE scenario_id = ? ORDER BY sort_order', id)).toEqual([
      { hook: 'scenario_completed', step_id: null, choice_index: null, sort_order: 0, action_type: 'tag' },
      { hook: 'choice_selected', step_id: steps[1].id, choice_index: 0, sort_order: 3, action_type: 'support_mark' },
    ]);
    expect(list('SELECT kind, tag_id FROM scenario_triggers WHERE scenario_id = ?', id)).toEqual([{ kind: 'tag_added', tag_id: 'tag-1' }]);
    expect(get('SELECT COUNT(*) AS n FROM friend_scenarios WHERE scenario_id = ?', id)).toEqual({ n: 0 });

    const put = (path: string, body: unknown) => api(`/api/scenarios/${id}${path}`, 'PUT', body);
    const [tagAction, markRow] = list<{ id: string }>('SELECT id FROM scenario_actions WHERE scenario_id = ? ORDER BY sort_order', id);
    expect((await put('', { audienceCondition: all(mark('mark-old')) })).status).toBe(200);
    expect((await put(`/steps/${steps[0].id}`, { targetCondition: all(form('form-old'), tag) })).status).toBe(200);
    expect((await put(`/steps/${steps[1].id}`, { question: { ...value, text: '選び直してください' } })).status).toBe(200);
    expect((await put(`/actions/${tagAction.id}`, { condition: all(field('field-old'), tag) })).status).toBe(200);
    expect((await put(`/actions/${markRow.id}`, { config: { markId: 'mark-old' } })).status).toBe(200);
    expect((await put('', { audienceCondition: all(mark('mark-old'), mark('mark-other')) })).body.reason).toBe('archived');
    expect((await put(`/steps/${steps[0].id}`, { targetCondition: all(mark('mark-old')) })).body.reason).toBe('archived');
    expect((await put(`/steps/${steps[1].id}`, { question: question(markAction('mark-other')) })).status).toBe(422);
    expect((await put(`/actions/${tagAction.id}`, { condition: all(mark('mark-old')) })).body.reason).toBe('archived');
    expect((await put(`/actions/${markRow.id}`, { config: { markId: 'mark-other' } })).status).toBe(400);

    run('DELETE FROM scenario_steps WHERE id = ?', steps[1].id);
    expect((await api(`/api/scenarios/${id}/publish`, 'POST', {}, { 'Idempotency-Key': 'copy-publish-0001' })).status).toBe(200);
  });

  it('全体の設定と、通の時刻・分岐・吹き出し・下書きの別まで写す', async () => {
    run(`INSERT INTO folders (id, name, kind) VALUES ('folder-1', 'フォルダ', 'scenario')`);
    insertScenario('next', 'acc-1', 0);
    insertScenario('source', 'acc-1', 1);
    run(`UPDATE scenarios SET description = '説明', trigger_type = 'tag_added', trigger_tag_id = 'tag-1', delivery_mode = 'absolute_time', allow_concurrent = 0,
      folder_id = 'folder-1', on_complete_mode = 'move', on_complete_scenario_id = 'next', stopped_reason = '元の記録' WHERE id = 'source'`);
    const bubbles = JSON.stringify([{ messageType: 'text', messageContent: '1つ目' }, { messageType: 'text', messageContent: '2つ目' }]);
    run(`UPDATE scenario_steps SET offset_days = 2, delivery_time = '20:00', on_reach_tag_id = 'tag-1', after_send = 'pause', is_draft = 1,
      condition_type = 'tag_exists', condition_value = 'tag-1', next_step_on_false = 3, message_bubbles_json = ? WHERE id = 'source-step'`, bubbles);
    const copied = await duplicate('source');
    expect(copied.status).toBe(201);
    const id = copied.body.data.id as string;
    expect(get('SELECT * FROM scenarios WHERE id = ?', id)).toMatchObject({
      description: '説明', trigger_type: 'tag_added', trigger_tag_id: 'tag-1', delivery_mode: 'absolute_time', allow_concurrent: 0, folder_id: 'folder-1',
      on_complete_mode: 'move', on_complete_scenario_id: 'next', stopped_reason: null, is_active: 0, current_published_version_id: null,
    });
    expect(get('SELECT * FROM scenario_steps WHERE scenario_id = ?', id)).toMatchObject({
      offset_days: 2, delivery_time: '20:00', offset_minutes: null, on_reach_tag_id: 'tag-1', after_send: 'pause', is_draft: 1,
      condition_type: 'tag_exists', condition_value: 'tag-1', next_step_on_false: 3, message_bubbles_json: bubbles,
    });
  });

  it.each(['配信対象', '各通', 'アクションの条件', 'アクションの中身', '質問'])('%s：元に入っていても削除済み・別の店の項目は、理由を返して何も残さない', async (place) => {
    insertScenario('source', 'acc-1', 1);
    for (const [markId, reason] of [['mark-deleted', '見つかりません'], ['mark-shop2', '対応マーク']]) {
      const json = JSON.stringify(all(mark(markId)));
      if (place === '配信対象') run(`UPDATE scenarios SET audience_condition_json = ? WHERE id = 'source'`, json);
      if (place === '各通') run(`UPDATE scenario_steps SET target_condition_json = ? WHERE scenario_id = 'source'`, json);
      if (place === 'アクションの条件') run(`UPDATE scenario_actions SET condition_json = ? WHERE scenario_id = 'source'`, json);
      if (place === 'アクションの中身') setSourceActions(markAction(markId));
      if (place === '質問') run(`UPDATE scenario_steps SET question_json = ? WHERE scenario_id = 'source'`, JSON.stringify(question(markAction(markId))));
      const before = snapshot();
      const refused = await duplicate('source');
      expect(refused.status).toBe(422);
      expect(refused.body.error).toContain(reason);
      expect(snapshot()).toBe(before);
    }
  });

  it('読めない条件・別の店のタグが付いた開始のきっかけは、落とさずに断る', async () => {
    insertScenario('source', 'acc-1', 1);
    run(`UPDATE scenarios SET audience_condition_json = '{broken' WHERE id = 'source'`);
    const before = snapshot();
    expect((await duplicate('source')).status).toBe(422);
    expect(snapshot()).toBe(before);
    setConditions('source', audience);
    run(`INSERT INTO tags (id, name, color, line_account_id, normalized_name) VALUES ('tag-shop2', '店2', '#00aa00', 'acc-2', '店2')`);
    run(`INSERT INTO scenario_triggers (id, scenario_id, kind, tag_id) VALUES ('bad-trigger', 'source', 'tag_added', 'tag-shop2')`);
    expect((await duplicate('source')).body.error).toContain('開始のきっかけ');
  });

  it('画面が複製元の ID を送っても、保管済みを足す根拠にはならない', async () => {
    insertScenario('source', 'acc-1', 1);
    setSourceActions(markAction('mark-old'));
    run(`INSERT INTO scenarios (id, name, trigger_type, line_account_id, is_active) VALUES ('plain', '普通の下書き', 'manual', 'acc-1', 0)`);
    const from = { copiedFromScenarioId: 'source', copiedFromStepId: 'source-step' };
    const step = { stepOrder: 1, delayMinutes: 0, messageType: 'text', messageContent: '1通目' };
    const before = snapshot();
    const refused = [
      await api('/api/scenarios/plain', 'PUT', { audienceCondition: audience, ...from }),
      await api('/api/scenarios/plain/steps', 'POST', { ...step, targetCondition: stepTarget, ...from }),
      await api('/api/scenarios/source/steps', 'POST', { ...step, stepOrder: 2, targetCondition: stepTarget, ...from }),
      await api('/api/scenarios/plain/steps', 'POST', { ...step, question: question(markAction('mark-old')), ...from }),
      await api('/api/scenarios/plain/actions', 'POST', { hook: 'scenario_completed', actionType: 'tag', config: { op: 'add', tagIds: ['tag-1'] }, condition: audience, ...from }),
      await api('/api/scenarios/plain/actions', 'POST', { hook: 'scenario_completed', ...markAction('mark-old'), ...from }),
    ];
    expect(refused.map((result) => result.status)).toEqual([422, 422, 422, 422, 422, 400]);
    expect(snapshot()).toBe(before);
  });

  it('同じ操作の鍵で送り直すと同じコピーを返し、2つ作らない。別の内容・消したコピーは断る', async () => {
    insertScenario('source', 'acc-1', 1);
    const key = newKey();
    const first = await duplicate('source', key);
    const count = () => get<{ n: number }>('SELECT COUNT(*) AS n FROM scenarios').n;
    expect(count()).toBe(2);
    // 返事が届かなかった間に元が編集されていても、作り終えたコピーを返す。
    run(`UPDATE scenarios SET content_revision = content_revision + 1 WHERE id = 'source'`);
    const again = await duplicate('source', key);
    expect([again.status, again.body.data.id, count()]).toEqual([200, first.body.data.id, 2]);
    expect((await duplicate('source', key, '別の名前')).status).toBe(409);
    expect((await duplicate('source', newKey())).status).toBe(201);
    run('DELETE FROM scenarios WHERE id = ?', first.body.data.id);
    expect((await duplicate('source', key)).status).toBe(410);
    expect(count()).toBe(2);
  });

  it('同じ鍵の2つの送信が重なっても、コピーは1つ', async () => {
    insertScenario('source', 'acc-1', 1);
    const key = newKey();
    const results = await Promise.all([duplicate('source', key), duplicate('source', key)]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 201]);
    expect(results[0].body.data.id).toBe(results[1].body.data.id);
    expect(get('SELECT COUNT(*) AS n FROM scenarios')).toEqual({ n: 2 });
  });

  it('書き込みの直前に同じ鍵の送信が先に終わっていたら、先のコピーを返して何も足さない', async () => {
    insertScenario('source', 'acc-1', 1);
    insertScenario('rival', 'acc-1', 0);
    const key = newKey();
    const hash = createHash('sha256').update(JSON.stringify(['scenario', 'acc-1', { id: 'source', name: 'コピー' }])).digest('hex');
    let settled = '';
    interruptWrite(() => {
      run(`INSERT INTO operation_request_receipts (action, actor_id, idempotency_key, request_hash, resource_id, created_at)
        VALUES ('duplicate', 'owner-1', ?, ?, 'rival', '2026-09-01')`, key, hash);
      settled = snapshot();
    });
    const result = await duplicate('source', key);
    expect([result.status, result.body.data.id]).toEqual([200, 'rival']);
    expect(snapshot()).toBe(settled);
  });

  it.each([
    ['テンプレート', 'template_id', 'template-2'],
    ['届いたときに付けるタグ', 'on_reach_tag_id', 'tag-2'],
  ])('通の%sが別の店のものなら、シナリオも通も理由を返して何も残さない', async (label, column, value) => {
    insertScenario('source', 'acc-1', 1);
    run(`INSERT INTO templates (id, name, message_type, message_content, line_account_id) VALUES ('template-2', '店2の文', 'text', '本文', 'acc-2')`);
    run(`INSERT INTO tags (id, name, color, line_account_id, normalized_name) VALUES ('tag-2', '店2', '#00aa00', 'acc-2', '店2')`);
    run(`UPDATE scenario_steps SET ${column} = ? WHERE id = 'source-step'`, value);
    const before = snapshot();
    for (const refused of [await duplicate('source'), await duplicateStep('source', 'source-step')]) {
      expect([refused.status, refused.body.error]).toEqual([422, expect.stringContaining(`${label}が見つかりません`)]);
    }
    expect(snapshot()).toBe(before);
  });

  it.each([undefined, '', 'not-a-uuid'])('操作の鍵が無い・形が違う（%s）なら作らない', async (key) => {
    insertScenario('source', 'acc-1', 1);
    const before = snapshot();
    const refused = await api('/api/scenarios/source/duplicate', 'POST', { name: 'コピー' }, key === undefined ? undefined : { 'Idempotency-Key': key });
    expect(refused.status).toBe(400);
    expect(snapshot()).toBe(before);
  });

  it.each(['', '   ', 'あ'.repeat(61)])('名前が空・長すぎるなら作らない', async (name) => {
    insertScenario('source', 'acc-1', 1);
    const before = snapshot();
    expect((await duplicate('source', newKey(), name)).status).toBe(400);
    expect(snapshot()).toBe(before);
  });
});

/** 読み取りの後、書き込みの直前に1回だけ割り込む。 */
const interruptWrite = (edit: () => void) => {
  beforeBatch = (statements) => {
    if (statements.length < 5) return;
    beforeBatch = null;
    edit();
  };
};
/** 書き込みの n 番目に、必ず失敗する文を差し込む。 */
const failAt = (index: number) => {
  beforeBatch = (statements) => {
    if (statements.length < 5) return;
    beforeBatch = null;
    return [...statements.slice(0, index), testDb.db.prepare('INSERT INTO scenarios (id) VALUES (NULL)'), ...statements.slice(index)];
  };
};

const changes: Array<[string, () => void]> = [
  ['元の編集', () => run(`UPDATE scenarios SET content_revision = content_revision + 1 WHERE id = 'source'`)],
  ['店の付け替え', () => run(`UPDATE scenarios SET line_account_id = 'acc-2' WHERE id = 'source'`)],
  ['元の削除', () => { run(`DELETE FROM scenario_steps WHERE scenario_id = 'source'`); run(`DELETE FROM scenarios WHERE id = 'source'`); }],
  ['スタッフの停止', () => run(`UPDATE staff_members SET is_active = 0 WHERE id = 'owner-1'`)],
  ['閲覧のみへの変更', () => run(`UPDATE staff_members SET access_level = 'read_only' WHERE id = 'owner-1'`)],
  ['役割の変更', () => run(`UPDATE staff_members SET role = 'staff' WHERE id = 'owner-1'`)],
  ['細かい権限の変更', () => run(`UPDATE staff_members SET permission_keys = '["/scenarios"]' WHERE id = 'owner-1'`)],
  ['権限のまとまりの変更', () => run(`UPDATE staff_members SET role_bundle = 'view_only' WHERE id = 'owner-1'`)],
  ['担当の店の変更', () => run(`UPDATE staff_members SET account_scope = 'accounts' WHERE id = 'owner-1'`)],
];

describe.each([
  ['シナリオの複製', () => duplicate('source')],
  ['この通の複製', () => duplicateStep('source', 'source-step')],
])('%s：全部できるか、何も残らないか', (_label, start) => {
  beforeEach(() => {
    insertScenario('source', 'acc-1', 1);
    run(`INSERT INTO scenario_steps (id, scenario_id, step_order, message_type, message_content) VALUES ('source-2', 'source', 2, 'text', '2通目')`);
  });

  it.each(changes)('読んだ後の%sで、何も書かずに 409 を返す', async (_name, edit) => {
    let edited = '';
    interruptWrite(() => { edit(); edited = snapshot(); });
    const refused = await start();
    expect(edited).not.toBe('');
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/[ぁ-ん]/);
    expect(snapshot()).toBe(edited);
  });

  it('途中のどの文が失敗しても、何も残らない', async () => {
    let size = 0;
    beforeBatch = (statements) => {
      if (statements.length < 5) return;
      size = statements.length;
      return [...statements, testDb.db.prepare('INSERT INTO scenarios (id) VALUES (NULL)')];
    };
    const before = snapshot();
    expect((await start()).status).toBeGreaterThanOrEqual(500);
    expect(size).toBeGreaterThan(4);
    expect(snapshot()).toBe(before);
    for (let index = 0; index < size; index += 1) {
      failAt(index);
      expect((await start()).status).toBeGreaterThanOrEqual(500);
      expect(beforeBatch).toBeNull();
      expect(snapshot()).toBe(before);
    }
    expect((await start()).status).toBe(201);
  });
});

describe('権限と店の境界', () => {
  const as = (id: string, columns: Record<string, unknown>) => {
    run(`UPDATE staff_members SET api_key = 'unused-key' WHERE id = 'owner-1'`);
    run(`INSERT INTO staff_members (id, name, role, api_key, is_active, invite_status, tenant_id, permission_keys, access_level, account_scope)
      VALUES (?, ?, 'staff', ?, 1, 'active', ?, ?, ?, ?)`, id, id, KEY, DEFAULT_TENANT_ID, JSON.stringify(columns.keys ?? []), columns.access ?? 'full', columns.scope ?? 'all');
  };
  const both = async () => [(await duplicate('source')).status, (await duplicateStep('source', 'source-step')).status];

  it('編集できない人・閲覧のみの人・担当外の店は断り、何も残さない', async () => {
    insertScenario('source', 'acc-1', 1);
    const before = snapshot();
    as('no-permission', {});
    expect(await both()).toEqual([403, 403]);
    run('DELETE FROM staff_members WHERE id = ?', 'no-permission');
    as('viewer', { access: 'read_only', keys: ['/scenarios', 'scenario.definition.edit'] });
    expect(await both()).toEqual([403, 403]);
    run('DELETE FROM staff_members WHERE id = ?', 'viewer');
    as('other-store', { scope: 'accounts', keys: ['/scenarios', 'scenario.definition.edit'] });
    run(`INSERT INTO staff_account_scopes (staff_id, line_account_id, created_at) VALUES ('other-store', 'acc-2', '2026-09-01')`);
    expect(await both()).toEqual([404, 404]);
    expect(snapshot()).toBe(before);
  });

  it('担当の店の編集できるスタッフは複製できる', async () => {
    insertScenario('source', 'acc-1', 1);
    as('editor', { scope: 'accounts', keys: ['/scenarios', 'scenario.definition.edit'] });
    run(`INSERT INTO staff_account_scopes (staff_id, line_account_id, created_at) VALUES ('editor', 'acc-1', '2026-09-01')`);
    expect(await both()).toEqual([201, 201]);
  });

  it.each([
    ['担当の店から外れた', `DELETE FROM staff_account_scopes WHERE staff_id = 'editor'`],
    ['担当の範囲が変わった', `UPDATE staff_members SET account_scope = 'all' WHERE id = 'editor'`],
  ])('読んだ後に%s人の複製は、何も書かずに 409 を返す', async (_label, sql) => {
    insertScenario('source', 'acc-1', 1);
    as('editor', { scope: 'accounts', keys: ['/scenarios', 'scenario.definition.edit'] });
    for (const start of [() => duplicate('source'), () => duplicateStep('source', 'source-step')]) {
      run(`UPDATE staff_members SET account_scope = 'accounts' WHERE id = 'editor'`);
      run(`INSERT OR IGNORE INTO staff_account_scopes (staff_id, line_account_id, created_at) VALUES ('editor', 'acc-1', '2026-09-01')`);
      const before = snapshot();
      interruptWrite(() => run(sql));
      expect((await start()).status).toBe(409);
      expect(beforeBatch).toBeNull();
      expect(snapshot()).toBe(before);
    }
  });
});

describe('この通の複製', () => {
  beforeEach(() => {
    insertScenario('source', 'acc-1', 1);
    for (const [order, next] of [[2, 3], [3, 1], [5, 9]]) {
      run('INSERT INTO scenario_steps (id, scenario_id, step_order, message_type, message_content, next_step_on_false) VALUES (?, ?, ?, ?, ?, ?)', `s${order}`, 'source', order, 'text', `${order}通目`, next);
    }
    run(`UPDATE scenario_steps SET next_step_on_false = 2, question_json = ? WHERE id = 'source-step'`, JSON.stringify(question(markAction('mark-old'))));
  });

  it('すぐ下に写し、後ろの番号と分岐先を一緒にずらす。保管済みは引き継ぐ', async () => {
    const revision = revisionOf('source');
    const copied = await duplicateStep('source', 'source-step');
    expect(copied.status).toBe(201);
    const id = copied.body.data.id as string;
    expect(copied.body.data).toMatchObject({ scenarioId: 'source', stepOrder: 2, messageContent: '1通目', targetCondition: stepTarget });
    expect(orders('source')).toEqual([
      { id: 'source-step', step_order: 1, next: 3 }, { id, step_order: 2, next: 3 },
      { id: 's2', step_order: 3, next: 4 }, { id: 's3', step_order: 4, next: 1 }, { id: 's5', step_order: 6, next: 9 },
    ]);
    expect(revisionOf('source')).toBe(revision + 1);
    expect(get(`SELECT is_active FROM scenarios WHERE id = 'source'`)).toEqual({ is_active: 1 });
  });

  it('画面が見ていた版が古い・版を送らないなら、並び順を変えずに断る', async () => {
    const stale = revisionOf('source');
    const reordered = await api('/api/scenarios/source/steps/reorder', 'POST', { orders: [{ stepId: 's2', stepOrder: 3 }, { stepId: 's3', stepOrder: 2 }] });
    expect(reordered.status).toBe(200);
    const before = snapshot();
    expect((await duplicateStep('source', 'source-step', newKey(), stale)).status).toBe(409);
    for (const bad of [null, 0, '1', 1.5]) expect((await duplicateStep('source', 'source-step', newKey(), bad)).status).toBe(400);
    expect(snapshot()).toBe(before);
  });

  it('返事だけ失われて送り直しても、同じ通を返して並び順を動かさない', async () => {
    const key = newKey();
    const first = await duplicateStep('source', 'source-step', key);
    const after = snapshot();
    const again = await duplicateStep('source', 'source-step', key);
    expect([again.status, again.body.data.id]).toEqual([200, first.body.data.id]);
    expect((await duplicateStep('source', 's2', key)).status).toBe(409);
    expect(snapshot()).toBe(after);
    run('DELETE FROM scenario_steps WHERE id = ?', first.body.data.id);
    expect((await duplicateStep('source', 'source-step', key)).status).toBe(410);
  });

  it('同じ鍵の2つの送信が重なっても、増える通は1つ', async () => {
    const key = newKey(), revision = revisionOf('source');
    const results = await Promise.all([1, 2].map(() => duplicateStep('source', 'source-step', key, revision)));
    expect(results.map((result) => result.status).sort()).toEqual([200, 201]);
    expect(orders('source')).toHaveLength(5);
  });

  it('別のシナリオの通は写せない', async () => {
    insertScenario('neighbor', 'acc-1', 1);
    const before = snapshot();
    expect((await duplicateStep('source', 'neighbor-step')).status).toBe(404);
    expect(snapshot()).toBe(before);
  });

  it.each([['mark-deleted', 'missing'], ['mark-shop2', 'cross_account']])('元の通に入っていても %s は理由を返し、番号もずらさない', async (markId, reason) => {
    setConditions('source', all(mark(markId)));
    const before = snapshot();
    expect((await duplicateStep('source', 'source-step')).body.reason).toBe(reason);
    expect(snapshot()).toBe(before);
  });
});

describe('大きいシナリオ', () => {
  it('通150・アクション150を1回で写し、束縛100・1文100KBを超えない', async () => {
    insertScenario('source', 'acc-1', 1);
    for (let n = 2; n <= 150; n += 1) {
      run('INSERT INTO scenario_steps (id, scenario_id, step_order, message_type, message_content) VALUES (?, ?, ?, ?, ?)', `big-${n}`, 'source', n, 'text', '本文'.repeat(1000));
      run(`INSERT INTO scenario_actions (id, scenario_id, hook, step_id, sort_order, action_type, config_json) VALUES (?, 'source', 'step_sent', ?, 0, 'tag', '{"op":"add","tagIds":["tag-1"]}')`, `big-a-${n}`, `big-${n}`);
    }
    const prepare = vi.spyOn(testDb.db, 'prepare');
    const copied = await duplicate('source');
    expect(copied.status).toBe(201);
    expect(get('SELECT COUNT(*) AS n FROM scenario_steps WHERE scenario_id = ?', copied.body.data.id)).toEqual({ n: 150 });
    expect(get('SELECT COUNT(*) AS n FROM scenario_actions WHERE scenario_id = ?', copied.body.data.id)).toEqual({ n: 150 });
    expect(Math.max(...prepare.mock.calls.map(([sql]) => sql.length))).toBeLessThan(100_000);
  });

  it('1回の問い合わせの上限に収まらない量は、書く前に理由を返して断る', async () => {
    insertScenario('source', 'acc-1', 1);
    for (let n = 0; n < 400; n += 1) {
      run(`INSERT INTO scenario_actions (id, scenario_id, hook, sort_order, action_type, config_json) VALUES (?, 'source', 'scenario_completed', ?, 'tag', ?)`, `many-${n}`, n, JSON.stringify({ op: 'add', tagIds: ['tag-1'], note: n }));
    }
    const before = snapshot();
    const refused = await duplicate('source');
    expect(refused.status).toBe(422);
    expect(refused.body.error).toContain('多すぎる');
    expect(snapshot()).toBe(before);
  });
});

const settings = (condition: unknown, account = 'acc-1') => ({
  name: '元のリマインダ', lineAccountId: account, triggerType: 'manual', deliveryMode: 'time', targetCondition: condition,
  stopConditions: {},
  steps: [{ stableStepId: 's-1', offsetMinutes: 0, offsetDays: 1, sendAtTime: '10:00', messageType: 'text', messageContent: 'ご案内', targetCondition: {}, action: {} }],
});

async function sourceReminder(condition: unknown = audience) {
  const created = await api('/api/reminders/drafts', 'POST', settings(all()));
  expect(created.status).toBe(201);
  const id = created.body.data.reminderId as string;
  run(`UPDATE reminder_versions SET settings_snapshot = json_set(settings_snapshot, '$.targetCondition', json(?)) WHERE reminder_id = ?`,
    JSON.stringify(condition), id);
  return id;
}
const duplicateReminder = (id: string, key: string = newKey(), name = 'リマインダのコピー') =>
  api(`/api/reminders/${id}/duplicate`, 'POST', { name }, { 'Idempotency-Key': key });

describe('リマインダの複製', () => {
  it('保管済みを引き継いだ下書きを作り、編集と公開ができる', async () => {
    const copied = await duplicateReminder(await sourceReminder());
    expect(copied.status).toBe(201);
    const id = copied.body.data.reminderId as string;
    expect(copied.body.data).toMatchObject({ status: 'draft', settings: { name: 'リマインダのコピー', targetCondition: audience, steps: [{ messageContent: 'ご案内' }] } });
    expect(get('SELECT name, is_active, current_published_version_id AS published FROM reminders WHERE id = ?', id)).toEqual({ name: 'リマインダのコピー', is_active: 0, published: null });

    expect((await api(`/api/reminders/${id}/draft`, 'PUT', settings(all(mark('mark-old'))))).status).toBe(200);
    const added = await api(`/api/reminders/${id}/draft`, 'PUT', settings(all(mark('mark-old'), mark('mark-other'))));
    expect(added.status).toBe(422);
    expect(added.body.error).toContain('保管済みの対応マーク');
    // テスト送信だけは済んだことにして、公開の口をそのまま通す。
    run(`UPDATE reminder_versions SET last_test_status = 'succeeded' WHERE reminder_id = ?`, id);
    expect((await api(`/api/reminders/${id}/publish`, 'POST')).body).toMatchObject({ success: true, data: { status: 'published' } });
  });

  it('新しく作る口へ複製元の ID を送っても、保管済みを足す根拠にはならない', async () => {
    const source = await sourceReminder(), before = snapshot();
    expect((await api('/api/reminders/drafts', 'POST', { ...settings(audience), copiedFromReminderId: source })).status).toBe(422);
    expect(snapshot()).toBe(before);
  });

  it.each([['mark-deleted', '見つかりません'], ['mark-shop2', '別のLINEアカウント']])('元に入っていても %s は理由を返して何も残さない', async (id, reason) => {
    const source = await sourceReminder(all(mark(id))), before = snapshot();
    const refused = await duplicateReminder(source);
    expect([refused.status, refused.body.error]).toEqual([422, expect.stringContaining(reason)]);
    expect(snapshot()).toBe(before);
  });

  it('読んだ後に別の店へ移ったら、何も書かずに断る', async () => {
    const source = await sourceReminder();
    let edited = '';
    beforeBatch = (statements) => {
      if (statements.length < 4) return;
      beforeBatch = null;
      run(`UPDATE reminders SET line_account_id = 'acc-2' WHERE id = ?`, source);
      edited = snapshot();
    };
    expect((await duplicateReminder(source)).status).toBe(409);
    expect(snapshot()).toBe(edited);
  });

  it('同じ鍵なら同じ下書きを返す。読んだ後に下書きが変わったら何も書かずに断る', async () => {
    const source = await sourceReminder(), key = newKey();
    const first = await duplicateReminder(source, key);
    const again = await duplicateReminder(source, key);
    expect([again.status, again.body.data.reminderId]).toEqual([200, first.body.data.reminderId]);
    let edited = '';
    beforeBatch = (statements) => {
      if (statements.length < 4) return;
      beforeBatch = null;
      run(`UPDATE reminder_versions SET updated_at = '2099-01-01' WHERE reminder_id = ?`, source);
      edited = snapshot();
    };
    expect((await duplicateReminder(source)).status).toBe(409);
    expect(snapshot()).toBe(edited);
  });
});

/** 検査した後、書き込みの直前に参照先が別の店へ移る・消える・変わることを、参照の種類ごとに並べる。 */
describe('参照先が書き込みの直前に変わったら、何も書かずに 409 を返す', () => {
  const toShop2 = (table: string, column = 'line_account_id') => `UPDATE ${table} SET ${column} = 'acc-2' WHERE id = 'ref'`;
  const conditions: Record<string, [string, unknown, string]> = {
    タグ: [`INSERT INTO tags (id, name, color, line_account_id, normalized_name) VALUES ('ref', 'r', '#00aa00', 'acc-1', 'r')`, { type: 'tag_not_exists', value: 'ref' }, toShop2('tags')],
    会員ランク: [`INSERT INTO member_rank_tiers (id, account_id, sort, name, threshold, tag_id) VALUES ('ref', 'acc-1', 1, 'r', 0, 'tag-1')`, { type: 'member_tier', value: 'ref' }, toShop2('member_rank_tiers', 'account_id')],
    対応マーク: ['', mark('mark-old'), `UPDATE support_mark_scopes SET line_account_id = 'acc-2' WHERE mark_id = 'mark-old'`],
    対応マークの削除: ['', mark('mark-old'), `DELETE FROM support_marks WHERE id = 'mark-old'`],
    友だち情報欄: ['', field('field-old'), `UPDATE friend_field_scopes SET line_account_id = 'acc-2' WHERE field_id = 'field-old'`],
    シナリオ: [`INSERT INTO scenarios (id, name, trigger_type, line_account_id, is_active) VALUES ('ref', 'r', 'manual', 'acc-1', 0)`, { type: 'scenario_subscribed', value: 'ref' }, toShop2('scenarios')],
    回答フォーム: ['', form('form-old'), `UPDATE form_accounts SET line_account_id = 'acc-2' WHERE form_id = 'form-old'`],
    配信: [`INSERT INTO broadcasts (id, title, message_type, message_content, line_account_id) VALUES ('ref', 'r', 'text', 'r', 'acc-1')`, { type: 'broadcast_link_clicked', value: { broadcastId: 'ref', clicked: true } }, toShop2('broadcasts')],
  };
  const actions: Record<string, [string, string, Record<string, unknown>, string]> = {
    タグ: [conditions.タグ[0], 'tag', { op: 'add', tagIds: ['ref'] }, toShop2('tags')],
    対応マーク: ['', 'support_mark', { markId: 'mark-old' }, conditions.対応マーク[2]],
    友だち情報欄: ['', 'friend_field', { fieldId: 'field-old', op: 'set', value: '済' }, conditions.友だち情報欄[2]],
    シナリオ: [conditions.シナリオ[0], 'scenario', { op: 'start', scenarioId: 'ref' }, toShop2('scenarios')],
    テンプレート: [`INSERT INTO templates (id, name, message_type, message_content, line_account_id, published_at, published_version) VALUES ('ref', 'r', 'text', 'r', 'acc-1', '2026-09-01', 1)`, 'send_template', { templateId: 'ref' }, toShop2('templates')],
    リマインダ: [`INSERT INTO reminders (id, name, line_account_id) VALUES ('ref', 'r', 'acc-1')`, 'reminder', { op: 'start', reminderId: 'ref' }, toShop2('reminders')],
    イベント: [`INSERT INTO events (id, line_account_id, name) VALUES ('ref', 'acc-1', 'r')`, 'event_booking', { op: 'cancel', eventId: 'ref' }, toShop2('events')],
    共通情報: [`INSERT INTO common_vars (id, name, var_key, line_account_id) VALUES ('ref', 'r', 'ref_key', 'acc-1')`, 'common_var', { varKey: 'ref_key', op: 'add', value: 1 }, toShop2('common_vars')],
  };
  const clear = () => {
    insertScenario('source', 'acc-1', 1);
    run(`UPDATE scenarios SET audience_condition_json = NULL WHERE id = 'source'`);
    run(`UPDATE scenario_steps SET target_condition_json = NULL WHERE scenario_id = 'source'`);
    run(`DELETE FROM scenario_actions WHERE scenario_id = 'source'`);
  };
  const refused = async (start: () => ReturnType<typeof duplicate>, move: string) => {
    let changed = '';
    beforeBatch = (statements) => {
      if (!statements.some((item) => (item as unknown as { sql: string }).sql.includes('INSERT INTO operation_request_receipts'))) return;
      beforeBatch = null;
      run(move);
      changed = snapshot();
    };
    const result = await start();
    expect([result.status, result.body.code]).toEqual([409, 'duplicate_source_changed']);
    expect(changed).not.toBe('');
    expect(snapshot()).toBe(changed);
  };
  const whole = () => duplicate('source'), one = () => duplicateStep('source', 'source-step');

  it.each(Object.keys(conditions))('条件の%s：全体・この通・リマインダ・リマインダの各通', async (kind) => {
    const [insert, rule, move] = conditions[kind];
    const places: Array<() => Promise<() => ReturnType<typeof duplicate>>> = [
      async () => { clear(); run(`UPDATE scenarios SET audience_condition_json = ? WHERE id = 'source'`, JSON.stringify(all(rule))); return whole; },
      async () => { clear(); run(`UPDATE scenario_steps SET target_condition_json = ? WHERE id = 'source-step'`, JSON.stringify(all(rule))); return one; },
      async () => { const id = await sourceReminder(all(rule)); return () => duplicateReminder(id); },
      async () => {
        const id = await sourceReminder(all());
        run(`UPDATE reminder_versions SET settings_snapshot = json_set(settings_snapshot, '$.steps[0].targetCondition', json(?)) WHERE reminder_id = ?`, JSON.stringify(all(rule)), id);
        return () => duplicateReminder(id);
      },
    ];
    for (const place of places) {
      resetDatabase();
      if (insert) run(insert);
      await refused(await place(), move);
    }
  });

  it.each(Object.keys(actions))('アクションの%s：シナリオのアクションと、質問の選択肢', async (kind) => {
    const [insert, actionType, config, move] = actions[kind];
    const setup = [
      () => { run(`INSERT INTO scenario_actions (id, scenario_id, hook, sort_order, action_type, config_json) VALUES ('a', 'source', 'scenario_completed', 0, ?, ?)`, actionType, JSON.stringify(config)); return whole; },
      () => { run(`UPDATE scenario_steps SET question_json = ? WHERE id = 'source-step'`, JSON.stringify({ text: '選んでください', tapMode: 'single', choices: [{ label: 'はい', behavior: 'action', actions: [{ actionType, config, onFailure: 'continue' }] }] })); return one; },
    ];
    for (const place of setup) {
      resetDatabase();
      clear();
      if (insert) run(insert);
      await refused(place(), move);
    }
  });

  it.each([
    ['きっかけのタグ', conditions.タグ[0], `UPDATE scenarios SET trigger_type = 'tag_added', trigger_tag_id = 'ref' WHERE id = 'source'`, toShop2('tags'), whole],
    ['開始のきっかけの一覧のタグ', conditions.タグ[0], `INSERT INTO scenario_triggers (id, scenario_id, kind, tag_id) VALUES ('t', 'source', 'tag_added', 'ref')`, toShop2('tags'), whole],
    ['終了後の移動先', conditions.シナリオ[0], `UPDATE scenarios SET on_complete_mode = 'move', on_complete_scenario_id = 'ref' WHERE id = 'source'`, toShop2('scenarios'), whole],
    ['フォルダ', `INSERT INTO folders (id, kind, name, account_id) VALUES ('ref', 'scenario', 'r', 'acc-1')`, `UPDATE scenarios SET folder_id = 'ref' WHERE id = 'source'`, toShop2('folders', 'account_id'), whole],
    ['分岐の条件のタグ', conditions.タグ[0], `UPDATE scenario_steps SET condition_type = 'tag_exists', condition_value = 'ref' WHERE id = 'source-step'`, toShop2('tags'), one],
    ['届いたときに付けるタグ', conditions.タグ[0], `UPDATE scenario_steps SET on_reach_tag_id = 'ref' WHERE id = 'source-step'`, toShop2('tags'), one],
    ['通のテンプレート', actions.テンプレート[0], `UPDATE scenario_steps SET template_id = 'ref' WHERE id = 'source-step'`, toShop2('templates'), one],
    ['吹き出しのテンプレート', actions.テンプレート[0], `UPDATE scenario_steps SET message_bubbles_json = '[{"content":{"templateId":"ref"}}]' WHERE id = 'source-step'`, toShop2('templates'), one],
  ] as const)('直に指す列の%s', async (_label, insert, point, move, start) => {
    clear();
    run(insert);
    run(point);
    await refused(start, move);
  });

  it.each([
    ['対象のタグ', conditions.タグ[0], { targetTagId: 'ref' }, toShop2('tags')],
    ['基準日の友だち情報欄', '', { triggerFieldId: 'field-old' }, conditions.友だち情報欄[2]],
    ['基準日のイベント', actions.イベント[0], { triggerEventId: 'ref' }, toShop2('events')],
    ['フォルダ', `INSERT INTO folders (id, kind, name, account_id) VALUES ('ref', 'reminder', 'r', 'acc-1')`, { folderId: 'ref' }, toShop2('folders', 'account_id')],
  ] as const)('リマインダが直に指す%s', async (_label, insert, point, move) => {
    if (insert) run(insert);
    const id = await sourceReminder(all());
    run(`UPDATE reminder_versions SET settings_snapshot = json_patch(settings_snapshot, ?) WHERE reminder_id = ?`, JSON.stringify(point), id);
    await refused(() => duplicateReminder(id), move);
  });

  it('リマインダの通のテンプレート', async () => {
    run(actions.テンプレート[0]);
    const id = await sourceReminder(all());
    run(`UPDATE reminder_versions SET settings_snapshot = json_set(settings_snapshot, '$.steps[0].templateId', 'ref') WHERE reminder_id = ?`, id);
    await refused(() => duplicateReminder(id), toShop2('templates'));
  });
});

describe('フォルダと全店共通のシナリオ', () => {
  it.each(['acc-2', null])('使えないフォルダ（%s）は未分類にして作り、フォルダには触らず、その旨を返す', async (account) => {
    // 種類の違うフォルダは、全店共通でも使えない。
    run(`INSERT INTO folders (id, kind, name, account_id) VALUES ('folder-x', ?, 'r', ?)`, account ? 'scenario' : 'form', account);
    run(`INSERT INTO folders (id, kind, name, account_id) VALUES ('folder-y', ?, 'r', ?)`, account ? 'reminder' : 'form', account);
    insertScenario('source', 'acc-1', 1);
    run(`UPDATE scenarios SET folder_id = 'folder-x' WHERE id = 'source'`);
    const reminder = await sourceReminder();
    run(`UPDATE reminder_versions SET settings_snapshot = json_set(settings_snapshot, '$.folderId', 'folder-y') WHERE reminder_id = ?`, reminder);
    const folders = () => JSON.stringify(list('SELECT * FROM folders ORDER BY id'));
    const before = folders();
    const key = newKey();
    const copied = await duplicate('source', key);
    expect([copied.status, copied.body.data.folderId, copied.body.data.folderCleared]).toEqual([201, null, true]);
    expect((await duplicate('source', key)).body.data.folderCleared).toBe(true);
    const copiedReminder = await duplicateReminder(reminder);
    expect([copiedReminder.status, copiedReminder.body.data.folderCleared, get('SELECT folder_id FROM reminders WHERE id = ?', copiedReminder.body.data.id)]).toEqual([201, true, { folder_id: null }]);
    expect(folders()).toBe(before);
  });

  it('全店共通のシナリオの保存は、実在する項目なら店・保管を問わず通し、存在しない項目だけ断る', async () => {
    run(`INSERT INTO scenarios (id, name, trigger_type, line_account_id, is_active) VALUES ('source', '共通', 'manual', NULL, 0)`);
    const save = async (rule: unknown) => (await api('/api/scenarios/source', 'PUT', { audienceCondition: all(rule) })).status;
    for (const rule of [tag, mark('mark-old'), mark('mark-shop2'), form('form-old'), field('field-old')]) expect(await save(rule)).toBe(200);
    for (const rule of [{ type: 'tag_not_exists', value: 'gone' }, mark('gone'), form('gone'), field('gone')]) {
      const before = snapshot();
      expect([await save(rule), snapshot() === before]).toEqual([422, true]);
    }
  });

  it('使えるフォルダはそのまま引き継ぎ、知らせを出さない', async () => {
    run(`INSERT INTO folders (id, kind, name, account_id) VALUES ('folder-1', 'scenario', 'r', 'acc-1')`);
    insertScenario('source', 'acc-1', 1);
    run(`UPDATE scenarios SET folder_id = 'folder-1' WHERE id = 'source'`);
    expect((await duplicate('source')).body.data).toMatchObject({ folderId: 'folder-1', folderCleared: false });
  });

  it('全店共通のシナリオも、実在する項目だけなら複製でき、消えた項目を指すアクションは断る', async () => {
    run(`INSERT INTO scenarios (id, name, trigger_type, line_account_id, is_active, audience_condition_json) VALUES ('source', '共通', 'manual', NULL, 0, ?)`, JSON.stringify(audience));
    const setAction = (actionType: string, config: unknown) => {
      run(`DELETE FROM scenario_actions WHERE scenario_id = 'source'`);
      run(`INSERT INTO scenario_actions (id, scenario_id, hook, sort_order, action_type, config_json) VALUES ('a', 'source', 'scenario_completed', 0, ?, ?)`, actionType, JSON.stringify(config));
    };
    setAction('support_mark', { markId: 'mark-old' });
    expect((await duplicate('source')).status).toBe(201);
    for (const [type, config] of [['support_mark', { markId: 'gone' }], ['friend_field', { fieldId: 'gone', op: 'set', value: '済' }], ['tag', { op: 'add', tagIds: ['tag-1', 'gone'] }]] as const) {
      setAction(type, config);
      const before = snapshot();
      expect([(await duplicate('source')).status, snapshot() === before]).toEqual([422, true]);
    }
  });
});

describe('権限を確かめた店', () => {
  it.each(['シナリオ', 'この通', 'リマインダ'])('%s：読み直す前に別の店へ移ったら、移った先の店で検査せずに 409 を返す', async (kind) => {
    insertScenario('source', 'acc-1', 1);
    const reminder = await sourceReminder();
    let edited = '';
    beforeQuery = { sql: RECEIPT_LOOKUP, edit: () => {
      run(`UPDATE scenarios SET line_account_id = 'acc-2' WHERE id = 'source'`);
      run(`UPDATE reminders SET line_account_id = 'acc-2' WHERE id = ?`, reminder);
      run(`UPDATE reminder_versions SET settings_snapshot = json_set(settings_snapshot, '$.lineAccountId', 'acc-2') WHERE reminder_id = ?`, reminder);
      edited = snapshot();
    } };
    const result = kind === 'シナリオ' ? await duplicate('source') : kind === 'この通' ? await duplicateStep('source', 'source-step') : await duplicateReminder(reminder);
    expect(edited).not.toBe('');
    expect([result.status, result.body.code, snapshot() === edited]).toEqual([409, 'duplicate_source_changed', true]);
  });

  it.each([
    // シナリオの見える範囲の確認は、元の読み取りと同じ問い合わせを先に1回使う。
    ['シナリオ', /^SELECT \* FROM scenarios WHERE id/, 1], ['この通', /^SELECT \* FROM scenarios WHERE id/, 1],
    ['リマインダ', /^SELECT line_account_id FROM reminders WHERE id/, 0],
  ])('%s：見える範囲を確かめた後に全店共通へ移ったら、別の統括の人には見つからないと返す', async (kind, sql, skip) => {
    run(`INSERT INTO tenants (id, name) VALUES ('tenant-2', '別の統括')`);
    insertScenario('source', 'acc-1', 1);
    const reminder = await sourceReminder(all());
    run(`UPDATE scenarios SET audience_condition_json = NULL WHERE id = 'source'`);
    run(`UPDATE scenario_steps SET target_condition_json = NULL WHERE scenario_id = 'source'`);
    run(`DELETE FROM scenario_actions WHERE scenario_id = 'source'`);
    run(`UPDATE line_accounts SET tenant_id = 'tenant-2' WHERE id = 'acc-1'`);
    run(`UPDATE staff_members SET tenant_id = 'tenant-2' WHERE id = 'owner-1'`);
    let edited = '';
    beforeQuery = { sql, skip, edit: () => {
      run(`UPDATE scenarios SET line_account_id = NULL WHERE id = 'source'`);
      run(`UPDATE reminders SET line_account_id = NULL WHERE id = ?`, reminder);
      run(`UPDATE reminder_versions SET settings_snapshot = json_set(settings_snapshot, '$.lineAccountId', NULL) WHERE reminder_id = ?`, reminder);
      edited = snapshot();
    } };
    const result = kind === 'シナリオ' ? await duplicate('source') : kind === 'この通' ? await duplicateStep('source', 'source-step') : await duplicateReminder(reminder);
    expect(edited).not.toBe('');
    expect([result.status, result.body.code, snapshot() === edited]).toEqual([404, 'duplicate_source_not_found', true]);
  });

  it.each(['シナリオ', 'この通', 'リマインダ'])('%s：書き込みの直前に店が別の統括へ移ったら 409', async (kind) => {
    run(`INSERT INTO tenants (id, name) VALUES ('tenant-2', '別の統括')`);
    insertScenario('source', 'acc-1', 1);
    const reminder = await sourceReminder();
    const before = snapshot();
    let moved = false;
    interruptWrite(() => {
      moved = true;
      run(`UPDATE line_accounts SET tenant_id = 'tenant-2' WHERE id = 'acc-1'`);
    });
    const result = kind === 'シナリオ' ? await duplicate('source') : kind === 'この通' ? await duplicateStep('source', 'source-step') : await duplicateReminder(reminder);
    expect([moved, result.status, snapshot() === before]).toEqual([true, 409, true]);
  });
});

describe('D1 の上限', () => {
  it('束縛100・1文100KB・1行2MBちょうどは通し、1つでも超えたら書く前に断る', () => {
    const refused = expect.objectContaining({ status: 422, code: 'duplicate_too_large' });
    const attempt = (sql: string, binds: unknown[]) => { try { boundStatement(testDb.db, sql, binds); return 'ok'; } catch (error) { return error; } };
    const many = (count: number) => attempt(`SELECT ${Array(count).fill('?').join(',')}`, Array(count).fill(1));
    expect([many(100), many(101)]).toEqual(['ok', refused]);
    // 文字数ではなく UTF-8 の大きさで数える。
    const long = (bytes: number) => attempt(`SELECT 1 --${'あ'.repeat(30_000)}${'a'.repeat(bytes - 90_011)}`, []);
    expect([long(100_000), long(100_001)]).toEqual(['ok', refused]);
    const row = (bytes: number) => attempt('SELECT ?', ['a'.repeat(bytes)]);
    expect([row(2_000_000), row(2_000_001)]).toEqual(['ok', refused]);
  });

  it('名前が長くなって設定が2MBを超えるリマインダは、理由を返して何も残さない', async () => {
    const source = await sourceReminder();
    run(`UPDATE reminder_versions SET settings_snapshot = json_set(settings_snapshot, '$.steps[0].action', json_object('note', ?)) WHERE reminder_id = ?`, 'a'.repeat(1_999_000), source);
    const size = get<{ n: number }>('SELECT length(CAST(settings_snapshot AS BLOB)) AS n FROM reminder_versions WHERE reminder_id = ?', source).n;
    run(`UPDATE reminder_versions SET settings_snapshot = json_set(settings_snapshot, '$.steps[0].action', json_object('note', ?)) WHERE reminder_id = ?`, 'a'.repeat(1_999_000 + 1_999_990 - size), source);
    const before = snapshot();
    const refused = await duplicateReminder(source, newKey(), 'あ'.repeat(50));
    expect([refused.status, refused.body.code, snapshot() === before]).toEqual([422, 'duplicate_too_large', true]);
  });
});

describe('独立レビュー', () => {
  beforeEach(()=>testDb.raw.pragma('foreign_keys = ON'));
  const clearRefs = () => {
    run(`UPDATE scenarios SET audience_condition_json=NULL WHERE id='source'`);
    run(`UPDATE scenario_steps SET target_condition_json=NULL WHERE scenario_id='source'`);
    run(`DELETE FROM scenario_actions WHERE scenario_id='source'`);
  };
  const scoped = () => {
    run(`UPDATE staff_members SET api_key='unused-key' WHERE id='owner-1'`);
    run(`INSERT INTO staff_members (id,name,role,api_key,is_active,invite_status,tenant_id,permission_keys,access_level,account_scope)
      VALUES ('editor','editor','staff',?,1,'active',?,'["/scenarios","scenario.definition.edit"]','full','accounts')`, KEY, DEFAULT_TENANT_ID);
    run(`INSERT INTO staff_account_scopes (staff_id,line_account_id,created_at) VALUES ('editor','acc-1','2026-09-01')`);
  };
  const sqlOf = (stmt: D1PreparedStatement) => (stmt as unknown as {sql:string}).sql;
  it.each(['whole','step','reminder'])('書き込み直前の版変更は409で処理を終え、コピーと控えを残さない (%s)',async kind=>{
    let source='source';
    if(kind==='reminder') source=await sourceReminder(); else insertScenario('source','acc-1',1);
    let changed='';
    beforeBatch=statements=>{
      if(!statements.some(s=>/INSERT INTO operation_request_receipts/.test(sqlOf(s)))) return;
      beforeBatch=null;
      if(kind==='reminder') run(`UPDATE reminder_versions SET updated_at='2099-01-01' WHERE reminder_id=?`,source);
      else run(`UPDATE scenarios SET content_revision=content_revision+1 WHERE id='source'`);
      changed=snapshot();
    };
    const result=kind==='whole'?await duplicate(source):kind==='step'?await duplicateStep(source,'source-step'):await duplicateReminder(source);
    expect(changed).not.toBe('');
    expect([result.status,snapshot()===changed]).toEqual([409,true]);
  });
  it('書込直前に編集権限を外されたスタッフは複製できない',async()=>{
    insertScenario('source','acc-1',1);scoped();const before=snapshot();
    beforeBatch=statements=>{
      if(!statements.some(s=>/INSERT INTO operation_request_receipts/.test(sqlOf(s)))) return;
      beforeBatch=null;
      run(`UPDATE staff_members SET permission_keys='[]' WHERE id='editor'`);
    };
    expect([(await duplicate('source')).status,snapshot()===before]).toEqual([409,true]);
  });
  it('別の条件を送っても元の保管済み条件だけをコピーし、編集でも新しい保管済みは断る',async()=>{
    insertScenario('source','acc-1',1);
    const result=await api('/api/scenarios/source/duplicate','POST',{name:'写し',audienceCondition:all(mark('mark-other'))},{'Idempotency-Key':newKey()});
    expect(result.status).toBe(201);const id=result.body.data.id as string;
    expect(result.body.data.audienceCondition).toEqual(audience);
    const before=snapshot();
    expect([(await api(`/api/scenarios/${id}`,'PUT',{audienceCondition:all(mark('mark-other')),copiedFromScenarioId:'source'})).status,snapshot()===before]).toEqual([422,true]);
  });
  it('返事を受け取れなかった時の同じ鍵の再送は既存の1つを返し、名前が違えば409',async()=>{
    insertScenario('source','acc-1',1);const key=newKey();
    const first=await duplicate('source',key);expect(first.status).toBe(201);
    const before=snapshot();
    const retry=await duplicate('source',key);expect([retry.status,retry.body.data.id]).toEqual([200,first.body.data.id]);
    expect((await duplicate('source',key,'別名')).status).toBe(409);
    expect(snapshot()).toBe(before);
  });
  it.each(['whole','step'])('権限確認後、元の読み取り前に別店へ移された場合は409、書き込みなし (%s)', async kind => {
    insertScenario('source','acc-1',1);
    clearRefs(); scoped();
    let edited='';
    beforeBatch = statements => {
      if (!statements.every(s => /^SELECT/.test(sqlOf(s))) || !statements.some(s => /SELECT \* FROM scenarios WHERE id/.test(sqlOf(s)))) return;
      beforeBatch=null;
      run(`UPDATE scenarios SET line_account_id='acc-2' WHERE id='source'`);
      edited=snapshot();
    };
    const result = kind==='whole' ? await duplicate('source') : await duplicateStep('source','source-step');
    expect(edited).not.toBe('');
    expect([result.status,snapshot()===edited]).toEqual([409,true]);
  });
  it.each(['whole','step','reminder'])('検査後、JSON内の参照から店舗所属が外れたら409、書き込みなし (%s)', async kind => {
    let reminderId='';
    if(kind==='reminder') reminderId=await sourceReminder(all(mark('mark-old')));
    else {insertScenario('source','acc-1',1); run(`UPDATE scenario_steps SET target_condition_json=? WHERE scenario_id='source'`,JSON.stringify(all(mark('mark-old'))));}
    const before=snapshot();
    beforeBatch = statements => {
      if(!statements.some(s=>/INSERT INTO operation_request_receipts/.test(sqlOf(s)))) return;
      beforeBatch=null;
      run(`UPDATE support_mark_scopes SET line_account_id='acc-2' WHERE mark_id='mark-old'`);
    };
    const result=kind==='whole'?await duplicate('source'):kind==='step'?await duplicateStep('source','source-step'):await duplicateReminder(reminderId);
    expect(beforeBatch).toBeNull();
    expect([result.status,snapshot()===before]).toEqual([409,true]);
  });
  it.each(['trigger','completion'])('元の直指定に別店の参照があれば断る (%s)',async kind=>{
    insertScenario('source','acc-1',1);
    if(kind==='trigger') {
      run(`INSERT INTO tags (id,name,color,line_account_id,normalized_name) VALUES ('foreign-tag','店2','#abcdef','acc-2','店2')`);
      run(`UPDATE scenarios SET trigger_type='tag_added', trigger_tag_id='foreign-tag' WHERE id='source'`);
    } else {
      insertScenario('foreign-scenario','acc-2',0);
      run(`UPDATE scenarios SET on_complete_mode='move',on_complete_scenario_id='foreign-scenario' WHERE id='source'`);
    }
    const before=snapshot();
    expect([(await duplicate('source')).status,snapshot()===before]).toEqual([422,true]);
  });
  it('共通シナリオでも存在しない対応マークを写さない',async()=>{
    run(`INSERT INTO scenarios(id,name,trigger_type,line_account_id,is_active,audience_condition_json) VALUES('source','共通','manual',NULL,0,?)`,JSON.stringify(all(mark('deleted-mark'))));
    const before=snapshot();
    expect([(await duplicate('source')).status,snapshot()===before]).toEqual([422,true]);
  });
  it('リマインダの通の条件で別店を参照している元は複製しない',async()=>{
    const source=await sourceReminder();
    run(`UPDATE reminder_versions SET settings_snapshot=json_set(settings_snapshot,'$.steps[0].targetCondition',json(?)) WHERE reminder_id=?`,JSON.stringify(all(mark('mark-shop2'))),source);
    const before=snapshot();
    expect([(await duplicateReminder(source)).status,snapshot()===before]).toEqual([422,true]);
  });
  it('複製後のリマインダの各通に他の保管済み項目を足せない',async()=>{
    const source=await sourceReminder();
    const first=await duplicateReminder(source);
    expect(first.status).toBe(201);
    const id=first.body.data.reminderId as string;
    const changed=settings(audience);
    changed.steps[0].targetCondition=all(mark('mark-other'));
    const before=snapshot();
    const result=await api(`/api/reminders/${id}/draft`,'PUT',changed);
    expect([result.status,snapshot()===before]).toEqual([422,true]);
  });
  it('リマインダの書き込み途中で失敗すれば控えも含めて一切残らない',async()=>{
    const id=await sourceReminder();
    const before=snapshot();
    let injected=false;
    beforeBatch=statements=>{
      if(!statements.some(s=>/INSERT INTO operation_request_receipts/.test(sqlOf(s)))) return;
      beforeBatch=null;injected=true;
      return [...statements.slice(0,-1),testDb.db.prepare('INSERT INTO scenarios(id) VALUES(NULL)'),statements.at(-1)!];
    };
    expect((await duplicateReminder(id)).status).toBeGreaterThanOrEqual(500);
    expect(injected).toBe(true);expect(snapshot()).toBe(before);
  });
  it('配信中の購読・公開版を保ち、元の分岐先とコピーの吹き出しは正しい',async()=>{
    const { publishScenarioVersion, getStepsForDelivery }=await import('@line-crm/db');
    const { insertFriend }=await import('../test-utils/d1-sqlite.js');
    insertScenario('source','acc-1',1); clearRefs();
    run(`INSERT INTO scenario_steps(id,scenario_id,step_order,message_type,message_content) VALUES('source-next','source',2,'text','次の通')`);
    const bubbles=JSON.stringify([{messageType:'text',messageContent:'一'},{messageType:'text',messageContent:'二'}]);
    run(`UPDATE scenario_steps SET next_step_on_false=2,message_bubbles_json=? WHERE id='source-step'`,bubbles);
    await publishScenarioVersion(testDb.db,'source',{staffId:null,idempotencyKey:newKey()});
    const pinned=get<{id:string}>('SELECT current_published_version_id AS id FROM scenarios WHERE id=?','source').id;
    insertFriend(testDb.raw,'someone',{line_account_id:'acc-1'});
    run(`INSERT INTO friend_scenarios(id,friend_id,scenario_id,current_step_order,status,started_at,published_version_id) VALUES('enrollment','someone','source',1,'active','2026-01-01',?)`,pinned);
    const old=await getStepsForDelivery(testDb.db,'source',pinned);
    const before=JSON.stringify(list('SELECT * FROM friend_scenarios'));
    const full=await duplicate('source'); expect(full.status).toBe(201);
    const newId=full.body.data.id as string;
    expect(get('SELECT is_active,current_published_version_id FROM scenarios WHERE id=?',newId)).toEqual({is_active:0,current_published_version_id:null});
    const newRows=list<{id:string;step_order:number;next_step_on_false:number;message_bubbles_json:string}>('SELECT * FROM scenario_steps WHERE scenario_id=? ORDER BY step_order',newId);
    expect(newRows[0]).toMatchObject({next_step_on_false:2,message_bubbles_json:bubbles});
    expect(newRows[1].step_order).toBe(2);expect(newRows[1].id).not.toBe('source-next');
    const stepCopy=await duplicateStep('source','source-step');
    expect(stepCopy.status).toBe(201);
    expect(orders('source')).toEqual([{id:'source-step',step_order:1,next:3},{id:stepCopy.body.data.id,step_order:2,next:3},{id:'source-next',step_order:3,next:null}]);
    expect(JSON.stringify(list('SELECT * FROM friend_scenarios'))).toBe(before);
    expect(await getStepsForDelivery(testDb.db,'source',pinned)).toEqual(old);
  });
  it('同じ操作鍵を別店舗の別の元に使い回すと409で断る',async()=>{
    insertScenario('source','acc-1',1);clearRefs();
    run(`INSERT INTO scenarios(id,name,trigger_type,line_account_id,is_active) VALUES('other','別店舗','manual','acc-2',0)`);
    const key=newKey();expect((await duplicate('source',key)).status).toBe(201);
    const before=snapshot();
    expect([(await duplicate('other',key)).status,snapshot()===before]).toEqual([409,true]);
  });
  it('同じ鍵で返事を失ったあと元の店舗が変わっても2つ作らない',async()=>{
    insertScenario('source','acc-1',1);clearRefs();
    const key=newKey();const first=await duplicate('source',key);expect(first.status).toBe(201);
    run(`UPDATE scenarios SET line_account_id='acc-2',content_revision=content_revision+1 WHERE id='source'`);
    const before=snapshot();const second=await duplicate('source',key);
    expect(snapshot()===before).toBe(true);
    expect([200,409]).toContain(second.status);
  });
  it('2MBに近い元の行は長い新しい名前への複製を安全に断る',async()=>{
    insertScenario('source','acc-1',1);clearRefs();
    // DBの各列のUTF-8サイズ合計は元の行で2MB未満。名前とUUIDの増加で2MBを越す。
    run(`UPDATE scenarios SET description=? WHERE id='source'`,'a'.repeat(1_999_800));
    const row=get<Record<string,unknown>>('SELECT * FROM scenarios WHERE id=?','source');
    const bytes=(object:Record<string,unknown>)=>Object.values(object).reduce<number>((n,v)=>n+(typeof v==='string'?Buffer.byteLength(v):v===null?0:8),0);
    const name='あ'.repeat(60);
    expect(bytes(row)).toBeLessThan(2_000_000);
    expect(bytes({...row,id:crypto.randomUUID(),name})).toBeGreaterThan(2_000_000);
    const before=snapshot();
    expect([(await duplicate('source',newKey(),name)).status,snapshot()===before]).toEqual([422,true]);
  });
});
