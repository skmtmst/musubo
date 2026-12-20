import { getMediaUsageMatchTokens } from '@line-crm/db';

export type DirectMediaUsage = { refKind: 'auto_reply' | 'visit_stamp_card' | 'common_var'; refId: string; name: string; href: string | null };

/** 台帳の種別を増やさず、対象アカウントの現在の使用先を直接確かめる。 */
export async function findDirectMediaUsages(db: D1Database, media: { id: string; r2_key: string }, accountId: string): Promise<DirectMediaUsage[]> {
  const tokens = JSON.stringify([...new Set([media.r2_key, ...await getMediaUsageMatchTokens(db, media.id)])].filter(Boolean));
  const replies = await db.prepare(`SELECT ar.id, COALESCE(NULLIF(ar.name,''), ar.keyword) AS name FROM auto_replies ar
    WHERE (ar.line_account_id IS NULL OR ar.line_account_id = ?) AND ar.deleted_at IS NULL AND (
      EXISTS (SELECT 1 FROM json_each(?) token WHERE instr(ar.response_content, token.value) > 0 OR instr(COALESCE(ar.actions_json,''), token.value) > 0)
      OR EXISTS (SELECT 1 FROM auto_reply_versions v WHERE v.auto_reply_id = ar.id AND (v.line_account_id IS NULL OR v.line_account_id = ar.line_account_id)
        AND EXISTS (SELECT 1 FROM json_each(?) token WHERE instr(v.definition_snapshot, token.value) > 0)))
    ORDER BY ar.id`).bind(accountId, tokens, tokens).all<{id:string;name:string}>();
  const stamps = await db.prepare(`SELECT c.id, c.name FROM visit_stamp_card_accounts ca
    JOIN visit_stamp_cards c ON c.id=ca.card_id WHERE ca.line_account_id = ?
      AND EXISTS (SELECT 1 FROM json_each(?) token WHERE instr(c.settings_json, token.value) > 0)
    ORDER BY c.id`).bind(accountId, tokens).all<{id:string;name:string}>();
  // URL互換行も、旧版・代替値・予定・履歴からの参照を残す。
  // media_usages の CHECK に common_var はないため直接照会で補う。
  // 読み取り失敗は呼び出し側へ伝え、使用先0件として削除させない。
  const commonVars = await db.prepare(`SELECT cv.id, cv.name, cv.archived_at FROM common_vars cv
    WHERE cv.line_account_id = ? AND cv.type = 'image' AND (
      EXISTS (SELECT 1 FROM json_each(?) token
        WHERE instr(cv.value, token.value) > 0 OR instr(COALESCE(cv.fallback_value,''), token.value) > 0)
      OR EXISTS (SELECT 1 FROM common_var_schedules s WHERE s.var_id = cv.id AND s.applied_at IS NULL
        AND EXISTS (SELECT 1 FROM json_each(?) token WHERE instr(s.value, token.value) > 0))
      OR EXISTS (SELECT 1 FROM common_var_versions v WHERE v.common_var_id = cv.id
        AND EXISTS (SELECT 1 FROM json_each(?) token WHERE instr(v.value, token.value) > 0)))
    ORDER BY cv.id`).bind(accountId, tokens, tokens, tokens).all<{id:string;name:string;archived_at:string|null}>();
  return [
    ...commonVars.results.map(row => ({ refKind:'common_var' as const, refId:row.id, name:row.archived_at ? `${row.name}（履歴を保持）` : row.name, href:row.archived_at ? null : `/contents/vars/edit?id=${encodeURIComponent(row.id)}` })),
    ...replies.results.map(row => ({ refKind:'auto_reply' as const, refId:row.id, name:row.name, href:`/auto-replies/edit?id=${encodeURIComponent(row.id)}` })),
    ...stamps.results.map(row => ({ refKind:'visit_stamp_card' as const, refId:row.id, name:row.name, href:'/visit-stamps' })),
  ];
}
