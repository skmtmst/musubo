import { featureEnforcementMiddleware } from '../middleware/feature-enforcement.js';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VisitStampCard, VisitStampSettings } from '@line-crm/shared';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import { visitStamps } from './visit-stamps.js';
import {
  applyPaperStamps,
  currentStampTier,
  grantStamps,
  inspectStampWallet,
  offerStampReward,
  processVisitStampQueue,
  reconcileStampVisit,
  requestPaperStamps,
  reverseStampEntry,
  saveStampCard,
  setStampPin,
  stampWallet,
  upgradeLegacyStampPrograms,
  useStampReward,
} from '../services/visit-stamps.js';
import { stampIssueHistory } from '../services/visit-stamp-history.js';
import { issueStampQr, redeemStampQr } from '../services/visit-stamp-qr.js';

const tenant = '00000000-0000-4000-8000-000000000001';
const baseSettings: VisitStampSettings = {
  mode: 'visit',
  amountUnit: 1000,
  maxPerVisit: 100,
  firstVisitBonus: 0,
  receiptBonus: 3,
  expiryBasis: 'none',
  expiryMonths: null,
  timezone: 'Asia/Tokyo',
  slotCount: 20,
  multipliers: [],
  rankMultipliers: [],
  rewards: [
    { id: 'r5', name: '5個の特典', stamps: 5 },
    { id: 'r10', name: '10個の特典', stamps: 10 },
    { id: 'goal', name: '20個の特典', stamps: 20 },
  ],
};

