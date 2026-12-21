import { jstNow, nextVersionToken } from '@line-crm/db';
import { logger } from '@line-crm/shared/server';
import { buildDefaultColumnIntro, isNenQuietHours, nenQuietHoursResumeAt } from './nen-engagement.js';
import { isNenColumnSlugConflict, type NenColumnUpdateInput } from './nen-column-contract.js';

export class NenColumnOperationError extends Error {
  constructor(public readonly code: string, message: string, public readonly status: 400 | 404 | 409 = 400) {
    super(message);
    this.name = 'NenColumnOperationError';
  }
}

export const NEN_COLUMN_DELETABLE_EXISTS_SQL = `EXISTS (
  SELECT 1 FROM nen_columns target
   WHERE target.id = ?
     AND target.line_account_id = ?
     AND target.delivery_status = 'draft'
     AND NOT EXISTS (SELECT 1 FROM nen_column_read_events WHERE column_id = target.id)
     AND NOT EXISTS (SELECT 1 FROM nen_delivery_jobs WHERE campaign_key = 'column' AND source_key = 'column:' || target.id)
)`;

export async function previewNenColumnAudience(
  db: D1Database,
  input: { lineAccountId: string; targetMode: 'all' | 'tag'; targetTagId: string | null },
) {
  if (input.targetMode === 'tag' && !input.targetTagId) {
    throw new NenColumnOperationError('target_tag_required', '配信対象のタグを選んでください');
  }
  const row = await db.prepare(
    `SELECT COUNT(*) AS count FROM friends f
      WHERE f.line_account_id = ? AND f.is_following = 1
        AND (? != 'tag' OR EXISTS (
          SELECT 1 FROM friend_tags ft WHERE ft.friend_id = f.id AND ft.tag_id = ?
        ))`,
  ).bind(input.lineAccountId, input.targetMode, input.targetTagId).first<{ count: number }>();
  return { count: Number(row?.count ?? 0), targetMode: input.targetMode, targetTagId: input.targetTagId };
}

export async function duplicateNenColumn(
  db: D1Database,
  input: {
    id: string;
    lineAccountId: string;
    /**
     * 呼び出し側が振った要求キー。応答消失後の再送・二重押しで
     * 同じ複製へ戻すため、複製行の主キーとして使う。省略時は採番する。
     */
    newId?: string;
  },
) {
  const id = input.newId ?? crypto.randomUUID();
  const now = jstNow();
  const slug = `copy-${input.id}-${id.slice(0, 8)}`;
  // 元の存在確認と複製行の作成を 1 文で行い、同時削除との競合で孤立行を作らない。
  const inserted = await db.prepare(
    `INSERT INTO nen_columns
      (id, external_id, slug, title, category, excerpt, intro_text, article_url, image_url,
       published_at, delivery_status, delivery_at, line_account_id, target_mode, target_tag_id,
       completion_event_name, completion_tag_id, source_column_id, created_at, updated_at)
     SELECT ?, NULL, ?, substr(title, 1, 116) || '（複製）', category, excerpt, intro_text,
            article_url, image_url, published_at, 'draft', NULL, ?, target_mode, target_tag_id,
            completion_event_name, completion_tag_id, id, ?, ?
       FROM nen_columns
      WHERE id = ? AND line_account_id = ?`,
  ).bind(id, slug, input.lineAccountId, now, now, input.id, input.lineAccountId).run();
  if ((inserted.meta.changes ?? 0) < 1) {
    throw new NenColumnOperationError('column_not_found', 'コラムが見つかりません', 404);
  }
  return { id, sourceColumnId: input.id };
}

