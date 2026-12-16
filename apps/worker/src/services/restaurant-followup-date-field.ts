/**
 * 「誕生日前のご案内」（内部では anniversary_before と呼ぶ）が日付を読む友だち情報の欄。
 *
 * 送る日の元は固定項目の「生年月日」（birthday）。生年月日が無い人には送らない。
 * 固定項目の「記念日」（anniversary）を指したまま保存されている設定は、読む・直す・送る前の検査では通す。
 * 保存し直すと生年月日の欄に置き換わり、送り始める時は生年月日の欄だけを受け付ける。
 */
export const FOLLOWUP_DATE_FIXED_KEY = 'birthday';
export const FOLLOWUP_DATE_LEGACY_FIXED_KEY = 'anniversary';

/** 送る前の検査などSQLの中で使う、受け付ける欄のID（生年月日と、保存済みの記念日）。 */
export const FOLLOWUP_DATE_FIELD_IDS_SQL =
  `SELECT field_id FROM friend_fixed_fields WHERE fixed_key IN ('${FOLLOWUP_DATE_FIXED_KEY}','${FOLLOWUP_DATE_LEGACY_FIXED_KEY}')`;

export type FollowupDateFields = { current: string | null; accepted: string[] };

export async function readFollowupDateFields(db: D1Database): Promise<FollowupDateFields> {
  const rows = (await db.prepare(
    `SELECT fixed_key,field_id FROM friend_fixed_fields WHERE fixed_key IN (?,?)`,
  ).bind(FOLLOWUP_DATE_FIXED_KEY, FOLLOWUP_DATE_LEGACY_FIXED_KEY).all<{ fixed_key: string; field_id: string }>()).results;
  const current = rows.find(row => row.fixed_key === FOLLOWUP_DATE_FIXED_KEY)?.field_id ?? null;
  return { current, accepted: rows.map(row => row.field_id) };
}
