import { DatabaseSync } from 'node:sqlite';
import { EXCLUDED, exclusionReason, FORCED_VALUES, IRREPLACEABLE_SECRETS, SECRET_COLUMN, SHARED_PARENTS, SOFT_REFERENCES, STOPPED_STATES } from './policy.js';

export type Value = string | number | bigint | null | Uint8Array;
export type Row = Record<string, Value>;
type ForeignKey = { from: string; table: string; to: string };
type Column = { name: string; notnull: number; pk: number };
export type Table = { name: string; columns: Column[]; key: string[]; foreignKeys: ForeignKey[] };

export type TransferOptions = {
  accountId: string;
  /** 移し元の文字列を、移し先の文字列へ置き換える（APIのホスト名など）。 */
  replaceText: ReadonlyArray<readonly [string, string]>;
};

export type TransferPlan = {
  rows: Map<string, Row[]>;
  importSql: string[];
  rollbackSql: string[];
  report: TransferReport;
};

export type TransferReport = {
  selected: Record<string, number>;
  alreadyThere: Record<string, number>;
  excluded: Record<string, { rows: number; reason: string; byStatus?: Record<string, number> }>;
  clearedSecrets: Record<string, number>;
  /** 動き出さないように止めた予約・途中の送信の件数。 */
  stopped: Record<string, number>;
  mappedStaff: number;
  unmappedStaff: number;
  objectKeys: string[];
};

/** 止まる理由。お客さまの情報を出さないよう、表・列・件数だけを持つ。 */
export class TransferBlocked extends Error {
  constructor(readonly problems: string[]) {
    super(`account_transfer_blocked\n${problems.join('\n')}`);
  }
}

/** D1 の1文の上限（100KB）より少し手前で止める。 */
const MAX_STATEMENT_BYTES = 95_000;
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

export function readTables(db: DatabaseSync): Map<string, Table> {
  const names = db.prepare(`SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'`)
    .all() as Array<{ name: string }>;
  const tables = new Map<string, Table>();
  for (const { name } of names) {
    const columns = (db.prepare(`PRAGMA table_xinfo(${quote(name)})`).all() as Array<Column & { hidden: number }>).filter(column => column.hidden === 0);
    const key = columns.filter(column => column.pk > 0).sort((a, b) => a.pk - b.pk).map(column => column.name);
    const foreignKeys = (db.prepare(`PRAGMA foreign_key_list(${quote(name)})`).all() as Array<{ id: number; from: string; table: string; to: string | null }>);
    // 統括と組にした参照は、統括ではないほうの列で親をたどる。
    const single = foreignKeys.filter(foreign => foreign.from !== 'tenant_id' || foreignKeys.filter(other => other.id === foreign.id).length === 1);
    // 主キーの無い表は、全部の列の組で同じ行かを見分ける。
    tables.set(name, { name, columns, key: key.length ? key : columns.map(column => column.name), foreignKeys: single.map(foreign => ({ from: foreign.from, table: foreign.table, to: foreign.to ?? '' })) });
  }
  for (const table of tables.values()) {
    for (const foreign of table.foreignKeys) if (!foreign.to) foreign.to = tables.get(foreign.table)?.key[0] ?? 'id';
  }
  return tables;
}

function readRows(db: DatabaseSync, table: Table): Row[] {
  const statement = db.prepare(`SELECT ${table.columns.map(column => quote(column.name)).join(',')} FROM ${quote(table.name)}`);
  statement.setReadBigInts(true);
  return statement.all() as Row[];
}

/** 統括で1つの組織。アカウントの持ち物としてはたどらず、店舗が指す親としてだけ扱う。 */
const ORGANIZATIONS = 'rt_organizations';

const ownerColumns = (table: Table) => table.columns
  .filter(column => column.name === 'line_account_id' || column.name === 'account_id').map(column => column.name);

