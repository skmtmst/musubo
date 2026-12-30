import { expect } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { rewardDeletionFixture, all } from './customer-reward-deletion-fixture.js';
import { deleteCustomerData as now } from '../services/customer-data-deletion.js';

const deleteCustomerData=now;
export const LOG=process.env.REVIEW_LOG!;
export const log=(name:string,v:any)=>{
 if(name==='A3'){expect(v.d.ok?.deleted).toBe(true);expect(v.after).toHaveLength(v.before.length);}
 if(name==='E1'||name==='E2'){expect(v.d.ok?.deleted).toBe(true);expect(v.m1).toHaveLength(1);expect(v.n1).toEqual(v.n0);}
 if(name==='E3'){expect(v.d.ok?.deleted).toBe(true);expect(v.after[0].rev).toBe(1);}
 if(['A1','A2','A7'].includes(name)){
  if(name==='A1')expect(v.r1.ok?.deleted).toBe(true);
  if(name==='A2')expect(v.r.ok?.deleted).toBe(true);
  if(name==='A7')for(const row of Object.values(v) as any[]){expect(row.r.ok?.deleted).toBe(true);expect(row.maxBinds).toBeLessThanOrEqual(100);expect(row.maxBind).toBeLessThan(2_000_000);}
 }
 if(name==='A5'){expect(v.d.ok?.deleted).toBe(true);expect(v.s2.wallet[0].available).toBe(0);expect(v.s3.wallet[0].available).toBe(50);}
};
export const staff={id:'staff',name:'担当',role:'owner' as const,tenantId:'t1',readOnly:false};
export const KEY=Buffer.alloc(32,7).toString('base64');
export async function setup(){const f=await rewardDeletionFixture();await f.db.prepare("UPDATE affiliate_offer_versions SET cap_total=NULL").run();return f;}
export function appOf(db:D1Database,...routes:any[]){const app=new Hono<Env>();app.use('*',async(c,next)=>{c.env={...(c.env as object),DB:db,ECCUBE_WEBHOOK_SECRET:'a'.repeat(32),LINE_CREDENTIAL_ENCRYPTION_KEY:KEY} as any;c.set('staff',staff as any);await next();});for(const r of routes)app.route('/',r);return app;}
export async function del(db:D1Database,id:string){
 const f=await db.prepare('SELECT line_account_id a,line_platform_user_id l FROM friends WHERE id=?').bind(id).first<{a:string|null;l:string}>();
 try{return {ok:await deleteCustomerData({DB:db},{kind:'friend_data',id,friendId:id,accountId:f!.a,lineUserId:f!.l},'staff')};}catch(e:any){return {status:e.status,code:e.code,msg:String(e)};}
}
export {all};
export const hmac=async(secret:string,text:string)=>{const k=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);return Buffer.from(await crypto.subtle.sign('HMAC',k,new TextEncoder().encode(text))).toString('hex');};
