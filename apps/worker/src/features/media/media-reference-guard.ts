import type { MediaDeleteImpactReferenceKind } from '@line-crm/shared';
import { selectCompoundParts } from '@line-crm/db/src/compound-select.js';
import { MEDIA_REFERENCE_SOURCES, type MediaReferenceSource } from './media-reference-sources.js';

/**
 * 画像の住所を、書き方の違いを直してから比べる SQL。
 *
 * JSON の `\/`、URL の `%2F`・`%2f` を `/` に戻す。探す側の文字（R2 のキー・
 * ライブ参照の道）には `/` 以外の符号が入らないので、これで同じ画像を見つけられる。
 * LIKE はパターンに 50 バイトの上限があるので、`instr` で部分一致を見る。
 */
export function normalizedReferenceSql(column: string): string {
  return `replace(replace(replace(CAST(COALESCE(${column}, '') AS TEXT), '\\/', '/'), '%2F', '/'), '%2f', '/')`;
}

/** 定期の補修走査（JS で比べる側）も同じ直し方にそろえる。 */
export function normalizeReferenceText(value: string): string {
  return value.replaceAll('\\/', '/').replace(/%2f/gi, '/');
}

export type MediaReferenceUsage = {
  refKind: MediaDeleteImpactReferenceKind;
  refId: string;
  /** 使用先の名称。state が unavailable の時は、返す口の publicReference が伏せる。 */
  name: string | null;
  href: string | null;
  state: 'available' | 'unavailable';
};

export type MediaReferenceScan = {
  usages: MediaReferenceUsage[];
  /** 表が無くて読めなかった所。1つでもあれば「使っていない」と言い切らない。 */
  skippedTables: string[];
};

/** 1つの使用元で返す件数の上限。見つかれば消さないので、全部は数えない。 */
const ROWS_PER_SOURCE = 20;

type Row = { kind: string; source_index: number; ref_id: string | null; name: string | null; account_id: string | null; account_ids: string | null };

function columnsOf(source: MediaReferenceSource, includeCovered: boolean) {
  return {
    text: [...(source.text ?? []), ...(includeCovered ? source.coveredText ?? [] : [])],
    ids: [...(source.ids ?? []), ...(includeCovered ? source.coveredIds ?? [] : [])],
  };
}

function qualify(column: string): string {
  return column.includes('.') ? column : `t.${column}`;
}

function sourceSql(source: MediaReferenceSource, index: number, includeCovered: boolean): string | null {
  const { text, ids } = columnsOf(source, includeCovered);
  const conditions = [
    ...text.map(column => `EXISTS (SELECT 1 FROM tok WHERE instr(${normalizedReferenceSql(qualify(column))}, tok.v) > 0)`),
    ...(source.idInText ? text.map(column => `instr(CAST(COALESCE(${qualify(column)}, '') AS TEXT), (SELECT v FROM mid)) > 0`) : []),
    ...ids.map(column => `${qualify(column)} = (SELECT v FROM mid)`),
  ];
  if (conditions.length === 0) return null;
  // 登録元の絞りに OR があっても、画像の住所の条件と必ず AND でつなぐ。
  const where = [source.where ? `(${source.where})` : null, `(${conditions.join(' OR ')})`].filter(Boolean).join(' AND ');
  return `SELECT * FROM (SELECT '${source.kind}' AS kind, ${index} AS source_index, ${source.id ?? 't.id'} AS ref_id,
      ${source.name} AS name, ${source.account ?? 'NULL'} AS account_id, ${source.accountIds ?? 'NULL'} AS account_ids
    FROM ${source.from ?? `${source.table} t`} WHERE ${where}${source.groupBy ? ` GROUP BY ${source.groupBy}` : ''} LIMIT ${ROWS_PER_SOURCE})`;
}

function withTokens(sql: string): string {
  return `WITH tok(v) AS (SELECT value FROM json_each(?) WHERE length(value) > 0), mid(v) AS (SELECT ?) ${sql}`;
}