/** アカウントに属する行を、外部キーと決めた参照だけでたどる。別のアカウントの行には進まない。 */
function selectOwned(tables: Map<string, Table>, data: Map<string, Row[]>, accountId: string): Map<string, Set<Row>> {
  const accounts = new Set((data.get('line_accounts') ?? []).map(row => row.id));
  const selected = new Map<string, Set<Row>>();
  const add = (table: string, row: Row) => {
    const rows = selected.get(table) ?? new Set<Row>();
    if (rows.has(row)) return false;
    rows.add(row);
    selected.set(table, rows);
    return true;
  };
  for (const row of data.get('line_accounts') ?? []) if (row.id === accountId) add('line_accounts', row);
  let changed = true;
  while (changed) {
    changed = false;
    const values = new Map<string, Set<Value>>();
    const selectedValues = (table: string, column: string) => {
      const key = `${table}.${column}`;
      let found = values.get(key);
      if (!found) { found = new Set([...(selected.get(table) ?? [])].map(row => row[column])); found.delete(null); values.set(key, found); }
      return found;
    };
    for (const table of tables.values()) {
      if (table.name === 'line_accounts' || table.name === ORGANIZATIONS || SHARED_PARENTS.has(table.name) || exclusionReason(table.name)) continue;
      const owners = ownerColumns(table);
      const parents = table.foreignKeys.filter(foreign => !SHARED_PARENTS.has(foreign.table) && foreign.table !== table.name);
      const linked = new Set(table.foreignKeys.map(foreign => foreign.from));
      const soft = Object.entries(SOFT_REFERENCES).filter(([column]) => !linked.has(column) && table.columns.some(item => item.name === column))
        .flatMap(([column, targets]) => targets.map(target => [column, ...target.split('.')] as [string, string, string]))
        .filter(([, target]) => target !== table.name && tables.has(target));
      for (const row of data.get(table.name) ?? []) {
        if (selected.get(table.name)?.has(row)) continue;
        if (owners.some(column => row[column] !== accountId && accounts.has(row[column]))) continue;
        const mine = owners.some(column => row[column] === accountId) || row.line_message_account_key === `account:${accountId}`
          || parents.some(foreign => row[foreign.from] !== null && selectedValues(foreign.table, foreign.to).has(row[foreign.from]))
          || soft.some(([column, target, key]) => row[column] !== null && selectedValues(target, key).has(row[column]));
        if (mine && add(table.name, row)) changed = true;
      }
    }
  }
  return selected;
}

const text = (value: Value) => typeof value === 'string' ? value : null;
const same = (left: Value, right: Value) => left instanceof Uint8Array && right instanceof Uint8Array
  ? Buffer.compare(left, right) === 0 : left === right;

function literal(value: Value): string {
  if (value === null) return 'NULL';
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TransferBlocked(['数として扱えない値があります']);
    return Number.isInteger(value) ? value.toFixed(1) : String(value);
  }
  if (value instanceof Uint8Array) return `X'${Buffer.from(value).toString('hex')}'`;
  return `'${value.replaceAll("'", "''")}'`;
}

function staffMapping(source: Row[], target: Row[], tenantId: Value): { map: Map<string, string>; missing: Set<string> } {
  const byEmail = new Map<string, string[]>();
  const mail = (row: Row) => text(row.email)?.trim().toLowerCase() || null;
  for (const row of target) {
    const email = mail(row);
    if (email && row.tenant_id === tenantId) byEmail.set(email, [...(byEmail.get(email) ?? []), String(row.id)]);
  }
  const map = new Map<string, string>();
  const missing = new Set<string>();
  const existing = new Set(target.map(row => row.id));
  for (const row of source) {
    const matches = byEmail.get(mail(row) ?? '') ?? [];
    if (matches.length === 1) map.set(String(row.id), matches[0]);
    else if (!existing.has(row.id)) missing.add(String(row.id));
  }
  return { map, missing };
}

