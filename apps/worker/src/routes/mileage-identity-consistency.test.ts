import { appendFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { Hono } from 'hono';
import { cancelMileageAdjustmentRequest, createMileageAdjustmentApprovalRequest, getMileageSummaryForFriend, postMileageAdjustment, postMileageEntry } from '@line-crm/db';
import { createTestD1, insertFriend } from '../test-utils/d1-sqlite.js';
import { decideIdentityCandidate, undoIdentityCandidate, upsertIdentityCandidate } from '../features/identity/identity-candidates.js';
import { post__api_mileage_adjustment_approvals_id_approve_8 as approve, post__api_mileage_adjustment_approvals_id_reject_9 as reject } from './scoring-earning-ledger-handlers.js';
import { friendMigrations } from './friend-migrations.js';
import type { Env } from '../worker-env.js';
const T = '00000000-0000-4000-8000-000000000001';
const out = (name: string, v: unknown) => {
  const x = v as any;
  if(name === 'W1 undone') expect([x.fa,x.fb]).toEqual([150,70]);
  if(name === 'W2 rolledback') expect([x.fa,x.fb]).toEqual([-50,-50]);
  if(name === 'W3 approve1') expect(x.status).toBe(200);
  if(name === 'W3 approve2') expect(x.status).toBe(409);
  if(/^W4 (increase|decrease)$/.test(name)) { expect(x.r.status).toBe(409); expect(x.r.body).toContain('approval_request_not_pending'); expect(x.batches).toBeLessThanOrEqual(2); }
  if(/^W5 (increase|decrease)$/.test(name)) { expect([x.first,x.second]).toEqual([200,409]); expect(x.events.filter((e:any)=>e.action==='approved')).toHaveLength(1); }
  appendFileSync(process.env.R2_LOG ?? (process.env.HOME + '/lh-work/design/v8/review/money-c-1230/fix2-reproduction.log'), 'R2 ' + name + ' ' + JSON.stringify(v) + '\n'); };
const seed = () => { const t = createTestD1();
  const originalPrepare=t.db.prepare.bind(t.db);
  t.db.prepare=(sql:string)=>{const stmt=originalPrepare(sql);const bind=stmt.bind.bind(stmt);stmt.bind=(...args:unknown[])=>{expect(args.length).toBeLessThanOrEqual(100);return bind(...args);};return stmt;};
  for (const a of ['a', 'b']) t.raw.prepare("INSERT INTO line_accounts (id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES (?,?,?,'t','s',?)").run(a, 'ch' + a, a, T);
  insertFriend(t.raw, 'fa', { line_account_id: 'a' }); insertFriend(t.raw, 'fb', { line_account_id: 'b' }); return t; };
const grant = (db: D1Database, f: string, amount: number, key: string) => postMileageEntry(db, { beneficiaryFriendId: f, entryType: 'grant', amount, reason: '付与', source: 'test', idempotencyKey: key });
const bal = async (db: D1Database) => ({ fa: (await getMileageSummaryForFriend(db, 'fa')).available, fb: (await getMileageSummaryForFriend(db, 'fb')).available });
const appOf = (id = 'owner-b') => { const app = new Hono<Env>();
  app.use('*', async (c, n) => { c.set('staff', { id, name: id, role: 'owner', readOnly: false, tenantId: T, permissionKeys: [] } as never); await n(); });
  app.post('/api/mileage/adjustment-approvals/:id/approve', approve); app.post('/api/mileage/adjustment-approvals/:id/reject', reject); app.route('/', friendMigrations); return app; };
const call = async (db: D1Database, path: string, body: unknown = { accountId: 'a' }, id?: string) => { const r = await appOf(id).request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, { DB: db } as Env['Bindings']); return { status: r.status, body: await r.text() }; };
const side = (id: string, acc: string) => ({ kind: 'friend' as const, id, label: id, detail: acc, lineAccountId: acc, lineAccountName: acc, shopKey: null, attributes: [] });
const draft = (id: string) => ({ id, tenantId: T, kind: 'friend_duplicate' as const, confidenceScore: 90, detectorVersion: 'v1', left: side('fa', 'a'), right: side('fb', 'b'), evidence: [{ key: 'verified_email', label: '同じメール', strength: 'strong' as const, verified: true, valuePreview: null }], impact: [], detectedAt: '2026-08-30T10:00:00.000Z' });
const actor = { id: 'owner-a', name: 'A', tenantId: T };
const run = async (name: string, f: () => Promise<void>) => { try { await f(); } catch (e) { out(name + ' ERR', { m: String(e), code: (e as { code?: string }).code }); throw e; } };
const req = (db: D1Database, direction: 'increase' | 'decrease', amount: number, key: string) => createMileageAdjustmentApprovalRequest(db, { lineAccountId: 'a', friendId: 'fa', direction, amount, reasonCategory: 'correction', reason: '補正', idempotencyKey: key, staffId: 'owner-a', staffName: 'A' });

