import {expect,it} from 'vitest';
import {shopFenceReferences} from './shop-media-plan.js';
import {createTestD1} from '../test-utils/d1-sqlite.js';
it('参照triggerは明示した保存先だけに限定し、ログや監査へ付けない',()=>{
 const t=createTestD1();try{
  const refs=t.raw.prepare("SELECT name,tbl_name FROM sqlite_master WHERE type='trigger' AND name GLOB 'shop_media_ref_*'").all() as {name:string;tbl_name:string}[];
  expect(refs.map(r=>r.tbl_name).sort()).toEqual(shopFenceReferences.flatMap(r=>[r.table,r.table]).sort());
  for(const table of ['messages_log','incoming_webhook_queue','audit_events','operation_audit','webhook_interaction_logs','ec_events','friends'])expect(refs.some(r=>r.tbl_name===table)).toBe(false);
 }finally{t.raw.close();}
});
