import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';

/*
 * 検査で読んだ結果が、書き込む瞬間も同じであることを照合する仕組み。
 *
 * タグ・対応マーク・友だち情報欄・回答フォーム・会員ランク・テンプレートなどの参照は、
 * 条件やアクションの JSON の中にあるので外部キーでは守れない。
 * 参照の種類ごとに条件を書き並べると、検査に種類が増えた時に照合だけが漏れる。
 * ここでは検査が読んだ問い合わせをそのまま控え、書き込みの batch の先頭で同じ問い合わせを当て直す。
 */

type Read = { sql: string; binds: unknown[]; rows: Array<Record<string, unknown>> };

const quoted = (column: string) => `"${column.replaceAll('"', '""')}"`;

export type RecordedReads = {
  /** 検査に渡す DB。読むことだけができる。 */
  db: D1Database;
  /** 読んだ結果が変わっていないことを表す条件。guard は条件と束縛から照合の文を作る。 */
  unchanged: (guard: (condition: string, binds: unknown[], source: string) => D1PreparedStatement) => D1PreparedStatement[];
};

export function recordReads(db: D1Database): RecordedReads {
  const reads = new Map<string, Read>();
  const statement = (sql: string, binds: unknown[]) => {
    const load = async () => {
      const result = await db.prepare(sql).bind(...binds).all<Record<string, unknown>>();
      reads.set(JSON.stringify([sql, binds]), { sql: sql.trim().replace(/;$/, ''), binds, rows: result.results });
      return result;
    };
    return {
      bind: (...values: unknown[]) => statement(sql, values),
      all: load,
      first: async (column?: string) => {
        const row = (await load()).results[0] ?? null;
        return column === undefined || row === null ? row : row[column] ?? null;
      },
    };
  };
  return {
    db: { prepare: (sql: string) => statement(sql, []) } as unknown as D1Database,
    unchanged: (guard) => [...reads.values()].map(({ sql, binds, rows }) => {
      if (rows.length === 0) return guard('NOT EXISTS (SELECT 1 FROM seen)', binds, sql);
      const columns = Object.keys(rows[0]);
      const named = columns.map(quoted).join(', ');
      // 束縛は、元の問い合わせの分に「読んだ行」の JSON を1つ足すだけにする。
      // 同じ行が何回出るかまで比べる。全体の行数も同じなので、片方だけにある行・回数の違いは残らない。
      return guard(
        `(SELECT COUNT(*) FROM seen) = ${rows.length} AND NOT EXISTS (
           SELECT ${named}, COUNT(*) FROM seen GROUP BY ${named}
           EXCEPT SELECT ${named}, COUNT(*) FROM expected GROUP BY ${named})`,
        [...binds, JSON.stringify(rows.map((row) => columns.map((column) => row[column])))],
        `${sql}), expected AS (SELECT ${columns.map((column, index) => `json_extract(value, '$[${index}]') AS ${quoted(column)}`).join(', ')} FROM json_each(?)`);
    }),
  };
}
