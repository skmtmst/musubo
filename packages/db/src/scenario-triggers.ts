import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import { sqlIdSet } from './id-queries.js';
import { tenantOfAccountSql } from './scenarios/index.js';

/*
 * シナリオの開始のきっかけ。
 *
 * シナリオごとに複数のきっかけを持てる。
 * 読み取りは scenario_triggers に統一し、互換用の古い列では判断しない。
 * 複数の保存先を見比べると、片方だけ変更したときに結果がずれる。
 */
export type ScenarioTriggerKind = 'friend_add' | 'tag_added' | 'form_answer' | 'booking_confirmed';

export interface ScenarioTrigger {
  id: string;
  scenario_id: string;
  kind: ScenarioTriggerKind;
  /** kind が 'tag_added' のときだけ入る。 */
  tag_id: string | null;
  created_at: string;
}

/**
 * 友だち追加で始まるシナリオのIDを返す。
 *
 * 停止中（is_active = 0）は外す。きっかけがあっても止めているのだから、
 * 始めてはいけない。
 */
export async function getFriendAddScenarioIds(db: D1Database): Promise<string[]> {
  const rows = await db
    .prepare(
      `SELECT st.scenario_id
         FROM scenario_triggers st
         JOIN scenarios s ON s.id = st.scenario_id
        WHERE st.kind = 'friend_add' AND s.is_active = 1`,
    )
    .all<{ scenario_id: string }>();
  return (rows.results ?? []).map((r) => r.scenario_id);
}

/** そのタグが付いたときに始まるシナリオのIDを返す。 */
export async function getTagAddedScenarioIds(
  db: D1Database,
  tagId: string,
): Promise<string[]> {
  const rows = await db
    .prepare(
      `SELECT st.scenario_id
         FROM scenario_triggers st
         JOIN scenarios s ON s.id = st.scenario_id
        WHERE st.kind = 'tag_added' AND st.tag_id = ? AND s.is_active = 1`,
    )
    .bind(tagId)
    .all<{ scenario_id: string }>();
  return (rows.results ?? []).map((r) => r.scenario_id);
}

/**
 * そのタグが付いたときに始まる、指定アカウント向けのシナリオのIDだけを返す。
 *
 * 共通タグ（所属なし）はどのアカウントの友だちにも付けられるが、始めてよいのは
 * 友だちと同じアカウントのシナリオと、全体共通（所属なし）のシナリオだけ。
 * 別組織のシナリオが同じ共通タグをきっかけにしていても、ここで混ぜない。
 * 全体共通は友だち追加のきっかけと同じく「どの組織にも流れる」設計なので保つ。
 * ただし共通のシナリオは既定統括の物なので、別の統括のタグでは始めない。
 * 停止中は従来どおり外す。
 */
export async function getTagAddedScenarioIdsForAccount(
  db: D1Database,
  tagId: string,
  lineAccountId: string | null,
): Promise<string[]> {
  const rows = await db
    .prepare(
      `SELECT st.scenario_id
         FROM scenario_triggers st
         JOIN scenarios s ON s.id = st.scenario_id
        WHERE st.kind = 'tag_added' AND st.tag_id = ?
          AND s.is_active = 1
          AND (s.line_account_id = ? OR (s.line_account_id IS NULL
            AND EXISTS (SELECT 1 FROM tags t WHERE t.id = st.tag_id AND ${tenantOfAccountSql('t.line_account_id')} = '${DEFAULT_TENANT_ID}')))`,
    )
    .bind(tagId, lineAccountId)
    .all<{ scenario_id: string }>();
  return (rows.results ?? []).map((r) => r.scenario_id);
}

/**
 * タグのどれかが付いたら、この店の友だちが実際に始まるシナリオ。
 * 店の範囲は getTagAddedScenarioIdsForAccount と同じ。公開した版が無いものは登録されないので含めない。
 */
export async function listTagStartedScenarios(
  db: D1Database,
  tagIds: readonly string[],
  lineAccountId: string,
): Promise<Array<{ id: string; name: string; line_account_id: string | null }>> {
  const tags = sqlIdSet(tagIds);
  const rows = await db
    .prepare(
      `SELECT s.id, s.name, s.line_account_id
         FROM scenarios s
         JOIN scenario_versions sv ON sv.id = s.current_published_version_id AND sv.status = 'published'
        WHERE s.is_active = 1
          AND EXISTS (SELECT 1 FROM scenario_triggers st
            WHERE st.scenario_id = s.id AND st.kind = 'tag_added' AND st.tag_id IN (${tags.sql})
              AND (s.line_account_id = ? OR (s.line_account_id IS NULL
                AND EXISTS (SELECT 1 FROM tags t WHERE t.id = st.tag_id AND ${tenantOfAccountSql('t.line_account_id')} = '${DEFAULT_TENANT_ID}'))))
        ORDER BY s.name, s.id`,
    )
    .bind(...tags.binds, lineAccountId)
    .all<{ id: string; name: string; line_account_id: string | null }>();
  return rows.results;
}

/** 1本のシナリオに付いているきっかけを全部返す。画面用。 */
export async function getScenarioTriggers(
  db: D1Database,
  scenarioId: string,
): Promise<ScenarioTrigger[]> {
  const rows = await db
    .prepare(
      `SELECT id, scenario_id, kind, tag_id, created_at
         FROM scenario_triggers WHERE scenario_id = ?
        ORDER BY kind ASC, created_at ASC`,
    )
    .bind(scenarioId)
    .all<ScenarioTrigger>();
  return rows.results ?? [];
}

/**
 * きっかけを1つ足す。
 *
 * 同じものが既にあれば何もしない（部分UNIQUE索引が弾く）。二重に登録
 * できてしまうと、友だち追加のたびに同じシナリオを2回開始しようとする。
 */
export async function addScenarioTrigger(
  db: D1Database,
  scenarioId: string,
  kind: ScenarioTriggerKind,
  tagId: string | null,
): Promise<void> {
  await db.batch([
    db.prepare(
      `INSERT OR IGNORE INTO scenario_triggers (id, scenario_id, kind, tag_id)
       VALUES (?, ?, ?, ?)`,
    )
    .bind(crypto.randomUUID(), scenarioId, kind, kind === 'tag_added' ? tagId : null),
    db.prepare('UPDATE scenarios SET content_revision = content_revision + 1 WHERE id = ? AND changes() > 0').bind(scenarioId),
  ]);
}

export async function removeScenarioTrigger(
  db: D1Database,
  scenarioId: string,
  triggerId: string,
): Promise<void> {
  await db.batch([
    db.prepare(`DELETE FROM scenario_triggers WHERE id = ? AND scenario_id = ?`).bind(triggerId, scenarioId),
    db.prepare('UPDATE scenarios SET content_revision = content_revision + 1 WHERE id = ? AND changes() > 0').bind(scenarioId),
  ]);
}