it('W1 名寄せ→取り消し→もう一度名寄せ', async () => { const { db, raw } = seed(); await run('W1', async () => {
  await grant(db, 'fa', 150, 'g1'); await grant(db, 'fb', 70, 'g2'); out('W1 before', await bal(db));
  await upsertIdentityCandidate(db, draft('c1'));
  await decideIdentityCandidate(db, actor, 'c1', { expectedVersion: 1, decision: 'linked', reason: '本人確認済み' }); out('W1 merged', await bal(db));
  await undoIdentityCandidate(db, actor, 'c1', { expectedVersion: 2, reason: '別人でした' });
  out('W1 undone', { ...await bal(db), wallets: raw.prepare('SELECT beneficiary_key k, available a FROM mileage_wallets').all(), lots: raw.prepare('SELECT beneficiary_key k, remaining_amount r FROM mileage_grant_lots').all(), linkedFriends: raw.prepare('SELECT count(*) n FROM friends WHERE user_id IS NOT NULL').get() });
  await upsertIdentityCandidate(db, draft('c2'));
  await decideIdentityCandidate(db, actor, 'c1', { expectedVersion: 3, decision: 'linked', reason: '本人確認済み' }); out('W1 remerged', await bal(db));
}); raw.close(); });

it('W2 LINEアカウントの移行→取消→切り戻し', async () => { const { db, raw } = seed(); await run('W2', async () => {
  const g = await grant(db, 'fa', 100, 'g1');
  const uid = (id: string) => (raw.prepare('SELECT line_platform_user_id u FROM friends WHERE id=?').get(id) as { u: string }).u;
  raw.prepare("INSERT INTO uid_migration_runs (id,from_account_id,to_account_id,purpose,source_kind,status,total_count,auto_count,created_by,created_at) VALUES ('m','a','b','p','csv','ready',1,1,'owner-a','2026-12-01')").run();
  raw.prepare("INSERT INTO uid_migration_items (id,run_id,old_uid,new_uid,old_friend_id,new_friend_id,evidence_type,evidence_json,classification,decision,created_at,updated_at) VALUES ('i','m',?,?,'fa','fb','manual','{}','auto','link','2026-12-01','2026-12-01')").run(uid('fa'), uid('fb'));
  const x = await call(db, '/api/friends/migrations/m/execute', {}); expect(x.status).toBe(200); out('W2 execute', { s: x.status, b: x.body.slice(0, 200) });
  out('W2 migrated', { ...await bal(db), lots: raw.prepare('SELECT beneficiary_key k, remaining_amount r FROM mileage_grant_lots').all(), users: raw.prepare("SELECT id,user_id FROM friends").all() });
  await postMileageAdjustment(db, { friendId: 'fb', lineAccountId: 'b', amount: -50, reason: 'x', reasonCategory: 'correction', idempotencyKey: 'use', executedByStaffId: 's', executedByStaffName: 's' }).then(() => out('W2 use50', 'ok'), (e) => out('W2 use50', String(e)));
  await postMileageEntry(db, { beneficiaryUserId: g.beneficiary_user_id, beneficiaryFriendId: 'fa', entryType: 'reversal', amount: -100, reason: '取消', source: 'test', idempotencyKey: 'rev', reversesEntryId: g.id, voidReversedGrantLot: true });
  out('W2 cancelled', await bal(db));
  const y = await call(db, '/api/friends/migrations/m/rollback', {}); expect(y.status).toBe(409); out('W2 rollback', { s: y.status, b: y.body.slice(0, 200) });
  out('W2 rolledback', { ...await bal(db), ledger: raw.prepare('SELECT entry_type t, amount a, beneficiary_user_id u FROM mileage_ledger').all(), wallets: raw.prepare('SELECT beneficiary_key k, available a FROM mileage_wallets').all() });
}); raw.close(); });

