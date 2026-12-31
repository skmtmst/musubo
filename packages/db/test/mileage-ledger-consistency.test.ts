import { afterEach, beforeEach, expect, it } from 'vitest';
import { createLotWorld, EXPIRED, type LotWorld } from './mileage-lot-fixture.js';
let w: LotWorld;
beforeEach(() => { w = createLotWorld(); });
afterEach(() => w.sqlite.close());
const expire = (id: string) => w.sqlite.prepare('UPDATE mileage_grant_lots SET expires_at=? WHERE ledger_entry_id=?').run(EXPIRED, id);
const EXPECTED: Record<string, object> = {
  A0: { display: 0 },
  A1: { display: -100, usable: 0, uncovered: 100 },
  'A2 after refund': { display: -40, usable: 0, uncovered: 40, lot: { remaining: 40, status: 'available' } },
  'A3 after grant150': { display: 110, usable: 110 },
  Actl: { display: 0, lot: { remaining: 100, status: 'available' } },
  B: { linked: 0, unlinkedFriend: 0, usable: 0, user3: 0, rows: [{ entry_type: 'grant', amount: 100, u: null }, { entry_type: 'reversal', amount: -100, u: null }] },
  D: { before: 140, after: 40, again: 'insufficient_miles', l1: { remaining: 100, status: 'available' } },
};
/** 手順の途中の残高・使える量・借りを、名前ごとの期待値と比べる。 */
const check = (name: string, actual: object) => {
  expect(EXPECTED, name).toHaveProperty([name]);
  expect(actual, name).toMatchObject(EXPECTED[name]);
};

it('A 失効した山の交換を返すと、残っている借りを埋めるか', async () => {
  const e = await w.grant(100, 1); const r1 = await w.redeem(60); expire(e.id);
  check('A0', { display: await w.display() });
  const g = await w.grant(100, 2); await w.redeem(100); await w.cancelByRule(g);
  check('A1', { display: await w.display(), usable: w.usable(), uncovered: w.uncovered() });
  await w.refund(r1);
  check('A2 after refund', { display: await w.display(), usable: w.usable(), uncovered: w.uncovered(), lot: w.lot(e.id) });
  await w.grant(150, 3);
  check('A3 after grant150', { display: await w.display(), usable: w.usable() });
});
it('A対照 借りが無い時に失効した山の交換を返す', async () => {
  const e = await w.grant(100, 1); const r1 = await w.redeem(60); expire(e.id);
  await w.refund(r1); check('Actl', { display: await w.display(), lot: w.lot(e.id) });
});
it('B 山が友だちの印のまま本人へ結ばれた人の取消→解除', async () => {
  const g = await w.grantTo('fa-2', 100, 1);
  w.sqlite.prepare("UPDATE friends SET user_id='user-3' WHERE id='fa-2'").run();
  await w.cancelByRule(g);
  const rows = () => w.sqlite.prepare("SELECT entry_type,amount,beneficiary_user_id u FROM mileage_ledger").all();
  const linked = await w.display('fa-2');
  w.sqlite.prepare("UPDATE friends SET user_id=NULL WHERE id='fa-2'").run();
  w.sqlite.prepare("INSERT INTO friends (id,line_user_id,display_name,user_id,line_account_id) VALUES ('fk','UK','k','user-3','acc-a')").run();
  check('B', { linked, unlinkedFriend: await w.display('fa-2'), usable: w.usable('fa-2'), user3: await w.display('fk'), rows: rows() });
});
it('C 乱数：表示＝使える量−埋まっていない分', async () => {
  const bad: unknown[] = []; let ops = 0; const t0 = Date.now();
  for (let seed = 1; seed <= 400 && Date.now() - t0 < 45000; seed++) {
    w.sqlite.close(); w = createLotWorld();
    let s = seed; const rnd = (n: number) => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return Math.floor((s / 2 ** 32) * n); };
    const grants: { id: string; amount: number }[] = []; const reds: string[] = []; const log: string[] = []; const dead = new Set<string>(); let linked = false;
    for (let i = 0; i < 22; i++) {
      const f = rnd(3) === 0 ? 'fa-2' : 'fa-1'; const k = rnd(9);
      try {
        if (k <= 1) { const a = 10 * (1 + rnd(12)); grants.push(await w.grantTo(f, a, i + 1)); log.push(`g${f}${a}`); }
        else if (k === 2) { const a = [30, 60, 100][rnd(3)]; reds.push(await w.redeemAs(f, a)); log.push(`r${f}${a}`); }
        else if (k === 3) { await w.adjustAs(f, -10 * (1 + rnd(5))); log.push('adj-'); }
        else if (k === 4 && grants.length) { const g = grants[rnd(grants.length)]; if (dead.has(g.id)) continue; await w.cancelByRule(g); dead.add(g.id); log.push('cancel' + g.amount); }
        else if (k === 5 && grants.length) { const g = grants[rnd(grants.length)]; if (dead.has(g.id)) continue; await w.revoke(g.id); dead.add(g.id); log.push('void' + g.amount); }
        else if (k === 6 && reds.length) { await w.refund(reds.splice(rnd(reds.length), 1)[0]); log.push('refund'); }
        else if (k === 7 && grants.length) { expire(grants[rnd(grants.length)].id); log.push('expire'); }
        else if (k === 8 && !linked && rnd(3) === 0) { await w.link('fa-2', 'user-1'); linked = true; log.push('link'); }
        else continue;
      } catch (e) { const c = (e as { status?: number; code?: string }); if (!c.code) bad.push({ seed, i, err: String(e), log: [...log] }); continue; }
      ops++;
      const tot = (await w.display('fa-1')) + (linked ? 0 : await w.display('fa-2'));
      const use = w.usable('fa-1') + (linked ? 0 : w.usable('fa-2'));
      if (tot !== use - w.uncovered() || w.brokenLots().length) { bad.push({ seed, i, tot, use, unc: w.uncovered(), log: [...log] }); break; }
    }
  }
  expect(ops).toBeGreaterThan(0);
  expect(bad).toEqual([]);
}, 90000);

it('D 前の止める1の手順', async () => {
  const l1 = await w.grant(100, 1, EXPIRED); const l2 = await w.grant(100, 2); await w.grant(100, 3); await w.redeem(60); const before = await w.display(); await w.revoke(l2.id);
  const after = await w.display(); const again = await w.redeem(100).then(() => 'ok', (e) => (e as { code: string }).code); check('D', { before, after, again, l1: w.lot(l1.id) });
});
