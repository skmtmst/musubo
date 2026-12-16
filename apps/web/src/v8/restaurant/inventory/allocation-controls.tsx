'use client'

import { useEffect, useId, useRef, useState } from 'react'
import Button from '@/components/shared/button'
import Card, { CardHeader } from '@/components/shared/card'
import Dialog, { DialogActions } from '@/components/shared/dialog'
import { Field, FieldError } from '@/components/shared/form-controls'
import Notice from '@/components/shared/notice'
import NumberField from '@/components/shared/number-field'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import { missingInputsReason } from '@/lib/required-input-reason'
import type { RestaurantInventoryAllocationWrite } from '@/lib/restaurant-test-api'
import type { Alloc } from './stock-types'
import styles from './inventory.module.css'

const fields = [
  ['ota', '予約サイト（グルメサイト）'],
  ['line', 'LINEで受ける席数'],
  ['walkin', '当日（ウォークイン）'],
] as const
const dialogFields = [fields[1], fields[0], fields[2]]

export function remainingSeats(totalSeats: number, allocation: Alloc): number {
  return totalSeats - allocation.ota - allocation.line - allocation.walkin
}

export function validAllocation(totalSeats: number, allocation: Alloc): boolean {
  return Object.values(allocation).every(value => Number.isInteger(value) && value >= 0)
    && remainingSeats(totalSeats, allocation) >= 0
}

export function StandardAllocationCard({ allocation, totalSeats, canEdit, lockedReason, onEdit }: {
  allocation: Alloc | null
  totalSeats: number
  canEdit: boolean
  lockedReason?: string
  onEdit: () => void
}) {
  return (
    <Card layout="vertical" padding="spacious" gap="tight" aria-labelledby="rs-alloc-title">
      <div className={styles.allocationCardHead}>
        <CardHeader size="stacked" titleId="rs-alloc-title" title="営業日の基本配分" meta="受付期間内の営業日の全時間帯に適用します。" />
        <span className={styles.allocationTotal}>1枠の総数 {totalSeats}席</span>
      </div>
      <dl className={styles.allocationSummary}>
        {fields.map(([key, label]) => <div key={key} className={styles.allocationMetric}>
          <dt>{key === 'line' ? 'LINE' : label}</dt>
          <dd>{allocation ? `${allocation[key]}席` : '未設定'}</dd>
        </div>)}
        <div className={styles.allocationMetric}>
          <dt>電話・店頭の取り置き</dt>
          <dd>{allocation ? `${Math.max(0, remainingSeats(totalSeats, allocation))}席` : '—'}</dd>
        </div>
      </dl>
      <div className={styles.allocationSummaryActions}>
        <p className={styles.note}>選んだ日や時間帯の調整は、下の在庫表から行えます。</p>
        <Button lockedReason={lockedReason} disabled={!canEdit} onClick={onEdit}>基本配分をまとめて{allocation ? '変更' : '設定'}</Button>
      </div>
    </Card>
  )
}

