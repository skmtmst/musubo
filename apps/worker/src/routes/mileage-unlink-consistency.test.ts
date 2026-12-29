import { expect, it } from 'vitest';
import { getMileageSummaryForFriend,linkFriendToUser,postMileageEntry,postMileageAdjustment } from '@line-crm/db';
import {createTestD1,insertFriend} from '../test-utils/d1-sqlite.js';
import {decideIdentityCandidate,upsertIdentityCandidate} from '../features/identity/identity-candidates.js';
import {unlinkMergedPersonFriend} from '../services/merged-people.js';
const T = '00000000-0000-4000-8000-000000000001';
type W = ReturnType<typeof createTestD1>;
const seed = (): W => { const t = createTestD1();
  for (const a of ['a', 'b']) t.raw.prepare("INSERT INTO line_accounts (id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES (?,?,?,'t','s',?)").run(a, 'ch' + a, a, T);
  for (const [f, a] of [['fa', 'a'], ['fb', 'b'], ['fc', 'a']]) insertFriend(t.raw, f, { line_account_id: a });
  for (const u of ['u', 'u2']) t.raw.prepare('INSERT INTO users (id,display_name,tenant_id) VALUES (?,?,?)').run(u, u, T);
  t.raw.prepare("INSERT OR IGNORE INTO mileage_programs (id,code,name,status,created_at,updated_at) VALUES ('p2','p2','p2','active','2026','2026')").run();
  return t; };
const grant = (db: D1Database, f: string, amount: number, key: string, x: object = {}) => postMileageEntry(db, { beneficiaryFriendId: f, entryType: 'grant', amount, reason: '付与', source: 'test', idempotencyKey: key, ...x });
const one = (raw: W['raw'], f: string, p = 'default') => (raw.prepare(`SELECT COALESCE(SUM(remaining_amount),0) n FROM mileage_grant_lots WHERE program_id=? AND status='available' AND beneficiary_key=(SELECT CASE WHEN user_id IS NULL THEN 'friend:'||id ELSE 'user:'||user_id END FROM friends WHERE id=?)`).get(p, f) as { n: number }).n;
const state = async ({ db, raw }: W, p = 'default') => { const r: Record<string, unknown> = {}; for (const f of ['fa', 'fb', 'fc']) r[f] = [(await getMileageSummaryForFriend(db, f, p)).available, one(raw, f, p), (raw.prepare('SELECT user_id u FROM friends WHERE id=?').get(f) as { u: string | null }).u?.slice(0, 2) ?? null]; return r; };
const side = (id: string) => ({ kind: 'friend' as const, id, label: id, detail: id, lineAccountId: id === 'fb' ? 'b' : 'a', lineAccountName: 'x', shopKey: null, attributes: [] });
const draft = (id: string, l = 'fa', r = 'fb') => ({ id, tenantId: T, kind: 'friend_duplicate' as const, confidenceScore: 90, detectorVersion: 'v1', left: side(l), right: side(r), evidence: [{ key: 'verified_email', label: '同じメール', strength: 'strong' as const, verified: true, valuePreview: null }], impact: [], detectedAt: '2026-08-30T10:00:00.000Z' });
const actor = { id: 'owner-a', name: 'A', tenantId: T };
const ver = (raw: W['raw'], id: string) => (raw.prepare('SELECT version v FROM identity_candidates WHERE id=?').get(id) as { v: number }).v;
const merge = async (w: W, id = 'c1', l = 'fa', r = 'fb') => { if (!w.raw.prepare('SELECT 1 FROM identity_candidates WHERE id=?').get(id)) await upsertIdentityCandidate(w.db, draft(id, l, r)); await decideIdentityCandidate(w.db, actor, id, { expectedVersion: ver(w.raw, id), decision: 'linked', reason: '本人確認済み' }); };
const adj = (db: D1Database, f: string, amount: number, key: string) => postMileageAdjustment(db, { friendId: f, lineAccountId: f === 'fb' ? 'b' : 'a', amount, reason: 'x', reasonCategory: 'correction', idempotencyKey: key, executedByStaffId: 's', executedByStaffName: 's' });

