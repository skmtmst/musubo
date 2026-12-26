import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VisitStampCard, VisitStampIssuedCard, VisitStampLiffCardItem, VisitStampRewardGroup, VisitStampSettings, VisitStampWallet } from '@line-crm/shared';
import { featureEnforcementMiddleware } from '../middleware/feature-enforcement.js';
import {
  currentStampTier,
  grantStamps,
  offerStampReward,
  reverseStampEntry,
  revokeStampWallet,
  saveStampCard,
  setStampPin,
  stampWallet,
  useStampReward,
} from '../services/visit-stamps.js';
import { STAMP_MILESTONE_CONTRACT } from '../services/visit-stamp-api-contract.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import { visitStamps } from './visit-stamps.js';

const tenant = '00000000-0000-4000-8000-000000000001';

interface MilestoneWallet extends VisitStampWallet {
  issuedCardId: string;
  progress: number;
  slotCount: number;
  ordinal: number;
  rewardGroups: VisitStampRewardGroup[];
  previousCards: VisitStampIssuedCard[];
}

const initialSettings: VisitStampSettings = {
  mode: 'visit',
  amountUnit: 1000,
  maxPerVisit: 100,
  firstVisitBonus: 0,
  expiryBasis: 'first_visit',
  expiryMonths: 6,
  timezone: 'Asia/Tokyo',
  slotCount: 20,
  backgroundColor: '#b74a2e',
  backgroundImageUrl: 'https://localhost/images/initial.png',
  instructions: '来店ごとに1個たまります',
  multipliers: [],
  rankMultipliers: [],
  rewards: [
    { id: 'r5', name: 'コーヒー', stamps: 5 },
    { id: 'r20', name: 'コース招待', stamps: 20 },
  ],
};

let f: SqliteD1;
let app: Hono<Env>;

beforeEach(async () => {
  f = createTestD1({ foreignKeys: true });
  f.raw.prepare(
    "INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id,login_channel_id) VALUES('shop','試験店','ch-shop','secret','token',?,'login-shop')",
  ).run(tenant);
  f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend','U-holder','shop');");
  f.raw.prepare(
    "INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('staff','店員','admin','unused',?)",
  ).run(tenant);
  await setStampPin(f.db, 'shop', 'staff', '1234');

  app = new Hono<Env>();
  app.use('/api/visit-stamps/*', async (c, next) => {
    c.set('staff', { id: 'staff', name: '店員', role: 'admin', readOnly: false, tenantId: tenant });
    await next();
  });
  app.use('/api/visit-stamps/*', featureEnforcementMiddleware);
  app.route('/', visitStamps);

  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url, init) => {
      const p = new URLSearchParams(init.body);
      return p.get('id_token') === 'valid' && p.get('client_id') === 'login-shop'
        ? new Response(JSON.stringify({ sub: 'U-holder' }), { status: 200 })
        : new Response('{}', { status: 401 });
    }),
  );
});

afterEach(() => {
  f.raw.close();
  vi.unstubAllGlobals();
});

