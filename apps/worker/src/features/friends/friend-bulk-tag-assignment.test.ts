import { Hono } from 'hono';
import type { Env } from '../../worker-env';
import { friendBulkRuns } from '../../routes/friend-bulk-runs';
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import { createFriendBulkRun, getFriendBulkRunDetail } from '@line-crm/db';
import { createTestD1, insertFriend, type SqliteD1 } from '../../test-utils/d1-sqlite';
import { createFriendBulkUndoRun, previewFriendBulkRun, processFriendBulkRun, startFriendBulkRun } from './friend-bulk-runs';

const NOW = '2026-12-11T10:00:00.000Z';
const staff = { id: 'env-owner', name: '管理者', role: 'owner' as const, readOnly: false, tenantId: DEFAULT_TENANT_ID };
const selection = { kind: 'explicit' as const, friendIds: ['friend-1', 'friend-2'] };
const operation = { kind: 'add_tag' as const, tagId: 'tag-1' };

let testDb: SqliteD1;
beforeEach(() => {
  testDb = createTestD1();
  for (const id of ['account-1', 'account-2']) {
    testDb.raw.prepare(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id)
      VALUES (?, ?, ?, '', '', 1, ?)`).run(id, id, id, DEFAULT_TENANT_ID);
  }
  insertFriend(testDb.raw, 'friend-1', { line_account_id: 'account-1', is_following: 1 });
  insertFriend(testDb.raw, 'friend-2', { line_account_id: 'account-1', is_following: 1 });
  insertFriend(testDb.raw, 'friend-other', { line_account_id: 'account-2', is_following: 1 });
  testDb.raw.prepare(`INSERT INTO tags (id, name, line_account_id) VALUES ('tag-1', '来店', 'account-1')`).run();
});

const changes = [
  ['手動不可', `UPDATE tags SET manual_assignment_allowed = 0`, 'このタグは手動で付けられません'],
  ['保管済み', `UPDATE tags SET status = 'archived'`, '保管済みのタグは付けられません'],
  ['ランク', `INSERT INTO member_rank_tiers (id, account_id, sort, name, threshold, tag_id) VALUES ('tier-1', 'account-1', 0, '会員', 0, 'tag-1')`, '会員ランクのタグは自動で管理します'],
  ['他店', `UPDATE tags SET line_account_id = 'account-2'`, '付けられるタグが見つかりません'],
] as const;

describe('一括タグ付与の手動境界', () => {
  it('選んだ友だちが既に存在しない場合はタグの拒否と混ぜず422で返す', async () => {
    await expect(startFriendBulkRun(testDb.db, staff, {
      selection: { kind: 'explicit', friendIds: ['deleted-friend'] }, operation,
      idempotencyKey: crypto.randomUUID(), now: NOW,
    })).rejects.toMatchObject({ status: 422, code: 'no_targets' });
    expect(testDb.raw.prepare('SELECT * FROM friend_bulk_runs').all()).toEqual([]);
  });

  it('HTTPの下見で拒否人数と理由を返し、直接作成は404で同じ理由を返す', async () => {
    testDb.raw.exec('UPDATE tags SET manual_assignment_allowed = 0');
    const app = new Hono<Env>();
    app.use('*', async (c, next) => { c.set('staff', staff); await next(); });
    app.route('/', friendBulkRuns);
    const request = (path: string) => app.request(path, { method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({ selection, operation }) }, { DB: testDb.db });
    const preview = await request('/api/friends/bulk-runs/preview');
    expect(preview.status).toBe(200);
    const rejected = { excludedCount: 2, exclusions: [{ reason: 'このタグは手動で付けられません', count: 2 }] };
    expect(await preview.json()).toMatchObject({ success: true, data: { targetCount: 0, ...rejected } });
    const create = await request('/api/friends/bulk-runs');
    expect(create.status).toBe(404);
    expect(await create.json()).toMatchObject({ success: false, code: 'tag_not_assignable', ...rejected });
  });

  it.each(changes)('%sは人数と理由を返し、直接の実行も404で断る', async (_label, sql, reason) => {
    testDb.raw.exec(sql);
    const preview = await previewFriendBulkRun(testDb.db, staff, selection, operation);
    expect(preview.preview).toMatchObject({ selectedCount: 2, targetCount: 0, excludedCount: 2,
      exclusions: [{ reason, count: 2 }] });
    await expect(startFriendBulkRun(testDb.db, staff, { selection, operation, idempotencyKey: crypto.randomUUID(), now: NOW }))
      .rejects.toMatchObject({ status: 404, rejection: { excludedCount: 2, exclusions: [{ reason, count: 2 }] } });
    expect(testDb.raw.prepare('SELECT * FROM friend_tags').all()).toEqual([]);
    expect(testDb.raw.prepare('SELECT * FROM friend_bulk_runs').all()).toEqual([]);
  });

  it('他店の対象だけを除外して、付けられる友だちだけに付ける', async () => {
    const mixed = { kind: 'explicit', friendIds: ['friend-1', 'friend-other'] };
    const preview = await previewFriendBulkRun(testDb.db, staff, mixed, operation);
    expect(preview.preview).toMatchObject({ targetCount: 1, excludedCount: 1,
      exclusions: [{ reason: '付けられるタグが見つかりません', count: 1 }] });
    const created = await startFriendBulkRun(testDb.db, staff, { selection: mixed, operation, idempotencyKey: crypto.randomUUID(), now: NOW });
    await processFriendBulkRun(testDb.db, created.run.id, { now: NOW });
    expect(testDb.raw.prepare('SELECT friend_id, tag_id FROM friend_tags').all()).toEqual([{ friend_id: 'friend-1', tag_id: 'tag-1' }]);
  });

  it.each(changes)('受付後に%sになっても付けず、確定失敗の件数と理由を残す', async (_label, sql, reason) => {
    const created = await startFriendBulkRun(testDb.db, staff, { selection, operation, idempotencyKey: crypto.randomUUID(), now: NOW });
    testDb.raw.exec(sql);
    await processFriendBulkRun(testDb.db, created.run.id, { now: NOW });
    const detail = await getFriendBulkRunDetail(testDb.db, created.run.id, DEFAULT_TENANT_ID);
    expect(detail).toMatchObject({ successCount: 0, permanentFailureCount: 2, temporaryFailureCount: 0 });
    expect(detail?.items).toHaveLength(2);
    expect(detail?.items.every(item => item.status === 'permanent_failure' && item.errorMessage === reason)).toBe(true);
    expect(testDb.raw.prepare('SELECT * FROM friend_tags').all()).toEqual([]);
  });

  it('別統括のタグは設定を漏らさず、存在しないタグと同じ理由で断る', async () => {
    testDb.raw.exec(`UPDATE line_accounts SET tenant_id = 'other-tenant' WHERE id = 'account-2';
      UPDATE tags SET line_account_id = 'account-2', manual_assignment_allowed = 0`);
    const result = await previewFriendBulkRun(testDb.db, staff, selection, operation);
    const missing = await previewFriendBulkRun(testDb.db, staff, selection, { ...operation, tagId: 'missing' });
    expect(result.preview).toEqual(missing.preview);
    expect(result.preview).toMatchObject({ targetCount: 0, excludedCount: 2,
      exclusions: [{ reason: '付けられるタグが見つかりません', count: 2 }] });
  });

  it('所属なしの共通タグは単体APIと同じく店舗の友だちに付けられる', async () => {
    testDb.raw.exec('UPDATE tags SET line_account_id = NULL');
    const created = await startFriendBulkRun(testDb.db, staff, { selection, operation, idempotencyKey: crypto.randomUUID(), now: NOW });
    await processFriendBulkRun(testDb.db, created.run.id, { now: NOW });
    expect(testDb.raw.prepare('SELECT COUNT(*) AS n FROM friend_tags').get()).toEqual({ n: 2 });
  });

  it('解除の取り消しからも付けられなくなったタグを戻さない', async () => {
    testDb.raw.exec(`INSERT INTO friend_tags (friend_id, tag_id) VALUES ('friend-1', 'tag-1')`);
    const created = await startFriendBulkRun(testDb.db, staff, { selection: { kind: 'explicit', friendIds: ['friend-1'] },
      operation: { kind: 'remove_tag', tagId: 'tag-1' }, idempotencyKey: crypto.randomUUID(), now: NOW });
    await processFriendBulkRun(testDb.db, created.run.id, { now: NOW });
    testDb.raw.exec('UPDATE tags SET manual_assignment_allowed = 0');
    const undo = await createFriendBulkUndoRun(testDb.db, staff, created.run.id, crypto.randomUUID(), NOW);
    await processFriendBulkRun(testDb.db, undo.run.id, { now: NOW });
    const detail = await getFriendBulkRunDetail(testDb.db, undo.run.id, DEFAULT_TENANT_ID);
    expect(detail).toMatchObject({ permanentFailureCount: 1, temporaryFailureCount: 0 });
    expect(testDb.raw.prepare('SELECT * FROM friend_tags').all()).toEqual([]);
  });

  it('古い受付の対象に他店の友だちが混じっても実行時に断る', async () => {
    const created = await createFriendBulkRun(testDb.db, { tenantId: DEFAULT_TENANT_ID, createdBy: staff.id, selection,
      operation, targets: [{ friendId: 'friend-1', lineAccountId: 'account-1' }, { friendId: 'friend-other', lineAccountId: 'account-2' }],
      excludedCount: 0, reversible: true, idempotencyKey: crypto.randomUUID(), now: NOW });
    await processFriendBulkRun(testDb.db, created.run.id, { now: NOW });
    const detail = await getFriendBulkRunDetail(testDb.db, created.run.id, DEFAULT_TENANT_ID);
    expect(detail).toMatchObject({ successCount: 1, permanentFailureCount: 1 });
    expect(testDb.raw.prepare('SELECT friend_id FROM friend_tags').all()).toEqual([{ friend_id: 'friend-1' }]);
  });
});

describe('一括解除で取り消せるかを正しく案内する', () => {
  it.each([
    ['自動専用', 'UPDATE tags SET manual_assignment_allowed = 0'],
    ['保管済み', "UPDATE tags SET status = 'archived'"],
  ])('%sのタグを外すときは取り消せない確認を必須にし、取り消し実行を作らない', async (_label, sql) => {
    testDb.raw.exec(sql);
    testDb.raw.exec("INSERT INTO friend_tags (friend_id, tag_id) VALUES ('friend-1', 'tag-1'), ('friend-2', 'tag-1')");
    const remove = { kind: 'remove_tag' as const, tagId: 'tag-1' };
    const result = await previewFriendBulkRun(testDb.db, staff, selection, remove);
    expect(result.preview).toMatchObject({ targetCount: 2, reversible: false });
    await expect(startFriendBulkRun(testDb.db, staff, { selection, operation: remove, idempotencyKey: crypto.randomUUID(), now: NOW }))
      .rejects.toMatchObject({ code: 'confirmation_required', status: 428 });
    expect(testDb.raw.prepare('SELECT COUNT(*) AS n FROM friend_tags').get()).toEqual({ n: 2 });
    expect(testDb.raw.prepare('SELECT * FROM friend_bulk_runs').all()).toEqual([]);
    const created = await startFriendBulkRun(testDb.db, staff, { selection, operation: remove,
      idempotencyKey: crypto.randomUUID(), confirmIrreversible: true, now: NOW });
    expect(created.run.reversible).toBe(false);
    await processFriendBulkRun(testDb.db, created.run.id, { now: NOW });
    expect(testDb.raw.prepare('SELECT * FROM friend_tags').all()).toEqual([]);
    await expect(createFriendBulkUndoRun(testDb.db, staff, created.run.id, crypto.randomUUID(), NOW))
      .rejects.toMatchObject({ code: 'undo_not_supported', status: 409 });
  });

  it('使用中で手動付与できるタグの解除は、従来どおり確認なしで実行し取り消せる', async () => {
    testDb.raw.exec("INSERT INTO friend_tags (friend_id, tag_id) VALUES ('friend-1', 'tag-1'), ('friend-2', 'tag-1')");
    const remove = { kind: 'remove_tag' as const, tagId: 'tag-1' };
    const result = await previewFriendBulkRun(testDb.db, staff, selection, remove);
    expect(result.preview.reversible).toBe(true);
    const created = await startFriendBulkRun(testDb.db, staff, { selection, operation: remove, idempotencyKey: crypto.randomUUID(), now: NOW });
    await processFriendBulkRun(testDb.db, created.run.id, { now: NOW });
    const undo = await createFriendBulkUndoRun(testDb.db, staff, created.run.id, crypto.randomUUID(), NOW);
    await processFriendBulkRun(testDb.db, undo.run.id, { now: NOW });
    expect(testDb.raw.prepare('SELECT COUNT(*) AS n FROM friend_tags').get()).toEqual({ n: 2 });
  });
});
