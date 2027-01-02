/*
 * 友だち追加URLで選んだ「最初のメッセージ」が、保存でき、そのとおり届くこと。
 * 本番の D1 と同じく外部キーを効かせ、保存の口から友だち追加の合図まで通す。外部LINEへは送らない。
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import { createTestD1, insertFriend, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import type { Env } from '../worker-env.js';

const line = vi.hoisted(() => ({
  secret: 'secret-a', getProfile: vi.fn(), replyMessage: vi.fn(), replyMessageWithRequestId: vi.fn(), pushMessage: vi.fn(),
}));
vi.mock('@line-crm/line-sdk', async () => ({
  ...(await vi.importActual<typeof import('@line-crm/line-sdk')>('@line-crm/line-sdk')),
  verifySignature: vi.fn(async (secret: string) => secret === line.secret),
  LineClient: vi.fn().mockImplementation(function () { return line; }),
}));

import { webhook } from './webhook.js';
import { entryRoutes } from './entry-routes.js';
import { messageTemplates } from './message-templates.js';
import { templates } from './templates.js';

let t: SqliteD1;
let staff: Record<string, unknown>;
const OWNER = { id: 'owner-1', role: 'owner', tenantId: DEFAULT_TENANT_ID, isActive: true };

function addAccount(id: string, tenant: string): void {
  t.raw.prepare('INSERT OR IGNORE INTO tenants (id, name) VALUES (?, ?)').run(tenant, tenant);
  t.raw.prepare(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id)
    VALUES (?, ?, ?, ?, ?, 1, ?)`).run(id, `channel-${id}`, `店 ${id}`, `token-${id}`, `secret-${id}`, tenant);
}

function addTemplate(id: string, input: { type?: string; content?: string; account?: string; version?: number; bubbles?: unknown; question?: unknown } = {}): void {
  t.raw.prepare(`INSERT INTO templates (id, name, message_type, message_content, line_account_id, published_version, published_at, message_bubbles_json, question_json)
    VALUES (?, ?, ?, ?, ?, ?, '2026-12-01', ?, ?)`).run(id, `名前 ${id}`, input.type ?? 'text', input.content ?? 'ようこそ', input.account ?? 'a',
    input.version ?? 1, input.bubbles ? JSON.stringify(input.bubbles) : null, input.question ? JSON.stringify(input.question) : null);
}

beforeEach(() => {
  t = createTestD1();
  t.raw.pragma('foreign_keys = ON');
  staff = OWNER;
  addAccount('a', DEFAULT_TENANT_ID);
  addAccount('b', DEFAULT_TENANT_ID);
  addAccount('z', 'tenant_other');
  insertFriend(t.raw, 'friend-1', { line_user_id: 'U-1', line_account_id: 'a' });
  line.getProfile.mockReset().mockResolvedValue({ displayName: '花子' });
  for (const send of [line.replyMessage, line.replyMessageWithRequestId, line.pushMessage]) send.mockReset().mockResolvedValue(undefined);
});
afterEach(() => t.raw.close());

async function call(method: string, path: string, body?: unknown) {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => { c.set('staff', staff as never); await next(); });
  for (const part of [entryRoutes, messageTemplates, templates]) app.route('/', part);
  const response = await app.request(path, {
    method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, { DB: t.db } as never);
  return { status: response.status, body: await response.json() as { success: boolean; error?: string; code?: string; fields?: Record<string, string>; data: never } };
}
const create = (introTemplateId: string | null, more: Record<string, unknown> = {}) => call('POST', '/api/entry-routes', {
  name: '店頭', refCode: 'shop', lineAccountId: 'a', runAccountFriendAddScenarios: false, introTemplateId, ...more,
});
type Route = { id: string; introTemplateId: string | null; introTemplateName: string | null };
const routeOf = (result: { body: { data: never } }) => result.body.data as Route;

async function follow(eventId = 'event-1', timestamp = Date.now()): Promise<void> {
  t.raw.prepare("UPDATE friends SET ref_code = 'shop'").run();
  const app = new Hono();
  app.route('/', webhook);
  const waitUntil = vi.fn();
  const response = await app.request('/webhook', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Line-Signature': 'x'.repeat(44) },
    body: JSON.stringify({ destination: 'bot', events: [{
      type: 'follow', webhookEventId: eventId, timestamp, replyToken: 'reply-1',
      source: { type: 'user', userId: 'U-1' }, follow: { isUnblocked: false },
    }] }),
  }, { DB: t.db, LINE_CHANNEL_SECRET: 'secret-a', LINE_CHANNEL_ACCESS_TOKEN: 'token-a', WORKER_URL: 'https://worker.example' },
  { waitUntil, passThroughOnException: vi.fn(), props: {} } as unknown as ExecutionContext);
  expect(response.status).toBe(200);
  await Promise.all(waitUntil.mock.calls.map(([work]) => work));
}
const pushed = () => line.pushMessage.mock.calls.map((args) => args[1] as Array<Record<string, unknown>>);
const ledger = () => t.raw.prepare('SELECT routing_status AS status, error_code AS reason, delivery_count AS sent FROM friend_add_events').all();
const history = () => t.raw.prepare(`SELECT message_type AS type, content, source, line_account_id AS account, template_id_at_send AS template
  FROM messages_log WHERE direction = 'outgoing' ORDER BY rowid`).all();
const notices = () => t.raw.prepare("SELECT body, line_account_id AS account FROM notifications WHERE event_type = 'entry_first_message_unavailable'").all();

test('選んで保存したテンプレートが友だち追加で1通届き、受信箱と結果の台帳に残る', async () => {
  addTemplate('tpl', { content: '{{name}}さん、ようこそ' });
  const saved = await create('tpl');
  expect(saved.status).toBe(201);
  expect(routeOf(saved)).toMatchObject({ introTemplateId: 'tpl', introTemplateName: '名前 tpl' });
  await follow();
  expect(pushed()).toEqual([[{ type: 'text', text: '花子さん、ようこそ' }]]);
  expect(history()).toEqual([{ type: 'text', content: '花子さん、ようこそ', source: 'friend_add', account: 'a', template: 'tpl' }]);
  expect(ledger()).toEqual([{ status: 'completed', reason: null, sent: 1 }]);
  expect(notices()).toEqual([]);
});

test('あとから詳細で選んでも届く。文を直して公開したら、新しい文が届く', async () => {
  addTemplate('tpl');
  const { id } = routeOf(await create(null));
  const changed = await call('PATCH', `/api/entry-routes/${id}`, { introTemplateId: 'tpl' });
  expect([changed.status, routeOf(changed).introTemplateId]).toEqual([200, 'tpl']);
  t.raw.prepare("UPDATE templates SET message_content = '直した文', published_version = 2, draft_message_type = 'text', draft_message_content = '書きかけ' WHERE id = 'tpl'").run();
  await follow();
  expect(pushed()).toEqual([[{ type: 'text', text: '直した文' }]]);
});

test('同じ合図がもう一度来ても、別の合図が重なっても2通目を送らない', async () => {
  addTemplate('tpl');
  await create('tpl');
  const at = Date.now();
  await Promise.all([follow('event-1', at), follow('event-2', at)]);
  await follow('event-1', at);
  expect(pushed()).toHaveLength(1);
});

const bubble = (text: string) => ({ type: 'bubble', body: { type: 'box', layout: 'vertical', contents: [{ type: 'text', text }] } });
const columns = [{ text: '本日のおすすめ', actions: [{ type: 'postback', label: '見る', data: 'ctpl=tpl&c=0&a=0' }] }];
const image = { originalContentUrl: 'https://img.example/a.png', previewImageUrl: 'https://img.example/b.png' };
const imagemap = { baseUrl: 'https://img.example/map', altText: '地図', baseSize: { width: 1040, height: 1040 },
  actions: [{ type: 'uri', linkUri: 'https://shop.example/', area: { x: 0, y: 0, width: 1040, height: 1040 } }] };
describe('形ごと', () => {
  test.each<[string, Parameters<typeof addTemplate>[1], unknown]>([
    ['カード', { type: 'flex', content: JSON.stringify(bubble('{{name}}さん')) }, [{ type: 'flex', altText: '花子さん', contents: bubble('花子さん') }]],
    ['画像', { type: 'image', content: JSON.stringify(image) }, [{ type: 'image', ...image }]],
    ['カルーセル', { type: 'carousel', content: JSON.stringify(columns) }, [{ type: 'template', altText: '本日のおすすめ', template: { type: 'carousel', columns } }]],
    ['リッチメッセージ', { type: 'imagemap', content: JSON.stringify(imagemap) }, [{ type: 'imagemap', ...imagemap }]],
    ['2通組', { bubbles: [{ id: '1', type: 'text', content: { text: '1通目 {{name}}さん' } }, { id: '2', type: 'image', content: image }] },
      [{ type: 'text', text: '1通目 花子さん' }, { type: 'image', ...image }]],
  ])('%s', async (_name, input, expected) => {
    addTemplate('tpl', input);
    expect((await create('tpl')).status).toBe(201);
    await follow();
    expect(pushed()).toEqual([expected]);
    expect(history()).toHaveLength((expected as unknown[]).length);
    expect(ledger()).toEqual([{ status: 'completed', reason: null, sent: 1 }]);
  });

  test('押したときに付けるタグは、LINEが受け取れる形に直して届ける', async () => {
    t.raw.prepare("INSERT INTO tags (id, name, line_account_id) VALUES ('tag-1', '来店', 'a')").run();
    const card = bubble('クーポン') as Record<string, unknown>;
    card.footer = { type: 'box', layout: 'vertical', contents: [{ type: 'button', action: { type: 'uri', label: '開く', uri: 'https://shop.example/', tapExtras: { tagIds: ['tag-1'] } } }] };
    addTemplate('tpl', { type: 'flex', content: JSON.stringify(card) });
    await create('tpl');
    await follow();
    const sent = JSON.stringify(pushed());
    expect(sent).not.toContain('tapExtras');
    expect(sent).toContain('https://worker.example/t/');
  });
});

describe('選べない物は保存しない', () => {
  test.each<[string, () => void]>([
    ['同じ会社の別の店', () => addTemplate('tpl', { account: 'b' })],
    ['別の会社の店', () => addTemplate('tpl', { account: 'z' })],
    ['消した物', () => { addTemplate('tpl'); t.raw.exec("UPDATE templates SET deleted_at = '2026-12-02'"); }],
    ['まだ公開していない物', () => addTemplate('tpl', { version: 0 })],
    ['質問', () => addTemplate('tpl', { question: { text: '好きな色は？', choices: [{ label: '赤' }] } })],
    ['どこにも無い物', () => undefined],
  ])('%s', async (_name, arrange) => {
    arrange();
    const rejected = await create('tpl');
    expect([rejected.status, Object.keys(rejected.body.fields ?? {})]).toEqual([400, ['introTemplateId']]);
    const { id } = routeOf(await create(null));
    expect((await call('PATCH', `/api/entry-routes/${id}`, { introTemplateId: 'tpl' })).status).toBe(400);
    expect(t.raw.prepare('SELECT intro_template_id AS id FROM entry_routes').all()).toEqual([{ id: null }]);
  });
});

describe('保存したあとで使えなくなった物は、別の文に替えずに止めて知らせる', () => {
  test.each<[string, string]>([
    ['消された', "UPDATE templates SET deleted_at = '2026-12-02'"],
    ['ほかの店の物になった', "UPDATE templates SET line_account_id = 'b'"],
    ['公開版が無い', 'UPDATE templates SET published_version = 0'],
    ['質問に変わった', `UPDATE templates SET question_json = '{"text":"好きな色は？","choices":[{"label":"赤"}]}'`],
    ['解けない差し込み', "UPDATE templates SET message_content = '{{var.hours}}に開きます'"],
  ])('%s', async (_name, sql) => {
    addTemplate('tpl');
    const { id } = routeOf(await create('tpl'));
    t.raw.exec(sql);
    await follow();
    expect(pushed()).toEqual([]);
    expect(history()).toEqual([]);
    expect(ledger()).toEqual([{ status: 'partial_failed', reason: 'send_failed', sent: 0 }]);
    expect(notices()).toEqual([{ body: expect.stringContaining('最初のメッセージ'), account: 'a' }]);
    // 選んだ値は消さず、ほかの項目だけの保存も止めない。
    const renamed = await call('PATCH', `/api/entry-routes/${id}`, { name: '新しい名前', introTemplateId: 'tpl' });
    expect([renamed.status, routeOf(renamed).introTemplateId]).toEqual([200, 'tpl']);
  });
});

test('LINEが断った時は「送れなかった」、届いたか分からない時は「分からない」と残し、履歴へ送れたと書かない', async () => {
  addTemplate('tpl');
  await create('tpl');
  line.pushMessage.mockRejectedValue(new Error('network timeout'));
  await follow();
  expect(ledger()).toEqual([{ status: 'partial_failed', reason: 'delivery_unknown', sent: 0 }]);
  expect(history()).toEqual([]);
});

describe('前からある共通の文', () => {
  const legacy = () => t.raw.prepare("INSERT INTO message_templates (id, name, message_type, message_content) VALUES ('old', '前の案内', 'text', '前からの文')").run();
  test('選ばれていた物は、今までどおり同じ文が届き、名前も出る', async () => {
    legacy();
    const saved = await create('old');
    expect(routeOf(saved)).toMatchObject({ introTemplateId: 'old', introTemplateName: '前の案内' });
    await follow();
    expect(pushed()).toEqual([[{ type: 'text', text: '前からの文' }]]);
  });
  test('ほかの会社の人は選べない', async () => {
    legacy();
    staff = { ...OWNER, id: 'owner-z', tenantId: 'tenant_other' };
    expect((await create('old', { lineAccountId: 'z' })).status).toBe(400);
  });
  test('テンプレートを選んでも共通の文の一覧は増えず、その id から中身を書き換えられない', async () => {
    legacy();
    addTemplate('tpl');
    await create('tpl');
    expect((await call('GET', '/api/message-templates')).body.data).toEqual([expect.objectContaining({ id: 'old' })]);
    expect((await call('PUT', '/api/message-templates/tpl', { messageContent: '別の文' })).status).toBe(404);
    expect((await call('DELETE', '/api/message-templates/tpl')).status).toBe(404);
    expect((await call('PUT', '/api/message-templates/old', { messageContent: '' })).status).toBe(400);
    await follow();
    expect(pushed()).toEqual([[{ type: 'text', text: 'ようこそ' }]]);
  });
});

test('友だち追加URLで使っているテンプレートは消せず、使用先に出る', async () => {
  addTemplate('tpl');
  const { id } = routeOf(await create('tpl'));
  const usage = (await call('GET', '/api/templates/tpl/usages')).body.data as { entryRoutes: unknown };
  expect(usage.entryRoutes).toEqual([{ id, name: '店頭' }]);
  expect((await call('GET', '/api/templates?account_id=a')).body.data).toEqual([expect.objectContaining({ id: 'tpl', usageCount: 1 })]);
  expect((await call('DELETE', '/api/templates/tpl')).status).toBe(409);
  const revision = (t.raw.prepare('SELECT confirmation_revision AS n FROM templates').get() as { n: number }).n;
  expect((await call('POST', '/api/templates/bulk-delete', { templates: [{ id: 'tpl', expectedRevision: revision }] })).status).toBe(409);
  await call('PATCH', `/api/entry-routes/${id}`, { introTemplateId: null });
  expect((await call('DELETE', '/api/templates/tpl')).status).toBe(200);
});
