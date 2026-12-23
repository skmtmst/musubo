'use client'

import { requiredText } from '@/lib/form-requirement'
const FIELD_REQUIREMENTS = {
  input_startDate: requiredText("はじめの日を入れてください。"),
  input_endDate: requiredText("おわりの日を入れてください。"),
}

import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Phone } from 'lucide-react'
import type { RestaurantClosure, RestaurantClosureInput, RestaurantClosureKind, RestaurantClosurePreview } from '@line-crm/shared'
import Button from '@/components/shared/button'
import Checkbox from '@/components/shared/checkbox'
import DateField from '@/components/shared/date-field'
import Dialog, { DialogColumns } from '@/components/shared/dialog'
import Notice from '@/components/shared/notice'
import Radio from '@/components/shared/radio'
import SegmentedControl from '@/components/shared/segmented'
import TimeField from '@/components/shared/time-field-v8'
import { Field, FieldError, OptionalBadge } from '@/components/shared/form-controls'
import { TextField } from '@/components/shared/text-field'
import { ApiError, describeSaveFailure } from '@/lib/api'
import { restaurantGoogleApi } from '@/lib/restaurant-google-api'
import { restaurantTestApi, type RestaurantReservation, type RestaurantTable } from '@/lib/restaurant-test-api'
import {
  KIND_LABEL, KIND_ORDER, clock, conflictsOf, dayOfIso, dayShort, emptyInput, inputError, inputOf, overlapMessage, overlapping, sourceLabel,
} from './format'
import styles from './closures.module.css'
import { describeApiFailure, permissionDeniedMessage, withPermissionFailure } from '@/components/shared/api-error-message'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import { formatNumber } from '@/lib/format'
import { withHonorific } from '@line-crm/shared'


/*
 * ★V8 臨時休業・貸切を足す／変える窓（提案 E-10 ）。
 *
 * 種類 → はじめの日〜おわりの日 → 時間（終日／時間帯だけ）→ 閉じる卓（全部／選ぶ）→ メモ
 * → 重なる予約（保存しても取り消さない・1件ずつ「LINE で連絡する」）→ 他の予約サイトと Google。
 * 入力が変わるたびに少し待って preview を呼び、重なる予約を出す。保存は予約を取り消さず、お客さまへ送信もしない。
 * 動きは BEHAVIOR.md。
 */

export type ClosureDialogTarget = { mode: 'add'; day: string } | { mode: 'edit'; closure: RestaurantClosure }

type Row = { id: string; startsAt: string; guestCount: number; customerName: string; source: string; friendId: string | null; phone: string | null; contacted: boolean }

type PreviewState = { rows: Row[]; waitlist: number; contacted: number; overlap: string; snapshot?: string }

const RESERVATION_UNCONFIRMED_MESSAGE = '予約を確認できませんでした。読み直してからもう一度お試しください。'

export type ClosureSaved = { closure: RestaurantClosure; reservations: number; google: 'made' | 'failed' | 'skipped' }

function rowsFromPreview(preview: RestaurantClosurePreview, known: RestaurantReservation[]): Row[] {
  return preview.reservations.map((r) => ({
    id: r.id, startsAt: r.startsAt, guestCount: r.guestCount, customerName: r.customerName, source: r.entryPoint === 'other' ? 'other' : r.source,
    friendId: r.isLineFriend ? r.friendId : null,
    phone: r.customerPhone ?? known.find((k) => k.id === r.id)?.customer_phone ?? null,
    contacted: r.contacted === true,
  }))
}

function rowsFromLedger(rows: RestaurantReservation[]): Row[] {
  return rows.map((r) => ({ id: r.id, startsAt: r.starts_at, guestCount: r.guest_count, customerName: r.customer_name, source: r.entry_point === 'other' ? 'other' : r.source, friendId: null, phone: r.customer_phone, contacted: false }))
}

function saveMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'closure_overlap') return overlapMessage(conflictsOf(error.data))
    if (error.code === 'confirmation_changed') return '予約が変わりました。閉じて最新の予約を確認してください。'
    if (error.code === 'version_conflict') return 'ほかの人が先に変えました。閉じて、読み直してからもう一度変えてください。'
    if (error.status === 403) return permissionDeniedMessage('store')
  }
  return withPermissionFailure(error, describeSaveFailure(error), 'store')
}

