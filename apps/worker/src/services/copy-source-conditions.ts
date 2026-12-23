import type { D1Database } from '@cloudflare/workers-types';
import type { SegmentCondition } from '@line-crm/shared';
import { getReminderDraftVersion, parseReminderVersionSettings, type InheritedAction } from '@line-crm/db';
import { parseQuestion } from '../features/scenarios/scenario-question/index.js';
import { parseCondition } from './segment-query.js';

/*
 * 複製で保管済みの項目を引き継ぐための根拠を、複製元の行から読む。
 *
 * 呼び出し側が送るのは複製元の ID だけ。条件とアクションの中身はここで DB から読み直すので、
 * 複製元に入っていない保管済みの項目は引き継ぎにならない。
 * 結果は validateConditionReferences の existingConditions と、
 * validateScenarioActionReferences の inheritedActions に渡す。
 * 削除済み・別の店の項目は、根拠があってもそちらで断られる。
 */

/** 複製元の行。シナリオ全体なら copiedFromScenarioId、1通だけなら copiedFromStepId を受ける。 */
export type CopySource = { copiedFromScenarioId?: unknown; copiedFromStepId?: unknown };

const parseJson = (raw: string | null): unknown => {
  try { return raw ? JSON.parse(raw) : null; } catch { return null; }
};

/** 質問の選択肢の中に入っているアクションを取り出す。 */
export function questionInheritedActions(raw: string | null | undefined): InheritedAction[] {
  return (parseQuestion(raw)?.choices ?? []).flatMap((choice) => choice.actions ?? []);
}

/** 同じ店の複製元だけを読む。複製先が動いているときは何も返さない。 */
async function readScenarioSource<T>(db: D1Database, copyId: string, sourceId: unknown, select: string): Promise<T[]> {
  if (typeof sourceId !== 'string' || !sourceId) return [];
  const rows = await db.prepare(
    `${select}
       JOIN scenarios copy ON copy.id = ? AND copy.is_active = 0 AND copy.line_account_id = src.line_account_id
      WHERE src.id = ?`,
  ).bind(copyId, sourceId).all<T>();
  return rows.results;
}

/** 配信対象の根拠。 */
export async function scenarioCopyAudience(db: D1Database, copyId: string, source: CopySource) {
  const rows = await readScenarioSource<{ json: string | null }>(db, copyId, source.copiedFromScenarioId,
    `SELECT src.audience_condition_json AS json FROM scenarios src`);
  return rows.map((row) => parseCondition(row.json));
}

/** 通の配信対象と質問の根拠。1通だけの複製は、同じシナリオの元の通だけを見る。 */
export async function scenarioCopySteps(db: D1Database, copyId: string, source: CopySource) {
  type StepRow = { target: string | null; question: string | null };
  const rows = typeof source.copiedFromStepId === 'string' && source.copiedFromStepId
    ? (await db.prepare(`SELECT target_condition_json AS target, question_json AS question FROM scenario_steps WHERE id = ? AND scenario_id = ?`)
      .bind(source.copiedFromStepId, copyId).all<StepRow>()).results
    : await readScenarioSource<StepRow>(db, copyId, source.copiedFromScenarioId,
      `SELECT child.target_condition_json AS target, child.question_json AS question
         FROM scenarios src JOIN scenario_steps child ON child.scenario_id = src.id`);
  return {
    conditions: rows.map((row) => parseCondition(row.target)),
    actions: rows.flatMap((row) => questionInheritedActions(row.question)),
  };
}

/** アクションの実行条件と中身の根拠。 */
export async function scenarioCopyActions(db: D1Database, copyId: string, source: CopySource) {
  const rows = await readScenarioSource<{ type: string; config: string; condition: string | null }>(db, copyId, source.copiedFromScenarioId,
    `SELECT child.action_type AS type, child.config_json AS config, child.condition_json AS condition
       FROM scenarios src JOIN scenario_actions child ON child.scenario_id = src.id`);
  return {
    conditions: rows.map((row) => parseCondition(row.condition)),
    actions: rows.map((row): InheritedAction => ({ actionType: row.type, config: parseJson(row.config) })),
  };
}

/** 複製先と同じ店の下書きだけを根拠にする。 */
export async function reminderCopySourceConditions(
  db: D1Database,
  lineAccountId: string,
  sourceId: unknown,
): Promise<Array<SegmentCondition | null>> {
  if (typeof sourceId !== 'string' || !sourceId) return [];
  const draft = await getReminderDraftVersion(db, sourceId);
  if (!draft) return [];
  const settings = parseReminderVersionSettings(draft);
  return settings.lineAccountId === lineAccountId ? [settings.targetCondition as SegmentCondition] : [];
}
