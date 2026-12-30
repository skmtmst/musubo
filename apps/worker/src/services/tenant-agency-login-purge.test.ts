import { personalAssignments, personalDirtyCondition, personalTenantScope, syncAgencyRewards } from '@line-crm/db';
import { expect, it, vi } from 'vitest';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { processTenantDataPurge } from './tenant-data-purge.js';
import { sha256Hex } from '../middleware/auth.js';
import { hashPassword } from './password-hash.js';
import { encryptTotpSecret, totpAtStep } from '../lib/totp.js';
import { app } from '../index.js';

vi.mock('./turnstile.js', async importOriginal => ({...await importOriginal<typeof import('./turnstile.js')>(),verifyTurnstile:vi.fn(async()=>({ok:true}))}));

const NOW='2026-12-28T00:00:00Z';
const KEY='11'.repeat(32);
async function setup(state='active') {
  const s=createTestD1({foreignKeys:true,now:()=>new Date(NOW)});
  const run=(sql:string,...args:unknown[])=>s.raw.prepare(sql).run(...args);
  run("INSERT INTO tenants(id,name,plan_status,retention_anchor_at) VALUES('ended','private','canceled','2026-01-01'),('live','live','active',NULL)");
  run("INSERT INTO line_accounts(id,tenant_id,name,channel_id,channel_access_token,channel_secret) VALUES('ended','ended','private','ended','token','secret'),('live','live','live','live','token','secret')");
  for(const id of ['agent','ordinary']) run("INSERT INTO staff_members(id,tenant_id,name,email,role,api_key,is_active,password_hash,totp_secret_enc,totp_enabled_at,line_user_id,notice_friend_id,assigned_line_account_id,permission_keys,notification_preferences) VALUES(?,'ended',?,?,'owner',?,1,?,?,'2026-01-01','private-line-'||?,'private-notice','ended','[\"friends\"]','{\"mail\":true}')",id,id,`${id}@example.invalid`,`key-${id}`,await hashPassword('AgencyTest123!'),await encryptTotpSecret('JBSWY3DPEHPK3PXP',KEY),id);
  run("INSERT INTO agencies(id,name,contact_name,email,status,link_code,staff_id,invite_accepted_at,created_by,created_at,updated_at) VALUES('own','own','contact','agency@example.invalid',?,'1234567890','agent',?,'ops','2026-01-01','2026-01-01')",state==='stopped'?'stopped':'active',state==='invited'?null:'2026-01-01');
  run("INSERT INTO agencies(id,name,contact_name,email,link_code,created_by,created_at,updated_at) VALUES('other','other','contact','other@example.invalid','1234567891','ops','2026-01-01','2026-01-01')");
  run("INSERT INTO operator_push_preferences(staff_id) VALUES('agent')");
  run("INSERT INTO operator_push_subscriptions(id,staff_id,endpoint,p256dh,auth,user_agent_label,created_at) VALUES('push','agent','https://push.example.invalid','public','private','device','2026-01-01')");
  run("INSERT INTO auth_known_devices(staff_id,device_hash,first_seen_at,last_seen_at) VALUES('agent','device','2026-01-01','2026-01-01')");
  run("INSERT INTO auth_trusted_logins(staff_id,marker_hash,ip_prefix,confirmed_at) VALUES('agent','marker','192.0.2.0','2026-01-01')");
  run("INSERT INTO staff_presence(staff_id,last_seen_at) VALUES('agent','2026-01-01')");
  run("INSERT INTO staff_permission_receipts(idempotency_key,staff_id,request_hash,policy_version,result,created_at) VALUES('receipt','agent','hash',1,'{}','2026-01-01')");
  run("INSERT INTO staff_line_link_codes(code,staff_id,expires_at) VALUES('123456','agent','2030-01-01')");
  const hash=await sha256Hex('session-agent');
  run("INSERT INTO admin_sessions(token_hash,staff_id,expires_at) VALUES(?,'agent','2030-01-01')",hash);
  run("INSERT INTO platform_settings(key,value) VALUES(?,'agent')",`auth.mfa.session:${hash}`);
  return {s,run};
}
/** 代理店「own」が選んでいる代理店報酬。 */
function reward(run:(sql:string,...args:unknown[])=>unknown,{rate=100,months=null,tiers=[]}:{rate?:number;months?:number|null;tiers?:Array<{from:number;ratePermille:number}>}={}) {
  run("INSERT INTO agency_reward_patterns(id,name,created_by,created_at) VALUES('pattern','基本','ops','2025-01-01')");
  run("INSERT INTO agency_reward_pattern_terms(id,pattern_id,rate_permille,base,months,tiers_json,effective_month,reason,created_by,created_by_name,created_at) VALUES('terms','pattern',?,'basic',?,?,'2025-01','test','ops','test','2025-01-01')",rate,months,JSON.stringify(tiers));
  run("INSERT INTO agency_reward_choices(id,agency_id,pattern_id,effective_month,reason,created_by,created_by_name,created_at) VALUES('choice','own','pattern','2025-01','test','ops','test','2025-01-01')");
}
const purge=(DB:D1Database)=>processTenantDataPurge({DB:new Proxy(DB,{get(target,prop){
  if(prop==='prepare')return (sql:string)=>{
    expect(new TextEncoder().encode(sql).byteLength).toBeLessThan(100_000);
    return target.prepare(sql);
  };
  const value=Reflect.get(target,prop);return typeof value==='function'?value.bind(target):value;
}}),TENANT_PERSONAL_DATA_PURGE_ENABLED:'true'},{now:NOW});