export function GuideAllocationCard({ value, onChange, allocation, totalSeats, activeTableCount, valid, disabled, error, onReload, hoursLink }: {
  value: string
  onChange: (value: string) => void
  allocation: Alloc
  totalSeats: number
  activeTableCount: number
  valid: boolean
  disabled: boolean
  error: string
  onReload?: () => void | Promise<unknown>
  hoursLink?: string
}) {
  const label = 'LINEで受ける席数（各枠）'
  const max = Math.max(0, totalSeats - allocation.ota - allocation.walkin)
  return (
    <Card layout="vertical" padding="spacious" gap="tight" aria-labelledby="rs-alloc-title">
      <CardHeader size="stacked" titleId="rs-alloc-title" title="席と枠の配分（卓とつながる）" />
      <div className={styles.totalLine}>
        <div className={styles.totalText}>
          <p className={styles.totalValue}>1つの時間帯の総数 {totalSeats}席</p>
          <p className={styles.totalSub}>有効な卓 {activeTableCount}卓</p>
        </div>
        <Button variant="text" size="inline" href="/restaurant-test/tables">座席・卓管理で変更する →</Button>
      </div>
      <div className={styles.allocationFields}>
        <Field label={label} optional={false} labelWrap>
          <NumberField aria-label={label} min={1} max={max} disabled={disabled} invalid={value !== '' && !valid}
            value={value} placeholder="例：4" unit="席" note={false} onChange={event => onChange(event.currentTarget.value)}
            data-guide-anchor={hoursLink ? undefined : 'reception.lineSeats'} />
        </Field>
        <div className={styles.allocField}>
          <span className={styles.allocLabel}>電話・店頭の取り置き</span>
          <span className={styles.remainder}>{value && valid ? `${remainingSeats(totalSeats, allocation)}席` : '—'}</span>
        </div>
      </div>
      {value && !valid && !disabled ? <p className={styles.noteInvalid}>1〜{max}席で入力してください。</p> : null}
      <p className={styles.note}>{hoursLink ? '営業日の各枠に適用するため、先に営業時間を設定します。'
        : '予約受付期間内の営業日の全時間帯に適用します。これから受付が始まる日にも自動で適用します。'}</p>
      {hoursLink ? <Button href={hoursLink} data-guide-anchor="reception.lineSeats" data-guide-hours-setup>営業時間を設定する</Button> : null}
      {error ? <Notice tone="danger" action={onReload ? <Button busyLabel="読み込んでいます…" widthReserve="idle" onClick={onReload}>最新の配分を確認する</Button> : undefined}>{error}</Notice> : null}
    </Card>
  )
}

