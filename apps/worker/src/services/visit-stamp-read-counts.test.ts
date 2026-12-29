import {writeFileSync} from 'node:fs';
import { expect, it } from 'vitest';

import { createSwitchFixture, switchSettings } from '../test-utils/visit-stamp-switch-fixture.js';
import { withStampQueryBudget } from './visit-stamp-query-budget.js';
import { grantStamps, inspectStampWallet, reverseStampEntry, currentStampTierCardId, offerStampReward, useStampReward } from './visit-stamps.js';
it('操作の結果を守り、DB問い合わせの上限を超えない', async () => {
  const fx = await createSwitchFixture(); fx.friend('a'); const out: string[] = [];
  const c = await fx.legacyCard('x', switchSettings);
  const sqls = new Map<string, number>();
  const src = new Proxy(fx.f.db, { get(t, k) { const v = Reflect.get(t, k, t); if (k === 'prepare') return (s: string) => { const q = s.replace(/\s+/g, ' ').slice(0, 110); sqls.set(q, (sqls.get(q) ?? 0) + 1); return v.call(t, s); }; return typeof v === 'function' ? v.bind(t) : v; } }) as D1Database;
  const limits=[6,6,153,55,14,23,32,91,54]; let index=0;
  const m = async <T>(n: string, f: (d: D1Database) => Promise<T>) => { const b = withStampQueryBudget(src, 1e6); sqls.clear(); const r = await f(b.db); out.push(`${n}: ${b.budget.used}回 ${typeof r === 'string' ? r : ''}`); out.push(...[...sqls].sort((x, y) => y[1] - x[1]).slice(0, 6).map(([q, i]) => `     ${i}x ${q}`)); expect(b.budget.used).toBeLessThanOrEqual(limits[index++]); return r; };
  const g = (d: D1Database, id: string, count: number) => grantStamps(d, { cardId: c, friendId: 'a', accountId: 'shop', count, kind: 'manual', reason: 'r', actorId: 'staff', requestId: id });
  await m('旧ルール 1回目に押す', d => g(d, 'k1', 1)); await m('旧ルール 2回目に押す', d => g(d, 'k2', 1));
  await fx.upgrade(); fx.friend('b');
  const h = (d: D1Database, id: string, count: number) => grantStamps(d, { cardId: c, friendId: 'b', accountId: 'shop', count, kind: 'manual', reason: 'r', actorId: 'staff', requestId: id });
  await m('新 初めて押す', d => h(d, 'n1', 8)); await m('新 2回目に押す', d => h(d, 'n2', 1)); await m('新 前検査(tier)', d => currentStampTierCardId(d, c, 'b'));
  await m('新 wallet読み', d => inspectStampWallet(d, c, 'b', 'shop'));
  const wallet=await inspectStampWallet(src,c,'b','shop'); expect(wallet.progress).toBe(9);
  const o = await m('新 特典を選ぶ', d => offerStampReward(d, c, 'b', 'shop', 'five', 'o1', wallet.issuedCardId));
  await m('新 特典を使う', d => useStampReward(d, o.id, 'b', 'shop', 'staff', '1234'));
  const e = fx.f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key LIKE '%n2%'").get() as { id: string } | undefined;
  expect(e).toBeDefined();
  if (e) await m('新 取り消す', d => reverseStampEntry(d, e.id, '00000000-0000-4000-8000-000000000001', 'staff', 'x'));
  if(process.env.STAMP_COUNTS_OUT)writeFileSync(process.env.STAMP_COUNTS_OUT,out.join('\n'));  expect(index).toBe(limits.length); fx.f.raw.close();
});
