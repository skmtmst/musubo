import { formatYen } from '@line-crm/shared';
import liff from '@line/liff';
import { TextInput, FieldLabel } from '../components/forms/controls.js';
import { fetchMe, postRegister, postAddLink, fetchOffers, fetchMileage, postEnrollOffer, type AffiliateData, type AffiliateLinkData, type OfferData, type MileageWalletData, type MileageOpportunity } from '../lib/affiliate-profile-api.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { LOAD_FAILED_MESSAGE, SUBMIT_FAILED_MESSAGE, logFailure } from '../lib/user-message.js';
import LoadErrorView from '../components/load-error-view.js';
import LoadingView from '../components/loading-view.js';
import HelpTip from '../components/help-tip.js';
import MileageRewards from '../components/mileage-rewards.js';
import MemberCard from '../components/member-card.js';
import AffiliatePayments from '../components/affiliate-payments.js';
import Button from '../components/ui/button/index.js';
import Card from '../components/ui/card.js';
import Badge from '../components/ui/badge.js';
import LiffHeader from '../components/ui/liff-header.js';
import Icon from '../components/ui/icon.js';
import { copyText, CopyButton } from "../components/affiliate-parts.js"

type State =
  | { phase: 'loading' }
  | { phase: 'not_registered' }
  | { phase: 'registered'; affiliate: AffiliateData; links: AffiliateLinkData[]; offers: OfferData[] }
  | { phase: 'error'; message: string };

const rewardText = (amount: number, miles: number) => {
  const parts = [amount > 0 ? `1件 ${formatYen(amount)}` : '', miles > 0 ? `+${miles.toLocaleString()}マイル` : ''].filter(Boolean);
  return parts.join(' ') || '報酬はこれから決まります';
};

