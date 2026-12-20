import guards from './shop-media-guards.json';
import {shopSchema,shopFenceReferences,shopFenceSql,shopInternalTables} from './shop-media-plan.js';
export class ShopMediaHold extends Error {
 constructor(readonly code:string){super(code);}
}
export async function assertShopMediaCoverage(db:D1Database){
 const rows=await db.prepare(`SELECT m.name AS tbl,p.name AS col FROM sqlite_master m JOIN pragma_table_xinfo(m.name) p
 WHERE m.type='table' AND m.name NOT GLOB 'sqlite_*' AND m.name NOT GLOB '_cf_*' AND m.name<>'d1_migrations' ORDER BY m.name,p.cid`).all<{tbl:string;col:string}>();
 const actual=new Map<string,string[]>();
 for(const r of rows.results){if(!actual.has(r.tbl))actual.set(r.tbl,[]);actual.get(r.tbl)!.push(r.col);}
 const expected=new Map(shopSchema.map(r=>[r.table,[...r.columns]]));
 expected.get('media_versions')!.push('superseded_at');
 for(const name of shopInternalTables)actual.delete(name);
 if(JSON.stringify([...actual])!==JSON.stringify([...expected]))throw new ShopMediaHold('SHOP_MEDIA_SCHEMA_UNVERIFIED');
 const expectedGuards=[...guards,...shopFenceReferences.flatMap(row=>['INSERT','UPDATE'].map(op=>({name:`shop_media_ref_${row.table}_${op.toLowerCase()}`,table:row.table,sql:shopFenceSql(row.table,row.columns,op as 'INSERT'|'UPDATE')})))];
 const found=await db.prepare("SELECT name,tbl_name,sql FROM sqlite_master WHERE name IN(SELECT value FROM json_each(?)) AND type IN('trigger','index')").bind(JSON.stringify(expectedGuards.map(g=>g.name))).all<{name:string;tbl_name:string;sql:string}>();
 const definitions=new Map(found.results.map(g=>[g.name,g]));
 const normalize=(sql:string)=>sql.replace(/\s+/g,' ').trim().replace(/;$/,'');
 for(const guard of expectedGuards){const actual=definitions.get(guard.name);
  if(!actual||actual.tbl_name!==guard.table||normalize(actual.sql)!==normalize(guard.sql))throw new ShopMediaHold('SHOP_MEDIA_FENCE_UNVERIFIED');
 }
}