export default function ClosureDialog({
  target, accountId, storeId, timezone, today, tables, reservations, media, mediaStatus = 'ready', canGoogle, googleStatus = 'ready', onClose, onSaved,
}: {
  /** null のとき閉じている。 */
  target: ClosureDialogTarget | null
  accountId: string
  storeId: string
  timezone: string
  today: string
  tables: RestaurantTable[]
  /** 画面が読んだ予約（電話番号を出す・変える窓で重なる予約を数える）。 */
  reservations: RestaurantReservation[]
  /** 閉じる知らせを出す媒体（店が「予約が入ったら閉じる」を選んだ媒体）。 */
  media: Array<{ code: string; name: string }>
  /** 予約サイトの読み込み状態。本当に無い・読み込み中・失敗を言い分ける。 */
  mediaStatus?: 'loading' | 'error' | 'ready'
  /** Google の営業時間の案を作れる人（owner・admin）か。 */
  canGoogle: boolean
  /** Google の営業時間の読み込み状態。読み込み中・失敗は押せない形にして案を作らない。 */
  googleStatus?: 'loading' | 'error' | 'none' | 'ready'
  onClose: () => void
  onSaved: (result: ClosureSaved) => void
}) {
  const saveErrors = useSaveFormErrors()
  const mediaErrorId = useId()
  const open = target !== null
  const editing = target?.mode === 'edit' ? target.closure : null
  const initialOf = (currentTarget: ClosureDialogTarget | null) =>
    currentTarget ? (currentTarget.mode === 'edit' ? inputOf(currentTarget.closure) : emptyInput(storeId, currentTarget.day)) : emptyInput(storeId, today)
  const [syncedTarget, setSyncedTarget] = useState<ClosureDialogTarget | null>(target)
  const [input, setInput] = useState<RestaurantClosureInput>(() => initialOf(target))
  const [pickTables, setPickTables] = useState(() => {
    const initial = initialOf(target)
    return initial.tableIds !== undefined && initial.tableIds.length > 0
  })
  const [google, setGoogle] = useState(() => target?.mode === 'add')
  const [preview, setPreview] = useState<PreviewState | null>(null)
  const [previewFailed, setPreviewFailed] = useState(false)
  const [previewError, setPreviewError] = useState('')
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewAttempt, setPreviewAttempt] = useState(0)
  const previewLoadingRef = useRef(false)
  const initialPreviewDoneRef = useRef(false)
  const inFlightPreviewRef = useRef<{ scopeKey: string; promise: Promise<PreviewState | null> } | null>(null)
  const latestRef = useRef({ input, pickTables, reservations, mediaStatus, mediaCount: media.length })
  latestRef.current = { input, pickTables, reservations, mediaStatus, mediaCount: media.length }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const seq = useRef(0)
  const formRef = useRef<HTMLDivElement>(null)
  const [fieldErrors, setFieldErrors] = useState<{ start?: string; end?: string; time?: string; tables?: string }>({})

  const active = useMemo(() => tables.filter((t) => t.is_active), [tables])
  const seats = active.reduce((sum, t) => sum + t.max_capacity, 0)

  /* 開くたびに入力を作り直す（足す＝押した日、変える＝その記録）。 */
  useEffect(() => {
    setSyncedTarget(target)
    if (!target) return
    const next = target.mode === 'edit' ? inputOf(target.closure) : emptyInput(storeId, target.day)
    setInput(next)
    setPickTables(next.tableIds !== undefined && next.tableIds.length > 0)
    setGoogle(target.mode === 'add')
    setPreview(null)
    setPreviewFailed(false)
    setPreviewError('')
    setPreviewLoading(false)
    setPreviewAttempt(0)
    previewLoadingRef.current = false
    initialPreviewDoneRef.current = false
    inFlightPreviewRef.current = null
    setError(''); setFieldErrors({})
  }, [target, storeId])

  const targetReady = open && syncedTarget === target
  const problem = inputError(input, today)
  const effectiveTableIds = useMemo(() => (pickTables ? (input.tableIds ?? []) : []), [pickTables, input.tableIds])
  const partial = effectiveTableIds.length > 0
  const effectiveNotifyMedia = mediaStatus === 'ready' && media.length > 0 ? input.notifyMedia !== false : false
  const mediaCodesKey = useMemo(() => media.map((m) => m.code).sort().join(','), [media])
  const previewScopeKey = useMemo(() => JSON.stringify([
    accountId,
    input.storeId,
    input.startDate,
    input.endDate,
    input.allDay,
    input.allDay ? null : input.startTime,
    input.allDay ? null : input.endTime,
    input.kind,
    effectiveNotifyMedia,
    mediaStatus === 'ready',
    mediaCodesKey,
    effectiveTableIds,
    editing?.id ?? null,
  ]), [accountId, input.storeId, input.startDate, input.endDate, input.allDay, input.startTime, input.endTime, input.kind, effectiveNotifyMedia, mediaStatus, mediaCodesKey, effectiveTableIds, editing?.id])

  const executePreview = (id: number, scopeKey: string): Promise<PreviewState | null> => {
    const current = latestRef.current
    const currentTables = current.pickTables ? (current.input.tableIds ?? []) : []
    const payload: RestaurantClosureInput & { excludeId?: string } = {
      ...current.input,
      tableIds: currentTables,
      memo: current.input.memo?.trim() || null,
      notifyMedia: current.mediaStatus === 'ready' && current.mediaCount > 0 ? current.input.notifyMedia !== false : false,
      ...(editing ? { excludeId: editing.id } : {}),
    }
    previewLoadingRef.current = true
    setPreviewLoading(true)
    const fallback = () => rowsFromLedger(overlapping({ ...current.input, tableIds: currentTables }, current.reservations, timezone))
    const promise = Promise.resolve(restaurantTestApi.previewClosure(accountId, payload))
      .then((res): PreviewState | null => {
        if (id !== seq.current) return null
        if (!res?.data) throw new Error('preview_unavailable')
        previewLoadingRef.current = false
        if (inFlightPreviewRef.current?.scopeKey === scopeKey) inFlightPreviewRef.current = null
        setPreviewLoading(false)
        setPreviewFailed(false)
        setPreviewError('')
        setError((prev) => (prev === RESERVATION_UNCONFIRMED_MESSAGE ? '' : prev))
        const conflicts = res.data.conflicts ?? []
        const nextPreview: PreviewState = {
          rows: rowsFromPreview(res.data, latestRef.current.reservations),
          waitlist: res.data.waitlistCount,
          contacted: res.data.contactedCount ?? 0,
          overlap: conflicts.length > 0 ? overlapMessage(conflicts) : '',
          snapshot: res.data.confirmationSnapshot,
        }
        setPreview(nextPreview)
        return nextPreview
      })
      .catch((caught): PreviewState | null => {
        if (id !== seq.current) return null
        previewLoadingRef.current = false
        if (inFlightPreviewRef.current?.scopeKey === scopeKey) inFlightPreviewRef.current = null
        setPreviewLoading(false)
        const overlap = caught instanceof ApiError && caught.code === 'closure_overlap' ? overlapMessage(conflictsOf(caught.data)) : ''
        if (overlap) {
          setPreviewFailed(false)
          setPreviewError('')
        } else {
          setPreviewFailed(true)
          setPreviewError(describeApiFailure(caught, '重なる予約の確認'))
        }
        const nextPreview: PreviewState = { rows: fallback(), waitlist: 0, contacted: 0, overlap }
        setPreview(nextPreview)
        return nextPreview
      })
    inFlightPreviewRef.current = { scopeKey, promise }
    return promise
  }

  /*
   * 重なる予約。preview の口（電話番号・LINE の友だちか・連絡済みも返る）。
   * 変える窓は自分自身を除く（excludeId）。メモ以外の条件（日時・卓・種類・他サイト通知）が変わったとき再確認し、
   * メモだけの入力では確認済みのスナップショットを破棄しない。
   */
  useEffect(() => {
    if (!targetReady || problem || !accountId) {
      seq.current += 1
      previewLoadingRef.current = false
      inFlightPreviewRef.current = null
      setPreview(null)
      setPreviewFailed(false)
      setPreviewError('')
      setPreviewLoading(false)
      return
    }
    setPreview(null)
    setPreviewFailed(false)
    setPreviewError('')
    const id = ++seq.current
    const run = () => {
      if (mediaStatus === 'ready') initialPreviewDoneRef.current = true
      void executePreview(id, previewScopeKey)
    }
    if (!initialPreviewDoneRef.current || previewAttempt > 0) {
      run()
      return () => { if (seq.current === id) seq.current += 1; previewLoadingRef.current = false }
    }
    const timer = setTimeout(run, 300)
    return () => { clearTimeout(timer); if (seq.current === id) seq.current += 1; previewLoadingRef.current = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetReady, problem, accountId, previewScopeKey, timezone, previewAttempt])

  const retryPreview = () => {
    if (previewLoadingRef.current) return
    setError('')
    setPreviewAttempt((n) => n + 1)
  }

  const set = (patch: Partial<RestaurantClosureInput>, nextPickTables = pickTables) => {
    setInput((current) => {
      const next = { ...current, ...patch }
      const currentTables = pickTables ? (current.tableIds ?? []) : []
      const nextTables = nextPickTables ? (next.tableIds ?? []) : []
      const currentNotify = mediaStatus === 'ready' && media.length > 0 ? current.notifyMedia !== false : false
      const nextNotify = mediaStatus === 'ready' && media.length > 0 ? next.notifyMedia !== false : false
      const scopeChanged =
        current.storeId !== next.storeId
        || current.startDate !== next.startDate
        || current.endDate !== next.endDate
        || current.allDay !== next.allDay
        || (current.allDay ? null : current.startTime) !== (next.allDay ? null : next.startTime)
        || (current.allDay ? null : current.endTime) !== (next.allDay ? null : next.endTime)
        || current.kind !== next.kind
        || currentNotify !== nextNotify
        || currentTables.length !== nextTables.length
        || currentTables.some((id, index) => id !== nextTables[index])
      if (scopeChanged) {
        seq.current += 1
        previewLoadingRef.current = false
        inFlightPreviewRef.current = null
        setPreview(null)
        setPreviewFailed(false)
        setPreviewError('')
        setPreviewLoading(false)
        setPreviewAttempt(0)
      }
      return next
    })
    setError('')
    setFieldErrors({})
  }

  const mediaUnavailable = mediaStatus !== 'ready'
  const mediaUnavailableReason = mediaStatus === 'loading'
    ? '予約サイトを読み込んでいます。読み込みが終わるまで保存できません。'
    : mediaStatus === 'error'
      ? '予約サイトを読み込めなかったため、いまは保存できません。閉じて再読み込みしてからお試しください。'
      : undefined

  const save = async () => {
    const errors: typeof fieldErrors = {}
    if ((FIELD_REQUIREMENTS.input_startDate.check(input.startDate) !== null) || input.startDate < today) errors.start = problem
    else if ((FIELD_REQUIREMENTS.input_endDate.check(input.endDate) !== null) || input.endDate < input.startDate) errors.end = problem
    else if (problem) errors.time = problem
    if (pickTables && !partial) errors.tables = '閉じる卓を1つ以上選んでください。'
    setFieldErrors(errors)
    if (Object.keys(errors).length) {
      requestAnimationFrame(() => { const field = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]'); field?.focus(); field?.scrollIntoView?.({ block: 'center' }) })
      return
    }
    if (mediaUnavailable) { setError(mediaUnavailableReason ?? '予約サイトを確認できませんでした。閉じて再読み込みしてからもう一度お試しください。'); return }
    if (previewFailed) { setError(RESERVATION_UNCONFIRMED_MESSAGE); return }
    setBusy(true); setError('')
    try {
      let confirmed = preview
      if (!confirmed?.snapshot) {
        const activePromise = inFlightPreviewRef.current?.scopeKey === previewScopeKey
          ? inFlightPreviewRef.current.promise
          : executePreview(++seq.current, previewScopeKey)
        confirmed = await activePromise
        if (!confirmed?.snapshot) {
          setError(confirmed?.overlap || RESERVATION_UNCONFIRMED_MESSAGE)
          return
        }
        if (confirmed.overlap) {
          setError(confirmed.overlap)
          return
        }
        if (confirmed.rows.length > 0) {
          setError('重なる予約を確認してから、もう一度押してください。')
          return
        }
      }
      const body: RestaurantClosureInput = { ...input, tableIds: pickTables ? input.tableIds : [], memo: input.memo?.trim() || null, notifyMedia: mediaStatus === 'ready' && media.length > 0 ? input.notifyMedia !== false : false, expectedSnapshot: confirmed.snapshot }
      const res = editing
        ? await restaurantTestApi.updateClosure(accountId, editing.id, { ...body, expectedVersion: editing.version })
        : await restaurantTestApi.createClosure(accountId, body)
      const saved = res.data.closure
      let googleResult: ClosureSaved['google'] = 'skipped'
      if (google && canGoogle && googleStatus === 'ready' && !partial && !editing) {
        try {
          await restaurantGoogleApi.proposeClosureHours(accountId, saved.id, saved.version, saved.kind === 'private_event')
          googleResult = 'made'
        } catch (saveFailure) {
          saveErrors.capture(saveFailure)
          googleResult = 'failed'
        }
      }
      onSaved({ closure: saved, reservations: res.data.reservations.length, google: googleResult })
    } catch (caught) {
      const fieldFailure = saveErrors.capture(caught)

      { if (!fieldFailure)

      setError(saveMessage(caught)) }
    } finally {
      setBusy(false)
    }
  }

  const days = input.startDate === input.endDate ? 'この日' : 'この期間'
  const rows = preview?.rows ?? []
  const mediaNames = media.map((m) => m.name).join('・')
  const googleDisabled = partial || googleStatus !== 'ready'
  const googleDisabledReason = partial
    ? '卓を選んだ貸切は、Google では店全体の休みになるので案を作りません。'
    : googleStatus === 'loading'
      ? 'Google の営業時間を読み込んでいます。読み込みが終わるまで選べません。'
      : googleStatus === 'error'
        ? 'Google の営業時間を読み込めなかったため、いまは選べません。'
        : undefined

  return (
    <SaveErrorScope errors={saveErrors}><Dialog
      open={open}
      designNode="nVvXy"
      designWidth={960}
      contentLayout="form"
      designHeaderPadding="20px 24px 0"
      footerAlign="center"
      title={editing ? '臨時休業・貸切を変える' : '臨時休業・貸切を足す'}
      description="閉じた日・時間帯は LINE から予約できなくなります"
      busy={busy}
      confirmDisabled={mediaUnavailable}
      confirmDisabledReason={mediaUnavailableReason}
      error={error || undefined}
      confirmLabel={editing ? '変更を保存' : days === 'この日' ? 'この日を閉じる' : 'この期間を閉じる'}
      onConfirm={() => save()}
      onCancel={onClose}
    >
      <div ref={formRef}>
        <DialogColumns summary={
          <div className={styles.form}>
            <div className={styles.field}>
              <span className={styles.label} id="e10-kind">種類</span>
              <SaveErrorField names={["kind", "input.kind", "google"]}><SegmentedControl<RestaurantClosureKind>
                aria-label="種類"
                className={styles.kinds}
                options={KIND_ORDER.map((kind) => ({ value: kind, label: KIND_LABEL[kind] }))}
                value={input.kind}
                onChange={(kind) => { set({ kind }); if (!editing) setGoogle(kind !== 'private_event') }}
              /></SaveErrorField>
            </div>

            <Field label="はじめの日" htmlFor="e10-start" error={fieldErrors.start} requirement={FIELD_REQUIREMENTS.input_startDate}>
              <SaveErrorField names={["startDate", "input.startDate", "start_date", "input.start_date"]}><DateField
                id="e10-start"
                aria-label="はじめの日"
                invalid={Boolean(fieldErrors.start)}
                value={input.startDate}
                min={today}
                onChange={(value) => set({ startDate: value, endDate: input.endDate < value ? value : input.endDate })}
              /></SaveErrorField>
            </Field>

            <Field label="おわりの日" htmlFor="e10-end" error={fieldErrors.end} requirement={FIELD_REQUIREMENTS.input_endDate}>
              <SaveErrorField names={["endDate", "input.endDate", "end_date", "input.end_date"]}><DateField id="e10-end" aria-label="おわりの日" invalid={Boolean(fieldErrors.end)} value={input.endDate} min={input.startDate || today} onChange={(value) => set({ endDate: value })} /></SaveErrorField>
            </Field>

            <Field label="時間" error={fieldErrors.time}>
              <div role="radiogroup" aria-label="時間">
                <div className={styles.choices}>
                  <SaveErrorField names={["e10-time", "allDay", "input.allDay"]}><Radio name="e10-time" checked={input.allDay} onChange={() => set({ allDay: true, startTime: null, endTime: null })}>終日</Radio></SaveErrorField>
                  <SaveErrorField names={["e10-time"]}><Radio name="e10-time" checked={!input.allDay} onChange={() => set({ allDay: false, startTime: input.startTime ?? '18:00', endTime: input.endTime ?? '22:00' })}>
                    時間帯だけ（例：18:00〜22:00）
                  </Radio></SaveErrorField>
                </div>
                {!input.allDay ? (
                  <div className={styles.times}>
                    <SaveErrorField names={["startTime", "input.startTime", "start_time", "input.start_time"]}><TimeField aria-label="閉じる時間の始まり" invalid={Boolean(fieldErrors.time)} minuteStep={30} size="field" value={input.startTime ?? ''} onChange={(value) => set({ startTime: value })} /></SaveErrorField>
                    <span className={styles.wave} aria-hidden="true">〜</span>
                    <SaveErrorField names={["endTime", "input.endTime", "end_time", "input.end_time"]}><TimeField aria-label="閉じる時間の終わり" invalid={Boolean(fieldErrors.time)} allowEndOfDay minuteStep={30} size="field" value={input.endTime ?? ''} onChange={(value) => set({ endTime: value })} /></SaveErrorField>
                  </div>
                ) : null}
              </div>
            </Field>

            <Field label="閉じる卓" error={fieldErrors.tables}>
              <div role="radiogroup" aria-label="閉じる卓" aria-invalid={Boolean(fieldErrors.tables)} tabIndex={-1}>
                <div className={styles.choices}>
                  <SaveErrorField names={["e10-tables", "pickTables"]}><Radio name="e10-tables" checked={!pickTables} onChange={() => { setPickTables(false); set({ tableIds: [] }, false) }}>
                    {`全部の卓（${active.length}卓・${seats}席）`}
                  </Radio></SaveErrorField>
                  <SaveErrorField names={["e10-tables", "pickTables"]}><Radio name="e10-tables" checked={pickTables} onChange={() => { setPickTables(true); set({}, true) }}>卓を選ぶ（貸切の一部など）</Radio></SaveErrorField>
                </div>
                {pickTables ? (
                  <div className={styles.tablePicks}>
                    {active.map((t, saveFieldIndex) => (
                      <SaveErrorField names={[`active.${saveFieldIndex}.id`, "id", "t.id"]} key={t.id}><Checkbox
                        key={t.id}
                        checked={(input.tableIds ?? []).includes(t.id)}
                        onCheckedChange={(on) => set({ tableIds: on ? [...(input.tableIds ?? []), t.id] : (input.tableIds ?? []).filter((id) => id !== t.id) })}
                      >
                        {`${t.code}（${t.max_capacity}席）`}
                      </Checkbox></SaveErrorField>
                    ))}
                  </div>
                ) : null}
              </div>
            </Field>

            <Field label="メモ"><SaveErrorField names={["memo", "input.memo"]}><TextField value={input.memo ?? ''} maxLength={200} placeholder="例：設備点検のため" onChange={(event) => set({ memo: event.target.value })} /></SaveErrorField></Field>

            <div className={styles.field}>
              <span className={styles.label}>他の予約サイトと Google</span>
              <div className={styles.checks}>
                {mediaStatus === 'loading' ? (
                  <p className={styles.hint} aria-live="polite">予約サイトを読み込んでいます。</p>
                ) : mediaStatus === 'error' ? (
                  <FieldError id={mediaErrorId}>予約サイトを読み込めませんでした。閉じて再読み込みしてから確かめてください。</FieldError>
                ) : media.length > 0 ? (
                  <SaveErrorField names={["notifyMedia", "input.notifyMedia", "notify_media", "input.notify_media"]}><Checkbox
                    checked={input.notifyMedia !== false}
                    onCheckedChange={(on) => set({ notifyMedia: on })}
                    description={input.notifyMedia === false ? '知らせを出しません。他の予約サイトの枠は、それぞれの管理画面で閉じてください。' : undefined}
                  >
                    {`${mediaNames}に「閉じる知らせ」を出す（媒体ごとに［閉じた］を押す）`}
                  </Checkbox></SaveErrorField>
                ) : (
                  <p className={styles.hint}>閉じる知らせを出す予約サイトはありません（予約経路の連携で選べます）。</p>
                )}
                {canGoogle && googleStatus !== 'none' && !editing ? (
                  <SaveErrorField names={["google"]}><Checkbox
                    checked={google && !googleDisabled}
                    disabled={googleDisabled}
                    disabledReason={googleDisabledReason}
                    onCheckedChange={setGoogle}
                  >
                    Google の営業時間にも臨時休業を入れる案を作る
                  </Checkbox></SaveErrorField>
                ) : null}
              </div>
            </div>
          </div>
        }>
          <div className={styles.form}>
            {problem ? null : preview === null ? (
              <p className={styles.hint} aria-live="polite">{`${days}の予約を調べています。`}</p>
            ) : (
              <>
                {previewFailed ? (
                  <Notice tone="danger" action={<Button onClick={retryPreview} disabled={previewLoading} busy={previewLoading}>もう一度読み込む</Button>}>
                    {previewError ? `重なる予約を確認できませんでした（${previewError}）。確認できるまで保存できません。` : '重なる予約を確認できませんでした。確認できるまで保存できません。'}
                  </Notice>
                ) : null}
                {preview.overlap ? (
                  <p className={styles.overlap} role="alert">{preview.overlap}</p>
                ) : null}
                {rows.length > 0 ? (
                  <div className={styles.affected} data-affected="">
                    <p className={styles.affectedTitle}>
                      <AlertTriangle size={16} aria-hidden="true" />
                      {`${days}の予約が ${formatNumber(rows.length)} 件あります（保存しても取り消しません${editing && preview.contacted > 0 ? `・連絡済み ${preview.contacted} 件` : ''}）`}
                    </p>
                    <div className={styles.affectedList} role="region" aria-label="影響する予約" tabIndex={0}>
                      {rows.map((row) => (
                        <div key={row.id} className={styles.affectedRow}>
                          <span className={styles.affectedTime}>{input.startDate === input.endDate ? clock(row.startsAt, timezone) : `${dayShort(dayOfIso(row.startsAt, timezone))} ${clock(row.startsAt, timezone)}`}</span>
                          <span className={styles.affectedName} title={row.customerName}>{`${withHonorific(row.customerName, 'さま', { space: true })}・${row.guestCount}名`}</span>
                          <span className={styles.route}>{sourceLabel(row.source, media)}</span>
                          {row.contacted && row.friendId ? (
                            <Button variant="text" data-contacted="" href={`/chats?friend=${encodeURIComponent(row.friendId)}`}>連絡済み（会話を見る）</Button>
                          ) : row.friendId ? (
                            <Button href={`/chats?friend=${encodeURIComponent(row.friendId)}`}>LINE で連絡する</Button>
                          ) : (
                            <Button variant="text" href={`/restaurant-test/reservations?date=${dayOfIso(row.startsAt, timezone)}`}>
                              <Phone size={16} aria-hidden="true" />{row.phone ? `電話で連絡（${row.phone}）` : '電話で連絡（番号は予約台帳）'}
                            </Button>
                          )}
                        </div>
                      ))}
                    </div>
                    {preview.waitlist > 0 ? <p className={styles.hint}>{`キャンセル待ちの ${preview.waitlist} 件には、閉じた時間帯の空きを案内しません。`}</p> : null}
                  </div>
                ) : !previewFailed ? (
                  <p className={styles.hint}>{`${days}の予約はありません。`}</p>
                ) : null}
              </>
            )}


          </div>
        </DialogColumns>
      </div>
    </Dialog></SaveErrorScope>
  )
}
