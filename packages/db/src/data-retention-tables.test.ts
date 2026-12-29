import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  GLOBAL_CASCADE_DECISIONS,
  MULTI_ACCOUNT_SCOPES,
  NOT_R2_KEY_COLUMNS,
  PURGE_KEPT_ROWS,
  PURGE_KEY_LEDGER,
  R2_KEY_REFERENCE_COLUMNS,
  RETENTION_FOREIGN_KEYS,
  RETENTION_R2_KEY_COLUMNS,
  RETENTION_TABLES,
  SHARED_PARENT_SCOPES,
  ownerTraceKeepCondition,
  ownerTraceLinks,
  purgeKeepReferencedCondition,
  purgeKeptLedgerTables,
  purgeLedgerTables,
  purgeTablesChildFirst,
  scopePassesSharedParent,
  scopePassesSharingRoot,
  sharedRowsKeptCondition,
  tenantScopeCondition,
} from './data-retention-tables.js';

/*
 * ★36-2 退会後の顧客データ削除。
 *
 * 表を1つ足して分類を書き忘れると、その表の顧客データだけが消えずに残る。
 * 設計書を読み直さないと気づけないので、ここで bootstrap.sql と分類表を
 * 突き合わせて落とす。条件式も実際の SQLite に通して、列名の打ち間違いを
 * 本番の削除処理より先に見つける。
 */

const packageRoot = join(import.meta.dirname, '..');

let sqlite: Database.Database;
/** bootstrap.sql に実在する表の名前。 */
let schemaTables: Set<string>;

beforeAll(() => {
  sqlite = new Database(':memory:');
  sqlite.exec(readFileSync(join(packageRoot, 'bootstrap.sql'), 'utf8'));
  schemaTables = new Set(
    sqlite
      .prepare<[], { name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
      )
      .all()
      .map((row) => row.name),
  );
});

function columnsOf(table: string): Set<string> {
  const rows = sqlite.prepare<[], { name: string }>(`PRAGMA table_info(${table})`).all();
  return new Set(rows.map((row) => row.name));
}

