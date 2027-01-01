'use client'
import { compareInstant } from '@/lib/instant-order'
import { normalizePhone, phoneProblem, seatBoardEntry, withHonorific } from '@line-crm/shared';

import { datetimeLocalJstToUtcIso, jstDateTimeLocal, jstCalendar } from '@/lib/jst-datetime'


import { useEffect, useId, useRef, useState } from 'react'
import { Check, Download } from 'lucide-react'
import { Field } from '@/components/shared/form-controls'
import { useFormErrors } from '@/lib/use-form-errors'
import Button from '@/components/shared/button'
import Select from '@/components/shared/select'
import { TextArea, TextField } from '@/components/shared/text-field'
import DateTimeField from '@/components/shared/date-time-field'
import { restaurantTestApi, type RestaurantMenuItem, type RestaurantReservation, type RestaurantTable } from '@/lib/restaurant-test-api'
import { DialogField, DialogNote, RsDialog } from '@/v8/restaurant/booking-kit/public/parts/index'
import { QuietError, type RestaurantV8Context } from '@/v8/restaurant/booking-kit/public/shell/index'
import { INACTIVE_STATUSES, hm, isHold, maskPhone, pad2 } from './format'
import styles from './reservations.module.css'
import { useIsStoreDevice } from '@/lib/store-device-identity'
import {
  clearStoreDeviceOperator,
  getStoreDeviceOperator,
  isStoreDeviceOperatorError,
  requestStoreDeviceOperatorSelection,
} from '@/lib/store-device-operator-state'
import { formatNumber as polishFormatNumber } from '@/lib/format'
import { formatYen as polishFormatYen } from '@/lib/format'
import { emptyValue } from '@/components/shared/empty-value'
import NumberInput from '@/components/shared/number-field'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import Notice from '@/components/shared/notice'
import { describeApiFailure, japaneseDetailOf } from '@/components/shared/api-error-message'
import { ApiError } from '@/lib/api/transport/errors'
import { notifyToast } from '@/components/shared/toast'
import EntitySelect from '@/components/shared/entity-select'
import type { ReservationEditSaveResult } from './edit-save-result'
import ReservationAllergySelect, { reservationAllergies } from '@/components/shared/reservation-allergy-select'
import type { RestaurantReservationAllergy } from '@line-crm/shared'
import OperationTargetSummary from '@/components/shared/operation-target-summary'
import { TableConflictChoices, tableConflictMessage, useTableConflict } from './table-conflict'
import CoursePeriodNotice from '../booking-kit/course-period-notice'
import { STAY_MINUTES } from '../front-desk/slots'
import { pickMoveTarget, reservationLine } from '../tables/move'

/*
 * ★V8 予約台帳の窓：予約の変更（取消・復活・押さえの解除もここ）・取消の確認・受信データの試し。
 * 送る形は今の画面（app/restaurant-test/v8/reservations.tsx）と同じ。
 */

function toLocalInput(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return jstDateTimeLocal(date)
}

/** 「10/2（金）」の形（取消の確認の1行目）。 */
function monthDayWeek(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return `${jstCalendar(date).getUTCMonth() + 1}/${jstCalendar(date).getUTCDate()}（${'日月火水木金土'[jstCalendar(date).getUTCDay()]}）`
}

/** 開始に滞在の分を足した終了。開始が読めない時は null。 */
function endAfter(startsAt: string, minutes: number): string | null {
  const at = Date.parse(`${startsAt}Z`)
  return Number.isFinite(at) ? new Date(at + minutes * 60_000).toISOString().slice(0, 16) : null
}

export type ReservationPatch = Record<string, unknown>

/** 閲覧のみ：選ぶ部品は置かず、選んでいる値を読み取り専用の欄で見せる。 */
function ReadOnlyChoice({ label, value, options }: { label: string; value: string; options: Array<{ value: string; label: string }> }) {
  const shown = options.find((option) => option.value === value)?.label ?? value
  return <SaveErrorField names={["shown"]}><TextField aria-label={label} value={shown} readOnly aria-readonly="true" title={shown} /></SaveErrorField>
}

