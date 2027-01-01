import { appendFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import {
  confirmPendingMileageEntry,
  getMileageSummaryForFriend,
  linkFriendToUser,
  postMileageAdjustment,
  postMileageEntry,
  setAccountSetting,
  setMileageManualAdjustmentPolicy,
  syncAffiliateConversionMileage,
  voidMileageLedgerEntry,
} from '@line-crm/db';
import { createTestD1, insertFriend } from '../test-utils/d1-sqlite.js';
import { decideIdentityCandidate, undoIdentityCandidate, upsertIdentityCandidate } from '../features/identity/identity-candidates.js';
import { unlinkMergedPersonFriend } from '../services/merged-people.js';
import { mergedPeople } from './merged-people.js';
import { scoring } from './scoring.js';
import { featureEnforcementMiddleware } from '../middleware/feature-enforcement.js';
import type { Env } from '../worker-env.js';

const T = '00000000-0000-4000-8000-000000000001';
const out = (name: string, value: unknown) => {
  if (process.env.R5_LOG) {
    appendFileSync(process.env.R5_LOG, `${name} ${JSON.stringify(value)}\n`);
  }
};

type W = ReturnType<typeof createTestD1>;

const seed = (): W => {
  const t = createTestD1();
  for (const a of ['a', 'b']) {
    t.raw
      .prepare(
        "INSERT INTO line_accounts (id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES (?,?,?,'t','s',?)",
      )
      .run(a, 'ch' + a, '店舗' + a.toUpperCase(), T);
  }
  for (const [f, a] of [
    ['fa', 'a'],
    ['fb', 'b'],
    ['fc', 'a'],
  ] as const) {
    insertFriend(t.raw, f, { line_account_id: a });
  }
  for (const u of ['u', 'u2']) {
    t.raw.prepare('INSERT INTO users (id,display_name,tenant_id) VALUES (?,?,?)').run(u, u, T);
  }
  t.raw
    .prepare(
      "INSERT OR IGNORE INTO mileage_programs (id,code,name,status,created_at,updated_at) VALUES ('p2','p2','別プログラム','active','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
    )
    .run();
  return t;
};

const actor = { id: 'owner-a', name: 'オーナーA', tenantId: T };
const side = (id: string) => ({
  kind: 'friend' as const,
  id,
  label: id,
  detail: id,
  lineAccountId: id === 'fb' ? 'b' : 'a',
  lineAccountName: id === 'fb' ? '店舗B' : '店舗A',
  shopKey: null,
  attributes: [],
});
const draft = (id: string, l = 'fa', r = 'fb') => ({
  id,
  tenantId: T,
  kind: 'friend_duplicate' as const,
  confidenceScore: 90,
  detectorVersion: 'v1',
  left: side(l),
  right: side(r),
  evidence: [{ key: 'verified_email', label: '同じメール', strength: 'strong' as const, verified: true, valuePreview: null }],
  impact: [],
  detectedAt: '2026-08-30T10:00:00.000Z',
});
const ver = (raw: W['raw'], id: string) =>
  (raw.prepare('SELECT version v FROM identity_candidates WHERE id=?').get(id) as { v: number }).v;
const merge = async (w: W, id = 'c1', l = 'fa', r = 'fb') => {
  if (!w.raw.prepare('SELECT 1 FROM identity_candidates WHERE id=?').get(id)) {
    await upsertIdentityCandidate(w.db, draft(id, l, r));
  }
  await decideIdentityCandidate(w.db, actor, id, {
    expectedVersion: ver(w.raw, id),
    decision: 'linked',
    reason: '本人確認済み',
  });
};
const grant = (db: D1Database, f: string, amount: number, key: string, x: object = {}) =>
  postMileageEntry(db, {
    beneficiaryFriendId: f,
    entryType: 'grant',
    amount,
    reason: '付与',
    source: 'test',
    idempotencyKey: key,
    ...x,
  });
const adj = (db: D1Database, f: string, amount: number, key: string, x: object = {}) =>
  postMileageAdjustment(db, {
    friendId: f,
    lineAccountId: f === 'fb' ? 'b' : 'a',
    amount,
    reason: '調整',
    reasonCategory: 'correction',
    idempotencyKey: key,
    executedByStaffId: 'owner-a',
    executedByStaffName: 'オーナーA',
    ...x,
  });

const uidFor = (w: W, f: string) =>
  (w.raw.prepare('SELECT user_id u FROM friends WHERE id=?').get(f) as { u: string | null }).u;
const revFor = (w: W, u: string) =>
  (w.raw.prepare('SELECT revision r FROM users WHERE id=?').get(u) as { r: number }).r;

/** 実際に期限内で使える山の合計（postMileageAdjustment / 交換と同じ基準）。 */
const usableLots = (raw: W['raw'], f: string, nowIso = new Date().toISOString(), program = 'default') =>
  (
    raw
      .prepare(
        `SELECT COALESCE(SUM(remaining_amount),0) AS n
           FROM mileage_grant_lots
          WHERE program_id=?
            AND status='available'
            AND remaining_amount>0
            AND (expires_at IS NULL OR julianday(expires_at) > julianday(?))
            AND beneficiary_key=(SELECT CASE WHEN user_id IS NULL THEN 'friend:'||id ELSE 'user:'||user_id END FROM friends WHERE id=?)`,
      )
      .get(program, nowIso, f) as { n: number }
  ).n;

const openDebt = (raw: W['raw'], f: string, program = 'default') =>
  (
    raw
      .prepare(
        `SELECT COALESCE(SUM(COALESCE(json_extract(r.metadata,'$.lotShortfall'),0)-COALESCE(json_extract(r.metadata,'$.lotShortfallReturned'),0)),0) AS n
           FROM mileage_ledger r
           JOIN mileage_grant_lots l ON l.ledger_entry_id=r.reverses_entry_id
          WHERE l.program_id=?
            AND l.beneficiary_key=(SELECT CASE WHEN user_id IS NULL THEN 'friend:'||id ELSE 'user:'||user_id END FROM friends WHERE id=?)`,
      )
      .get(program, f) as { n: number }
  ).n;

const snap = async (w: W, nowIso = new Date().toISOString(), program = 'default') => {
  const res: Record<string, { display: number; pending: number; usable: number; debt: number; linked: boolean }> = {};
  for (const f of ['fa', 'fb', 'fc']) {
    const s = await getMileageSummaryForFriend(w.db, f, program, nowIso);
    res[f] = {
      display: s.available,
      pending: s.pending,
      usable: usableLots(w.raw, f, nowIso, program),
      debt: openDebt(w.raw, f, program),
      linked: uidFor(w, f) !== null,
    };
  }
  return res;
};

function buildHttpApp(
  w: W,
  staffRole: 'owner' | 'admin' | 'staff' = 'owner',
  staffId = 'owner-a',
  allowedAccounts: string[] | null = null,
) {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => {
    c.set('staff', {
      id: staffId,
      name: staffId,
      role: staffRole,
      readOnly: false,
      tenantId: T,
      permissionKeys: [],
      assignedLineAccountId: allowedAccounts && allowedAccounts.length === 1 ? allowedAccounts[0] : null,
      canAccessDescendantAccounts: true,
      tenantStatus: 'active',
    } as never);
    await next();
  });
  app.use('/api/*', featureEnforcementMiddleware);
  app.route('/', mergedPeople);
  app.route('/', scoring);
  return app;
}