export function planTransfer(source: DatabaseSync, target: DatabaseSync, options: TransferOptions): TransferPlan {
  const problems: string[] = [];
  const tables = readTables(source), targetTables = readTables(target);
  const data = new Map([...tables.values()].map(table => [table.name, readRows(source, table)]));
  const account = data.get('line_accounts')?.find(row => row.id === options.accountId);
  if (!account) throw new TransferBlocked(['移し元に対象のアカウントがありません']);
  const targetAccounts = readRows(target, targetTables.get('line_accounts')!);
  if (targetAccounts.some(row => row.id === account.id || row.channel_id === account.channel_id)) {
    throw new TransferBlocked(['移し先に同じアカウントまたは同じLINEチャネルがすでにあります']);
  }
  if (!readRows(target, targetTables.get('tenants')!).some(row => row.id === account.tenant_id)) {
    throw new TransferBlocked(['移し先に同じ統括がありません']);
  }

  const selected = selectOwned(tables, data, options.accountId);
  const staff = staffMapping(data.get('staff_members') ?? [], readRows(target, targetTables.get('staff_members')!), account.tenant_id);
  const replacements = new Map<string, string>(staff.map);

  // 統括の組織は、移し先にもう1つ作らず、同じ統括の組織を使う。
  const organizations = readRows(target, targetTables.get(ORGANIZATIONS)!).filter(row => row.tenant_id === account.tenant_id);
  if (organizations.length > 1) problems.push(`rt_organizations: 移し先の同じ統括に組織が${organizations.length}件あり、1つに決められません`);

  // 選んだ行が指す親（統括で共有するタグ・フォルダ・組織など）は、移し先に無ければ一緒に運ぶ。
  const byKey = new Map<string, Map<Value, Row>>();
  const find = (table: string, column: string, value: Value) => {
    const key = `${table}.${column}`;
    let rows = byKey.get(key);
    if (!rows) { rows = new Map((data.get(table) ?? []).map(row => [row[column], row])); byKey.set(key, rows); }
    return rows.get(value);
  };
  const targetValues = new Map<string, Set<Value>>();
  const inTarget = (table: string, column: string, value: Value) => {
    const key = `${table}.${column}`;
    let found = targetValues.get(key);
    if (!found) { found = new Set(targetTables.has(table) ? readRows(target, targetTables.get(table)!).map(row => row[column]) : []); targetValues.set(key, found); }
    return found.has(value);
  };
  const accountIds = new Set((data.get('line_accounts') ?? []).map(row => row.id));
  const cleared = new Map<Row, Set<string>>();
  const pending = [...selected].flatMap(([table, rows]) => [...rows].map(row => [table, row] as const));
  const unmapped = new Set<string>();
  while (pending.length) {
    const [name, row] = pending.pop()!;
    const table = tables.get(name)!;
    for (const foreign of table.foreignKeys) {
      const value = row[foreign.from];
      if (value === null || (name === 'line_accounts' && foreign.table === 'line_accounts')) {
        if (value !== null) cleared.set(row, (cleared.get(row) ?? new Set()).add(foreign.from));
        continue;
      }
      if (foreign.table === 'tenants') {
        if (value !== account.tenant_id) problems.push(`${name}.${foreign.from}: 別の統括を指しています`);
        continue;
      }
      const drop = () => {
        const column = table.columns.find(item => item.name === foreign.from)!;
        if (column.notnull || column.pk) problems.push(`${name}.${foreign.from}: 必須の参照先（${foreign.table}）を移せません`);
        else cleared.set(row, (cleared.get(row) ?? new Set()).add(foreign.from));
      };
      if (SHARED_PARENTS.has(foreign.table)) {
        if (foreign.table === 'staff_members' && !staff.missing.has(String(value))) continue;
        unmapped.add(String(value));
        drop();
        continue;
      }
      const parent = find(foreign.table, foreign.to, value);
      if (!parent) { problems.push(`${name}.${foreign.from}: 参照先（${foreign.table}）が移し元にありません`); continue; }
      if (selected.get(foreign.table)?.has(parent)) continue;
      if (exclusionReason(foreign.table)) {
        // 統括の共通の設定は、移し先に同じ番号の行があればそのまま指す。
        if (!inTarget(foreign.table, foreign.to, value)) drop();
        continue;
      }
      if (foreign.table === ORGANIZATIONS && organizations.length === 1) {
        replacements.set(String(parent.id), String(organizations[0].id));
        continue;
      }
      const owner = ownerColumns(tables.get(foreign.table)!).find(column => accountIds.has(parent[column]) && parent[column] !== options.accountId);
      if (owner || foreign.table === 'line_accounts') { drop(); continue; }
      selected.set(foreign.table, (selected.get(foreign.table) ?? new Set()).add(parent));
      pending.push([foreign.table, parent]);
    }
  }

  const report: TransferReport = { selected: {}, alreadyThere: {}, excluded: {}, clearedSecrets: {}, stopped: {}, mappedStaff: staff.map.size, unmappedStaff: unmapped.size, objectKeys: [] };
  const swaps = [...replacements].filter(([from, to]) => from !== to).concat(options.replaceText.map(pair => [...pair] as [string, string]));
  const rewrite = (value: Value) => typeof value === 'string'
    ? swaps.reduce((current, [from, to]) => current.includes(from) ? current.replaceAll(from, to) : current, value) : value;
  const keys = new Set<string>();
  const output = new Map<string, Row[]>();
  for (const [name, rows] of selected) {
    const table = tables.get(name)!, destination = targetTables.get(name);
    const names = table.columns.map(column => column.name);
    if (!destination || names.join() !== destination.columns.map(column => column.name).join()) {
      problems.push(`${name}: 移し元と移し先で列が違います`);
      continue;
    }
    const present = new Map(readRows(target, destination).map(row => [JSON.stringify(table.key.map(column => String(row[column]))), row]));
    const result: Row[] = [];
    for (const row of rows) {
      const next: Row = {};
      for (const column of table.columns) {
        let value = cleared.get(row)?.has(column.name) ? null : rewrite(row[column.name]);
        if (value !== null && value !== '' && SECRET_COLUMN.test(column.name)) {
          const label = `${name}.${column.name}`;
          if (IRREPLACEABLE_SECRETS.has(label)) problems.push(`${label}: 鍵が違うと読めなくなる値があります`);
          report.clearedSecrets[label] = (report.clearedSecrets[label] ?? 0) + 1;
          value = column.notnull ? '' : null;
        }
        const stop = STOPPED_STATES[name];
        if (stop?.column === column.name && typeof value === 'string' && stop.from.includes(value)) {
          report.stopped[name] = (report.stopped[name] ?? 0) + 1;
          value = stop.to;
        }
        const forced = FORCED_VALUES[name];
        if (forced && column.name in forced) value = forced[column.name];
        next[column.name] = value;
        const content = text(value);
        if (content && /(^|_)(r2|object|storage)_key$/.test(column.name)) keys.add(content);
        if (content) for (const match of content.matchAll(/\/images\/([A-Za-z0-9._/%-]+)/g)) keys.add(decodeURIComponent(match[1]));
      }
      const existing = present.get(JSON.stringify(table.key.map(column => String(next[column]))));
      if (existing) {
        if (names.every(column => same(existing[column], next[column])) || !ownerColumns(table).some(column => next[column] === options.accountId)) {
          report.alreadyThere[name] = (report.alreadyThere[name] ?? 0) + 1;
        } else problems.push(`${name}: 同じ番号で中身の違う行が移し先にあります`);
        continue;
      }
      result.push(next);
    }
    if (result.length) { output.set(name, result); report.selected[name] = result.length; }
  }
  report.objectKeys = [...keys].sort();

  describeExcluded(tables, data, options.accountId, report);
  for (const table of unclassifiedTables(tables)) {
    if (data.get(table)?.length) problems.push(`${table}: 扱いが決まっていない表に${data.get(table)!.length}行あります`);
  }
  const { importSql, rollbackSql } = statements(target, tables, output, problems);
  if (problems.length) throw new TransferBlocked([...new Set(problems)].sort());
  return { rows: output, importSql, rollbackSql, report };
}

