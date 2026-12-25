import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { VisitStampCard, VisitStampSettings } from '@line-crm/shared';
import { featureEnforcementMiddleware } from '../middleware/feature-enforcement.js';
import { createSwitchFixture, slotSettings, switchSettings, switchTenant, type SwitchFixture } from '../test-utils/visit-stamp-switch-fixture.js';
import type { Env } from '../worker-env.js';
import { visitStamps } from './visit-stamps.js';
import { grantStamps, upgradeLegacyStampPrograms } from '../services/visit-stamps.js';

let fx: SwitchFixture;
let app: Hono<Env>;

beforeEach(async () => {
  fx = await createSwitchFixture();
  app = new Hono<Env>();
  app.use('/api/visit-stamps/*', async (c, next) => {
    c.set('staff', { id: 'staff', name: '店員', role: 'owner', readOnly: false, tenantId: switchTenant });
    await next();
  });
  app.use('/api/visit-stamps/*', featureEnforcementMiddleware);
  app.route('/', visitStamps);
});
afterEach(() => { fx.f.raw.close(); });

function call(path: string, method: string, body: unknown, enabled?: string) {
  return app.request(
    `https://localhost${path}`,
    { method, headers: { 'Content-Type': 'application/json', 'X-Visit-Stamp-Contract': 'milestone-v1' }, body: JSON.stringify(body) },
    { DB: fx.f.db, VISIT_STAMP_MILESTONE_ENABLED: enabled } as Env['Bindings'],
  );
}
const current = (name: string) =>
  fx.f.raw.prepare('SELECT id,version,reward_rule,name FROM visit_stamp_cards WHERE is_current=1 AND name=?').get(name) as { id: string; version: number; reward_rule: string; name: string };
const cardInput = (name: string, version: number, settings: VisitStampSettings, rewardRule?: 'milestone') => ({
  name, active: true, accountIds: ['shop'], expectedVersion: version, settings, ...(rewardRule ? { rewardRule } : {}),
});

function failBatchCall(nth: number) {
  const original = fx.f.db.batch.bind(fx.f.db);
  let calls = 0;
  (fx.f.db as { batch: D1Database['batch'] }).batch = (statements => {
    calls += 1;
    if (calls === nth) return Promise.reject(new Error('D1_ERROR: network connection lost'));
    return original(statements);
  }) as D1Database['batch'];
  return () => { (fx.f.db as { batch: D1Database['batch'] }).batch = original; };
}

describe('次の種類を足す保存と組の切り替え', () => {
  async function legacyTiers() {
    fx.friend('holder');
    const silver = await fx.legacyCard('シルバー', slotSettings(20, { tier: 'silver' }));
    const normal = await fx.legacyCard('ノーマル', slotSettings(20, { tier: 'normal', completion: 'next_card', nextCardId: silver, upgradeAfterGoals: 1 }));
    await fx.grant(normal, 'holder', 7);
    return { silver, normal };
  }
  const nextTierBody = (silverVersion: number) => ({
    card: cardInput('シルバー', silverVersion, slotSettings(20, { tier: 'silver', completion: 'next_card', upgradeAfterGoals: 1 }), 'milestone'),
    next: cardInput('ゴールド', 0, slotSettings(20, { tier: 'gold' }), 'milestone'),
  });

  it('1回の書き込みで組の全部を新ルールにし、2回目の書き込みに頼らない', async () => {
    const { silver } = await legacyTiers();
    const restore = failBatchCall(2);
    const res = await call(`/api/visit-stamps/cards/${silver}/next-tier`, 'POST', nextTierBody(current('シルバー').version), 'true');
    restore();
    expect(res.status).toBe(201);
    expect(fx.currentRules()).toEqual([
      { name: 'ゴールド', reward_rule: 'milestone' },
      { name: 'シルバー', reward_rule: 'milestone' },
      { name: 'ノーマル', reward_rule: 'milestone' },
    ]);
  });

  it('書き込みが落ちた時は、どのカードも変えない', async () => {
    const { silver } = await legacyTiers();
    const restore = failBatchCall(1);
    const res = await call(`/api/visit-stamps/cards/${silver}/next-tier`, 'POST', nextTierBody(current('シルバー').version), 'true');
    restore();
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(fx.currentRules()).toEqual([
      { name: 'シルバー', reward_rule: 'balance' },
      { name: 'ノーマル', reward_rule: 'balance' },
    ]);
  });
});

describe('旗を切った後の切り替え済みカード', () => {
  async function switchedCard(): Promise<VisitStampCard> {
    const id = await fx.legacyCard('切替済み', switchSettings);
    const res = await call(`/api/visit-stamps/cards/${id}`, 'PUT', cardInput('切替済み', current('切替済み').version, switchSettings, 'milestone'), 'true');
    expect(res.status).toBe(200);
    return ((await res.json()) as { data: VisitStampCard }).data;
  }

  it('旗が切でも、切り替え済みカードの保存・編集は通り、新ルールのまま', async () => {
    await switchedCard();
    const res = await call(`/api/visit-stamps/cards/${current('切替済み').id}`, 'PUT', cardInput('名前を変えた', current('切替済み').version, switchSettings, 'milestone'), undefined);
    expect(res.status).toBe(200);
    expect(current('名前を変えた')).toMatchObject({ reward_rule: 'milestone' });
  });

  it('旗が切でも、切り替え済みの組は新ルールのまま押せる', async () => {
    const card = await switchedCard();
    fx.friend('visitor');
    await upgradeLegacyStampPrograms({ DB: fx.f.db, VISIT_STAMP_MILESTONE_ENABLED: undefined });
    const wallet = await grantStamps(fx.f.db, { cardId: card.id, friendId: 'visitor', accountId: 'shop', count: 3, kind: 'manual', reason: '来店', actorId: 'staff', requestId: 'flag-off-visit' });
    expect(wallet).toMatchObject({ rewardRule: 'milestone', progress: 3 });
  });

  it('旗が切の間は、新しく新ルールのカードを作る・まだの組を切り替える・新ルールの次の種類を足すのを断る', async () => {
    const created = await call('/api/visit-stamps/cards', 'POST', cardInput('新規', 0, switchSettings, 'milestone'), undefined);
    expect(created.status).toBe(409);
    const legacy = await fx.legacyCard('旧のまま', switchSettings);
    const switched = await call(`/api/visit-stamps/cards/${legacy}`, 'PUT', cardInput('旧のまま', current('旧のまま').version, switchSettings, 'milestone'), undefined);
    expect(switched.status).toBe(409);
    expect(current('旧のまま')).toMatchObject({ reward_rule: 'balance' });
    await switchedCard();
    const tier = await call(`/api/visit-stamps/cards/${current('切替済み').id}/next-tier`, 'POST', {
      card: cardInput('切替済み', current('切替済み').version, { ...switchSettings, completion: 'next_card', upgradeAfterGoals: 1 }, 'milestone'),
      next: cardInput('次の種類', 0, switchSettings, 'milestone'),
    }, undefined);
    expect(tier.status).toBe(409);
    expect(await tier.json()).toMatchObject({ code: 'milestone_not_ready', error: '今は次の種類を足せません。新しいスタンプカードの公開準備ができるまでお待ちください' });
    expect(fx.currentRules().map(c => c.name)).not.toContain('次の種類');
  });
});