export async function recordNenColumnReadEvent(db: D1Database, input: {
  lineAccountId: string; columnId: string; friendId: string;
  eventKind: 'opened' | 'completed'; idempotencyKey: string; occurredAt?: string;
}) {
  if (!input.idempotencyKey.trim() || input.idempotencyKey.length > 200) {
    throw new NenColumnOperationError('idempotency_key_invalid', '読了イベントの識別子を確認してください');
  }
  if (input.occurredAt !== undefined && !Number.isFinite(Date.parse(input.occurredAt))) {
    throw new NenColumnOperationError('occurred_at_invalid', '読了日時を確認してください');
  }
  const now = jstNow();
  // 存在確認・既読行の追加・読了タグ付与をすべて条件付きの 1 回の batch にまとめ、結果件数で 404 を判定する。
  const statements: D1PreparedStatement[] = [
    db.prepare(
      `SELECT c.completion_tag_id
         FROM nen_columns c
         JOIN friends f ON f.id = ? AND f.line_account_id = c.line_account_id
        WHERE c.id = ? AND c.line_account_id = ?`,
    ).bind(input.friendId, input.columnId, input.lineAccountId),
    db.prepare(
      `INSERT OR IGNORE INTO nen_column_read_events
        (id, line_account_id, column_id, friend_id, event_kind, idempotency_key, occurred_at, created_at)
       SELECT ?, c.line_account_id, c.id, f.id, ?, ?, ?, ?
         FROM nen_columns c
         JOIN friends f ON f.id = ? AND f.line_account_id = c.line_account_id
        WHERE c.id = ? AND c.line_account_id = ?`,
    ).bind(
      crypto.randomUUID(), input.eventKind, input.idempotencyKey.trim(), input.occurredAt ?? now, now,
      input.friendId, input.columnId, input.lineAccountId,
    ),
  ];
  if (input.eventKind === 'completed') {
    statements.push(
      db.prepare(
        `INSERT OR IGNORE INTO friend_tags (friend_id, tag_id, assigned_at)
         SELECT f.id, c.completion_tag_id, ?
           FROM nen_columns c
           JOIN friends f ON f.id = ? AND f.line_account_id = c.line_account_id
          WHERE c.id = ? AND c.line_account_id = ? AND c.completion_tag_id IS NOT NULL`,
      ).bind(now, input.friendId, input.columnId, input.lineAccountId),
    );
  }
  const results = await db.batch(statements);
  const targetRows = (results[0]?.results ?? []) as Array<{ completion_tag_id: string | null }>;
  if (targetRows.length < 1) {
    throw new NenColumnOperationError('column_or_friend_not_found', 'コラムまたは友だちが見つかりません', 404);
  }
  const insertedChanges = Number(results[1]?.meta?.changes ?? 0);
  const completionTagId = targetRows[0]?.completion_tag_id ?? null;
  return { recorded: insertedChanges === 1, tagged: input.eventKind === 'completed' && Boolean(completionTagId) };
}

export async function sendPendingNenDeliveriesNow(
  db: D1Database,
  input: { lineAccountId: string; expectedCount: number; now?: Date },
) {
  if (!Number.isSafeInteger(input.expectedCount) || input.expectedCount < 0) {
    throw new NenColumnOperationError('expected_count_invalid', '画面に表示された配信待ち件数を確認してください');
  }
  const count = await db.prepare(
    `SELECT COUNT(*) AS count FROM nen_delivery_jobs
      WHERE line_account_id = ? AND status = 'pending' AND datetime(scheduled_at) > datetime('now')`,
  ).bind(input.lineAccountId).first<{ count: number }>();
  const actual = Number(count?.count ?? 0);
  if (actual !== input.expectedCount) {
    throw new NenColumnOperationError('pending_count_changed', '配信待ちの件数が変わりました。読み直してください', 409);
  }
  const now = jstNow();
  const result = await db.prepare(
    `UPDATE nen_delivery_jobs SET scheduled_at = ?, updated_at = ?
      WHERE line_account_id = ? AND status = 'pending' AND datetime(scheduled_at) > datetime('now')`,
  ).bind(now, now, input.lineAccountId).run();
  // 要件 -21 §8: 深夜帯の「今すぐ送る」は止めないが、送り先が朝になることを返す。
  // 画面はこの文面で「すぐには届かない」を伝えられる。
  const at = input.now ?? new Date();
  const quiet = isNenQuietHours(at);
  return {
    queued: Number(result.meta.changes ?? 0),
    quietHours: {
      active: quiet,
      resumesAt: quiet ? nenQuietHoursResumeAt(at) : null,
    },
  };
}