/** 移さない表のうち、このアカウントの行の件数を状態ごとに数える（送信待ちの見落としを防ぐ）。 */
function describeExcluded(tables: Map<string, Table>, data: Map<string, Row[]>, accountId: string, report: TransferReport): void {
  for (const table of tables.values()) {
    const reason = exclusionReason(table.name);
    if (!reason) continue;
    const owners = ownerColumns(table);
    const rows = (data.get(table.name) ?? []).filter(row => !owners.length || owners.some(column => row[column] === accountId));
    if (!rows.length) continue;
    const byStatus: Record<string, number> = {};
    for (const row of rows) if (typeof row.status === 'string') byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;
    report.excluded[table.name] = { rows: rows.length, reason, ...(Object.keys(byStatus).length ? { byStatus } : {}) };
  }
}

/** 持ち主をたどれず、移さない表にも入っていない表。 */
export function unclassifiedTables(tables: Map<string, Table>): string[] {
  const reachable = new Set<string>(['line_accounts', ...SHARED_PARENTS]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const table of tables.values()) {
      if (reachable.has(table.name) || exclusionReason(table.name)) continue;
      if (ownerColumns(table).length || table.columns.some(column => column.name === 'line_message_account_key')
        || table.foreignKeys.some(foreign => !SHARED_PARENTS.has(foreign.table) && reachable.has(foreign.table))
        || table.columns.some(column => SOFT_REFERENCES[column.name]?.some(target => reachable.has(target.split('.')[0])))
        || [...tables.values()].some(child => reachable.has(child.name) && !SHARED_PARENTS.has(child.name) && child.foreignKeys.some(foreign => foreign.table === table.name))) {
        reachable.add(table.name);
        changed = true;
      }
    }
  }
  return [...tables.keys()].filter(name => !reachable.has(name) && !exclusionReason(name));
}

