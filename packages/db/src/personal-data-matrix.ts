import type Database from 'better-sqlite3';
import { PERSONAL_DATA_COLUMNS } from './personal-data-columns.js';

export interface MarkerColumn { table: string; column: string; reasons: string[] }
interface SchemaColumn { name: string; type: string; pk: number }
interface ForeignKey { table: string; from: string; to: string | null }
const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;

/** CHECKの式だけを抽出する。文字列リテラル・コメント内の括弧を数えない。 */
export function checkExpressions(sql: string): string[] {
  const clean = sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, ' ');
  const expressions: string[] = [];
  const start = /\bCHECK\s*\(/gi;
  let match: RegExpExecArray | null;
  while ((match = start.exec(clean))) {
    let depth = 1; let end = start.lastIndex; let inString = false;
    for (; end < clean.length && depth > 0; end++) {
      const char = clean[end];
      if (char === "'") {
        if (inString && clean[end + 1] === "'") { end++; continue; }
        inString = !inString;
      } else if (!inString) {
        if (char === '(') depth++;
        if (char === ')') depth--;
      }
    }
    if (depth !== 0) throw new Error('unclosed CHECK');
    expressions.push(clean.slice(start.lastIndex, end - 1));
    start.lastIndex = end;
  }
  return expressions;
}

/** 台帳の全TEXTを起点に、実DDLのCHECK/FKと日時の列名から制約を決定する。除外リストは受け取らない。 */
export function personalDataMarkerMatrix(db: Database.Database): MarkerColumn[] {
  const tables = db.prepare<[], { name: string; sql: string }>(
    "SELECT name,sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
  ).all();
  const foreign = new Map<string, Set<string>>();
  const add = (table: string, column: string) => {
    const key = `${table}.${column}`; const set = foreign.get(key) ?? new Set<string>();
    set.add('FK'); foreign.set(key, set);
  };
  for (const { name } of tables) {
    for (const edge of db.prepare<[], ForeignKey>(`PRAGMA foreign_key_list(${quote(name)})`).all()) {
      add(name, edge.from);
      if (edge.to) add(edge.table, edge.to);
      else for (const c of db.prepare<[], SchemaColumn>(`PRAGMA table_info(${quote(edge.table)})`).all()) {
        if (c.pk) add(edge.table, c.name);
      }
    }
  }
  return Object.entries(PERSONAL_DATA_COLUMNS).sort(([a], [b]) => a.localeCompare(b)).flatMap(([table, columns]) => {
    const schema = tables.find(t => t.name === table);
    if (!schema) throw new Error(`missing table: ${table}`);
    const checks = checkExpressions(schema.sql).map(expression =>
      new Set(expression.replace(/'(?:''|[^'])*'/g, '').match(/[A-Za-z_][A-Za-z_0-9]*/g) ?? []));
    return Object.entries(columns).filter(([, entry]) => entry.type === 'TEXT').sort(([a], [b]) => a.localeCompare(b))
      .map(([column]) => {
        const reasons = new Set(foreign.get(`${table}.${column}`));
        if (checks.some(identifiers => identifiers.has(column))) reasons.add('CHECK');
        if (/(?:_(?:at|until|date|on)$|^(?:period|service)_(?:start|end|from|to)$|^month_key$|^day$|^(?:valid|effective)_from$)/.test(column)) reasons.add('日時');
        return { table, column, reasons: [...reasons].sort() };
      });
  });
}

export function assertMarkerConstraints(matrix: MarkerColumn[], recorded: MarkerColumn[]): void {
  const expected = matrix.filter(column => column.reasons.length > 0);
  if (JSON.stringify(expected) !== JSON.stringify(recorded)) throw new Error('marker constraints differ');
}

export function retainedMarkerColumns(): string[] {
  return Object.entries(PERSONAL_DATA_COLUMNS).flatMap(([table, columns]) =>
    Object.entries(columns).filter(([, c]) => c.type === 'TEXT' && (c.action === 'keep' || c.action === 'definition' || c.action === 'shared'))
      .map(([column]) => `${table}.${column}`)).sort();
}
