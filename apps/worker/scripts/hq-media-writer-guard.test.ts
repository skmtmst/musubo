import {it,expect} from 'vitest';
import approved from './hq-media-writers.json';
import {readHqWriterSources,auditHqMediaWriters,inspectHqMediaWriters} from './hq-media-writer-guard.js';
const path='apps/worker/src/services/hq-media-fixture.ts';
const original={[path]:`export function save(db:D1Database,id:string){return db.prepare('INSERT INTO hq_media(media_id) VALUES(?)').bind(id).run();}`};
it('R2: 保存先が同じなら関数名・本文・callback・補助SELECTの変更では落とさない',()=>{
 const after={[path]:`export function renamed(db:D1Database,id:string){const label='編集';return Promise.resolve().then(()=>db.prepare('INSERT INTO hq_media(media_id) VALUES(?)').bind(id).run());}`};
 expect(auditHqMediaWriters(after,inspectHqMediaWriters(original))).toEqual([]);
});
it('同じ保存先を別ファイル・別helperへ移しても表と列の集合は同じ',()=>{
 const after={'apps/worker/src/services/new-helper.ts':original[path].replace('save','newSave')};
 expect(auditHqMediaWriters(after,inspectHqMediaWriters(original))).toEqual([]);
});
it('R2: 店のメディア・フォーム・file-scan・feature-enforcementの関係ない変更では落とさない',()=>{
 const files={...original,'packages/db/src/forms/definitions.ts':`export function edit(db:D1Database){return db.prepare('UPDATE forms SET name=?,description=? WHERE id=?').run();}`,
 'apps/worker/src/services/file-scan.ts':`const prefix='private/hq-media/';export function scan(db:D1Database){return db.prepare('UPDATE media_file_scans SET checked_at=?,error_code=? WHERE id=?').run();}`,
 'apps/worker/src/services/feature-enforcement.ts':`export function quota(db:D1Database){return db.prepare('UPDATE feature_limits SET amount=? WHERE id=?').run();}`};
 expect(auditHqMediaWriters(files,inspectHqMediaWriters(original))).toEqual([]);
});
it('新しい表・列の保存先だけを検出する（INSERT/UPDATE/SQL plan）',()=>{
 const known=inspectHqMediaWriters(original);
 for(const code of [
  `export function save(db:D1Database,id:string){return db.prepare('INSERT INTO hq_media(media_id,other_media_id) VALUES(?,?)').run();}`,
  `export function save(db:D1Database,id:string){return {sql:'UPDATE hq_media SET other_media_id=? WHERE media_id=?',bindings:[id,id]};}`,
  `export function save(db:D1Database,id:string){const key='private/hq-media/t/a';return db.prepare('INSERT INTO new_refs(media_id,r2_key) VALUES(?,?)').bind(id,key).run();}`,
 ])expect(auditHqMediaWriters({[path]:code},known).length).toBeGreaterThan(0);
});
it('非公開原本の未知の動的な保存先・列は承認リストで通せない',()=>{
 for(const code of [
  "export function save(db:D1Database){const key='private/hq-media/t/a';return {sql:`INSERT INTO ${table}(id) VALUES(?)`,bindings:[key]};}",
  "export function save(db:D1Database){return {sql:`UPDATE hq_media SET ${columns} WHERE id=?`,bindings:[]};}",
 ]){const files={[path]:code};expect(auditHqMediaWriters(files,inspectHqMediaWriters(files)).length).toBeGreaterThan(0);}
});
it('16表の参照列はHQというファイル名でなくても検出する',()=>{
 const files={'apps/worker/src/services/new-ref.ts':`export function edit(db:D1Database){return db.prepare('UPDATE banner_generations SET reference_images=? WHERE id=?').run();}`};
 expect(inspectHqMediaWriters(files)).toEqual([{table:'banner_generations',column:'reference_images'}]);expect(auditHqMediaWriters(files,[])).not.toEqual([]);
});
it('R2のJSON定義保存は関数の指紋ではなくputの本文の意味で拒否する',()=>{
 for(const put of ["bucket.put(key,definition)","bucket['put'](key,JSON.stringify({r2Key:key}))","save(key,new TextEncoder().encode(JSON.stringify({r2Key:key})))"]){
  const files={[path]:`export function write(bucket:R2Bucket){const key='hq-templates/t/definition.json';const definition=JSON.stringify({r2Key:'private/hq-media/t/a'});const save=bucket.put.bind(bucket);return ${put};}`};
  expect(auditHqMediaWriters(files,inspectHqMediaWriters(files))).toEqual(expect.arrayContaining([expect.stringContaining('structured R2 body')]));
 }
});
it('本体とコピーのbinary putは、関数の整理・追加でも拒否しない',()=>{
 const files={'apps/worker/src/services/hq-templates/copy.ts':`export function write(bucket:R2Bucket,bytes:Uint8Array){return bucket.put('hq-templates/t/x',bytes);}`};
 expect(auditHqMediaWriters(files,[])).toEqual([]);
});
it('無関係な新しいmigration・表・列の追加では一覧も816も変わらない',()=>{
 const files={...original,'packages/db/migrations/817_unrelated.sql':'CREATE TABLE unrelated(id TEXT);','apps/worker/src/services/unrelated.ts':`export function save(db:D1Database){return db.prepare('INSERT INTO unrelated(id,amount) VALUES(1,2)').run();}`};
 expect(auditHqMediaWriters(files,inspectHqMediaWriters(original))).toEqual([]);
});
// リポジトリ全体のソースを読むため CI では5秒を超えることがある（検出条件は変えない）
it('現在の保存先の表・列と承認した一覧が一致する',()=>{
 expect(auditHqMediaWriters(readHqWriterSources(),approved)).toEqual([]);
},60_000);

