import type { VisitStampIssuedCard, VisitStampRewardGroup, VisitStampSettings, VisitStampWallet } from '@line-crm/shared';
import { latestStampCard, stampSeriesId, type CardRow } from './visit-stamp-definition-read.js';
import type { StampIssueContext } from './visit-stamp-issue-types.js';
import { stampLegacyFunds } from './visit-stamp-legacy-funds.js';
import { stampExpiry } from './visit-stamp-rules.js';

export function emptyMilestoneRewardGroups(settings: VisitStampSettings, progress = 0): VisitStampRewardGroup[] {
  return [...new Set(settings.rewards.map(r => r.stamps))]
    .sort((a, b) => a - b)
    .map(stamps => ({
      stamps,
      rewards: settings.rewards.filter(r => r.stamps === stamps),
      status: progress >= stamps ? 'available' : 'unreached',
      selectedRewardId: null,
      redemptionId: null,
    }));
}

function projectedExpiry(settings: VisitStampSettings, progress: number, at: string): string | null {
  if (progress <= 0 || settings.expiryBasis === 'none' || settings.expiryMonths === null) return null;
  return stampExpiry(at, settings.expiryMonths, settings.expiryBasis !== undefined);
}

function projectedCard(card: CardRow, settings: VisitStampSettings, ordinal: number, progress: number, status: 'open' | 'full' | 'closed', at: string): VisitStampIssuedCard {
  const seriesId = stampSeriesId(card);
  return {
    cardId: seriesId,
    editionId: card.id,
    issuedCardId: `projected:${seriesId}:${ordinal}`,
    ordinal,
    progress,
    slotCount: settings.slotCount!,
    balance: progress,
    expiresAt: projectedExpiry(settings, progress, at),
    issuedAt: at,
    status,
    revision: 0,
    rewardGroups: emptyMilestoneRewardGroups(settings, progress),
  };
}

export interface ProjectedLegacyMilestone {
  wallet: VisitStampWallet;
  issues: VisitStampIssuedCard[];
}

/** 未移行の旧カード保持者を、DBへ書き込まずに移行後の値として計算する。 */
export async function projectLegacyMilestoneState(db: D1Database, ctx: StampIssueContext): Promise<ProjectedLegacyMilestone | null> {
  if (ctx.card.reward_rule !== 'balance' || ctx.member.legacy_closed_at) return null;
  const live = await latestStampCard(db, ctx.card.id, ctx.member.tenant_id);
  if (live.reward_rule !== 'milestone') return null;

  const stored = await db
    .prepare('SELECT balance,earned_total,expires_at FROM visit_stamp_wallets WHERE card_id=? AND friend_id=?')
    .bind(ctx.card.id, ctx.member.friend_id)
    .first<{ balance: number; earned_total: number; expires_at: string | null }>();
  const legacyCorrectionBalance = (await stampLegacyFunds(db, ctx)).reduce((n, row) => n + row.available, 0);
  const expired = !!(stored?.expires_at && Date.parse(stored.expires_at) <= Date.now());
  let remaining = expired ? 0 : Math.max(0, stored?.balance ?? 0);

  const now = new Date().toISOString();
  let currentCard = live;
  let currentSeries = stampSeriesId(live);
  let goals = ctx.member.completed_goals;
  let ordinal = 1;
  const closedNewestFirst: VisitStampIssuedCard[] = [];
  let totalClosed = 0;
  const seen = new Set<string>();

  for (let step = 0; step < 64 && remaining > 0; step++) {
    const settings = JSON.parse(currentCard.settings_json) as VisitStampSettings;
    const slotCount = settings.slotCount!;
    if (remaining <= slotCount) break;

    if (settings.completion !== 'next_card' || !settings.nextCardId) {
      const fullCount = Math.floor((remaining - 1) / slotCount);
      const start = ordinal;
      for (let o = start + fullCount - 1; o >= Math.max(start, start + fullCount - 21) && closedNewestFirst.length < 21; o--) {
        closedNewestFirst.push(projectedCard(currentCard, settings, o, slotCount, 'closed', now));
      }
      totalClosed += fullCount;
      ordinal += fullCount;
      remaining -= fullCount * slotCount;
      break;
    }

    closedNewestFirst.unshift(projectedCard(currentCard, settings, ordinal, slotCount, 'closed', now));
    if (closedNewestFirst.length > 21) closedNewestFirst.length = 21;
    totalClosed += 1;
    remaining -= slotCount;
    goals += 1;

    if (goals >= (settings.upgradeAfterGoals ?? 1)) {
      const nextLatest = await latestStampCard(db, settings.nextCardId, currentCard.tenant_id);
      const nextSeries = stampSeriesId(nextLatest);
      if (!nextLatest.active || nextLatest.reward_rule !== 'milestone' || seen.has(nextSeries)) {
        remaining = slotCount;
        closedNewestFirst.shift();
        totalClosed -= 1;
        break;
      }
      seen.add(currentSeries);
      currentCard = nextLatest;
      currentSeries = nextSeries;
      goals = 0;
      ordinal = 1;
      const nextSettings = JSON.parse(currentCard.settings_json) as VisitStampSettings;
      remaining += nextSettings.receiptBonus ?? 0;
    } else {
      ordinal += 1;
    }
  }

  const finalSettings = JSON.parse(currentCard.settings_json) as VisitStampSettings;
  const finalSlotCount = finalSettings.slotCount!;
  const progress = Math.min(remaining, finalSlotCount);
  const status: 'open' | 'full' = progress === finalSlotCount ? 'full' : 'open';
  const currentProjected = projectedCard(currentCard, finalSettings, ordinal, progress, status, now);
  const previousCards = closedNewestFirst.slice(0, 20);

  return {
    wallet: {
      cardId: currentSeries,
      friendId: ctx.member.friend_id ?? ctx.holder.friendId,
      balance: progress,
      earnedTotal: stored?.earned_total ?? 0,
      expiresAt: currentProjected.expiresAt,
      legacyCorrectionBalance,
      rewardRule: 'milestone',
      editionId: currentCard.id,
      progress,
      slotCount: finalSlotCount,
      ordinal,
      issuedStatus: status,
      memberRevision: ctx.member.revision,
      rewardGroups: currentProjected.rewardGroups,
      previousCards,
      hasMorePreviousCards: totalClosed > 20,
    },
    issues: [currentProjected, ...previousCards],
  };
}
