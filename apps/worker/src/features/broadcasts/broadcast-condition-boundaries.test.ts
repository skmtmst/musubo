import {Hono} from 'hono';
import type {Env} from '../../worker-env.js';
import {denyReadOnly} from '../../middleware/role-guard.js';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {gapFixture,gapApp,gapCall,gapOwner} from '../../test-utils/gap1.js';
import type {SqliteD1} from '../../test-utils/d1-sqlite.js';
import {DEFAULT_TENANT_ID} from '@line-crm/shared';
import {getBroadcastById} from '@line-crm/db';
import {broadcastConditionIssue,holdUnavailableBroadcastCondition} from './broadcast-condition-guard.js';
import {broadcasts} from '../../routes/broadcasts.js';
import {broadcastAb} from '../../routes/broadcast-ab.js';
import {scenarios} from '../../routes/scenarios.js';
let d:SqliteD1;
const rules={tag:{type:'tag_not_exists',value:'resource'},member_tier:{type:'member_tier',value:'resource'},support_mark:{type:'support_mark',value:{markIds:['resource'],exclude:true}},friend_field:{type:'friend_field',value:{fieldId:'resource',op:'not_exists'}},scenario:{type:'scenario_state',value:{scenarioId:'resource',state:'not_subscribed'}},form:{type:'form_answered',value:'resource'},broadcast:{type:'broadcast_link_clicked',value:{broadcastId:'resource',clicked:false}}};
const tables={tag:'tags',member_tier:'member_rank_tiers',support_mark:'support_marks',friend_field:'friend_fields',scenario:'scenarios',form:'forms',broadcast:'broadcasts'};
function resource(kind:keyof typeof rules,account='a'){
 const run=(sql:string,...args:unknown[])=>d.raw.prepare(sql).run(...args);
 if(kind==='tag')run("INSERT INTO tags(id,name,line_account_id) VALUES('resource','対象',?)",account);
 if(kind==='member_tier')run("INSERT INTO member_rank_tiers(id,account_id,sort,name,threshold,mile_multiplier,tag_id) VALUES('resource',?,1,'ランク',100,1,'rank-tag')",account);
 if(kind==='support_mark'){run("INSERT INTO support_marks(id,name,color) VALUES('resource','マーク','#000000')");run("INSERT INTO support_mark_scopes(mark_id,tenant_id,line_account_id,created_at) VALUES('resource',?,?, '2027-01-01')",account==='a'?'t':'other',account);}
 if(kind==='friend_field'){run("INSERT INTO friend_fields(id,name,field_key,type,status) VALUES('resource','欄','field','text','active')");run("INSERT INTO friend_field_scopes(field_id,tenant_id,line_account_id,created_at) VALUES('resource',?,?,'2027-01-01')",account==='a'?'t':'other',account);}
 if(kind==='scenario')run("INSERT INTO scenarios(id,name,trigger_type,line_account_id) VALUES('resource','シナリオ','manual',?)",account);
 if(kind==='form'){run("INSERT INTO forms(id,name) VALUES('resource','フォーム')");run("INSERT INTO form_accounts(form_id,line_account_id) VALUES('resource',?)",account);}
 if(kind==='broadcast')run("INSERT INTO broadcasts(id,title,message_type,message_content,line_account_id) VALUES('resource','前の配信','text','本文',?)",account);
}
function condition(rule:unknown){d.raw.prepare('UPDATE broadcasts SET segment_conditions=? WHERE id=?').run(JSON.stringify({operator:'OR',rules:[{type:'is_following',value:true}],groups:[{operator:'AND',rules:[rule]}]}),'subject');}
async function issue(){return broadcastConditionIssue(d.db,(await getBroadcastById(d.db,'subject'))!);}
beforeEach(()=>{d=gapFixture();d.raw.exec("INSERT INTO broadcasts(id,title,message_type,message_content,target_type,line_account_id,status,scheduled_at) VALUES('subject','予約','text','本文','segment','a','scheduled','2026-01-01')");vi.stubGlobal('fetch',vi.fn(async()=>{throw new Error('external_forbidden')}));});
afterEach(()=>{d.raw.close();vi.unstubAllGlobals();});
it.each(Object.keys(rules) as (keyof typeof rules)[])('%s：正常・別店舗・削除後をORの入れ子でも検出',async kind=>{
 resource(kind);condition(rules[kind]);expect(await issue()).toBeNull();
 expect(await broadcastConditionIssue(d.db,{...(await getBroadcastById(d.db,'subject'))!,line_account_id:'b'})).toBeTruthy();
 d.raw.prepare(`DELETE FROM ${tables[kind]} WHERE id='resource'`).run();expect(await issue()).toBeTruthy();
});
it.each(['tag','support_mark','friend_field','form'] as const)('%s：保管後も条件の意味を維持',async kind=>{
 resource(kind);condition(rules[kind]);expect(await issue()).toBeNull();
 d.raw.prepare(`UPDATE ${tables[kind]} SET ${(kind==='friend_field'||kind==='tag')?"status='archived'":"archived_at='2027-01-01'"} WHERE id='resource'`).run();expect(await issue()).toBeNull();
});
it('空のランクがあっても他の参照の欠落を見逃さない',async()=>{
 d.raw.prepare('UPDATE broadcasts SET segment_conditions=? WHERE id=?').run(JSON.stringify({operator:'OR',rules:[{type:'member_tier',value:''},{type:'tag_not_exists',value:'missing'}]}),'subject');expect(await issue()).toBe('タグ');
});
it('保存した検索：正常・別店舗・欠落を検出',async()=>{
 condition({type:'is_following',value:true});
 d.raw.exec("INSERT INTO saved_searches(id,name,conditions_json,line_account_id) VALUES('search','保存検索','{}','a');INSERT INTO saved_search_references(saved_search_id,line_account_id,reference_kind,reference_id,reference_name) VALUES('search','a','broadcast','subject','予約')");
 expect(await issue()).toBeNull();d.raw.exec("UPDATE saved_searches SET line_account_id='b' WHERE id='search'");expect(await issue()).toBe('保存した検索');d.raw.exec("DELETE FROM saved_searches WHERE id='search'");expect(await issue()).toBe('保存した検索');
});
it('統括の条件は対象の店ごとに検査する',async()=>{
 resource('tag');condition(rules.tag);d.raw.exec(`UPDATE broadcasts SET line_account_id='a',account_ids='["a","b"]' WHERE id='subject'`);expect(await issue()).toBe('タグ');
 d.raw.exec("UPDATE tags SET line_account_id=NULL WHERE id='resource'");expect(await issue()).toBeNull();
});
it('即時送信HTTPは欠落条件を422で拒否し通知する',async()=>{
 condition(rules.tag);d.raw.exec("UPDATE broadcasts SET status='draft' WHERE id='subject'");const res=await gapApp(d,[broadcasts]).request('/api/broadcasts/subject/send',{method:'POST',headers:{'Content-Type':'application/json','x-confirm-irreversible':'broadcast-send'},body:'{}'});expect(res.status).toBe(422);expect((await getBroadcastById(d.db,'subject'))!.stopped_at).toBeNull();expect(fetch).not.toHaveBeenCalled();
});
it('A/Bの対象者HTTPも欠落条件を拒否する',async()=>{
 condition(rules.tag);d.raw.exec("UPDATE broadcasts SET status='draft' WHERE id='subject'");const res=await gapCall(gapApp(d,[broadcastAb]),'/api/broadcasts/subject/ab-test','PUT',{testRatioPct:20,metric:'click',decideAfterMinutes:60,undecidedPolicy:'stop',expectedVersion:1});expect(res.status).toBe(409);expect((await res.json() as {error:string}).error).toContain('条件');expect(fetch).not.toHaveBeenCalled();
});
it('使用中のシナリオ削除HTTPは409',async()=>{
 resource('scenario');condition(rules.scenario);const res=await gapCall(gapApp(d,[scenarios]),'/api/scenarios/resource?account_id=a','DELETE');expect(res.status).toBe(409);expect(await res.text()).toContain('配信「予約」');expect(d.raw.prepare("SELECT id FROM scenarios WHERE id='resource'").get()).toBeTruthy();
});