it('担当者の消去文と点検文がD1の上限未満に収まる',()=>{
  const condition=`${personalTenantScope('staff_members','?')} AND ${personalDirtyCondition('staff_members',true)}`;
  for(const sql of [`UPDATE staff_members SET ${personalAssignments('staff_members',true)} WHERE rowid IN (SELECT rowid FROM staff_members WHERE ${condition})`,`SELECT COUNT(*) FROM staff_members WHERE ${condition}`])expect(new TextEncoder().encode(sql).byteLength).toBeLessThan(100_000);
});

it('代理店のログインだけ残し退会会社と別の代理店には入れない',async()=>{
  vi.useFakeTimers({toFake:['Date'],now:new Date(NOW)});
  const {s}=await setup();
  try {
    const before=s.raw.prepare("SELECT email,password_hash,totp_secret_enc FROM staff_members WHERE id='agent'").get();
    expect(await purge(s.db)).toMatchObject({completed:1,failedTenants:0});
    expect(s.raw.prepare("SELECT email,password_hash,totp_secret_enc FROM staff_members WHERE id='agent'").get()).toEqual(before);
    expect(s.raw.prepare("SELECT role,access_level,account_scope,role_bundle,line_user_id,notice_friend_id,permission_keys,notification_preferences,assigned_line_account_id FROM staff_members WHERE id='agent'").get()).toEqual({role:'staff',access_level:'read_only',account_scope:'accounts',role_bundle:'agency',line_user_id:'private-line-agent',notice_friend_id:null,permission_keys:'[]',notification_preferences:'{}',assigned_line_account_id:null});
    expect(s.raw.prepare("SELECT * FROM staff_members WHERE id='ordinary'").get()).toBeUndefined();
    expect(s.raw.prepare("SELECT * FROM operator_push_preferences WHERE staff_id='agent'").all()).toEqual([]);
    expect(s.raw.prepare("SELECT * FROM operator_push_subscriptions WHERE staff_id='agent'").all()).toEqual([]);
    let loginCookies='';
    const request=(path:string)=>app.request(`https://api.example.com${path}`,{headers:loginCookies?{Cookie:loginCookies}:{Authorization:'Bearer lh_session:session-agent'}},{DB:s.db,TOTP_ENCRYPTION_KEY:KEY,ADMIN_PUBLIC_URL:'https://admin.example.com'} as never);
    const login=await app.request('https://api.example.com/api/auth/password/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:'https://admin.example.com'},body:JSON.stringify({email:'agent@example.invalid',password:'AgencyTest123!',next:'agency'})},{DB:s.db,TOTP_ENCRYPTION_KEY:KEY,ADMIN_PUBLIC_URL:'https://admin.example.com',ADMIN_ORIGIN:'https://admin.example.com'} as never);
    expect(login.status).toBe(200);
    const challenge=await login.json() as {data:{twoFactor:boolean;challengeToken:string}};
    expect(challenge.data.twoFactor).toBe(true);
    const verified=await app.request('https://api.example.com/api/auth/two-factor/verify',{method:'POST',headers:{'Content-Type':'application/json',Origin:'https://admin.example.com'},body:JSON.stringify({challengeToken:challenge.data.challengeToken,code:await totpAtStep('JBSWY3DPEHPK3PXP',Math.floor(Date.now()/30_000))})},{DB:s.db,TOTP_ENCRYPTION_KEY:KEY,ADMIN_PUBLIC_URL:'https://admin.example.com',ADMIN_ORIGIN:'https://admin.example.com'} as never);
    expect(verified.status).toBe(200);
    loginCookies=(verified.headers as unknown as {getSetCookie():string[]}).getSetCookie().map(cookie=>cookie.split(';')[0]).join('; ');
    expect(loginCookies).not.toBe('');
    expect(s.raw.prepare("SELECT device_hash FROM auth_known_devices WHERE staff_id='agent' AND device_hash='device'").get()).toEqual({device_hash:'device'});
    expect(s.raw.prepare("SELECT marker_hash FROM auth_trusted_logins WHERE staff_id='agent' AND marker_hash='marker'").get()).toEqual({marker_hash:'marker'});
    for(const table of ['staff_presence','staff_permission_receipts'])expect(s.raw.prepare(`SELECT * FROM ${table} WHERE staff_id='agent'`).all()).toEqual([]);
    expect(s.raw.prepare("SELECT code FROM staff_line_link_codes WHERE staff_id='agent'").all()).not.toContainEqual({code:'123456'});
    const home=await request('/api/agency/home');
    expect(home.status).toBe(200);
    const body=await home.text();expect(body).toContain('own');expect(body).not.toContain('other@example.invalid');
    for(const path of ['/api/staff/me','/api/friends?account_id=ended','/api/ops/agencies/other']) expect((await request(path)).status).toBe(403);
    expect(s.raw.pragma('foreign_key_check')).toEqual([]);
  } finally {s.raw.close();vi.useRealTimers();}
});

it.each(['stopped','unlinked','disabled'])('使えない代理店の担当者は残さない: %s',async state=>{
  const {s,run}=await setup(state);
  try {
    if(state==='disabled')run("UPDATE staff_members SET is_active=0 WHERE id='agent'");
    if(state==='noMfa')run("UPDATE staff_members SET totp_enabled_at=NULL WHERE id='agent'");
    if(state==='unlinked')run("UPDATE agencies SET staff_id=NULL WHERE id='own'");
    expect(await purge(s.db)).toMatchObject({completed:1,failedTenants:0});
    expect(s.raw.prepare("SELECT * FROM staff_members WHERE id='agent'").get()).toBeUndefined();
  } finally {s.raw.close();}
});

it('別会社にも関わる代理店担当者は現役会社の権限を保ち退会会社の所属は消す',async()=>{
  const {s,run}=await setup();
  try {
    run("INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at) VALUES('agent','live','2026-01-01'),('agent','ended','2026-01-01')");
    expect(await purge(s.db)).toMatchObject({completed:1,failedTenants:0});
    expect(s.raw.prepare("SELECT line_account_id FROM staff_account_scopes WHERE staff_id='agent'").all()).toEqual([{line_account_id:'live'}]);
    expect(s.raw.prepare("SELECT email FROM staff_members WHERE id='agent'").get()).toEqual({email:'agent@example.invalid'});
    const request=(path:string)=>app.request(`https://api.example.com${path}`,{headers:{Authorization:'Bearer lh_session:session-agent'}},{DB:s.db,TOTP_ENCRYPTION_KEY:KEY,ADMIN_PUBLIC_URL:'https://admin.example.com'} as never);
    expect((await request('/api/agency/home')).status).toBe(200);
    expect((await request('/api/friends?account_id=ended')).status).toBe(403);
    expect((await request('/api/staff/me')).status).toBe(403);
    const support=await app.request('https://api.example.com/api/hq/support',{method:'POST',headers:{Authorization:'Bearer lh_session:session-agent','Content-Type':'application/json'},body:JSON.stringify({subject:'private',body:'private'})},{DB:s.db,TOTP_ENCRYPTION_KEY:KEY,ADMIN_PUBLIC_URL:'https://admin.example.com'} as never);
    expect(support.status).toBe(403);
    expect(await support.json()).toMatchObject({error:{code:'TENANT_DATA_PURGED'}});
  } finally {s.raw.close();}
});

it.each(['join','leave'])('選択後に代理店を変更しても書込時の状態で判断する: %s',async change=>{
  const {s,run}=await setup(change==='join'?'stopped':'active');
  let changed=false;
  const db=new Proxy(s.db,{get(target,prop){
    if(prop==='batch')return async (statements:D1PreparedStatement[])=>{
      if(change==='leave' && !changed && statements.some(statement=>String((statement as unknown as {sql?:string}).sql).startsWith('UPDATE staff_members SET'))){
        changed=true;
        run("UPDATE agencies SET staff_id=NULL WHERE id='own'");
      }
      return target.batch(statements);
    };
    if(prop==='prepare')return (sql:string)=>{
      const wrap=(statement:D1PreparedStatement):D1PreparedStatement=>new Proxy(statement,{get(st,key){
        if(key==='bind')return (...args:unknown[])=>wrap(st.bind(...args));
        if(key==='run' && change==='join' && sql.startsWith('DELETE FROM staff_members WHERE'))return async()=>{
          if(!changed){changed=true;run("UPDATE agencies SET status='active' WHERE id='own'");}
          return st.run();
        };
        const value=Reflect.get(st,key);return typeof value==='function'?value.bind(st):value;
      }});
      return wrap(target.prepare(sql));
    };
    const value=Reflect.get(target,prop);return typeof value==='function'?value.bind(target):value;
  }});
  try {
    await purge(db);
    expect(changed).toBe(true);
    await purge(db);
    const staff=s.raw.prepare("SELECT email FROM staff_members WHERE id='agent'").get();
    if(change==='join')expect(staff).toEqual({email:'agent@example.invalid'});else expect(staff).toBeUndefined();
  } finally {s.raw.close();}
});

it('会社の削除完了後に代理店を外れた担当者も残置処理で消える',async()=>{
  const {s,run}=await setup();
  try {
    expect(await purge(s.db)).toMatchObject({completed:1});
    run("UPDATE agencies SET staff_id=NULL WHERE id='own'");
    await purge(s.db);
    expect(s.raw.prepare("SELECT * FROM staff_members WHERE id='agent'").get()).toBeUndefined();
    expect(s.raw.pragma('foreign_key_check')).toEqual([]);
  } finally {s.raw.close();}
});

it('無効な運営メンバーの参照で残る行は個人欄を消し完了を妨げない',async()=>{
  const {s,run}=await setup();
  try {
    run("INSERT INTO platform_admins(staff_id,is_active,activation_state) VALUES('ordinary',0,'active')");
    expect(await purge(s.db)).toMatchObject({completed:1,failedTenants:0});
    expect(s.raw.prepare("SELECT email,password_hash,is_active FROM staff_members WHERE id='ordinary'").get()).toEqual({email:null,password_hash:null,is_active:0});
    expect((await purge(s.db)).completed).toBe(0);
  } finally {s.raw.close();}
});


it.each(['noMfa','invited','single','off'])('設定待ち・再招待・一人の会社・消去offでもログインを守る: %s',async state=>{
  const {s,run}=await setup();
  try {
    if(state==='noMfa')run("UPDATE staff_members SET totp_enabled_at=NULL WHERE id='agent'");
    if(state==='invited')run("UPDATE agencies SET invite_accepted_at=NULL WHERE id='own'");
    if(state==='single')run("DELETE FROM staff_members WHERE id='ordinary'");
    const result=state==='off'?await processTenantDataPurge({DB:s.db},{now:NOW}):await purge(s.db);
    expect(result.failedTenants).toBe(0);
    if(state!=='off')expect(result.completed).toBe(1);
    expect(s.raw.prepare("SELECT line_user_id FROM staff_members WHERE id='agent'").get()).toEqual({line_user_id:'private-line-agent'});
    if(state==='single')expect(s.raw.prepare("SELECT data_purged_at FROM tenants WHERE id='ended'").get()).toEqual({data_purged_at:'2026-12-28T09:00:00.000+09:00'});
  } finally {s.raw.close();}
});

it.each([false,true])('パスワード無しのLINEログインから二段階認証を完了する（初回設定=%s）',async setupMfa=>{
  vi.useFakeTimers({toFake:['Date'],now:new Date(NOW)});
  const {s,run}=await setup();
  try {
    run("UPDATE staff_members SET password_hash=NULL WHERE id='agent'");
    if(setupMfa)run("UPDATE staff_members SET totp_enabled_at=NULL,totp_secret_enc=NULL WHERE id='agent'");
    await purge(s.db);
    const env={DB:s.db,TOTP_ENCRYPTION_KEY:KEY,ADMIN_PUBLIC_URL:'https://admin.example.com',ADMIN_ORIGIN:'https://admin.example.com',LINE_LOGIN_CHANNEL_ID:'login-channel',LINE_LOGIN_CHANNEL_SECRET:'login-secret'};
    vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(new Response(JSON.stringify({id_token:'test-token'}))).mockResolvedValueOnce(new Response(JSON.stringify({sub:'private-line-agent'})));
    const login=await app.request('https://api.example.com/api/auth/line/callback?code=test&state=expected',{headers:{Cookie:'lh_line_state=expected; lh_line_nonce=nonce; lh_line_verifier=verifier; lh_line_next=agency'}},env as never);
    expect(login.status).toBe(302);
    const location=new URL(login.headers.get('location')!);
    expect(location.pathname).toBe(setupMfa?'/login/two-factor/setup':'/login/two-factor');
    expect(location.searchParams.get('next')).toBe('agency');
    const challengeToken=new URLSearchParams(location.hash.slice(1)).get('lh_2fa');
    expect(challengeToken).toBeTruthy();
    const post=(path:string,body:object)=>app.request(`https://api.example.com${path}`,{method:'POST',headers:{'Content-Type':'application/json',Origin:'https://admin.example.com'},body:JSON.stringify(body)},env as never);
    let secret='JBSWY3DPEHPK3PXP';
    if(setupMfa){
      const response=await post('/api/auth/two-factor/setup',{challengeToken});
      expect(response.status).toBe(200);
      secret=((await response.json()) as {data:{manualKey:string}}).data.manualKey.replace(/ /g,'');
    }
    const verified=await post(setupMfa?'/api/auth/two-factor/setup/confirm':'/api/auth/two-factor/verify',{challengeToken,code:await totpAtStep(secret,Math.floor(Date.now()/30_000))});
    expect(verified.status).toBe(200);
    const cookies=(verified.headers as unknown as {getSetCookie():string[]}).getSetCookie().map(c=>c.split(';')[0]).join('; ');
    for(const auth of [{Cookie:cookies},{Cookie:'lh_admin_session=session-agent'},{Authorization:'Bearer lh_session:session-agent'},{Authorization:'Bearer key-agent'}] as Record<string,string>[]){
      expect([401,403]).toContain((await app.request('https://api.example.com/api/friends?account_id=ended',{headers:auth},env as never)).status);
    }
    expect((await app.request('https://api.example.com/api/agency/home',{headers:{Cookie:cookies}},env as never)).status).toBe(200);
  } finally {s.raw.close();vi.restoreAllMocks();vi.useRealTimers();}
});

it.each(['2026-11','2026-12'])('停止後の未払いを残し、支払い取消でも残し、支払い後は消す: %s',async month=>{
  const {s,run}=await setup('stopped');
  try {
    run("INSERT INTO agency_reward_entries(id,agency_id,tenant_id,company_name,invoice_id,kind,month,paid_month,gross_yen,base_yen,rate_permille,reward_yen,created_at) VALUES('reward','own','live','live','invoice','payment',?,?,1000,1000,100,100,?)",month,month,NOW);
    expect(await purge(s.db)).toMatchObject({completed:1});
    expect(s.raw.prepare("SELECT id FROM staff_members WHERE id='agent'").get()).toBeDefined();
    run("INSERT INTO agency_payouts(id,agency_id,month,amount_yen,paid_on,created_by,created_at,cancelled_at) VALUES('payout','own',?,100,'2026-12-28','ops',?,NULL)",month,NOW);
    run("UPDATE agency_payouts SET cancelled_at=? WHERE id='payout'",NOW);
    await purge(s.db);
    expect(s.raw.prepare("SELECT id FROM staff_members WHERE id='agent'").get()).toBeDefined();
    run("UPDATE agency_payouts SET cancelled_at=NULL WHERE id='payout'");
    await purge(s.db);
    expect(s.raw.prepare("SELECT id FROM staff_members WHERE id='agent'").get()).toBeUndefined();
  } finally {s.raw.close();}
});

it.each([
  {amounts:[-200,100,150],keep:true},
  {amounts:[-200,100,50],keep:false},
  {amounts:[100,-50,75],keep:true},
  {amounts:[100,-150,25],keep:false},
])('返金の負額は翌月へ繰り越して未払いを判定する: %j',async ({amounts,keep})=>{
  const {s,run}=await setup('stopped');
  try {
    amounts.forEach((amount,i)=>run("INSERT INTO agency_reward_entries(id,agency_id,tenant_id,company_name,invoice_id,kind,month,paid_month,gross_yen,base_yen,rate_permille,reward_yen,created_at) VALUES(?,'own','live','live',?,? ,?, ?,?,?,100,?,?)",`r${i}`,`i${i}`,amount<0?'refund':'payment',`2026-${10+i}`,`2026-${10+i}`,amount,amount,amount,NOW));
    run("INSERT INTO agency_payouts(id,agency_id,month,amount_yen,paid_on,created_by,created_at) VALUES('paid','own','2026-10',100,'2026-11-30','ops',?)",NOW);
    await purge(s.db);
    expect(Boolean(s.raw.prepare("SELECT id FROM staff_members WHERE id='agent'").get())).toBe(keep);
  } finally {s.raw.close();}
});

it('停止後も紹介先の契約が続く間は遅れて記録される報酬に備える',async()=>{
  const {s,run}=await setup('stopped');
  try {
    run("INSERT INTO tenant_agency_assignments(id,tenant_id,agency_id,effective_month,reason,created_at,created_by) VALUES('link','live','own','2026-01','test',?,'ops')",NOW);
    await purge(s.db);
    expect(s.raw.prepare("SELECT id FROM staff_members WHERE id='agent'").get()).toBeDefined();
  } finally {s.raw.close();}
});

it.each(['ended','live'])('旧プランでなく紹介先の契約の実態で保持する: %s',async state=>{
  const {s,run}=await setup('stopped');
  try {
    run("UPDATE tenants SET plan_status=?,data_purged_at=? WHERE id='live'",state==='ended'?'exempt':'canceled',NOW);
    run("INSERT INTO musubo_tenant_billing(tenant_id,pricing_snapshot_json,billing_interval,status,created_at,updated_at) VALUES('live','{}','month',?,'2026-01-01','2026-01-01')",state==='ended'?'ended':'active');
    run("INSERT INTO tenant_agency_assignments(id,tenant_id,agency_id,effective_month,reason,created_at,created_by) VALUES('link','live','own','2026-01','test',?,'ops')",NOW);
    await purge(s.db);
    expect(Boolean(s.raw.prepare("SELECT id FROM staff_members WHERE id='agent'").get())).toBe(state==='live');
  } finally {s.raw.close();}
});

it('offの間は権限を変えず、on後の残置処理で代理店専用に縮小する',async()=>{
  const {s}=await setup();
  try {
    expect(await processTenantDataPurge({DB:s.db},{now:NOW})).toMatchObject({completed:1});
    expect(s.raw.prepare("SELECT role,api_key FROM staff_members WHERE id='agent'").get()).toEqual({role:'owner',api_key:'key-agent'});
    await purge(s.db);
    expect(s.raw.prepare("SELECT role,role_bundle,access_level,line_user_id FROM staff_members WHERE id='agent'").get()).toEqual({role:'staff',role_bundle:'agency',access_level:'read_only',line_user_id:'private-line-agent'});
    expect(s.raw.prepare("SELECT api_key FROM staff_members WHERE id='agent'").get()).not.toEqual({api_key:'key-agent'});
  } finally {s.raw.close();}
});

it('代理店が終わり無効な運営参照で本体だけ残っても個人欄を空にする',async()=>{
  const {s,run}=await setup();
  try {
    run("INSERT INTO platform_admins(staff_id,is_active,activation_state) VALUES('agent',0,'active')");
    await purge(s.db);
    run("UPDATE agencies SET status='stopped' WHERE id='own'");
    await purge(s.db);
    expect(s.raw.prepare("SELECT email,password_hash,line_user_id,is_active FROM staff_members WHERE id='agent'").get()).toEqual({email:null,password_hash:null,line_user_id:null,is_active:0});
  } finally {s.raw.close();}
});

it.each(['rejected','reassigned'])('却下申込と付け替え後の元代理店は保持しない: %s',async state=>{
  const {s,run}=await setup('stopped');
  try {
    if(state==='rejected')run("INSERT INTO registration_applications(id,company_name,contact_name,email,phone,referral_source,status,agency_id,created_at,updated_at) VALUES('rejected','test','test','test@example.invalid','0','test','rejected','own',?,?)",NOW,NOW);
    else run("INSERT INTO tenant_agency_assignments(id,tenant_id,agency_id,effective_month,reason,created_at,created_by) VALUES('before','live','own','2026-01','test','2026-01-01','ops'),('after','live',NULL,'2026-02','test','2026-02-01','ops')");
    await purge(s.db);
    expect(s.raw.prepare("SELECT id FROM staff_members WHERE id='agent'").get()).toBeUndefined();
  } finally {s.raw.close();}
});

it('無効な担当者も未払いがある間は保持する',async()=>{
  const {s,run}=await setup('stopped');
  try {
    run("UPDATE staff_members SET is_active=0 WHERE id='agent'");
    run("INSERT INTO agency_reward_entries(id,agency_id,tenant_id,company_name,invoice_id,kind,month,paid_month,gross_yen,base_yen,rate_permille,reward_yen,created_at) VALUES('unpaid','own','live','test','invoice','payment','2026-12','2026-12',1000,1000,100,100,?)",NOW);
    await purge(s.db);
    expect(s.raw.prepare("SELECT email,is_active FROM staff_members WHERE id='agent'").get()).toEqual({email:'agent@example.invalid',is_active:0});
  } finally {s.raw.close();}
});

it.each(['ineligible','eligible','open'])('実際の報酬同期と同じ対象だけを保持する: %s',async state=>{
  const {s,run}=await setup('stopped');
  try {
    run("UPDATE tenants SET plan_status='canceled',data_purged_at=? WHERE id='live'",NOW);
    run("INSERT INTO tenant_agency_assignments(id,tenant_id,agency_id,effective_month,reason,created_at,created_by) VALUES('link','live','own','2025-01','test','2025-01-01','ops')");
    reward(run,{months:1});
    run("INSERT INTO billing_invoices(id,tenant_id,status,amount_paid,amount_due,currency,paid_at,synced_at,created_at) VALUES('first','live','paid',1100,1100,'jpy','2026-11-01T00:00:00Z',?,'2026-11-01T00:00:00Z')",NOW);
    await syncAgencyRewards(s.db,new Date(NOW));
    const entry=s.raw.prepare("SELECT month,reward_yen FROM agency_reward_entries WHERE invoice_id='first'").get() as {month:string;reward_yen:number};
    run("INSERT INTO agency_payouts(id,agency_id,month,amount_yen,paid_on,created_by,created_at) VALUES('paid','own',?,?,'2026-12-28','ops',?)",entry.month,entry.reward_yen,NOW);
    run("INSERT INTO billing_invoices(id,tenant_id,status,amount_paid,amount_due,currency,paid_at,synced_at,created_at) VALUES('second','live',?, ?,1100,'jpy',?,?,'2026-11-20T00:00:00Z')",state==='open'?'open':'paid',state==='open'?0:1100,state==='open'?null:state==='ineligible'?'2026-12-01T00:00:00Z':'2026-11-20T00:00:00Z',NOW);
    await purge(s.db);
    expect(Boolean(s.raw.prepare("SELECT id FROM staff_members WHERE id='agent'").get())).toBe(state!=='ineligible');
    if(state==='open')run("UPDATE billing_invoices SET status='paid',amount_paid=1100,paid_at='2026-11-21T00:00:00Z' WHERE id='second'");
    const sync=await syncAgencyRewards(s.db,new Date(NOW));
    expect(sync.added).toBe(state==='ineligible'?0:1);
  } finally {s.raw.close();}
});

it('紹介の数をまだ数えていない入金がある間は、いまの割合が0でもログインを残す',async()=>{
  const {s,run}=await setup('stopped');
  try {
    run("UPDATE tenants SET plan_status='canceled',data_purged_at=? WHERE id='live'",NOW);
    run("INSERT INTO tenant_agency_assignments(id,tenant_id,agency_id,effective_month,reason,created_at,created_by) VALUES('link','live','own','2025-01','test','2025-01-01','ops')");
    reward(run,{rate:0,tiers:[{from:1,ratePermille:200}]});
    run("INSERT INTO billing_invoices(id,tenant_id,status,amount_paid,amount_due,currency,paid_at,synced_at,created_at) VALUES('wait','live','paid',1100,1100,'jpy','2026-12-20T00:00:00Z',?,'2026-12-20T00:00:00Z')",NOW);
    await purge(s.db);
    expect(s.raw.prepare("SELECT id FROM staff_members WHERE id='agent'").get()).toEqual({id:'agent'});
  } finally {s.raw.close();}
});

it('追加の料金だけを払った月は、報酬が続く期間に数えない（計算と同じ）',async()=>{
  const {s,run}=await setup('stopped');
  try {
    run("UPDATE tenants SET plan_status='canceled',data_purged_at=? WHERE id='live'",NOW);
    run("INSERT INTO tenant_agency_assignments(id,tenant_id,agency_id,effective_month,reason,created_at,created_by) VALUES('link','live','own','2025-01','test','2025-01-01','ops')");
    reward(run,{months:1});
    run("INSERT INTO musubo_past_options_subscriptions(subscription_id,tenant_id,created_at) VALUES('options-old','live','2026-10-01')");
    run("INSERT INTO billing_invoices(id,tenant_id,subscription_id,status,amount_paid,amount_due,currency,paid_at,synced_at,created_at) VALUES('extra','live','options-old','paid',500,500,'jpy','2026-10-01T00:00:00Z',?,'2026-10-01T00:00:00Z'),('basic','live','core','paid',1100,1100,'jpy','2026-11-01T00:00:00Z',?,'2026-11-01T00:00:00Z')",NOW,NOW);
    await purge(s.db);
    expect(s.raw.prepare("SELECT id FROM staff_members WHERE id='agent'").get()).toEqual({id:'agent'});
    expect(await syncAgencyRewards(s.db,new Date(NOW))).toEqual({added:1});
  } finally {s.raw.close();}
});

it('来月の付け替え先も、同月に停止してもログインを残す',async()=>{
  const {s,run}=await setup('stopped');
  try {
    run("INSERT INTO tenant_agency_assignments(id,tenant_id,agency_id,effective_month,reason,created_at,created_by) VALUES('future','live','own','2027-01','test',?,'ops')",NOW);
    await purge(s.db);
    expect(s.raw.prepare("SELECT id FROM staff_members WHERE id='agent'").get()).toEqual({id:'agent'});
  } finally {s.raw.close();}
});

it('1件にまとめた請求で追加の料金だけを払った時は、報酬が無いのでログインを残さない',async()=>{
  const {s,run}=await setup('stopped');
  try {
    run("UPDATE tenants SET plan_status='canceled',data_purged_at=? WHERE id='live'",NOW);
    run("INSERT INTO tenant_agency_assignments(id,tenant_id,agency_id,effective_month,reason,created_at,created_by) VALUES('link','live','own','2025-01','test','2025-01-01','ops')");
    reward(run);
    run("INSERT INTO musubo_tenant_billing(tenant_id,pricing_snapshot_json,billing_interval,status,core_subscription_id,options_subscription_id,created_at,updated_at) VALUES('live','{}','month','ended','one','one','2025-01-01','2025-01-01')");
    run("INSERT INTO billing_invoices(id,tenant_id,subscription_id,status,amount_paid,amount_due,options_yen,currency,paid_at,synced_at,created_at) VALUES('invoice','live','one','paid',1100,1100,1100,'jpy','2026-11-01T00:00:00Z',?,'2026-11-01T00:00:00Z')",NOW);
    expect(await syncAgencyRewards(s.db,new Date(NOW))).toEqual({added:0});
    await purge(s.db);
    expect(s.raw.prepare("SELECT id FROM staff_members WHERE id='agent'").get()).toBeUndefined();
  } finally {s.raw.close();}
});

it('最新の統括料金が0円なら以前の料金があっても保持し続けない',async()=>{
  const {s,run}=await setup('stopped');
  try {
    run("UPDATE tenants SET plan_status='canceled',data_purged_at=? WHERE id='live'",NOW);
    run("INSERT INTO tenant_agency_assignments(id,tenant_id,agency_id,effective_month,reason,created_at,created_by) VALUES('link','live','own','2025-01','test','2025-01-01','ops')");
    reward(run);
    run("INSERT INTO musubo_tenant_billing(tenant_id,pricing_snapshot_json,billing_interval,status,options_subscription_id,created_at,updated_at) VALUES('live','{}','month','ended','options','2025-01-01','2025-01-01')");
    run("INSERT INTO musubo_headquarters_charges(id,tenant_id,headquarters_yen,created_at) VALUES('old','live',300,'2026-01-01'),('new','live',0,'2026-02-01')");
    run("INSERT INTO billing_invoices(id,tenant_id,subscription_id,status,amount_paid,amount_due,currency,paid_at,synced_at,created_at) VALUES('invoice','live','options','paid',1100,1100,'jpy','2026-11-01T00:00:00Z',?,'2026-11-01T00:00:00Z')",NOW);
    expect(await syncAgencyRewards(s.db,new Date(NOW))).toEqual({added:0});
    await purge(s.db);
    expect(s.raw.prepare("SELECT id FROM staff_members WHERE id='agent'").get()).toBeUndefined();
  } finally {s.raw.close();}
});

it.each(['not_agency','agency_invite_pending'])('代理店LINEログインは二段階認証より先に登録状態を確認する: %s',async error=>{
  const {s,run}=await setup();
  try {
    await purge(s.db);
    if(error==='not_agency')run("UPDATE agencies SET staff_id=NULL WHERE id='own'");
    else run("UPDATE agencies SET invite_accepted_at=NULL WHERE id='own'");
    vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(new Response(JSON.stringify({id_token:'test-token'}))).mockResolvedValueOnce(new Response(JSON.stringify({sub:'private-line-agent'})));
    const response=await app.request('https://api.example.com/api/auth/line/callback?code=test&state=expected',{headers:{Cookie:'lh_line_state=expected; lh_line_nonce=nonce; lh_line_verifier=verifier; lh_line_next=agency'}},{DB:s.db,TOTP_ENCRYPTION_KEY:KEY,ADMIN_PUBLIC_URL:'https://admin.example.com',LINE_LOGIN_CHANNEL_ID:'test',LINE_LOGIN_CHANNEL_SECRET:'test'} as never);
    const location=new URL(response.headers.get('location')!);
    expect(location.pathname).toBe('/agency/login');
    expect(location.searchParams.get('error')).toBe(error);
  } finally {s.raw.close();vi.restoreAllMocks();}
});

it('未決済請求は判断を保留し、voidで確定すればログインを消す',async()=>{
  const {s,run}=await setup('stopped');
  try {
    run("UPDATE tenants SET plan_status='canceled',data_purged_at=? WHERE id='live'",NOW);
    run("INSERT INTO tenant_agency_assignments(id,tenant_id,agency_id,effective_month,reason,created_at,created_by) VALUES('link','live','own','2025-01','test','2025-01-01','ops')");
    run("INSERT INTO billing_invoices(id,tenant_id,status,amount_paid,amount_due,currency,synced_at,created_at) VALUES('open','live','uncollectible',0,1100,'jpy',?,'2026-11-01T00:00:00Z')",NOW);
    await purge(s.db);
    expect(s.raw.prepare("SELECT id FROM staff_members WHERE id='agent'").get()).toBeDefined();
    run("UPDATE billing_invoices SET status='void' WHERE id='open'");
    await purge(s.db);
    expect(s.raw.prepare("SELECT id FROM staff_members WHERE id='agent'").get()).toBeUndefined();
  } finally {s.raw.close();}
});

it('offでは担当者だけが残る会社が残置候補の枠を使わない',async()=>{
  const {s,run}=await setup();
  try {
    run("UPDATE staff_members SET assigned_line_account_id=NULL");
    await processTenantDataPurge({DB:s.db},{now:NOW});
    const selected:string[]=[];
    const db=new Proxy(s.db,{get(target,key){
      if(key==='prepare')return (sql:string)=>{
        const wrap=(st:D1PreparedStatement):D1PreparedStatement=>new Proxy(st,{get(statement,prop){
          if(prop==='bind')return (...args:unknown[])=>wrap(statement.bind(...args));
          if(prop==='all')return async()=>{const result=await statement.all<Record<string,unknown>>();for(const row of result.results??[])if(row.data_purged_at && row.plan_status)selected.push(String(row.id));return result;};
          const value=Reflect.get(statement,prop);return typeof value==='function'?value.bind(statement):value;
        }});return wrap(target.prepare(sql));
      };
      const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
    }});
    await processTenantDataPurge({DB:db},{now:NOW});
    expect(selected).not.toContain('ended');
    expect(s.raw.prepare("SELECT api_key,role FROM staff_members WHERE id='agent'").get()).toEqual({api_key:'key-agent',role:'owner'});
  } finally {s.raw.close();}
});

it.each([1,2,3,4,5,6,7,8])('共有画像の残置会社6社があっても支払後の次の1回でログインを消す: %s',async()=>{
  const {s,run}=await setup();
  const tick=()=>processTenantDataPurge({DB:s.db,IMAGES:{delete:async()=>{},list:async()=>({objects:[],truncated:false})} as unknown as R2Bucket,TENANT_PERSONAL_DATA_PURGE_ENABLED:'true'},{now:NOW});
  try {
    await tick();
    for(let i=0;i<6;i++){
      const tenant=`shared-${i}`,account=`shared-account-${i}`;
      run("INSERT INTO tenants(id,name,plan_status,data_purged_at) VALUES(?,'test','canceled',?)",tenant,NOW);
      run("INSERT INTO line_accounts(id,tenant_id,name,channel_id,channel_access_token,channel_secret) VALUES(?,?,'test',?,'token','secret')",account,tenant,account);
      run("INSERT INTO media(id,line_account_id,kind,filename,mime_type,size_bytes,r2_key) VALUES(?,?,'image','test.png','image/png',10,?)",`media-${i}`,account,`media/shared-${i}.png`);
      run("INSERT INTO broadcasts(id,title,message_type,message_content,target_type,line_account_id,account_ids) VALUES(?,'test','text','test','multi-account-dedup','live',?)",`broadcast-${i}`,JSON.stringify([account,'live']));
      run("INSERT INTO broadcast_variants(id,broadcast_id,variant_key,messages_json,created_at) VALUES(?,?,'A',?,?)",`variant-${i}`,`broadcast-${i}`,JSON.stringify([{type:'image',originalContentUrl:`https://worker.example/images/media/shared-${i}.png`}]),NOW);
    }
    run("INSERT INTO agency_reward_entries(id,agency_id,tenant_id,company_name,invoice_id,kind,month,paid_month,gross_yen,base_yen,rate_permille,reward_yen,created_at) VALUES('due','own','live','test','invoice','payment','2026-12','2026-12',1000,1000,100,100,?)",NOW);
    run("UPDATE agencies SET status='stopped' WHERE id='own'");
    await tick();
    expect(s.raw.prepare("SELECT id FROM staff_members WHERE id='agent'").get()).toBeDefined();
    run("INSERT INTO agency_payouts(id,agency_id,month,amount_yen,paid_on,created_by,created_at) VALUES('paid','own','2026-12',100,'2026-12-28','ops',?)",NOW);
    await tick();
    expect(s.raw.prepare("SELECT id FROM staff_members WHERE id='agent'").get()).toBeUndefined();
    expect(s.raw.prepare("SELECT count(*) AS n FROM media WHERE id LIKE 'media-%'").get()).toEqual({n:6});
  } finally {s.raw.close();}
},30_000);

it('ログインの専用枠は1回2社で、片付いた会社を外し次の回へ進む',async()=>{
  const {s,run}=await setup();
  try {
    await purge(s.db);
    for(let i=0;i<5;i++){
      run("INSERT INTO tenants(id,name,plan_status,data_purged_at) VALUES(?,'test','canceled',?)",`backlog-${i}`,NOW);
      run("INSERT INTO staff_members(id,tenant_id,name,email,role,api_key,role_bundle) VALUES(?,?,'test',?,'staff',?,'agency')",`backlog-person-${i}`,`backlog-${i}`,`backlog-${i}@example.invalid`,`backlog-key-${i}`);
    }
    for(const expected of [3,1,0]){
      await purge(s.db);
      expect(s.raw.prepare("SELECT count(*) AS n FROM staff_members WHERE id LIKE 'backlog-person-%'").get()).toEqual({n:expected});
    }
  } finally {s.raw.close();}
});

it.each(['login','image'])('片方の候補SELECTが失敗してももう片方は進む: %s',async failed=>{
  const {s,run}=await setup();
  try {
    await purge(s.db);
    run("UPDATE agencies SET status='stopped' WHERE id='own'");
    run("INSERT INTO tenants(id,name,plan_status,data_purged_at) VALUES('trash','test','canceled',?)",NOW);
    run("INSERT INTO line_accounts(id,tenant_id,name,channel_id,channel_access_token,channel_secret) VALUES('trash-store','trash','test','trash-channel','test','test')");
    let injected=false;
    const db=new Proxy(s.db,{get(target,key){
      if(key==='prepare')return (sql:string)=>{
        const candidate=sql.includes('FROM tenants t WHERE') && sql.includes('ORDER BY random() LIMIT ?');
        const login=sql.includes('dirty_staff');
        if(candidate && login===(failed==='login')){injected=true;return target.prepare('SELECT * FROM missing_candidate_table');}
        return target.prepare(sql);
      };
      const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
    }});
    await purge(db);
    expect(injected).toBe(true);
    const agent=s.raw.prepare("SELECT id FROM staff_members WHERE id='agent'").get();
    const trash=s.raw.prepare("SELECT id FROM line_accounts WHERE id='trash-store'").get();
    if(failed==='login'){expect(agent).toBeDefined();expect(trash).toBeUndefined();}
    else {expect(agent).toBeUndefined();expect(trash).toBeDefined();}
  } finally {s.raw.close();}
});

it('ログインと画像の両候補に入る会社を同じ回に二度処理しない',async()=>{
  const {s,run}=await setup();
  try {
    await purge(s.db);
    run("UPDATE agencies SET status='stopped' WHERE id='own'");
    run("INSERT INTO line_accounts(id,tenant_id,name,channel_id,channel_access_token,channel_secret) VALUES('later-store','ended','test','later-channel','test','test')");
    await purge(s.db);
    expect(s.raw.prepare("SELECT id FROM staff_members WHERE id='agent'").get()).toBeUndefined();
    expect(s.raw.prepare("SELECT id FROM line_accounts WHERE id='later-store'").get()).toBeDefined();
    await purge(s.db);
    expect(s.raw.prepare("SELECT id FROM line_accounts WHERE id='later-store'").get()).toBeUndefined();
  } finally {s.raw.close();}
});
