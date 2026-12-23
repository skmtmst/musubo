import { DatabaseSync } from 'node:sqlite';
import { exclusionReason, FORCED_VALUES, IRREPLACEABLE_SECRETS, SECRET_COLUMN, SHARED_PARENTS, SOFT_REFERENCES, STOPPED_STATES } from './policy.js';

export type Value = string | number | bigint | null | Uint8Array;
export type Row = Record<string, Value>;
/** 複数の列で1つの親を指す参照は、from と to に同じ順で並ぶ。order は親の主キーの何番目か。 */
type ForeignKey = { from: string[]; table: string; to: string[]; order: number[] };
type Column = { name: string; type: string; notnull: number; pk: number };
export type Table = { name: string; columns: Column[]; key: string[]; foreignKeys: ForeignKey[] };

export type TransferOptions = {
  accountId: string;
  /** 移し元の文字列を、移し先の文字列へ置き換える（APIのホスト名など）。 */
  replaceText: ReadonlyArray<readonly [string, string]>;
  /** これより後の予定は生かし、前の予定は止める。 */
  keepAfter: Date;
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
  /** shared は、アカウントを見分ける列が無く、環境全体の件数しか出せない表。 */
  excluded: Record<string, { rows: number; reason: string; shared: boolean; byStatus?: Record<string, number> }>;
  clearedSecrets: Record<string, number>;
  /** 動き出さないように止めた予約・途中の送信の件数。 */
  stopped: Record<string, number>;
  /** 本番で続けて動く、これからの予定の件数。 */
  keptSchedules: Record<string, number>;
  /** 移さない行を指していたため、空にした参照の件数。 */
  clearedReferences: Record<string, number>;
  /** 統括の組織だけに付いていて、どの店の行でもないため移さない行。 */
  sharedLeft: Record<string, number>;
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
    const links = db.prepare(`PRAGMA foreign_key_list(${quote(name)})`).all() as Array<{ id: number; seq: number; from: string; table: string; to: string | null }>;
    // 複数の列で1つの親を指す参照は、組のまま扱う。1列ずつ見ると、ほかの店の行を親や子と取り違える。
    const foreignKeys = [...new Set(links.map(link => link.id))].map(id => {
      const columnsOf = links.filter(link => link.id === id).sort((a, b) => a.seq - b.seq);
      // 移すのは1つの統括の中だけなので、組の中の統括の列は見分けに使わない。
      const used = columnsOf.length > 1 ? columnsOf.filter(link => link.from !== 'tenant_id') : columnsOf;
      return { table: columnsOf[0].table, from: used.map(link => link.from), to: used.map(link => link.to ?? ''), order: used.map(link => link.seq) };
    });
    // 主キーの無い表は、全部の列の組で同じ行かを見分ける。
    tables.set(name, { name, columns, key: key.length ? key : columns.map(column => column.name), foreignKeys });
  }
  for (const table of tables.values()) {
    for (const foreign of table.foreignKeys) foreign.to = foreign.to.map((column, index) => column || (tables.get(foreign.table)?.key[foreign.order[index]] ?? 'id'));
  }
  return tables;
}