export async function updateDraftNenColumn(
  db: D1Database,
  input: { id: string; lineAccountId: string; patch: NenColumnUpdateInput },
) {
  const existing = await db.prepare(
    `SELECT * FROM nen_columns WHERE id = ? AND line_account_id = ?`,
  ).bind(input.id, input.lineAccountId).first<Record<string, unknown>>();
  if (!existing) throw new NenColumnOperationError('column_not_found', 'コラムが見つかりません', 404);
  if (existing.delivery_status !== 'draft') {
    throw new NenColumnOperationError('column_not_draft', '配信予約済み・送信済みのコラムは編集できません', 409);
  }
  const currentUpdatedAt = String(existing.updated_at ?? '');
  if (currentUpdatedAt !== input.patch.expectedUpdatedAt) {
    throw new NenColumnOperationError('version_conflict', 'ほかの人が先にこのコラムを変更しました。画面を読み直して確認してください。', 409);
  }
  const slugTaken = await db.prepare(
    `SELECT id FROM nen_columns WHERE slug = ? AND id != ?`,
  ).bind(input.patch.slug, input.id).first<{ id: string }>();
  if (slugTaken) throw new NenColumnOperationError('column_already_exists', '同じ記事のコラムがすでにあります', 409);

  const oldDefaultIntro = buildDefaultColumnIntro(String(existing.title ?? ''), String(existing.excerpt ?? ''));
  const currentIntro = typeof existing.intro_text === 'string' ? existing.intro_text.trim() : '';
  const nextIntro = !currentIntro || currentIntro === oldDefaultIntro
    ? buildDefaultColumnIntro(input.patch.title, input.patch.excerpt)
    : existing.intro_text;
  const stamped = nextVersionToken(currentUpdatedAt || jstNow());

  let result: D1Result;
  try {
    result = await db.prepare(
      `UPDATE nen_columns
          SET slug = ?, title = ?, category = ?, excerpt = ?, intro_text = ?,
              article_url = ?, image_url = ?, published_at = ?, updated_at = ?
        WHERE id = ? AND line_account_id = ? AND delivery_status = 'draft' AND updated_at = ?`,
    ).bind(
      input.patch.slug, input.patch.title, input.patch.category, input.patch.excerpt, nextIntro,
      input.patch.articleUrl, input.patch.imageUrl, input.patch.publishedAt, stamped,
      input.id, input.lineAccountId, currentUpdatedAt,
    ).run();
  } catch (error) {
    if (isNenColumnSlugConflict(error)) {
      throw new NenColumnOperationError('column_already_exists', '同じ記事のコラムがすでにあります', 409);
    }
    throw error;
  }
  if (!result.meta.changes) {
    throw new NenColumnOperationError('version_conflict', 'ほかの人が先にこのコラムを変更しました。画面を読み直して確認してください。', 409);
  }
  const saved = await db.prepare(
    `SELECT * FROM nen_columns WHERE id = ? AND line_account_id = ?`,
  ).bind(input.id, input.lineAccountId).first<Record<string, unknown>>();
  if (!saved) throw new NenColumnOperationError('column_not_found', 'コラムが見つかりません', 404);
  return saved;
}

export async function deleteDraftNenColumn(
  db: D1Database,
  input: { id: string; lineAccountId: string; auditStatement?: D1PreparedStatement | null },
) {
  const existing = await db.prepare(
    `SELECT id, delivery_status FROM nen_columns WHERE id = ? AND line_account_id = ?`,
  ).bind(input.id, input.lineAccountId).first<{ id: string; delivery_status: string }>();
  if (!existing) throw new NenColumnOperationError('column_not_found', 'コラムが見つかりません', 404);
  if (existing.delivery_status !== 'draft') {
    throw new NenColumnOperationError('column_not_draft', '配信予約済み・送信済みのコラムは削除できません', 409);
  }
  // 全文を同じ削除可能条件で守り、条件不一致時は 0 件のまま安全に終えて meta.changes で 404/409 を判定する。
  const statements: D1PreparedStatement[] = [
    db.prepare(
      `UPDATE nen_columns
          SET source_column_id = NULL
        WHERE source_column_id = ?
          AND ${NEN_COLUMN_DELETABLE_EXISTS_SQL}`,
    ).bind(input.id, input.id, input.lineAccountId),
    db.prepare(
      `DELETE FROM media_usages
        WHERE ref_kind = 'nen_column'
          AND ref_id = ?
          AND ${NEN_COLUMN_DELETABLE_EXISTS_SQL}`,
    ).bind(input.id, input.id, input.lineAccountId),
  ];
  if (input.auditStatement) {
    statements.push(input.auditStatement);
  }
  const deleteStatementIndex = statements.length;
  statements.push(
    db.prepare(
      `DELETE FROM nen_columns
        WHERE id = ?
          AND line_account_id = ?
          AND delivery_status = 'draft'
          AND NOT EXISTS (SELECT 1 FROM nen_column_read_events WHERE column_id = nen_columns.id)
          AND NOT EXISTS (SELECT 1 FROM nen_delivery_jobs WHERE campaign_key = 'column' AND source_key = 'column:' || nen_columns.id)`,
    ).bind(input.id, input.lineAccountId),
  );
  let results: D1Result[];
  try {
    results = await db.batch(statements);
  } catch (error) {
    logger.error('nen_column.delete_failed');
    throw error;
  }
  if ((results[deleteStatementIndex]?.meta?.changes ?? 0) < 1) {
    const stillThere = await db.prepare(
      `SELECT id FROM nen_columns WHERE id = ? AND line_account_id = ?`,
    ).bind(input.id, input.lineAccountId).first<{ id: string }>();
    if (stillThere) {
      throw new NenColumnOperationError('column_not_draft', '配信や閲覧の記録があるコラムは削除できません', 409);
    }
    throw new NenColumnOperationError('column_not_found', 'コラムが見つかりません', 404);
  }
  return { id: input.id };
}
