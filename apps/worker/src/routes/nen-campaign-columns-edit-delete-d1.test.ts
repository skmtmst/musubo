import { getMedia } from '@line-crm/db';
import type Database from 'better-sqlite3';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { unhandledWorkerError } from '../lib/unhandled-error.js';
import { mediaTabCounts } from '../services/tab-counts.js';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';

const TENANT_ID = '00000000-0000-4000-8000-000000000001';
const ACCOUNT_A = 'account-a';
const ACCOUNT_B = 'account-b';

let sqlite: Database.Database;
let db: D1Database;
let nenCampaigns: Awaited<typeof import('./nen-campaigns.js')>['nenCampaigns'];
let pendingTasks: Promise<unknown>[] = [];

function makeApp(role: 'owner' | 'admin' | 'staff' = 'owner', readOnly = false) {
  const instance = new Hono<Env>();
  instance.onError(unhandledWorkerError);
  instance.use('*', async (c, next) => {
    c.set('staff', {
      id: `staff-${role}${readOnly ? '-ro' : ''}`,
      name: `staff-${role}${readOnly ? '-ro' : ''}`,
      role,
      readOnly,
      tenantId: TENANT_ID,
      permissionKeys: role === 'staff' ? [] : undefined,
    });
    return next();
  });
  instance.route('/', nenCampaigns);
  return instance;
}

async function request(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
  role: 'owner' | 'admin' | 'staff' | 'viewer' = 'owner',
) {
  const env = { DB: db } as unknown as Env['Bindings'];
  const actualRole = role === 'viewer' ? 'staff' : role;
  const execCtx = {
    waitUntil(promise: Promise<unknown>) {
      pendingTasks.push(promise);
    },
    passThroughOnException() {},
  } as unknown as ExecutionContext;
  const response = await makeApp(actualRole, role === 'viewer').request(path, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }, env, execCtx);
  await Promise.all(pendingTasks.splice(0));
  return response;
}

async function createDraft(title = '鹿肉の選び方', slug = 'venison-guide', excerpt = '最初の抜粋') {
  const res = await request('POST', `/api/nen-campaigns/columns?lineAccountId=${ACCOUNT_A}`, {
    title,
    category: '食事',
    excerpt,
    articleUrl: `https://example.com/columns/${slug}`,
  });
  expect(res.status).toBe(201);
  const json = await res.json() as { data: { id: string } };
  const row = sqlite.prepare(`SELECT * FROM nen_columns WHERE id = ?`).get(json.data.id) as Record<string, unknown>;
  return { id: json.data.id, updatedAt: String(row.updated_at) };
}

function seedMediaUsage(columnId: string, mediaId = 'media-1') {
  sqlite.prepare(
    `INSERT OR IGNORE INTO media (id, line_account_id, kind, filename, mime_type, size_bytes, r2_key, created_at)
     VALUES (?, ?, 'image', 'sample.jpg', 'image/jpeg', 1200, ?, '2026-09-01T00:00:00.000Z')`,
  ).run(mediaId, ACCOUNT_A, `media/${mediaId}.jpg`);
  sqlite.prepare(
    `INSERT INTO media_usages (media_id, ref_kind, ref_id, scanned_at)
     VALUES (?, 'nen_column', ?, '2026-09-01T00:00:00.000Z')`,
  ).run(mediaId, columnId);
}

function seedColumnDeliveryFixture() {
  sqlite.prepare(
    `INSERT INTO nen_campaign_settings (campaign_key, label, category, title, body_text, is_enabled, created_at, updated_at)
     VALUES ('column', 'NENコラム', 'column', '見出し', '本文', 1, '2026-01-01', '2026-01-01')`,
  ).run();
  for (const id of ['friend-1', 'friend-2']) {
    sqlite.prepare(
      `INSERT INTO friends (id, line_user_id, display_name, line_account_id, is_following, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, '2026-01-01', '2026-01-01')`,
    ).run(id, `U-${id}`, `友だち ${id}`, ACCOUNT_A);
  }
}

beforeEach(async () => {
  pendingTasks = [];
  const testDb = createTestD1();
  sqlite = testDb.raw;
  db = testDb.db;
  sqlite.pragma('foreign_keys = OFF');
  for (const id of [ACCOUNT_A, ACCOUNT_B]) {
    sqlite.prepare(
      `INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id)
       VALUES (?, ?, ?, 'token', 'secret', ?)`,
    ).run(id, `channel-${id}`, id, TENANT_ID);
  }
  ({ nenCampaigns } = await import('./nen-campaigns.js'));
});

afterEach(() => {
  sqlite.close();
});

