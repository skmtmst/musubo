import type { VisitStampCard, VisitStampIssuedCard, VisitStampReward, VisitStampRewardGroup, VisitStampSettings, VisitStampStoreRules, VisitStampWallet } from '@line-crm/shared';
import type { CardRow } from './visit-stamp-definition-read.js';

interface Place { id: string; name: string; rewards: VisitStampReward[] }

/** この店と同じ共通カードを使う店。共通カードを使っていなければ空。 */
async function placesWith(db: D1Database, accountId: string): Promise<Place[]> {
  const rows = await db.prepare(`SELECT s.line_account_id id,a.name,s.rules_json FROM visit_stamp_group_stores s JOIN line_accounts a ON a.id=s.line_account_id
    WHERE s.card_id=(SELECT card_id FROM visit_stamp_group_stores WHERE line_account_id=?) ORDER BY s.joined_at,s.rowid`).bind(accountId).all<{ id: string; name: string; rules_json: string }>();
  return rows.results.map(row => ({ id: row.id, name: row.name, rewards: (JSON.parse(row.rules_json) as VisitStampStoreRules).rewards }));
}

/** この店では使えず、ほかの店で使える特典。使える店の名前を付ける。 */
function elsewhere(settings: VisitStampSettings, places: Place[], accountId: string): VisitStampReward[] {
  const names = (ids: string[]) => places.filter(place => ids.includes(place.id)).map(place => place.name);
  const shared = settings.rewards.filter(reward => reward.accountIds && !reward.accountIds.includes(accountId))
    .map(({ accountIds, ...reward }) => ({ ...reward, storeNames: names(accountIds!) })).filter(reward => reward.storeNames.length > 0);
  const own = places.filter(place => place.id !== accountId)
    .flatMap(place => place.rewards.filter(reward => reward.stamps <= (settings.slotCount ?? 0)).map(({ accountIds: _ids, ...reward }) => ({ ...reward, storeNames: [place.name] })));
  return [...shared, ...own];
}

type Issue = Pick<VisitStampIssuedCard, 'issuedCardId' | 'progress' | 'expiresAt' | 'status' | 'rewardGroups'>;
/** 特典の並びに、ほかの店で使える特典を足す。どのマスを使ったかは、発行したカードごとに1つ。 */
async function groupsWith(db: D1Database, issue: Issue, extra: VisitStampReward[]): Promise<VisitStampRewardGroup[]> {
  const missing = [...new Set(extra.map(reward => reward.stamps))].filter(stamps => !issue.rewardGroups.some(group => group.stamps === stamps));
  const used = missing.length && issue.issuedCardId ? (await db.prepare("SELECT stamps FROM visit_stamp_redemptions WHERE issued_card_id=? AND status='used'").bind(issue.issuedCardId).all<{ stamps: number }>()).results.map(row => row.stamps) : [];
  const expired = issue.status === 'expired' || issue.status === 'revoked' || Boolean(issue.expiresAt && Date.parse(issue.expiresAt) <= Date.now());
  const added = missing.map((stamps): VisitStampRewardGroup => ({ stamps, rewards: [], selectedRewardId: null, redemptionId: null,
    status: used.includes(stamps) ? 'used' : expired ? 'expired' : issue.progress < stamps ? 'unreached' : 'available' }));
  return [...issue.rewardGroups, ...added].map(group => ({ ...group, rewards: [...group.rewards, ...extra.filter(reward => reward.stamps === group.stamps)] })).sort((a, b) => a.stamps - b.stamps);
}

/** お客さまの画面だけ。共通カードに、使える店の名前と、ほかの店で使える特典を足す。店のカードはそのまま返す。 */
export async function stampPlacesAt(db: D1Database, accountId: string) {
  const places = await placesWith(db, accountId), editions = new Map<string, VisitStampReward[]>();
  const extraOf = async (editionId: string | undefined) => {
    if (!places.length || !editionId) return [];
    const known = editions.get(editionId);
    if (known) return known;
    const row = await db.prepare('SELECT settings_json,group_policy_json FROM visit_stamp_cards WHERE id=?').bind(editionId).first<Pick<CardRow, 'settings_json' | 'group_policy_json'>>();
    const extra = row?.group_policy_json ? elsewhere(JSON.parse(row.settings_json) as VisitStampSettings, places, accountId) : [];
    editions.set(editionId, extra);
    return extra;
  };
  const issues = async (items: VisitStampIssuedCard[]) => Promise.all(items.map(async item => {
    const extra = await extraOf(item.editionId);
    return extra.length ? { ...item, rewardGroups: await groupsWith(db, item, extra) } : item;
  }));
  return {
    issues,
    async seen<T extends { card: VisitStampCard; wallet: VisitStampWallet }>(item: T): Promise<T> {
      const editionId = item.card.editionId ?? item.card.id;
      if (!places.length || !(await db.prepare('SELECT 1 FROM visit_stamp_cards WHERE id=? AND group_policy_json IS NOT NULL').bind(editionId).first())) return item;
      const { wallet } = item, extra = await extraOf(wallet.editionId ?? editionId);
      const issue: Issue = { issuedCardId: wallet.issuedCardId ?? '', progress: wallet.progress ?? 0, expiresAt: wallet.expiresAt, status: wallet.issuedStatus ?? 'open', rewardGroups: wallet.rewardGroups ?? [] };
      return { ...item, card: { ...item.card, storeNames: places.map(place => place.name) },
        wallet: { ...wallet, rewardGroups: extra.length ? await groupsWith(db, issue, extra) : wallet.rewardGroups, ...(wallet.previousCards ? { previousCards: await issues(wallet.previousCards) } : {}) } };
    },
  };
}