export function EditReservationDialog({ accountId, allergyAccountId, staffRole, reservation, tables, courses, busy, canWrite, writeLockedReason, verifyingLabel, onClose, onSave, onCancelReservation, onRestore, missing = false }: {
  accountId: string
  allergyAccountId?: string | null
  staffRole?: string | null
  reservation: RestaurantReservation | null
  missing?: boolean
  tables: RestaurantTable[]
  courses: RestaurantMenuItem[]
  busy: boolean
  canWrite: boolean
  writeLockedReason?: string | null
  verifyingLabel?: string | null
  onClose: () => void
  onSave: (patch: ReservationPatch) => Promise<ReservationEditSaveResult> | void
  onCancelReservation: (id: string) => void
  onRestore: (id: string) => void | Promise<unknown>
}) {
  const storeDevice = useIsStoreDevice()
  const editFormId = useId()
  const initialReservation = useRef<{ id: string; version: number } | null>(null)
  if (reservation && initialReservation.current?.id !== reservation.id) {
    initialReservation.current = { id: reservation.id, version: reservation.customer_version ?? 1 }
  }
  const changedElsewhere = missing || (!!reservation && !!initialReservation.current && (reservation.customer_version ?? 1) !== initialReservation.current.version)
  const [allergies, setAllergies] = useState<RestaurantReservationAllergy[]>([])
  const [draft, setDraft] = useState({ customerName: '', customerPhone: '', guestCount: '2', startsAt: '', endsAt: '', tableId: '', courseId: '', memo: '' })
  /** この窓で終了を人が選んだか。選んだ終了は、コースを変えても動かさない。 */
  const endChosen = useRef(false)
  useEffect(() => {
    if (!reservation || (reservation.customer_version ?? 1) !== initialReservation.current?.version) return
    endChosen.current = false
    setAllergies(reservationAllergies(reservation))
    setDraft({
      customerName: reservation.customer_name,
      customerPhone: storeDevice ? '' : (reservation.customer_phone || ''),
      guestCount: String(reservation.guest_count),
      startsAt: toLocalInput(reservation.starts_at),
      endsAt: toLocalInput(reservation.ends_at),
      tableId: reservation.table_id || '',
      courseId: reservation.course_id || '',
      memo: reservation.staff_memo?.trim() || '',
    })
  }, [reservation?.id, storeDevice])
  const tableConflict = useTableConflict(accountId, reservation, draft, canWrite && !changedElsewhere)
  const fields = useSaveFormErrors()
  const [saveError, setSaveError] = useState<unknown>(null)
  const [savingSelf, setSavingSelf] = useState(false)
  const [restoringSelf, setRestoringSelf] = useState(false)
  const saving = useRef(false)
  const restoringRef = useRef(false)
  const attempt = useRef(0)
  const currentInput = useRef({ draft, allergies, canWrite, writeLockedReason, busy, changedElsewhere, onSave, tableConflict })
  currentInput.current = { draft, allergies, canWrite, writeLockedReason, busy, changedElsewhere, onSave, tableConflict }
  const saveRef = useRef<() => void>(() => undefined)
  useEffect(() => () => { attempt.current += 1 }, [])
  fields.define('name', 'お名前', () => draft.customerName.trim() ? null : 'お名前を入れてください。', { required: true })
  fields.define('phone', '電話番号', () => phoneProblem(draft.customerPhone) || null)
  fields.define('count', '人数', () => Number.isInteger(Number(draft.guestCount)) && Number(draft.guestCount) >= 1 && Number(draft.guestCount) <= 100 ? null : '人数は1〜100で入れてください。', { required: true })
  fields.define('start', '開始日時', () => Number.isFinite(Date.parse(draft.startsAt)) ? null : '開始日時を選んでください。', { required: true })
  fields.define('end', '終了日時', () => Number.isFinite(Date.parse(draft.endsAt)) && Date.parse(draft.endsAt) > Date.parse(draft.startsAt) ? null : '終了日時は開始日時より後にしてください。', { required: true })
  if (!reservation) return null
  const hold = isHold(reservation)
  const inactive = INACTIVE_STATUSES.includes(reservation.status)
  const save = async () => {
    const { draft: input, allergies: selectedAllergies, canWrite: allowed, writeLockedReason: locked, busy: working, changedElsewhere: stale, onSave: commit } = currentInput.current
    if (saving.current || working || !allowed || locked || stale) return
    if (fields.submit().length > 0) {
      requestAnimationFrame(() => {
        const target = document.querySelector<HTMLElement>('[role="dialog"] [aria-invalid="true"]')
        target?.focus(); target?.scrollIntoView({ block: 'center' })
      })
      return
    }
    if (storeDevice && !getStoreDeviceOperator(reservation.store_id)) {
      requestStoreDeviceOperatorSelection({
        reason: '予約を変更する前に、操作する担当者を選んでください。',
        onSelected: () => saveRef.current(),
      })
      return
    }
    const ticket = ++attempt.current
    saving.current = true
    setSavingSelf(true)
    setSaveError(null)
    const recoverConflict = currentInput.current.tableConflict.capture()
    try {
      const phonePatch = storeDevice
        ? (input.customerPhone.trim() ? { customerPhone: normalizePhone(input.customerPhone) || null } : {})
        : { customerPhone: normalizePhone(input.customerPhone) || null }
      const result = await commit({
        expectedVersion: initialReservation.current?.version ?? 1,
        customerName: input.customerName,
        ...phonePatch,
        guestCount: Number(input.guestCount),
        startsAt: datetimeLocalJstToUtcIso(input.startsAt),
        endsAt: datetimeLocalJstToUtcIso(input.endsAt),
        tableId: input.tableId || null,
        courseId: input.courseId || null,
        ...(input.memo.trim() !== (reservation.staff_memo?.trim() || '') ? { staffMemo: input.memo.trim() || null, expectedStaffMemo: reservation.staff_memo ?? null } : {}),
        ...(JSON.stringify(selectedAllergies) !== JSON.stringify(reservationAllergies(reservation)) ? { allergies: selectedAllergies } : {}),
      })
      if (ticket === attempt.current && result?.inputError !== undefined) {
        if (storeDevice && isStoreDeviceOperatorError(result.inputError)) {
          clearStoreDeviceOperator()
          requestStoreDeviceOperatorSelection({
            reason: describeApiFailure(result.inputError, '担当者の確認'),
            onSelected: () => saveRef.current(),
          })
        } else if (!recoverConflict(result.inputError) && !fields.capture(result.inputError)) {
          setSaveError(result.inputError)
        }
      }
    } catch (error) {
      if (ticket === attempt.current && !(error instanceof QuietError)) {
        if (storeDevice && isStoreDeviceOperatorError(error)) {
          clearStoreDeviceOperator()
          requestStoreDeviceOperatorSelection({
            reason: describeApiFailure(error, '担当者の確認'),
            onSelected: () => saveRef.current(),
          })
        } else if (!recoverConflict(error) && !fields.capture(error)) {
          setSaveError(error)
        }
      }
    } finally {
      if (ticket === attempt.current) {
        saving.current = false
        setSavingSelf(false)
      }
    }
  }
  saveRef.current = () => { void save() }
  /** コースを替えたら、終了をそのコースの長さに合わせる。元のコースをもう一度選ぶと、元の予約の長さを使う（予約の受け口と同じ決まり）。 */
  const chooseCourse = (courseId: string) => {
    const original = courseId === (reservation.course_id || '') ? (Date.parse(reservation.ends_at) - Date.parse(reservation.starts_at)) / 60_000 : 0
    const minutes = original > 0 ? original : courses.find((course) => course.id === courseId)?.duration_minutes || STAY_MINUTES
    setDraft((current) => ({ ...current, courseId, endsAt: endChosen.current ? current.endsAt : endAfter(current.startsAt, minutes) ?? current.endsAt }))
  }
  const tableOptions = [
    { value: '', label: '未配席' },
    ...tables.filter((table) => table.is_active || table.id === reservation.table_id).map((table) => ({ value: table.id, label: `${table.code}・${table.label}` })),
  ]
  const courseOptions = [
    { value: '', label: '席のみ' },
    ...courses.filter((course) => course.status === 'active' || course.id === reservation.course_id).map((course) => ({ value: course.id, label: typeof course.price === 'number' ? `${course.name} ${polishFormatYen(course.price)}` : course.name })),
  ]
  return (
    <SaveErrorScope errors={fields}><RsDialog
      noValidate
      open
      formId={storeDevice ? editFormId : undefined}
      actionsPlacement={storeDevice ? 'footer' : 'body'}
      bodyOffset={storeDevice ? 0 : undefined}
      title={hold ? `押さえ（${hm(reservation.starts_at)}〜${hm(reservation.ends_at)}）` : `${withHonorific(reservation.customer_name)}の予約${canWrite ? 'を変更' : ''}`}
      width={600}
      top={storeDevice ? 16 : 120}
      busy={busy}
      dirty={reservation && JSON.stringify(allergies) !== JSON.stringify(reservationAllergies(reservation)) ? true : undefined}
      onCancel={onClose}
      onSubmit={canWrite && !hold ? save : undefined}
      actions={(
        <>
          {canWrite ? (
            hold ? (
              <Button type="button" variant="danger" className={styles.dialogLeft} disabled={busy || savingSelf || restoringSelf || changedElsewhere} lockedReason={writeLockedReason ?? undefined} onClick={() => { if (!writeLockedReason) onCancelReservation(reservation.id) }}>押さえを解除</Button>
            ) : inactive ? (
              <Button type="button" className={styles.dialogLeft} busy={restoringSelf} busyLabel="処理中…" widthReserve="idle" disabled={busy || savingSelf || restoringSelf || changedElsewhere} lockedReason={writeLockedReason ?? undefined} onClick={() => {
                if (saving.current || restoringRef.current || busy || writeLockedReason || changedElsewhere) return
                const res = onRestore(reservation.id)
                if (res && typeof (res as Promise<unknown>).finally === 'function') {
                  restoringRef.current = true
                  setRestoringSelf(true)
                  return (res as Promise<unknown>).catch(() => undefined).finally(() => {
                    restoringRef.current = false
                    setRestoringSelf(false)
                  })
                }
                return res
              }}>予約を有効に戻す</Button>
            ) : (
              <Button type="button" className={styles.dialogLeft} variant="danger-outline" disabled={busy || savingSelf || restoringSelf || changedElsewhere} lockedReason={writeLockedReason ?? undefined} onClick={() => { if (!writeLockedReason) onCancelReservation(reservation.id) }}>予約を取り消す</Button>
            )
          ) : null}
          <Button type="button" onClick={onClose} disabled={busy || savingSelf || restoringSelf}>{canWrite && !hold ? 'キャンセル' : '閉じる'}</Button>
          {canWrite && !hold ? <Button type="submit" form={storeDevice ? editFormId : undefined} variant="primary" busy={savingSelf} busyLabel="保存しています…" widthReserve="idle" disabled={busy || savingSelf || restoringSelf || changedElsewhere} lockedReason={writeLockedReason ?? undefined}><Check aria-hidden="true" />保存する</Button> : null}
        </>
      )}
    >
      {verifyingLabel ? <Notice tone="warn" statusWord={false} role="status" message={`直前の操作（${verifyingLabel}）の結果を確かめています。通信が戻ると最新の予約表を読み込んでお知らせします。`} /> : null}
      {changedElsewhere ? <Notice tone="warn" role="alert" message={canWrite && !hold ? "別の操作で予約が変更されたか、一覧から移動しました。入力を控えてから閉じ、最新の予約を開き直してください。" : "別の操作で予約が変更されたか、一覧から移動しました。閉じて最新の予約を開き直してください。"} /> : null}
      {!changedElsewhere && saveError !== null ? <Notice tone="danger" role="alert" message={describeApiFailure(saveError, '保存')} /> : null}
      {hold ? (
        <DialogNote>{`${reservation.note || '仮押さえ'}・解除の期限 ${reservation.hold_expires_at ? hm(reservation.hold_expires_at) : emptyValue('unknown')}。期限を過ぎると空き卓に戻ります。台帳には履歴が残ります。`}</DialogNote>
      ) : (
        <>
          <div className={styles.pair}>
            <Field label="お名前" htmlFor="rs-edit-name" error={fields.error('name')} requirement={fields.requirement('name')}>
              <SaveErrorField names={["customerName","draft.customerName","customer_name","draft.customer_name"]}><TextField id="rs-edit-name" invalid={fields.invalid('name')} required readOnly={!canWrite} value={draft.customerName} onChange={(event) => setDraft({ ...draft, customerName: event.target.value })} /></SaveErrorField>
            </Field>
            <Field label="電話番号" htmlFor="rs-edit-phone" error={fields.error('phone')} note={storeDevice && canWrite ? '変える時だけ入力してください' : undefined}>
              <SaveErrorField names={["customerPhone","draft.customerPhone","customer_phone","draft.customer_phone"]}><TextField id="rs-edit-phone" invalid={fields.invalid('phone')} readOnly={!canWrite} placeholder={storeDevice ? (reservation.customer_phone ? `現在 ${maskPhone(reservation.customer_phone)}` : '未登録') : undefined} value={draft.customerPhone} onChange={(event) => setDraft({ ...draft, customerPhone: event.target.value })} /></SaveErrorField>
            </Field>
          </div>
          <div className={styles.pair}>
            <Field label="人数" htmlFor="rs-edit-guests" error={fields.error('count')} requirement={fields.requirement('count')}>
              <SaveErrorField names={["guestCount","draft.guestCount","guest_count","draft.guest_count"]}><NumberInput id="rs-edit-guests" invalid={fields.invalid('count')} type="number" min={1} max={100} required readOnly={!canWrite} value={draft.guestCount} onChange={(event) => setDraft({ ...draft, guestCount: event.target.value })} /></SaveErrorField>
            </Field>
            <Field labelSize="compact" label="卓" errorId="rs-table-conflict" error={tableConflict.active ? tableConflictMessage(tables, draft.tableId) : undefined}>
              {canWrite ? (
                <SaveErrorField names={["tableId","draft.tableId","table_id","draft.table_id"]}><EntitySelect aria-label="卓" invalid={tableConflict.active} aria-describedby={tableConflict.active ? "rs-table-conflict" : undefined} size="full" value={draft.tableId} onChange={(value) => setDraft({ ...draft, tableId: value })} options={tableOptions} /></SaveErrorField>
              ) : <ReadOnlyChoice label="卓" value={draft.tableId} options={tableOptions} />}
            </Field>
          </div>
          <TableConflictChoices state={tableConflict.state} tables={tables} onSelect={(tableId) => setDraft({ ...draft, tableId })} />
          {/* 開始と終了は1行ずつ（時刻の「分」まで見えるように）。 */}
          <>
            <Field label="開始日時" htmlFor="rs-edit-start" error={fields.error('start')} requirement={fields.requirement('start')}>
              <SaveErrorField names={["startsAt","draft.startsAt","starts_at","draft.starts_at"]}><DateTimeField id="rs-edit-start" invalid={fields.invalid('start')} required readOnly={!canWrite} value={draft.startsAt} onChange={(next) => setDraft({ ...draft, startsAt: next })} /></SaveErrorField>
            </Field>
            <Field label="終了日時" htmlFor="rs-edit-end" error={fields.error('end')} requirement={fields.requirement('end')}>
              <SaveErrorField names={["endsAt","draft.endsAt","ends_at","draft.ends_at"]}><DateTimeField id="rs-edit-end" invalid={fields.invalid('end')} required readOnly={!canWrite} value={draft.endsAt} onChange={(next) => { endChosen.current = true; setDraft({ ...draft, endsAt: next }) }} /></SaveErrorField>
            </Field>
          </>
          <Field labelSize="compact" label="コース">
            {canWrite ? (
              <SaveErrorField names={["courseId","draft.courseId","course_id","draft.course_id"]}><EntitySelect aria-label="コース" size="full" value={draft.courseId} onChange={chooseCourse} options={courseOptions} /></SaveErrorField>
            ) : <ReadOnlyChoice label="コース" value={draft.courseId} options={courseOptions} />}
          </Field>
          {canWrite && !storeDevice ? <CoursePeriodNotice accountId={accountId} storeId={reservation.store_id} course={courses.find((item) => item.id === draft.courseId)} date={draft.startsAt.slice(0, 10)} time={draft.startsAt.slice(11, 16)} /> : null}
          <ReservationAllergySelect accountId={allergyAccountId} role={staffRole} values={allergies} onChange={setAllergies} readOnly={!canWrite} disabled={busy || changedElsewhere} />
          <Field label="店内メモ" htmlFor="rs-edit-memo" optional>
            <SaveErrorField names={["staffMemo"]}><TextArea id="rs-edit-memo" size="short" maxLength={500} readOnly={!canWrite} value={draft.memo} onChange={(event) => setDraft({ ...draft, memo: event.target.value })} /></SaveErrorField>
          </Field>
        </>
      )}
    </RsDialog></SaveErrorScope>
  )
}