/** 組にした列の値を1つの鍵にする。1つでも空なら、データベースと同じく参照していないとみなす。 */
function linkKey(row: Row, columns: readonly string[]): string | null {
  const values = columns.map(column => row[column]);
  return values.some(value => value === null) ? null : JSON.stringify(values.map(value => [typeof value, String(value)]));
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
function selectOwned(tables: Map<string, Table>, data: Map<string, Row[]>, accountId: string,
  selected = new Map<string, Set<Row>>(), notMine: ReadonlySet<Row> = new Set()): Map<string, Set<Row>> {
  const accounts = new Set((data.get('line_accounts') ?? []).map(row => row.id));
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
    const values = new Map<string, Set<string | null>>();
    const pointsToSelected = (row: Row, from: readonly string[], table: string, to: readonly string[]) => {
      const link = linkKey(row, from);
      if (link === null) return false;
      const key = `${table}.${to.join()}`;
      let found = values.get(key);
      if (!found) { found = new Set([...(selected.get(table) ?? [])].map(parent => linkKey(parent, to))); values.set(key, found); }
      return found.has(link);
    };
    for (const table of tables.values()) {
      if (table.name === 'line_accounts' || table.name === ORGANIZATIONS || SHARED_PARENTS.has(table.name) || exclusionReason(table.name)) continue;
      const owners = ownerColumns(table);
      const parents = table.foreignKeys.filter(foreign => !SHARED_PARENTS.has(foreign.table) && foreign.table !== table.name);
      const linked = new Set(table.foreignKeys.flatMap(foreign => foreign.from));
      const soft = Object.entries(SOFT_REFERENCES).filter(([column]) => !linked.has(column) && table.columns.some(item => item.name === column))
        .flatMap(([column, targets]) => targets.map(target => [column, ...target.split('.')] as [string, string, string]))
        .filter(([, target]) => target !== table.name && tables.has(target));
      for (const row of data.get(table.name) ?? []) {
        if (selected.get(table.name)?.has(row) || notMine.has(row)) continue;
        if (owners.some(column => row[column] !== accountId && accounts.has(row[column]))) continue;
        const mine = owners.some(column => row[column] === accountId) || row.line_message_account_key === `account:${accountId}`
          || parents.some(foreign => pointsToSelected(row, foreign.from, foreign.table, foreign.to))
          || soft.some(([column, target, key]) => pointsToSelected(row, [column], target, [key]));
        if (mine && add(table.name, row)) changed = true;
      }
    }
  }
  return selected;
}

