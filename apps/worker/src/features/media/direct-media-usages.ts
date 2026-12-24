import { getMediaUsageMatchTokens } from '@line-crm/db';
import { findMediaReferences, type MediaReferenceUsage } from './media-reference-guard.js';

export type DirectMediaUsage = MediaReferenceUsage;

/** 使用元の表を読めず、使っていないと言い切れない。 */
export class MediaUsageUnverifiedError extends Error {
  constructor(readonly tables: string[]) {
    super('MEDIA_USAGE_UNVERIFIED');
    this.name = 'MediaUsageUnverifiedError';
  }
}

/** 台帳に載っている使用先と同じ物は、直接の確認からは外す（同じ使用先を2回数えない）。 */
export function withoutLedgerDuplicates(direct: DirectMediaUsage[], usages: Array<{ ref_kind: string; ref_id: string }>): DirectMediaUsage[] {
  const ledger = new Set(usages.map(usage => `${usage.ref_kind}:${usage.ref_id}`));
  return direct.filter(row => !ledger.has(`${row.refKind}:${row.refId}`));
}

/**
 * 台帳の種別を増やさず、現在の使用先を直接確かめる。
 *
 * 画像を持つ列（`media-reference-sources.ts`）をアカウントを問わず探し、
 * ほかのアカウントの物は state を unavailable にして返す（名前などは返す口の publicReference が伏せる）。
 * 読めない表があれば `MediaUsageUnverifiedError`、ほかの失敗はそのまま投げる。
 */
export async function findDirectMediaUsages(db: D1Database, media: { id: string; r2_key: string }, accountId: string): Promise<DirectMediaUsage[]> {
  const tokens = [...new Set([media.r2_key, ...await getMediaUsageMatchTokens(db, media.id)])].filter(Boolean);
  const found = await findMediaReferences(db, { tokens, mediaId: media.id, accountId, includeCovered: false });
  if (found.skippedTables.length > 0) throw new MediaUsageUnverifiedError(found.skippedTables);
  return found.usages;
}