export function CancelReservationDialog({ reservation, accountId, busy, writeLockedReason, verifyingLabel, onClose, onConfirm }: {
  reservation: RestaurantReservation | null
  accountId: string
  busy: boolean
  writeLockedReason?: string | null
  verifyingLabel?: string | null
  onClose: () => void
  onConfirm: (id: string) => void | Promise<unknown>
}) {
  const hold = reservation ? isHold(reservation) : false
  return (
    <RsDialog
      noValidate
      open={Boolean(reservation)}
      title={hold ? 'この押さえを解除しますか？' : 'この予約を取り消しますか？'}
      width={480}
      top={300}
      busy={busy}
      onCancel={onClose}
      actions={(
        <>
          <Button onClick={onClose} disabled={busy}>キャンセル</Button>
          <Button variant="danger" busy={busy} busyLabel="処理しています…" widthReserve="idle" disabled={busy} lockedReason={writeLockedReason ?? undefined} onClick={() => (reservation && !writeLockedReason ? onConfirm(reservation.id) : undefined)}>{hold ? '解除する' : '取り消す'}</Button>
        </>
      )}
    >
      {verifyingLabel ? <Notice tone="warn" statusWord={false} role="status" message={`直前の操作（${verifyingLabel}）の結果を確かめています。通信が戻ると最新の予約表を読み込んでお知らせします。`} /> : null}
      {reservation ? <OperationTargetSummary accounts={[{ id: accountId }]} store={{ id: reservation.store_id, name: reservation.store_name }} /> : null}
      {reservation ? <p className={styles.dialogStrong}>{hold ? `押さえ ${hm(reservation.starts_at)}〜${hm(reservation.ends_at)}` : `${monthDayWeek(reservation.starts_at)} ${hm(reservation.starts_at)} ${withHonorific(reservation.customer_name)} ${reservation.guest_count}名`}</p> : null}
      <DialogNote>{hold ? '押さえを解除すると、その時間の卓は空きに戻ります。台帳には履歴が残ります。' : '台帳には取消として残ります。その時間帯の卓は空きに戻ります。取り消した予約は「復活」で戻せます。'}</DialogNote>
    </RsDialog>
  )
}