/** 文章の中の「50%」のような、符号になっていない文字はそのまま扱う。 */
function decodeKey(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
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
  if (value.includes('\0')) throw new TransferBlocked(['文字列として扱えない値があります']);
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

  // ほかのアカウントの行を先に確かめ、共有の親をたどったときに混ざらないようにする。
  const own = selectOwned(tables, data, options.accountId);
  const mine = new Set([...own.values()].flatMap(rows => [...rows]));
  const notMine = new Set((data.get('line_accounts') ?? []).filter(row => row.id !== options.accountId)
    .flatMap(row => [...selectOwned(tables, data, String(row.id)).values()].flatMap(rows => [...rows])).filter(row => !mine.has(row)));
  const selected = own;
  const staff = staffMapping(data.get('staff_members') ?? [], readRows(target, targetTables.get('staff_members')!), account.tenant_id);
  const replacements = new Map<string, string>(staff.map);

  // 統括の組織は、移し先にもう1つ作らず、同じ統括の組織を使う。
  const organizations = readRows(target, targetTables.get(ORGANIZATIONS)!).filter(row => row.tenant_id === account.tenant_id);
  if (organizations.length > 1) problems.push(`rt_organizations: 移し先の同じ統括に組織が${organizations.length}件あり、1つに決められません`);

  // 選んだ行が指す親（統括で共有するタグ・フォルダ・組織など）は、移し先に無ければ一緒に運ぶ。
  const byKey = new Map<string, Map<string | null, Row>>();
  const find = (table: string, columns: readonly string[], link: string) => {
    const key = `${table}.${columns.join()}`;
    let rows = byKey.get(key);
    if (!rows) { rows = new Map((data.get(table) ?? []).map(row => [linkKey(row, columns), row])); byKey.set(key, rows); }
    return rows.get(link);
  };
  const targetValues = new Map<string, Set<string | null>>();
  const inTarget = (table: string, columns: readonly string[], link: string) => {
    const key = `${table}.${columns.join()}`;
    let found = targetValues.get(key);
    if (!found) { found = new Set(targetTables.has(table) ? readRows(target, targetTables.get(table)!).map(row => linkKey(row, columns)) : []); targetValues.set(key, found); }
    return found.has(link);
  };
  const accountIds = new Set((data.get('line_accounts') ?? []).map(row => row.id));
  const cleared = new Map<Row, Set<string>>();
  const size = () => [...selected.values()].reduce((sum, rows) => sum + rows.size, 0);
  const expand = () => {
    const before = size();
    selectOwned(tables, data, options.accountId, selected, notMine);
    return size() > before;
  };
  const unmapped = new Set<string>();
  const droppedReferences: string[] = [];
  const visited = new Set<Row>();
  const next = () => {
    for (const [table, rows] of selected) for (const row of rows) if (!visited.has(row)) return [table, row] as const;
    return null;
  };
  // 親を足したら、その親にぶら下がる行（フォームの版など）も選び直す。新しい行が無くなるまで繰り返す。
  for (let item = next(); item || expand(); item = next()) {
    if (!item) continue;
    const [name, row] = item;
    visited.add(row);
    const table = tables.get(name)!;
    for (const foreign of table.foreignKeys) {
      const link = linkKey(row, foreign.from), value = row[foreign.from[0]], label = `${name}.${foreign.from.join('+')}`;
      const clear = (column: string) => cleared.set(row, (cleared.get(row) ?? new Set()).add(column));
      if (link === null) continue;
      if (name === 'line_accounts' && foreign.table === 'line_accounts') {
        for (const column of foreign.from) clear(column);
        continue;
      }
      if (foreign.table === 'tenants') {
        if (value !== account.tenant_id) problems.push(`${label}: 別の統括を指しています`);
        continue;
      }
      const drop = () => {
        // 組のうち1列を空にすれば参照は外れる。持ち主の列は空にしない。
        const optional = foreign.from.filter(column => table.columns.some(item => item.name === column && !item.notnull && !item.pk))
          .find(column => !ownerColumns(table).includes(column) || foreign.from.length === 1);
        if (!optional) problems.push(`${label}: 必須の参照先（${foreign.table}）を移せません`);
        else {
          clear(optional);
          droppedReferences.push(`${name}.${optional}`);
        }
      };
      if (SHARED_PARENTS.has(foreign.table)) {
        if (foreign.table === 'staff_members' && !staff.missing.has(String(value))) continue;
        unmapped.add(String(value));
        drop();
        continue;
      }
      const parent = find(foreign.table, foreign.to, link);
      if (!parent) { problems.push(`${label}: 参照先（${foreign.table}）が移し元にありません`); continue; }
      if (selected.get(foreign.table)?.has(parent)) continue;
      if (exclusionReason(foreign.table)) {
        // 統括の共通の設定は、移し先に同じ番号の行があればそのまま指す。
        if (!inTarget(foreign.table, foreign.to, link)) drop();
        continue;
      }
      if (foreign.table === ORGANIZATIONS && organizations.length === 1) {
        replacements.set(String(parent.id), String(organizations[0].id));
        continue;
      }
      const owner = ownerColumns(tables.get(foreign.table)!).find(column => accountIds.has(parent[column]) && parent[column] !== options.accountId);
      if (owner || notMine.has(parent) || foreign.table === 'line_accounts') { drop(); continue; }
      selected.set(foreign.table, (selected.get(foreign.table) ?? new Set()).add(parent));
    }
  }

  const report: TransferReport = { selected: {}, alreadyThere: {}, excluded: {}, clearedSecrets: {}, stopped: {}, keptSchedules: {}, clearedReferences: {}, sharedLeft: {}, mappedStaff: staff.map.size, unmappedStaff: unmapped.size, objectKeys: [] };
  for (const label of droppedReferences) report.clearedReferences[label] = (report.clearedReferences[label] ?? 0) + 1;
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
    const serial = table.columns.find(column => column.pk && column.type.toUpperCase() === 'INTEGER' && table.key.length === 1);
    let nextSerial = serial ? readRows(target, destination).reduce((max, row) => (row[serial.name] as bigint) > max ? row[serial.name] as bigint : max, 0n) : 0n;
    if (serial && [...tables.values()].some(other => other.foreignKeys.some(foreign => foreign.table === name))) problems.push(`${name}: 連番を指す表があり、番号を振り直せません`);
    const present = new Map(readRows(target, destination).map(row => [JSON.stringify(table.key.map(column => String(row[column]))), row]));
    const owners = ownerColumns(table).filter(column => [...rows].some(row => row[column] === options.accountId));
    const result: Row[] = [];
    for (const row of rows) {
      const next: Row = {};
      if (serial) nextSerial += 1n;
      for (const column of table.columns) {
        let value = cleared.get(row)?.has(column.name) ? null : rewrite(row[column.name]);
        if (value !== null && value !== '' && SECRET_COLUMN.test(column.name)) {
          const label = `${name}.${column.name}`;
          if (IRREPLACEABLE_SECRETS.has(label)) problems.push(`${label}: 鍵が違うと読めなくなる値があります`);
          report.clearedSecrets[label] = (report.clearedSecrets[label] ?? 0) + 1;
          value = column.notnull ? '' : null;
        }
        const stop = STOPPED_STATES[name];
        if (stop?.column === column.name && typeof value === 'string' && value in stop.to) {
          const due = stop.keepAfter ? Date.parse(String(row[stop.keepAfter])) : Number.NaN;
          if (value !== 'failed' && due > options.keepAfter.getTime()) report.keptSchedules[name] = (report.keptSchedules[name] ?? 0) + 1;
          else {
            report.stopped[name] = (report.stopped[name] ?? 0) + 1;
            value = stop.to[value];
          }
        }
        const forced = FORCED_VALUES[name];
        if (forced && column.name in forced) value = forced[column.name];
        // 連番は環境ごとに独立しているので、本番の続きの番号にする。
        next[column.name] = column === serial ? nextSerial : value;
        const content = text(value);
        if (content && /(^|_)(r2|object|storage)_key$/.test(column.name)) keys.add(content);
        if (content) for (const match of content.matchAll(/\/images\/([A-Za-z0-9._/%-]+)/g)) keys.add(decodeKey(match[1]));
      }
      const existing = present.get(JSON.stringify(table.key.map(column => String(next[column]))));
      if (existing) {
        // 統括で共有する行は、作成・更新の日時だけの違いなら同じ行とみなす。
        if (names.every(column => same(existing[column], next[column]) || (!owners.length && /_at$/.test(column)))) {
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
  const sourceOrganizations = new Set((data.get(ORGANIZATIONS) ?? []).filter(row => row.tenant_id === account.tenant_id).map(row => row.id));
  for (const table of tables.values()) {
    const column = table.foreignKeys.find(foreign => foreign.table === ORGANIZATIONS)?.from[0];
    if (!column || exclusionReason(table.name)) continue;
    const left = (data.get(table.name) ?? []).filter(row => sourceOrganizations.has(row[column]) && !selected.get(table.name)?.has(row) && !notMine.has(row)).length;
    if (left) report.sharedLeft[table.name] = left;
  }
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
    report.excluded[table.name] = { rows: rows.length, reason, shared: !owners.length, ...(Object.keys(byStatus).length ? { byStatus } : {}) };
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

/** 手元の写しで、移した行だけが増え、ほかは変わっていないことを確かめる。 */
export function verifyTransfer(before: DatabaseSync, after: DatabaseSync, plan: TransferPlan): void {
  const problems = schemaChanges(before, after);
  for (const table of readTables(before).values()) {
    const expected = [...readRows(before, table), ...(plan.rows.get(table.name) ?? [])].map(row => serialize(table, row)).sort();
    const actual = readRows(after, table).map(row => serialize(table, row)).sort();
    if (expected.length !== actual.length) problems.push(`${table.name}: 行数が合いません（予定 ${expected.length}・実際 ${actual.length}）`);
    else if (expected.some((row, index) => row !== actual[index])) problems.push(`${table.name}: 中身が合いません`);
  }
  if (after.prepare('PRAGMA foreign_key_check').all().length) problems.push('参照の食い違いがあります');
  if (problems.length) throw new TransferBlocked(problems);
}

/** 本番は動き続けているので、移した行だけを数える。ほかの行の増減は比べない。 */
export function importedRows(after: DatabaseSync, plan: TransferPlan): { expected: number; present: number; matching: number } {
  const tables = readTables(after);
  const count = { expected: 0, present: 0, matching: 0 };
  for (const [name, rows] of plan.rows) {
    const table = tables.get(name)!;
    const key = (row: Row) => JSON.stringify(table.key.map(column => String(row[column])));
    const actual = new Map(readRows(after, table).map(row => [key(row), serialize(table, row)]));
    for (const row of rows) {
      count.expected += 1;
      const found = actual.get(key(row));
      if (found !== undefined) count.present += 1;
      if (found === serialize(table, row)) count.matching += 1;
    }
  }
  return count;
}

const serialize = (table: Table, row: Row) => table.columns.map(column => literal(row[column.name])).join('|');

/** 表・索引・トリガーの形を比べる。取り込みではトリガーを外して戻すため。 */
export function schemaChanges(before: DatabaseSync, after: DatabaseSync): string[] {
  const schema = (db: DatabaseSync) => JSON.stringify(db.prepare(`SELECT type,name,tbl_name,sql FROM sqlite_schema
    WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY type,name`).all());
  return schema(before) === schema(after) ? [] : ['表・索引・トリガーの形が変わりました'];
}
