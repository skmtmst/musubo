import type { D1Database } from '@cloudflare/workers-types';
import { findOtherTenantResource, tenantOfAccountSql } from '@line-crm/db';
import { DEFAULT_TENANT_ID, type SegmentCondition } from '@line-crm/shared';
import { collectConditionReferenceIds } from './segment-condition-owner.js';

/*
 * 複製する元が指す物のうち、保存の口の検査だけでは持ち主の店・統括が分からない物を確かめる。
 * db には読んだ行を控える checks を渡す。ここで見た持ち主は、書き込みの時にも同じであることを照合する。
 */

/** 複数の店へまとめて送る配信。店の指定は無く、送る店を account_ids に持つ。 */
const MULTI_SHOP = 'b.line_account_id IS NULL AND b.account_ids IS NOT NULL';

/**
 * 条件の「配信のリンクを押した」が、使えない配信を指しているか。
 * 店の物は自分の店へ送った配信だけ、全店共通の物は既定統括の店だけへ送った配信を使える。
 */
export async function hasUnusableBroadcast(db: D1Database, accountId: string | null, conditions: Array<SegmentCondition | null>): Promise<boolean> {
  const ids = [...new Set(conditions.flatMap((condition) => collectConditionReferenceIds(condition).broadcast))];
  if (ids.length === 0) return false;
  const usable = accountId === null
    ? `NOT EXISTS (SELECT 1 FROM json_each(b.account_ids) shop WHERE ${tenantOfAccountSql('shop.value')} IS NOT '${DEFAULT_TENANT_ID}')`
    : 'EXISTS (SELECT 1 FROM json_each(b.account_ids) shop WHERE shop.value = ?)';
  return await db.prepare(
    `SELECT b.id FROM broadcasts b WHERE b.id IN (SELECT value FROM json_each(?)) AND ${MULTI_SHOP} AND NOT ${usable} LIMIT 1`,
  ).bind(JSON.stringify(ids), ...(accountId === null ? [] : [accountId])).first() !== null;
}

/** タグのフォルダに、別の統括のタグが入っているか。 */
export async function hasOtherTenantTagInFolder(db: D1Database, accountId: string | null, folderId: string): Promise<boolean> {
  const tags = await db.prepare('SELECT id FROM tags WHERE group_id = ?').bind(folderId).all<{ id: string }>();
  return await findOtherTenantResource(db, accountId, tags.results.map((tag) => ({ kind: 'tag', id: tag.id }))) !== null;
}
