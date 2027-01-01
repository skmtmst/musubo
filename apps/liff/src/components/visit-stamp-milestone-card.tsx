import type { ReactNode } from 'react';
import type { VisitStampCard, VisitStampIssuedCard, VisitStampRewardGroup, VisitStampRewardRule, VisitStampWallet } from '@line-crm/shared';
import { VISIT_STAMP_TIER_LABELS, visitStampDarkInk } from '@line-crm/shared';
import Badge from './ui/badge.js';
import Button from './ui/button/index.js';
import Icon from './ui/icon.js';
import stampStyles from '../pages/visit-stamps.module.css';
import {
  MILESTONE_FULL_NOTE, MILESTONE_FULL_TITLE, MILESTONE_KEEPS_STAMPS, MILESTONE_LEGACY_NEXT, MILESTONE_LEGACY_TITLE, MILESTONE_NONE_YET, MILESTONE_PENDING, MILESTONE_PENDING_LONG,
  MILESTONE_PICK_FIRST, MILESTONE_QR_NEW_CARD, MILESTONE_QR_PREVIOUS_NOTE, MILESTONE_QR_REACHED_NOTE, MILESTONE_SHOW, milestoneQrOutcome, showBarState,
  canPick, expiryText, groupText, isLegacyUnderMilestone, legacyUseNote, nextGroupText, ordinalText, previousUsableCount, progressText,
  usablePreviousCards, type MilestonePick,
} from '../pages/visit-stamp-milestone.js';

/*
 * 紙のカードと同じ決まり（案A）のカード本体・マスごとの特典・前のカード・満杯・処理中。
 * 今の来店スタンプの画面と同じ部品とクラスだけで組む。数はサーバーの progress と rewardGroups をそのまま出す。
 */

/** 文を「、」「。」の後でだけ折り返す（語の途中で行を変えない）。 */
function Phrases({ text }: { text: string }) {
  return <>{text.split(/(?<=[、。])/).map((part, i) => <span key={i} className="inline-block">{part}</span>)}</>;
}

/**
 * 中央そろえの文。「、」「。」の後でだけ折り返す。
 * 句読点の右の空き（半角ぶん）を一度詰め、同じ行で続くときだけ列の間（column-gap）で戻す。
 * 行の中は普通の空きのまま、行の終わりの句読点だけ空きが消えて、2行目が右へずれて見えない。
 */
function CenteredPhrases({ text }: { text: string }) {
  return <span className="flex flex-wrap justify-center gap-x-[0.5em]">{text.split(/(?<=[、。])/).map((part, i) => {
    const mark = /[、。]$/.test(part) ? part.slice(-1) : '';
    return <span key={i} className="whitespace-nowrap">{mark ? <>{part.slice(0, -1)}<span className="-me-[0.5em]">{mark}</span></> : part}</span>;
  })}</span>;
}

/** マス。使った特典のマスも埋まったまま。特典のマスは同じ個数の選択肢を1つにまとめる。 */
function MilestoneSlots({ progress, slotCount, groups }: { progress: number; slotCount: number; groups: readonly VisitStampRewardGroup[] }) {
  const rewardAt = new Map(groups.map((group) => [group.stamps, group]));
  return (
    <div className={stampStyles.slots} role="list" aria-label={`${slotCount}個中 ${Math.min(progress, slotCount)}個 たまっています`}>
      {Array.from({ length: slotCount }, (_, i) => {
        const n = i + 1;
        const done = n <= progress;
        const group = rewardAt.get(n);
        return (
          <span key={n} role="listitem"
            aria-label={done ? `${n}個目 済み` : group ? `${n}個目 ${group.stamps}個の特典` : `${n}個目`}
            className={`${stampStyles.slot} ${group ? stampStyles.reward : ''} ${done ? stampStyles.done : ''}`}>
            {done ? <Icon name="check" className="h-6 w-6" /> : group ? (
              <>
                <Icon name="gift" className="h-4 w-4" />
                <span className="text-[9px] leading-[14px] font-semibold">{`${n}個`}</span>
              </>
            ) : <span className="liff-num text-[13px] leading-5">{n}</span>}
          </span>
        );
      })}
    </div>
  );
}

