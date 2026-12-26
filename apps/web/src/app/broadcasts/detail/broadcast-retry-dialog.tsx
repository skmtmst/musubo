'use client'

/*
 * 一斉配信の失敗の再送の窓。
 * 開いたら専用の口で再送の範囲（今の人数・内訳・停止中の店の人数・版）を1回だけ読み、その範囲を添えて送る。
 * 読んでいる間・読めなかった時は確定できない。押した時に人数や版が変わっていたら送らず、範囲を読み直して
 * 新しい数を見せる（自動では押し直さない）。止めたので送らなかった人は、選んだ時だけ含める。
 */
import { useEffect, useRef, useState } from 'react'
import type { BroadcastRetryScopeSnapshot } from '@line-crm/shared'
import { api } from '@/lib/api'
import { ApiError } from '@/lib/api/transport/errors'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import Checkbox from '@/components/shared/checkbox'
import Notice from '@/components/shared/notice'
import { formatNumber } from '@/lib/format'

type Range = { state: 'loading' } | { state: 'error' } | { state: 'ready'; value: BroadcastRetryScopeSnapshot }

export const RETRY_CHANGED_NOTICE = '送り直す人数が変わりました。新しい数を確かめてから、もう一度押してください。'
export const RETRY_OUT_OF_SCOPE_NOTICE = '送った記録の中に食い違いがあるため、今は送り直せません。しばらくしてから開き直してください。直らない場合はエラー報告へ。'

/** 押した時の断りのうち、範囲を読み直して押し直してもらう物。 */
const isRangeChanged = (caught: unknown) => caught instanceof ApiError && (caught.code === 'BULK_SCOPE_CHANGED' || caught.code === 'VERSION_MISMATCH' || caught.code === 'INVALID_BULK_SCOPE')

const isNonNegativeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0

function isRetryScope(value: unknown, includeStopped: boolean): boolean {
  if (!value || typeof value !== 'object') return false
  const scope = value as Record<string, unknown>
  return (
    isNonNegativeInt(scope.expectedCount) &&
    typeof scope.token === 'string' &&
    scope.token.length > 0 &&
    typeof scope.before === 'string' &&
    scope.before.length > 0 &&
    scope.includeStopped === includeStopped
  )
}

export function isRetryScopeSnapshot(value: unknown): value is BroadcastRetryScopeSnapshot {
  if (!value || typeof value !== 'object') return false
  const data = value as Record<string, unknown>
  if (typeof data.version !== 'number' || !Number.isInteger(data.version) || data.version < 1) return false
  if (!isNonNegativeInt(data.retryableCount) || !isNonNegativeInt(data.inactiveAccountCount) || !isNonNegativeInt(data.outOfScopeUnsentCount)) return false
  const breakdown = data.retryBreakdown as Record<string, unknown> | null | undefined
  if (!breakdown || typeof breakdown !== 'object') return false
  if (!(['rateLimited', 'stopped', 'interpolation', 'coupon', 'unsent'] as const).every((key) => isNonNegativeInt(breakdown[key]))) return false
  const scopes = data.retryScopes as Record<string, unknown> | null | undefined
  if (!scopes || typeof scopes !== 'object') return false
  return isRetryScope(scopes.all, true) && isRetryScope(scopes.withoutStopped, false)
}

export function retryDialogCount(range: Range, includeStopped: boolean): number | null {
  if (range.state !== 'ready') return null
  return (includeStopped ? range.value.retryScopes.all : range.value.retryScopes.withoutStopped).expectedCount
}