export function AllocationDialog({ scope, dateLabel, time, allocation, totalSeats, busy, error, reload, canRestore, restoreLabel, onChange, onClose, onSave, onRestore }: {
  scope: RestaurantInventoryAllocationWrite['scope']
  dateLabel: string
  time?: string
  allocation: Alloc
  totalSeats: number
  busy: boolean
  error: string
  reload?: () => void | Promise<unknown>
  canRestore: boolean
  restoreLabel: string
  onChange: (allocation: Alloc) => void
  onClose: () => void
  onSave: () => void | Promise<unknown>
  onRestore: () => void | Promise<unknown>
}) {
  const [restoring, setRestoring] = useState(false)
  const title = scope === 'standard' ? '営業日の基本配分を変更' : scope === 'day' ? 'この日の配分を変更' : `${time}の配分を変更`
  const description = scope === 'standard'
    ? '予約受付期間内の営業日の各枠に適用します。個別に設定した日や時間帯はそのままです。'
    : scope === 'day' ? `${dateLabel}の各枠に適用します。個別に変更した時間帯の配分はそのままです。`
      : `${dateLabel} ${time}の枠に適用します。`
  const label = scope === 'standard' ? '基本配分を保存' : scope === 'day' ? 'この日だけ保存' : 'この時間帯だけ保存'
  const [drafts, setDrafts] = useState<Partial<Record<keyof Alloc, string>>>({})
  const inputErrors = useSaveFormErrors()
  const prevAllocationRef = useRef(allocation)
  useEffect(() => {
    setDrafts({}); inputErrors.reset()
  }, [scope, dateLabel, time, inputErrors])
  useEffect(() => {
    const prev = prevAllocationRef.current
    prevAllocationRef.current = allocation
    for (const [key] of dialogFields) if (!Object.is(prev[key], allocation[key])) inputErrors.clear(`allocation.${key}`)
    setDrafts((current) => {
      let changed = false
      const next = { ...current }
      for (const [key] of dialogFields) {
        if (!Object.is(prev[key], allocation[key]) && key in next) {
          delete next[key]
          changed = true
        }
      }
      return changed ? next : current
    })
  }, [allocation, inputErrors])
  const hasIncompleteDraft = dialogFields.some(([key]) => drafts[key] !== undefined)
  const valid = !hasIncompleteDraft && validAllocation(totalSeats, allocation)
  const missing = dialogFields.filter(([key]) => drafts[key] !== undefined && drafts[key]!.trim() === '')
  const entered = { ...allocation, ...Object.fromEntries(missing.map(([key]) => [key, 0])) }
  const blankOnly = missing.length > 0 && Object.values(allocation).every(value => Number.isInteger(value) && value >= 0)
    && validAllocation(totalSeats, entered)
    && !dialogFields.some(([key]) => drafts[key] !== undefined && drafts[key]!.trim() !== '')
  const missingReason = blankOnly ? missingInputsReason(missing.map(([, label]) => ({ label, value: '' }))) : null
  const saveDisabledReason = reload
    ? '最新の配分を確認してから保存してください。'
    : !valid && !blankOnly
      ? 'すべての項目に0以上の整数を入力し、合計を総数以内にしてください。'
      : undefined
  const allocationErrorId = useId()
  return (
    <SaveErrorScope errors={inputErrors}><Dialog open title={title} description={description} designWidth={560} designLayout="stacked" designMinHeight={407} onCancel={onClose} busy={busy}
      footer={<DialogActions align="center" layout="inline">
        <Button disabled={busy} onClick={onClose}>キャンセル</Button>
        <Button variant="primary" disabled={busy || (!valid && !blankOnly) || Boolean(reload)} disabledReason={saveDisabledReason} busy={busy && !restoring} missingInput={{ reason: missingReason, onPress: () => { inputErrors.apply(Object.fromEntries(missing.map(([key, label]) => [`allocation.${key}`, `${label}を入力してください。`]))) } }} onClick={onSave}>{label}</Button>
      </DialogActions>}>
      <div className={styles.allocationDialogBody}>
        <div className={styles.totalLine}><p className={styles.totalValue}>1枠の総数 {totalSeats}席</p></div>
        <div className={styles.allocationFields}>
          {dialogFields.map(([key, label]) => <Field key={key} label={label} optional={false} labelWrap>
            <SaveErrorField names={[`allocation.${key}`]}><NumberField aria-label={label} min={0} max={totalSeats}
              value={drafts[key] ?? (Number.isFinite(allocation[key]) ? String(allocation[key]) : '')} unit="席" note={false}
              aria-describedby={valid || blankOnly ? undefined : allocationErrorId}
              invalid={!valid && !blankOnly} disabled={busy} onChange={event => {
                const raw = event.currentTarget.value
                const trimmed = raw.trim()
                if (trimmed === '') {
                  setDrafts((current) => ({ ...current, [key]: raw }))
                  return
                }
                const parsed = Number(trimmed)
                if (!Number.isFinite(parsed)) {
                  setDrafts((current) => ({ ...current, [key]: raw }))
                  return
                }
                setDrafts((current) => {
                  if (!(key in current)) return current
                  const next = { ...current }
                  delete next[key]
                  return next
                })
                onChange({ ...allocation, [key]: parsed })
              }} /></SaveErrorField>
          </Field>)}
          <div className={styles.allocField}>
            <span className={styles.allocLabel}>電話・店頭の取り置き</span>
            <span className={styles.remainder}>{valid ? `${remainingSeats(totalSeats, allocation)}席` : '—'}</span>
          </div>
        </div>
        <FieldError id={allocationErrorId}>{!valid && !blankOnly ? `各項目に0以上の整数を入力し、合計を${totalSeats}席以内にしてください。` : null}</FieldError>
        {scope === 'standard' ? <p className={styles.note}>予約サイトの配分はmusubo内で管理します。</p> : null}
        {canRestore ? <Button variant="text" busy={restoring} busyLabel="処理中…" widthReserve="idle" disabled={busy || Boolean(reload)} onClick={() => {
          const res = onRestore()
          if (res && typeof (res as Promise<unknown>).finally === 'function') {
            setRestoring(true)
            return (res as Promise<unknown>).finally(() => setRestoring(false))
          }
          return res
        }}>{restoreLabel}</Button> : null}
        {error ? <Notice tone="danger" action={reload ? <Button busyLabel="読み込んでいます…" widthReserve="idle" onClick={reload}>最新の配分を確認する</Button> : undefined}>{error}</Notice> : null}
      </div>
    </Dialog></SaveErrorScope>
  )
}
