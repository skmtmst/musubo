import {expect,it} from 'vitest';
import {Miniflare} from 'miniflare';
import {assertReferenceCoverage} from './hq-media-references.js';

it('実D1でも生成列を含む全列を照合できる',async()=>{
  const mf=new Miniflare({modules:true,script:"export default {fetch(){return new Response('fixture')}}",compatibilityDate:'2026-09-01',d1Databases:['DB']});
  try{
    const db=await mf.getD1Database('DB') as unknown as D1Database;
    await db.exec('CREATE TABLE reference_fixture(payload TEXT,derived_url TEXT GENERATED ALWAYS AS(payload) VIRTUAL)');
    await expect(assertReferenceCoverage(db,{reference_fixture:[['payload','TEXT'],['derived_url','TEXT']]})).resolves.toBeUndefined();
  }finally{await mf.dispose();}
},15000);
