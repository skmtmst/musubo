'use client'
import { getApiErrorCode } from '@/lib/api'
import { requestUnsavedAction } from '@/lib/unsaved-action'

import { Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import { useSearchParams } from 'next/navigation'
import { eventsApi, type EventBookingSummary, type EventLifecycleStatus } from '@/lib/api'
import { useAccount } from '@/contexts/account-context'
import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome'
import { DetailPage } from '@/components/templates'
import Button from '@/components/shared/button'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import OperationTargetSummary from '@/components/shared/operation-target-summary'
import FormSection from '@/components/shared/form-section'
import { Field } from '@/components/shared/form-controls'
import { TextArea } from '@/components/shared/text-field'
import KpiBand from '@/components/shared/kpi-band'
import KpiCard from '@/components/shared/kpi-card'
import { KpiValueMotionProvider } from '@/components/shared/kpi-value-motion'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import StatusBadge from '@/components/shared/status-badge'
import type { ActionMenuItem } from '@/components/shared/action-menu'
import { RowMenu } from '@/components/shared/row-actions'
import TargetMissing from '@/components/shared/target-missing'
import EventForm from '@/v8/events/edit-form'
import { useBookingRequests } from './booking-requests'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import { PaymentSideCard, PaymentUnconnectedSideCard } from '@/v8/booking-payments/public/menu-payment/index'
import styles from './edit.module.css'


const NEXT_LIFECYCLE: Record<EventLifecycleStatus, Array<{ to: EventLifecycleStatus; label: string; needsReason: boolean }>> = {
  draft: [{ to: 'published', label: '公開する', needsReason: false }],
  published: [
    { to: 'paused', label: '一時停止する', needsReason: true },
    { to: 'ended', label: 'イベントを終了する', needsReason: false },
    { to: 'cancelled', label: '中止する', needsReason: true },
  ],
  paused: [
    { to: 'published', label: '再開する', needsReason: false },
    { to: 'ended', label: 'イベントを終了する', needsReason: false },
    { to: 'cancelled', label: '中止する', needsReason: true },
  ],
  ended: [], cancelled: [],
}
const LABELS: Record<EventLifecycleStatus, string> = {
  draft: '下書き', published: '公開中', paused: '一時停止', ended: '終了', cancelled: '中止',
}

export type PublishedSlotState = 'upcoming' | 'ongoing' | 'ended' | 'unscheduled'

export type PublishedSlotAnalysis = {
  state: PublishedSlotState
  hasInvalidEndTime: boolean
}

type LifecycleSlot = { is_active?: number | null; starts_at?: string | null; ends_at?: string | null }

const SLOT_STATE_REFRESH_MS = 60_000
const INVALID_END_TIME_NOTICE = '終了日時が正しくない予約枠があります。日時を確かめてください。'

/**
 * 公開中イベントの有効な予約枠から、いまの開催段階と終了日時の不備を判定する。
 * これから受け付けられる枠があるかは Worker の受付条件（有効かつ開始日時が未来）にそろえ、
 * 終了日時が無い・開始日時以前になっている有効枠があるときは注意を出せるよう記録する。
 */
export function analyzePublishedEventSlots(
  items: ReadonlyArray<LifecycleSlot>,
  nowMs = Date.now(),
): PublishedSlotAnalysis {
  let validCount = 0
  let hasOngoing = false
  let hasUpcoming = false
  let hasInvalidEndTime = false
  for (const slot of items) {
    if (slot.is_active !== 1) continue
    const startMs = typeof slot.starts_at === 'string' ? Date.parse(slot.starts_at) : Number.NaN
    if (!Number.isFinite(startMs)) continue
    const endMs = typeof slot.ends_at === 'string' ? Date.parse(slot.ends_at) : Number.NaN
    const hasValidEnd = Number.isFinite(endMs) && startMs < endMs
    if (!hasValidEnd) hasInvalidEndTime = true
    if (startMs > nowMs) {
      hasUpcoming = true
    } else if (hasValidEnd && nowMs < endMs) {
      hasOngoing = true
    }
    if (hasValidEnd) validCount += 1
  }
  const state: PublishedSlotState = hasOngoing
    ? 'ongoing'
    : hasUpcoming
      ? 'upcoming'
      : validCount > 0 && !hasInvalidEndTime
        ? 'ended'
        : 'unscheduled'
  return { state, hasInvalidEndTime }
}

function isIrreversibleLifecycle(to: EventLifecycleStatus | undefined): boolean {
  return to === 'ended' || to === 'cancelled'
}

function BookingStatus({ accountId, eventId, refreshKey }: { accountId: string; eventId: string; refreshKey: number }) {
  const [summary, setSummary] = useState<EventBookingSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [reloadSeq, setReloadSeq] = useState(0)
  const requests = useBookingRequests(JSON.stringify([accountId, eventId, refreshKey, reloadSeq]))
  useEffect(() => {
    const request = requests.start('status', true)
    if (!request) return
    setLoading(true); setLoadError(false); setSummary(null)
    void Promise.allSettled([
      eventsApi.getBookingSummary(accountId, eventId),
    ]).then(([counts]) => {
      if (!request.isCurrent()) return
      if (counts.status === 'fulfilled') setSummary(counts.value)
      setLoadError(counts.status === 'rejected')
      setLoading(false)
    }).finally(() => { request.finish() })
  }, [accountId, eventId, requests])
  return <>
    {loadError ? <Notice tone="warn" message="一部を読み込めませんでした。読み込めなかった数は「—」で表示しています。"
      action={<Button onClick={() => setReloadSeq((value) => value + 1)}>読み直す</Button>} /> : null}
    <KpiBand>
      {/* 分数は一つの文字列で出し、桁ごとの回転には渡さない。隣の件数の動きは保つ。 */}
      <KpiValueMotionProvider scope={null}>
        <KpiCard title="予約 / 定員" value={summary?.confirmedSeats ?? summary?.confirmed} valueText={!loading && summary ? `${summary.confirmedSeats ?? summary.confirmed ?? '—'} / ${summary.totalCapacity ?? '—'}` : undefined} unit="人" detail={null} loading={loading} />
      </KpiValueMotionProvider>
      <KpiCard title="承認待ち" value={summary?.requested} unit="件" detail="申請した時点から席を使います" loading={loading} />
      <KpiCard title="キャンセル待ち" value={summary?.waitlist} unit="件" detail="空きが出たら順に案内します" loading={loading} />
      <KpiCard title="キャンセル" value={summary?.cancelled} unit="件" detail="申込の履歴は残ります" loading={loading} />
    </KpiBand>
  </>
}

export function LifecycleSection({
  accountId,
  eventId,
  onChanged,
  onInvalidEndTimeChange,
  moreItems = [],
  children,
}: {
  accountId: string
  eventId: string
  onChanged: () => void
  onInvalidEndTimeChange?: (hasInvalid: boolean) => void
  /** 見出しの「…」へ一緒に入れる操作。公開状態を読めない間も出す。 */
  moreItems?: ActionMenuItem[]
  /** 公開状態の操作と「…」の間に置く操作。 */
  children?: ReactNode
}) {
  const saveErrors = useSaveFormErrors()
  const [lifecycle, setLifecycle] = useState<EventLifecycleStatus | null>(null)
  const [slots, setSlots] = useState<ReadonlyArray<LifecycleSlot> | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [loadFailed, setLoadFailed] = useState(false)
  const [loadSeq, setLoadSeq] = useState(0)
  const [slotsSeq, setSlotsSeq] = useState(0)
  const [slotsFailed, setSlotsFailed] = useState(false)
  const [pending, setPending] = useState<(typeof NEXT_LIFECYCLE)['draft'][number] | null>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const idempotencyKeyRef = useRef(crypto.randomUUID())
  const requests = useBookingRequests(JSON.stringify([accountId, eventId]))
  useEffect(() => {
    const request = requests.start('lifecycle', true)
    if (!request) return
    setLifecycle(null); setLoadFailed(false)
    void eventsApi.getEvent(accountId, eventId).then(detail => {
      if (request.isCurrent()) setLifecycle(detail.lifecycle_status ?? (detail.is_published === 1 ? 'published' : 'draft'))
    }).catch(() => { if (request.isCurrent()) setLoadFailed(true) }).finally(() => { request.finish() })
  }, [accountId, eventId, loadSeq, requests])
  useEffect(() => {
    const request = requests.start('lifecycle-slots', true)
    if (!request) return
    setSlots(null); setSlotsFailed(false)
    void eventsApi.listSlots(accountId, eventId).then(({ items }) => {
      if (request.isCurrent()) {
        setSlots(items)
        setNowMs(Date.now())
      }
    }).catch(() => { if (request.isCurrent()) setSlotsFailed(true) }).finally(() => { request.finish() })
  }, [accountId, eventId, slotsSeq, requests])
  useEffect(() => {
    if (lifecycle !== 'published' || !slots) return
    const refresh = () => setNowMs(Date.now())
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    const timer = window.setInterval(refresh, SLOT_STATE_REFRESH_MS)
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', refresh)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('focus', refresh)
    }
  }, [lifecycle, slots])
  async function runSwitch() {
    if (!pending || busy || (pending.needsReason && reason.trim() === '')) return
    const request = requests.start('switch')
    if (!request) return
    setBusy(true); setError('')
    try {
      const result = await eventsApi.setEventLifecycle(accountId, eventId, {
        to: pending.to, reason: reason.trim() || undefined, idempotency_key: idempotencyKeyRef.current,
      })
      if (!request.isCurrent()) return
      idempotencyKeyRef.current = crypto.randomUUID()
      setLifecycle(result.lifecycle_status); setPending(null); setReason('')
      onChanged()
    } catch (failure) {
      if (!request.isCurrent()) return
      saveErrors.capture(failure)
      const code = getApiErrorCode(failure)
      setError(code === 'lifecycle_transition_invalid'
        ? 'いまの状態からは変えられません。開き直して最新の状態で、もう一度お試しください。'
        : '変えられませんでした。時間をおいて、もう一度お試しください。')
    } finally { if (request.isCurrent()) setBusy(false); request.finish() }
  }
  const slotAnalysis = slots ? analyzePublishedEventSlots(slots, nowMs) : null
  const slotState = slotAnalysis?.state ?? null
  const waitingForSlots = lifecycle === 'published' && slotState === null
  const hasInvalidEndTime = lifecycle === 'published' && Boolean(slotAnalysis?.hasInvalidEndTime)
  useEffect(() => {
    onInvalidEndTimeChange?.(hasInvalidEndTime)
  }, [hasInvalidEndTime, onInvalidEndTimeChange])
  const lifecycleDisplay = waitingForSlots || !lifecycle
    ? null
    : lifecycle === 'published'
      ? slotState === 'ended'
        ? { label: '開催終了', tone: 'neutral' as const }
        : slotState === 'ongoing'
          ? { label: '開催中', tone: 'success' as const }
          : slotState === 'unscheduled'
            ? { label: '日時未登録', tone: 'caution' as const }
            : { label: LABELS.published, tone: 'success' as const }
      : { label: LABELS[lifecycle], tone: 'neutral' as const }
  const actions = lifecycle && !waitingForSlots ? NEXT_LIFECYCLE[lifecycle] : []
  const choose = (option: (typeof NEXT_LIFECYCLE)['draft'][number]) => requestUnsavedAction(() => { setReason(''); setError(''); setPending(option) })
  const menuItems: ActionMenuItem[] = [
    ...moreItems,
    ...actions.slice(1).map(option => ({ id: option.to, label: option.label, tone: isIrreversibleLifecycle(option.to) ? 'danger' as const : undefined, disabled: busy, onSelect: () => choose(option) })),
  ]
  const pendingDestructive = isIrreversibleLifecycle(pending?.to)
  return <SaveErrorScope errors={saveErrors}><span className={styles.lifecycle}>
    {waitingForSlots ? slotsFailed ? <Notice tone="warn" action={<Button onClick={() => setSlotsSeq(value => value + 1)}>予約枠を読み直す</Button>}>予約枠を読み込めないため、公開状態を確認できません。</Notice> : <span role="status">予約枠を確認しています…</span> : null}
    {lifecycleDisplay ? <StatusBadge tone={lifecycleDisplay.tone}>{lifecycleDisplay.label}</StatusBadge> : null}
    {actions[0] ? <Button variant={isIrreversibleLifecycle(actions[0].to) ? 'danger-outline' : 'secondary'} disabled={busy} onClick={() => choose(actions[0])}>{actions[0].label}</Button> : null}
    {!onInvalidEndTimeChange && hasInvalidEndTime ? <Notice tone="warn" role="status">{INVALID_END_TIME_NOTICE}</Notice> : null}
    {lifecycle === null ? loadFailed ? <><Notice tone="danger" message="公開の状態を読み込めませんでした。" /><Button onClick={() => setLoadSeq((value) => value + 1)}>読み直す</Button></> : <span role="status">状態を読み込んでいます…</span> : null}
    {children}
    {menuItems.length > 0 ? <RowMenu label="イベントのその他の操作" items={menuItems} /> : null}
    <ConfirmDialog open={pending !== null} title={pending?.to === 'ended' ? 'このイベントを終了しますか？' : `このイベントを${pending?.label ?? '変える'}？`}
      description={pending?.to === 'cancelled' ? '中止にすると申込の受付は止まり、申込の履歴は残ります。元に戻すことはできません。' : pending?.to === 'paused' ? '一時停止中はお客様の画面から申込ができなくなります。申込の履歴は残ります。' : pending?.to === 'ended' ? 'イベントを終了すると、お客さまの画面から消え、今後のお申し込みを受け付けなくなります。申込の履歴は残りますが、元に戻すことはできません。' : '状態を変えます。'}
      destructive={pendingDestructive} confirmIcon={pendingDestructive ? false : undefined} confirmLabel={pending?.label ?? '変更する'} busy={busy} error={error}
      confirmDisabled={Boolean(pending?.needsReason && reason.trim() === '')} onConfirm={runSwitch}
      onCancel={() => { if (!busy) { setPending(null); setReason(''); setError('') } }}>
      <OperationTargetSummary accounts={[{ id: accountId }]} />
      {pending?.needsReason ? <Field label="理由（必須・変更の記録に残ります）" required><SaveErrorField names={["reason"]}><TextArea value={reason} onChange={(event) => setReason(event.target.value)} rows={2} placeholder="例：台風のため今週の受付を止めます" /></SaveErrorField></Field> : null}
    </ConfirmDialog>
  </span></SaveErrorScope>
}

