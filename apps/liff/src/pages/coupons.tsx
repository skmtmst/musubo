import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { CustomerCoupon, CustomerCouponList } from '@line-crm/shared';
import { api } from '../lib/api.js';
import { LiffApiError } from '../lib/api-error.js';
import LiffLookScope from '../components/liff-look-scope.js';
import LiffHeader from '../components/ui/liff-header.js';
import Badge from '../components/ui/badge.js';
import Card from '../components/ui/card.js';
import Button from '../components/ui/button/index.js';
import BottomBar from '../components/ui/bottom-bar.js';
import ConfirmDialog from '../components/ui/confirm-dialog.js';
import { LiffInput } from '../components/forms/controls.js';
import SegmentedControl from '../components/ui/segmented-control.js';
import Icon from '../components/ui/icon.js';
import LoadingView from '../components/loading-view.js';
import LoadErrorView from '../components/load-error-view.js';

/**
 * お客さまのクーポン（Pen クーポン独立_v01 の 2-2〜2-9）。
 * 一覧 → 詳細 → 確認 → 使用済み。出すのは、その公式アカウントで本人が受け取った分だけ（サーバが決める）。
 * 押しただけでは使用済みにならない。確認の窓のあとだけ記録する。
 */

const USE_REASONS = new Set(['このクーポンは使えません', 'クーポンの設定を確認してください', 'まだクーポンの利用期間ではありません', 'クーポンの期限が切れています', 'このクーポンは使える回数に達しています']);
const PARTIAL_MESSAGE = 'クーポンの使用を記録しました。使用後の処理に失敗したため、お店に確認してください';
function couponUseError(error: unknown): string {
  if (error instanceof LiffApiError && (error.status === 409 || error.status === 404) && USE_REASONS.has(error.message)) return error.message;
  if (error instanceof LiffApiError && error.status === 401) return '使用結果を確認できませんでした。お店の方と確認し、LINEから画面を開き直してください。';
  return '使用結果を確認できませんでした。お店の方と確認してから、もう一度お試しください。';
}
const requestId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `r-${Date.now()}-${Math.random().toString(36).slice(2)}`);
const clock = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const stamp = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: false });
/** 「12/4 13:20」（日本時間）。読めない値は出さない。 */
export function usedAtLabel(value: string | null): string {
  const time = value ? new Date(value) : null;
  return time && Number.isFinite(time.getTime()) ? stamp.format(time) : '';
}

/** 一覧の札。期限まで3日以内は赤、当日は「今日まで」。色だけにせず文字で出す。 */
export function couponDeadlineNote(coupon: CustomerCoupon): { label: string; urgent: boolean } | null {
  if (coupon.state === 'used') return { label: '使用済み', urgent: false };
  if (coupon.state === 'expired') return { label: '期限切れ', urgent: false };
  if (coupon.state === 'upcoming') return null;
  if (coupon.daysLeft <= 0) return { label: '今日まで', urgent: true };
  return coupon.daysLeft <= 3 ? { label: `あと${coupon.daysLeft}日`, urgent: true } : null;
}
export function couponLine(coupon: CustomerCoupon): string {
  if (coupon.state === 'upcoming') return `${coupon.startShort} から使えます`;
  if (coupon.state === 'used') { const at = usedAtLabel(coupon.lastUsedAt); return at ? `${at} に使用` : coupon.periodShort; }
  return coupon.periodShort;
}

function CouponRow({ coupon, onOpen }: { coupon: CustomerCoupon; onOpen: () => void }) {
  const badge = couponDeadlineNote(coupon), past = coupon.state === 'used' || coupon.state === 'expired';
  return <li>
    <Card className="overflow-hidden">
      <Button variant="plain" onClick={onOpen} className="flex min-h-[44px] w-full items-center gap-3 p-3 text-left">
        {coupon.imageUrl ? <img src={coupon.imageUrl} alt="" className={`h-[88px] w-[88px] shrink-0 rounded-lg object-cover ${past ? 'opacity-50' : ''}`} /> : null}
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          {badge ? <Badge size="md" tone={badge.urgent ? 'urgent' : 'neutral'}>{badge.label}</Badge> : null}
          <span className="line-clamp-2 text-sm font-bold break-words text-ink">{coupon.title}</span>
          {coupon.benefit ? <span className={`text-base font-bold ${past ? 'text-liff-sub' : 'text-liff-primary'}`}>{coupon.benefit}</span> : null}
          <span className="text-xs text-liff-sub">{couponLine(coupon)}</span>
        </span>
        <Icon name="chevron-right" className="h-4 w-4 shrink-0 text-liff-idle" />
      </Button>
    </Card>
  </li>;
}