describe('保存期限の分類表', () => {
  it('同じ表の分類を複数書かない', () => {
    const duplicates = sqlite.prepare(`SELECT key, count(*) AS count FROM json_each(?) GROUP BY key HAVING count(*) > 1 ORDER BY key`);
    expect(duplicates.all('{"same":1,"same":2}')).toEqual([{ key: 'same', count: 2 }]);
    const source = readFileSync(join(packageRoot, 'src/data-retention-tables.json'), 'utf8');
    expect(duplicates.all(source)).toEqual([]);
  });
  it('契約先が追加した媒体は子の参照より後に消去し、標準媒体と移行監査を混ぜない', () => {
    expect(RETENTION_TABLES.rt_media).toEqual({ category: 'purge', scope: { by: 'tenant', column: 'tenant_id' } });
    expect(tenantScopeCondition('rt_media')).toBe('rt_media.tenant_id = ?');
    expect(RETENTION_TABLES.rt_media_tenant_migration_map.category).toBe('retain');
    expect(RETENTION_TABLES.rt_media_unattributed.category).toBe('global');
    const order = purgeTablesChildFirst();
    for (const child of ['rt_reservations','rt_inbound_emails','rt_email_digests','rt_store_media_links','rt_store_media_email_settings','rt_held_reservation_emails','rt_media_verifications']) {
      expect(order.indexOf(child)).toBeLessThan(order.indexOf('rt_media'));
    }
  });
  it('匿名化の印を含む飲食予約は統括の消去対象', () => {
    expect(columnsOf('rt_reservations').has('customer_anonymized')).toBe(true);
    expect(RETENTION_TABLES.rt_reservations).toMatchObject({ category: 'purge', scope: { by: 'parent', parent: 'rt_stores' } });
  });

  it('店舗の統括管理者の所属は担当者への依存が深くなっても先に消す', () => {
    const original = RETENTION_TABLES.staff_members;
    RETENTION_TABLES.test_retention_parent = { category: 'purge', scope: { by: 'tenant', column: 'tenant_id' } };
    RETENTION_TABLES.test_retention_middle = { category: 'purge', scope: { by: 'parent', column: 'parent_id', parent: 'test_retention_parent', parentColumn: 'id' } };
    RETENTION_TABLES.staff_members = { category: 'purge', scope: { by: 'parent', column: 'parent_id', parent: 'test_retention_middle', parentColumn: 'id' } };
    try {
      const order = purgeTablesChildFirst();
      expect(order.indexOf('line_account_hq_admin_memberships')).toBeLessThan(order.indexOf('staff_members'));
      expect(order.indexOf('line_account_hq_admin_memberships')).toBeLessThan(order.indexOf('line_accounts'));
    } finally {
      RETENTION_TABLES.staff_members = original;
      delete RETENTION_TABLES.test_retention_parent;
      delete RETENTION_TABLES.test_retention_middle;
    }
  });
  it('パスキーと統括管理者の所属を分類し、参照する親より先に消す', () => {
    const expected = {
      staff_passkeys: { category: 'purge', scope: { by: 'parent', column: 'staff_id', parent: 'staff_members', parentColumn: 'id' } },
      staff_passkey_challenges: { category: 'purge', scope: { by: 'parent', column: 'staff_id', parent: 'staff_members', parentColumn: 'id' } },
      line_account_hq_admin_memberships: { category: 'purge', scope: { by: 'lineAccount', column: 'line_account_id' } },
    };
    const missing = [...schemaTables].filter(name => !RETENTION_TABLES[name]);
    const order = purgeTablesChildFirst();
    for (const [table, entry] of Object.entries(expected)) {
      expect(RETENTION_TABLES[table]).toEqual(entry);
      expect(missing).not.toContain(table);
      expect(order.indexOf(table)).toBeGreaterThanOrEqual(0);
      expect(order.indexOf(table)).toBeLessThan(order.indexOf('staff_members'));
    }
    expect(order.indexOf('line_account_hq_admin_memberships')).toBeLessThan(order.indexOf('line_accounts'));
  });
  it('統括のテスト票と保存した検索は参照先を消す前に消す', () => {
    const order = purgeTablesChildFirst();
    expect(order.indexOf('hq_form_test_tokens')).toBeLessThan(order.indexOf('hq_template_versions'));
    expect(order.indexOf('hq_form_test_tokens')).toBeLessThan(order.indexOf('staff_members'));
    expect(order.indexOf('hq_broadcast_saved_views')).toBeLessThan(order.indexOf('staff_members'));
    expect(order.indexOf('hq_template_saved_views')).toBeLessThan(order.indexOf('staff_members'));
    expect(tenantScopeCondition('hq_form_test_tokens')).toContain('hq_form_test_tokens.tenant_id = ?');
    expect(tenantScopeCondition('hq_broadcast_saved_views')).toContain('hq_broadcast_saved_views.tenant_id = ?');
    expect(tenantScopeCondition('hq_template_saved_views')).toContain('hq_template_saved_views.tenant_id = ?');
  });
  it('bootstrap.sql の表がすべて分類されている', () => {
    const missing = [...schemaTables].filter((name) => !RETENTION_TABLES[name]).sort();
    expect(
      missing,
      `分類されていない表があります。packages/db/src/data-retention-tables.json に ` +
        `purge(顧客データ) / retain(監査・支払・審査) / global(統括に紐づかない) のどれかを足してください: ` +
        missing.join(', '),
    ).toEqual([]);
  });

  it('分類表に、もう無くなった表が残っていない', () => {
    const stale = Object.keys(RETENTION_TABLES)
      .filter((name) => !schemaTables.has(name))
      .sort();
    expect(stale, `bootstrap.sql に無い表が分類表に残っています: ${stale.join(', ')}`).toEqual([]);
  });

  it('紐づけに使う列が実在する', () => {
    const broken: string[] = [];
    for (const [table, entry] of Object.entries(RETENTION_TABLES)) {
      if (!entry.scope) continue;
      if (!columnsOf(table).has(entry.scope.column)) {
        broken.push(`${table}.${entry.scope.column}`);
      }
      if (entry.scope.by === 'parent') {
        const parent = RETENTION_TABLES[entry.scope.parent];
        if (!parent) broken.push(`${table} -> 親 ${entry.scope.parent} が分類表に無い`);
        else if (!parent.scope) broken.push(`${table} -> 親 ${entry.scope.parent} が統括に紐づかない`);
        else if (!columnsOf(entry.scope.parent).has(entry.scope.parentColumn)) {
          broken.push(`${entry.scope.parent}.${entry.scope.parentColumn}`);
        }
      }
    }
    expect(broken).toEqual([]);
  });

  it('global の表には紐づけが無く、purge/retain の表には紐づけがある', () => {
    const wrong: string[] = [];
    for (const [table, entry] of Object.entries(RETENTION_TABLES)) {
      if (entry.category === 'global' && entry.scope) wrong.push(`${table}: global なのに紐づけがある`);
      if (entry.category === 'purge' && !entry.scope) wrong.push(`${table}: purge なのに紐づけが無い`);
    }
    expect(wrong).toEqual([]);
  });

  it('監査・支払・審査の表は purge に入っていない', () => {
    // 分類を間違えて消してしまうと取り戻せない。名前で分かる分だけでも止める。
    const mustRetain = [
      'audit_events',
      'billing_events',
      'billing_invoices',
      'stripe_events',
      'platform_audit_logs',
      'login_audit',
      'pii_reveal_logs',
      'tenant_data_purge_audit',
      'nen_photo_review_events',
      'site_consent_days',
    ];
    for (const table of mustRetain) {
      expect(RETENTION_TABLES[table]?.category, `${table} は消してはいけない`).toBe('retain');
    }
  });
});

