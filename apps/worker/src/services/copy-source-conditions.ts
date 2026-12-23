import type { D1Database } from '@cloudflare/workers-types';
import type { SegmentCondition } from '@line-crm/shared';
import { getReminderDraftVersion, parseReminderVersionSettings } from '@line-crm/db';
import { parseCondition } from './segment-query.js';

/**
 * 複製で保管済みの項目を引き継ぐための根拠を、複製元の行から読む。
 *
 * 呼び出し側が送るのは複製元の ID だけ。条件の中身はここで DB から読み直すので、
 * 複製元に入っていない保管済みの項目は引き継ぎにならない。
 * 結果は validateConditionReferences の existingConditions に渡す。
 * 削除済み・別の店の項目は、根拠があってもそちらで断られる。
 */
const SCENARIO_CONDITION_SQL = {
  audience: `SELECT src.audience_condition_json AS json FROM scenarios src`,
  step: `SELECT child.target_condition_json AS json FROM scenarios src JOIN scenario_steps child ON child.scenario_id = src.id`,
  action: `SELECT child.condition_json AS json FROM scenarios src JOIN scenario_actions child ON child.scenario_id = src.id`,
} as const;

/** 同じ店の複製元だけを根拠にする。複製先が動いているときは根拠を返さない。 */
export async function scenarioCopySourceConditions(
  db: D1Database,
  copyId: string,
  sourceId: unknown,
  place: keyof typeof SCENARIO_CONDITION_SQL,
): Promise<Array<SegmentCondition | null>> {
  if (typeof sourceId !== 'string' || !sourceId) return [];
  const rows = await db.prepare(
    `${SCENARIO_CONDITION_SQL[place]}
       JOIN scenarios copy ON copy.id = ? AND copy.is_active = 0 AND copy.line_account_id = src.line_account_id
      WHERE src.id = ?`,
  ).bind(copyId, sourceId).all<{ json: string | null }>();
  return rows.results.map((row) => parseCondition(row.json));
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