describe('unlink capabilities and debt',()=>{
    const seedAffiliateDebt = async (w: W) => {
      await setMileageManualAdjustmentPolicy(w.db, 'a', { approvalThreshold: 1000 });
      w.raw
        .prepare(
          "INSERT INTO conversion_points (id, name, event_type, created_at) VALUES ('cp1', '購入', 'purchase', '2026-01-01T00:00:00Z')",
        )
        .run();
      w.raw
        .prepare(
          "INSERT INTO affiliates (id, name, code, friend_id, created_at) VALUES ('aff1', '紹介者fa', 'AFF_FA', 'fa', '2026-01-01T00:00:00Z')",
        )
        .run();
      w.raw
        .prepare(
          "INSERT INTO affiliate_offers (id, name, line_account_id, reward_miles, mileage_program_id, created_at) VALUES ('off1', '紹介キャンペーン', 'a', 100, 'default', '2026-01-01T00:00:00Z')",
        )
        .run();
      w.raw
        .prepare(
          "INSERT INTO affiliate_links (id, affiliate_id, offer_id, ref_code, line_account_id, created_at) VALUES ('lnk1', 'aff1', 'off1', 'REF1', 'a', '2026-01-01T00:00:00Z')",
        )
        .run();
      w.raw
        .prepare(
          "INSERT INTO conversion_events (id, conversion_point_id, friend_id, affiliate_id, attributed_ref_code, approval_status, approved_at, created_at) VALUES ('conv1', 'cp1', 'fc', 'aff1', 'REF1', 'approved', '2026-01-02T00:00:00Z', '2026-01-02T00:00:00Z')",
        )
        .run();
      // 1. 紹介成果を承認 -> fa に +100 マイル付与
      await syncAffiliateConversionMileage(w.db, 'conv1', 'approved', '2026-01-02T00:00:00Z');
      // 2. fa が 60 マイル利用（残高 40）
      await adj(w.db, 'fa', -60, 'spend-60');
      // 3. 紹介成果を却下に変更 -> +100 の付与が voidReversedGrantLot:true で取り消され、fa は残高 -60（借り60）になる
      w.raw
        .prepare("UPDATE conversion_events SET approval_status='rejected', approved_at='2026-01-03T00:00:00Z' WHERE id='conv1'")
        .run();
      await syncAffiliateConversionMileage(w.db, 'conv1', 'rejected', '2026-01-03T00:00:00Z');
    };


 it('restores debt in either unlink order',async()=>{
  for(const order of [['fa','fb'],['fb','fa']]){const w=seed();try{
   await seedAffiliateDebt(w);await merge(w);
   for(const f of order){const u=uidFor(w,f)!;await unlinkMergedPersonFriend(w.db,actor,u,f,{expectedRevision:revFor(w,u),reason:'別人と確認しました'});}
   expect((await snap(w)).fa).toMatchObject({display:-60,usable:0,debt:60});
   expect((await snap(w)).fb.display).toBe(0);
  }finally{w.raw.close();}}
 });
 it.each(['musubo','ec','off'])('guides only executable adjustments: %s',async mode=>{
  for(const rest of ['musubo','ec','off'])for(const signed of [-1,0,1])for(const restorable of [false,true]){const w=seed();try{
   if(signed<0)await seedAffiliateDebt(w);else if(signed>0)await grant(w.db,'fa',100,'a');await merge(w);if(!restorable)await grant(w.db,'fa',1,'moved');
   for(const [a,m] of [['a',mode],['b',rest]]){
    await setMileageManualAdjustmentPolicy(w.db,a,{approvalThreshold:1000});
    if(m==='off')await setAccountSetting(w.db,a,'feature.mileage','false');
    if(m==='ec')w.raw.prepare("INSERT INTO ec_connectors(id,line_account_id,provider,shop_domain,status,created_at,updated_at) VALUES (?,?,'ec_cube','example.invalid','connected','2026','2026')").run('ec-'+a,a);
   }
   const u=uidFor(w,'fa')!;const req={expectedRevision:revFor(w,u),reason:'別人と確認しました'};
   let error:any;try{await unlinkMergedPersonFriend(w.db,actor,u,'fa',req);}catch(e){error=e;}
   if(restorable){expect(error).toBeUndefined();expect((await snap(w)).fa.display).toBe(signed<0?-60:signed>0?100:0);continue;}
   expect(error.code).toBe('MILEAGE_RETENTION_CONFIRM');
   expect(error.message.includes('「増やす」')).toBe(mode==='musubo'&&rest==='musubo');
   expect(error.message.includes('「減らす」')).toBe(rest==='musubo');
   await unlinkMergedPersonFriend(w.db,actor,u,'fa',{...req,acknowledgeMileageRetention:true});
   expect((await snap(w)).fb).toMatchObject({display:signed<0?-59:signed>0?101:1,usable:signed<0?0:signed>0?101:1});expect((await snap(w)).fa.display).toBe(0);
   if(rest==='musubo'&&signed>0){
    const app=buildHttpApp(w);
    const response=await app.request('/api/mileage/adjustments',{method:'POST',headers:{'content-type':'application/json','Idempotency-Key':'11111111-2222-4333-8444-888888888888','X-Confirm-Irreversible':'mileage-adjustment'},body:JSON.stringify({accountId:'b',friendId:'fb',direction:'decrease',amount:1,reasonCategory:'customer_support',reason:'解除後調整'})},{DB:w.db} as Env['Bindings']);
    expect([200,201,202]).toContain(response.status);
   }

  }finally{w.raw.close();}}
 },120000);
 it('requires acknowledgement for signed unreturnable last balances',async()=>{for(const negative of [false,true]){const w=seed();try{
  if(negative)await seedAffiliateDebt(w);else await grant(w.db,'fa',150,'a');await linkFriendToUser(w.db,'fa','u');await setAccountSetting(w.db,'a','feature.mileage','false');
  const req={expectedRevision:revFor(w,'u'),reason:'別人と確認しました'};
  await expect(unlinkMergedPersonFriend(w.db,actor,'u','fa',req)).rejects.toMatchObject({code:'MILEAGE_RETENTION_CONFIRM'});
  await unlinkMergedPersonFriend(w.db,actor,'u','fa',{...req,acknowledgeMileageRetention:true});
 }finally{w.raw.close();}}});
 for(const change of ['feature','connector'])it(`rejects remaining account ${change} changes before write`,async()=>{
  const w=seed();try{
   await grant(w.db,'fa',100,'initial');await merge(w);await adj(w.db,'fa',-20,'sp');const u=uidFor(w,'fa')!;
   const batch=w.db.batch.bind(w.db);
   w.db.batch=async statements=>{
    if(change==='feature')w.raw.prepare("INSERT INTO account_settings(line_account_id,key,value) VALUES ('b','feature.mileage','false')").run();
    else w.raw.prepare("INSERT INTO ec_connectors(id,line_account_id,provider,shop_domain,status,created_at,updated_at) VALUES ('ec-b','b','ec_cube','example.invalid','connected','2026','2026')").run();
    return batch(statements);
   };
   await expect(unlinkMergedPersonFriend(w.db,actor,u,'fa',{expectedRevision:revFor(w,u),reason:'別人と確認しました',acknowledgeMileageRetention:true})).rejects.toMatchObject({status:409});
   expect(uidFor(w,'fa')).toBe(u);expect((await snap(w)).fb.display).toBe(80);
  }finally{w.raw.close();}
 });

 it('preserves totals and signed positions for the complete capability and order table',async()=>{
  let random=12345;
  for(const mode of ['musubo','ec','off'])for(const rest of ['none','musubo','ec','mixed'])for(const sign of [-1,0,1])for(const restore of [true,false])for(const reverse of [false,true]){
   const w=seed();try{
    random=(Math.imul(random,1664525)+1013904223)>>>0;const amount=1+random%100;
    if(sign<0)await seedAffiliateDebt(w);else if(sign>0)await grant(w.db,'fa',amount,'initial');
    await merge(w);const u=uidFor(w,'fa')!;
    if(rest==='mixed')await linkFriendToUser(w.db,'fc',u);
    if(!restore)await grant(w.db,'fa',1,'moved');
    for(const [a,m] of [['a',mode],['b',rest==='mixed'?'ec':rest]]){
     if(m==='off')await setAccountSetting(w.db,a,'feature.mileage','false');
     if(m==='ec')w.raw.prepare("INSERT INTO ec_connectors(id,line_account_id,provider,shop_domain,status,created_at,updated_at) VALUES (?,?,'ec_cube','example.invalid','connected','2026','2026')").run('ec-'+a,a);
    }
    const total=()=>w.raw.prepare('SELECT SUM(available) n FROM mileage_wallets').get();const beforeTotal=total();
    const order=rest==='none'||reverse?['fb','fa']:['fa','fb'];
    for(const f of order){
     if(f==='fb'&&rest!=='none'&&!reverse)continue;
     const before=await snap(w);let error:any;
     const req={expectedRevision:revFor(w,u),reason:'別人と確認しました'};
     try{await unlinkMergedPersonFriend(w.db,actor,u,f,req);}catch(e){error=e;}
     if(error){
      expect(['MILEAGE_RETENTION_CONFIRM','MILEAGE_LAST_LINK']).toContain(error.code);
      if(error.code==='MILEAGE_LAST_LINK')continue;
      await unlinkMergedPersonFriend(w.db,actor,u,f,{...req,acknowledgeMileageRetention:true});
      const after=await snap(w);
      for(const other of ['fa','fb','fc'].filter(x=>x!==f&&uidFor(w,x)===u))expect(after[other]).toMatchObject({display:before[other].display,usable:before[other].usable});
     }else{
      expect(w.raw.prepare('SELECT COUNT(*) n FROM mileage_ledger WHERE beneficiary_friend_id=? AND beneficiary_user_id=?').get(f,u)).toMatchObject({n:0});
      if(f==='fa'&&restore)expect((await snap(w)).fa.display).toBe(sign<0?-60:sign>0?amount:0);
     }
     expect(total()).toEqual(beforeTotal);
     for(const v of Object.values(await snap(w)))expect(v.display).toBe(v.usable-v.debt);
    }
   }finally{w.raw.close();}
  }
 },120000);

});