it('W3 台帳だけ書けて依頼票がpendingのまま', async () => { const { db, raw } = seed(); await run('W3', async () => {
  const { request } = await req(db, 'increase', 500, 'k');
  await postMileageAdjustment(db, { friendId: 'fa', lineAccountId: 'a', amount: 500, reason: '補正', reasonCategory: 'correction', sourceReferenceId: null, idempotencyKey: 'k', executedByStaffId: 'owner-b', executedByStaffName: 'B', expiresAt: null, notifyFriend: false });
  for (const n of [1, 2]) out('W3 approve' + n, await call(db, `/api/mileage/adjustment-approvals/${request.id}/approve`));
  out('W3 state', { ...await bal(db), st: raw.prepare('SELECT status,ledger_entry_id FROM mileage_adjustment_approval_requests').all() });
  const r = await call(db, `/api/mileage/adjustment-approvals/${request.id}/reject`); out('W3 reject', { s: r.status, ...await bal(db), st: raw.prepare('SELECT status FROM mileage_adjustment_approval_requests').get() });
}); raw.close(); });

for (const dir of ['increase', 'decrease'] as const) it('W4 取り下げが先 ' + dir, async () => { const { db, raw } = seed(); await run('W4', async () => {
  await grant(db, 'fa', 900, 'g'); const { request } = await req(db, dir, 500, 'k'); let n = 0;
  const raced = new Proxy(db, { get(t, k) { if (k === 'batch') return async (s: D1PreparedStatement[]) => { if (n++ === 0) await cancelMileageAdjustmentRequest(db, { requestId: request.id, lineAccountId: 'a', staffId: 'owner-a' }); return t.batch(s); }; const v = Reflect.get(t, k); return typeof v === 'function' ? v.bind(t) : v; } });
  out('W4 ' + dir, { r: await call(raced, `/api/mileage/adjustment-approvals/${request.id}/approve`), batches: n, ...await bal(db) });
  out('W4 again', await call(db, `/api/mileage/adjustment-approvals/${request.id}/approve`));
}); raw.close(); });

for (const dir of ['increase', 'decrease'] as const) it('W5 2人が同時に承認 ' + dir, async () => { const { db, raw } = seed(); await run('W5', async () => {
  await grant(db, 'fa', 900, 'g'); const { request } = await req(db, dir, 500, 'k'); let n = 0; let inner: unknown;
  const path = `/api/mileage/adjustment-approvals/${request.id}/approve`;
  const raced = new Proxy(db, { get(t, k) { if (k === 'batch') return async (s: D1PreparedStatement[]) => { if (n++ === 0) inner = (await call(db, path, undefined, 'owner-c')).status; return t.batch(s); }; const v = Reflect.get(t, k); return typeof v === 'function' ? v.bind(t) : v; } });
  const outer = await call(raced, path);
  out('W5 ' + dir, { first: inner, second: outer.status, ...await bal(db), events: raw.prepare('SELECT actor_staff_id a, action FROM mileage_adjustment_approval_events').all(), by: raw.prepare('SELECT decided_by_staff_id d FROM mileage_adjustment_approval_requests').get() });
}); raw.close(); });