it.each(['tag','support_mark','friend_field','form'] as const)('%s：全店共通でも保管済みの条件を通す',async kind=>{
 resource(kind);condition(rules[kind]);d.raw.prepare("UPDATE line_accounts SET tenant_id=? WHERE id='a'").run(DEFAULT_TENANT_ID);
 if(kind==='support_mark'||kind==='friend_field')d.raw.prepare(`UPDATE ${kind==='support_mark'?'support_mark_scopes':'friend_field_scopes'} SET tenant_id=?`).run(DEFAULT_TENANT_ID);
 d.raw.exec("UPDATE broadcasts SET line_account_id=NULL WHERE id='subject'");expect(await issue()).toBeNull();
 d.raw.prepare(`UPDATE ${tables[kind]} SET ${(kind==='friend_field'||kind==='tag')?"status='archived'":"archived_at='2027-01-01'"} WHERE id='resource'`).run();expect(await issue()).toBeNull();
});

it('停止中の重複除外は条件の修正と再開を同じ版で保存し送達台帳は残す',async()=>{
 resource('tag');d.raw.exec(`UPDATE broadcasts SET target_type='multi-account-dedup',segment_conditions=NULL,status='sending',stopped_at='2027-01-01',target_tag_id='gone',account_ids='["a"]',dedup_priority='["a"]' WHERE id='subject';INSERT INTO broadcast_send_claims(broadcast_id,friend_id,line_account_id,attempt_no,state,dispatched_at) VALUES('subject','f','a',1,'sent','2027-01-01')`);
 d.raw.prepare('UPDATE broadcasts SET dedup_progress=? WHERE id=?').run(JSON.stringify({sentIdentKeys:['solo:f'],audience:{totalSelected:2,uniqueRecipients:2,reduction:0,reductionRate:0,perAccount:[{accountId:'a',accountName:'店',accountCountry:null,selectedCount:2,sendCount:2,excludedToHigherPriority:0,recipients:[{friendId:'f',lineUserId:'Uf',identKey:'solo:f',displayName:'送った人'},{friendId:'f2',lineUserId:'Uf2',identKey:'solo:f2',displayName:'残りの人'}]}]}}),'subject');
 d.raw.exec("INSERT INTO friend_tags(friend_id,tag_id) VALUES('f2','resource')");
 d.raw.prepare('UPDATE broadcasts SET target_tag_id=NULL,segment_conditions=? WHERE id=?').run(JSON.stringify({operator:'AND',rules:[{type:'tag_exists',value:'gone'}]}),'subject');
 const res=await gapApp(d,[broadcasts]).request('/api/broadcasts/subject/resume',{method:'POST',headers:{'Content-Type':'application/json','x-confirm-irreversible':'broadcast-resume'},body:JSON.stringify({expectedVersion:1,targetTagId:'resource'})});
 expect(res.status).toBe(200);const b=await getBroadcastById(d.db,'subject');expect(b!.stopped_at).toBeNull();expect(b!.target_tag_id).toBe('resource');expect(b!.segment_conditions).not.toContain('gone');expect(b!.lock_version).toBe(2);expect(d.raw.prepare("SELECT state FROM broadcast_send_claims WHERE broadcast_id='subject'").get()).toEqual({state:'sent'});
});

