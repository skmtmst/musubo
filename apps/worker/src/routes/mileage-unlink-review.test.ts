import { appendFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import * as dbx from '@line-crm/db';
import { cancelMileageAdjustmentRequest, createMileageAdjustmentApprovalRequest, getMileageSummaryForFriend, linkFriendToUser, postMileageAdjustment, postMileageEntry } from '@line-crm/db';
import { createTestD1, insertFriend } from '../test-utils/d1-sqlite.js';
import { decideIdentityCandidate, undoIdentityCandidate, upsertIdentityCandidate, getIdentityCandidate } from '../features/identity/identity-candidates.js';
import { unlinkMergedPersonFriend } from '../services/merged-people.js';
import { post__api_mileage_adjustment_approvals_id_approve_8 as approve } from './scoring-earning-ledger-handlers.js';
import type { Env } from '../worker-env.js';
const T = '00000000-0000-4000-8000-000000000001';
const out = (name: string, v: unknown) => {
  const result = v as Record<string,number[]>;
  if(name.startsWith('T1 release') || name.startsWith('T2 release')) expect([result.fa[0],result.fb[0]]).toEqual([150,70]);
  if(name==='S11') { const size = v as {z:{a:number;b:number};u:string}; expect(size.z.a+size.z.b).toBeLessThan(1_900_000); expect(size.u).toBe('ok'); }
  if(process.env.R3_LOG) appendFileSync(process.env.R3_LOG, name + ' ' + JSON.stringify(v) + '\n');
};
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
const wallets = (raw: W['raw']) => raw.prepare("SELECT program_id p, CASE WHEN beneficiary_key LIKE 'user:%' AND length(beneficiary_key)>9 THEN 'user:new' ELSE beneficiary_key END k, available a, pending w FROM mileage_wallets ORDER BY 1,2").all();
const side = (id: string) => ({ kind: 'friend' as const, id, label: id, detail: id, lineAccountId: id === 'fb' ? 'b' : 'a', lineAccountName: 'x', shopKey: null, attributes: [] });
const draft = (id: string, l = 'fa', r = 'fb') => ({ id, tenantId: T, kind: 'friend_duplicate' as const, confidenceScore: 90, detectorVersion: 'v1', left: side(l), right: side(r), evidence: [{ key: 'verified_email', label: '同じメール', strength: 'strong' as const, verified: true, valuePreview: null }], impact: [], detectedAt: '2026-08-30T10:00:00.000Z' });
const actor = { id: 'owner-a', name: 'A', tenantId: T };
const ver = (raw: W['raw'], id: string) => (raw.prepare('SELECT version v FROM identity_candidates WHERE id=?').get(id) as { v: number }).v;
const merge = async (w: W, id = 'c1', l = 'fa', r = 'fb') => { if (!w.raw.prepare('SELECT 1 FROM identity_candidates WHERE id=?').get(id)) await upsertIdentityCandidate(w.db, draft(id, l, r)); await decideIdentityCandidate(w.db, actor, id, { expectedVersion: ver(w.raw, id), decision: 'linked', reason: '本人確認済み' }); };
const undo = (w: W, id = 'c1') => undoIdentityCandidate(w.db, actor, id, { expectedVersion: ver(w.raw, id), reason: '別人でした' }).then(() => 'ok', (e) => `${e.code ?? ''} ${String(e.message).slice(0, 90)}`);
const release = (w: W, f: string) => { const u = w.raw.prepare('SELECT user_id u, (SELECT revision FROM users WHERE id=friends.user_id) r FROM friends WHERE id=?').get(f) as { u: string; r: number }; return unlinkMergedPersonFriend(w.db, actor, u.u, f, { expectedRevision: u.r, reason: '別人でした' }).then(() => 'ok', (e) => String(e)); };
const adj = (db: D1Database, f: string, amount: number, key: string) => postMileageAdjustment(db, { friendId: f, lineAccountId: f === 'fb' ? 'b' : 'a', amount, reason: 'x', reasonCategory: 'correction', idempotencyKey: key, executedByStaffId: 's', executedByStaffName: 's' });
const test = (name: string, f: (w: W) => Promise<void>) => it(name, async () => { const w = seed(); try { await f(w); } catch (e) { out(name + ' ERR', String((e as Error).stack).slice(0, 400)); throw e; } finally { w.raw.close(); } }, 120000);

test('S1 LIFFで本人に結ばれた人(150)と未連携(70)', async (w) => { await linkFriendToUser(w.db, 'fa', 'u'); await grant(w.db, 'fa', 150, 'a'); await grant(w.db, 'fb', 70, 'b');
  out('S1 before', { ...await state(w), w: wallets(w.raw) }); await merge(w); out('S1 merged', await state(w)); out('S1 undo', await undo(w)); out('S1 after', { ...await state(w), w: wallets(w.raw) }); });
test('取消後の再連携で残高を利用できる', async (w) => { await linkFriendToUser(w.db, 'fa', 'u'); await grant(w.db, 'fa', 150, 'a'); await grant(w.db, 'fb', 70, 'b'); await merge(w); await undo(w); out('S1r use', await adj(w.db, 'fa', -50, 'x').then(() => 'ok', (e) => String(e))); await linkFriendToUser(w.db, 'fa', 'u'); out('S1r relinked', await state(w)); });
test('S1n LIFF連携・マイル無し', async (w) => { await linkFriendToUser(w.db, 'fa', 'u'); await merge(w); out('S1n undo', await undo(w)); out('S1n after', await state(w)); });
test('S1p 先に付与してからLIFF連携', async (w) => { await grant(w.db, 'fa', 150, 'a'); await linkFriendToUser(w.db, 'fa', 'u'); await merge(w); out('S1p undo', await undo(w)); out('S1p after', await state(w)); });
test('S1L 旧版の行（台帳は友だちの印、山は本人）', async (w) => { await linkFriendToUser(w.db, 'fa', 'u'); await grant(w.db, 'fa', 150, 'a'); w.raw.prepare('UPDATE mileage_ledger SET beneficiary_user_id=NULL').run(); out('S1L before', await state(w)); await merge(w); out('S1L undo', await undo(w)); out('S1L after', await state(w)); });
for (const miles of [0, 1]) test('S2 1人だけ解除してから取り消す miles=' + miles, async (w) => { const n = 'S2m' + miles; if (miles) { await grant(w.db, 'fa', 150, 'a'); await grant(w.db, 'fb', 70, 'b'); } await merge(w);
  out(n + ' release fa', await release(w, 'fa')); const result = await undo(w); expect(result).toContain('IDENTITY_UNLINKED'); out(n + ' undo1', result); out(n + ' release fb', await release(w, 'fb')); out(n + ' undo2', await undo(w));
  const d = await getIdentityCandidate(w.db, T, 'c1'); out(n + ' cand', { status: d.status, canDecide: d.canDecide, canUndo: d.canUndo, ...await state(w) }); });
test('T1 画面の解除するだけで戻す', async (w) => { await grant(w.db, 'fa', 150, 'a'); await grant(w.db, 'fb', 70, 'b'); await merge(w); out('T1 merged', await state(w)); out('T1 release fa ' + await release(w, 'fa'), await state(w)); out('T1 release fb ' + await release(w, 'fb'), { ...await state(w), w: wallets(w.raw) });
  await upsertIdentityCandidate(w.db, draft('c9')); out('T1 again', await merge(w, 'c1').then(() => 'ok', (e) => String(e))); });
test('T2 LIFFで結ばれた人に名寄せ→画面で足した人だけ解除', async (w) => { await linkFriendToUser(w.db, 'fa', 'u'); await grant(w.db, 'fa', 150, 'a'); await grant(w.db, 'fb', 70, 'b'); await merge(w); out('T2 release fb ' + await release(w, 'fb'), await state(w)); });
test('S4 別の本人へ結び直し・マイル無し', async (w) => { await merge(w); await linkFriendToUser(w.db, 'fa', 'u2'); const result = await undo(w); expect(result).toContain('IDENTITY_RELINKED'); out('S4 undo', result); out('S4', await state(w)); });
for (const m of [0, 30]) test('S5 三人目を足した後 miles=' + m, async (w) => { await grant(w.db, 'fa', 150, 'a'); await grant(w.db, 'fb', 70, 'b'); if (m) await grant(w.db, 'fc', m, 'c'); await merge(w);
  const u = (w.raw.prepare("SELECT user_id u FROM friends WHERE id='fa'").get() as { u: string }).u; await linkFriendToUser(w.db, 'fc', u); out('S5m' + m + ' undo', await undo(w)); out('S5m' + m, await state(w)); });
for (const m of [0, 1]) test('S7 借りのある人の名寄せ直後の取り消し', async (w) => { const g = await grant(w.db, 'fa', 100, 'a'); await adj(w.db, 'fa', -60, 'use'); await postMileageEntry(w.db, { beneficiaryFriendId: 'fa', entryType: 'reversal', amount: -100, reason: '取消', source: 'test', idempotencyKey: 'rev', reversesEntryId: g.id, voidReversedGrantLot: true }); await grant(w.db, 'fb', 70, 'b');
  out('S7 before', await state(w)); await merge(w); out('S7 merged', await state(w)); out('S7 undo', await undo(w)); out('S7 after', await state(w)); });
test('S8 前の名寄せで本人がいて財布・複数プログラム', async (w) => { await grant(w.db, 'fa', 100, 'a'); await grant(w.db, 'fc', 40, 'c'); await grant(w.db, 'fa', 9, 'a2', { programId: 'p2' }); await linkFriendToUser(w.db, 'fc', 'u'); await linkFriendToUser(w.db, 'fa', 'u'); await grant(w.db, 'fa', 5, 'a3'); await grant(w.db, 'fa', 11, 'pend', { status: 'pending' }); await grant(w.db, 'fb', 70, 'b'); await grant(w.db, 'fb', 8, 'b2', { programId: 'p2' }); await grant(w.db, 'fb', 13, 'pb', { status: 'pending' });
  const dump = () => ({ l: w.raw.prepare("SELECT idempotency_key k, beneficiary_user_id IS NOT NULL u, status s, metadata m FROM mileage_ledger ORDER BY 1").all(), w: wallets(w.raw).filter((x) => (x as { a: number; w: number }).a || (x as { w: number }).w), lots: w.raw.prepare("SELECT ledger_entry_id i, substr(beneficiary_key,1,9) k, remaining_amount r, status FROM mileage_grant_lots ORDER BY 1").all() });
  const b = [await state(w), await state(w, 'p2'), dump()]; await merge(w); out('S8 merged', [await state(w), await state(w, 'p2')]); out('S8 undo', await undo(w)); const a = [await state(w), await state(w, 'p2'), dump()]; out('S8 same', { same: JSON.stringify(a) === JSON.stringify(b), before: b.slice(0, 2), after: a.slice(0, 2) }); if (JSON.stringify(a) !== JSON.stringify(b)) out('S8 diff', { b: b[2], a: a[2] }); });
test('S9 metadataの形', async (w) => { for (const [k, m] of [['null', null], ['obj', '{"x":1}'], ['arr', '[1]'], ['num', '5']]) { const g = await grant(w.db, 'fa', 10, 'm' + k); w.raw.prepare('UPDATE mileage_ledger SET metadata=? WHERE id=?').run(m, g.id); } await merge(w); out('S9 undo', await undo(w)); out('S9', { ...await state(w), m: w.raw.prepare('SELECT idempotency_key k, metadata m FROM mileage_ledger').all() });
  try { w.raw.prepare("UPDATE mileage_ledger SET metadata='x{'").run(); out('S9 broken', 'accepted'); } catch (e) { out('S9 broken', String(e)); } });
test('S10 名寄せ前の調整を名寄せ後に再送・取消後に再送', async (w) => { await grant(w.db, 'fa', 100, 'a'); await adj(w.db, 'fa', 50, 'k1'); await adj(w.db, 'fa', -20, 'k2'); await merge(w); const r: unknown[] = []; for (const [v, k] of [[50, 'k1'], [-20, 'k2']] as const) r.push((await adj(w.db, 'fa', v, k)).replayed); out('S10 replay', r); out('S10', await state(w)); out('S10 undo', await undo(w)); for (const [v, k] of [[50, 'k1'], [-20, 'k2']] as const) r.push((await adj(w.db, 'fa', v, k)).replayed); out('S10 end', [r, await state(w)]); });
test('S11 大きさ', async (w) => { const N = Number(process.env.R3_LOTS ?? 3000), M = 60000; w.raw.exec('BEGIN'); const s = w.raw.prepare("INSERT INTO mileage_ledger (id,program_id,beneficiary_friend_id,entry_type,status,amount,reason,source,idempotency_key,occurred_at,created_at) VALUES (?,?,?,'grant','available',1,'g','t',?,'2026-01-01','2026-01-01')"); for (let i = 0; i < N; i++) { const id = crypto.randomUUID(); s.run(id, 'default', 'fa', id); } for (let i = 0; i < M; i++) { const id = crypto.randomUUID(); s.run(id, 'default', 'fc', id); } w.raw.exec('COMMIT');
  let t = Date.now(); await merge(w); const m = Date.now() - t; const z = w.raw.prepare("SELECT length(CAST(before_json AS BLOB)) b, length(CAST(after_json AS BLOB)) a FROM identity_events WHERE before_json IS NOT NULL AND event_type='link'").get(); t = Date.now(); const u = await undo(w); out('S11', { N, M, mergeMs: m, undoMs: Date.now() - t, z, u, st: await state(w) }); });

const req = (db: D1Database, direction: 'increase' | 'decrease', amount: number, notify = true) => createMileageAdjustmentApprovalRequest(db, { lineAccountId: 'a', friendId: 'fa', direction, amount, reasonCategory: 'correction', reason: '補正', idempotencyKey: 'k', staffId: 'owner-a', staffName: 'A', notifyFriend: notify } as never);
for (const mode of ['increase', 'decrease', 'drain', 'old'] as const) for (const at of [0, 1, 2, 3, 4, 5, 6, 8, 10, 12, 14, 16]) test(`S12 承認の割り込み ${mode} ${at}`, async (w) => {
  await grant(w.db, 'fa', mode === 'drain' ? 500 : 900, 'g'); const dir = mode === 'increase' || mode === 'old' ? 'increase' : 'decrease'; const { request } = await req(w.db, dir, 500);
  if (mode === 'old') await postMileageAdjustment(w.db, { friendId: 'fa', lineAccountId: 'a', amount: 500, reason: '補正', reasonCategory: 'correction', sourceReferenceId: null, idempotencyKey: 'k', executedByStaffId: 'z', executedByStaffName: 'Z', expiresAt: null, notifyFriend: true });
  let pushes = 0; const f = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => { pushes++; return new Response('{}', { status: 200 }); });
  const call = async (db: D1Database, id: string) => { const app = new Hono<Env>(); app.use('*', async (c, n) => { c.set('staff', { id, name: id, role: 'owner', readOnly: false, tenantId: T, permissionKeys: [] } as never); await n(); }); app.post('/x/:id', approve); const r = await app.request(`/x/${request.id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ accountId: 'a' }) }, { DB: db } as Env['Bindings']); return `${r.status} ${(await r.text()).slice(0, 110)}`; };
  let n = 0, inner = 'none'; const hit = async () => { if (n++ === at) inner = await call(w.db, 'owner-c'); };
  const wrap = (s: D1PreparedStatement): D1PreparedStatement => new Proxy(s, { get(t, k) { const v = Reflect.get(t, k); if (k === 'bind') return (...a: unknown[]) => wrap(t.bind(...a)); if (k === 'first' || k === 'all' || k === 'run') return async (...a: unknown[]) => { await hit(); return (v as (...x: unknown[]) => unknown).apply(t, a); }; return typeof v === 'function' ? v.bind(t) : v; } });
  const real = new WeakMap<object, D1PreparedStatement>();
  const wrap2 = (s: D1PreparedStatement): D1PreparedStatement => { const p = new Proxy(s, { get(t, k) { const v = Reflect.get(t, k); if (k === 'bind') return (...a: unknown[]) => wrap2(t.bind(...a)); if (k === 'first' || k === 'all' || k === 'run') return async (...a: unknown[]) => { await hit(); return (v as (...x: unknown[]) => unknown).apply(t, a); }; return typeof v === 'function' ? v.bind(t) : v; } }); real.set(p, s); return p; }; void wrap;
  const raced = new Proxy(w.db, { get(t, k) { if (k === 'prepare') return (q: string) => wrap2(t.prepare(q)); if (k === 'batch') return async (s: D1PreparedStatement[]) => { await hit(); return t.batch(s.map((x) => real.get(x) ?? x)); }; const v = Reflect.get(t, k); return typeof v === 'function' ? v.bind(t) : v; } });
  const outer = await call(raced, 'owner-b'); f.mockRestore();
  if(inner.startsWith('200') && !outer.startsWith('200')) expect(outer).toContain('approval_request_not_pending');
  out(`S12 ${mode}@${at}`, { inner: inner.slice(0, 3), outer, bal: (await getMileageSummaryForFriend(w.db, 'fa')).available, use: one(w.raw, 'fa'), ev: w.raw.prepare("SELECT actor_staff_id a FROM mileage_adjustment_approval_events WHERE action='approved'").all().length, led: (w.raw.prepare("SELECT COUNT(*) n FROM mileage_ledger WHERE idempotency_key='k'").get() as { n: number }).n, note: w.raw.prepare('SELECT status FROM mileage_adjustment_notifications').all(), pushes }); });

test('S13 乱数：名寄せ・解除・取り消し・付与・減算・取消を混ぜる', async (w0) => { let ops = 0, undone = 0, blocked = 0; const bad: unknown[] = []; const t0 = Date.now();
  for (let sd = 1; sd <= 250 && Date.now() - t0 < 80000; sd++) { const w = seed(); if(sd%2) await linkFriendToUser(w.db,'fa','u'); let s = sd; const rnd = (n: number) => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return Math.floor(s / 2 ** 32 * n); }; const log: string[] = []; const gs: { id: string; amount: number; f: string }[] = [];
    try { for (let i = 0; i < 18; i++) { const k = rnd(8), f = ['fa', 'fb', 'fc'][rnd(3)]; const before = JSON.stringify(await state(w)); let r = 'ok';
      const total = () => (w.raw.prepare("SELECT COALESCE(SUM(amount),0) n FROM mileage_ledger WHERE status='available'").get() as { n: number }).n; const t = total();
      const lotsT = () => (w.raw.prepare("SELECT COALESCE(SUM(remaining_amount),0) n FROM mileage_grant_lots WHERE status='available'").get() as { n: number }).n; const l = lotsT();
      if (k <= 1) { const g = await grant(w.db, f, 10 * (1 + rnd(9)), `g${i}`); gs.push({ id: g.id, amount: g.amount, f }); log.push('g' + f); }
      else if (k === 2) { r = await adj(w.db, f, -10 * (1 + rnd(4)), `d${i}`).then(() => 'ok', (e) => String(e)); log.push('d' + f + r.slice(0, 9)); }
      else if (k === 3 && gs.length) { const g = gs.splice(rnd(gs.length), 1)[0]; const row = w.raw.prepare('SELECT beneficiary_user_id u FROM mileage_ledger WHERE id=?').get(g.id) as { u: string | null }; await postMileageEntry(w.db, { beneficiaryUserId: row.u, beneficiaryFriendId: g.f, entryType: 'reversal', amount: -g.amount, reason: 'r', source: 'test', idempotencyKey: 'rv' + g.id, reversesEntryId: g.id, voidReversedGrantLot: true }); log.push('rev' + g.f); }
      else if (k <= 5) { const c = rnd(2) ? ['c1', 'fa', 'fb'] : ['c2', 'fc', 'fb']; r = await merge(w, c[0], c[1], c[2]).then(() => 'ok', (e) => String(e.code ?? e)); log.push('merge' + c[0] + ':' + r); if (total() !== t || (lotsT() > l)) bad.push({ sd, i, why: 'merge total', log }); }
      else if(k===6 && (w.raw.prepare('SELECT user_id u FROM friends WHERE id=?').get(f) as {u:string|null}).u) { r=await release(w,f); log.push('unlink'+f+':'+r.slice(0,20)); if(total()!==t || lotsT()!==l) bad.push({sd,i,why:'unlink total',log:[...log]}); if(r!=='ok' && JSON.stringify(await state(w))!==before) bad.push({sd,i,why:'unlink blocked changed',log:[...log]}); }
      else { const c = rnd(2) ? 'c1' : 'c2'; if (!w.raw.prepare('SELECT 1 FROM identity_candidates WHERE id=?').get(c)) continue; r = await undo(w, c); if (r === 'ok') undone++; else blocked++; log.push('undo' + c + ':' + r.slice(0, 16)); if (total() !== t || lotsT() !== l) bad.push({ sd, i, why: 'undo total', log: [...log] }); if (r !== 'ok' && JSON.stringify(await state(w)) !== before) bad.push({ sd, i, why: 'blocked but changed', log: [...log] }); }
      ops++; for (const [n, v] of Object.entries(await state(w))) { const [d, u] = v as [number, number]; const debt = (w.raw.prepare(`SELECT COALESCE(SUM(COALESCE(json_extract(r.metadata,'$.lotShortfall'),0)-COALESCE(json_extract(r.metadata,'$.lotShortfallReturned'),0)),0) n FROM mileage_ledger r JOIN mileage_grant_lots l ON l.ledger_entry_id=r.reverses_entry_id WHERE l.beneficiary_key=(SELECT CASE WHEN user_id IS NULL THEN 'friend:'||id ELSE 'user:'||user_id END FROM friends WHERE id=?)`).get(n) as { n: number }).n; if (d !== u - debt) { bad.push({ sd, i, why: 'display!=usable', n, d, u, debt, log: [...log] }); i = 99; break; } } } }
    catch (e) { bad.push({ sd, err: String(e), log }); } finally { w.raw.close(); } }
  expect(bad).toEqual([]); out('S13', { ops, undone, blocked, bad: bad.length, sample: bad.slice(0, 4) }); void w0; void dbx; void cancelMileageAdjustmentRequest; });

it.each([false,true])('順番に解除して確定待ちも本人へ戻す（元から本人あり=%s）',async(existing)=>{
  const w=seed(); try {
    if(existing) await linkFriendToUser(w.db,'fa','u');
    await grant(w.db,'fa',150,'a'); await grant(w.db,'fb',70,'b');
    await grant(w.db,'fb',13,'pb',{status:'pending'});
    await grant(w.db,'fa',9,'p2a',{programId:'p2'});
    await merge(w);
    expect(await release(w,'fa')).toBe('ok');
    expect(await release(w,'fb')).toBe('ok');
    expect((await getMileageSummaryForFriend(w.db,'fa')).available).toBe(150);
    expect((await getMileageSummaryForFriend(w.db,'fb')).available).toBe(70);
    expect((await getMileageSummaryForFriend(w.db,'fb')).pending).toBe(13);
    expect((await getMileageSummaryForFriend(w.db,'fa','p2')).available).toBe(9);
  }finally{w.raw.close();}
});
it('相手だけ動いても外す友だちの分は戻す',async()=>{
  const w=seed(); try {
    await grant(w.db,'fa',150,'a'); await grant(w.db,'fb',70,'b'); await merge(w);
    await grant(w.db,'fa',10,'later');
    expect(await release(w,'fb')).toBe('ok');
    expect((await getMileageSummaryForFriend(w.db,'fb')).available).toBe(70);
    expect((await getMileageSummaryForFriend(w.db,'fa')).available).toBe(160);
    expect(await release(w,'fa')).toContain('先にマイル明細');
  }finally{w.raw.close();}
});
it('動いた分は承知なしで止め、承知した解除でも最後の人は止める',async()=>{
  const w=seed(); try {
    await grant(w.db,'fa',150,'a'); await grant(w.db,'fb',70,'b'); await merge(w);
    await adj(w.db,'fb',10,'later');
    expect(await release(w,'fb')).toContain('名寄せの後にマイルが動いた');
    const person = w.raw.prepare('SELECT user_id u FROM friends WHERE id=\'fb\'').get() as {u:string};
    const revision = ()=>(w.raw.prepare('SELECT revision r FROM users WHERE id=?').get(person.u) as {r:number}).r;
    await unlinkMergedPersonFriend(w.db,actor,person.u,'fb',{expectedRevision:revision(),reason:'別人でした',acknowledgeMileageRetention:true});
    expect((await getMileageSummaryForFriend(w.db,'fa')).available).toBe(230);
    expect(await release(w,'fa')).toContain('先にマイル明細');
  }finally{w.raw.close();}
});
it('0の2人にはマイル移動の履歴を増やさない',async()=>{
  const w=seed();try {await merge(w);expect(w.raw.prepare("SELECT COUNT(*) n FROM identity_events WHERE summary='名寄せのマイル移動を記録しました'").get()).toEqual({n:0});}finally{w.raw.close();}
});
it('読み取りの後にマイルが動いたら解除も復元も書かない',async()=>{
  const w=seed();try {
    await grant(w.db,'fa',150,'a');await grant(w.db,'fb',70,'b');await merge(w);
    const batch=w.db.batch.bind(w.db);let raced=false;
    w.db.batch=async(s)=>{if(!raced){raced=true;await grant(w.db,'fa',10,'race');}return batch(s);};
    expect(await release(w,'fb')).not.toBe('ok');
    expect((await getMileageSummaryForFriend(w.db,'fb')).available).toBe(230);
    expect(w.raw.prepare("SELECT COUNT(*) n FROM identity_events WHERE event_type='unlink'").get()).toEqual({n:0});
  }finally{w.raw.close();}
});
it('大きすぎる記録は名寄せの前に理由付きで止める',async()=>{
 const w=seed();try{
   const g=await grant(w.db,'fa',1,'a');
   w.raw.prepare('UPDATE mileage_ledger SET metadata=? WHERE id=?').run(JSON.stringify({lotShortfall:0,padding:'x'.repeat(900000)}),g.id);
   await expect(merge(w)).rejects.toMatchObject({code:'MILEAGE_RECORD_TOO_LARGE'});
   expect(w.raw.prepare('SELECT COUNT(*) n FROM friend_identity_links').get()).toEqual({n:0});
   expect((await getMileageSummaryForFriend(w.db,'fa')).available).toBe(1);
 }finally{w.raw.close();}
});
it('以前の形式の記録でも未利用なら取り消せる',async()=>{
 const w=seed();try{
   await grant(w.db,'fa',150,'a');await merge(w);
   const e=w.raw.prepare("SELECT id,before_json b,after_json a FROM identity_events WHERE before_json IS NOT NULL AND event_type='link'").get() as {id:string;b:string;a:string};
   const legacy=(json:string)=>{const s=JSON.parse(json);s.lots=s.lots.map((l:[string,number,number,string,string|null])=>({id:l[0],key:s.keys[l[1]],remaining:l[2],status:l[3],expires:l[4]}));delete s.keys;delete s.balances;return JSON.stringify(s);};
   w.raw.prepare('UPDATE identity_events SET before_json=?,after_json=? WHERE id=?').run(legacy(e.b),legacy(e.a),e.id);
   expect(await undo(w)).toBe('ok');
   expect((await getMileageSummaryForFriend(w.db,'fa')).available).toBe(150);
 }finally{w.raw.close();}
});
it('3人を違う順番で解除しても全員の元の量が戻る',async()=>{
 const w=seed();try{
   await grant(w.db,'fa',150,'a');await grant(w.db,'fb',70,'b');
   await merge(w);
   const person=w.raw.prepare("SELECT user_id u FROM friends WHERE id='fa'").get() as {u:string};
   await linkFriendToUser(w.db,'fc',person.u);
   for(const f of ['fa','fc','fb']) expect(await release(w,f)).toBe('ok');
   expect((await getMileageSummaryForFriend(w.db,'fa')).available).toBe(150);
   expect((await getMileageSummaryForFriend(w.db,'fb')).available).toBe(70);
   expect((await getMileageSummaryForFriend(w.db,'fc')).available).toBe(0);
 }finally{w.raw.close();}
});
it('最後の1人は使えるマイルを0に調整した後なら解除できる',async()=>{
 const w=seed();try{
   await grant(w.db,'fa',150,'a');await grant(w.db,'fb',70,'b');await merge(w);
   expect(await release(w,'fb')).toBe('ok');await adj(w.db,'fa',-150,'zero');
   expect(await release(w,'fa')).toBe('ok');
   expect((await getMileageSummaryForFriend(w.db,'fa')).available).toBe(0);
 }finally{w.raw.close();}
});
it('使い切った人は0のまま解除し、相手の残高を動かさない',async()=>{
 const w=seed();try{
   await grant(w.db,'fa',100,'a');await adj(w.db,'fa',-100,'spent');await grant(w.db,'fb',70,'b');await merge(w);
   expect(await release(w,'fa')).toBe('ok');expect(await release(w,'fb')).toBe('ok');
   expect((await getMileageSummaryForFriend(w.db,'fa')).available).toBe(0);
   expect((await getMileageSummaryForFriend(w.db,'fb')).available).toBe(70);
 }finally{w.raw.close();}
});
it('借りの埋め合わせがあった分は無断で戻さない',async()=>{
 const w=seed();try{
   const g=await grant(w.db,'fa',100,'a');await adj(w.db,'fa',-60,'spent');
   await postMileageEntry(w.db,{beneficiaryFriendId:'fa',entryType:'reversal',amount:-100,reason:'取消',source:'test',idempotencyKey:'rev',reversesEntryId:g.id,voidReversedGrantLot:true});
   await grant(w.db,'fb',70,'b');await merge(w);
   const before=JSON.stringify(await state(w));
   expect(await release(w,'fb')).toContain('名寄せの後にマイルが動いた');
   expect(JSON.stringify(await state(w))).toBe(before);
 }finally{w.raw.close();}
});
it('記録のない結び付きでも最後の確定待ちを見えなくしない',async()=>{
 const w=seed();try{
   await linkFriendToUser(w.db,'fa','u');await grant(w.db,'fa',13,'pending',{status:'pending'});
   expect(await release(w,'fa')).toContain('確定待ちのマイルは「減らす」で調整できません');
   expect(w.raw.prepare("SELECT user_id FROM friends WHERE id='fa'").get()).toEqual({user_id:'u'});
 }finally{w.raw.close();}
});
it('最後に失効分だけなら減らせない操作を案内せず解除できる',async()=>{
 const w=seed();try{
   await linkFriendToUser(w.db,'fa','u');await grant(w.db,'fa',80,'expired',{metadata:{expiresAt:'2020-01-01'}});
   expect((await getMileageSummaryForFriend(w.db,'fa')).available).toBe(0);
   expect(await release(w,'fa')).toBe('ok');
 }finally{w.raw.close();}
});
it('取消の読み取り後に1人が解除された時もマイルとは別の理由で止める',async()=>{
 const w=seed();try{
   await grant(w.db,'fa',150,'a');await grant(w.db,'fb',70,'b');await merge(w);
   const batch=w.db.batch.bind(w.db);let raced=false;
   w.db.batch=async(s)=>{if(!raced){raced=true;expect(await release(w,'fa')).toBe('ok');}return batch(s);};
   expect(await undo(w)).toContain('IDENTITY_UNLINKED');
   expect((await getMileageSummaryForFriend(w.db,'fa')).available).toBe(150);
   expect((await getMileageSummaryForFriend(w.db,'fb')).available).toBe(70);
 }finally{w.raw.close();}
});
it('プログラム同士の借りと残高を相殺せず、調整できない分の案内を出す',async()=>{
 const w=seed();try{
   await linkFriendToUser(w.db,'fa','u');const g=await grant(w.db,'fa',100,'a');await adj(w.db,'fa',-60,'spent');
   await postMileageEntry(w.db,{beneficiaryFriendId:'fa',entryType:'reversal',amount:-100,reason:'取消',source:'test',idempotencyKey:'rev',reversesEntryId:g.id,voidReversedGrantLot:true});
   await grant(w.db,'fa',60,'p2',{programId:'p2'});
   expect(await release(w,'fa')).toContain('マイル明細では調整できない別のプログラム');
   expect((await getMileageSummaryForFriend(w.db,'fa','p2')).available).toBe(60);
 }finally{w.raw.close();}
});
it('3人にマイルがある時も元から本人に結ばれた人の分を守る',async()=>{
 const w=seed();try{
   await linkFriendToUser(w.db,'fa','u');await linkFriendToUser(w.db,'fc','u');
   await grant(w.db,'fa',150,'a');await grant(w.db,'fb',70,'b');await grant(w.db,'fc',30,'c');await merge(w);
   expect(await release(w,'fa')).toBe('ok');expect(await release(w,'fb')).toBe('ok');
   expect((await getMileageSummaryForFriend(w.db,'fa')).available).toBe(150);
   expect((await getMileageSummaryForFriend(w.db,'fb')).available).toBe(70);
   expect((await getMileageSummaryForFriend(w.db,'fc')).available).toBe(30);
   expect(await release(w,'fc')).toContain('先にマイル明細');
   await adj(w.db,'fc',-30,'zero');expect(await release(w,'fc')).toBe('ok');await adj(w.db,'fc',30,'return');
   expect((await getMileageSummaryForFriend(w.db,'fc')).available).toBe(30);
 }finally{w.raw.close();}
});