export function InboundTrialDialog({ open, busy, onClose, onSubmit }: {
  open: boolean
  busy: boolean
  onClose: () => void
  onSubmit: (body: { provider: string; externalId: string; customerName: string; guestCount: number; startsAt: string }) => void | Promise<unknown>
}) {
  const [draft, setDraft] = useState({ provider: 'restaurant_board', externalId: '', customerName: '', guestCount: '2', startsAt: '' })
  const [submitting, setSubmitting] = useState(false)
  const fields = useFormErrors()
  fields.define('externalId', '外部予約ID', () => draft.externalId.trim() ? null : '外部予約IDを入れてください。', { required: true })
  fields.define('name', 'お名前', () => draft.customerName.trim() ? null : 'お名前を入れてください。', { required: true })
  fields.define('count', '人数', () => Number.isInteger(Number(draft.guestCount)) && Number(draft.guestCount) >= 1 && Number(draft.guestCount) <= 100 ? null : '人数は1〜100で入れてください。', { required: true })
  fields.define('start', '開始日時', () => Number.isFinite(Date.parse(draft.startsAt)) ? null : '開始日時を選んでください。', { required: true })
  useEffect(() => { if (open) setDraft({ provider: 'restaurant_board', externalId: `DEMO-${Date.now()}`, customerName: '', guestCount: '2', startsAt: '' }) }, [open])
  return (
    <RsDialog
      noValidate
      open={open}
      title="媒体受信シミュレーター（外部への書戻しなし）"
      width={560}
      top={160}
      busy={busy}
      designNode="l4qsT"
      onCancel={onClose}
      onSubmit={() => {
        if (busy || submitting) return
        if (fields.submit().length > 0) {
          requestAnimationFrame(() => {
            const target = document.querySelector<HTMLElement>('[role="dialog"] [aria-invalid="true"]')
            target?.focus(); target?.scrollIntoView({ block: 'center' })
          })
          return
        }
        const res = onSubmit({ provider: draft.provider, externalId: draft.externalId, customerName: draft.customerName.trim(), guestCount: Number(draft.guestCount), startsAt: datetimeLocalJstToUtcIso(draft.startsAt) })
        if (res && typeof (res as Promise<unknown>).finally === 'function') {
          setSubmitting(true)
          void (res as Promise<unknown>).finally(() => setSubmitting(false))
        }
      }}
      actions={(
        <>
          <Button type="button" onClick={onClose} disabled={busy || submitting}>キャンセル</Button>
          <Button type="submit" variant="primary" busy={submitting} busyLabel="取り込み中…" widthReserve="idle" disabled={busy || submitting}><Download aria-hidden="true" />受信として取り込む</Button>
        </>
      )}
    >
      <Field labelSize="compact" label="受信元">
        <SaveErrorField names={["provider","draft.provider"]}><Select aria-label="受信元" size="full" value={draft.provider} onChange={(value) => setDraft({ ...draft, provider: value })} options={[
          { value: 'restaurant_board', label: 'レストランボード' },
          { value: 'hotpepper', label: 'Hot Pepper' },
          { value: 'tabelog', label: '食べログ' },
        ]} /></SaveErrorField>
      </Field>
      <Field label="外部予約ID" htmlFor="rs-trial-id" error={fields.error('externalId')} requirement={fields.requirement('externalId')}>
        <SaveErrorField names={["externalId","draft.externalId","external_id","draft.external_id"]}><TextField id="rs-trial-id" invalid={fields.invalid('externalId')} required value={draft.externalId} onChange={(event) => setDraft({ ...draft, externalId: event.target.value })} /></SaveErrorField>
      </Field>
      <div className={styles.pair}>
        <Field label="お名前" htmlFor="rs-trial-name" error={fields.error('name')} requirement={fields.requirement('name')}>
          <SaveErrorField names={["customerName","draft.customerName","customer_name","draft.customer_name"]}><TextField id="rs-trial-name" invalid={fields.invalid('name')} required value={draft.customerName} onChange={(event) => setDraft({ ...draft, customerName: event.target.value })} /></SaveErrorField>
        </Field>
        <Field label="人数" htmlFor="rs-trial-guests" error={fields.error('count')} requirement={fields.requirement('count')}>
          <SaveErrorField names={["guestCount","draft.guestCount","guest_count","draft.guest_count"]}><NumberInput id="rs-trial-guests" invalid={fields.invalid('count')} type="number" min={1} max={100} required value={draft.guestCount} onChange={(event) => setDraft({ ...draft, guestCount: event.target.value })} /></SaveErrorField>
        </Field>
      </div>
      <Field label="開始日時" htmlFor="rs-trial-start" error={fields.error('start')} requirement={fields.requirement('start')}>
        <SaveErrorField names={["startsAt","draft.startsAt","starts_at","draft.starts_at"]}><DateTimeField id="rs-trial-start" invalid={fields.invalid('start')} required value={draft.startsAt} onChange={(next) => setDraft({ ...draft, startsAt: next })} /></SaveErrorField>
      </Field>
      <DialogNote>試した予約は台帳に入ります。予約サイトへは何も送りません。</DialogNote>
    </RsDialog>
  )
}

