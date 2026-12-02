import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { NenColumnQueueConflictError, queueColumnDelivery } from './nen-engagement.js';

let testDb: SqliteD1;

function seedAccountAndColumn(friendCount: number) {
  testDb.raw.prepare(
    `INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret)
     VALUES ('account-a', 'ch-a', '本店', 'token', 'secret')`,
  ).run();
  testDb.raw.prepare(
    `INSERT INTO nen_campaign_settings (campaign_key, label, category, title, body_text, is_enabled, created_at, updated_at)
     VALUES ('column', 'NENコラム', 'column', '見出し', '本文', 1, '2026-01-01', '2026-01-01')`,
  ).run();
  testDb.raw.prepare(
    `INSERT INTO nen_columns (id, slug, title, excerpt, intro_text, article_url, delivery_status, line_account_id, target_mode, created_at, updated_at)
     VALUES ('column-1', 'column-1', '歯みがきのコツ', '概要', '紹介文', 'https://example.com/a', 'draft', 'account-a', 'all', '2026-08-28 00:00:00', '2026-08-28 00:00:00')`,
  ).run();
  const insertFriend = testDb.raw.prepare(
    `INSERT INTO friends (id, line_user_id, display_name, line_account_id, is_following, created_at, updated_at)
     VALUES (?, ?, ?, 'account-a', 1, '2026-01-01', '2026-01-01')`,
  );
  for (let i = 0; i < friendCount; i += 1) {
    insertFriend.run(`friend-${i}`, `U-friend-${i}`, `友だち ${i}`);
  }
}

beforeEach(() => {
  testDb = createTestD1();
});

afterEach(() => {
  testDb.raw.close();
});

describe('コラム配信予約のまとめ書き(点検 #512 の中1)', () => {
  it('250人でも1回の batch（100件ずつ3チャンク）で予約し、件数と状態を更新する', async () => {
    seedAccountAndColumn(250);
    const batchSpy = vi.spyOn(testDb.db, 'batch');
    const prepareSpy = vi.spyOn(testDb.db, 'prepare');

    const queued = await queueColumnDelivery(testDb.db, 'column-1', 'account-a', '2026-09-08 10:00:00');

    expect(queued).toBe(250);
    expect(batchSpy).toHaveBeenCalledTimes(1);
    const insertSqls = prepareSpy.mock.calls
      .map((call) => String(call[0]))
      .filter((sql) => sql.includes('INSERT OR IGNORE INTO nen_delivery_jobs'));
    expect(insertSqls).toHaveLength(3);
    expect(testDb.raw.prepare('SELECT COUNT(*) AS n FROM nen_delivery_jobs').get()).toEqual({ n: 250 });
    expect(testDb.raw.prepare(`SELECT delivery_status FROM nen_columns WHERE id = 'column-1'`).get()).toEqual({
      delivery_status: 'queued',
    });
  });

  it('対象がいなければ仕事を作らず scheduled に更新する', async () => {
    seedAccountAndColumn(0);
    const queued = await queueColumnDelivery(testDb.db, 'column-1', 'account-a', '2026-09-08 10:00:00');
    expect(queued).toBe(0);
    expect(testDb.raw.prepare('SELECT COUNT(*) AS n FROM nen_delivery_jobs').get()).toEqual({ n: 0 });
    expect(testDb.raw.prepare(`SELECT delivery_status FROM nen_columns WHERE id = 'column-1'`).get()).toEqual({
      delivery_status: 'scheduled',
    });
  });

  it('2回目の予約は重複せず 0 件になる(INSERT OR IGNORE)', async () => {
    seedAccountAndColumn(3);
    expect(await queueColumnDelivery(testDb.db, 'column-1', 'account-a', '2026-09-08 10:00:00')).toBe(3);
    expect(await queueColumnDelivery(testDb.db, 'column-1', 'account-a', '2026-09-08 10:00:00')).toBe(0);
    expect(testDb.raw.prepare('SELECT COUNT(*) AS n FROM nen_delivery_jobs').get()).toEqual({ n: 3 });
  });

  it('読み込み後にコラムが削除されたら batch 内で止め、仕事を1件も作らない', async () => {
    seedAccountAndColumn(3);
    const originalBatch = testDb.db.batch.bind(testDb.db);
    let deleted = false;
    const spy = vi.spyOn(testDb.db, 'batch').mockImplementation(async (statements) => {
      if (!deleted) {
        deleted = true;
        testDb.raw.prepare(`DELETE FROM nen_columns WHERE id = 'column-1'`).run();
      }
      return originalBatch(statements);
    });
    try {
      await expect(
        queueColumnDelivery(testDb.db, 'column-1', 'account-a', '2026-09-08 10:00:00'),
      ).rejects.toMatchObject({ name: 'NenColumnQueueConflictError', code: 'column_not_found', status: 404 });
      expect(deleted).toBe(true);
      expect(testDb.raw.prepare('SELECT COUNT(*) AS n FROM nen_delivery_jobs').get()).toEqual({ n: 0 });
    } finally {
      spy.mockRestore();
    }
  });

  it('読み込み後にコラムが編集・状態変更されたら batch 内で止め、仕事を1件も作らない', async () => {
    seedAccountAndColumn(3);
    const originalBatch = testDb.db.batch.bind(testDb.db);
    let updated = false;
    const spy = vi.spyOn(testDb.db, 'batch').mockImplementation(async (statements) => {
      if (!updated) {
        updated = true;
        testDb.raw.prepare(`UPDATE nen_columns SET title = '別の題', updated_at = '2026-08-28 00:00:01' WHERE id = 'column-1'`).run();
      }
      return originalBatch(statements);
    });
    try {
      const error = await queueColumnDelivery(testDb.db, 'column-1', 'account-a', '2026-09-08 10:00:00')
        .catch((caught) => caught);
      expect(error).toBeInstanceOf(NenColumnQueueConflictError);
      expect(error).toMatchObject({ code: 'version_conflict', status: 409 });
      expect(updated).toBe(true);
      expect(testDb.raw.prepare('SELECT COUNT(*) AS n FROM nen_delivery_jobs').get()).toEqual({ n: 0 });
    } finally {
      spy.mockRestore();
    }
  });
});