/** 1つのマスの特典。選べるものだけ押せる。選択肢が2つ以上なら1つ選ぶ。 */
function RewardGroup({ group, progress, issuedCardId, pick, onPick }: {
  group: VisitStampRewardGroup; progress: number; issuedCardId: string; pick: MilestonePick | null; onPick: (pick: MilestonePick) => void;
}) {
  const text = groupText(group, progress);
  const open = canPick(group);
  return (
    <li className="flex flex-col gap-1.5">
      <p className="flex items-center gap-2 text-[13px] leading-5 font-semibold text-ink">
        <span className="min-w-0 flex-1 truncate">{text.title}</span>
        <span className="shrink-0 font-normal text-liff-sub">{text.note}</span>
      </p>
      <ul className="flex flex-col gap-1.5" aria-label={text.title}>
        {group.rewards.map((reward) => {
          const selected = pick?.issuedCardId === issuedCardId && pick.rewardId === reward.id;
          const elsewhere = reward.storeNames;
          return (
            <li key={reward.id}>
              <Button variant="option" selected={selected} unavailable={!open || !!elsewhere} type="button" disabled={!open || !!elsewhere}
                role="radio" aria-checked={selected} onClick={() => onPick({ issuedCardId, rewardId: reward.id })}>
                <span className="min-w-0 flex-1 truncate">{reward.name}</span>
              </Button>
              {elsewhere ? <p className="pt-1 pl-4 text-[13px] leading-5 text-liff-sub">{`${elsewhere.join('・')}で使えます`}</p> : null}
            </li>
          );
        })}
      </ul>
    </li>
  );
}

/** カードの絵（名前・数・マス・何枚目と期限）。今のカードと QR を読んだ後で同じものを使う。 */
export function MilestoneCardFace({ card, wallet }: { card: VisitStampCard; wallet: VisitStampWallet }) {
  const progress = wallet.progress ?? 0;
  const slotCount = wallet.slotCount ?? 0;
  const groups = wallet.rewardGroups ?? [];
  const ordinal = ordinalText(wallet.ordinal);
  const tint = card.settings.backgroundColor;
  const sub = card.settings.backgroundImageUrl ? { backgroundColor: tint ?? 'var(--color-canvas)' } : undefined;
  return (
    <section className={`${stampStyles.card} text-left`} aria-label={card.name}
      style={tint ? { backgroundColor: tint, color: visitStampDarkInk(tint) ? 'var(--color-ink)' : 'var(--color-canvas)' } : undefined}>
      {card.settings.backgroundImageUrl ? <img className={stampStyles.background} src={card.settings.backgroundImageUrl} alt="" /> : null}
      <div className={stampStyles.content}>
        <div className={stampStyles.title} style={sub}>
          <h2 className="min-w-0 flex-1 truncate text-sm leading-[21px] font-semibold">{card.name}</h2>
          {card.settings.tier ? <Badge tone="neutral">{VISIT_STAMP_TIER_LABELS[card.settings.tier]}</Badge> : null}
          <span className={`${stampStyles.balance} liff-num text-sm leading-[21px] font-bold`} style={tint ? { color: 'inherit' } : undefined}>{progressText(progress, slotCount)}</span>
        </div>
        <MilestoneSlots progress={progress} slotCount={slotCount} groups={groups} />
        {card.settings.instructions ? <p className={stampStyles.instructions} style={sub}>{card.settings.instructions}</p> : null}
        <p className={stampStyles.expiry} style={sub}>{[ordinal, expiryText(wallet.expiresAt)].filter(Boolean).join('・')}</p>
      </div>
    </section>
  );
}

/** ゴールした（満杯）の知らせ。 */
export function MilestoneFullNotice() {
  return (
    <section className="flex flex-col gap-1.5 rounded-2xl bg-liff-ok-bg p-4 text-left outline-[1.5px] outline-liff-primary" aria-label={MILESTONE_FULL_TITLE}>
      <p className="flex items-center gap-2 text-base leading-6 font-semibold text-liff-primary"><Icon name="check" className="h-4 w-4" />{MILESTONE_FULL_TITLE}</p>
      <p className="text-[13px] leading-5 text-ink"><Phrases text={MILESTONE_FULL_NOTE} /></p>
    </section>
  );
}

/**
 * 今のカード。いま使える特典を先に、その下に前のカードで使える特典（previous）、
 * いちばん下にまだ使えない特典・使い終えた特典を置く。
 */