function CouponListView({ onOpen }: { onOpen: (id: string) => void }) {
  const [list, setList] = useState<CustomerCouponList | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [tab, setTab] = useState<'usable' | 'past'>('usable');
  useEffect(() => {
    let current = true;
    setFailed(false);
    api.coupons.list().then((value) => { if (current) setList(value); }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [attempt]);
  const rows = list ? list[tab] : [];
  return <>
    <LiffHeader title="クーポン" />
    <main className="mx-auto w-full max-w-md space-y-3 px-4 pt-4 pb-10">
      {failed ? <LoadErrorView message="クーポンを読み込めませんでした" onRetry={() => setAttempt((n) => n + 1)} /> : !list ? <LoadingView /> : (
        <SegmentedControl label="クーポンの種類" value={tab} onChange={setTab}
          choices={[{ value: 'usable', label: `使える ${list.usable.length}` }, { value: 'past', label: `使用済み・期限切れ ${list.past.length}` }]}>
          {rows.length ? <ul className="mt-3 space-y-3">{rows.map((coupon) => <CouponRow key={coupon.id} coupon={coupon} onOpen={() => onOpen(coupon.id)} />)}</ul>
            : <div className="mt-10 space-y-2 text-center">
              <p className="text-base font-bold text-ink">{tab === 'usable' ? '使えるクーポンはありません' : '使用済み・期限切れのクーポンはありません'}</p>
              {tab === 'usable' ? <p className="text-sm text-liff-sub">新しいクーポンが届くと、ここに表示されます。</p> : null}
            </div>}
        </SegmentedControl>
      )}
    </main>
  </>;
}

function Field({ label, children }: { label: string; children: string }) {
  return <div className="flex gap-3 border-t border-liff-line py-3 text-sm">
    <dt className="w-24 shrink-0 text-liff-sub">{label}</dt>
    <dd className="min-w-0 flex-1 break-words whitespace-pre-wrap text-ink">{children}</dd>
  </div>;
}

/** 開いている間だけ1秒ごとに進む今の時刻。画面を写した画像の使い回しを見分けるため。 */
function LiveClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const timer = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(timer); }, []);
  return <p className="liff-num flex items-center justify-center gap-1.5 text-xl font-bold text-ink"><Icon name="clock" className="h-5 w-5" />いま {clock.format(now)}</p>;
}

