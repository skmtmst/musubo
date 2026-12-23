import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { getTemplateById } from '@line-crm/db';
import type { Env } from '../worker-env.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';

/** 版と確認キーを同じ原子操作で保存し、途中障害でも版だけを進めない。同時公開は1件だけ通し、同じキーの再試行は版を増やさず同じ成功を返す。 */

const accountAccess = vi.hoisted(() => ({
  canAccessAllLineAccounts: vi.fn(),
  getVisibleLineAccountScope: vi.fn(),
}));
vi.mock('../services/account-access.js', () => accountAccess);

import { templates } from './templates.js';

function app() {
  const hono = new Hono<Env>();
  hono.use('*', async (c, next) => {
    c.set('staff', { id: 'owner-1', name: 'Owner', role: 'owner', readOnly: false });
    await next();
  });
  hono.route('/', templates);
  return hono;
}

function json(method: string, path: string, body: unknown, key?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (key) headers['Idempotency-Key'] = key;
  return app().request(path, {
    method,
    headers,
    body: JSON.stringify(body),
  }, { DB: store.db } as Env['Bindings']);
}

let store: SqliteD1;

beforeEach(() => {
  vi.clearAllMocks();
  accountAccess.canAccessAllLineAccounts.mockResolvedValue(true);
  accountAccess.getVisibleLineAccountScope.mockResolvedValue({
    allowedAccountIds: ['account-1'],
    canSeeUnassigned: false,
  });
  store = createTestD1();
});

async function createDraftOnDb(content = '下書きの本文'): Promise<string> {
  const created = await json('POST', '/api/templates', {
    accountId: 'account-1',
    name: 'あいさつ',
    messageType: 'text',
    messageContent: '最初の本文',
  });
  expect(created.status).toBe(201);
  const id = ((await created.json()) as { data: { id: string } }).data.id;
  const updated = await json('PUT', `/api/templates/${id}`, { messageContent: content, expectedVersion: 0, expectedDraftRevision: 1 });
  expect(updated.status).toBe(200);
  return id;
}

describe('実DB: D1の途中障害でも版だけ進まない', () => {
  it('記録表が壊れていて公開に失敗したら、版も下書きも動かない', async () => {
    const id = await createDraftOnDb('消えては困る下書き');
    // D1の途中障害の再現: 版の更新と同じ原子操作にある記録表を落とす。
    // 版の UPDATE が先に確定してしまう実装なら、版だけ進んでしまう。
    store.raw.exec('DROP TABLE template_publish_keys');

    const response = await json(
      'POST', `/api/templates/${id}/publish`,
      { expectedVersion: 0, expectedDraftRevision: 2 }, 'e2e-mid-failure-key',
    );
    expect(response.status).toBe(500);

    const row = await getTemplateById(store.db, id);
    expect(row?.published_version).toBe(0);
    expect(row?.message_content).toBe('最初の本文');
    expect(row?.draft_message_content).toBe('消えては困る下書き');
    expect(Number(row?.draft_revision)).toBe(2);
  });
});