describe('削除する行を選ぶ条件', () => {
  it('purge の全表で、実際の SQLite が条件式を受け付ける', () => {
    const failures: string[] = [];
    for (const table of purgeTablesChildFirst()) {
      const sql = `SELECT COUNT(*) AS n FROM ${table} WHERE ${tenantScopeCondition(table)}`;
      try {
        // 行は無くてよい。列名と表名が実在することを SQLite 自身に確かめさせる。
        sqlite.prepare(sql).get('tenant-not-found');
      } catch (error) {
        failures.push(`${table}: ${(error as Error).message}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('統括IDを入れる場所がちょうど1つになる', () => {
    for (const table of purgeTablesChildFirst()) {
      const marks = tenantScopeCondition(table).split('?').length - 1;
      expect(marks, `${table} の条件式`).toBe(1);
    }
  });

  it('公開受信の記録は種類と統括を両方照合し、両方の親より先に消す', () => {
    sqlite.exec('SAVEPOINT ingress_retention');
    try {
      sqlite.exec(`
        INSERT INTO tenants(id,name) VALUES('ingress-a','A'),('ingress-b','B');
        INSERT INTO line_accounts(id,tenant_id,name,channel_id,channel_access_token,channel_secret)
          VALUES('ingress-account-a','ingress-a','A','ingress-channel-a','test','test'),
                ('ingress-account-b','ingress-b','B','ingress-channel-b','test','test');
        INSERT INTO conversion_points(id,name,event_type,tenant_id)
          VALUES('ingress-point-a','A','manual','ingress-a'),('ingress-point-b','B','manual','ingress-b');
        INSERT INTO measurement_sites(id,line_account_id,label)
          VALUES('ingress-point-b','ingress-account-a','A'),('ingress-point-a','ingress-account-b','B');
        INSERT INTO public_ingress_receipts(kind,scope_id,receipt_key,received_at)
          VALUES('conversion_nonce','ingress-point-a','one','2026-10-16'),
                ('conversion_nonce','ingress-point-b','two','2026-10-16'),
                ('site_event','ingress-point-b','three','2026-10-16'),
                ('site_event','ingress-point-a','four','2026-10-16');
      `);
      const predicate = tenantScopeCondition('public_ingress_receipts');
      sqlite.prepare(`DELETE FROM public_ingress_receipts WHERE ${predicate}`).run('ingress-a');
      expect(sqlite.prepare('SELECT kind,scope_id FROM public_ingress_receipts ORDER BY kind').all()).toEqual([
        { kind: 'conversion_nonce', scope_id: 'ingress-point-b' },
        { kind: 'site_event', scope_id: 'ingress-point-a' },
      ]);
      const order = purgeTablesChildFirst();
      for (const parent of ['conversion_points', 'measurement_sites', 'line_accounts']) {
        expect(order.indexOf('public_ingress_receipts')).toBeLessThan(order.indexOf(parent));
      }
      expect(order.indexOf('incoming_webhook_queue')).toBeLessThan(order.indexOf('incoming_webhooks'));
      expect(order.indexOf('operator_notification_occurrences')).toBeLessThan(order.indexOf('notification_instances'));
    } finally {
      sqlite.exec('ROLLBACK TO ingress_retention; RELEASE ingress_retention');
    }
  });

  it('画像を削除時の自動処理なしで参照する表は原本より先に消す',()=>{
    const order=purgeTablesChildFirst();
    for(const table of schemaTables) {
      const refs=sqlite.prepare(`PRAGMA foreign_key_list("${table}")`).all() as Array<{table:string;on_delete:string}>;
      if(!refs.some(fk=>fk.table==='media' && ['NO ACTION','RESTRICT'].includes(fk.on_delete))) continue;
      expect(order,`${table} が画像を参照したまま保持される`).toContain(table);
      expect(order.indexOf(table),table).toBeLessThan(order.indexOf('media'));
    }
  });

  it('子の表が親より先に消される順番で返る', () => {
    const order = purgeTablesChildFirst();
    const position = new Map(order.map((name, index) => [name, index]));
    for (const table of order) {
      const scope = RETENTION_TABLES[table].scope;
      if (scope?.by !== 'parent') continue;
      const parentIndex = position.get(scope.parent);
      // 親が retain / global なら順番の対象外。
      if (parentIndex === undefined) continue;
      expect(position.get(table), `${table} は親 ${scope.parent} より先`).toBeLessThan(parentIndex);
    }
  });
});

describe('画像(R2)の鍵を持つ列', () => {
  it('列が実在し、その表が purge に入っているか retain として除かれている', () => {
    for (const { table, column } of RETENTION_R2_KEY_COLUMNS) {
      expect(schemaTables.has(table), `${table} が bootstrap.sql に無い`).toBe(true);
      expect(columnsOf(table).has(column), `${table}.${column} が無い`).toBe(true);
      expect(RETENTION_TABLES[table]).toBeDefined();
    }
  });

  it('同じ鍵を使う行を確かめる列が bootstrap.sql に実在する', () => {
    for (const { table, column } of R2_KEY_REFERENCE_COLUMNS) {
      expect(columnsOf(table).has(column), `${table}.${column} が無い`).toBe(true);
    }
  });

  it('削除対象の表を連鎖削除で指す基盤の表は、残すか消すかを1表ずつ決めてある', () => {
    // 決めていない基盤の表が増えたら、ここで落とす。残すか消すかを書いてから足す。
    const cascading = new Set(RETENTION_FOREIGN_KEYS
      .filter((edge) => edge.onDelete === 'CASCADE'
        && RETENTION_TABLES[edge.child]?.category === 'global'
        && RETENTION_TABLES[edge.parent]?.category === 'purge')
      .map((edge) => edge.child));
    expect([...cascading].sort()).toEqual(Object.keys(GLOBAL_CASCADE_DECISIONS).sort());
    expect(GLOBAL_CASCADE_DECISIONS.platform_admins.keep).toBe(true);
    expect(GLOBAL_CASCADE_DECISIONS.platform_admin_invites.keep).toBe(true);
    for (const [table, decision] of Object.entries(GLOBAL_CASCADE_DECISIONS)) {
      expect(decision.reason.length, `${table} の理由`).toBeGreaterThan(0);
    }
  });

  it('bootstrap.sql にある画像の鍵の列を取りこぼしていない', () => {
    // 新しい表が R2 の鍵を持ったのに一覧へ足し忘れると、行だけ消えて画像が残る。
    // 鍵らしい名前（r2_key・object_key・attachment_keys・keys_json・*_key の写し）の列は、
    // R2 の鍵の一覧か、鍵ではない一覧のどちらかに入っていること。
    const known = new Set(R2_KEY_REFERENCE_COLUMNS.map(({ table, column }) => `${table}.${column}`));
    const found: string[] = [];
    for (const table of schemaTables) {
      for (const column of columnsOf(table)) {
        if (!/(^|_)(r2_keys?|object_keys?|attachment_keys|keys_json|original_key|review_key|public_key|source_key|image_key|file_key|storage_key)$/.test(column)) continue;
        const key = `${table}.${column}`;
        if (!known.has(key) && !(key in NOT_R2_KEY_COLUMNS)) found.push(key);
      }
    }
    expect(
      found.sort(),
      `画像の鍵らしい列が一覧にありません。R2_KEY_REFERENCE_COLUMNS へ足すか、NOT_R2_KEY_COLUMNS に理由を書いてください: ${found.join(', ')}`,
    ).toEqual([]);
    for (const key of Object.keys(NOT_R2_KEY_COLUMNS)) {
      const [table, column] = key.split('.');
      expect(columnsOf(table).has(column), `${key} が無い`).toBe(true);
      expect(known.has(key), `${key} は鍵の一覧と鍵ではない一覧の両方にある`).toBe(false);
    }
  });

  it('鍵の JSON 配列・条件付きの鍵の列は、その形で bootstrap.sql の文に通る', () => {
    expect(R2_KEY_REFERENCE_COLUMNS.filter((entry) => entry.json).map((entry) => `${entry.table}.${entry.column}`).sort())
      .toEqual(['hq_media_cleanup_jobs.keys_json', 'hq_support_messages.attachment_keys', 'hq_support_requests.attachment_keys']);
    for (const entry of R2_KEY_REFERENCE_COLUMNS.filter((item) => item.when)) {
      expect(() => sqlite.prepare(`SELECT ${entry.column} FROM ${entry.table} AS t WHERE ${entry.when!('t')}`).all()).not.toThrow();
    }
    // ファイルの検査記録は、表の注記どおり3つの種類だけが鍵を持つ。
    const scanCheck = sqlite.prepare<[], { sql: string }>(`SELECT sql FROM sqlite_master WHERE name = 'media_file_scans'`).get()!.sql;
    expect(scanCheck).toContain('form_file / broadcast_asset / generic_image は R2 キーを subject_id に入れる');
  });
});


describe('画像の台帳の持ち主をたどる行', () => {
  it('行を残す台帳の種類ごとに、所属をたどる途中の表（親・店・本部の台帳）を全部、残す条件に入れる', () => {
    const ledgers = new Set(R2_KEY_REFERENCE_COLUMNS.map((entry) => entry.table).filter((table) => RETENTION_TABLES[table]?.category === 'purge'));
    expect([...purgeLedgerTables()].sort()).toEqual([...ledgers].sort());
    const kept = [...ledgers].filter((table) => PURGE_KEPT_ROWS[table]);
    expect([...purgeKeptLedgerTables()].sort()).toEqual(kept.sort());
    const missing: string[] = [];
    for (const ledger of kept) {
      for (let current = ledger, depth = 0; depth < 10; depth += 1) {
        const scope = RETENTION_TABLES[current]?.scope;
        const through = scope?.by === 'parent' ? [scope.parent] : scope?.by === 'lineAccount' ? ['line_accounts']
          : scope?.by === 'hqMedia' ? ['line_accounts', 'hq_media'] : [];
        for (const table of through) if (!ownerTraceLinks().has(table)) missing.push(`${ledger}: ${table}`);
        if (scope?.by !== 'parent') break;
        current = scope.parent;
      }
    }
    expect(missing).toEqual([]);
  });

  it('店に属さないメディアの行が残る間は本部の台帳を、店のメディアの行が残る間は店を消さず、無くなれば消せる', () => {
    sqlite.exec('SAVEPOINT owner_trace_test');
    try {
      sqlite.exec(`INSERT INTO tenants(id,name) VALUES('trace-a','A');
        INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('trace-acc','tr','A','t','s','trace-a');
        INSERT INTO media(id,line_account_id,kind,filename,mime_type,size_bytes,r2_key) VALUES
          ('trace-m-hq',NULL,'image','a.png','image/png',1,'private/hq-media/trace-a/a.png'),
          ('trace-m-store','trace-acc','image','b.png','image/png',1,'media/trace-a/b.png');
        INSERT INTO hq_media(id,tenant_id,media_id,source) VALUES('trace-h-hq','trace-a','trace-m-hq','upload');`);
      const hq = () => sqlite.prepare(`SELECT id FROM hq_media WHERE id = 'trace-h-hq'${ownerTraceKeepCondition('hq_media')}`).all();
      const lines = () => sqlite.prepare(`SELECT id FROM line_accounts WHERE id = 'trace-acc'${ownerTraceKeepCondition('line_accounts')}`).all();
      expect(hq()).toEqual([]);
      expect(lines()).toEqual([]);
      sqlite.exec(`DELETE FROM media WHERE id = 'trace-m-store'`);
      expect(lines()).toEqual([{ id: 'trace-acc' }]);
    } finally {
      sqlite.exec('ROLLBACK TO owner_trace_test; RELEASE owner_trace_test');
    }
  });
});

describe('削除の後も行を残してよい表と列', () => {
  const columnsOf = (table: string) => sqlite.prepare<[], { name: string; notnull: number }>(`PRAGMA table_info(${table})`).all();

  it('残してよい表は、行を残す台帳と、その持ち主をたどる表だけ。鍵の残置台帳は統括の列で持ち主が分かる台帳', () => {
    const expected = new Set([...purgeKeptLedgerTables(), ...ownerTraceLinks().keys()]);
    expect(Object.keys(PURGE_KEPT_ROWS).sort()).toEqual([...expected].sort());
    expect(purgeKeptLedgerTables().has(PURGE_KEY_LEDGER)).toBe(true);
    expect(RETENTION_TABLES[PURGE_KEY_LEDGER].scope).toEqual({ by: 'tenant', column: 'tenant_id' });
    // 行を残さない台帳（個人情報を持つ添付・写真・問い合わせなど）の持ち主をたどる表は、残す条件に入らない。
    for (const table of ['form_submissions', 'friends', 'forms', 'hq_support_requests', 'rich_menu_groups', 'rt_stores', 'rt_media', 'hq_template_distribution_results']) {
      expect(ownerTraceLinks().has(table), table).toBe(false);
    }
  });

  it('残してよい表ごとに、bootstrap.sql の列を全部「残す列」と「空にする列」に分ける（列を足したら赤）', () => {
    const problems: string[] = [];
    for (const [table, rule] of Object.entries(PURGE_KEPT_ROWS)) {
      const columns = columnsOf(table);
      const names = columns.map((column) => column.name);
      const listed = [...rule.keep, ...Object.keys(rule.clear)];
      for (const name of names) if (!listed.includes(name)) problems.push(`${table}.${name} がどちらにも無い`);
      for (const name of listed) if (!names.includes(name)) problems.push(`${table}.${name} は表に無い`);
      for (const name of rule.keep) if (name in rule.clear) problems.push(`${table}.${name} が両方にある`);
      for (const [name, value] of Object.entries(rule.clear)) {
        if (value === 'NULL' && columns.find((column) => column.name === name)?.notnull) problems.push(`${table}.${name} は空（NULL）にできない`);
      }
      if (!rule.reason) problems.push(`${table} の理由が無い`);
    }
    expect(problems).toEqual([]);
  });

  it('空にする列は、残す行の画像の配信の口が読む列（鍵・種類・大きさ）に入らない', () => {
    for (const table of ['media', 'media_versions']) {
      for (const name of ['r2_key', 'mime_type', 'size_bytes', 'width', 'height']) expect(PURGE_KEPT_ROWS[table].keep, `${table}.${name}`).toContain(name);
    }
    expect(PURGE_KEPT_ROWS.media.keep).toEqual(expect.arrayContaining(['id', 'line_account_id', 'filename']));
    expect(PURGE_KEPT_ROWS.hq_media_publications.keep).toEqual(expect.arrayContaining(['r2_key', 'source_key', 'media_id', 'tenant_id']));
  });

  it('保持の記録・運営の記録が指していて残る削除対象の表は、この一覧だけ（増えたら赤。中身の扱いはオーナーの判断を待つ）', () => {
    const kept = Object.keys(RETENTION_TABLES).filter((table) => RETENTION_TABLES[table].category === 'purge').filter((table) =>
      [...purgeKeepReferencedCondition(table).matchAll(/FROM (\w+) AS purge_ref/g)].some(([, child]) => RETENTION_TABLES[child]?.category !== 'purge'));
    expect(kept.sort()).toEqual([
      'booking_makeup_credits', 'friend_bulk_runs', 'friend_fields', 'friends', 'hq_support_requests', 'impersonation_sessions',
      'line_accounts', 'menus', 'rt_organizations', 'rt_stores', 'staff_members',
    ]);
  });
});

describe('統括をまたいで使い回す行', () => {
  /** 親の列が一意か（主キー1列・一意の索引1列）。 */
  function uniqueColumn(table: string, column: string): boolean {
    const info = sqlite.prepare<[], { name: string; pk: number }>(`PRAGMA table_info(${table})`).all();
    const keys = info.filter((row) => row.pk > 0);
    if (keys.length === 1 && keys[0].name === column) return true;
    for (const index of sqlite.prepare<[], { name: string; unique: number }>(`PRAGMA index_list(${table})`).all()) {
      if (!index.unique) continue;
      const parts = sqlite.prepare<[], { name: string }>(`PRAGMA index_info("${index.name}")`).all();
      if (parts.length === 1 && parts[0].name === column) return true;
    }
    return false;
  }

  it('親の列が一意でない所属のたどり方は、全て共有の守りの一覧に入っている', () => {
    const shared = Object.entries(RETENTION_TABLES)
      .filter(([, entry]) => entry.scope?.by === 'parent' && !uniqueColumn(entry.scope.parent, entry.scope.parentColumn))
      .map(([table]) => table)
      .sort();
    expect([...SHARED_PARENT_SCOPES].sort()).toEqual(shared);
  });

  it('共有の親をたどる表は全て、ほかの統括にも属する行を選ばない条件を持つ', () => {
    const inheriting = Object.keys(RETENTION_TABLES).filter((table) => RETENTION_TABLES[table].scope && scopePassesSharedParent(table));
    // 回答フォームの子4表と、移行の控えの表。
    expect(inheriting.filter((table) => !SHARED_PARENT_SCOPES.has(table)).sort())
      .toEqual(['form_capacity_claims', 'form_opens', 'form_test_tokens', 'form_versions']);
    for (const table of inheriting) {
      expect(tenantScopeCondition(table), table).toContain('purge_share');
      expect(tenantScopeCondition(table).split('?').length - 1, `${table} の ? の数`).toBe(1);
    }
  });

  it('ウェビナーの案内と設定は、フォームではなくウェビナーの持ち主でたどる', () => {
    for (const table of ['webinar_ctas', 'webinar_editor_settings']) {
      expect(RETENTION_TABLES[table].scope).toEqual({ by: 'parent', column: 'webinar_id', parent: 'webinars', parentColumn: 'id' });
    }
  });

  it('統括をまたいだフォームの子は、どちらの統括の条件でも選ばれず、片方だけのフォームの子は選ばれる', () => {
    sqlite.exec('SAVEPOINT shared_form_test');
    try {
      sqlite.exec(`INSERT INTO tenants(id,name) VALUES('share-a','A'),('share-b','B'),('share-c','C');
        INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES
          ('share-acc-a','ch-a','A','t','s','share-a'),('share-acc-b','ch-b','B','t','s','share-b'),('share-acc-n','ch-n','N','t','s',NULL);
        INSERT INTO forms(id,name) VALUES('share-f-ab','共有'),('share-f-a','A だけ'),('share-f-an','所属の無い店と共有');
        INSERT INTO form_accounts(form_id,line_account_id) VALUES('share-f-ab','share-acc-a'),('share-f-ab','share-acc-b'),
          ('share-f-a','share-acc-a'),('share-f-an','share-acc-a'),('share-f-an','share-acc-n');
        INSERT INTO form_opens(id,form_id) VALUES('share-o-ab','share-f-ab'),('share-o-a','share-f-a'),('share-o-an','share-f-an');`);
      const pick = (table: string, tenant: string) => sqlite
        .prepare(`SELECT ${table === 'forms' ? 'id' : 'form_id'} AS id FROM ${table} WHERE ${tenantScopeCondition(table)} ORDER BY 1`)
        .all(tenant).map((row) => (row as { id: string }).id);
      for (const table of ['forms', 'form_versions', 'form_opens']) {
        expect(pick(table, 'share-a'), table).toEqual(['share-f-a']);
        expect(pick(table, 'share-b'), table).toEqual([]);
      }
    } finally {
      sqlite.exec('ROLLBACK TO shared_form_test; RELEASE shared_form_test');
    }
  });
});

describe('複数の店を並べて持つ行', () => {
  it('店の一覧（account_ids）を持つ削除対象の表は、全て複数の店の一覧に入っている', () => {
    const listed = Object.keys(RETENTION_TABLES)
      .filter((table) => RETENTION_TABLES[table].category === 'purge' && columnsOf(table).has('account_ids'))
      .sort();
    expect(Object.keys(MULTI_ACCOUNT_SCOPES).sort()).toEqual(listed);
    for (const [table, column] of Object.entries(MULTI_ACCOUNT_SCOPES)) {
      expect(columnsOf(table).has(column), `${table}.${column}`).toBe(true);
      expect(tenantScopeCondition(table).split('?').length - 1, `${table} の ? の数`).toBe(1);
    }
  });

  it('契約中のほかの会社の店が1つでも入った行は選ばず、残る行の条件に入る', () => {
    sqlite.exec('SAVEPOINT multi_account_test');
    try {
      sqlite.exec(`INSERT INTO tenants(id,name,plan_status,data_purged_at) VALUES('multi-a','A','canceled',NULL),('multi-b','B','canceled',NULL),('multi-c','C','canceled','2026-01-01');
        INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES
          ('multi-acc-a','m-a','A','t','s','multi-a'),('multi-acc-b','m-b','B','t','s','multi-b'),('multi-acc-c','m-c','C','t','s','multi-c');
        INSERT INTO events(id,name,line_account_id,account_ids) VALUES
          ('multi-e-ab','共有','multi-acc-a','["multi-acc-a","multi-acc-b"]'),
          ('multi-e-a','A だけ','multi-acc-a','["multi-acc-a"]'),
          ('multi-e-ac','消し終えた会社と','multi-acc-a','["multi-acc-a","multi-acc-c","multi-acc-gone"]'),
          ('multi-e-none','一覧が空','multi-acc-a',NULL),
          ('multi-e-ba','B が主','multi-acc-b','["multi-acc-b","multi-acc-a"]');
        INSERT INTO event_slots(id,event_id,starts_at,ends_at) VALUES('multi-s-ab','multi-e-ab','x','y'),('multi-s-a','multi-e-a','x','y');`);
      const pick = (table: string, column: string) => sqlite
        .prepare(`SELECT ${column} AS id FROM ${table} WHERE ${tenantScopeCondition(table)} ORDER BY 1`)
        .all('multi-a').map((row) => (row as { id: string }).id);
      expect(pick('events', 'id')).toEqual(['multi-e-a', 'multi-e-ac', 'multi-e-none']);
      expect(pick('event_slots', 'event_id')).toEqual(['multi-e-a']);
      const kept = (table: string, column: string) => sqlite
        .prepare(`SELECT ${column} AS id FROM ${table} WHERE ${sharedRowsKeptCondition(table, "'multi-a'")} ORDER BY 1`)
        .all().map((row) => (row as { id: string }).id);
      // ほかの会社が主の行も、一覧に消える統括の店が入っていれば、残る行として画像を確かめる対象になる。
      expect(kept('events', 'id')).toEqual(['multi-e-ab', 'multi-e-ba']);
      expect(kept('event_slots', 'event_id')).toEqual(['multi-e-ab']);
    } finally {
      sqlite.exec('ROLLBACK TO multi_account_test; RELEASE multi_account_test');
    }
  });

  it('主の店が消し終えた会社の行は、一覧に自分の店が入っていて、ほかに消し終えていない会社が無い時だけ拾う', () => {
    sqlite.exec('SAVEPOINT last_company_test');
    try {
      sqlite.exec(`INSERT INTO tenants(id,name,plan_status,data_purged_at) VALUES('last-b','B','canceled',NULL),('last-c','C','canceled','2026-01-01'),('last-d','D','canceled',NULL);
        INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES
          ('last-acc-b','l-b','B','t','s','last-b'),('last-acc-c','l-c','C','t','s','last-c'),('last-acc-d','l-d','D','t','s','last-d');
        INSERT INTO events(id,name,line_account_id,account_ids) VALUES
          ('last-e-cb','C が主で B も','last-acc-c','["last-acc-c","last-acc-b"]'),
          ('last-e-c','C だけ','last-acc-c','["last-acc-c"]'),
          ('last-e-cbd','C が主で B と D','last-acc-c','["last-acc-c","last-acc-b","last-acc-d"]'),
          ('last-e-db','D が主で B も','last-acc-d','["last-acc-d","last-acc-b"]');
        INSERT INTO broadcasts(id,title,message_type,message_content,target_type,line_account_id,account_ids) VALUES
          ('last-b-cb','t','text','t','multi-account-dedup','last-acc-c','["last-acc-c","last-acc-b"]'),
          ('last-b-c','t','text','t','multi-account-dedup','last-acc-c','["last-acc-c"]');`);
      const pick = (table: string) => sqlite.prepare(`SELECT id FROM ${table} WHERE ${tenantScopeCondition(table)} AND id LIKE 'last-%' ORDER BY 1`)
        .all('last-b').map((row) => (row as { id: string }).id);
      expect(pick('events')).toEqual(['last-e-cb']);
      expect(pick('broadcasts')).toEqual(['last-b-cb']);
    } finally {
      sqlite.exec('ROLLBACK TO last_company_test; RELEASE last_company_test');
    }
  });

  it('主の店の会社に消し終えた印が残っていても、契約に戻っていれば、その会社の行は拾わない', () => {
    sqlite.exec('SAVEPOINT back_company_test');
    try {
      sqlite.exec(`INSERT INTO tenants(id,name,plan_status,data_purged_at) VALUES('back-b','B','canceled',NULL),('back-c','C','exempt','2026-01-01'),('back-d','D','canceled','2026-01-01');
        INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES
          ('back-acc-b','k-b','B','t','s','back-b'),('back-acc-c','k-c','C','t','s','back-c'),('back-acc-d','k-d','D','t','s','back-d');
        INSERT INTO events(id,name,line_account_id,account_ids) VALUES
          ('back-e-c','戻った C が主で、一覧は B だけ','back-acc-c','["back-acc-b"]'),
          ('back-e-d','消し終えた D が主で、一覧は B だけ','back-acc-d','["back-acc-b"]');
        INSERT INTO broadcasts(id,title,message_type,message_content,target_type,line_account_id,account_ids) VALUES
          ('back-b-c','t','text','t','multi-account-dedup','back-acc-c','["back-acc-b"]'),
          ('back-b-d','t','text','t','multi-account-dedup','back-acc-d','["back-acc-b"]');`);
      const pick = (table: string) => sqlite.prepare(`SELECT id FROM ${table} WHERE ${tenantScopeCondition(table)} AND id LIKE 'back-%' ORDER BY 1`)
        .all('back-b').map((row) => (row as { id: string }).id);
      expect(pick('events')).toEqual(['back-e-d']);
      expect(pick('broadcasts')).toEqual(['back-b-d']);
    } finally {
      sqlite.exec('ROLLBACK TO back_company_test; RELEASE back_company_test');
    }
  });

  it('共有の根をたどらない表には、残る行の条件が無い', () => {
    expect(sharedRowsKeptCondition('friends', "'x'")).toBeNull();
    expect(sharedRowsKeptCondition('broadcast_variants', "'x'")).toContain('broadcasts');
    expect(sharedRowsKeptCondition('form_versions', "'x'")).toContain('form_accounts');
  });
});

/**
 * 複数の統括にまたがって残り得る行（共有の根とその子孫）を指すのに、所属を親からたどらない表。
 * 親の行が残っても、これらの行は自分の持ち主（店・お客さま・ウェビナー・リッチメニュー）の統括と一緒に消える。
 * per-store … 店・お客さまごとの記録（予約・待ち・送信の控え・提出・変更の記録など）。退会した会社のお客さまの記録なので、親が残っても消す。
 * retain … 残す記録。other … 列名が同じでも、別の表を指す。
 */
const SHARED_PARENT_REFERRERS: Record<string, 'per-store' | 'retain' | 'other'> = {
  booking_makeup_credits: 'per-store',
  booking_pass_billing_events: 'other',
  booking_payment_event_replays: 'other',
  bookings: 'per-store',
  broadcast_execution_contexts: 'per-store',
  broadcast_send_claims: 'per-store',
  calendar_bookings: 'other',
  ec_action_executions: 'other',
  ec_v6_dispatches: 'other',
  event_booking_entitlement_uses: 'retain',
  event_booking_transition_runs: 'per-store',
  event_bookings: 'per-store',
  event_change_logs: 'per-store',
  event_occurrence_applicant_snapshots: 'per-store',
  event_waitlist: 'per-store',
  event_waitlist_promotion_jobs: 'per-store',
  form_accounts: 'per-store',
  form_submission_files: 'per-store',
  form_submissions: 'per-store',
  form_submit_claims: 'per-store',
  form_submit_outbox: 'per-store',
  friend_add_action_runs: 'other',
  friend_add_send_claims: 'other',
  hq_broadcast_targets: 'retain',
  messages_log: 'per-store',
  operation_alert_notification_outbox: 'other',
  rich_menu_areas: 'per-store',
  rt_reservation_event_receipts: 'other',
  webinar_ctas: 'per-store',
  webinar_editor_settings: 'per-store',
  webinar_funnel_events: 'per-store',
};

describe('複数の統括にまたがって残り得る親を指す表', () => {
  const descendants = () => new Set(Object.keys(RETENTION_TABLES).filter((table) => RETENTION_TABLES[table].scope && scopePassesSharingRoot(table)));
  const pointingColumns = new Set(['event_id', 'broadcast_id', 'form_id', 'event_version_id', 'form_version_id']);

  it('外部キーか親を指す名前の列で残り得る親を指す表は、親から所属をたどるか、理由の一覧に入っている', () => {
    const shared = descendants();
    const found = new Set<string>();
    for (const table of schemaTables) {
      if (shared.has(table) || table.startsWith('_')) continue;
      const fks = sqlite.prepare<[], { table: string }>(`PRAGMA foreign_key_list("${table}")`).all();
      const byKey = fks.some((fk) => shared.has(fk.table) && RETENTION_TABLES[fk.table]?.category === 'purge');
      const byName = [...columnsOf(table)].some((column) => pointingColumns.has(column));
      if (byKey || byName) found.add(table);
    }
    expect([...found].sort()).toEqual(Object.keys(SHARED_PARENT_REFERRERS).sort());
    for (const [table, reason] of Object.entries(SHARED_PARENT_REFERRERS)) {
      if (reason === 'retain') expect(RETENTION_TABLES[table].category, table).toBe('retain');
      if (reason === 'per-store') expect(RETENTION_TABLES[table].scope?.by, table).toMatch(/^(lineAccount|tenant|parent)$/);
    }
  });

  it('共有のイベントの公開版と決済の設定は、イベントから所属をたどる', () => {
    for (const table of ['event_versions', 'event_payment_settings']) {
      expect(RETENTION_TABLES[table].scope, table).toEqual({ by: 'parent', column: 'event_id', parent: 'events', parentColumn: 'id' });
    }
  });

  it('共有の根の子孫が、連鎖で消える外部キーで指す店の行は、残すことがある扱いにする', () => {
    // 決済の設定は店を ON DELETE CASCADE で指す。店を消す時に連鎖で消すと、残した共有のイベントの設定が消える。
    expect(purgeKeepReferencedCondition('line_accounts')).toContain('FROM event_payment_settings AS purge_ref');
  });
});

describe('共有の工程記録の退会後削除', () => {
  it('同じ統括の直接記録とLINE記録だけを選び、アカウントより先に消す', () => {
    sqlite.exec("SAVEPOINT workflow_retention_test");
    try {
      sqlite.exec("INSERT INTO tenants(id,name) VALUES('workflow-tenant-a','A'),('workflow-tenant-b','B')");
      sqlite.exec("INSERT INTO line_accounts(id,tenant_id,name,channel_id,channel_access_token,channel_secret) VALUES('workflow-account-a','workflow-tenant-a','A','workflow-channel-a','test','test'),('workflow-account-b','workflow-tenant-b','B','workflow-channel-b','test','test')");
      const scopes=['tenant:workflow-tenant-a','line:workflow-account-a','tenant:workflow-tenant-b','line:workflow-account-b'];
      const insert=sqlite.prepare(`INSERT INTO workflow_steps(scope_id,process_kind,subject_id,step_key,retry_key,created_at,updated_at) VALUES(?,'test','retention','test','key',0,0)`);
      for(const scope of scopes)insert.run(scope);
      const rows=sqlite.prepare(`SELECT scope_id FROM workflow_steps WHERE ${tenantScopeCondition('workflow_steps')} ORDER BY scope_id`).all('workflow-tenant-a');
      expect(rows).toEqual([{scope_id:'line:workflow-account-a'},{scope_id:'tenant:workflow-tenant-a'}]);
      const order=purgeTablesChildFirst();
      expect(order.indexOf('workflow_steps')).toBeLessThan(order.indexOf('line_accounts'));
    } finally {sqlite.exec("ROLLBACK TO workflow_retention_test; RELEASE workflow_retention_test");}
  });
});


describe('認証と統括メンバーの保存期限', () => {
  it('期限切れの統括だけを選び、別の統括と未ログインのチャレンジを残す', () => {
    sqlite.exec('SAVEPOINT auth_retention');
    try {
      sqlite.exec(`
        INSERT INTO tenants(id,name) VALUES('auth-retention-a','A'),('auth-retention-b','B');
        INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES
          ('auth-staff-a','A','admin','auth-key-a','auth-retention-a'),
          ('auth-staff-b','B','admin','auth-key-b','auth-retention-b');
        INSERT INTO line_accounts(id,tenant_id,name,channel_id,channel_access_token,channel_secret) VALUES
          ('auth-account-a','auth-retention-a','A','auth-channel-a','test','test'),
          ('auth-account-b','auth-retention-b','B','auth-channel-b','test','test');
        INSERT INTO line_account_hq_admin_memberships(line_account_id,staff_id) VALUES
          ('auth-account-a','auth-staff-a'),('auth-account-b','auth-staff-b');
        INSERT INTO staff_passkeys(credential_id,staff_id,public_key,device_type,backed_up,created_at) VALUES
          ('credential-a','auth-staff-a','test','singleDevice',0,'2026-11-04'),
          ('credential-b','auth-staff-b','test','singleDevice',0,'2026-11-04');
        INSERT INTO staff_passkey_challenges(token_hash,challenge,purpose,staff_id,expires_at,created_at) VALUES
          ('challenge-a','test','register','auth-staff-a','2026-11-05','2026-11-04'),
          ('challenge-b','test','register','auth-staff-b','2026-11-05','2026-11-04'),
          ('challenge-login','test','login',NULL,'2026-11-05','2026-11-04');
      `);
      for (const table of ['line_account_hq_admin_memberships','staff_passkey_challenges','staff_passkeys']) {
        sqlite.prepare(`DELETE FROM ${table} WHERE ${tenantScopeCondition(table)}`).run('auth-retention-a');
      }
      expect(sqlite.prepare('SELECT staff_id FROM staff_passkeys').all()).toEqual([{staff_id:'auth-staff-b'}]);
      expect(sqlite.prepare('SELECT staff_id FROM line_account_hq_admin_memberships').all()).toEqual([{staff_id:'auth-staff-b'}]);
      expect(sqlite.prepare('SELECT token_hash FROM staff_passkey_challenges ORDER BY token_hash').all())
        .toEqual([{token_hash:'challenge-b'},{token_hash:'challenge-login'}]);
    } finally { sqlite.exec('ROLLBACK TO auth_retention; RELEASE auth_retention'); }
  });
  it('申込の審査記録は削除対象へ含めず、認証の子は担当者より先に処理する', () => {
    const order=purgeTablesChildFirst();
    expect(RETENTION_TABLES.registration_applications.category).toBe('retain');
    expect(order).not.toContain('registration_applications');
    for(const table of ['staff_passkey_challenges','staff_passkeys']) {
      expect(order.indexOf(table)).toBeLessThan(order.indexOf('staff_members'));
    }
  });
});