it('W6 三人目・両方に財布・期限切れ・借り', async () => { const { db, raw } = seed(); await run('W6', async () => {
  insertFriend(raw, 'fc', { line_account_id: 'a' });
  raw.prepare("INSERT INTO users (id,display_name,tenant_id) VALUES ('u','本人',?)").run(T); raw.prepare("UPDATE friends SET user_id='u' WHERE id IN ('fa','fc')").run();
  await grant(db, 'fa', 100, 'g1'); await grant(db, 'fc', 30, 'g3'); await grant(db, 'fb', 70, 'g2');
  await postMileageEntry(db, { beneficiaryFriendId: 'fb', entryType: 'grant', amount: 80, reason: '付与', source: 'test', idempotencyKey: 'ge', metadata: { expiresAt: '2020-01-01' } });
  await upsertIdentityCandidate(db, draft('c1')); await decideIdentityCandidate(db, actor, 'c1', { expectedVersion: 1, decision: 'linked', reason: '本人確認済み' });
  out('W6', { ...await bal(db), fc: (await getMileageSummaryForFriend(db, 'fc')).available, wallets: raw.prepare('SELECT beneficiary_key k, available a FROM mileage_wallets').all(), lots: raw.prepare('SELECT beneficiary_key k, remaining_amount r FROM mileage_grant_lots').all() });
  await postMileageAdjustment(db, { friendId: 'fc', lineAccountId: 'a', amount: -200, reason: 'x', reasonCategory: 'correction', idempotencyKey: 'use', executedByStaffId: 's', executedByStaffName: 's' }); out('W6 used200', await bal(db));
}); raw.close(); });
it('W7 名寄せの判定が競合で負けた', async () => { const { db, raw } = seed(); await run('W7', async () => {
  await grant(db, 'fa', 150, 'g1'); await grant(db, 'fb', 70, 'g2'); await upsertIdentityCandidate(db, draft('c1')); let n = 0;
  const raced = new Proxy(db, { get(t, k) { if (k === 'batch') return async (s: D1PreparedStatement[]) => { if (n++ === 0) await decideIdentityCandidate(db, actor, 'c1', { expectedVersion: 1, decision: 'different', reason: '別人でした' }); return t.batch(s); }; const v = Reflect.get(t, k); return typeof v === 'function' ? v.bind(t) : v; } });
  await decideIdentityCandidate(raced, actor, 'c1', { expectedVersion: 1, decision: 'linked', reason: '本人確認済み' }).catch((e) => out('W7 lost', e.code));
  out('W7', { ...await bal(db), wallets: raw.prepare('SELECT beneficiary_key k, available a FROM mileage_wallets').all(), lots: raw.prepare('SELECT beneficiary_key k FROM mileage_grant_lots').all() });
}); raw.close(); });

it('名寄せ後に動いたマイルの取消は変更なし409', async () => {
 const {db,raw}=seed();
 try {
  await grant(db,'fa',150,'a'); await grant(db,'fb',70,'b'); await upsertIdentityCandidate(db,draft('c'));
  await decideIdentityCandidate(db,actor,'c',{expectedVersion:1,decision:'linked',reason:'本人確認済み'});
  await grant(db,'fa',10,'later');
  await expect(undoIdentityCandidate(db,actor,'c',{expectedVersion:2,reason:'別人でした'})).rejects.toMatchObject({code:'MILEAGE_CHANGED'});
  expect(await bal(db)).toEqual({fa:230,fb:230});
  expect(raw.prepare("SELECT COUNT(*) n FROM friend_identity_links WHERE unlinked_at IS NULL").get()).toEqual({n:2});
 } finally {raw.close();}
});
it('読む間と書く間にマイルが動けば取消全文を止める', async () => {
 const {db,raw}=seed();
 try {
  await grant(db,'fa',150,'a');await upsertIdentityCandidate(db,draft('c'));
  await decideIdentityCandidate(db,actor,'c',{expectedVersion:1,decision:'linked',reason:'本人確認済み'});
  let once=false;
  const raced=new Proxy(db,{get(t,k){if(k==='batch') return async(s:D1PreparedStatement[])=>{if(!once){once=true;await grant(db,'fa',10,'later');}return t.batch(s);};const v=Reflect.get(t,k);return typeof v==='function'?v.bind(t):v;}});
  await expect(undoIdentityCandidate(raced,actor,'c',{expectedVersion:2,reason:'別人でした'})).rejects.toMatchObject({status:409});
  expect(await bal(db)).toEqual({fa:160,fb:160});
  expect(raw.prepare("SELECT COUNT(*) n FROM identity_candidate_decisions WHERE to_status='invalidated'").get()).toEqual({n:0});
 } finally {raw.close();}
});
it('乱数の名寄せと取り消しで総量と使える山を保つ',async()=>{
 let state=42;const rnd=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state%500+1;};
 for(let i=0;i<25;i++){
  const {db,raw}=seed();try{
   const a=rnd(),b=rnd();await grant(db,'fa',a,'a');await grant(db,'fb',b,'b');
   await upsertIdentityCandidate(db,draft('c'));await decideIdentityCandidate(db,actor,'c',{expectedVersion:1,decision:'linked',reason:'本人確認済み'});
   expect(await bal(db)).toEqual({fa:a+b,fb:a+b});
   await undoIdentityCandidate(db,actor,'c',{expectedVersion:2,reason:'別人でした'});
   expect(await bal(db)).toEqual({fa:a,fb:b});
   expect(raw.prepare("SELECT SUM(remaining_amount) n FROM mileage_grant_lots WHERE status='available'").get()).toEqual({n:a+b});
  }finally{raw.close();}
 }
},30000);