describe('実DB: 同じ確認キーの同時publishは版を1つだけ進める', () => {
  it('両方200で、片方は公開・片方は記録の再生になる', async () => {
    const id = await createDraftOnDb('同時の公開');
    const [first, second] = await Promise.all([
      json('POST', `/api/templates/${id}/publish`,
        { expectedVersion: 0, expectedDraftRevision: 2 }, 'e2e-same-key-race'),
      json('POST', `/api/templates/${id}/publish`,
        { expectedVersion: 0, expectedDraftRevision: 2 }, 'e2e-same-key-race'),
    ]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const bodies = [await first.json(), await second.json()] as Array<{
      data: { published: boolean; replayed: boolean; publishedVersion: number };
    }>;
    expect(bodies.map((b) => b.data.published).sort()).toEqual([false, true]);
    expect(bodies.map((b) => b.data.publishedVersion)).toEqual([1, 1]);

    const row = await getTemplateById(store.db, id);
    expect(row?.published_version).toBe(1);
    expect(row?.message_content).toBe('同時の公開');
  });
});


describe('実DB: 古い編集画面からの上書きを防ぐ', () => {
  it('先に保存した本文と名前を残し、古い画面は409で止める', async () => {
    const id = await createDraftOnDb();
    const original = { expectedVersion: 0, expectedDraftRevision: 2 };
    const first = await json('PUT', `/api/templates/${id}`, { ...original, name: '先に保存した名前', messageContent: '先に保存した本文' });
    expect(first.status).toBe(200);
    const second = await json('PUT', `/api/templates/${id}`, { ...original, name: '古い画面の名前', messageContent: '古い画面の本文' });
    expect(second.status).toBe(409);
    const row = await getTemplateById(store.db, id);
    expect(row?.name).toBe('先に保存した名前');
    expect(row?.draft_message_content).toBe('先に保存した本文');
    expect(row?.draft_revision).toBe(3);
    const refreshed = await json('PUT', `/api/templates/${id}`, { expectedVersion: 0, expectedDraftRevision: 3, messageContent: '読み直して確認した本文' });
    expect(refreshed.status).toBe(200);
  });

  it('同じ版から同時に保存しても名前と本文が混ざらない', async () => {
    const id = await createDraftOnDb();
    const results = await Promise.all(['A', 'B'].map(value => json('PUT', `/api/templates/${id}`, {
      expectedVersion: 0, expectedDraftRevision: 2, name: value, messageContent: value,
    })));
    expect(results.map(response => response.status).sort()).toEqual([200, 409]);
    const row = await getTemplateById(store.db, id);
    expect(row?.name).toBe(row?.draft_message_content);
    expect(row?.draft_revision).toBe(3);
  });

  it('版のない古いクライアントと、公開前の古い編集を受け付けない', async () => {
    const id = await createDraftOnDb();
    expect((await json('PUT', `/api/templates/${id}`, { messageContent: '版なし' })).status).toBe(409);
    expect((await json('POST', `/api/templates/${id}/publish`, { expectedVersion: 0, expectedDraftRevision: 2 }, 'publish-before-stale-edit')).status).toBe(200);
    expect((await json('PUT', `/api/templates/${id}`, { expectedVersion: 0, expectedDraftRevision: 2, messageContent: '公開前の編集' })).status).toBe(409);
    expect((await getTemplateById(store.db, id))?.message_content).toBe('下書きの本文');
  });
  it('保存後に別の編集が入っても、応答には自分が保存した版を返す', async () => {
    const id = await createDraftOnDb();
    const batch = store.db.batch.bind(store.db);
    vi.spyOn(store.db, 'batch').mockImplementationOnce(async statements => {
      const result = await batch(statements);
      store.raw.prepare("UPDATE templates SET name='次の編集', draft_message_content='次の本文', draft_revision=draft_revision+1 WHERE id=?").run(id);
      return result;
    });
    const response = await json('PUT', `/api/templates/${id}`, { expectedVersion: 0, expectedDraftRevision: 2, name: '自分の編集', messageContent: '自分の本文' });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { name: '自分の編集', messageContent: '自分の本文', draftRevision: 3 } });
    expect((await getTemplateById(store.db, id))?.draft_revision).toBe(4);
    expect((await json('PUT', `/api/templates/${id}`, { expectedVersion: 0, expectedDraftRevision: 3, messageContent: '古くなった編集' })).status).toBe(409);
  });

});

it.each(['https://worker.test/api/hq/media/synthetic/content', 'https://worker.test/images/hq-media-published/synthetic.png'])(
  '保存済みのボタンの見本URLを公開時にも確認する: %s', async uri => {
    const id = await createDraftOnDb();
    const content = JSON.stringify({ type: 'bubble', body: { type: 'box', layout: 'vertical',
      contents: [{ type: 'button', action: { type: 'uri', label: 'Open', uri } }] } });
    store.raw.prepare('UPDATE templates SET draft_message_type=?,draft_message_content=? WHERE id=?').run('flex', content, id);
    const response = await json('POST', `/api/templates/${id}/publish`,
      { expectedVersion: 0, expectedDraftRevision: 2 }, 'synthetic-preview-publish');
    expect(response.status).toBe(uri.includes('/api/hq/media/') ? 422 : 200);
    if (uri.includes('/api/hq/media/')) expect(await response.json()).toMatchObject({ code: 'HQ_MEDIA_PREVIEW_NOT_DELIVERABLE' });
  });

it.each(['https://worker.test/api/hq/media/synthetic/content', 'https://worker.test/images/hq-media-published/synthetic.png'])(
  '過去の版へ戻す保存でもボタンを検査する: %s', async uri => {
    const id = await createDraftOnDb();
    const published = await json('POST', `/api/templates/${id}/publish`,
      { expectedVersion: 0, expectedDraftRevision: 2 }, 'synthetic-first-publish');
    expect(published.status).toBe(200);
    store.raw.prepare('UPDATE template_versions SET message_content=? WHERE template_id=? AND version_number=1').run(uri, id);
    const response = await json('POST', `/api/templates/${id}/revert`,
      { versionNumber: 1, expectedVersion: 1 }, 'synthetic-preview-revert');
    expect(response.status).toBe(uri.includes('/api/hq/media/') ? 422 : 200);
    if (uri.includes('/api/hq/media/')) expect(await response.json()).toMatchObject({ code: 'HQ_MEDIA_PREVIEW_NOT_DELIVERABLE' });
  });