function formatMileageDate(value: string): string {
  const parsed = new Date(value.includes('T') ? value : value.replace(' ', 'T'));
  if (Number.isNaN(parsed.getTime())) return value.slice(0, 10).replaceAll('-', '/');
  return new Intl.DateTimeFormat('ja-JP', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(parsed);
}

function mileageSourceLabel(source: string): string {
  const labels: Record<string, string> = {
    webinar: 'ウェビナー',
    instagram: 'Instagram',
    line: 'LINE',
    line_relationship: 'LINE継続',
    booking: '予約',
    form: 'フォーム',
    stripe: '購入',
    tag: 'タグ',
    tag_referral: '紹介',
    affiliate: '紹介',
    admin: '運営',
  };
  return labels[source] ?? source;
}

/**
 * 貯まったマイル (深い緑の箱)。
 * 使えるマイルを大きく、その下に「これまでに得た」「使った」の2つの箱。
 * 確定待ちは紹介の箱の中へ移した (ReferralCard)。合算の注記はそのまま。
 */
function MileageSummaryCard({ wallet }: { wallet: MileageWalletData }) {
  const { mileage, insights } = wallet;
  return (
    <section aria-label="貯まったマイル" className="flex flex-col gap-3 rounded-2xl bg-liff-deep p-[18px] text-white">
      <p className="text-xs text-liff-deep-sub">{mileage.balanceSource === 'ec' ? '使えるマイル（ECと同期）' : '使えるマイル'}</p>
      <p className="flex items-end gap-1">
        <span className="liff-num text-4xl font-bold tabular-nums">{mileage.available == null ? '—' : mileage.available.toLocaleString()}</span>
        <span className="text-[13px] text-liff-deep-sub">マイル</span>
      </p>
      {mileage.balanceSource === 'ec' && <p className="text-xs text-liff-deep-sub">以下はmusubo側の記録です</p>}
      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1 rounded-xl bg-white/10 p-3">
          <p className="text-[11px] text-liff-deep-sub">これまでに得た</p>
          <p className="liff-num text-xl font-bold tabular-nums">{mileage.lifetimeEarned.toLocaleString()}</p>
        </div>
        <div className="flex flex-col gap-1 rounded-xl bg-white/10 p-3">
          <p className="text-[11px] text-liff-deep-sub">使った</p>
          <p className="liff-num text-xl font-bold tabular-nums">{mileage.spent.toLocaleString()}</p>
        </div>
      </div>

      {insights.accountCount > 1 && (
        <p className="text-xs leading-relaxed text-liff-deep-sub">
          {insights.accountCount}個のLINE公式アカウントで貯めたマイルを合算しています
        </p>
      )}
    </section>
  );
}

/** 1つの取り組みの行。まだの分は行き先へのボタンも出す (動きを残す)。 */
function OpportunityCta({ item, secondary = false }: { item: MileageOpportunity; secondary?: boolean }) {
  return (
    <a
      href={item.url}
      className={
        secondary
          ? 'mt-3 block rounded-lg border border-hairline bg-canvas py-2.5 text-center text-sm font-bold text-ink'
          : 'mt-3 block rounded-lg bg-liff-primary py-3 text-center text-sm font-bold text-white'
      }
    >
      {item.ctaLabel}
    </a>
  );
}

/**
 * 今、マイルを増やせます＋LINEアカウント登録マイル (6-a の下)。
 * ウェビナーの取り組み (進み具合・行き先) と、
 * アカウントごとの登録の様子 (登録済み・確定待ち) を出す。
 */
function MileageOpportunities({ items }: { items: MileageOpportunity[] }) {
  if (items.length === 0) return null;

  const accountItems = items.filter((item) => item.type === 'friend_add');
  const webinarItems = items.filter((item) => item.type === 'webinar');

  return (
    <div className="space-y-5">
      {webinarItems.length > 0 && (
        <section aria-label="今、マイルを増やせます" className="space-y-3">
          <h2 className="px-1 text-sm font-bold text-ink">今、マイルを増やせます</h2>
          <Card className="divide-y divide-hairline px-4 py-1">
            {webinarItems.map((item) => (
              <div key={item.id} className="py-3">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="min-w-0 flex-1 truncate text-sm font-bold text-ink" title={item.title}>
                    {item.title}
                  </h3>
                  <span className="shrink-0 rounded-full bg-ok-bg px-2.5 py-1 text-xs font-bold whitespace-nowrap text-ok-ink tabular-nums">
                    +{item.rewardMiles.toLocaleString()} マイル
                  </span>
                </div>
                {item.description && (
                  <p className="mt-1 text-xs leading-relaxed text-ink-faint">{item.description}</p>
                )}
                {item.progressPercent > 0 && (
                  <div className="mt-2">
                    <div className="mb-1 flex justify-between text-xs text-ink-faint tabular-nums">
                      <span>現在の視聴進捗</span>
                      <span>{item.progressPercent}%</span>
                    </div>
                    <div
                      className="h-1.5 overflow-hidden rounded-full bg-ground"
                      role="progressbar"
                      aria-valuenow={item.progressPercent}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-label={`${item.title}の視聴進捗`}
                    >
                      <span className="block h-full rounded-full bg-liff-primary" style={{ width: `${item.progressPercent}%` }} />
                    </div>
                  </div>
                )}
                <OpportunityCta item={item} secondary />
              </div>
            ))}
          </Card>
        </section>
      )}

      {accountItems.length > 0 && (
        <section aria-label="LINEアカウント登録マイル" className="space-y-3">
          <h2 className="px-1 text-sm font-bold text-ink">LINEアカウント登録マイル</h2>
          <Card className="divide-y divide-hairline px-4 py-1">
            {accountItems.map((item) => (
              <div key={item.id} className="flex items-center justify-between gap-3 py-3">
                <h3 className="min-w-0 flex-1 truncate text-sm text-ink" title={item.title}>
                  {item.title}
                </h3>
                {item.completed ? (
                  item.mileageStatus === 'credited' ? (
                    <Badge tone="confirmed">
                      {`加算済み +${(item.creditedMiles ?? item.rewardMiles).toLocaleString()}`}
                    </Badge>
                  ) : item.mileageStatus === 'pending' ? (
                    <Badge tone="pending">確定待ち</Badge>
                  ) : (
                    <Badge tone="confirmed">登録済み</Badge>
                  )
                ) : (
                  <a
                    href={item.url}
                    className="shrink-0 rounded-full bg-ok-bg px-2.5 py-1 text-xs font-bold whitespace-nowrap text-ok-ink tabular-nums"
                  >
                    +{item.rewardMiles.toLocaleString()} マイル
                  </a>
                )}
              </div>
            ))}
          </Card>
        </section>
      )}
    </div>
  );
}

/** マイル履歴 (6-a の下。開いた一覧で出す)。 */
function MileageHistory({ wallet }: { wallet: MileageWalletData }) {
  const { history } = wallet;
  return (
    <section aria-label="マイルの履歴" className="space-y-3">
      <div className="px-1">
        <h2 className="flex items-center gap-1 text-sm font-bold text-ink">
          {wallet.mileage.balanceSource === 'ec' ? 'musubo側のマイル履歴' : 'マイルの履歴'}
          <HelpTip label="マイル履歴の説明">行動後、定期集計で反映されます。確定待ちは条件の確定待ち、取消は取り消されたものです。</HelpTip>
        </h2>
        <p className="mt-0.5 text-xs text-ink-faint">行動のあと、決まった時間にまとめて反映されます</p>
      </div>
      <Card className="px-4 py-1">
        {history.length === 0 ? (
          <p className="py-6 text-center text-xs leading-relaxed text-ink-faint">
            LINEやウェビナーで行動すると、ここにマイル履歴が表示されます
          </p>
        ) : (
          <ul className="divide-y divide-hairline">
            {history.map((item) => (
              <li key={item.id} className={`flex items-center justify-between gap-3 py-3 ${item.status === 'void' ? 'opacity-50' : ''}`}>
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-ink" title={item.reason}>
                    {item.reason}
                  </p>
                  <p className="mt-0.5 flex items-center gap-2 text-xs text-ink-faint">
                    <span>{formatMileageDate(item.occurredAt)}</span>
                    <span>{mileageSourceLabel(item.source)}</span>
                    {item.status === 'pending' && <Badge tone="pending">確定待ち</Badge>}
                    {item.status === 'void' && <span>取消</span>}
                  </p>
                </div>
                <p
                  className={`shrink-0 text-sm font-bold whitespace-nowrap tabular-nums ${item.amount < 0 ? 'text-ink' : 'text-ok-ink'}`}
                >
                  {item.amount > 0 ? `+${formatYen(item.amount).replace(/^¥/, '')}` : formatYen(item.amount).replace(/^¥/, '')}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </section>
  );
}

/** 紹介の成果の3つの数 (開いた・友だち追加・成果になった)。紹介の箱の中に置く。 */
function ReferralSummary({ links }: { links: AffiliateLinkData[] }) {
  const totals = links.reduce(
    (sum, link) => ({
      clicks: sum.clicks + link.clickCount,
      friendAdds: sum.friendAdds + link.friendAdds,
      approved: sum.approved + link.conversionsApproved,
    }),
    { clicks: 0, friendAdds: 0, approved: 0 },
  );
  const cells = [
    { value: totals.clicks, label: '開いた' },
    { value: totals.friendAdds, label: '友だち追加' },
    { value: totals.approved, label: '成果になった' },
  ];
  return (
    <div aria-label="紹介の成果" role="group" className="grid grid-cols-3 gap-1 py-2">
      {cells.map((c) => (
        <div key={c.label} className="flex flex-col items-center gap-0.5">
          <p className="text-lg font-bold text-ink tabular-nums">{c.value.toLocaleString()}</p>
          <p className="text-[11px] whitespace-nowrap text-ink-secondary">{c.label}</p>
        </div>
      ))}
    </div>
  );
}

/** 箱の中の1行のリンク (V8)。「名前（URL）」とコピー。 */
function CompactLinkRow({ link }: { link: AffiliateLinkData }) {
  const urlRef = useRef<HTMLInputElement>(null);
  const name = link.offerName ?? link.label ?? 'リンク';
  const shortUrl = link.url.replace(/^https?:\/\//, '');
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-[10px] border border-hairline px-2.5 py-2">
      <p className="min-w-0 flex-1 truncate text-xs text-ink" title={`${name}（${link.url}）`}>
        {name}（{shortUrl}）
      </p>
      <CopyButton url={link.url} urlRef={urlRef} compact />
    </div>
  );
}

/** まだ参加していない案件の1行。「名前・リンクを発行する」と参加のボタン。 */
function CompactOfferRow({
  offer,
  onEnrolled,
}: {
  offer: OfferData;
  onEnrolled: (link: AffiliateLinkData) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const enrollCalledRef = useRef(false);

  async function handleEnroll() {
    if (busy || enrollCalledRef.current) return;
    enrollCalledRef.current = true;
    setBusy(true);
    setError(null);
    try {
      onEnrolled(await postEnrollOffer(offer.id));
    } catch (e) {
      logFailure('affiliate-enroll', e);
      const message = e instanceof Error ? e.message : '';
      setError(message.includes('上限に達したため終了') ? message : SUBMIT_FAILED_MESSAGE);
    } finally {
      setBusy(false);
      enrollCalledRef.current = false;
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-[10px] border border-hairline px-2.5 py-2">
      <p className="min-w-0 flex-1 truncate text-xs text-ink" title={offer.name}>
        {offer.name}・リンクを発行する
      </p>
      <Button variant="inline-action"
        type="button"
        onClick={() => void handleEnroll()}
        disabled={busy || offer.halted}
      >
        {busy ? '発行中…' : '発行する'}
      </Button>
      {error && <p className="w-full text-xs font-bold text-danger">{error}</p>}
    </div>
  );
}

/**
 * お友だちを紹介する (★V8  の白い箱)。
 * 説明は最初の案件の説明。主ボタンで紹介のリンクを LINE で送る (送れない端末はコピー)。
 * その下に成果の3つの数・確定待ち・リンクの行。
 */
function ReferralCard({
  links,
  offers,
  pendingMiles,
  ecManaged,
  onEnrolled,
}: {
  links: AffiliateLinkData[];
  offers: OfferData[];
  pendingMiles: number;
  ecManaged: boolean;
  onEnrolled: (link: AffiliateLinkData) => void;
}) {
  const [shareNote, setShareNote] = useState<string | null>(null);
  const lead = offers.find((o) => o.enrolled && o.description) ?? offers.find((o) => o.description);
  // 案件のリンクを先に、案件に結びつかないリンクを後に。
  const ordered = [...links.filter((l) => l.offerId), ...links.filter((l) => !l.offerId)];
  const main = ordered[0];
  const available = offers.filter((o) => !o.enrolled);

  async function share() {
    if (!main) return;
    setShareNote(null);
    try {
      if (liff.isApiAvailable('shareTargetPicker')) {
        await liff.shareTargetPicker([{ type: 'text', text: main.url }]);
        return;
      }
    } catch (e) {
      logFailure('affiliate-share', e);
    }
    // 送る画面を開けない端末では、リンクをコピーして知らせる。
    const ok = await copyText(main.url);
    setShareNote(ok ? 'リンクをコピーしました。トークに貼って送ってください。' : main.url);
  }

  return (
    <section aria-label="お友だちを紹介する" className="flex flex-col gap-2 rounded-(--liff-radius-lg) border border-liff-line p-3.5">
      <h2 className="text-sm font-bold text-ink">お友だちを紹介する</h2>
      {lead?.description && (
        <p className="text-xs leading-[18px] text-liff-sub">{lead.description}</p>
      )}
      {main && (
        <Button variant="primary" onClick={() => void share()}>
          紹介のリンクを送る
        </Button>
      )}
      {shareNote && <p className="text-xs break-all text-ink-secondary">{shareNote}</p>}
      <ReferralSummary links={links} />
      {pendingMiles > 0 && (
        <p className="text-xs font-semibold text-liff-wait-ink">
          確定待ち {pendingMiles.toLocaleString()} マイル（{ecManaged ? 'EC管理のため保留しています' : '成果の確認後に入ります'}）
        </p>
      )}
      {ordered.map((l) => (
        <CompactLinkRow key={l.refCode} link={l} />
      ))}
      {available.map((o) => (
        <CompactOfferRow key={o.id} offer={o} onEnrolled={onEnrolled} />
      ))}
    </section>
  );
}

/**
 * 1本の紹介リンク (案件の中・その他のリンク)。
 * 名前・URL・写しボタン・そのリンクの成果の数を出す。
 */
function LinkRow({ link }: { link: AffiliateLinkData }) {
  const urlRef = useRef<HTMLInputElement>(null);

  return (
    <div className="rounded-lg bg-ground p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1 truncate text-sm font-bold text-ink" title={link.label ?? 'リンク'}>
            <Icon name="link" className="h-3.5 w-3.5 shrink-0 text-ink-faint" />
            {link.label ?? 'リンク'}
          </p>
          <p className="mt-0.5 truncate text-xs text-ink-faint" title={link.url}>
            {link.url}
          </p>
        </div>
        <CopyButton url={link.url} urlRef={urlRef} />
      </div>
      <p className="mt-2 text-xs whitespace-nowrap text-ink-faint tabular-nums">
        開いた {link.clickCount}・友だち追加 {link.friendAdds}・成果 {link.conversionsApproved}・審査中 {link.conversionsPending}
      </p>
    </div>
  );
}

/**
 * 「SNSごとのリンクを発行」の小さな書き足し欄。
 * 案件のカードの中に置き、案件に対してリンクを作る。
 */
function AddOfferLinkForm({
  offerId,
  atLimit,
  onAdded,
}: {
  offerId: string;
  atLimit: boolean;
  onAdded: (link: AffiliateLinkData) => void;
}) {
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleAdd() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const link = await postAddLink(label.trim() || null, offerId);
      onAdded(link);
      setLabel('');
      setOpen(false);
    } catch (e) {
      logFailure('affiliate-add-link', e);
      setError(SUBMIT_FAILED_MESSAGE);
    } finally {
      setBusy(false);
    }
  }

  if (atLimit) {
    return <p className="text-xs font-bold text-danger">リンクの上限（20本）に達しています</p>;
  }

  if (!open) {
    return (
      <Button variant="secondary" onClick={() => setOpen(true)}>
        ＋ SNSごとのリンクを発行する
      </Button>
    );
  }

  return (
    <div className="space-y-2">
      <FieldLabel htmlFor="affiliate-link-label">リンクの名前</FieldLabel>
      <TextInput
        id="affiliate-link-label"
        type="text"
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        placeholder="例：X用、Instagram用"
        disabled={busy}
      />
      {error && <p className="text-xs font-bold text-danger">{error}</p>}
      <div className="flex gap-2">
        <div className="flex-1">
          <Button variant="primary" onClick={handleAdd} disabled={busy}>
            {busy ? '発行中…' : 'リンクを発行する'}
          </Button>
        </div>
        <Button variant="text"
          type="button"
          onClick={() => {
            setOpen(false);
            setError(null);
          }}
          disabled={busy}
        >
          キャンセル
        </Button>
      </div>
    </div>
  );
}

/**
 * 1つの案件のカード。入っている案件はその案件のリンクと書き足し欄、
 * まだの案件は売り文句 (説明・報酬) と参加ボタンを出す。
 */
function OfferCard({
  offer,
  offerLinks,
  atLimit,
  totalLinks,
  showMileageReward,
  onEnrolled,
  onLinkAdded,
}: {
  offer: OfferData;
  offerLinks: AffiliateLinkData[];
  atLimit: boolean;
  totalLinks: number;
  showMileageReward: boolean;
  onEnrolled: (link: AffiliateLinkData) => void;
  onLinkAdded: (link: AffiliateLinkData) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const enrollCalledRef = useRef(false);

  async function handleEnroll() {
    if (busy || enrollCalledRef.current) return;
    enrollCalledRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const link = await postEnrollOffer(offer.id);
      onEnrolled(link);
    } catch (e) {
      logFailure('affiliate-enroll', e);
      // 上限で止まった受付だけ、サーバーの文言をそのまま出す。
      // それ以外の失敗は定型文にする(技術的な文言を出さない)。
      const message = e instanceof Error ? e.message : ''
      setError(message.includes('上限に達したため終了') ? message : SUBMIT_FAILED_MESSAGE);
    } finally {
      setBusy(false);
      enrollCalledRef.current = false;
    }
  }

  return (
    <Card className="space-y-3 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-bold text-ink" title={offer.name}>
            {offer.name}
          </h3>
          {offer.description && (
            <p className="mt-1 text-xs leading-relaxed text-ink-faint">{offer.description}</p>
          )}
        </div>
        <p className="shrink-0 text-xs font-bold whitespace-nowrap text-ok-ink tabular-nums">
          {rewardText(offer.rewardAmount, showMileageReward ? offer.rewardMiles : 0)}
        </p>
      </div>

      {offer.halted ? (
        <p className="text-xs font-bold text-danger">受付は終了しました（上限に達したため）</p>
      ) : offer.totalRemaining != null && offer.totalRemaining > 0 ? (
        <p className="text-xs text-ink-faint tabular-nums">上限まであと{offer.totalRemaining}件</p>
      ) : null}

      {offer.enrolled ? (
        <div className="space-y-2">
          {offerLinks.length > 0 ? (
            offerLinks.map((l) => <LinkRow key={l.refCode} link={l} />)
          ) : (
            <p className="py-1 text-xs text-ink-faint">
              リンクを追加すると紹介を始められます
            </p>
          )}
          <AddOfferLinkForm offerId={offer.id} atLimit={atLimit} onAdded={onLinkAdded} />
          <p className="text-xs text-ink-faint tabular-nums">
            リンクは20本まで作れます（いま{totalLinks}本）
          </p>
        </div>
      ) : (
        <>
          {error && <p className="text-xs font-bold text-danger">{error}</p>}
          <Button variant="primary" onClick={handleEnroll} disabled={busy}>
            {busy ? '参加中…' : 'この案件に参加する'}
          </Button>
        </>
      )}
    </Card>
  );
}

export default function Affiliate() {
  const [state, setState] = useState<State>({ phase: 'loading' });
  const [wallet, setWallet] = useState<MileageWalletData | null>(null);
  const [registerBusy, setRegisterBusy] = useState(false);
  // registerCalledRef guards against a double-tap firing two POSTs while the
  // first is in flight. It is released in `finally` so that a *failed* register
  // can be retried — the button intentionally becomes clickable again on error.
  const registerCalledRef = useRef(false);

  const loadMe = useCallback(async () => {
    setState({ phase: 'loading' });
    try {
      const [result, mileageResult] = await Promise.all([fetchMe(), fetchMileage()]);
      setWallet(mileageResult);
      if (result.registered) {
        const offers = await fetchOffers();
        setState({ phase: 'registered', affiliate: result.affiliate, links: result.links, offers });
      } else {
        setState({ phase: 'not_registered' });
      }
    } catch (e) {
      logFailure('affiliate-load', e);
      setState({ phase: 'error', message: LOAD_FAILED_MESSAGE });
    }
  }, []);

  useEffect(() => {
    void loadMe();
  }, [loadMe]);

  async function handleRegister() {
    if (registerBusy || registerCalledRef.current) return;
    registerCalledRef.current = true;
    setRegisterBusy(true);
    try {
      const data = await postRegister();
      const offers = await fetchOffers();
      setState({ phase: 'registered', affiliate: data.affiliate, links: data.links, offers });
    } catch (e) {
      logFailure('affiliate-register', e);
      setState({ phase: 'error', message: LOAD_FAILED_MESSAGE });
    } finally {
      // Release on both success and failure: success repaints to the registered
      // view (button gone), failure repaints to the error view whose retry path
      // re-runs loadMe → not_registered, so allowing another attempt is correct.
      setRegisterBusy(false);
      registerCalledRef.current = false;
    }
  }

  if (state.phase === 'loading') {
    return (
      <div className="min-h-screen bg-ground">
        <LiffHeader title="マイル・紹介" />
        <div className="mx-auto w-full max-w-md px-4 pt-4">
          <LoadingView />
        </div>
      </div>
    );
  }

  if (state.phase === 'error') {
    return (
      <div className="min-h-screen bg-ground">
        <LiffHeader title="マイル・紹介" />
        <div className="mx-auto w-full max-w-md px-4 pt-4">
          <LoadErrorView message={state.message} onRetry={() => void loadMe()} />
        </div>
      </div>
    );
  }

  if (state.phase === 'not_registered') {
    return (
      <div className="min-h-screen bg-canvas" data-design-node="S3uBl">
        <LiffHeader title="マイル・紹介" />
        <div className="mx-auto w-full max-w-md space-y-5 px-4 pt-3 pb-12">
          <MemberCard />
          {wallet && <MileageSummaryCard wallet={wallet} />}
          {wallet && wallet.mileage.balanceSource === 'musubo' && <MileageOpportunities items={wallet.opportunities} />}
          <Card className="space-y-3 p-4" data-design-node="vqu9B">
            <p className="text-xs text-ink-secondary">紹介者に登録していないとき</p>
            <div>
              <h2 className="text-base font-bold text-ink">{wallet?.mileage.balanceSource === 'musubo' ? 'お友だちを紹介してマイルをもらう' : 'お友だちを紹介する'}</h2>
              <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
                紹介者になると、条件ごとのリンクが使えます。
              </p>
            </div>
            <Button
              variant="primary"
              className="w-full"
              onClick={handleRegister}
              disabled={registerBusy}
            >
              {registerBusy ? '登録中…' : '紹介者になる'}
            </Button>
          </Card>
          {wallet && <MileageRewards onChanged={async () => setWallet(await fetchMileage())} />}
          {wallet && <MileageHistory wallet={wallet} />}
        </div>
      </div>
    );
  }

  // registered
  const { links, offers } = state;
  const atLimit = links.length >= 20;

  // Newest-first from the API; render oldest-first inside each offer so a stable
  // reading order matches issuance order.
  const orderedLinks = [...links].reverse();
  const linksByOffer = new Map<string, AffiliateLinkData[]>();
  const genericLinks: AffiliateLinkData[] = [];
  for (const l of orderedLinks) {
    if (l.offerId) {
      const arr = linksByOffer.get(l.offerId) ?? [];
      arr.push(l);
      linksByOffer.set(l.offerId, arr);
    } else {
      genericLinks.push(l);
    }
  }

  const enrolledOffers = offers.filter((o) => o.enrolled);
  const availableOffers = offers.filter((o) => !o.enrolled);

  function handleOfferEnrolled(newLink: AffiliateLinkData) {
    setState((prev) => {
      if (prev.phase !== 'registered') return prev;
      const updatedOffers = prev.offers.map((o) =>
        o.id === newLink.offerId
          ? { ...o, enrolled: true, refCode: newLink.refCode, url: newLink.url }
          : o,
      );
      return { ...prev, links: [...prev.links, newLink], offers: updatedOffers };
    });
  }

  function handleLinkAdded(newLink: AffiliateLinkData) {
    setState((prev) => {
      if (prev.phase !== 'registered') return prev;
      return { ...prev, links: [...prev.links, newLink] };
    });
  }

  // 並びは ★V8  のとおり「貯まった → お友だちを紹介する → マイルの履歴」。
  // その下に、増やす取り組み・案件ごとのリンクの管理 (SNSごとの発行・数)。
  return (
    <div className="min-h-screen bg-canvas" data-design-node="S3uBl">
      <LiffHeader title="マイル・紹介" />
      <div className="mx-auto flex w-full max-w-md flex-col gap-3.5 p-4 pb-12">

        <MemberCard />
        {wallet && <MileageSummaryCard wallet={wallet} />}

        <ReferralCard
          links={links}
          offers={offers}
          pendingMiles={wallet?.mileage.pending ?? 0}
          ecManaged={wallet?.mileage.balanceSource !== 'musubo'}
          onEnrolled={handleOfferEnrolled}
        />

        {wallet && <MileageRewards onChanged={async () => setWallet(await fetchMileage())} />}
        {wallet && <MileageHistory wallet={wallet} />}

        {wallet && wallet.mileage.balanceSource === 'musubo' && <MileageOpportunities items={wallet.opportunities} />}

        <AffiliatePayments editable={state.affiliate.isActive} />

        {enrolledOffers.length > 0 && (
          <section aria-label="参加中の案件" className="space-y-3">
            <h2 className="px-1 text-xs font-semibold text-ink-faint">参加中の案件</h2>
            {enrolledOffers.map((offer) => (
              <OfferCard
                key={offer.id}
                offer={offer}
                offerLinks={linksByOffer.get(offer.id) ?? []}
                atLimit={atLimit}
                totalLinks={links.length}
                showMileageReward={wallet?.mileage.balanceSource === 'musubo'}
                onEnrolled={handleOfferEnrolled}
                onLinkAdded={handleLinkAdded}
              />
            ))}
          </section>
        )}

        {availableOffers.length > 0 && (
          <section aria-label="参加できる案件" className="space-y-3">
            <h2 className="px-1 text-xs font-semibold text-ink-faint">参加できる案件</h2>
            {availableOffers.map((offer) => (
              <OfferCard
                key={offer.id}
                offer={offer}
                offerLinks={[]}
                atLimit={atLimit}
                totalLinks={links.length}
                showMileageReward={wallet?.mileage.balanceSource === 'musubo'}
                onEnrolled={handleOfferEnrolled}
                onLinkAdded={handleLinkAdded}
              />
            ))}
          </section>
        )}

        {genericLinks.length > 0 && (
          <section aria-label="その他のリンク" className="space-y-3">
            <div className="px-1">
              <h2 className="px-1 text-xs font-semibold text-ink-faint">その他のリンク</h2>
              <p className="mt-0.5 px-1 text-xs text-ink-faint">案件に結びつかない、前から使っているリンク</p>
            </div>
            <Card className="space-y-2 p-3">
              {genericLinks.map((link) => (
                <LinkRow key={link.refCode} link={link} />
              ))}
            </Card>
          </section>
        )}

        {offers.length === 0 && genericLinks.length === 0 && (
          <Card className="p-4 text-center text-sm text-ink-faint">
            現在参加できる案件はありません
          </Card>
        )}
      </div>
    </div>
  );
}