describe('旗による新ルール切替と全入口での初回即時移行', () => {
  let f: SqliteD1;
  let app: Hono<Env>;

  beforeEach(async () => {
    f = createTestD1({ foreignKeys: true, now: () => new Date() });
    for (const a of ['shop', 'shop2', 'shop3', 'shop4']) {
      f.raw
        .prepare(
          "INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id,login_channel_id,liff_id) VALUES (?,?,?,'fixture','fixture',?,?,?)",
        )
        .run(a, a, a, tenant, `login-${a}`, `liff-${a}`);
    }
    f.raw.exec(`
      INSERT INTO friends(id,line_user_id,line_account_id) VALUES
        ('f-overflow','U-overflow','shop'),
        ('f-mid','U-mid','shop'),
        ('f-three','U-three','shop'),
        ('f-zero','U-zero','shop'),
        ('f-expired','U-expired','shop'),
        ('f-silver','U-silver','shop'),
        ('f-gold','U-gold','shop'),
        ('f-qr','U-qr','shop'),
        ('f-visit','U-visit','shop'),
        ('f-paper','U-paper','shop'),
        ('f-reverse','U-reverse','shop');
      INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES ('staff','店員','owner','fixture','${tenant}');
      INSERT INTO rt_organizations(id,account_id,name) VALUES ('org','shop','試験組織');
      INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES ('store','org','試験店','STORE','shop');
    `);
    await setStampPin(f.db, 'shop', 'staff', '1234');
    app = new Hono<Env>();
    app.use('/api/visit-stamps/*', async (c, next) => {
      c.set('staff', { id: 'staff', name: '店員', role: 'owner', readOnly: false, tenantId: tenant });
      await next();
    });
    app.use('/api/visit-stamps/*', featureEnforcementMiddleware);
    app.route('/', visitStamps);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url, init) => {
        const params = new URLSearchParams(init?.body as string);
        const token = params.get('id_token');
        if (token?.startsWith('user:') && params.get('client_id') === 'login-shop') {
          return new Response(JSON.stringify({ sub: token.slice(5) }), { status: 200 });
        }
        return new Response('{}', { status: 401 });
      }),
    );
  });

  afterEach(() => {
    f.raw.close();
    vi.unstubAllGlobals();
  });

  function adminCall(path: string, method = 'GET', body?: unknown, enabled?: string, contract = 'milestone-v1') {
    return app.request(
      `https://localhost${path}`,
      {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(contract ? { 'X-Visit-Stamp-Contract': contract } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
      { DB: f.db, VISIT_STAMP_MILESTONE_ENABLED: enabled } as Env['Bindings'],
    );
  }

  function liffCall(path: string, lineUid: string, method = 'GET', body?: unknown, enabled?: string) {
    return app.request(
      `https://localhost${path}`,
      {
        method,
        headers: {
          Authorization: `Bearer user:${lineUid}`,
          'Content-Type': 'application/json',
          'X-Visit-Stamp-Contract': 'milestone-v1',
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
      { DB: f.db, VISIT_STAMP_MILESTONE_ENABLED: enabled } as Env['Bindings'],
    );
  }

  function tableSnapshot() {
    return [
      'visit_stamp_cards',
      'visit_stamp_wallets',
      'visit_stamp_entries',
      'visit_stamp_redemptions',
      'visit_stamp_holder_aliases',
      'visit_stamp_series_members',
      'visit_stamp_issued_cards',
      'visit_stamp_award_operations',
      'visit_stamp_issue_allocations',
    ].map(t => [t, f.raw.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()]);
  }

  it('旗が切のあいだは新規作成も定期処理も旧ルールのままで、既存データを一切変えない', async () => {
    const createRes = await adminCall(
      '/api/visit-stamps/cards',
      'POST',
      { name: '旧カード', accountIds: ['shop'], active: true, expectedVersion: 0, settings: baseSettings },
      undefined,
      '',
    );
    expect(createRes.status).toBe(201);
    const created = ((await createRes.json()) as { data: VisitStampCard }).data;
    expect(created.rewardRule ?? 'balance').toBe('balance');

    await grantStamps(f.db, {
      cardId: created.id,
      friendId: 'f-mid',
      accountId: 'shop',
      count: 7,
      reason: '来店',
      actorId: 'staff',
      requestId: 'off-7',
      kind: 'manual',
    });
    const before = tableSnapshot();

    await processVisitStampQueue({ DB: f.db } as Env['Bindings']);
    expect(await upgradeLegacyStampPrograms({ DB: f.db, VISIT_STAMP_MILESTONE_ENABLED: 'false' })).toEqual({
      upgradedPrograms: 0,
      upgradedCards: 0,
      skippedPrograms: 0,
    });
    expect(tableSnapshot()).toEqual(before);

    expect((await stampWallet(f.db, created.id, 'f-mid', 'shop')).balance).toBe(10);
    const offer = await offerStampReward(f.db, created.id, 'f-mid', 'shop', 'r5', 'off-use-5');
    await useStampReward(f.db, offer.id, 'f-mid', 'shop', 'staff', '1234');
    expect((await stampWallet(f.db, created.id, 'f-mid', 'shop')).balance).toBe(5);
  });

  it('旗が入ったら新規作成と次の種類の追加は必ず新ルールで作られる', async () => {
    const { slotCount: _omitSlot, ...withoutSlot } = baseSettings;
    const createRes = await adminCall(
      '/api/visit-stamps/cards',
      'POST',
      { name: '新規カード', accountIds: ['shop'], active: true, expectedVersion: 0, settings: withoutSlot },
      'true',
    );
    expect(createRes.status).toBe(201);
    const created = ((await createRes.json()) as { data: VisitStampCard }).data;
    expect(created.rewardRule).toBe('milestone');
    expect(created.settings.slotCount).toBe(20);

    const tierRes = await adminCall(
      `/api/visit-stamps/cards/${created.id}/next-tier`,
      'POST',
      {
        card: {
          name: '新規カード',
          accountIds: ['shop'],
          active: true,
          expectedVersion: created.version,
          settings: { ...baseSettings, tier: 'normal', completion: 'next_card', nextCardId: null, upgradeAfterGoals: 1 },
        },
        next: {
          name: '新規シルバー',
          accountIds: ['shop'],
          active: true,
          expectedVersion: 0,
          settings: { ...baseSettings, tier: 'silver', completion: 'repeat', nextCardId: null },
        },
      },
      'true',
    );
    const tierJson = (await tierRes.json()) as { data: { card: VisitStampCard; nextCard: VisitStampCard }; error?: string };
    expect(tierRes.status, JSON.stringify(tierJson)).toBe(201);
    const tiered = tierJson.data;
    expect(tiered.card.rewardRule).toBe('milestone');
    expect(tiered.nextCard.rewardRule).toBe('milestone');
  });

  it('定期処理は全種類の組を上限数ずつ1回だけ新ルールへ切り替え、再実行で変わらず、編集中だった古い版の保存を409で断る', async () => {
    const gold = await saveStampCard(f.db, tenant, {
      name: 'ゴールド',
      active: true,
      accountIds: ['shop'],
      expectedVersion: 0,
      settings: { ...baseSettings, tier: 'gold' },
    });
    const silver = await saveStampCard(f.db, tenant, {
      name: 'シルバー',
      active: true,
      accountIds: ['shop'],
      expectedVersion: 0,
      settings: { ...baseSettings, tier: 'silver', completion: 'next_card', nextCardId: gold.id, upgradeAfterGoals: 1 },
    });
    const normal = await saveStampCard(f.db, tenant, {
      name: 'ノーマル',
      active: true,
      accountIds: ['shop'],
      expectedVersion: 0,
      settings: { ...baseSettings, tier: 'normal', completion: 'next_card', nextCardId: silver.id, upgradeAfterGoals: 1 },
    });
    const c2 = await saveStampCard(f.db, tenant, { name: '2店目', active: true, accountIds: ['shop2'], expectedVersion: 0, settings: baseSettings });
    const c3 = await saveStampCard(f.db, tenant, { name: '3店目', active: true, accountIds: ['shop3'], expectedVersion: 0, settings: baseSettings });

    let maxBinds = 0;
    let maxBytes = 0;
    let maxCompound = 0;
    const origPrepare = f.db.prepare.bind(f.db);
    f.db.prepare = ((sql: string) => {
      maxBytes = Math.max(maxBytes, new TextEncoder().encode(sql).length);
      maxCompound = Math.max(maxCompound, (sql.match(/\bUNION(?:\s+ALL)?\b/gi) ?? []).length);
      const stmt = origPrepare(sql);
      const origBind = stmt.bind.bind(stmt);
      stmt.bind = (...args: unknown[]) => {
        maxBinds = Math.max(maxBinds, args.length);
        return origBind(...args);
      };
      return stmt;
    }) as typeof f.db.prepare;

    const firstTick = await upgradeLegacyStampPrograms({ DB: f.db, VISIT_STAMP_MILESTONE_ENABLED: 'true' }, { limit: 2 });
    expect(firstTick.upgradedPrograms).toBe(2);
    const remainingAfterFirst = f.raw
      .prepare("SELECT COUNT(*) n FROM visit_stamp_cards WHERE is_current=1 AND reward_rule='balance'")
      .get() as { n: number };
    expect(remainingAfterFirst.n).toBeGreaterThan(0);

    await processVisitStampQueue({ DB: f.db, VISIT_STAMP_MILESTONE_ENABLED: 'true' } as Env['Bindings']);
    expect(
      f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_cards WHERE is_current=1 AND reward_rule='balance'").get(),
    ).toEqual({ n: 0 });

    for (const id of [normal.id, silver.id, gold.id, c2.id, c3.id]) {
      const current = f.raw
        .prepare('SELECT reward_rule,version FROM visit_stamp_cards WHERE COALESCE(series_id,id)=? AND is_current=1')
        .get(id) as { reward_rule: string; version: number };
      expect(current).toEqual({ reward_rule: 'milestone', version: 2 });
    }

    const versionsAfterSwitch = f.raw
      .prepare('SELECT COALESCE(series_id,id) AS series,version FROM visit_stamp_cards WHERE is_current=1 ORDER BY series')
      .all();
    const again = await upgradeLegacyStampPrograms({ DB: f.db, VISIT_STAMP_MILESTONE_ENABLED: 'true' }, { limit: 5 });
    expect(again).toEqual({ upgradedPrograms: 0, upgradedCards: 0, skippedPrograms: 0 });
    expect(
      f.raw.prepare('SELECT COALESCE(series_id,id) AS series,version FROM visit_stamp_cards WHERE is_current=1 ORDER BY series').all(),
    ).toEqual(versionsAfterSwitch);

    const staleLegacySave = await adminCall(
      `/api/visit-stamps/cards/${c2.id}`,
      'PUT',
      { name: '古い編集画面の保存', accountIds: ['shop2'], active: true, expectedVersion: c2.version, settings: baseSettings },
      'true',
      '',
    );
    expect(staleLegacySave.status).toBe(409);

    const staleMilestoneSave = await adminCall(
      `/api/visit-stamps/cards/${c2.id}`,
      'PUT',
      {
        name: '古い版の保存',
        accountIds: ['shop2'],
        active: true,
        expectedVersion: c2.version,
        rewardRule: 'milestone',
        settings: baseSettings,
      },
      'true',
    );
    expect(staleMilestoneSave.status).toBe(409);

    expect(maxCompound).toBeLessThanOrEqual(5);
    expect(maxBinds).toBeLessThanOrEqual(100);
    expect(maxBytes).toBeLessThan(100_000);
  });

  it('切替後の初回読取で残高を位置へ移し、超過分は次のカード、期限切れは0、途中の特典使用では減らず、旧使用経路は409で断る', async () => {
    const card = await saveStampCard(f.db, tenant, {
      name: '店舗カード',
      active: true,
      accountIds: ['shop'],
      expectedVersion: 0,
      settings: { ...baseSettings, firstVisitBonus: 4, receiptBonus: 0 },
    });

    await grantStamps(f.db, { cardId: card.id, friendId: 'f-overflow', accountId: 'shop', count: 43, reason: '旧押印', actorId: 'staff', requestId: 'g-43', kind: 'manual' });
    await grantStamps(f.db, { cardId: card.id, friendId: 'f-mid', accountId: 'shop', count: 7, reason: '旧押印', actorId: 'staff', requestId: 'g-7', kind: 'manual' });
    await grantStamps(f.db, { cardId: card.id, friendId: 'f-three', accountId: 'shop', count: 3, reason: '旧押印', actorId: 'staff', requestId: 'g-3', kind: 'manual' });
    await stampWallet(f.db, card.id, 'f-zero', 'shop');
    await grantStamps(f.db, { cardId: card.id, friendId: 'f-expired', accountId: 'shop', count: 9, reason: '期限切れ前', actorId: 'staff', requestId: 'g-exp', kind: 'manual' });
    f.raw.prepare("UPDATE visit_stamp_wallets SET expires_at='2020-01-01T00:00:00Z' WHERE card_id=? AND friend_id='f-expired'").run(card.id);

    const preSwitchOffer = await offerStampReward(f.db, card.id, 'f-mid', 'shop', 'r5', 'pre-switch-offer');

    await processVisitStampQueue({ DB: f.db, VISIT_STAMP_MILESTONE_ENABLED: 'true' } as Env['Bindings']);

    const readOnlyBefore = tableSnapshot();
    const projectedOverflow = await inspectStampWallet(f.db, card.id, 'f-overflow', 'shop');
    expect(projectedOverflow).toMatchObject({ rewardRule: 'milestone', ordinal: 3, progress: 3, slotCount: 20 });
    expect(projectedOverflow.previousCards?.map(c => c.progress)).toEqual([20, 20]);
    expect(await currentStampTier(f.db, card.id, 'f-overflow')).toMatchObject({ cardId: card.id, balance: 3, slots: 20, hasWallet: true });
    expect((await stampIssueHistory(f.db, card.id, 'f-overflow', 'shop')).items.map(i => i.progress)).toEqual([3, 20, 20]);
    expect(await inspectStampWallet(f.db, card.id, 'f-expired', 'shop')).toMatchObject({ rewardRule: 'milestone', ordinal: 1, progress: 0 });
    expect(tableSnapshot()).toEqual(readOnlyBefore);

    const liffOverflow = await liffCall(`/api/liff/visit-stamps/cards/${card.id}?accountId=shop`, 'U-overflow', 'GET', undefined, 'true');
    expect(liffOverflow.status).toBe(200);
    const overflowWallet = ((await liffOverflow.json()) as { data: { wallet: { rewardRule: string; ordinal: number; progress: number; previousCards: Array<{ progress: number }> } } }).data.wallet;
    expect(overflowWallet).toMatchObject({ rewardRule: 'milestone', ordinal: 3, progress: 3 });
    expect(overflowWallet.previousCards.map(c => c.progress)).toEqual([20, 20]);

    const threeWallet = await stampWallet(f.db, card.id, 'f-three', 'shop');
    expect(threeWallet).toMatchObject({ rewardRule: 'milestone', ordinal: 1, progress: 3 });
    const zeroWallet = await stampWallet(f.db, card.id, 'f-zero', 'shop');
    expect(zeroWallet).toMatchObject({ rewardRule: 'milestone', ordinal: 1, progress: 0 });
    const expiredWallet = await stampWallet(f.db, card.id, 'f-expired', 'shop');
    expect(expiredWallet).toMatchObject({ rewardRule: 'milestone', ordinal: 1, progress: 0 });

    await expect(useStampReward(f.db, preSwitchOffer.id, 'f-mid', 'shop', 'staff', '1234')).rejects.toMatchObject({ status: 409 });
    const midAfterBlockedUse = await stampWallet(f.db, card.id, 'f-mid', 'shop');
    expect(midAfterBlockedUse).toMatchObject({ rewardRule: 'milestone', ordinal: 1, progress: 7 });
    expect(f.raw.prepare('SELECT status FROM visit_stamp_redemptions WHERE id=?').get(preSwitchOffer.id)).toEqual({ status: 'cancelled' });

    await expect(offerStampReward(f.db, card.id, 'f-mid', 'shop', 'r5', 'legacy-offer-no-issue')).rejects.toMatchObject({ status: 409 });
    const newOffer = await offerStampReward(f.db, card.id, 'f-mid', 'shop', 'r5', 'milestone-offer-5', midAfterBlockedUse.issuedCardId);
    await useStampReward(f.db, newOffer.id, 'f-mid', 'shop', 'staff', '1234');
    const midAfterNewUse = await stampWallet(f.db, card.id, 'f-mid', 'shop');
    expect(midAfterNewUse.progress).toBe(7);
    expect(midAfterNewUse.balance).toBe(7);
    expect(midAfterNewUse.rewardGroups?.find(g => g.stamps === 5)?.status).toBe('used');
  });

  it('上位種類にいる人も初回接触でその種類のまま新ルールへ移り、押印・QR・自動来店・紙承認・手直し・同時接触でも1回だけ移る', async () => {
    const gold = await saveStampCard(f.db, tenant, {
      name: 'ゴールド',
      active: true,
      accountIds: ['shop'],
      expectedVersion: 0,
      settings: { ...baseSettings, tier: 'gold', receiptBonus: 2 },
    });
    const silver = await saveStampCard(f.db, tenant, {
      name: 'シルバー',
      active: true,
      accountIds: ['shop'],
      expectedVersion: 0,
      settings: { ...baseSettings, tier: 'silver', receiptBonus: 2, completion: 'next_card', nextCardId: gold.id, upgradeAfterGoals: 1 },
    });
    const normal = await saveStampCard(f.db, tenant, {
      name: 'ノーマル',
      active: true,
      accountIds: ['shop'],
      expectedVersion: 0,
      settings: { ...baseSettings, tier: 'normal', firstVisitBonus: 4, receiptBonus: 0, completion: 'next_card', nextCardId: silver.id, upgradeAfterGoals: 1 },
    });

    await grantStamps(f.db, { cardId: normal.id, friendId: 'f-silver', accountId: 'shop', count: 20, reason: '昇格用', actorId: 'staff', requestId: 's-up', kind: 'manual' });
    const sGoal = await offerStampReward(f.db, normal.id, 'f-silver', 'shop', 'goal', 's-goal');
    await useStampReward(f.db, sGoal.id, 'f-silver', 'shop', 'staff', '1234');
    await grantStamps(f.db, { cardId: silver.id, friendId: 'f-silver', accountId: 'shop', count: 6, reason: 'シルバー押印', actorId: 'staff', requestId: 's-6', kind: 'manual' });

    await grantStamps(f.db, { cardId: normal.id, friendId: 'f-gold', accountId: 'shop', count: 20, reason: '昇格1', actorId: 'staff', requestId: 'g-up1', kind: 'manual' });
    const gGoal1 = await offerStampReward(f.db, normal.id, 'f-gold', 'shop', 'goal', 'g-goal1');
    await useStampReward(f.db, gGoal1.id, 'f-gold', 'shop', 'staff', '1234');
    await grantStamps(f.db, { cardId: silver.id, friendId: 'f-gold', accountId: 'shop', count: 18, reason: '昇格2', actorId: 'staff', requestId: 'g-up2', kind: 'manual' });
    const gGoal2 = await offerStampReward(f.db, silver.id, 'f-gold', 'shop', 'goal', 'g-goal2');
    await useStampReward(f.db, gGoal2.id, 'f-gold', 'shop', 'staff', '1234');
    await grantStamps(f.db, { cardId: gold.id, friendId: 'f-gold', accountId: 'shop', count: 5, reason: 'ゴールド押印', actorId: 'staff', requestId: 'g-5', kind: 'manual' });

    await grantStamps(f.db, { cardId: normal.id, friendId: 'f-qr', accountId: 'shop', count: 7, reason: 'QR前', actorId: 'staff', requestId: 'qr-pre', kind: 'manual' });
    const paper = await requestPaperStamps(f.db, normal.id, 'f-paper', 'shop', 'https://photos.test/p.png', 4);
    await grantStamps(f.db, { cardId: normal.id, friendId: 'f-paper', accountId: 'shop', count: 3, reason: '紙前', actorId: 'staff', requestId: 'paper-pre', kind: 'manual' });
    await grantStamps(f.db, { cardId: normal.id, friendId: 'f-reverse', accountId: 'shop', count: 9, reason: '手直し前', actorId: 'staff', requestId: 'rev-pre-9', kind: 'manual' });
    await grantStamps(f.db, { cardId: normal.id, friendId: 'f-reverse', accountId: 'shop', count: 2, reason: '取消対象', actorId: 'staff', requestId: 'rev-pre-2', kind: 'manual' });

    f.raw.exec(`
      INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status,line_uid) VALUES
        ('v-old','store','walk_in','来店者',1,datetime('now','-2 days'),datetime('now','-2 days','+1 hour'),'visited','U-visit'),
        ('v-new','store','walk_in','来店者',1,datetime('now'),datetime('now','+1 hour'),'visited','U-visit');
    `);
    await reconcileStampVisit(f.db, 'restaurant', 'v-old');
    expect((await stampWallet(f.db, normal.id, 'f-visit', 'shop')).balance).toBe(5);
    const oldVisitCount = (f.raw.prepare("SELECT visit_count FROM visit_stamp_wallets WHERE card_id=? AND friend_id='f-visit'").get(normal.id) as { visit_count: number }).visit_count;
    expect(oldVisitCount).toBe(1);

    await processVisitStampQueue({ DB: f.db, VISIT_STAMP_MILESTONE_ENABLED: 'true' } as Env['Bindings']);

    expect(await inspectStampWallet(f.db, normal.id, 'f-silver', 'shop')).toMatchObject({ cardId: silver.id, rewardRule: 'milestone', progress: 8 });
    const [silverRead, silverGrant] = await Promise.all([
      stampWallet(f.db, normal.id, 'f-silver', 'shop'),
      grantStamps(f.db, { cardId: silver.id, friendId: 'f-silver', accountId: 'shop', count: 2, reason: '同時押印', actorId: 'staff', requestId: 's-concurrent', kind: 'manual' }),
    ]);
    expect(silverRead.cardId).toBe(silver.id);
    expect(silverGrant).toMatchObject({ cardId: silver.id, rewardRule: 'milestone', progress: 10 });
    expect(
      f.raw
        .prepare("SELECT COUNT(*) n FROM visit_stamp_award_operations WHERE operation_key=? AND holder_key=(SELECT holder_key FROM visit_stamp_series_members WHERE series_id=? AND friend_id='f-silver')")
        .get('@legacy-transfer:' + silver.id, silver.id),
    ).toEqual({ n: 1 });
    const silverOffer = await offerStampReward(f.db, silver.id, 'f-silver', 'shop', 'r5', 's-use-5', silverGrant.issuedCardId);
    await useStampReward(f.db, silverOffer.id, 'f-silver', 'shop', 'staff', '1234');
    expect((await stampWallet(f.db, normal.id, 'f-silver', 'shop')).progress).toBe(10);

    const [goldA, goldB] = await Promise.all([
      stampWallet(f.db, normal.id, 'f-gold', 'shop'),
      stampWallet(f.db, gold.id, 'f-gold', 'shop'),
    ]);
    expect(goldA).toMatchObject({ cardId: gold.id, rewardRule: 'milestone', progress: 7 });
    expect(goldB).toMatchObject({ cardId: gold.id, rewardRule: 'milestone', progress: 7 });

    const qr = await issueStampQr(f.db, normal.id, 'shop', 'staff', 'storefront', { requestId: 'qr-issue', sessionId: 'storefront' });
    const qrToken = new URL(qr.url).searchParams.get('token')!;
    const qrRes = await redeemStampQr(f.db, 'shop', 'f-qr', qrToken, 'qr-redeem-1');
    expect(qrRes.status).toBe('success');
    if (qrRes.status === 'success') {
      expect(qrRes.wallet).toMatchObject({ rewardRule: 'milestone', progress: 12 });
    }

    await reconcileStampVisit(f.db, 'restaurant', 'v-new');
    const visitWallet = await stampWallet(f.db, normal.id, 'f-visit', 'shop');
    expect(visitWallet).toMatchObject({ rewardRule: 'milestone', progress: 6 });

    await applyPaperStamps(f.db, paper.id, tenant, 'staff', true, '紙を確認');
    expect(await stampWallet(f.db, normal.id, 'f-paper', 'shop')).toMatchObject({ rewardRule: 'milestone', progress: 7 });

    const revTarget = (f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key='rev-pre-2'").get() as { id: string }).id;
    const afterReverse = await reverseStampEntry(f.db, revTarget, tenant, 'staff', '誤入力の取消');
    expect(afterReverse).toMatchObject({ rewardRule: 'milestone', progress: 9 });
  });
});