type StopTableScope = {
  ticket: object
  accountId: string
  accountName?: string
  storeId: string
  storeName: string
  table: RestaurantTable
  tables: RestaurantTable[]
  allReservations: RestaurantReservation[]
  upcoming: RestaurantReservation[]
  asOf: string
  loading: boolean
  loadError: string
}

function upcomingReservationsOnTable(
  reservations: RestaurantReservation[],
  tableId: string,
  asOf: string,
): RestaurantReservation[] {
  const asOfMs = Date.parse(asOf)
  return reservations
    .filter(
      item =>
        seatBoardEntry(item as unknown as Record<string, unknown>).resourceIds.includes(tableId)
        && !['cancelled', 'no_show', 'completed', 'visited', 'seated'].includes(item.status)
        && !item.departed_at
        && new Date(item.ends_at).getTime() > asOfMs,
    )
    .sort((a, b) => compareInstant(a.starts_at, b.starts_at))
}

function mergeReservationsByRevision(
  base: RestaurantReservation[],
  extra: RestaurantReservation[],
  storeId: string,
): RestaurantReservation[] {
  const byId = new Map<string, RestaurantReservation>()
  for (const item of base) {
    if (item.store_id === storeId) byId.set(item.id, item)
  }
  for (const item of extra) {
    if (item.store_id !== storeId) continue
    const prev = byId.get(item.id)
    if (!prev || (item.confirmation_revision ?? 0) >= (prev.confirmation_revision ?? 0)) {
      byId.set(item.id, item)
    }
  }
  return [...byId.values()]
}

