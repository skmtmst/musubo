import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { afterEach, expect, it } from 'vitest';

let db: Database.Database;
afterEach(()=>db?.close());
it('832の対象数と匿名の前後例は書込禁止でも数えられ、実移行と一致する',()=>{
  db=new Database(':memory:');db.exec(readFileSync(new URL('../bootstrap.sql',import.meta.url),'utf8'));
  const add=db.prepare("INSERT INTO staff_members(id,name,email,api_key,role,role_bundle,access_level,permission_keys,view_permission_keys) VALUES(?,?,?,?,'staff',?,?,?,?)");
  for(const [id,bundle,access,edit,view] of [
    ['operator','operations','full','["/friends"]','[]'],
    ['reception','reception','full','[]','[]'],
    ['reader','view_only','read_only','[]','[]'],
    ['explicit','operations','full','[]','["/restaurant-test/google"]'],
    ['custom','custom','full','["/restaurant-test/reservations"]','[]'],
    ['legacy',null,'read_only','[]','[]'],
    ['broken','operations','full','broken','[]'],
  ])add.run(id,`private-name-${id}`,`${id}@example.test`,`${id}-key`,bundle,access,edit,view);
  const sql=readFileSync(new URL('../../../scripts/verification/restaurant-scope-items-preview.sql',import.meta.url),'utf8');
  const before=db.prepare('SELECT * FROM staff_members ORDER BY id').all();
  const changes=db.prepare('SELECT total_changes() n').get();
  db.pragma('query_only=ON');
  const preview=db.prepare(sql).get() as {target_staff_count:number;unchanged_eligible_count:number;invalid_json_count:number;counts_by_role:string;anonymous_examples:string};
  expect(preview.target_staff_count).toBe(5);expect(preview.invalid_json_count).toBe(1);
  expect(db.prepare('SELECT * FROM staff_members ORDER BY id').all()).toEqual(before);
  expect(db.prepare('SELECT total_changes() n').get()).toEqual(changes);
  const encoded=JSON.stringify(preview);
  expect(encoded).not.toContain('private-name');expect(encoded).not.toContain('@example.test');expect(encoded).not.toContain('/friends');expect(encoded).not.toContain('operator-key');
  const examples=JSON.parse(preview.anonymous_examples) as Array<{role_bundle:string|null;access_level:string;before_edit:string[];before_view:string[];after_edit:string[];after_view:string[];will_change:number}>;
  expect(examples).toHaveLength(5);
  const operator=examples.find(x=>x.role_bundle==='operations'&&x.before_view.length===0)!;
  expect(operator.after_edit).toEqual(['/restaurant-test/reservations','/restaurant-test/inventory','/restaurant-test/google','/restaurant-test/menu','/restaurant-test/tables','/restaurant-test/line-followup']);
  const explicit=examples.find(x=>x.role_bundle==='operations'&&x.before_view.length===1)!;
  expect(explicit.after_view).toEqual(['/restaurant-test/google']);expect(explicit.after_edit).not.toContain('/restaurant-test/google');
  db.pragma('query_only=OFF');
  db.exec(readFileSync(new URL('../migrations/832_restaurant_scope_items.sql',import.meta.url),'utf8'));
  expect(db.prepare('SELECT COUNT(*) n FROM staff_members WHERE policy_version=2').get()).toEqual({n:preview.target_staff_count});
  for(const example of examples){
    const actual=db.prepare('SELECT permission_keys,view_permission_keys FROM staff_members WHERE role_bundle IS ? AND access_level=? AND json_valid(permission_keys) AND view_permission_keys=?').all(example.role_bundle,example.access_level,JSON.stringify(example.after_view)) as Array<{permission_keys:string;view_permission_keys:string}>;
    expect(actual.some(row=>example.after_edit.every(key=>JSON.parse(row.permission_keys).includes(key)))).toBe(true);
  }
  db.pragma('query_only=ON');
  expect((db.prepare(sql).get() as {target_staff_count:number}).target_staff_count).toBe(0);
});
