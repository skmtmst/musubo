import { sqlIdSet } from '@line-crm/db/id-queries';

/** ランクに用意する友だち属性タグの名前。 */
export const rankTagName = (rankName: string): string => `[会員] ランク：${rankName}`;

/** 指定した ID のうち、tags 表に実在するタグの ID と名前を返す。 */
export async function existingRankTagNames(
  db: D1Database,
  ids: ReadonlyArray<string | null>,
): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (unique.length === 0) return new Map();
  const idSet = sqlIdSet(unique);
  const rows = await db.prepare(
    `SELECT id, name FROM tags WHERE id IN (${idSet.sql})`,
  ).bind(...idSet.binds).all<{ id: string; name: string }>();
  return new Map(rows.results.map((row) => [row.id, row.name]));
}

export type RankTagTarget<T extends { name: string; tag_id: string | null }> =
  | { rank: T; tagId: string; globalTagName: null }
  | { rank: T; tagId: null; globalTagName: string };

/**
 * 保存後の各ランクがどのタグを使うかを決める。
 * tag_id のタグが実在する行はそのタグを保ち、実在しない行だけ今のランク名から共通タグを使う。
 */
export async function decideRankTagTargets<T extends { name: string; tag_id: string | null }>(
  db: D1Database,
  ranks: readonly T[],
): Promise<Array<RankTagTarget<T>>> {
  const existing = await existingRankTagNames(db, ranks.map((rank) => rank.tag_id));
  return ranks.map((rank) => {
    if (rank.tag_id && existing.has(rank.tag_id)) {
      return { rank, tagId: rank.tag_id, globalTagName: null };
    }
    return { rank, tagId: null, globalTagName: rankTagName(rank.name.trim()) };
  });
}
