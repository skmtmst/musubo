import {expect,it} from 'vitest';
import approved from './hq-media-writers.json';
import {readHqWriterSources,auditHqMediaWriters,inspectHqMediaWriters} from './hq-media-writer-guard.js';
const binary:Record<string,string>={'apps/worker/src/services/hq-templates/fixture.ts':`export async function save(bucket:R2Bucket,key:string,bytes:Uint8Array){await bucket.put('hq-templates/t/'+key,bytes);}`};
it('登録した関数と保存先は通り、別関数・別のSQL保存先・R2だけの定義追加は落ちる',()=>{
 const known=inspectHqMediaWriters(binary);
 expect(auditHqMediaWriters(binary,known)).toEqual([]);
 const changed={...binary,'apps/worker/src/services/new-fixture.tsx':`export async function store(db:D1Database,id:string){const key='private/hq-media/t/a';await db.prepare('INSERT INTO new_refs(media_id,r2_key) VALUES(?,?)').bind(id,key).run();}`};
 expect(auditHqMediaWriters(changed,known).length).toBeGreaterThan(0);
 const r2={...binary,'apps/worker/src/services/hq-templates/fixture.ts':binary['apps/worker/src/services/hq-templates/fixture.ts']+`export async function saveDefinition(bucket:R2Bucket,id:string){await bucket.put('hq-templates/t/definition.json',JSON.stringify({r2Key:'private/hq-media/t/'+id}));}`};
 expect(auditHqMediaWriters(r2,known).length).toBeGreaterThan(0);
});
it('同じ関数内の新しい列/metadata・動的SQL・helperの保存も指紋と関数一覧で見つける',()=>{
 const files={'apps/worker/src/services/hq-media-fixture.ts':`export function store(db:D1Database,mediaId:string){return db.prepare('INSERT INTO hq_media(media_id) VALUES(?)').bind(mediaId).run();}`};
 const known=inspectHqMediaWriters(files);
 for(const code of [
  `export function store(db:D1Database,mediaId:string){return db.prepare('INSERT INTO hq_media(media_id,other_media_id) VALUES(?,?)').bind(mediaId,mediaId).run();}`,
  `export function store(db:D1Database,mediaId:string){return db.prepare('INSERT INTO '+table+'(id) VALUES(?)').bind(mediaId).run();}`,
  `export function store(db:D1Database,mediaId:string){return helper(db,mediaId);}function helper(db:D1Database,value:string){return db.prepare('INSERT INTO new_refs(id) VALUES(?)').bind(value).run();}`,
 ])expect(auditHqMediaWriters({'apps/worker/src/services/hq-media-fixture.ts':code},known).length).toBeGreaterThan(0);
});
it('無関係なSQL migrationや型の追加はwriter一覧に影響しない',()=>{
 const known=inspectHqMediaWriters(binary);
 expect(auditHqMediaWriters({...binary,'packages/db/migrations/817_unrelated.sql':'CREATE TABLE unrelated(id TEXT);ALTER TABLE unrelated ADD COLUMN other TEXT;','apps/worker/src/services/unrelated.ts':`export function write(db:D1Database){return db.prepare('INSERT INTO unrelated(id) VALUES(1)').run();}`},known)).toEqual([]);
});

it('現在のHQ書き込み関数・保存先と承認した指紋が一致する',()=>{
 expect(auditHqMediaWriters(readHqWriterSources(),approved)).toEqual([]);
});
it('既存のR2本体保存を定義JSON/metadata保存へ変えても落ちる',()=>{
 const known=inspectHqMediaWriters(binary),path=Object.keys(binary)[0];
 expect(auditHqMediaWriters({[path]:binary[path].replace(',bytes)',",JSON.stringify({r2Key:'private/hq-media/t/secret'}))")},known).length).toBeGreaterThan(0);
});

it('関数一覧を更新してもR2だけに定義JSONを書くことは拒否する',()=>{
 const files={'apps/worker/src/services/hq-templates/bad.ts':`export function bad(bucket:R2Bucket){return bucket.put('hq-templates/t/definition.json',JSON.stringify({r2Key:'private/hq-media/t/a'}));}`};
 expect(auditHqMediaWriters(files,inspectHqMediaWriters(files))).toEqual(expect.arrayContaining([expect.stringContaining('structured R2 body')]));
});

it('R2だけの定義を読む関数を追加しても見張りが落ちる',()=>{
 const known=inspectHqMediaWriters(binary),path=Object.keys(binary)[0];
 const changed=binary[path]+`export async function readDefinition(bucket:R2Bucket){const object=await bucket.get('hq-templates/t/definition.json');return JSON.parse(await object.text());}`;
 expect(auditHqMediaWriters({[path]:changed},known).length).toBeGreaterThan(0);
});
it('template SQL・plan・computed put・bound putでも新しい保存関数を見つける',()=>{
 const path='apps/worker/src/services/hq-templates/fixture.ts',known=inspectHqMediaWriters(binary);
 const extra=[
  'export function added(db:D1Database,table:string){return {sql:`INSERT INTO ${table}(id) VALUES(?)`,bindings:[]};}',
  `export function added(bucket:R2Bucket){return bucket['put']('hq-templates/t/x',new Uint8Array());}`,
  `export function added(bucket:R2Bucket){const save=bucket.put.bind(bucket);return save('hq-templates/t/x',new Uint8Array());}`,
 ];
 for(const code of extra)expect(auditHqMediaWriters({...binary,[path]:binary[path]+code},known).length).toBeGreaterThan(0);
});