/** 取り込みの間だけ、対象の表のトリガーを外す。通知の予約や在庫の再計算を、移した行で起こさない。 */
function statements(target: DatabaseSync, tables: Map<string, Table>, output: Map<string, Row[]>, problems: string[]) {
  const triggers = (target.prepare(`SELECT name,tbl_name,sql FROM sqlite_schema WHERE type='trigger' ORDER BY name`).all() as Array<{ name: string; tbl_name: string; sql: string }>)
    .filter(trigger => output.has(trigger.tbl_name));
  const wrap = (body: string[]) => ['PRAGMA defer_foreign_keys = ON;', ...triggers.map(trigger => `DROP TRIGGER ${quote(trigger.name)};`), ...body,
    ...triggers.map(trigger => `${trigger.sql.replace(/;\s*$/, '')};`)];
  const insert: string[] = [], remove: string[] = [];
  for (const [name, rows] of output) {
    const table = tables.get(name)!;
    const columns = table.columns.map(column => column.name);
    for (const row of rows) {
      const statement = `INSERT INTO ${quote(name)} (${columns.map(quote).join(',')}) VALUES (${columns.map(column => literal(row[column])).join(',')});`;
      if (Buffer.byteLength(statement) > MAX_STATEMENT_BYTES) problems.push(`${name}: D1の1文の上限を超える行があります`);
      insert.push(statement);
      remove.push(`DELETE FROM ${quote(name)} WHERE ${table.key.map(column => `${quote(column)} IS ${literal(row[column])}`).join(' AND ')};`);
    }
  }
  return { importSql: wrap(insert), rollbackSql: wrap(remove.reverse()) };
}

/** 取り込んだ後のDBが、移した行だけ増えていて、ほかは変わっていないことを確かめる。 */
export function verifyTransfer(before: DatabaseSync, after: DatabaseSync, plan: TransferPlan): void {
  const problems: string[] = [];
  const schema = (db: DatabaseSync) => JSON.stringify(db.prepare(`SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name`).all());
  if (schema(before) !== schema(after)) problems.push('表・索引・トリガーの形が変わりました');
  for (const table of readTables(before).values()) {
    if (/^_cf_/.test(table.name)) continue;
    const serial = (row: Row) => table.columns.map(column => literal(row[column.name])).join('|');
    const expected = [...readRows(before, table), ...(plan.rows.get(table.name) ?? [])].map(serial).sort();
    const actual = readRows(after, table).map(serial).sort();
    if (expected.length !== actual.length) problems.push(`${table.name}: 行数が合いません（予定 ${expected.length}・実際 ${actual.length}）`);
    else if (expected.some((row, index) => row !== actual[index])) problems.push(`${table.name}: 中身が合いません`);
  }
  if (after.prepare('PRAGMA foreign_key_check').all().length) problems.push('参照の食い違いがあります');
  if (problems.length) throw new TransferBlocked(problems);
}

export { EXCLUDED };