function CouponDetailView({ id, onBack }: { id: string; onBack: () => void }) {
  const [coupon, setCoupon] = useState<CustomerCoupon | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'missing' | 'failed'>('loading');
  const [attempt, setAttempt] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const [staffConfirmed, setStaffConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [justUsed, setJustUsed] = useState<{ at: string; note: string } | null>(null);
  const pending = useRef<string | null>(null);
  const saving = useRef(false);
  useEffect(() => {
    let current = true;
    setState('loading'); setCoupon(null); setJustUsed(null); setConfirm(false); setStaffConfirmed(false); setError(''); pending.current = null;
    api.coupons.detail(id).then((value) => { if (current) { setCoupon(value); setState('ready'); } })
      .catch((e) => { if (current) setState(e instanceof LiffApiError && e.status === 404 ? 'missing' : 'failed'); });
    return () => { current = false; };
  }, [id, attempt]);
  const use = useCallback(async () => {
    if (!coupon || !staffConfirmed || saving.current || justUsed) return;
    saving.current = true; setBusy(true); setError('');
    pending.current ??= requestId();
    try {
      const result = await api.coupons.use(coupon.id, pending.current);
      pending.current = null;
      if (result.coupon) setCoupon(result.coupon);
      setJustUsed({ at: usedAtLabel(result.usedAt) || usedAtLabel(new Date().toISOString()), note: result.message === PARTIAL_MESSAGE ? PARTIAL_MESSAGE : '' });
      setConfirm(false);
    } catch (e) {
      setError(couponUseError(e));
    } finally { saving.current = false; setBusy(false); }
  }, [coupon, staffConfirmed, justUsed]);
  const canUse = coupon?.state === 'usable' && !justUsed;
  const reason = !coupon || justUsed ? '' : coupon.state === 'used' ? `このクーポンは使用済みです${usedAtLabel(coupon.lastUsedAt) ? `（${usedAtLabel(coupon.lastUsedAt)} に使用）` : ''}`
    : coupon.state === 'expired' ? 'クーポンの期限が切れています' : coupon.state === 'upcoming' ? `${coupon.startShort} から使えます` : '';
  return <>
    <LiffHeader title="クーポン" onBack={onBack} backLabel="クーポンの一覧へ戻る" />
    <main className="mx-auto w-full max-w-md space-y-4 px-4 pt-4 pb-44">
      {state === 'loading' ? <LoadingView /> : state === 'failed' ? <LoadErrorView message="クーポンを読み込めませんでした" onRetry={() => setAttempt((n) => n + 1)} />
        : state === 'missing' || !coupon ? <p role="status" className="pt-10 text-center text-base font-bold text-ink">このクーポンは使えません</p> : <>
          {justUsed ? <div role="status" className="space-y-2 rounded-(--liff-radius) bg-liff-ok-bg p-4 text-center">
            <Icon name="circle-check" className="mx-auto h-7 w-7 text-liff-primary" />
            <p className="text-lg font-bold text-liff-primary">使用済みにしました</p>
            <p className="liff-num text-sm text-liff-sub">{justUsed.at} に使用</p>
            <LiveClock />
            {justUsed.note ? <p className="text-sm text-ink">{justUsed.note}</p> : null}
          </div> : reason ? <p role="status" className="rounded-(--liff-radius) bg-liff-chip p-3 text-center text-sm font-bold text-liff-sub">{reason}</p> : null}
          {coupon.imageUrl ? <img src={coupon.imageUrl} alt="" className={`aspect-square w-full rounded-(--liff-radius) object-cover ${coupon.state === 'used' || coupon.state === 'expired' ? 'opacity-50' : ''}`} /> : null}
          <div className="space-y-2">
            <div className="flex flex-wrap gap-1.5">
              {coupon.kindLabel ? <Badge size="md" tone="neutral">{coupon.kindLabel}</Badge> : null}
              <Badge size="md" tone="neutral">{coupon.countLabel}</Badge>
            </div>
            <h2 className="text-lg font-bold break-words text-ink">{coupon.title}</h2>
            {coupon.beforePrice ? <p className="liff-num text-sm text-liff-sub line-through">{coupon.beforePrice}</p> : null}
            {coupon.benefit ? <p className="text-2xl font-bold text-liff-primary">{coupon.benefit}</p> : null}
            {coupon.remainingUses === null && coupon.usedCount > 0 ? <p className="text-sm text-liff-sub">{coupon.usedCount}回使用しました</p> : null}
            {coupon.remainingUses !== null && coupon.usedCount > 0 && coupon.remainingUses > 0 ? <p className="text-sm text-liff-sub">{coupon.usedCount}回使用しました（あと{coupon.remainingUses}回）</p> : null}
          </div>
          <dl className="border-b border-liff-line">
            {coupon.conditions ? <Field label="利用条件">{coupon.conditions}</Field> : null}
            <Field label="有効期限">{coupon.periodLong}</Field>
            {coupon.code ? <Field label="クーポンコード">{coupon.code}</Field> : null}
          </dl>
          {coupon.instructions ? <section className="space-y-1">
            <h2 className="text-sm font-bold text-ink">利用ガイド</h2>
            <p className="text-sm break-words whitespace-pre-wrap text-liff-sub">{coupon.instructions}</p>
          </section> : null}
        </>}
    </main>
    {canUse ? <BottomBar>
      <p className="text-center text-xs text-liff-sub">お店の方の前で押してください</p>
      <Button onClick={() => { setError(''); setStaffConfirmed(false); setConfirm(true); }}>使用済みにする</Button>
    </BottomBar> : null}
    <ConfirmDialog open={confirm} title="使用済みにしますか？" description="お店の方に確認してから押してください。使用済みにすると元に戻せません。"
      confirmLabel="使用を確定する" cancelLabel="閉じる" confirmDisabled={!staffConfirmed} busy={busy} error={error || undefined}
      onConfirm={() => void use()} onCancel={() => { if (!busy) { setConfirm(false); setStaffConfirmed(false); setError(''); } }}>
      <label className="mt-4 flex min-h-11 items-center gap-3 text-sm text-ink">
        <LiffInput type="checkbox" checked={staffConfirmed} disabled={busy} onChange={(event) => setStaffConfirmed(event.target.checked)} />
        お店の方に確認しました
      </label>
    </ConfirmDialog>
  </>;
}

export default function Coupons() {
  const [search, setSearch] = useSearchParams();
  const couponId = search.get('couponId');
  const open = (id: string | null) => setSearch((current) => {
    const next = new URLSearchParams(current);
    if (id) next.set('couponId', id); else next.delete('couponId');
    return next;
  });
  return <LiffLookScope className="min-h-screen bg-canvas">
    {couponId ? <CouponDetailView id={couponId} onBack={() => open(null)} /> : <CouponListView onOpen={open} />}
  </LiffLookScope>;
}