describe('PUT /api/nen-campaigns/columns/:id — 下書きコラムの編集', () => {
  test('下書きの題名・カテゴリ・抜粋・記事URL・画像URL・公開日を更新でき、監査記録（誰が・何を・どのコラムを）が残る', async () => {
    const draft = await createDraft();
    const res = await request('PUT', `/api/nen-campaigns/columns/${draft.id}?lineAccountId=${ACCOUNT_A}`, {
      title: '鹿肉と馬肉の選び方',
      category: 'からだのこと',
      excerpt: '更新した抜粋',
      articleUrl: 'https://example.com/columns/venison-and-horse',
      imageUrl: 'https://cdn.example.com/venison.jpg',
      publishedAt: '2026-10-01T10:00:00+09:00',
      expectedUpdatedAt: draft.updatedAt,
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { success: boolean; data: { id: string; title: string; slug: string; category: string } };
    expect(body.success).toBe(true);
    expect(body.data).toMatchObject({
      id: draft.id,
      title: '鹿肉と馬肉の選び方',
      slug: 'venison-and-horse',
      category: 'からだのこと',
    });

    const row = sqlite.prepare(`SELECT * FROM nen_columns WHERE id = ?`).get(draft.id) as Record<string, unknown>;
    expect(row).toMatchObject({
      title: '鹿肉と馬肉の選び方',
      slug: 'venison-and-horse',
      category: 'からだのこと',
      excerpt: '更新した抜粋',
      article_url: 'https://example.com/columns/venison-and-horse',
      image_url: 'https://cdn.example.com/venison.jpg',
      published_at: '2026-10-01T01:00:00.000Z',
      delivery_status: 'draft',
    });

    const audit = sqlite.prepare(
      `SELECT tenant_id, line_account_id, actor_principal_id, actor_role, action, target_kind, target_id, result, before_json, after_json
         FROM audit_events WHERE action = 'nen.column.update'`,
    ).all() as Array<Record<string, unknown>>;
    expect(audit).toEqual([{
      tenant_id: TENANT_ID,
      line_account_id: ACCOUNT_A,
      actor_principal_id: 'staff-owner',
      actor_role: 'owner',
      action: 'nen.column.update',
      target_kind: 'nen_column',
      target_id: draft.id,
      result: 'success',
      before_json: null,
      after_json: null,
    }]);
  });

  test('expectedUpdatedAt を省いたり null・空文字で送ったときは 400 で上書きしない', async () => {
    const draft = await createDraft();

    const omitted = await request('PUT', `/api/nen-campaigns/columns/${draft.id}?lineAccountId=${ACCOUNT_A}`, {
      title: '更新日時なしの更新',
      articleUrl: 'https://example.com/columns/venison-guide',
    });
    expect(omitted.status).toBe(400);

    const nulled = await request('PUT', `/api/nen-campaigns/columns/${draft.id}?lineAccountId=${ACCOUNT_A}`, {
      title: 'null更新日時の更新',
      articleUrl: 'https://example.com/columns/venison-guide',
      expectedUpdatedAt: null,
    });
    expect(nulled.status).toBe(400);

    const blank = await request('PUT', `/api/nen-campaigns/columns/${draft.id}?lineAccountId=${ACCOUNT_A}`, {
      title: '空文字更新日時の更新',
      articleUrl: 'https://example.com/columns/venison-guide',
      expectedUpdatedAt: '   ',
    });
    expect(blank.status).toBe(400);

    const row = sqlite.prepare(`SELECT title FROM nen_columns WHERE id = ?`).get(draft.id) as { title: string };
    expect(row.title).toBe('鹿肉の選び方');
  });

  test('expectedUpdatedAt が古いときは 409 version_conflict で上書きしない', async () => {
    const draft = await createDraft();
    const res = await request('PUT', `/api/nen-campaigns/columns/${draft.id}?lineAccountId=${ACCOUNT_A}`, {
      title: '古い更新',
      articleUrl: 'https://example.com/columns/venison-guide',
      expectedUpdatedAt: '2020-01-01T00:00:00.000Z',
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ success: false, code: 'version_conflict' });
    const row = sqlite.prepare(`SELECT title FROM nen_columns WHERE id = ?`).get(draft.id) as { title: string };
    expect(row.title).toBe('鹿肉の選び方');
  });

  test('別コラムと重複するURL（slug）は 409 column_already_exists で拒否する', async () => {
    const first = await createDraft('1本目', 'first-slug');
    await createDraft('2本目', 'second-slug');
    const res = await request('PUT', `/api/nen-campaigns/columns/${first.id}?lineAccountId=${ACCOUNT_A}`, {
      title: '1本目改',
      articleUrl: 'https://example.com/columns/second-slug',
      expectedUpdatedAt: first.updatedAt,
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ success: false, code: 'column_already_exists' });
  });

  test('予約済み・送信済みコラムは 409 column_not_draft で編集できない', async () => {
    const draft = await createDraft();
    sqlite.prepare(`UPDATE nen_columns SET delivery_status = 'scheduled' WHERE id = ?`).run(draft.id);
    const res = await request('PUT', `/api/nen-campaigns/columns/${draft.id}?lineAccountId=${ACCOUNT_A}`, {
      title: '予約後に変更',
      articleUrl: 'https://example.com/columns/venison-guide',
      expectedUpdatedAt: draft.updatedAt,
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ success: false, code: 'column_not_draft' });
  });

  test('閲覧のみ（viewer）は 403、別アカウントは 404 で拒否する', async () => {
    const draft = await createDraft();
    const viewerRes = await request('PUT', `/api/nen-campaigns/columns/${draft.id}?lineAccountId=${ACCOUNT_A}`, {
      title: '閲覧のみが変更',
      articleUrl: 'https://example.com/columns/venison-guide',
      expectedUpdatedAt: draft.updatedAt,
    }, 'viewer');
    expect(viewerRes.status).toBe(403);

    const otherAccountRes = await request('PUT', `/api/nen-campaigns/columns/${draft.id}?lineAccountId=${ACCOUNT_B}`, {
      title: '別アカウントが変更',
      articleUrl: 'https://example.com/columns/venison-guide',
      expectedUpdatedAt: draft.updatedAt,
    });
    expect(otherAccountRes.status).toBe(404);
  });
});

describe('DELETE /api/nen-campaigns/columns/:id — 下書きコラムの削除と配信との競合', () => {
  test('未配信の下書きコラムを削除でき、行が無くなり監査記録（誰が・何を・どのコラムを）が残る', async () => {
    const draft = await createDraft();
    const res = await request('DELETE', `/api/nen-campaigns/columns/${draft.id}?lineAccountId=${ACCOUNT_A}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, data: { id: draft.id } });
    const row = sqlite.prepare(`SELECT * FROM nen_columns WHERE id = ?`).get(draft.id);
    expect(row).toBeUndefined();

    const audit = sqlite.prepare(
      `SELECT tenant_id, line_account_id, actor_principal_id, actor_role, action, target_kind, target_id, result, before_json, after_json
         FROM audit_events WHERE action = 'nen.column.delete'`,
    ).all() as Array<Record<string, unknown>>;
    expect(audit).toEqual([{
      tenant_id: TENANT_ID,
      line_account_id: ACCOUNT_A,
      actor_principal_id: 'staff-owner',
      actor_role: 'owner',
      action: 'nen.column.delete',
      target_kind: 'nen_column',
      target_id: draft.id,
      result: 'success',
      before_json: null,
      after_json: null,
    }]);
  });

  test('予約済み・送信済みコラム、または配信履歴・既読記録のあるコラムは 409 column_not_draft で削除しない', async () => {
    const scheduled = await createDraft('予約コラム', 'scheduled-col');
    sqlite.prepare(`UPDATE nen_columns SET delivery_status = 'scheduled' WHERE id = ?`).run(scheduled.id);
    const resScheduled = await request('DELETE', `/api/nen-campaigns/columns/${scheduled.id}?lineAccountId=${ACCOUNT_A}`);
    expect(resScheduled.status).toBe(409);
    expect(await resScheduled.json()).toMatchObject({ success: false, code: 'column_not_draft' });
    expect(sqlite.prepare(`SELECT id FROM nen_columns WHERE id = ?`).get(scheduled.id)).toBeDefined();

    const withJob = await createDraft('履歴つき下書き', 'job-col');
    sqlite.prepare(
      `INSERT INTO nen_delivery_jobs (id, campaign_key, friend_id, line_account_id, source_key, payload, scheduled_at, status, created_at, updated_at)
       VALUES ('job-1', 'column', 'friend-1', ?, ?, '{}', '2026-09-01T00:00:00.000Z', 'sent', '2026-09-01T00:00:00.000Z', '2026-09-01T00:00:00.000Z')`,
    ).run(ACCOUNT_A, `column:${withJob.id}`);
    const resWithJob = await request('DELETE', `/api/nen-campaigns/columns/${withJob.id}?lineAccountId=${ACCOUNT_A}`);
    expect(resWithJob.status).toBe(409);
    expect(await resWithJob.json()).toMatchObject({ success: false, code: 'column_not_draft' });
    expect(sqlite.prepare(`SELECT id FROM nen_columns WHERE id = ?`).get(withJob.id)).toBeDefined();

    const withRead = await createDraft('既読つき下書き', 'read-col');
    sqlite.prepare(
      `INSERT INTO nen_column_read_events (id, line_account_id, column_id, friend_id, event_kind, idempotency_key, occurred_at, created_at)
       VALUES ('read-1', ?, ?, 'friend-1', 'opened', 'idem-1', '2026-09-01T00:00:00.000Z', '2026-09-01T00:00:00.000Z')`,
    ).run(ACCOUNT_A, withRead.id);
    const resWithRead = await request('DELETE', `/api/nen-campaigns/columns/${withRead.id}?lineAccountId=${ACCOUNT_A}`);
    expect(resWithRead.status).toBe(409);
    expect(await resWithRead.json()).toMatchObject({ success: false, code: 'column_not_draft' });
    expect(sqlite.prepare(`SELECT id FROM nen_columns WHERE id = ?`).get(withRead.id)).toBeDefined();
  });

  test('確認情報を省いた配信予約の直前に削除が割り込んだ場合、削除だけ通り配信の仕事は1件も作られない', async () => {
    seedColumnDeliveryFixture();
    const draft = await createDraft('競合テスト下書き', 'race-unconfirmed');
    const originalBatch = db.batch.bind(db);
    let deleteStarted = false;
    let deleteStatus = 0;
    const spy = vi.spyOn(db, 'batch').mockImplementation(async (statements) => {
      if (!deleteStarted) {
        deleteStarted = true;
        const delRes = await request('DELETE', `/api/nen-campaigns/columns/${draft.id}?lineAccountId=${ACCOUNT_A}`);
        deleteStatus = delRes.status;
      }
      return originalBatch(statements);
    });
    try {
      const deliverRes = await request('POST', `/api/nen-campaigns/columns/${draft.id}/deliver`, {
        accountId: ACCOUNT_A,
      });
      expect(deleteStatus).toBe(200);
      expect(deliverRes.status).toBe(404);
      expect(await deliverRes.json()).toMatchObject({ success: false, code: 'column_not_found' });
      expect(sqlite.prepare(`SELECT COUNT(*) AS n FROM nen_delivery_jobs`).get()).toEqual({ n: 0 });
      expect(sqlite.prepare(`SELECT id FROM nen_columns WHERE id = ?`).get(draft.id)).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  test('確認情報つき配信予約の直前に削除が割り込んだ場合、削除だけ通り配信の仕事は1件も作られない', async () => {
    seedColumnDeliveryFixture();
    const draft = await createDraft('競合テスト確認つき', 'race-confirmed');
    const previewRes = await request('GET', `/api/nen-campaigns/columns/${draft.id}/send-preview?lineAccountId=${ACCOUNT_A}`);
    expect(previewRes.status).toBe(200);
    const preview = await previewRes.json() as { data: { recipientCount: number; confirmationToken: string } };
    const originalBatch = db.batch.bind(db);
    let deleteStarted = false;
    let deleteStatus = 0;
    const spy = vi.spyOn(db, 'batch').mockImplementation(async (statements) => {
      if (!deleteStarted) {
        deleteStarted = true;
        const delRes = await request('DELETE', `/api/nen-campaigns/columns/${draft.id}?lineAccountId=${ACCOUNT_A}`);
        deleteStatus = delRes.status;
      }
      return originalBatch(statements);
    });
    try {
      const deliverRes = await request('POST', `/api/nen-campaigns/columns/${draft.id}/deliver`, {
        accountId: ACCOUNT_A,
        recipientCount: preview.data.recipientCount,
        confirmationToken: preview.data.confirmationToken,
      });
      expect(deleteStatus).toBe(200);
      expect(deliverRes.status).toBe(404);
      expect(await deliverRes.json()).toMatchObject({ success: false, code: 'column_not_found' });
      expect(sqlite.prepare(`SELECT COUNT(*) AS n FROM nen_delivery_jobs`).get()).toEqual({ n: 0 });
      expect(sqlite.prepare(`SELECT id FROM nen_columns WHERE id = ?`).get(draft.id)).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  test('配信予約が先に確定したあとの削除は 409 で拒否され、仕事もコラムも残る', async () => {
    seedColumnDeliveryFixture();
    const draft = await createDraft('先に予約された下書き', 'deliver-first');
    const deliverRes = await request('POST', `/api/nen-campaigns/columns/${draft.id}/deliver`, {
      accountId: ACCOUNT_A,
    });
    expect(deliverRes.status).toBe(200);
    expect(sqlite.prepare(`SELECT COUNT(*) AS n FROM nen_delivery_jobs`).get()).toEqual({ n: 2 });

    const delRes = await request('DELETE', `/api/nen-campaigns/columns/${draft.id}?lineAccountId=${ACCOUNT_A}`);
    expect(delRes.status).toBe(409);
    expect(await delRes.json()).toMatchObject({ success: false, code: 'column_not_draft' });
    expect(sqlite.prepare(`SELECT id, delivery_status FROM nen_columns WHERE id = ?`).get(draft.id)).toEqual({
      id: draft.id,
      delivery_status: 'queued',
    });
    expect(sqlite.prepare(`SELECT COUNT(*) AS n FROM nen_delivery_jobs`).get()).toEqual({ n: 2 });
  });

  test('閲覧のみ（viewer）は 403、別アカウントは 404 で削除しない', async () => {
    const draft = await createDraft();
    const viewerRes = await request('DELETE', `/api/nen-campaigns/columns/${draft.id}?lineAccountId=${ACCOUNT_A}`, undefined, 'viewer');
    expect(viewerRes.status).toBe(403);

    const otherRes = await request('DELETE', `/api/nen-campaigns/columns/${draft.id}?lineAccountId=${ACCOUNT_B}`);
    expect(otherRes.status).toBe(404);
    expect(sqlite.prepare(`SELECT id FROM nen_columns WHERE id = ?`).get(draft.id)).toBeDefined();
  });

  test('下書き削除と同時に関連する画像参照・複製元参照・監査記録を1回のbatchで片づけ、未使用件数も一致する（FK ON/OFF 両方）', async () => {
    for (const fkMode of ['OFF', 'ON'] as const) {
      sqlite.pragma(`foreign_keys = ${fkMode}`);
      const mediaId = `media-${fkMode.toLowerCase()}`;
      const draft = await createDraft(`削除元-${fkMode}`, `source-${fkMode.toLowerCase()}`);
      const child = await createDraft(`複製先-${fkMode}`, `child-${fkMode.toLowerCase()}`);
      sqlite.prepare(`UPDATE nen_columns SET source_column_id = ? WHERE id = ?`).run(draft.id, child.id);
      seedMediaUsage(draft.id, mediaId);

      const beforeCounts = await mediaTabCounts(db, ACCOUNT_A);
      const beforeMedia = await getMedia(db, { lineAccountId: ACCOUNT_A });
      expect(beforeMedia.find((item) => item.id === mediaId)?.usage_count).toBe(1);

      const res = await request('DELETE', `/api/nen-campaigns/columns/${draft.id}?lineAccountId=${ACCOUNT_A}`);
      expect(res.status).toBe(200);
      expect(sqlite.prepare(`SELECT id FROM nen_columns WHERE id = ?`).get(draft.id)).toBeUndefined();
      expect(sqlite.prepare(`SELECT source_column_id FROM nen_columns WHERE id = ?`).get(child.id)).toEqual({
        source_column_id: null,
      });
      expect(
        sqlite.prepare(`SELECT COUNT(*) AS n FROM media_usages WHERE ref_kind = 'nen_column' AND ref_id = ?`).get(draft.id),
      ).toEqual({ n: 0 });
      expect((await mediaTabCounts(db, ACCOUNT_A)).unused).toBe(beforeCounts.unused + 1);
      expect((await getMedia(db, { lineAccountId: ACCOUNT_A })).find((item) => item.id === mediaId)?.usage_count).toBe(0);
      expect(
        sqlite.prepare(`SELECT COUNT(*) AS n FROM audit_events WHERE action = 'nen.column.delete' AND target_id = ? AND result = 'success'`).get(draft.id),
      ).toEqual({ n: 1 });
    }
  });

  test('画像参照（media_usages）の片づけに失敗したとき、ロールバックして件数整合と個人情報を含まない失敗記録を残し、障害解消後に再試行で片づけ直せる', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const draft = await createDraft('山田太郎の秘密コラム', 'media-rollback', '顧客メール taro@example.com の本文');
      const child = await createDraft('複製先下書き', 'media-rollback-child');
      sqlite.prepare(`UPDATE nen_columns SET source_column_id = ? WHERE id = ?`).run(draft.id, child.id);
      seedMediaUsage(draft.id, 'media-1');
      sqlite.exec(
        `CREATE TRIGGER fail_media_usage_delete BEFORE DELETE ON media_usages
          WHEN OLD.ref_kind = 'nen_column'
          BEGIN SELECT RAISE(ABORT, 'forced_media_usage_failure secret_detail'); END;`,
      );

      const res = await request('DELETE', `/api/nen-campaigns/columns/${draft.id}?lineAccountId=${ACCOUNT_A}`);
      expect(res.status).toBe(500);
      const errorBody = await res.text();
      // 関連記録の片づけ失敗でバッチ全体が巻き戻り、コラム本体・複製元参照・画像参照と件数に食い違いが出ない
      expect(sqlite.prepare(`SELECT id FROM nen_columns WHERE id = ?`).get(draft.id)).toEqual({ id: draft.id });
      expect(sqlite.prepare(`SELECT source_column_id FROM nen_columns WHERE id = ?`).get(child.id)).toEqual({
        source_column_id: draft.id,
      });
      expect(
        sqlite.prepare(`SELECT COUNT(*) AS n FROM media_usages WHERE ref_kind = 'nen_column' AND ref_id = ?`).get(draft.id),
      ).toEqual({ n: 1 });
      expect((await mediaTabCounts(db, ACCOUNT_A)).unused).toBe(0);
      expect((await getMedia(db, { lineAccountId: ACCOUNT_A }))[0]?.usage_count).toBe(1);

      const auditRows = sqlite.prepare(
        `SELECT tenant_id, line_account_id, actor_principal_id, actor_role, action, target_kind, target_id, result, before_json, after_json, reason
           FROM audit_events WHERE action = 'nen.column.delete' AND target_id = ?`,
      ).all(draft.id) as Array<Record<string, unknown>>;
      expect(auditRows).toEqual([{
        tenant_id: TENANT_ID,
        line_account_id: ACCOUNT_A,
        actor_principal_id: 'staff-owner',
        actor_role: 'owner',
        action: 'nen.column.delete',
        target_kind: 'nen_column',
        target_id: draft.id,
        result: 'failed',
        before_json: null,
        after_json: null,
        reason: null,
      }]);
      const errorCodes = errorSpy.mock.calls.map(([raw]) => JSON.parse(String(raw)).code);
      expect(errorCodes).toContain('nen_column.delete_failed');
      expect(errorCodes).toContain('unhandled_worker_error');
      const recordedText = JSON.stringify([errorSpy.mock.calls, auditRows, errorBody]);
      expect(recordedText).not.toMatch(/山田太郎|taro@example\.com|秘密コラム|forced_media_usage_failure|secret_detail/);

      // 障害解消後は同じ削除要求の再試行で本体と関連記録を片づけ直せる
      sqlite.exec(`DROP TRIGGER fail_media_usage_delete`);
      const retryRes = await request('DELETE', `/api/nen-campaigns/columns/${draft.id}?lineAccountId=${ACCOUNT_A}`);
      expect(retryRes.status).toBe(200);
      expect(sqlite.prepare(`SELECT id FROM nen_columns WHERE id = ?`).get(draft.id)).toBeUndefined();
      expect(sqlite.prepare(`SELECT source_column_id FROM nen_columns WHERE id = ?`).get(child.id)).toEqual({
        source_column_id: null,
      });
      expect(
        sqlite.prepare(`SELECT COUNT(*) AS n FROM media_usages WHERE ref_kind = 'nen_column' AND ref_id = ?`).get(draft.id),
      ).toEqual({ n: 0 });
      expect((await mediaTabCounts(db, ACCOUNT_A)).unused).toBe(1);
      expect((await getMedia(db, { lineAccountId: ACCOUNT_A }))[0]?.usage_count).toBe(0);
      expect(
        sqlite.prepare(`SELECT COUNT(*) AS n FROM audit_events WHERE action = 'nen.column.delete' AND target_id = ? AND result = 'success'`).get(draft.id),
      ).toEqual({ n: 1 });
    } finally {
      errorSpy.mockRestore();
    }
  });

  test('複製元参照（source_column_id）の解除に失敗したときもロールバックし、障害解消後に再試行で片づけ直せる', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const draft = await createDraft('複製元の秘密コラム', 'source-rollback', '顧客情報付き本文');
      const child = await createDraft('複製先下書き', 'source-rollback-child');
      sqlite.prepare(`UPDATE nen_columns SET source_column_id = ? WHERE id = ?`).run(draft.id, child.id);
      seedMediaUsage(draft.id, 'media-1');
      sqlite.exec(
        `CREATE TRIGGER fail_source_column_clear BEFORE UPDATE OF source_column_id ON nen_columns
          WHEN NEW.source_column_id IS NULL
          BEGIN SELECT RAISE(ABORT, 'forced_source_clear_failure'); END;`,
      );

      const res = await request('DELETE', `/api/nen-campaigns/columns/${draft.id}?lineAccountId=${ACCOUNT_A}`);
      expect(res.status).toBe(500);
      expect(sqlite.prepare(`SELECT id FROM nen_columns WHERE id = ?`).get(draft.id)).toEqual({ id: draft.id });
      expect(sqlite.prepare(`SELECT source_column_id FROM nen_columns WHERE id = ?`).get(child.id)).toEqual({
        source_column_id: draft.id,
      });
      expect(
        sqlite.prepare(`SELECT COUNT(*) AS n FROM media_usages WHERE ref_kind = 'nen_column' AND ref_id = ?`).get(draft.id),
      ).toEqual({ n: 1 });
      expect(
        sqlite.prepare(`SELECT COUNT(*) AS n FROM audit_events WHERE action = 'nen.column.delete' AND target_id = ? AND result = 'failed'`).get(draft.id),
      ).toEqual({ n: 1 });
      expect(errorSpy.mock.calls.map(([raw]) => JSON.parse(String(raw)).code)).toContain('nen_column.delete_failed');

      sqlite.exec(`DROP TRIGGER fail_source_column_clear`);
      const retryRes = await request('DELETE', `/api/nen-campaigns/columns/${draft.id}?lineAccountId=${ACCOUNT_A}`);
      expect(retryRes.status).toBe(200);
      expect(sqlite.prepare(`SELECT id FROM nen_columns WHERE id = ?`).get(draft.id)).toBeUndefined();
      expect(sqlite.prepare(`SELECT source_column_id FROM nen_columns WHERE id = ?`).get(child.id)).toEqual({
        source_column_id: null,
      });
      expect(
        sqlite.prepare(`SELECT COUNT(*) AS n FROM media_usages WHERE ref_kind = 'nen_column' AND ref_id = ?`).get(draft.id),
      ).toEqual({ n: 0 });
    } finally {
      errorSpy.mockRestore();
    }
  });

  test('監査記録（audit_events）の書込みに失敗したとき、コラム削除・画像参照削除ごとロールバックし失敗ログを残して再試行できる', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const draft = await createDraft('監査失敗テスト下書き', 'audit-rollback', '秘密の本文内容');
      const child = await createDraft('監査失敗複製先', 'audit-rollback-child');
      sqlite.prepare(`UPDATE nen_columns SET source_column_id = ? WHERE id = ?`).run(draft.id, child.id);
      seedMediaUsage(draft.id, 'media-1');
      sqlite.exec(
        `CREATE TRIGGER fail_column_delete_audit BEFORE INSERT ON audit_events
          WHEN NEW.action = 'nen.column.delete'
          BEGIN SELECT RAISE(ABORT, 'forced_audit_failure'); END;`,
      );

      const res = await request('DELETE', `/api/nen-campaigns/columns/${draft.id}?lineAccountId=${ACCOUNT_A}`);
      expect(res.status).toBe(500);
      expect(sqlite.prepare(`SELECT id FROM nen_columns WHERE id = ?`).get(draft.id)).toEqual({ id: draft.id });
      expect(sqlite.prepare(`SELECT source_column_id FROM nen_columns WHERE id = ?`).get(child.id)).toEqual({
        source_column_id: draft.id,
      });
      expect(
        sqlite.prepare(`SELECT COUNT(*) AS n FROM media_usages WHERE ref_kind = 'nen_column' AND ref_id = ?`).get(draft.id),
      ).toEqual({ n: 1 });
      expect(
        sqlite.prepare(`SELECT COUNT(*) AS n FROM audit_events WHERE action = 'nen.column.delete' AND target_id = ?`).get(draft.id),
      ).toEqual({ n: 0 });
      const errorCodes = errorSpy.mock.calls.map(([raw]) => JSON.parse(String(raw)).code);
      expect(errorCodes).toContain('nen_column.delete_failed');
      expect(errorCodes).toContain('audit_log.write_failed');
      expect(JSON.stringify(errorSpy.mock.calls)).not.toMatch(/秘密の本文内容|監査失敗テスト下書き|forced_audit_failure/);

      sqlite.exec(`DROP TRIGGER fail_column_delete_audit`);
      const retryRes = await request('DELETE', `/api/nen-campaigns/columns/${draft.id}?lineAccountId=${ACCOUNT_A}`);
      expect(retryRes.status).toBe(200);
      expect(sqlite.prepare(`SELECT id FROM nen_columns WHERE id = ?`).get(draft.id)).toBeUndefined();
      expect(
        sqlite.prepare(`SELECT COUNT(*) AS n FROM audit_events WHERE action = 'nen.column.delete' AND target_id = ? AND result = 'success'`).get(draft.id),
      ).toEqual({ n: 1 });
    } finally {
      errorSpy.mockRestore();
    }
  });

  test('片づけや監査で malformed JSON を含む障害が起きても 409 に誤分類せず 500 と失敗記録を返す', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // 1) media_usages 片づけから malformed JSON が返った場合
      const draftA = await createDraft('片づけJSON障害テスト', 'malformed-media');
      const childA = await createDraft('複製先A', 'malformed-media-child');
      sqlite.prepare(`UPDATE nen_columns SET source_column_id = ? WHERE id = ?`).run(draftA.id, childA.id);
      seedMediaUsage(draftA.id, 'media-malformed-a');
      sqlite.exec(
        `CREATE TRIGGER fail_media_malformed_json BEFORE DELETE ON media_usages
          WHEN OLD.ref_kind = 'nen_column'
          BEGIN SELECT RAISE(ABORT, 'malformed JSON'); END;`,
      );
      const resA = await request('DELETE', `/api/nen-campaigns/columns/${draftA.id}?lineAccountId=${ACCOUNT_A}`);
      expect(resA.status).toBe(500);
      expect(sqlite.prepare(`SELECT id FROM nen_columns WHERE id = ?`).get(draftA.id)).toEqual({ id: draftA.id });
      expect(sqlite.prepare(`SELECT source_column_id FROM nen_columns WHERE id = ?`).get(childA.id)).toEqual({
        source_column_id: draftA.id,
      });
      expect(
        sqlite.prepare(`SELECT COUNT(*) AS n FROM media_usages WHERE ref_kind = 'nen_column' AND ref_id = ?`).get(draftA.id),
      ).toEqual({ n: 1 });
      expect(
        sqlite.prepare(`SELECT COUNT(*) AS n FROM audit_events WHERE action = 'nen.column.delete' AND target_id = ? AND result = 'failed'`).get(draftA.id),
      ).toEqual({ n: 1 });
      expect(errorSpy.mock.calls.map(([raw]) => JSON.parse(String(raw)).code)).toContain('nen_column.delete_failed');
      sqlite.exec(`DROP TRIGGER fail_media_malformed_json`);

      // 2) audit_events 書込みから malformed JSON が返った場合
      errorSpy.mockClear();
      const draftB = await createDraft('監査JSON障害テスト', 'malformed-audit');
      const childB = await createDraft('複製先B', 'malformed-audit-child');
      sqlite.prepare(`UPDATE nen_columns SET source_column_id = ? WHERE id = ?`).run(draftB.id, childB.id);
      seedMediaUsage(draftB.id, 'media-malformed-b');
      sqlite.exec(
        `CREATE TRIGGER fail_audit_malformed_json BEFORE INSERT ON audit_events
          WHEN NEW.action = 'nen.column.delete'
          BEGIN SELECT RAISE(ABORT, 'malformed JSON'); END;`,
      );
      const resB = await request('DELETE', `/api/nen-campaigns/columns/${draftB.id}?lineAccountId=${ACCOUNT_A}`);
      expect(resB.status).toBe(500);
      expect(sqlite.prepare(`SELECT id FROM nen_columns WHERE id = ?`).get(draftB.id)).toEqual({ id: draftB.id });
      expect(sqlite.prepare(`SELECT source_column_id FROM nen_columns WHERE id = ?`).get(childB.id)).toEqual({
        source_column_id: draftB.id,
      });
      expect(
        sqlite.prepare(`SELECT COUNT(*) AS n FROM media_usages WHERE ref_kind = 'nen_column' AND ref_id = ?`).get(draftB.id),
      ).toEqual({ n: 1 });
      const codesB = errorSpy.mock.calls.map(([raw]) => JSON.parse(String(raw)).code);
      expect(codesB).toContain('nen_column.delete_failed');
      expect(codesB).toContain('audit_log.write_failed');
      sqlite.exec(`DROP TRIGGER fail_audit_malformed_json`);
    } finally {
      errorSpy.mockRestore();
    }
  });

  test('複製と削除が競合しても削除済みコラムを参照する複製行を残さず 404 または整合した結果を返す（FK ON/OFF 両方）', async () => {
    for (const fkMode of ['OFF', 'ON'] as const) {
      sqlite.pragma(`foreign_keys = ${fkMode}`);
      const draft = await createDraft(`複製競合-${fkMode}`, `dup-race-${fkMode.toLowerCase()}`);

      // 削除後に複製を実行した場合は 404 column_not_found となり、孤立行も FK エラーも出ない
      const delRes = await request('DELETE', `/api/nen-campaigns/columns/${draft.id}?lineAccountId=${ACCOUNT_A}`);
      expect(delRes.status).toBe(200);
      const dupAfterDelete = await request('POST', `/api/nen-campaigns/columns/${draft.id}/duplicate`, {
        accountId: ACCOUNT_A,
      });
      expect(dupAfterDelete.status).toBe(404);
      expect(await dupAfterDelete.json()).toMatchObject({ success: false, code: 'column_not_found' });
      expect(
        sqlite.prepare(`SELECT COUNT(*) AS n FROM nen_columns WHERE source_column_id = ?`).get(draft.id),
      ).toEqual({ n: 0 });

      // 削除と複製を同時に走らせた場合も、どちらが先でも消滅した列を指す行を残さない
      const draft2 = await createDraft(`同時複製競合-${fkMode}`, `dup-concurrent-${fkMode.toLowerCase()}`);
      const [rDel, rDup] = await Promise.all([
        request('DELETE', `/api/nen-campaigns/columns/${draft2.id}?lineAccountId=${ACCOUNT_A}`),
        request('POST', `/api/nen-campaigns/columns/${draft2.id}/duplicate`, { accountId: ACCOUNT_A }),
      ]);
      expect(rDel.status).toBe(200);
      expect([201, 404]).toContain(rDup.status);
      expect(sqlite.prepare(`SELECT id FROM nen_columns WHERE id = ?`).get(draft2.id)).toBeUndefined();
      expect(
        sqlite.prepare(`SELECT COUNT(*) AS n FROM nen_columns WHERE source_column_id = ?`).get(draft2.id),
      ).toEqual({ n: 0 });
    }
  });

  test('既読記録と削除が競合しても削除済みコラムを参照する既読行やタグを残さず 404 または 409 で整合を保つ（FK ON/OFF 両方）', async () => {
    seedColumnDeliveryFixture();
    sqlite.prepare(
      `INSERT INTO tags (id, name, line_account_id, created_at, updated_at)
       VALUES ('tag-read-race', '読了タグ', ?, '2026-09-01', '2026-09-01')`,
    ).run(ACCOUNT_A);
    for (const fkMode of ['OFF', 'ON'] as const) {
      sqlite.pragma(`foreign_keys = ${fkMode}`);
      const draft = await createDraft(`既読競合-${fkMode}`, `read-race-${fkMode.toLowerCase()}`);
      sqlite.prepare(`UPDATE nen_columns SET completion_tag_id = 'tag-read-race' WHERE id = ?`).run(draft.id);

      // 削除後に既読記録を送った場合は 404 となり、既読行もタグも作られない
      const delRes = await request('DELETE', `/api/nen-campaigns/columns/${draft.id}?lineAccountId=${ACCOUNT_A}`);
      expect(delRes.status).toBe(200);
      const readAfterDelete = await request('POST', `/api/nen-campaigns/columns/${draft.id}/read-events`, {
        lineAccountId: ACCOUNT_A,
        friendId: 'friend-1',
        eventKind: 'completed',
        idempotencyKey: `read-after-del-${fkMode}`,
      });
      expect(readAfterDelete.status).toBe(404);
      expect(await readAfterDelete.json()).toMatchObject({ success: false, code: 'column_or_friend_not_found' });
      expect(
        sqlite.prepare(`SELECT COUNT(*) AS n FROM nen_column_read_events WHERE column_id = ?`).get(draft.id),
      ).toEqual({ n: 0 });
      expect(
        sqlite.prepare(`SELECT COUNT(*) AS n FROM friend_tags WHERE friend_id = 'friend-1' AND tag_id = 'tag-read-race'`).get(),
      ).toEqual({ n: 0 });

      // 削除の事前確認通過後、batch 実行直前に既読記録が割り込んだ場合は 409 で削除を止め、関連参照も壊さない
      const draft2 = await createDraft(`既読割込-${fkMode}`, `read-interleave-${fkMode.toLowerCase()}`);
      const child2 = await createDraft(`既読割込子-${fkMode}`, `read-interleave-child-${fkMode.toLowerCase()}`);
      sqlite.prepare(`UPDATE nen_columns SET source_column_id = ? WHERE id = ?`).run(draft2.id, child2.id);
      seedMediaUsage(draft2.id, `media-read-${fkMode.toLowerCase()}`);

      const originalBatch = db.batch.bind(db);
      let interleaved = false;
      const spy = vi.spyOn(db, 'batch').mockImplementation(async (statements) => {
        if (!interleaved) {
          interleaved = true;
          const readRes = await request('POST', `/api/nen-campaigns/columns/${draft2.id}/read-events`, {
            lineAccountId: ACCOUNT_A,
            friendId: 'friend-2',
            eventKind: 'opened',
            idempotencyKey: `read-interleave-${fkMode}`,
          });
          expect(readRes.status).toBe(200);
        }
        return originalBatch(statements);
      });
      try {
        const delInterleaved = await request('DELETE', `/api/nen-campaigns/columns/${draft2.id}?lineAccountId=${ACCOUNT_A}`);
        expect(delInterleaved.status).toBe(409);
        expect(await delInterleaved.json()).toMatchObject({ success: false, code: 'column_not_draft' });
        expect(sqlite.prepare(`SELECT id FROM nen_columns WHERE id = ?`).get(draft2.id)).toEqual({ id: draft2.id });
        expect(sqlite.prepare(`SELECT source_column_id FROM nen_columns WHERE id = ?`).get(child2.id)).toEqual({
          source_column_id: draft2.id,
        });
        expect(
          sqlite.prepare(`SELECT COUNT(*) AS n FROM media_usages WHERE ref_kind = 'nen_column' AND ref_id = ?`).get(draft2.id),
        ).toEqual({ n: 1 });
        expect(
          sqlite.prepare(`SELECT COUNT(*) AS n FROM nen_column_read_events WHERE column_id = ?`).get(draft2.id),
        ).toEqual({ n: 1 });
      } finally {
        spy.mockRestore();
      }
    }
  });

  test('同じコラムを連続して二重削除しても 2 回目は 404 になり監査記録は重複しない', async () => {
    const draft = await createDraft('二重削除テスト', 'double-delete');
    seedMediaUsage(draft.id, 'media-double');

    const first = await request('DELETE', `/api/nen-campaigns/columns/${draft.id}?lineAccountId=${ACCOUNT_A}`);
    expect(first.status).toBe(200);
    const second = await request('DELETE', `/api/nen-campaigns/columns/${draft.id}?lineAccountId=${ACCOUNT_A}`);
    expect(second.status).toBe(404);
    expect(await second.json()).toMatchObject({ success: false, code: 'column_not_found' });
    expect(
      sqlite.prepare(`SELECT COUNT(*) AS n FROM audit_events WHERE action = 'nen.column.delete' AND target_id = ? AND result = 'success'`).get(draft.id),
    ).toEqual({ n: 1 });
  });

  test('同じコラムを同時に削除したとき、両方とも事前確認を通過しても片方だけ 200 でもう片方は 404 になり監査記録は 1 件だけ残る', async () => {
    const draft = await createDraft('同時削除テスト', 'concurrent-delete');
    const child = await createDraft('同時削除子', 'concurrent-delete-child');
    sqlite.prepare(`UPDATE nen_columns SET source_column_id = ? WHERE id = ?`).run(draft.id, child.id);
    seedMediaUsage(draft.id, 'media-concurrent');

    // 2 つの DELETE が両方とも事前確認の SELECT を通過してから db.batch へ入るよう同期する
    const originalBatch = db.batch.bind(db);
    let arrived = 0;
    let releaseBarrier!: () => void;
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    const spy = vi.spyOn(db, 'batch').mockImplementation(async (statements) => {
      arrived += 1;
      if (arrived === 2) releaseBarrier();
      await barrier;
      return originalBatch(statements);
    });
    try {
      const [res1, res2] = await Promise.all([
        request('DELETE', `/api/nen-campaigns/columns/${draft.id}?lineAccountId=${ACCOUNT_A}`),
        request('DELETE', `/api/nen-campaigns/columns/${draft.id}?lineAccountId=${ACCOUNT_A}`),
      ]);
      const statuses = [res1.status, res2.status].sort((a, b) => a - b);
      expect(statuses).toEqual([200, 404]);
      expect(sqlite.prepare(`SELECT id FROM nen_columns WHERE id = ?`).get(draft.id)).toBeUndefined();
      expect(sqlite.prepare(`SELECT source_column_id FROM nen_columns WHERE id = ?`).get(child.id)).toEqual({
        source_column_id: null,
      });
      expect(
        sqlite.prepare(`SELECT COUNT(*) AS n FROM media_usages WHERE ref_kind = 'nen_column' AND ref_id = ?`).get(draft.id),
      ).toEqual({ n: 0 });
      expect(
        sqlite.prepare(`SELECT COUNT(*) AS n FROM audit_events WHERE action = 'nen.column.delete' AND target_id = ? AND result = 'success'`).get(draft.id),
      ).toEqual({ n: 1 });
    } finally {
      spy.mockRestore();
    }
  });

  test('batch のエラー文に印が含まれない環境でも 404・409・500 の判定が変わらない', async () => {
    seedColumnDeliveryFixture();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const originalBatch = db.batch.bind(db);
    // D1 が詳細を伏せた汎用エラーだけ返す状況を模擬する
    const opaqueBatch = async <T = unknown>(statements: D1PreparedStatement[]) => {
      try {
        return await originalBatch<T>(statements);
      } catch {
        throw new Error('D1_ERROR');
      }
    };
    const spy = vi.spyOn(db, 'batch').mockImplementation(opaqueBatch as typeof db.batch);
    try {
      // 1) 404: 同時削除の敗者・削除済み列への既読記録はエラー文に頼らず 404 になる
      const draft404 = await createDraft('汎用エラー404', 'opaque-404');
      let arrived = 0;
      let release!: () => void;
      const barrier = new Promise<void>((resolve) => {
        release = resolve;
      });
      spy.mockImplementation(async (statements) => {
        arrived += 1;
        if (arrived === 2) release();
        await barrier;
        return opaqueBatch(statements);
      });
      const [delA, delB] = await Promise.all([
        request('DELETE', `/api/nen-campaigns/columns/${draft404.id}?lineAccountId=${ACCOUNT_A}`),
        request('DELETE', `/api/nen-campaigns/columns/${draft404.id}?lineAccountId=${ACCOUNT_A}`),
      ]);
      expect([delA.status, delB.status].sort((a, b) => a - b)).toEqual([200, 404]);
      expect(
        sqlite.prepare(`SELECT COUNT(*) AS n FROM audit_events WHERE action = 'nen.column.delete' AND target_id = ? AND result = 'success'`).get(draft404.id),
      ).toEqual({ n: 1 });

      spy.mockImplementation(opaqueBatch as typeof db.batch);
      const readOnDeleted = await request('POST', `/api/nen-campaigns/columns/${draft404.id}/read-events`, {
        lineAccountId: ACCOUNT_A,
        friendId: 'friend-1',
        eventKind: 'opened',
        idempotencyKey: 'opaque-read-404',
      });
      expect(readOnDeleted.status).toBe(404);
      expect(await readOnDeleted.json()).toMatchObject({ success: false, code: 'column_or_friend_not_found' });

      // 2) 409: 事前確認後に既読が入った削除もエラー文に頼らず 409 になり、関連行を壊さない
      const draft409 = await createDraft('汎用エラー409', 'opaque-409');
      const child409 = await createDraft('汎用エラー409子', 'opaque-409-child');
      sqlite.prepare(`UPDATE nen_columns SET source_column_id = ? WHERE id = ?`).run(draft409.id, child409.id);
      seedMediaUsage(draft409.id, 'media-opaque-409');
      let interleaved = false;
      spy.mockImplementation(async (statements) => {
        if (!interleaved) {
          interleaved = true;
          sqlite.prepare(
            `INSERT INTO nen_column_read_events (id, line_account_id, column_id, friend_id, event_kind, idempotency_key, occurred_at, created_at)
             VALUES ('read-opaque-409', ?, ?, 'friend-1', 'opened', 'opaque-idem-409', '2026-09-01T00:00:00.000Z', '2026-09-01T00:00:00.000Z')`,
          ).run(ACCOUNT_A, draft409.id);
        }
        return opaqueBatch(statements);
      });
      const del409 = await request('DELETE', `/api/nen-campaigns/columns/${draft409.id}?lineAccountId=${ACCOUNT_A}`);
      expect(del409.status).toBe(409);
      expect(await del409.json()).toMatchObject({ success: false, code: 'column_not_draft' });
      expect(sqlite.prepare(`SELECT id FROM nen_columns WHERE id = ?`).get(draft409.id)).toEqual({ id: draft409.id });
      expect(sqlite.prepare(`SELECT source_column_id FROM nen_columns WHERE id = ?`).get(child409.id)).toEqual({
        source_column_id: draft409.id,
      });
      expect(
        sqlite.prepare(`SELECT COUNT(*) AS n FROM media_usages WHERE ref_kind = 'nen_column' AND ref_id = ?`).get(draft409.id),
      ).toEqual({ n: 1 });
      expect(
        sqlite.prepare(`SELECT COUNT(*) AS n FROM audit_events WHERE action = 'nen.column.delete' AND target_id = ?`).get(draft409.id),
      ).toEqual({ n: 0 });

      // 3) 500: 片づけ失敗や既読書込みの汎用 D1_ERROR は 404/409 に誤分類されず 500 になり、ロールバックと失敗記録が残る
      spy.mockImplementation(opaqueBatch as typeof db.batch);
      const draft500 = await createDraft('汎用エラー500', 'opaque-500');
      const child500 = await createDraft('汎用エラー500子', 'opaque-500-child');
      sqlite.prepare(`UPDATE nen_columns SET source_column_id = ? WHERE id = ?`).run(draft500.id, child500.id);
      seedMediaUsage(draft500.id, 'media-opaque-500');
      sqlite.exec(
        `CREATE TRIGGER fail_opaque_media_delete BEFORE DELETE ON media_usages
          WHEN OLD.ref_kind = 'nen_column' AND OLD.ref_id = '${draft500.id}'
          BEGIN SELECT RAISE(ABORT, 'hidden_storage_error'); END;`,
      );
      const del500 = await request('DELETE', `/api/nen-campaigns/columns/${draft500.id}?lineAccountId=${ACCOUNT_A}`);
      expect(del500.status).toBe(500);
      expect(sqlite.prepare(`SELECT id FROM nen_columns WHERE id = ?`).get(draft500.id)).toEqual({ id: draft500.id });
      expect(sqlite.prepare(`SELECT source_column_id FROM nen_columns WHERE id = ?`).get(child500.id)).toEqual({
        source_column_id: draft500.id,
      });
      expect(
        sqlite.prepare(`SELECT COUNT(*) AS n FROM media_usages WHERE ref_kind = 'nen_column' AND ref_id = ?`).get(draft500.id),
      ).toEqual({ n: 1 });
      expect(
        sqlite.prepare(`SELECT COUNT(*) AS n FROM audit_events WHERE action = 'nen.column.delete' AND target_id = ? AND result = 'failed'`).get(draft500.id),
      ).toEqual({ n: 1 });
      expect(errorSpy.mock.calls.map(([raw]) => JSON.parse(String(raw)).code)).toContain('nen_column.delete_failed');
      sqlite.exec(`DROP TRIGGER fail_opaque_media_delete`);

      spy.mockRejectedValueOnce(new Error('D1_ERROR'));
      const read500 = await request('POST', `/api/nen-campaigns/columns/${draft500.id}/read-events`, {
        lineAccountId: ACCOUNT_A,
        friendId: 'friend-1',
        eventKind: 'opened',
        idempotencyKey: 'opaque-read-500',
      });
      expect(read500.status).toBe(500);
    } finally {
      spy.mockRestore();
      errorSpy.mockRestore();
    }
  });
});