export function MilestoneCard({ card, wallet, pick, onPick, previous, action }: {
  card: VisitStampCard; wallet: VisitStampWallet; pick: MilestonePick | null; onPick: (pick: MilestonePick) => void; previous?: ReactNode; /** カードのすぐ下の操作。 */ action?: ReactNode;
}) {
  const progress = wallet.progress ?? 0;
  const groups = wallet.rewardGroups ?? [];
  const usableGroups = groups.filter(canPick);
  const restGroups = groups.filter((group) => !canPick(group));
  const full = wallet.issuedStatus === 'full';
  const next = nextGroupText(groups, progress);
  return (
    <>
      <MilestoneCardFace card={card} wallet={wallet} />
      {action}
      <p className="flex items-center gap-2 text-[13px] leading-5 text-liff-sub"><Icon name="info" className="h-4 w-4 shrink-0" />{MILESTONE_KEEPS_STAMPS}</p>
      {card.storeNames ? <dl className="flex w-full gap-3 rounded-xl bg-liff-off-bg p-4 text-[13px] leading-5"><dt className="w-14 shrink-0 text-liff-sub">使える店</dt><dd className="min-w-0 flex-1 font-medium text-ink">{card.storeNames.join('・')}</dd></dl> : null}
      {full ? <MilestoneFullNotice /> : null}
      {usableGroups.length > 0 ? (
        <ul className="flex flex-col gap-3" aria-label="使える特典">
          {usableGroups.map((group) => <RewardGroup key={group.stamps} group={group} progress={progress} issuedCardId={wallet.issuedCardId ?? ''} pick={pick} onPick={onPick} />)}
        </ul>
      ) : null}
      {previous}
      {next ? <h2 className="text-[15px] leading-[23px] font-semibold text-ink">{next}</h2> : null}
      {restGroups.length > 0 ? (
        <ul className="flex flex-col gap-3" aria-label="まだ使えない特典・使い終えた特典">
          {restGroups.map((group) => <RewardGroup key={group.stamps} group={group} progress={progress} issuedCardId={wallet.issuedCardId ?? ''} pick={pick} onPick={onPick} />)}
        </ul>
      ) : null}
    </>
  );
}

/** 前のカードの残ったスタンプと使える特典。カードは loadAllPreviousCards で最後まで読んでから渡す。 */
export function MilestonePreviousCards({ cards, pick, onPick }: {
  cards: readonly VisitStampIssuedCard[]; pick: MilestonePick | null; onPick: (pick: MilestonePick) => void;
}) {
  const usable = cards.filter(card => usablePreviousCards([card]).length > 0 || (card.progress > 0 && card.progress < card.slotCount && !['expired', 'revoked'].includes(card.status) && (!card.expiresAt || Date.parse(card.expiresAt) > Date.now())));
  if (usable.length === 0) return null;
  const count = previousUsableCount(cards);
  return (
    <section className="flex flex-col gap-3 border-t border-liff-line pt-4" aria-label="前のカード">
      <h2 className="text-[15px] leading-[23px] font-semibold text-ink">{count > 0 ? `前のカードで使える特典 ${count}件` : '前のカード'}</h2>
      {usable.map((card) => (
        <div key={card.issuedCardId} className="flex flex-col gap-2 rounded-xl bg-liff-off-bg p-4">
          <p className="flex items-center gap-2 text-[13px] leading-5">
            <span className="min-w-0 flex-1 truncate font-semibold text-ink">{ordinalText(card.ordinal) ?? '前のカード'}</span>
            <span className="shrink-0 text-liff-sub">{expiryText(card.expiresAt)}</span>
          </p>
          <p className="text-[13px] leading-5 text-ink">{progressText(card.progress, card.slotCount)}</p>
          {card.rewardGroups.some(canPick) ? <ul className="flex flex-col gap-3" aria-label={`${ordinalText(card.ordinal) ?? '前のカード'}の特典`}>
            {card.rewardGroups.filter(canPick).map((group) => <RewardGroup key={group.stamps} group={group} progress={card.progress} issuedCardId={card.issuedCardId} pick={pick} onPick={onPick} />)}
          </ul> : null}
        </div>
      ))}
    </section>
  );
}

/** 旧ルールのカードを使っている間の案内。 */
export function MilestoneLegacyNotice({ card, wallet, latestRule }: { card: VisitStampCard; wallet: VisitStampWallet; latestRule: VisitStampRewardRule | undefined }) {
  if (!isLegacyUnderMilestone(latestRule, wallet)) return null;
  return (
    <div className="flex items-start gap-2 rounded-(--liff-radius) bg-liff-note px-3 py-2.5 text-[13px] leading-5 text-ink" role="note">
      <Icon name="info" className="mt-0.5 h-4 w-4 shrink-0 text-liff-sat" />
      <p className="flex flex-col gap-0.5"><span className="font-semibold">{MILESTONE_LEGACY_TITLE}</span><span><Phrases text={legacyUseNote(card.settings.rewards)} /></span><span>{MILESTONE_LEGACY_NEXT}</span></p>
    </div>
  );
}