export function StopTableDialog({
  table,
  accountId,
  accountName,
  store,
  tables,
  reservations,
  busy,
  canManage,
  snapshotReady,
  mutate,
  onReload,
  onClose,
  onStopped,
}: {
  table: RestaurantTable | null
  accountId: string
  accountName?: string
  store: { id: string; name: string; timezone?: string } | null
  tables: RestaurantTable[]
  reservations: RestaurantReservation[]
  busy: boolean
  canManage: boolean
  snapshotReady: boolean
  mutate: RestaurantV8Context['mutate']
  onReload: () => void | Promise<unknown>
  onClose: () => void
  onStopped?: (tableId: string) => void
}) {
  const saveErrors = useSaveFormErrors()
  const alive = useRef(false)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  const currentState = useRef({ accountId, storeId: store?.id ?? '', canManage, snapshotReady, reservations })
  currentState.current = { accountId, storeId: store?.id ?? '', canManage, snapshotReady, reservations }

  const activeTicket = useRef<object | null>(null)
  const [scope, setScope] = useState<StopTableScope | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [moveMode, setMoveMode] = useState<'move' | 'unassign'>('move')
  const [stopError, setStopError] = useState('')
  const [stopStale, setStopStale] = useState(false)
  const [stopProgress, setStopProgress] = useState('')
  const [stoppingSelf, setStoppingSelf] = useState(false)
  const stopProgressRef = useRef(false)

  useEffect(() => {
    if (!table || !store || !accountId || !canManage || !snapshotReady) {
      activeTicket.current = null
      setScope(null)
      return
    }
    const ticket = {}
    const targetAccountId = accountId
    const targetStoreId = store.id
    const targetTableId = table.id
    const asOf = new Date().toISOString()
    const initialAll = reservations.filter(item => item.store_id === targetStoreId)
    const initialUpcoming = upcomingReservationsOnTable(initialAll, targetTableId, asOf)
    activeTicket.current = ticket
    setScope({
      ticket,
      accountId: targetAccountId,
      accountName,
      storeId: targetStoreId,
      storeName: store.name,
      table,
      tables,
      allReservations: initialAll,
      upcoming: initialUpcoming,
      asOf,
      loading: true,
      loadError: '',
    })
    setMoveMode('move')
    setStopError('')
    setStopStale(false)
    stopProgressRef.current = false
    setStopProgress('')

    /* 予約台帳の既定スナップショットは表示月だけに絞られるため、月をまたぐ先の予約も揃えて確認する。 */
    const fromIso = new Date(Date.parse(asOf) - 86_400_000).toISOString()
    void restaurantTestApi.snapshot(targetAccountId, { from: fromIso, limit: 500, offset: 0 })
      .then(res => {
        if (
          !alive.current
          || activeTicket.current !== ticket
          || currentState.current.accountId !== targetAccountId
          || currentState.current.storeId !== targetStoreId
        ) {
          return
        }
        const snap = res?.data
        if (!snap || !Array.isArray(snap.tables) || !Array.isArray(snap.reservations)) {
          throw new Error('最新の予約と卓の状態を読み込めませんでした。')
        }
        const storeTables = snap.tables.filter(item => item.store_id === targetStoreId)
        const freshTable = storeTables.find(item => item.id === targetTableId) ?? null
        const mergedReservations = mergeReservationsByRevision(
          currentState.current.reservations,
          snap.reservations,
          targetStoreId,
        )
        if (!freshTable || !freshTable.is_active) {
          setStopStale(true)
          setStopError('この卓はすでに停止されているか見つかりません。読み直してください。')
          setScope(prev => prev && prev.ticket === ticket ? { ...prev, loading: false, loadError: '' } : prev)
          return
        }
        setScope(prev => prev && prev.ticket === ticket ? {
          ...prev,
          table: freshTable,
          tables: storeTables,
          allReservations: mergedReservations,
          upcoming: upcomingReservationsOnTable(mergedReservations, targetTableId, asOf),
          loading: false,
          loadError: '',
        } : prev)
      })
      .catch(error => {
        if (
          !alive.current
          || activeTicket.current !== ticket
          || currentState.current.accountId !== targetAccountId
          || currentState.current.storeId !== targetStoreId
        ) {
          return
        }
        setScope(prev => prev && prev.ticket === ticket ? {
          ...prev,
          loading: false,
          loadError: japaneseDetailOf(error) || '最新の予約と卓の状態を読み込めませんでした。もう一度読み込んでください。',
        } : prev)
      })
  }, [table?.id, accountId, store?.id, loadAttempt]) // eslint-disable-line react-hooks/exhaustive-deps

  const stopping =
    scope
    && scope.ticket === activeTicket.current
    && scope.accountId === accountId
    && scope.storeId === (store?.id ?? '')
    && table
    && scope.table.id === table.id
      ? scope.table
      : null
  const upcoming = stopping && scope ? scope.upcoming : []
  const loadingScope = Boolean(stopping && scope?.loading)
  const scopeLoadError = stopping && scope ? scope.loadError : ''

  const closeStop = () => {
    if (!scope || scope.ticket !== activeTicket.current) {
      onClose()
      return
    }
    activeTicket.current = null
    setScope(null)
    onClose()
    if (stopProgressRef.current) onReload()
  }

  const reloadStop = () => {
    if (!scope || scope.ticket !== activeTicket.current) return
    activeTicket.current = null
    setScope(null)
    setStopStale(false)
    onClose()
    return onReload()
  }

  const confirmStop = () => {
    if (!alive.current || stopProgressRef.current || !stopping || !scope || scope.loading || scope.loadError) return
    const belongs = () =>
      alive.current
      && currentState.current.canManage
      && scope.ticket === activeTicket.current
      && scope.accountId === currentState.current.accountId
      && scope.storeId === currentState.current.storeId
    const current = () => currentState.current.snapshotReady && belongs()
    if (!current()) return
    setStopError('')
    setStopProgress('')
    setStoppingSelf(true)
    let moved = 0
    let unassigned = 0
    let inFlight = false
    return mutate(
      async () => {
        try {
          const taken: RestaurantReservation[] = scope.allReservations.filter(item => item.table_id !== stopping.id)
          const moves: Array<{ id: string; expectedRevision: number; targetTableId: string | null }> = []
          for (const item of upcoming) {
            if (!current()) throw new QuietError()
            const target =
              moveMode === 'move'
                ? pickMoveTarget(
                    item,
                    scope.tables.filter(row => row.id !== stopping.id && row.id !== item.table_id),
                    taken,
                  )
                : null
            if (!item.confirmation_revision) throw new Error('予約を読み直してください')
            moves.push({ id: item.id, expectedRevision: item.confirmation_revision, targetTableId: target?.id ?? null })
            if (target) taken.push({ ...item, table_id: target.id })
          }
          if (!current()) throw new QuietError()
          if (!stopping.confirmation_revision) throw new Error('卓を読み直してください')
          inFlight = true
          await restaurantTestApi.stopTable(scope.accountId, stopping.id, {
            storeId: stopping.store_id,
            expectedTableRevision: stopping.confirmation_revision,
            asOf: scope.asOf,
            reservations: moves,
          })
          inFlight = false
          moved = moves.filter(move => move.targetTableId !== null).length
          unassigned = moves.length - moved
          if (!current()) throw new QuietError()
          return { moved, unassigned }
        } catch (error) {
          if (error instanceof ApiError && error.status === 409) {
            const detail =
              error.data && typeof error.data === 'object' && 'reason' in error.data ? error.data.reason : undefined
            if (current()) setStopStale(true)
            if (current()) {
              setStopError(
                typeof detail === 'string' && /[ぁ-んァ-ヶ一-龠]/u.test(detail)
                  ? detail
                  : japaneseDetailOf(error) || '確認した内容が変わりました。読み直してください。',
              )
            }
            throw new QuietError()
          }
          const targetAccount = scope.accountName || '名前を確認できないLINEアカウント'
          const progress = `${targetAccount}・${scope.storeName || '名前を確認できない店舗'}の卓「${stopping.code}」：予約${moved + unassigned}件の変更を確認しました（別の卓へ${moved}件、未配席${unassigned}件）。${inFlight ? '通信中の変更は結果を確認できません。' : ''}予約台帳と卓の状態を確認してください。`
          if (!current()) {
            notifyToast(progress, { tone: 'info', duration: 0 })
            throw new QuietError()
          }
          stopProgressRef.current = true
          setStopProgress(progress)
          const fieldFailure = saveErrors.capture(error)
          if (!fieldFailure && current()) {
            setStopError(
              japaneseDetailOf(error) || '予約の移動・卓の停止を完了できませんでした。予約台帳と卓の状態を確認してください。',
            )
          }
          throw new QuietError()
        }
      },
      upcoming.length === 0
        ? '卓を停止しました。予約履歴と卓の情報は残ります。'
        : moveMode === 'move'
          ? '先の予約を別の卓へ移して、卓を停止しました。入る卓が無かった予約は未配席にしました。'
          : '先の予約を未配席に戻して、卓を停止しました。予約台帳で卓を割り当ててください。',
    ).then(ok => {
      if (ok && belongs()) {
        activeTicket.current = null
        setScope(null)
        onStopped?.(stopping.id)
        onClose()
      }
    }).finally(() => {
      if (alive.current) setStoppingSelf(false)
    })
  }

  return (
    <SaveErrorScope errors={saveErrors}>
      <RsDialog
        open={Boolean(stopping)}
        actionsPlacement="footer"
        title={stopping ? `卓「${stopping.code}・${stopping.label}」を止めますか？` : ''}
        width={560}
        top={260}
        busy={busy}
        designNode="eY9F3"
        onCancel={closeStop}
        actions={
          <>
            <Button presentation="restaurant" onClick={closeStop} disabled={busy}>キャンセル</Button>
            <Button
              presentation="restaurant"
              variant="danger"
              busy={stoppingSelf}
              busyLabel="処理しています…"
              widthReserve="idle"
              disabled={busy || stoppingSelf || loadingScope || Boolean(scopeLoadError) || stopStale}
              lockedReason={stopProgress ? '予約台帳と卓の状態を確認してから、操作をやり直してください。' : undefined}
              onClick={confirmStop}
            >
              {upcoming.length === 0 ? '止める' : moveMode === 'move' ? '予約を移して止める' : '未配席に戻して止める'}
            </Button>
          </>
        }
      >
        {scope && store ? (
          <OperationTargetSummary
            accounts={[{ id: scope.accountId, name: accountName }]}
            store={{ id: store.id, name: store.name }}
          />
        ) : null}
        {scopeLoadError ? (
          <>
            <Notice tone="danger" role="alert" message={scopeLoadError} />
            <Button presentation="restaurant" onClick={() => setLoadAttempt(n => n + 1)} disabled={busy}>もう一度読み込む</Button>
          </>
        ) : null}
        {stopError ? <Notice tone="danger" role="alert" message={stopError} /> : null}
        {stopStale ? <Button presentation="restaurant" busyLabel="読み込んでいます…" widthReserve="idle" onClick={reloadStop} disabled={busy || stoppingSelf}>読み直す</Button> : null}
        {stopProgress ? <Notice tone="info">{stopProgress}</Notice> : null}
        {loadingScope ? (
          <p className={styles.stopLead}>これから先の予約を確認しています…</p>
        ) : scopeLoadError ? null : upcoming.length === 0 ? (
          <>
            <p className={styles.stopLead}>この卓には、これから先の予約はありません。</p>
            <DialogNote>予約履歴と卓の情報は残ります。停止中の卓は自動配席の候補から外れ、後で再開できます。</DialogNote>
          </>
        ) : (
          <>
            <p className={styles.stopLead}>{`この卓には、これから先の予約が ${upcoming.length} 件あります。`}</p>
            <ul className={styles.stopList}>
              {upcoming.map(item => <li key={item.id}>{reservationLine(item, store?.timezone)}</li>)}
            </ul>
            <DialogField label="この予約をどうしますか" kind="select">
              <SaveErrorField names={['moveMode', 'move_mode']}>
                <Select
                  aria-label="この予約をどうしますか"
                  size="full"
                  value={moveMode}
                  onChange={value => setMoveMode(value === 'unassign' ? 'unassign' : 'move')}
                  options={[
                    { value: 'move', label: '同じ人数が入る別の卓へ自動で移す' },
                    { value: 'unassign', label: '未配席に戻す（予約台帳で割り当てる）' },
                  ]}
                />
              </SaveErrorField>
            </DialogField>
            <p className={styles.stopNotice}>お客さまへの LINE のお知らせは、この画面からは送りません。</p>
          </>
        )}
      </RsDialog>
    </SaveErrorScope>
  )
}
