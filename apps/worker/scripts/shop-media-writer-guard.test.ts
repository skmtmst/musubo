import {expect,it} from 'vitest';
import approved from './shop-media-writers.json';
import {auditShopMediaWriters,inspectShopMediaWriters,readShopWriterSources} from './shop-media-writer-guard.js';
import {mediaReplacementDestinations,assertMediaReplacementDestination} from '../../../packages/db/src/media/reference-destinations.js';
import destinations from '../src/services/shop-media-destinations.json';
const path='apps/worker/src/new-save.ts';
it('実コードの保存SQLから得た表・列が承認一覧と一致する',()=>{
 expect(auditShopMediaWriters(readShopWriterSources(),approved)).toEqual([]);
},60000);
it.each([
 "function save(db,r2Key){return db.prepare('INSERT INTO new_refs(caption) VALUES(?)').bind(r2Key).run()}",
 "function save(db){return db.prepare('UPDATE templates SET extra_image_url=? WHERE id=?').run()}",
 "function save(db){return {sql:'INSERT INTO next_messages(payload_json) VALUES(?)',bindings:[]}}",
 "function save(db){return db.prepare('INSERT INTO future_scheduled_pushes(id,operation_json,config_json,data,metadata) VALUES(?,?,?,?,?)')}",
 "function save(db){return db.prepare('REPLACE INTO future_replace_cards(id,image_url) VALUES(?,?)')}",
])('新しい保存先を検出する: %s',code=>expect(auditShopMediaWriters({[path]:code},[]).length).toBeGreaterThan(0));
it('未知の動的保存先・列は採録しても承認できない',()=>{
 for(const code of [
  'function save(db,table,r2Key){return db.prepare(`INSERT INTO ${table}(caption) VALUES(?)`).bind(r2Key).run()}',
  'function save(db,column,r2Key){return db.prepare(`UPDATE templates SET ${column}=?`).bind(r2Key).run()}',
 ]){const sources={[path]:code};expect(auditShopMediaWriters(sources,inspectShopMediaWriters(sources)).length).toBeGreaterThan(0);}
});
it('有限な列・表の候補を展開し、関数名や本文の修正では落とさない',()=>{
 const code="function save(db,kind,mediaId){const table=kind?'staff':'menus';const sets=[];for(const key of ['photo_media_id'])sets.push(`${key}=?`);return db.prepare(`UPDATE ${table} SET ${sets.join(',')}`).bind(mediaId).run()}";
 const expected=inspectShopMediaWriters({[path]:code});
 expect(expected).toEqual([{table:'menus',column:'photo_media_id'},{table:'staff',column:'photo_media_id'}]);
 expect(auditShopMediaWriters({[path]:code.replace('function save','function renamed')},expected)).toEqual([]);
});
it('URL一括差替えの動的識別子も実行時の限定一覧とDB保護が一致する',()=>{
 for(const [table,columns] of Object.entries(mediaReplacementDestinations))for(const column of columns){
  expect(()=>assertMediaReplacementDestination(table,column)).not.toThrow();
  expect(destinations.find(r=>r.table===table)?.columns).toContain(column);
 }
 expect(()=>assertMediaReplacementDestination('messages_log','content')).toThrow();
 expect(()=>assertMediaReplacementDestination('templates','unknown')).toThrow();
});