function callLiff(path: string, method = 'GET', body?: unknown) {
  return app.request(
    `https://localhost${path}`,
    {
      method,
      headers: {
        Authorization: 'Bearer valid',
        'Content-Type': 'application/json',
        'X-Visit-Stamp-Contract': STAMP_MILESTONE_CONTRACT,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    },
    { DB: f.db } as Env['Bindings'],
  );
}

const groupStatus = (groups: readonly VisitStampRewardGroup[], stamps: number) =>
  groups.find((g) => g.stamps === stamps)?.status;

describe('来店スタンプの版の読み分けとカードの決まり', () => {
  it('名前・色・背景・説明は今持っているカードにもすぐ出し、マスの数・特典・期限は次のカードから変える', async () => {
    const created = await saveStampCard(f.db, tenant, {
      name: '初期スタンプカード',
      active: true,
      accountIds: ['shop'],
      expectedVersion: 0,
      rewardRule: 'milestone',
      settings: initialSettings,
    });
    const firstEditionRow = f.raw
      .prepare('SELECT name, settings_json FROM visit_stamp_cards WHERE id = ?')
      .get(created.editionId) as { name: string; settings_json: string };

    await grantStamps(f.db, {
      cardId: created.id,
      friendId: 'friend',
      accountId: 'shop',
      count: 5,
      requestId: 'hold-first-card',
      kind: 'manual',
      reason: '来店',
      actorId: 'staff',
    });

    const updatedSettings: VisitStampSettings = {
      ...initialSettings,
      slotCount: 10,
      expiryMonths: 12,
      backgroundColor: '#a15c38',
      backgroundImageUrl: 'https://localhost/images/latest.png',
      instructions: 'お会計のときにQRを読み取ってください',
      rewards: [
        { id: 'n3', name: 'ミニサラダ', stamps: 3 },
        { id: 'n10', name: 'デザート盛り', stamps: 10 },
      ],
    };
    await saveStampCard(
      f.db,
      tenant,
      {
        name: '季節のスタンプカード',
        active: true,
        accountIds: ['shop'],
        expectedVersion: created.version,
        rewardRule: 'milestone',
        settings: updatedSettings,
      },
      created.id,
    );

    const listRes = await callLiff('/api/liff/visit-stamps/cards?accountId=shop');
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { data: VisitStampLiffCardItem[] };
    expect(listBody.data).toHaveLength(1);
    const held = listBody.data[0]!;

    // 見た目（名前・色・背景・説明）は最新の版からすぐ出る
    expect(held.card.name).toBe('季節のスタンプカード');
    expect(held.card.settings.backgroundColor).toBe('#a15c38');
    expect(held.card.settings.backgroundImageUrl).toBe('https://localhost/images/latest.png');
    expect(held.card.settings.instructions).toBe('お会計のときにQRを読み取ってください');

    // マスの数・特典・期限は今持っている1枚目の版のまま
    expect(held.wallet.slotCount).toBe(20);
    expect(held.card.settings.slotCount).toBe(20);
    expect(held.card.settings.expiryMonths).toBe(6);
    expect(held.card.settings.rewards.map((r) => `${r.stamps}:${r.name}`)).toEqual(['5:コーヒー', '20:コース招待']);
    expect(held.wallet.rewardGroups?.map((g) => `${g.stamps}:${g.rewards[0]?.name}`)).toEqual([
      '5:コーヒー',
      '20:コース招待',
    ]);

    // 個別取得と店の「今のカード」も同じ読み分けで返す
    const detailRes = await callLiff(`/api/liff/visit-stamps/cards/${created.id}?accountId=shop`);
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as { data: { card: VisitStampCard; wallet: MilestoneWallet } };
    expect(detail.data.card.name).toBe('季節のスタンプカード');
    expect(detail.data.card.settings.backgroundColor).toBe('#a15c38');
    expect(detail.data.card.settings.slotCount).toBe(20);
    expect(await currentStampTier(f.db, created.id, 'friend')).toMatchObject({
      cardName: '季節のスタンプカード',
      balance: 5,
      slots: 20,
      hasWallet: true,
    });

    // 発行済みの版そのものはDB上で書き換わっていない
    const storedAfterUpdate = f.raw
      .prepare('SELECT name, settings_json FROM visit_stamp_cards WHERE id = ?')
      .get(created.editionId);
    expect(storedAfterUpdate).toEqual(firstEditionRow);

    // 次のカード（2枚目）に進むと、新しいマスの数・特典に切り替わり、1枚目は前の設定のまま残る
    await grantStamps(f.db, {
      cardId: created.id,
      friendId: 'friend',
      accountId: 'shop',
      count: 16,
      requestId: 'advance-second-card',
      kind: 'manual',
      reason: '来店',
      actorId: 'staff',
    });
    const nextRes = await callLiff('/api/liff/visit-stamps/cards?accountId=shop');
    const nextItem = ((await nextRes.json()) as { data: VisitStampLiffCardItem[] }).data[0]!;
    expect(nextItem.wallet.ordinal).toBe(2);
    expect(nextItem.wallet.progress).toBe(1);
    expect(nextItem.wallet.slotCount).toBe(10);
    expect(nextItem.card.settings.slotCount).toBe(10);
    expect(nextItem.card.settings.expiryMonths).toBe(12);
    expect(nextItem.wallet.rewardGroups?.map((g) => `${g.stamps}:${g.rewards[0]?.name}`)).toEqual([
      '3:ミニサラダ',
      '10:デザート盛り',
    ]);
    const prev = nextItem.wallet.previousCards?.[0];
    expect(prev?.ordinal).toBe(1);
    expect(prev?.slotCount).toBe(20);
    expect(prev?.rewardGroups.map((g) => `${g.stamps}:${g.rewards[0]?.name}`)).toEqual([
      '5:コーヒー',
      '20:コース招待',
    ]);
  });

  it('ゴールの回数は満杯になった時点では増えず、次のカードに進んだ時に数える', async () => {
    const card = await saveStampCard(f.db, tenant, {
      name: '回数確認カード',
      active: true,
      accountIds: ['shop'],
      expectedVersion: 0,
      rewardRule: 'milestone',
      settings: initialSettings,
    });
    const goalsOf = () =>
      (
        f.raw
          .prepare('SELECT completed_goals FROM visit_stamp_series_members WHERE series_id = ?')
          .get(card.id) as { completed_goals: number }
      ).completed_goals;

    // 20 / 20 の満杯時点では completed_goals は 0 のまま
    await grantStamps(f.db, {
      cardId: card.id,
      friendId: 'friend',
      accountId: 'shop',
      count: 20,
      requestId: 'reach-full-1',
      kind: 'manual',
      reason: '来店',
      actorId: 'staff',
    });
    const fullWallet = (await stampWallet(f.db, card.id, 'friend', 'shop')) as MilestoneWallet;
    expect(fullWallet.issuedStatus).toBe('full');
    expect(goalsOf()).toBe(0);

    // 次のスタンプで2枚目に進んだ時に 1 になる
    await grantStamps(f.db, {
      cardId: card.id,
      friendId: 'friend',
      accountId: 'shop',
      count: 1,
      requestId: 'advance-by-stamp',
      kind: 'manual',
      reason: '来店',
      actorId: 'staff',
    });
    expect(goalsOf()).toBe(1);

    // 2枚目が満杯になった時点では 1 のまま、ゴールの特典を使って3枚目に進んだ時に 2 になる
    await grantStamps(f.db, {
      cardId: card.id,
      friendId: 'friend',
      accountId: 'shop',
      count: 19,
      requestId: 'reach-full-2',
      kind: 'manual',
      reason: '来店',
      actorId: 'staff',
    });
    const secondFull = (await stampWallet(f.db, card.id, 'friend', 'shop')) as MilestoneWallet;
    expect(secondFull.ordinal).toBe(2);
    expect(secondFull.issuedStatus).toBe('full');
    expect(goalsOf()).toBe(1);

    const offer = await offerStampReward(f.db, card.id, 'friend', 'shop', 'r20', 'offer-goal-2', secondFull.issuedCardId);
    await useStampReward(f.db, offer.id, 'friend', 'shop', 'staff', '1234');
    const third = (await stampWallet(f.db, card.id, 'friend', 'shop')) as MilestoneWallet;
    expect(third.ordinal).toBe(3);
    expect(goalsOf()).toBe(2);
  });

  it('来店を取り消しても、始まった次のカード・ゴールの回数・上がったランクは戻さない', async () => {
    const silver = await saveStampCard(f.db, tenant, {
      name: 'シルバーカード',
      active: true,
      accountIds: ['shop'],
      expectedVersion: 0,
      rewardRule: 'milestone',
      settings: { ...initialSettings, tier: 'silver' },
    });
    const normal = await saveStampCard(f.db, tenant, {
      name: 'ノーマルカード',
      active: true,
      accountIds: ['shop'],
      expectedVersion: 0,
      rewardRule: 'milestone',
      settings: {
        ...initialSettings,
        tier: 'normal',
        completion: 'next_card',
        nextCardId: silver.id,
        upgradeAfterGoals: 1,
      },
    });

    await grantStamps(f.db, {
      cardId: normal.id,
      friendId: 'friend',
      accountId: 'shop',
      count: 20,
      requestId: 'normal-full',
      kind: 'manual',
      reason: '来店',
      actorId: 'staff',
    });
    await grantStamps(f.db, {
      cardId: normal.id,
      friendId: 'friend',
      accountId: 'shop',
      count: 2,
      requestId: 'upgrade-to-silver',
      kind: 'manual',
      reason: '来店',
      actorId: 'staff',
    });

    const beforeReverse = (await stampWallet(f.db, silver.id, 'friend', 'shop')) as MilestoneWallet;
    expect(beforeReverse.cardId).toBe(silver.id);
    expect(beforeReverse.progress).toBe(2);

    const overflowEntry = f.raw
      .prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key = 'upgrade-to-silver'")
      .get() as { id: string };
    const firstEntry = f.raw
      .prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key = 'normal-full'")
      .get() as { id: string };
    await reverseStampEntry(f.db, overflowEntry.id, tenant, 'staff', '押し間違い');
    await reverseStampEntry(f.db, firstEntry.id, tenant, 'staff', '押し間違い');

    // シルバーのカード・回数・ランクは戻らず、スタンプ数だけが 0 に戻る
    const afterReverse = (await stampWallet(f.db, silver.id, 'friend', 'shop')) as MilestoneWallet;
    expect(afterReverse.cardId).toBe(silver.id);
    expect(afterReverse.issuedCardId).toBe(beforeReverse.issuedCardId);
    expect(afterReverse.progress).toBe(0);
    expect(await currentStampTier(f.db, normal.id, 'friend')).toMatchObject({
      cardId: silver.id,
      tier: 'silver',
    });
    const normalMember = f.raw
      .prepare('SELECT completed_goals FROM visit_stamp_series_members WHERE series_id = ?')
      .get(normal.id) as { completed_goals: number };
    expect(normalMember.completed_goals).toBe(1);
  });

  it('ゴールの特典も前のカードの期限まで使え、前のカードの期限を過ぎたら使えない', async () => {
    const card = await saveStampCard(f.db, tenant, {
      name: '期限確認カード',
      active: true,
      accountIds: ['shop'],
      expectedVersion: 0,
      rewardRule: 'milestone',
      settings: initialSettings,
    });
    // ゴールの特典を使わずに21個押して2枚目へ進む
    const advanced = (await grantStamps(f.db, {
      cardId: card.id,
      friendId: 'friend',
      accountId: 'shop',
      count: 21,
      requestId: 'advance-with-unused-goal',
      kind: 'manual',
      reason: '来店',
      actorId: 'staff',
    })) as MilestoneWallet;
    expect(advanced.ordinal).toBe(2);
    const firstIssuedId = advanced.previousCards[0]!.issuedCardId;
    expect(groupStatus(advanced.previousCards[0]!.rewardGroups, 20)).toBe('available');

    // 1枚目の期限が未来のうちは、前のカードのゴールの特典を選んで使える
    f.raw
      .prepare('UPDATE visit_stamp_issued_cards SET expires_at = ? WHERE id = ?')
      .run('2099-06-01T00:00:00.000Z', firstIssuedId);
    const offered = await offerStampReward(
      f.db,
      card.id,
      'friend',
      'shop',
      'r20',
      'offer-prev-goal',
      firstIssuedId,
    );
    expect(offered.status).toBe('offered');

    // 2枚目の期限が未来でも、1枚目の期限が切れたら1枚目のゴールの特典は使えない
    f.raw
      .prepare('UPDATE visit_stamp_issued_cards SET expires_at = ? WHERE id = ?')
      .run('2099-12-01T00:00:00.000Z', advanced.issuedCardId);
    f.raw
      .prepare('UPDATE visit_stamp_issued_cards SET expires_at = ? WHERE id = ?')
      .run('2020-01-01T00:00:00.000Z', firstIssuedId);
    await expect(useStampReward(f.db, offered.id, 'friend', 'shop', 'staff', '1234')).rejects.toMatchObject({
      status: 409,
    });

    // 期限内に戻せば前のカードのゴールの特典を使え、今の2枚目は3枚目に進まない
    f.raw
      .prepare('UPDATE visit_stamp_issued_cards SET expires_at = ? WHERE id = ?')
      .run('2099-06-01T00:00:00.000Z', firstIssuedId);
    const used = await useStampReward(f.db, offered.id, 'friend', 'shop', 'staff', '1234');
    expect(used.status).toBe('used');
    const afterUse = (await stampWallet(f.db, card.id, 'friend', 'shop')) as MilestoneWallet;
    expect(afterUse.ordinal).toBe(2);
    expect(afterUse.progress).toBe(1);
    expect(groupStatus(afterUse.previousCards[0]!.rewardGroups, 20)).toBe('used');
  });

  it('失効は選んだ1枚だけに効き、ほかのカードと使用済み特典はそのまま残る', async () => {
    const card = await saveStampCard(f.db, tenant, {
      name: '失効確認カード',
      active: true,
      accountIds: ['shop'],
      expectedVersion: 0,
      rewardRule: 'milestone',
      settings: initialSettings,
    });
    const w1 = (await grantStamps(f.db, {
      cardId: card.id,
      friendId: 'friend',
      accountId: 'shop',
      count: 20,
      requestId: 'first-card-20',
      kind: 'manual',
      reason: '来店',
      actorId: 'staff',
    })) as MilestoneWallet;
    const usedOnFirst = await offerStampReward(f.db, card.id, 'friend', 'shop', 'r5', 'use-first-5', w1.issuedCardId);
    await useStampReward(f.db, usedOnFirst.id, 'friend', 'shop', 'staff', '1234');

    const w2 = (await grantStamps(f.db, {
      cardId: card.id,
      friendId: 'friend',
      accountId: 'shop',
      count: 6,
      requestId: 'second-card-6',
      kind: 'manual',
      reason: '来店',
      actorId: 'staff',
    })) as MilestoneWallet;
    expect(w2.ordinal).toBe(2);
    expect(w2.progress).toBe(6);
    const firstCardId = w2.previousCards[0]!.issuedCardId;

    // 1枚目だけを失効させる
    await revokeStampWallet(f.db, {
      cardId: card.id,
      friendId: 'friend',
      accountId: 'shop',
      actorId: 'staff',
      requestId: 'revoke-only-first',
      issuedCardId: firstCardId,
    });

    const after = (await stampWallet(f.db, card.id, 'friend', 'shop')) as MilestoneWallet;
    expect(after.ordinal).toBe(2);
    expect(after.progress).toBe(6);
    expect(groupStatus(after.rewardGroups, 5)).toBe('available');
    expect(after.previousCards[0]!.status).toBe('revoked');
    // 1枚目の使用済み特典は used のまま、未使用だった20個の特典だけ expired（使用不可）になる
    expect(groupStatus(after.previousCards[0]!.rewardGroups, 5)).toBe('used');
    expect(groupStatus(after.previousCards[0]!.rewardGroups, 20)).toBe('expired');
  });
});
