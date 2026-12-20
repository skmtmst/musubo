import {shopSchema,shopFenceReferences,shopInternalTables} from './shop-media-plan.js';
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
 const names=shopFenceReferences.flatMap(r=>['insert','update'].map(op=>`shop_media_ref_${r.table}_${op}`));
 names.push('shop_publication_tokens_insert','shop_publication_tokens_delete','shop_publication_tokens_update','shop_publication_fence','shop_publication_revision','shop_public_url_history','shop_media_owner_update','shop_account_owner_update','shop_version_update_fence','shop_media_delete_fence','shop_version_delete_fence','shop_trash_delete_fence','shop_trash_update_fence','shop_trash_restore','shop_cleanup_check','shop_cleanup_preflight','shop_media_superseded');
 const count=await db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='trigger' AND name IN(SELECT value FROM json_each(?))").bind(JSON.stringify(names)).first<{n:number}>();
 if(count?.n!==names.length)throw new ShopMediaHold('SHOP_MEDIA_FENCE_UNVERIFIED');
}