it('A/B定期処理は一件の読取失敗で次の配信を飛ばさない',async()=>{
 d.raw.exec("UPDATE broadcasts SET status='draft',segment_conditions=NULL,target_type='all' WHERE id='subject';INSERT INTO broadcasts(id,title,message_type,message_content,target_type,line_account_id,status) VALUES('next','次の配信','text','本文','all','a','draft')");
 for(const id of ['subject','next']){
  d.raw.prepare("INSERT INTO broadcast_ab_tests(broadcast_id,test_ratio_pct,decide_after_minutes,undecided_policy,status,winner,decide_at,remainder_scheduled_at) VALUES(?,20,60,'stop','decided','A','2026-01-01','2026-01-01')").run(id);
  d.raw.prepare("INSERT INTO broadcast_ab_recipients(broadcast_id,friend_id,variant_key) VALUES(?,'f','R')").run(id);
 }
 let failed=false;
 const db={...d.db,prepare(sql:string){if(!failed&&sql.includes('UNION ALL SELECT 1 FROM broadcast_ab_live_recipients')){failed=true;throw new Error('temporary read failure')}return d.db.prepare(sql)}} as D1Database;
 const {decideAbTests}=await import('./broadcast-ab.js');await expect(decideAbTests(db,new Date('2027-01-01'))).resolves.toBeUndefined();
 expect(failed).toBe(true);expect(d.raw.prepare("SELECT state FROM broadcast_ab_recipients WHERE broadcast_id='next'").get()).toEqual({state:'sent'});
});

it('再開の条件修復で開始時の宛先を別の人に入れ替えない',async()=>{
 resource('tag');d.raw.exec(`UPDATE broadcasts SET target_type='multi-account-dedup',segment_conditions=NULL,status='sending',stopped_at='2027-01-01',target_tag_id='gone',account_ids='["a"]',dedup_priority='["a"]' WHERE id='subject'`);
 d.raw.prepare('UPDATE broadcasts SET dedup_progress=? WHERE id=?').run(JSON.stringify({sentIdentKeys:[],audience:{totalSelected:1,uniqueRecipients:1,reduction:0,reductionRate:0,perAccount:[{accountId:'a',accountName:'店',accountCountry:null,selectedCount:1,sendCount:1,excludedToHigherPriority:0,recipients:[{friendId:'f2',lineUserId:'Uf2',identKey:'solo:f2',displayName:'元の対象'}]}]}}),'subject');
 const res=await gapCall(gapApp(d,[broadcasts]),'/api/broadcasts/subject/resume','POST',{expectedVersion:1,targetTagId:'resource'});
 expect(res.status).toBe(409);expect(await res.text()).toContain('宛先を変える場合');expect((await getBroadcastById(d.db,'subject'))!.stopped_at).toBeTruthy();expect((await getBroadcastById(d.db,'subject'))!.target_tag_id).toBe('gone');
});
it('閲覧のみの人はタグ修復付きで再開できない',async()=>{
 resource('tag');d.raw.exec(`UPDATE broadcasts SET target_type='multi-account-dedup',status='sending',stopped_at='2027-01-01',target_tag_id='gone',account_ids='["a"]' WHERE id='subject'`);
 const protectedRoutes=new Hono<Env>();protectedRoutes.use('*',denyReadOnly());protectedRoutes.route('/',broadcasts);
 const res=await gapCall(gapApp(d,[protectedRoutes],{...gapOwner,readOnly:true}),'/api/broadcasts/subject/resume','POST',{expectedVersion:1,targetTagId:'resource'});
 expect(res.status).toBe(403);expect((await getBroadcastById(d.db,'subject'))!.target_tag_id).toBe('gone');
});