it('100個を超す山も値の上限を超えず戻す',async()=>{
 const {db,raw}=seed();try{
  for(let i=0;i<105;i++) await grant(db,'fa',1,'g'+i);
  await upsertIdentityCandidate(db,draft('c'));await decideIdentityCandidate(db,actor,'c',{expectedVersion:1,decision:'linked',reason:'本人確認済み'});
  await undoIdentityCandidate(db,actor,'c',{expectedVersion:2,reason:'別人でした'});
  expect(await bal(db)).toEqual({fa:105,fb:0});
 }finally{raw.close();}
},30000);
it('記録なしの旧名寄せで本人の山がある場合は止める',async()=>{
 const {db,raw}=seed();try{
  await grant(db,'fa',150,'a');await upsertIdentityCandidate(db,draft('c'));
  await decideIdentityCandidate(db,actor,'c',{expectedVersion:1,decision:'linked',reason:'本人確認済み'});
  raw.prepare("UPDATE identity_events SET before_json=NULL WHERE event_type='link'").run();
  await expect(undoIdentityCandidate(db,actor,'c',{expectedVersion:2,reason:'別人でした'})).rejects.toMatchObject({code:'MILEAGE_CHANGED'});
 }finally{raw.close();}
});

it('記録なしの旧名寄せで本人に山がなければ取り消せる',async()=>{
 const {db,raw}=seed();try{
  await upsertIdentityCandidate(db,draft('c'));
  await decideIdentityCandidate(db,actor,'c',{expectedVersion:1,decision:'linked',reason:'本人確認済み'});
  raw.prepare("UPDATE identity_events SET before_json=NULL WHERE event_type='link'").run();
  await undoIdentityCandidate(db,actor,'c',{expectedVersion:2,reason:'別人でした'});
  expect(await bal(db)).toEqual({fa:0,fb:0});
 }finally{raw.close();}
});
it('旧名寄せで本人だけ結ばれた友だちの山と台帳も元へ戻す',async()=>{
 const {db,raw}=seed();try{
  await grant(db,'fa',150,'a');await grant(db,'fb',70,'b');
  raw.prepare("INSERT INTO users(id,display_name,tenant_id) VALUES('u','本人',?)").run(T);
  raw.prepare("UPDATE friends SET user_id='u' WHERE id='fa'").run();
  await upsertIdentityCandidate(db,draft('c'));
  await decideIdentityCandidate(db,actor,'c',{expectedVersion:1,decision:'linked',reason:'本人確認済み'});
  await undoIdentityCandidate(db,actor,'c',{expectedVersion:2,reason:'別人でした'});
  expect(await bal(db)).toEqual({fa:150,fb:70});
 }finally{raw.close();}
});
