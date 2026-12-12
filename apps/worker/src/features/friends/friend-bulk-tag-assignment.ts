import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import type { VisibleLineAccountScope } from '../../services/account-access.js';

const UNAVAILABLE = '付けられるタグが見つかりません';

export interface BulkAssignableTag {
  line_account_id: string | null;
  manual_assignment_allowed: number;
  status: string;
  is_rank: number;
}

/** 手動付与だけの境界。自動アクションや検索のタグ選択には適用しない。 */
export async function readBulkAssignableTag(
  db: D1Database,
  tagId: string,
  tenantId: string,
  scope?: VisibleLineAccountScope,
): Promise<BulkAssignableTag | null> {
  const tag = await db.prepare(
    `SELECT t.line_account_id, t.manual_assignment_allowed, t.status,
            EXISTS(SELECT 1 FROM member_rank_tiers r WHERE r.tag_id = t.id) AS is_rank
       FROM tags t
       LEFT JOIN line_accounts a ON a.id = t.line_account_id
      WHERE t.id = ?
        AND ((t.line_account_id IS NULL AND ? = ?)
          OR (t.line_account_id IS NOT NULL AND a.id IS NOT NULL AND COALESCE(a.tenant_id, ?) = ?))`,
  ).bind(tagId, tenantId, DEFAULT_TENANT_ID, DEFAULT_TENANT_ID, tenantId).first<BulkAssignableTag>();
  if (!tag) return null;
  if (scope && !(tag.line_account_id === null
    ? scope.canSeeUnassigned : scope.allowedAccountIds.includes(tag.line_account_id))) return null;
  return tag;
}

export function bulkTagAssignmentRejection(tag: BulkAssignableTag | null, friendAccountId: string | null): string | null {
  // 先に所属を確認し、別の店のタグの設定・保管状態を知らせない。
  if (!tag || (tag.line_account_id !== null && tag.line_account_id !== friendAccountId)) return UNAVAILABLE;
  if (tag.is_rank) return '会員ランクのタグは自動で管理します';
  if (Number(tag.manual_assignment_allowed) !== 1) return 'このタグは手動で付けられません';
  if (tag.status !== 'active') return '保管済みのタグは付けられません';
  return null;
}
