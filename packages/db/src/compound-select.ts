/*
 * D1 は、UNION などでつなぐ SELECT が1文5個まで。6個目から
 * "too many terms in compound SELECT" で、表やデータに関係なく失敗する。
 * かっこの中と CTE の中は、外側とは別に数える。手元の better-sqlite3 の上限は500なので、普通の試験では気づけない。
 */

/** 1文でつなげる SELECT の数。 */
export const D1_MAX_COMPOUND_SELECT_TERMS = 5;
/** 1文の長さ（バイト）と、1文に渡せる値の数。 */
const D1_MAX_SQL_BYTES = 100_000;
const D1_MAX_BINDS = 100;

export interface CompoundPart {
  sql: string;
  binds?: readonly unknown[];
}

/**
 * 同じ形の列を返す SELECT を全部読み、渡した順につないで返す。
 *
 * D1 の上限に収まる文へ分け、2文以上なら1回の batch で送るので、往復は1回のまま。
 * どれか1つでも失敗したら全体が失敗する。読めた分だけを返すことはない。
 * wrap は、分けた文のそれぞれに付ける前置き（CTE など）で、sharedBinds はその中の値。
 */
export async function selectCompoundParts<Row>(
  db: D1Database,
  parts: readonly CompoundPart[],
  options: { wrap?: (compound: string) => string; sharedBinds?: readonly unknown[] } = {},
): Promise<Row[]> {
  const wrap = options.wrap ?? ((compound: string) => compound);
  const shared = options.sharedBinds ?? [];
  const join = (group: readonly CompoundPart[]) => wrap(group.map((part) => part.sql).join(' UNION ALL '));
  const bindsOf = (group: readonly CompoundPart[]) => [...shared, ...group.flatMap((part) => part.binds ?? [])];
  const encoder = new TextEncoder();
  const fits = (group: readonly CompoundPart[]) => group.length <= D1_MAX_COMPOUND_SELECT_TERMS
    && bindsOf(group).length <= D1_MAX_BINDS
    && encoder.encode(join(group)).length <= D1_MAX_SQL_BYTES;

  const groups: CompoundPart[][] = [];
  for (const part of parts) {
    const last = groups.at(-1);
    if (last && fits([...last, part])) last.push(part);
    else groups.push([part]);
  }
  if (groups.length === 0) return [];
  const statements = groups.map((group) => db.prepare(join(group)).bind(...bindsOf(group)));
  if (statements.length === 1) return (await statements[0].all<Row>()).results;
  return (await db.batch<Row>(statements)).flatMap((result) => result.results);
}