it('既知16表に新しい参照列の書き込みが増えても一覧へ戻す',()=>{
 const files={'packages/db/src/forms/definitions.ts':`export function change(db:D1Database){return db.prepare('UPDATE forms SET extra_media_id=? WHERE id=?').run();}`};
 expect(auditHqMediaWriters(files,[])).toContain('new HQ destination: forms.extra_media_id');
});
it('動的UPDATEは静的な列候補の集合を比較し、条件や値の変更では落とさない',()=>{
 const before={[path]:"export function update(db:D1Database,v:string){const sets:string[]=[];sets.push('folder_id = ?');return db.prepare(`UPDATE hq_media SET ${sets.join(',')} WHERE id=?`).bind(v).run();}"};
 const after={[path]:before[path].replace("const sets:string[]=[];","const sets:string[]=[];if(v.length>0)")};
 expect(inspectHqMediaWriters(before)).toEqual([{table:'hq_media',column:'folder_id'}]);
 expect(auditHqMediaWriters(after,inspectHqMediaWriters(before))).toEqual([]);
});
it('private原本を扱う関数が未知のSQL本文をprepareする場合も拒否する',()=>{
 const files={[path]:`export function save(db:D1Database,sql:string){const key='private/hq-media/t/a';return db.prepare(sql).bind(key).run();}`};
 expect(auditHqMediaWriters(files,inspectHqMediaWriters(files)).length).toBeGreaterThan(0);
});

it.each([
 `export function save(db:D1Database,item:HqMediaItem){return db.prepare('INSERT INTO hq_coupons(image_media_id) VALUES(?)').bind(item.id).run();}`,
 `export async function save(db:D1Database,c:Context){const {hqMediaId}=await c.req.json();return db.prepare('UPDATE hq_coupons SET image_media_id=? WHERE id=?').bind(hqMediaId,'coupon').run();}`,
 `export function save(db:D1Database,id:string){if(!id.startsWith('hqm-'))throw new Error();return db.prepare('INSERT INTO hq_coupons(image_media_id) VALUES(?)').bind(id).run();}`,
 `export async function save(db:D1Database){const items=await listHqMedia(db,'tenant',{});return db.prepare('INSERT INTO hq_coupons(image_media_id) VALUES(?)').bind(items.rows[0].id).run();}`,
 `export function save(db:D1Database,row:unknown){const item=serializeHqMedia(row,'https://worker.test');return db.prepare('INSERT INTO hq_coupons(image_media_id) VALUES(?)').bind(item.id).run();}`,
])('LOW: 統括メディアIDを受け取り16表外の保存先へ書く経路を見逃さない: %s',code=>{
 const files={'apps/worker/src/services/new-coupon.ts':code};
 expect(auditHqMediaWriters(files,[])).toContain('new HQ destination: hq_coupons.image_media_id');
});
it('LOW: IDを扱う関数の未知の動的SQLも通さない',()=>{
 const files={'apps/worker/src/services/new-coupon.ts':`export function save(db:D1Database,hqMediaId:string,sql:string){return db.prepare(sql).bind(hqMediaId).run();}`};
 expect(auditHqMediaWriters(files,inspectHqMediaWriters(files))).toContain('unresolved HQ SQL body: apps/worker/src/services/new-coupon.ts');
});
