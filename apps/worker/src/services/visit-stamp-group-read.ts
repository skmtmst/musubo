import type { VisitStampCard, VisitStampReward, VisitStampSettings, VisitStampStoreRules, VisitStampTransferMode } from '@line-crm/shared';
import type { CardRow } from './visit-stamp-definition-read.js';
import { groupSettingsAt, onlyStoreRules } from './visit-stamp-group-settings.js';
import { StampError } from './visit-stamp-rules.js';

export interface GroupStoreRow {
  line_account_id: string; card_id: string; rules_json: string; previous_card_id: string | null; previous_chain_json: string;
  transfer_mode: VisitStampTransferMode; version: number; joined_at: string;
}
export const groupStoreAt = (db: D1Database, accountId: string) =>
  db.prepare('SELECT * FROM visit_stamp_group_stores WHERE line_account_id=?').bind(accountId).first<GroupStoreRow>();

const rulesAt = async (db: D1Database, accountId: string) => {
  const store = await groupStoreAt(db, accountId);
  return store ? onlyStoreRules(JSON.parse(store.rules_json)) : null;
};

/** 共通カードに、その店のたまり方・ボーナス・間隔を重ねる。間隔はその店で押した分だけを見る。店のカードはそのまま返す。 */
export async function stampCardAtStore(db: D1Database, card: CardRow, accountId: string): Promise<CardRow> {
  if (!card.group_policy_json) return card;
  const store = await groupStoreAt(db, accountId);
  if (!store) return card;
  const { rewards: _rewards, ...earning } = onlyStoreRules(JSON.parse(store.rules_json));
  const settings = { ...JSON.parse(card.settings_json) as VisitStampSettings, ...earning, stampInterval: { ...(earning.stampInterval ?? { mode: 'none' }), accountId, before: JSON.parse(store.previous_chain_json) } };
  return { ...card, settings_json: JSON.stringify(settings) };
}

/** その店で使える特典。店のカードは全部。共通カードは、店を選んだ特典と店だけの特典をその店の分だけにする。 */
export async function stampRewardsAt(db: D1Database, card: CardRow, accountId: string): Promise<VisitStampReward[]> {
  const settings = JSON.parse(card.settings_json) as VisitStampSettings;
  if (!card.group_policy_json) return settings.rewards;
  const rules = await rulesAt(db, accountId);
  return rules ? groupSettingsAt(settings, rules, accountId).rewards : settings.rewards.filter(reward => !reward.accountIds);
}

/** お客さまと店に見せる共通カード。ほかの店だけの特典と、ほかの店の番号は渡さない。 */
export async function stampCardViewAt(db: D1Database, card: VisitStampCard, accountId: string): Promise<VisitStampCard> {
  const row = await db.prepare('SELECT 1 FROM visit_stamp_cards WHERE id=? AND group_policy_json IS NOT NULL').bind(card.editionId ?? card.id).first();
  if (!row) return card;
  const rules = await rulesAt(db, accountId);
  const settings = rules ? groupSettingsAt(card.settings, rules, accountId) : { ...card.settings, rewards: card.settings.rewards.filter(reward => !reward.accountIds) };
  return { ...card, accountIds: [accountId], settings: { ...settings, rewards: settings.rewards.map(({ accountIds: _ids, ...reward }) => reward) } };
}

/** 店の一覧に出す共通カード。その人が見られる店の番号と、その店で使える特典だけにする。 */
export function groupCardWithin(card: VisitStampCard, visibleIds: string[]): VisitStampCard {
  const within = (ids: string[]) => ids.filter(id => visibleIds.includes(id));
  return { ...card, shared: true, accountIds: within(card.accountIds), settings: { ...card.settings, rewards: card.settings.rewards
    .filter(reward => !reward.accountIds || within(reward.accountIds).length).map(reward => reward.accountIds ? { ...reward, accountIds: within(reward.accountIds) } : reward) } };
}

/** 共通カードに替えた店の、前の店のカードか。前のカードは残った特典を使うためだけに残り、新しくは押さない。 */
export async function replacedByGroupCard(db: D1Database, card: CardRow, accountId: string): Promise<boolean> {
  return !card.group_policy_json && !!await groupStoreAt(db, accountId);
}

/** 店の画面からは、共通カードそのものを変えない。 */
export async function refuseGroupCardEdit(db: D1Database, cardId: string): Promise<void> {
  if (await db.prepare('SELECT 1 FROM visit_stamp_cards WHERE id=? AND group_policy_json IS NOT NULL').bind(cardId).first()) throw new StampError('共通カードは統括の画面で変えられます', 403);
}
/** 1つの店で使うカードは1枚。共通カードを使っている店には、店のカードを作らない・変えない。 */
export async function refuseGroupStores(db: D1Database, accountIds: string[]): Promise<void> {
  if (await db.prepare('SELECT 1 FROM visit_stamp_group_stores WHERE line_account_id IN (SELECT value FROM json_each(?)) LIMIT 1').bind(JSON.stringify(accountIds)).first())
    throw new StampError('この店は共通カードを使っています。画面を読み直してください', 409);
}