for (const count of [2,3]) for (const negative of [false,true]) it(`共有利用後は戻さず承知を求める ${count}/${negative}`, async()=>{
 const w=seed(); try {
 await linkFriendToUser(w.db,'fa','u'); await linkFriendToUser(w.db,'fb','u');
 await grant(w.db,'fa',negative?50:100,'a',{occurredAt:'2026-01-01T00:00:00Z'});
 await grant(w.db,'fb',100,'b',{occurredAt:'2026-02-01T00:00:00Z'});
 await adj(w.db,negative?'fa':'fb',negative?-120:-60,'sp');
 if(count===3){ await grant(w.db,'fc',70,'c'); await merge(w,'c','fa','fc'); } else await merge(w);
 const before=await state(w); const id=uidFor(w,'fa');
 await expect(unlinkMergedPersonFriend(w.db,actor,id,'fa',{expectedRevision:revFor(w,id),reason:'別人でした'})).rejects.toMatchObject({code:'MILEAGE_RETENTION_CONFIRM'});
 expect(await state(w)).toEqual(before);
 } finally {w.raw.close()}
});
const uidFor=(w:W,f:string)=>(w.raw.prepare('SELECT user_id u FROM friends WHERE id=?').get(f) as {u:string}).u;
const revFor=(w:W,u:string)=>(w.raw.prepare('SELECT revision r FROM users WHERE id=?').get(u) as {r:number}).r;
it('0どうしの名寄せ後の付与も承知が必要',async()=>{const w=seed();try{await merge(w);await grant(w.db,'fb',70,'later');const id=uidFor(w,'fb');await expect(unlinkMergedPersonFriend(w.db,actor,id,'fb',{expectedRevision:revFor(w,id),reason:'別人でした'})).rejects.toMatchObject({code:'MILEAGE_RETENTION_CONFIRM'});}finally{w.raw.close()}});
for(const amount of [0,150]) it(`ECの最後の1人は承知で解除 ${amount}`,async()=>{const w=seed();try{if(amount)await grant(w.db,'fa',amount,'a');await linkFriendToUser(w.db,'fa','u');w.raw.prepare("INSERT INTO ec_connectors(id,line_account_id,provider,shop_domain,created_at,updated_at) VALUES ('ec','a','ec_cube','example.invalid','2026','2026')").run();
 const request={expectedRevision:revFor(w,'u'),reason:'別人でした'};
 if(amount) await expect(unlinkMergedPersonFriend(w.db,actor,'u','fa',request)).rejects.toMatchObject({code:'MILEAGE_RETENTION_CONFIRM'});
 await expect(unlinkMergedPersonFriend(w.db,actor,'u','fa',{...request,...(amount ? {acknowledgeMileageRetention:true} : {})})).resolves.toMatchObject({friendId:'fa'});
 }finally{w.raw.close()}});
