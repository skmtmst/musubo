import { readFileSync } from 'node:fs';
import { Miniflare } from 'miniflare';
import { setConversionApproval, previewAffiliateAccountSettlement, closeAffiliateAccountSettlement } from '@line-crm/db';
export const all = async (db: D1Database, sql: string, ...values: unknown[]) => (await db.prepare(sql).bind(...values).all()).results;
export async function ins(db: D1Database, table: string, row: Record<string, unknown>) {
 const info=await db.prepare(`PRAGMA table_info(${table})`).all<{name:string;notnull:number;pk:number;dflt_value:unknown;type:string}>();
 const value={...row};
 for(const c of info.results) if(value[c.name]===undefined && (c.notnull || c.pk) && c.dflt_value===null) value[c.name]=/INT|REAL/i.test(c.type)?1:`${table}-x`;
 const keys=Object.keys(value);
 await db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(()=>'?').join(',')})`).bind(...keys.map(k=>value[k])).run();
}
const T='2026-11-05T10:00:00.000+09:00';
async function seed(db: D1Database){
  await ins(db,'tenants',{id:'t1',name:'会社'});
  for(const a of ['acc1','acc2']) await ins(db,'line_accounts',{id:a,channel_id:'ch-'+a,name:a,channel_access_token:'x',channel_secret:'y',tenant_id:'t1'});
  for(const f of ['buyer','buyer2','partner']) await ins(db,'friends',{id:f,line_user_id:f==='buyer'?'ERASE-ME-line':'U-'+f,display_name:f==='buyer'?'ERASE-ME-name':f,line_account_id:'acc1'});
  await ins(db,'affiliates',{id:'afA',name:'紹介A',code:'codeA',commission_rate:0,reward_mode:'fixed',tenant_id:'t1',line_account_id:'acc1',friend_id:'partner'});
  await ins(db,'affiliates',{id:'afB',name:'紹介B',code:'codeB',commission_rate:10,reward_mode:'rate',tenant_id:'t1',line_account_id:'acc1'});
  if(!(await all(db,"SELECT id FROM mileage_programs WHERE id='default'")).length) await ins(db,'mileage_programs',{id:'default',name:'既定'});
  await ins(db,'affiliate_offers',{id:'off',name:'案件',line_account_id:'acc1',reward_amount:900,reward_miles:0,is_active:1});
  await ins(db,'affiliate_offer_versions',{id:'ov1',offer_id:'off',version_number:1,reward_amount:500,reward_miles:0,window_days:90,cap_total:6,created_at:'2026-10-01T00:00:00.000+09:00'});
  await ins(db,'affiliate_links',{id:'lnk',affiliate_id:'afA',ref_code:'refA',offer_id:'off',line_account_id:'acc1',is_active:1});
  await ins(db,'conversion_points',{id:'cp',name:'購入',event_type:'purchase',value:1000,line_account_id:'acc1',tenant_id:'t1'});
  await ins(db,'ad_platforms',{id:'plat',name:'meta',line_account_id:'acc1',is_active:1,verified_at:T,config:'{}'});
  const ev=(id: string,o: Record<string, unknown>)=>ins(db,'conversion_events',{id,conversion_point_id:'cp',friend_id:'buyer',affiliate_id:'afA',affiliate_code:'codeA',attributed_ref_code:'refA',value_snapshot:1000,approval_status:'pending',idempotency_key:'ERASE-ME-key-'+id,tenant_id:'t1',created_at:T,metadata:'{"orderNumber":"ERASE-ME-order","name":"ERASE-ME-name"}',user_id:'ERASE-ME-user',...o});
  await ev('e_settled',{}); await ev('e_reversed',{}); await ev('e_unsettled',{}); await ev('e_pending',{}); await ev('e_other',{friend_id:'buyer2',metadata:'{}',user_id:null,idempotency_key:'other-key'});
  // 旧形式：紹介者の番号が無く、紹介コードだけで結び付く成果（承認済み・計算版あり・未締め）
  await ev('e_codeonly',{affiliate_id:null,affiliate_code:'codeB',attributed_ref_code:null,approval_status:'approved',approved_at:'2026-11-06T10:00:00.000+09:00'});
  await ins(db,'affiliate_reward_calculations',{id:'calc_codeonly',organization_id:'t1',line_account_id:'acc1',affiliate_id:'afB',conversion_event_id:'e_codeonly',formula:'rate',commission_rate_snapshot:10,base_amount_snapshot:1000,amount_minor:100});
  for(const e of ['e_settled','e_reversed','e_unsettled','e_pending','e_other']) await ins(db,'affiliate_attribution_decisions',{id:'d-'+e,conversion_event_id:e,friend_id:e==='e_other'?'buyer2':'buyer',conversion_point_id:'cp',affiliate_id:'afA',ref_code:'refA',offer_id:'off',offer_version_id:'ov1',reason:'matched_last_touch',window_days:90,candidates_json:e==='e_other'?'[]':'[{"affiliateName":"ERASE-ME-candidate","refCode":"ERASE-ME-candidate-key"}]'});
  await ins(db,'conversion_event_reversals',{id:'rev1',conversion_event_id:'e_reversed',kind:'reverse',reason:'ERASE-ME-reason',actor_name:'ERASE-ME-actor'});
  await ins(db,'ad_event_mapping_dispatches',{conversion_event_id:'e_settled',ad_platform_id:'plat',line_account_id:'acc1',snapshot_json:'{"name":"ERASE-ME-ad"}'});
}

export const period = {tenantId:'t1',lineAccountId:'acc1',periodFrom:'2026-01-01T00:00:00.000Z',periodTo:'2030-01-01T00:00:00.000Z'};
export async function rewardDeletionFixture() {
 const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:['DB']});
 const db=await mf.getD1Database('DB') as unknown as D1Database;
 const lines=readFileSync(new URL('../../../../packages/db/bootstrap.sql',import.meta.url),'utf8').split('\n');
 const sql=lines.filter(line=>!line.trimStart().startsWith('--')).reduce<string[]>((acc,line)=>{acc[acc.length-1]+=`\n${line}`;if(line.trimEnd().endsWith(';'))acc.push('');return acc;},['']).map(s=>s.trim()).filter(Boolean);
 for(let i=0;i<sql.length;i+=50) await db.batch(sql.slice(i,i+50).map(s=>db.prepare(s)));
 await seed(db);
 for(const id of ['e_settled','e_reversed']) await setConversionApproval(db,id,'approved');
 const preview=await previewAffiliateAccountSettlement(db,period);
 await closeAffiliateAccountSettlement(db,{...period,actorId:'staff',expectedPreviewVersion:preview.previewVersion,idempotencyKey:'close1',requestFingerprint:'f1'});
 await setConversionApproval(db,'e_reversed','rejected');
 await setConversionApproval(db,'e_unsettled','approved');
 await db.prepare("UPDATE affiliate_reward_calculations SET offer_name_snapshot='ERASE-ME-snapshot' WHERE conversion_event_id<>'e_other'").run();
 return {mf,db};
}
export async function financialSnapshot(db: D1Database) {
 const result: Record<string, unknown>={};
 for(const table of ['affiliate_reward_calculations','affiliate_reward_entries','affiliate_settlement_lines','affiliate_settlements','affiliate_adjustments']) result[table]=(await all(db,`SELECT * FROM ${table} ORDER BY id`)).map(({reason, offer_name_snapshot, ...row})=>row);
 result.attributions=await all(db,'SELECT id,conversion_event_id,conversion_point_id,affiliate_id,ref_code,offer_id,offer_version_id,reason,window_days,created_at FROM affiliate_attribution_decisions ORDER BY id');
 result.links=await all(db,'SELECT * FROM affiliate_links ORDER BY id');
 result.versions=await all(db,'SELECT * FROM affiliate_offer_versions ORDER BY id');
 result.events=await all(db,'SELECT id,conversion_point_id,affiliate_id,affiliate_code,attributed_ref_code,approval_status,approved_at,value_snapshot,approval_amount_minor,approval_revision FROM conversion_events ORDER BY id');
 result.reversals=await all(db,'SELECT id,conversion_event_id,kind,created_at FROM conversion_event_reversals ORDER BY id');
 return result;
}
export async function privateLeaks(db: D1Database) {
 const tables=await all(db,"SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND substr(name,1,4)<>'_cf_'");
 const leaks: string[]=[];
 for(const row of tables) {
  const name=String(row.name).replaceAll('"','""');
  const rows=await all(db,`SELECT * FROM "${name}"`);
  if(JSON.stringify(rows).includes('ERASE-ME-'))leaks.push(String(row.name));
 }
 return leaks;
}
