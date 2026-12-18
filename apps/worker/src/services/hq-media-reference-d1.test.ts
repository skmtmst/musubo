import {expect,it} from 'vitest';
import {Miniflare} from 'miniflare';
import {assertReferenceCoverage} from './hq-media-references.js';

it('実D1でも計画の表が無い場合は未使用にしない',async()=>{
  const mf=new Miniflare({modules:true,script:"export default {fetch(){return new Response('fixture')}}",compatibilityDate:'2026-09-01',d1Databases:['DB']});
  try{
    const db=await mf.getD1Database('DB') as unknown as D1Database;
    await db.exec('CREATE TABLE reference_fixture(payload TEXT,derived_url TEXT GENERATED ALWAYS AS(payload) VIRTUAL)');
    await expect(assertReferenceCoverage(db)).rejects.toMatchObject({code:'USAGE_UNVERIFIED'});
  }finally{await mf.dispose();}
},15000);