it('共有利用・LIFF・0・ECを混ぜても解除で総額と使える量を守る',async()=>{
 let actions=0;
 for(let seedNo=1;seedNo<=64;seedNo++){
 const w=seed();try{
 let random=seedNo;const rnd=(n:number)=>{random=(Math.imul(random,1664525)+1013904223)>>>0;return random%n};
 const ec=seedNo%4===0, existing=seedNo%3!==0;
 if(existing){await linkFriendToUser(w.db,'fa','u');await linkFriendToUser(w.db,'fb','u');}
 if(seedNo%8){await grant(w.db,'fa',50+rnd(80),'a',{occurredAt:'2026-01-01T00:00:00Z'});await grant(w.db,'fb',80+rnd(50),'b',{occurredAt:'2026-02-01T00:00:00Z'});}
 if(existing && seedNo%8 && seedNo%2) await adj(w.db,'fb',-(rnd(40)+1),'spend');
 if(seedNo%5)await merge(w);
 if(!uidFor(w,'fa'))await linkFriendToUser(w.db,'fa','u');
 if(!uidFor(w,'fb'))await linkFriendToUser(w.db,'fb',uidFor(w,'fa'));
 if(seedNo%8===0 && seedNo%16)await grant(w.db,'fb',70,'after');
 if(ec)w.raw.prepare("INSERT INTO ec_connectors(id,line_account_id,provider,shop_domain,created_at,updated_at) VALUES ('ec','a','ec_cube','example.invalid','2026','2026')").run();
 const totals=()=>w.raw.prepare("SELECT SUM(amount) n FROM mileage_ledger WHERE status='available'").get();
 const totalBefore=totals();
 for(const f of ['fa','fb']){
 const u=uidFor(w,f);const req={expectedRevision:revFor(w,u),reason:'別人でした'};
 try{await unlinkMergedPersonFriend(w.db,actor,u,f,req);
 const retained=w.raw.prepare('SELECT COUNT(*) n FROM mileage_ledger WHERE beneficiary_friend_id=? AND beneficiary_user_id=?').get(f,u) as {n:number};expect(retained.n).toBe(0);
 }catch(error){
 const e=error as {code:string;message:string};
 if(e.code==='MILEAGE_RETENTION_CONFIRM'){
 if(ec && f==='fa'){expect(e.message).toContain('残る人のマイル明細の「減らす」');expect(e.message).not.toContain('「増やす」');}
 await unlinkMergedPersonFriend(w.db,actor,u,f,{...req,acknowledgeMileageRetention:true});
 }else expect(e.code).toBe('MILEAGE_LAST_LINK');
 }
 actions++;
 expect(totals()).toEqual(totalBefore);
 for(const v of Object.values(await state(w))){const [display,usable]=v as [number,number];expect(display).toBe(usable);}
 }
 }finally{w.raw.close()}}
 expect(actions).toBe(128);
},120000);
it('読む後にECの管理元が替われば解除を一切書かない',async()=>{
 const w=seed();try{await grant(w.db,'fa',150,'a');await linkFriendToUser(w.db,'fa','u');
 w.raw.prepare("INSERT INTO ec_connectors(id,line_account_id,provider,shop_domain,created_at,updated_at) VALUES ('ec','a','ec_cube','example.invalid','2026','2026')").run();
 const before=await state(w);const batch=w.db.batch.bind(w.db);
 w.db.batch=async(stmts)=>{w.raw.prepare("UPDATE ec_connectors SET status='paused'").run();return batch(stmts)};
 await expect(unlinkMergedPersonFriend(w.db,actor,'u','fa',{expectedRevision:revFor(w,'u'),reason:'別人でした',acknowledgeMileageRetention:true})).rejects.toMatchObject({status:409});
 expect(await state(w)).toEqual(before);
 }finally{w.raw.close()}
});

for(const bucket of ['available','pending']) it(`財布と台帳の${bucket}が一致しなければ分けずに知らせる`,async()=>{const w=seed();try{
 await grant(w.db,'fa',150,'a');await grant(w.db,'fb',70,'b');await grant(w.db,'fa',13,'p',{status:'pending'});await merge(w);
 const u=uidFor(w,'fa');w.raw.prepare(`UPDATE mileage_wallets SET ${bucket}=${bucket}-1 WHERE beneficiary_key=?`).run('user:'+u);
 const before=await state(w);
 await expect(unlinkMergedPersonFriend(w.db,actor,u,'fa',{expectedRevision:revFor(w,u),reason:'別人でした'})).rejects.toMatchObject({code:'MILEAGE_RETENTION_CONFIRM'});
 expect(await state(w)).toEqual(before);
 }finally{w.raw.close()}});
