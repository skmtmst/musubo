import { getMediaUsageMatchTokens } from '@line-crm/db';
import { findMediaReferences, normalizedReferenceSql, type MediaReferenceUsage } from './media-reference-guard.js';

export type DirectMediaUsage = MediaReferenceUsage;

/** 使用元の表を読めず、使っていないと言い切れない。 */
export class MediaUsageUnverifiedError extends Error {
  constructor(readonly tables: string[]) {
    super('MEDIA_USAGE_UNVERIFIED');
    this.name = 'MediaUsageUnverifiedError';
  }
}

const n = normalizedReferenceSql;

/** 台帳に載っている使用先と同じ物は、直接の確認からは外す（同じ使用先を2回数えない）。 */
export function withoutLedgerDuplicates(direct: DirectMediaUsage[], usages: Array<{ ref_kind: string; ref_id: string }>): DirectMediaUsage[] {
  const ledger = new Set(usages.map(usage => `${usage.ref_kind}:${usage.ref_id}`));
  return direct.filter(row => !ledger.has(`${row.refKind}:${row.refId}`));
}

/**
 * 台帳の種別を増やさず、現在の使用先を直接確かめる。
 *
 * 自動応答・来店スタンプ・共通情報はこのアカウントの物だけを見る。
 * それ以外の列（`media-reference-sources.ts`）はアカウントを問わず探し、
 * ほかのアカウントの物は名前を伏せて「確かめられない使用先」として返す。
 * 読めない表があれば `MediaUsageUnverifiedError`、ほかの失敗はそのまま投げる。
 */
export async function findDirectMediaUsages(db: D1Database, media: { id: string; r2_key: string }, accountId: string): Promise<DirectMediaUsage[]> {
  const tokenList = [...new Set([media.r2_key, ...await getMediaUsageMatchTokens(db, media.id)])].filter(Boolean);
  const tokens = JSON.stringify(tokenList);
  const replies = await db.prepare(`SELECT ar.id, COALESCE(NULLIF(ar.name,''), ar.keyword) AS name FROM auto_replies ar
    WHERE (ar.line_account_id IS NULL OR ar.line_account_id = ?) AND ar.deleted_at IS NULL AND (
      EXISTS (SELECT 1 FROM json_each(?) token WHERE instr(${n('ar.response_content')}, token.value) > 0 OR instr(${n('ar.actions_json')}, token.value) > 0)
      OR EXISTS (SELECT 1 FROM auto_reply_versions v WHERE v.auto_reply_id = ar.id AND (v.line_account_id IS NULL OR v.line_account_id = ar.line_account_id)
        AND EXISTS (SELECT 1 FROM json_each(?) token WHERE instr(${n('v.definition_snapshot')}, token.value) > 0)))
    ORDER BY ar.id`).bind(accountId, tokens, tokens).all<{id:string;name:string}>();
  const stamps = await db.prepare(`SELECT c.id, c.name FROM visit_stamp_card_accounts ca
    JOIN visit_stamp_cards c ON c.id=ca.card_id WHERE ca.line_account_id = ?
      AND EXISTS (SELECT 1 FROM json_each(?) token WHERE instr(${n('c.settings_json')}, token.value) > 0)
    ORDER BY c.id`).bind(accountId, tokens).all<{id:string;name:string}>();
  // 現在値・代替値・未適用予定だけを使用中とする。履歴の画像保持はID参照化後に扱う。
  // media_usages の CHECK に common_var はないため直接照会で補う。
  const commonVars = await db.prepare(`SELECT cv.id, cv.name FROM common_vars cv
    WHERE cv.line_account_id = ? AND cv.archived_at IS NULL AND cv.type = 'image' AND (
      EXISTS (SELECT 1 FROM json_each(?) token
        WHERE instr(${n('cv.value')}, token.value) > 0 OR instr(${n('cv.fallback_value')}, token.value) > 0)
      OR EXISTS (SELECT 1 FROM common_var_schedules s WHERE s.var_id = cv.id AND s.applied_at IS NULL
        AND EXISTS (SELECT 1 FROM json_each(?) token WHERE instr(${n('s.value')}, token.value) > 0)))
    ORDER BY cv.id`).bind(accountId, tokens, tokens).all<{id:string;name:string}>();
  const others = await findMediaReferences(db, { tokens: tokenList, mediaId: media.id, accountId, includeCovered: false });
  if (others.skippedTables.length > 0) throw new MediaUsageUnverifiedError(others.skippedTables);
  const available = (refKind: DirectMediaUsage['refKind'], row: { id: string; name: string }, href: string | null): DirectMediaUsage =>
    ({ refKind, refId: row.id, name: row.name, href, state: 'available' });
  return [
    ...commonVars.results.map(row => available('common_var', row, `/contents/vars/edit?id=${encodeURIComponent(row.id)}`)),
    ...replies.results.map(row => available('auto_reply', row, `/auto-replies/edit?id=${encodeURIComponent(row.id)}`)),
    ...stamps.results.map(row => available('visit_stamp_card', row, '/visit-stamps')),
    ...others.usages,
  ];
}
