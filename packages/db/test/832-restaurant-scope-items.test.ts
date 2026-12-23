import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BUNDLE_PRESETS, hasStaffAccess, scopeLevelsToKeys } from '@line-crm/shared';

let db: Database.Database;
const migrate = () => db.exec(readFileSync(new URL('../migrations/832_restaurant_scope_items.sql', import.meta.url), 'utf8'));
const keys = ['inventory', 'google', 'menu', 'tables', 'line-followup'].map(name => `/restaurant-test/${name}`);
const allKeys = ['/restaurant-test/reservations', ...keys];
interface Row { id: string; role: string; role_bundle: string | null; access_level: string; permission_keys: string; view_permission_keys: string | null; policy_version: number }
const row = (id: string) => db.prepare('SELECT * FROM staff_members WHERE id=?').get(id) as Row;
const subject = (r: Row) => ({ role: r.role, readOnly: r.access_level === 'read_only', permissionKeys: JSON.parse(r.permission_keys), viewPermissionKeys: JSON.parse(r.view_permission_keys ?? '[]') });
function add(id: string, bundle: string | null, edit: string[] = [], view: string[] = [], role = 'staff', access = 'full') {
  db.prepare(`INSERT INTO staff_members(id,name,api_key,role,role_bundle,access_level,permission_keys,view_permission_keys,assigned_line_account_id,account_scope,email_mask)
    VALUES(?,?,?, ?,?,?,?,?,'scope-account','accounts','masked')`).run(id,id,id,role,bundle,access,JSON.stringify(edit),JSON.stringify(view));
}
beforeEach(() => { db = new Database(':memory:'); db.exec(readFileSync(new URL('../bootstrap.sql', import.meta.url), 'utf8')); db.exec("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token) VALUES('scope-account','店','scope','s','t')"); });
afterEach(() => db.close());

describe('832: 保存済み権限にだけ一度配る', () => {
  it('役割既定を配り、2回当てても全行・版・日時・表の構造が変わらない', () => {
    for (const bundle of ['operations', 'reception', 'view_only'] as const) add(bundle, bundle, ['/friends'], ['/health'], 'staff', bundle === 'view_only' ? 'read_only' : 'full');
    const schema = db.prepare("SELECT name,sql FROM sqlite_master ORDER BY name").all();
    migrate();
    for (const bundle of ['operations', 'reception', 'view_only'] as const) {
      const r = row(bundle), p = scopeLevelsToKeys(BUNDLE_PRESETS[bundle].levels);
      expect(JSON.parse(r.permission_keys).filter((key: string) => allKeys.includes(key))).toEqual(p.edit.filter(key => allKeys.includes(key)));
      expect(JSON.parse(r.view_permission_keys!).filter((key: string) => allKeys.includes(key))).toEqual(p.view.filter(key => allKeys.includes(key)));
      expect(r.policy_version).toBe(2);
      expect(r).toMatchObject({ role_bundle: bundle, assigned_line_account_id: 'scope-account', account_scope: 'accounts', email_mask: 'masked' });
    }
    const first = db.prepare('SELECT * FROM staff_members ORDER BY id').all();
    migrate();
    expect(db.prepare('SELECT * FROM staff_members ORDER BY id').all()).toEqual(first);
    expect(db.prepare("SELECT name,sql FROM sqlite_master ORDER BY name").all()).toEqual(schema);
  });
  it('既存のedit/view・他機能・custom・未分類・管理者・統括を勝手に上書きしない', () => {
    add('reception', 'reception', ['/friends', keys[0], keys[1]], [keys[2]]);
    add('operations', 'operations', [], [keys[0]]);
    for (const bundle of ['custom', null, 'administrator', 'hq_operator', 'hq_viewer']) add(String(bundle), bundle, ['/friends'], [keys[0]]);
    add('owner', 'administrator', [], [], 'owner'); add('admin', 'administrator', [], [], 'admin');
    const preserved = ['custom', 'null', 'administrator', 'hq_operator', 'hq_viewer', 'owner', 'admin'].map(row);
    migrate();
    expect(subject(row('reception')).permissionKeys).toEqual(['/friends', keys[0], keys[1], '/restaurant-test/reservations']);
    expect(subject(row('operations')).viewPermissionKeys).toContain(keys[0]);
    expect(subject(row('operations')).permissionKeys).not.toContain(keys[0]);
    expect(preserved.map(r => row(r.id))).toEqual(preserved);
  });
  it('旧read_onlyの未分類は閲覧だけを受け取り、不正JSONの行は保存し直さない', () => {
    add('legacy-reader', null, [], [], 'staff', 'read_only');
    add('bad', 'operations'); db.prepare("UPDATE staff_members SET permission_keys='broken' WHERE id='bad'").run();
    const bad = row('bad');
    migrate();
    expect(subject(row('legacy-reader')).viewPermissionKeys).toEqual(allKeys);
    expect(subject(row('legacy-reader')).permissionKeys).toEqual([]);
    expect(row('bad')).toEqual(bad);
  });
  it('5画面×見る/変えるの既存の明示付与を数で比較し、失う許可は0', () => {
    for (const bundle of ['operations', 'reception', 'view_only', 'custom'] as const) {
      add(bundle, bundle, ['/friends', keys[0], keys[1], keys[3]], [keys[2], keys[4]], 'staff', bundle === 'view_only' ? 'read_only' : 'full');
    }
    add('owner', 'administrator', [], [], 'owner'); add('admin', 'administrator', [], [], 'admin');
    const roles = ['operations', 'reception', 'view_only', 'custom', 'owner', 'admin'];
    const before = roles.map(id => subject(row(id)));
    migrate();
    before.forEach((prior, i) => {
      const after = subject(row(roles[i]));
      const oldCount = keys.flatMap(key => [true, false].map(read => hasStaffAccess(prior, key, read)));
      const newCount = keys.flatMap(key => [true, false].map(read => hasStaffAccess(after, key, read)));
      expect(oldCount.filter(Boolean).length).toBe(i >= 4 ? 10 : i === 2 ? 5 : 8);
      expect(newCount.filter(Boolean).length).toBe(oldCount.filter(Boolean).length);
      expect(oldCount.filter((allowed, n) => allowed && !newCount[n])).toHaveLength(0);
    });
  });
});
