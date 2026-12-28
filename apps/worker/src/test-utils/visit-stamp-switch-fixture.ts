import type { VisitStampSettings, VisitStampWallet } from '@line-crm/shared';
import { createTestD1, type SqliteD1 } from './d1-sqlite.js';
import { grantStamps, inspectStampWallet, saveStampCard, setStampPin, stampWallet, upgradeLegacyStampPrograms } from '../services/visit-stamps.js';

export const switchTenant = '00000000-0000-4000-8000-000000000001';

export const switchSettings: VisitStampSettings = {
  mode: 'visit',
  amountUnit: 1000,
  maxPerVisit: 10000,
  firstVisitBonus: 0,
  receiptBonus: 0,
  expiryBasis: 'none',
  expiryMonths: null,
  timezone: 'Asia/Tokyo',
  slotCount: 20,
  multipliers: [],
  rankMultipliers: [],
  rewards: [
    { id: 'five', name: '5個の特典', stamps: 5 },
    { id: 'goal', name: 'ゴールの特典', stamps: 20 },
  ],
};

export function slotSettings(slotCount: number, extra: Partial<VisitStampSettings> = {}): VisitStampSettings {
  const rewards = slotCount >= 2
    ? [{ id: 'five', name: '途中の特典', stamps: Math.min(5, slotCount - 1) }, { id: 'goal', name: 'ゴールの特典', stamps: slotCount }]
    : [{ id: 'goal', name: 'ゴールの特典', stamps: slotCount }];
  return { ...switchSettings, slotCount, rewards, ...extra };
}

export interface SwitchFixture {
  f: SqliteD1;
  friend(id: string): void;
  legacyCard(name: string, settings: VisitStampSettings, id?: string): Promise<string>;
  grant(cardId: string, friendId: string, count: number, key?: string): Promise<VisitStampWallet>;
  upgrade(): Promise<{ upgradedPrograms: number; upgradedCards: number; skippedPrograms: number }>;
  currentRules(): Array<{ name: string; reward_rule: string }>;
}

let sequence = 0;

export async function createSwitchFixture(): Promise<SwitchFixture> {
  const f = createTestD1({ foreignKeys: true, now: () => new Date() });
  f.raw
    .prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('shop','試験店','fixture','fixture','fixture',?)")
    .run(switchTenant);
  f.raw.prepare("INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('staff','店員','admin','fixture',?)").run(switchTenant);
  await setStampPin(f.db, 'shop', 'staff', '1234');
  return {
    f,
    friend(id) {
      f.raw.prepare("INSERT INTO friends(id,line_user_id,line_account_id) VALUES(?,?,'shop')").run(id, `U-${id}`);
    },
    async legacyCard(name, settings, id) {
      const card = await saveStampCard(f.db, switchTenant, { name, active: true, accountIds: ['shop'], expectedVersion: 0, settings }, undefined, id);
      return card.id;
    },
    grant(cardId, friendId, count, key) {
      sequence += 1;
      return grantStamps(f.db, {
        cardId,
        friendId,
        accountId: 'shop',
        count,
        kind: 'manual',
        reason: '来店',
        actorId: 'staff',
        requestId: key ?? `grant-${sequence}`,
      });
    },
    upgrade() {
      return upgradeLegacyStampPrograms({ DB: f.db, VISIT_STAMP_MILESTONE_ENABLED: 'true' }, { limit: 25 });
    },
    currentRules() {
      return f.raw.prepare('SELECT name,reward_rule FROM visit_stamp_cards WHERE is_current=1 ORDER BY name').all() as Array<{ name: string; reward_rule: string }>;
    },
  };
}

/** 画面に出る値だけを並び順も含めて比べられる形にする。 */
export function walletShape(wallet: VisitStampWallet) {
  return {
    rule: wallet.rewardRule,
    cardId: wallet.cardId,
    editionId: wallet.editionId,
    balance: wallet.balance,
    progress: wallet.progress,
    ordinal: wallet.ordinal,
    slotCount: wallet.slotCount,
    status: wallet.issuedStatus,
    expiresAt: wallet.expiresAt,
    groups: (wallet.rewardGroups ?? []).map(g => `${g.stamps}:${g.status}`),
    previous: (wallet.previousCards ?? []).map(c => `${c.cardId}#${c.ordinal}:${c.progress}/${c.status}`),
    more: wallet.hasMorePreviousCards,
  };
}

/** 書き込まずに計算した値と、実際に移した後の値を同じ形で返す。 */
export async function projectedAndActual(fx: SwitchFixture, cardId: string, friendId: string) {
  const projected = walletShape(await inspectStampWallet(fx.f.db, cardId, friendId, 'shop'));
  const actual = walletShape(await stampWallet(fx.f.db, cardId, friendId, 'shop'));
  return { projected, actual };
}