/** 処理中。お客さまの画面は読み直すだけ。何分も続くときは店の人に声をかける案内を足す。 */
export function MilestonePending({ long, busy, onReload }: { long: boolean; busy: boolean; onReload: () => void }) {
  return (
    <section className="flex flex-col items-center gap-3 px-4 pt-12 pb-6 text-center" aria-live="polite">
      <span className="flex h-18 w-18 items-center justify-center rounded-full bg-liff-off-bg text-liff-sub" aria-hidden="true"><Icon name="info" className="h-9 w-9" /></span>
      <p className="w-full text-base leading-6 font-semibold text-ink"><CenteredPhrases text={MILESTONE_PENDING} /></p>
      {long ? <p className="w-full text-[13px] leading-5 text-liff-sub"><CenteredPhrases text={MILESTONE_PENDING_LONG} /></p> : null}
      <Button variant="secondary" className="min-h-12" type="button" disabled={busy} onClick={onReload}>もう一度開く</Button>
    </section>
  );
}

/** 下の帯の中身。使える特典が無ければボタンを出さず、選んでいなければ理由を添える。 */
export function MilestoneShowAction({ pick, wallet, previous, busy, onShow }: {
  pick: MilestonePick | null; wallet: VisitStampWallet; previous: readonly VisitStampIssuedCard[] | undefined; busy: boolean; onShow: () => void;
}) {
  const state = showBarState(pick, wallet.rewardGroups ?? [], previous);
  if (state === 'none') return <p className="text-center text-[13px] leading-5 text-liff-sub">{MILESTONE_NONE_YET}</p>;
  return (
    <>
      {state === 'pick' ? <p id="milestone-show-reason" className="text-center text-[13px] leading-5 text-liff-sub">{MILESTONE_PICK_FIRST}</p> : null}
      <Button variant="stamp-primary" disabled={state === 'pick' || busy} aria-describedby={state === 'pick' ? 'milestone-show-reason' : undefined} onClick={onShow}>
        <Icon name="gift" className="h-4 w-4" />{MILESTONE_SHOW}
      </Button>
    </>
  );
}

/** QR を読んだ後のカード。新しいカードに移った・特典に届いた・ゴールしたを、カードの上下に出す。 */
export function MilestoneQrResult({ card, wallet, awarded }: { card: VisitStampCard; wallet: VisitStampWallet; awarded: number }) {
  const outcome = milestoneQrOutcome(wallet, awarded);
  const next = nextGroupText(wallet.rewardGroups ?? [], wallet.progress ?? 0);
  return (
    <>
      {outcome.newCard ? (
        <div className="flex items-start gap-2 rounded-(--liff-radius) bg-liff-note px-3 py-2.5 text-left text-[13px] leading-5 text-ink" role="note">
          <Icon name="info" className="mt-0.5 h-4 w-4 shrink-0 text-liff-sat" />
          <p className="flex flex-col gap-0.5"><span className="font-semibold"><Phrases text={MILESTONE_QR_NEW_CARD} /></span><span>{MILESTONE_QR_PREVIOUS_NOTE}</span></p>
        </div>
      ) : null}
      <MilestoneCardFace card={card} wallet={wallet} />
      {outcome.full ? <MilestoneFullNotice /> : null}
      {outcome.reached.length > 0 ? (
        <section className="flex flex-col gap-1.5 rounded-2xl bg-liff-ok-bg p-4 text-left outline-[1.5px] outline-liff-primary" aria-label="届いた特典">
          {outcome.reached.map((group) => (
            <p key={group.stamps} className="flex items-center gap-2 text-base leading-6 font-semibold text-liff-primary"><Icon name="gift" className="h-4 w-4" />{`${group.stamps}個の特典に届きました`}</p>
          ))}
          <p className="text-[13px] leading-5 text-ink"><Phrases text={MILESTONE_QR_REACHED_NOTE} /></p>
        </section>
      ) : null}
      {next && !outcome.full ? <strong className="text-sm leading-normal">{next}</strong> : null}
      <p className="flex items-center justify-center gap-2 text-[13px] leading-5 text-liff-sub"><Icon name="info" className="h-4 w-4 shrink-0" />{MILESTONE_KEEPS_STAMPS}</p>
      {card.storeNames ? <dl className="flex w-full gap-3 rounded-xl bg-canvas p-4 text-left text-[13px] leading-5"><dt className="shrink-0 text-liff-sub">使える店</dt><dd className="min-w-0 flex-1 text-ink">{card.storeNames.join('・')}</dd></dl> : null}
    </>
  );
}