function EditEntry() {
  const id = useSearchParams().get('id')
  const { selectedAccountId } = useAccount()
  const [statusSeq, setStatusSeq] = useState(0)
  const [hasInvalidSlotEndTime, setHasInvalidSlotEndTime] = useState(false)
  const [name, setName] = useState<string | null>(null)
  usePageTitle(name || 'イベントの編集')
  usePageCrumbs([{ label: 'イベント予約', href: '/events' }])
  useEffect(() => {
    let active = true
    setName(null)
    if (selectedAccountId && id) void eventsApi.getEvent(selectedAccountId, id).then(detail => { if (active) setName(detail.name || null) }).catch(() => {})
    return () => { active = false }
  }, [selectedAccountId, id])
  if (!id) return <TargetMissing kind="unspecified" title="編集するイベントが指定されていません" description="一覧から、編集するイベントを選び直してください。" backHref="/events" backLabel="イベント一覧へ戻る" />
  if (!selectedAccountId) return <ListState kind="empty" title="アカウントを選択してください。" />
  const scope = JSON.stringify([selectedAccountId, id])
  return <DetailPage title={name || 'イベントの編集'}
    help={<>イベント・クラスの中身と予約枠、公開、お支払いの方法を決めます。</>}
    summary={<div className={styles.side}>
      <PaymentUnconnectedSideCard unit="イベント" saved />
      <PaymentSideCard title="キャンセルと返金">開始前のキャンセルの期限までの取り消しは自動で返金します。過ぎた取り消しは返金しません（予約設定 › 予約のルール）。</PaymentSideCard>
    </div>}
    layout="record-detail" separators="none" summaryLabel="お支払いの説明" summaryPreview={{ label: "お支払いの説明を見る", title: "お支払いの説明" }}
    actions={<LifecycleSection key={scope} accountId={selectedAccountId} eventId={id} onChanged={() => setStatusSeq((value) => value + 1)} onInvalidEndTimeChange={setHasInvalidSlotEndTime}
      moreItems={[
        { id: 'preview', label: 'お客様表示を確認', external: false, href: `/events/preview?id=${encodeURIComponent(id)}` },
        { id: 'bookings', label: '申込の一覧を見る', external: false, href: `/events/bookings?id=${encodeURIComponent(id)}` },
      ]}><Button variant="text" href={`/events/change-review?id=${encodeURIComponent(id)}`}>変更の影響を確認</Button></LifecycleSection>}
    stats={<BookingStatus key={scope} accountId={selectedAccountId} eventId={id} refreshKey={statusSeq} />}>
    {hasInvalidSlotEndTime ? <Notice tone="warn" role="status">{INVALID_END_TIME_NOTICE}</Notice> : null}
    <EventForm key={`form:${scope}:${statusSeq}`} accountId={selectedAccountId} eventId={id} beforeSave={<FormSection id="ev-edit-notes" title="気をつけること">
      <p className="text-body">承認制の申込は承認待ちの時点から残席を使います。承認・拒否・期限切れで確定または解放されます。</p>
      <p className="text-body">定員に達するとキャンセル待ちに切り替わります。</p>
      <p className="text-body">公開後に定員を減らしても、すでに確定した申込は取り消されません。</p>
    </FormSection>} />
  </DetailPage>
}

export default function EventEditV8() {
  return <Suspense fallback={<ListState kind="loading" />}><EditEntry /></Suspense>
}