function missingTable(error: unknown): string | null {
  const message = error instanceof Error ? error.message : String(error);
  const match = /no such table:\s*([\w.]+)/.exec(message);
  return match ? match[1].replace(/^main\./, '') : null;
}

function accountIdsOf(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * 使用元を全部見て、画像を使っている行を返す。
 *
 * ふだんは1回の往復で全部を見る（D1 の上限に合わせて文は分け、まとめて送る）。表が無い環境では使用元ごとに分けて
 * 読み、読めなかった表を `skippedTables` に残す。それ以外の失敗は例外のまま
 * 呼び出し側へ返し、「使っていない」とは扱わない。
 */
export async function findMediaReferences(
  db: D1Database,
  input: {
    /** R2 のキー・ライブ参照の道など、本文に入る文字。 */
    tokens: string[];
    /** 登録メディアのID。汎用の画像では null。 */
    mediaId: string | null;
    /** 名前を見せてよいアカウント。 */
    accountId: string | null;
    /** 台帳と補修走査が見ている列も見る（汎用の画像の削除）。 */
    includeCovered: boolean;
  },
): Promise<MediaReferenceScan> {
  const tokens = JSON.stringify([...new Set(input.tokens.filter(token => token.length > 0))]);
  const parts = MEDIA_REFERENCE_SOURCES
    .map((source, index) => ({ source, sql: sourceSql(source, index, input.includeCovered) }))
    .filter((part): part is { source: MediaReferenceSource; sql: string } => part.sql !== null);
  const skippedTables: string[] = [];
  let rows: Row[] = [];
  try {
    rows = await selectCompoundParts<Row>(db, parts, { wrap: withTokens, sharedBinds: [tokens, input.mediaId] });
  } catch (error) {
    if (!missingTable(error)) throw error;
    for (const part of parts) {
      try {
        rows.push(...(await db.prepare(withTokens(part.sql)).bind(tokens, input.mediaId).all<Row>()).results);
      } catch (partError) {
        const table = missingTable(partError);
        if (!table) throw partError;
        skippedTables.push(part.source.table);
      }
    }
  }
  let tenantId: string | null = null;
  if (input.accountId && rows.some(row => row.account_id?.startsWith('@tenant:'))) {
    tenantId = (await db.prepare('SELECT tenant_id FROM line_accounts WHERE id = ?').bind(input.accountId)
      .first<{ tenant_id: string | null }>())?.tenant_id ?? null;
  }
  // 同じ使用先が自分のアカウントとほかのアカウントの両方で見つかったら、見せられる方を残す。
  const found = new Map<string, MediaReferenceUsage>();
  for (const row of rows) {
    const source = MEDIA_REFERENCE_SOURCES[Number(row.source_index)];
    if (!source) continue;
    const usage = usageFromRow(source, row, { accountId: input.accountId, tenantId });
    const key = `${usage.refKind}:${usage.refId}`;
    const kept = found.get(key);
    if (kept?.state === 'available' || (kept && usage.state !== 'available')) continue;
    found.set(key, usage);
  }
  return { usages: [...found.values()], skippedTables };
}

/** 問い合わせの1行を使用先にする。見せてよいか（state）はアカウントの一致だけで決め、伏せるのは返す口に任せる。 */
export function usageFromRow(
  source: MediaReferenceSource,
  row: Pick<Row, 'ref_id' | 'name' | 'account_id' | 'account_ids'>,
  viewer: { accountId: string | null; tenantId: string | null },
): MediaReferenceUsage {
  const refId = String(row.ref_id ?? '');
  const sharedIds = accountIdsOf(row.account_ids);
  const visible = (viewer.accountId !== null && (row.account_id === viewer.accountId || sharedIds.includes(viewer.accountId)))
    || (viewer.tenantId !== null && row.account_id === `@tenant:${viewer.tenantId}`)
    || (source.global === true && row.account_id === null && sharedIds.length === 0);
  return {
    refKind: source.kind,
    refId,
    name: row.name,
    href: source.href?.({ refId, accountId: row.account_id }) ?? null,
    state: visible ? 'available' : 'unavailable',
  };
}
