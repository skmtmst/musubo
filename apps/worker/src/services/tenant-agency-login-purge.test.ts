import { personalAssignments, personalDirtyCondition, personalTenantScope } from '@line-crm/db';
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
    expect(s.raw.prepare("SELECT role,access_level,account_scope,role_bundle,line_user_id,notice_friend_id,permission_keys,notification_preferences,assigned_line_account_id FROM staff_members WHERE id='agent'").get()).toEqual({role:'staff',access_level:'read_only',account_scope:'accounts',role_bundle:'agency',line_user_id:null,notice_friend_id:null,permission_keys:'[]',notification_preferences:'{}',assigned_line_account_id:null});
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

it.each(['stopped','invited','unlinked','disabled','noMfa'])('使えない代理店の担当者は残さない: %s',async state=>{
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
  const {s,run}=await setup(change==='join'?'invited':'active');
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
          if(!changed){changed=true;run("UPDATE agencies SET invite_accepted_at='2026-01-01' WHERE id='own'");}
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
