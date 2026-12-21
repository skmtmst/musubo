import {expect,it} from 'vitest';
import approved from './shop-media-read-sites.json';
import {readShopWriterSources} from './shop-media-writer-guard.js';
import {auditShopMediaExits,inspectShopMediaExits} from './shop-media-exit-guard.js';
it('全R2読取りが配布・内部検査・別名前空間に分類されている',()=>{
 expect(auditShopMediaExits(readShopWriterSources(),approved)).toEqual([]);
 expect(approved.every(r=>r.reason.length>0)).toBe(true);
},60000);
it.each([
 'export async function serve(env){return env.IMAGES.get(key)}',
 'export async function serve(env){const copy=env.IMAGES;return copy.get(key)}',
 'export async function serve(env){return getPinnedMediaObject(env.IMAGES,key,etag)}',
])('新しい未分類の読取りは止める: %s',code=>{
 expect(auditShopMediaExits({'apps/worker/src/new-reader.ts':code},[]).length).toBeGreaterThan(0);
});
it('native fetchの初期化時の退避と新しい未保護Workflowを止める',()=>{
 for(const code of ['const native=globalThis.fetch;export const send=(url)=>native(url)',
 'class FutureWorkflow extends WorkflowEntrypoint {async run(){return fetch(url)}}']){
  expect(inspectShopMediaExits({'apps/worker/src/new-exit.ts':code}).errors.length).toBeGreaterThan(0);
 }
});