export default function BroadcastRetryDialog({ open, broadcastId, onDone, onCancel }: {
  open: boolean
  broadcastId: string
  /** 送り直しを始めた後（知らせの文を渡す）。 */
  onDone: (message: string) => void
  onCancel: () => void
}) {
  const [range, setRange] = useState<Range>({ state: 'loading' })
  const [includeStopped, setIncludeStopped] = useState(false)
  const [changed, setChanged] = useState(false)
  const [failure, setFailure] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const readId = useRef(0)

  const readRange = async (afterChange: boolean) => {
    const id = ++readId.current
    setRange({ state: 'loading' })
    setChanged(afterChange)
    setFailure(undefined)
    try {
      const response = await api.broadcasts.retryScope(broadcastId)
      if (id !== readId.current) return
      setRange(response.success && isRetryScopeSnapshot(response.data) ? { state: 'ready', value: response.data } : { state: 'error' })
    } catch {
      if (id === readId.current) setRange({ state: 'error' })
    }
  }

  const readRangeRef = useRef(readRange)
  readRangeRef.current = readRange
  // 開くたびに読み直す。閉じたら前の読み込みの返事を捨てる。
  useEffect(() => {
    if (!open) { readId.current += 1; return }
    setIncludeStopped(false)
    void readRangeRef.current(false)
  }, [open, broadcastId])

  const confirm = async () => {
    if (busyRef.current || range.state !== 'ready') return
    const snapshot = range.value
    const scope = includeStopped ? snapshot.retryScopes.all : snapshot.retryScopes.withoutStopped
    if (scope.expectedCount === 0) return
    const id = readId.current
    busyRef.current = true
    setBusy(true)
    setFailure(undefined)
    try {
      const response = await api.broadcasts.retryFailed(broadcastId, snapshot.version, scope)
      if (id !== readId.current) return
      if (!response.success) { setFailure(response.error || '送り直せませんでした。'); return }
      const skipped = response.skippedInactiveCount ?? 0
      onDone(`${formatNumber(response.retryTargets ?? 0)}人に送り直しを始めました。${skipped > 0 ? `停止中の店の${formatNumber(skipped)}人には送っていません。` : ''}`)
    } catch (caught) {
      if (id !== readId.current) return
      if (isRangeChanged(caught)) { void readRange(true); return }
      if (caught instanceof ApiError && caught.code === 'OUT_OF_SCOPE_UNSENT_CLAIM') { setFailure(RETRY_OUT_OF_SCOPE_NOTICE); return }
      setFailure(caught instanceof ApiError && caught.code === 'NO_RETRY_TARGET'
        ? '送り直せる人がいなくなりました。閉じて読み直してください。'
        : '送り直せませんでした。状態を読み直してから、もう一度お試しください。')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const snapshot = range.state === 'ready' ? range.value : null
  const count = retryDialogCount(range, includeStopped)
  const breakdown = snapshot?.retryBreakdown
  const hasStoppedOption = (breakdown?.stopped ?? 0) > 0 && !includeStopped
  const description = range.state === 'loading' ? '送り直せる人数を確かめています。'
    : range.state === 'error' ? '送り直せる人数を確かめられませんでした。'
    : count === 0 ? (hasStoppedOption ? '止めた人を除くと、送り直せる人はいません。' : '送り直せる人はいません。')
    : `失敗した人のうち、送り直せる ${formatNumber(count ?? 0)}人へLINEを送ります。送信後は取り消せません。`
  const disabledReason = range.state === 'loading' ? '確かめ終えるまでお待ちください。'
    : range.state === 'error' ? '閉じて、もう一度開いてください。'
    : hasStoppedOption ? '止めた人にも送る場合は、上の項目を選んでください。'
    : '閉じて宛先の状態を確認してください。'
  return (
    <ConfirmDialog
      open={open}
      title="失敗した人へ再送しますか？"
      description={description}
      confirmLabel="再送する"
      confirmDisabled={range.state !== 'ready' || count === 0}
      confirmDisabledReason={disabledReason}
      busy={busy}
      error={failure ?? (changed && range.state === 'ready' ? RETRY_CHANGED_NOTICE : undefined)}
      onConfirm={confirm}
      onCancel={() => { if (!busyRef.current) onCancel() }}
    >
      {snapshot && breakdown ? (
        <div className="space-y-3">
          <ul className="text-ink-secondary space-y-1 text-xs" aria-label="送り直す人の内訳">
            {breakdown.rateLimited > 0 ? <li>{`混み合いで届かなかった ${formatNumber(breakdown.rateLimited)}人`}</li> : null}
            {breakdown.interpolation > 0 ? <li>{`差し込みを解決できなかった ${formatNumber(breakdown.interpolation)}人`}</li> : null}
            {breakdown.coupon > 0 ? <li>{`クーポンが公開されておらず送らなかった ${formatNumber(breakdown.coupon)}人`}</li> : null}
            {breakdown.unsent > 0 ? <li>{`送れていない ${formatNumber(breakdown.unsent)}人`}</li> : null}
            {breakdown.stopped > 0 ? <li>{`止めたので送らなかった ${formatNumber(breakdown.stopped)}人`}</li> : null}
          </ul>
          {snapshot.inactiveAccountCount > 0 ? (
            <p className="text-ink-secondary text-xs">{`停止中の店の${formatNumber(snapshot.inactiveAccountCount)}人には送りません。`}</p>
          ) : null}
          {breakdown.stopped > 0 ? (
            <Checkbox checked={includeStopped} onCheckedChange={setIncludeStopped} disabled={busy}>
              {`止めたので送らなかった ${formatNumber(breakdown.stopped)}人にも送る`}
            </Checkbox>
          ) : null}
          {includeStopped ? <Notice tone="warn" role="status" message="止めた配信の続きも送ります。文面を確かめてください。" /> : null}
        </div>
      ) : null}
    </ConfirmDialog>
  )
}
