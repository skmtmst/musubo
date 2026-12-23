'use client'

/*
 * 確認待ちの注文に、配達サービスの画面で確かめた結果を記録する窓。
 *
 * ここから配達サービスへは何も送らない。記録するのは「通っていた・通っていなかった」だけ。
 * 窓を開いた時の注文の版と送信の印を付けて送り、ほかの人が先に記録していたら書かない。
 */

import { ClipboardCheck } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import Button from '@/components/shared/button'
import Notice from '@/components/shared/notice'
import OperationTargetSummary from '@/components/shared/operation-target-summary'
import RadioCard, { RadioCardGroup } from '@/components/shared/radio-card'
import Select from '@/components/shared/select'
import { ApiError } from '@/lib/api'
import { knownValue } from '@/lib/known-value'
import {
  DELIVERY_SERVICE_LABELS,
  restaurantDeliveryApi,
  type DeliveryCancelReasonCode,
  type DeliveryConfirmOutcome,
  type DeliveryOrderDetailData,
  type DeliveryPendingResult,
} from '@/lib/restaurant-delivery-api'
import { DialogField, RsDialog } from '@/v8/restaurant/booking-kit/public/parts/index'
import {
  claimDeliveryOrderInFlight,
  isDeliveryOrderInFlight,
  releaseDeliveryOrderInFlight,
  resolvePersistedUnconfirmedOrder,
  type DeliveryNoticeState,
} from './bulk-accept'
import { CANCEL_REASON_OPTIONS, DASH, errorMessage, formatOrderNumber, formatYen } from './format'
import { appliedResultText, isPendingSending, PENDING_SENDING_REASON, pendingActionWord } from './pending-result'
import styles from './delivery.module.css'

const WIDTH = 560
const TOP = 160

interface ConfirmTarget {
  ticket: object
  accountId: string
  orderId: string
  orderNumber: string
  serviceLabel: string
  totalAmount: number | null
  version: number
  pending: DeliveryPendingResult
}

/** 窓を開いた後に、ほかの人が記録した・注文が進んだ時の返事。 */
const CHANGED_CODES = new Set(['STALE_ORDER', 'STALE_PENDING', 'NOTHING_TO_CONFIRM'])

export function useConfirmDeliveryResult({ selectedAccountId, openOrderId, canManage, store, loadOrders, loadDetail, setNotice }: {
  selectedAccountId: string | null
  /** いま詳細を開いている注文（URL の id）。変わったら窓を閉じる。 */
  openOrderId: string | null
  canManage: boolean
  store: { id: string; name: string } | null
  loadOrders: (silent?: boolean) => Promise<unknown>
  loadDetail: (id: string, silent?: boolean) => Promise<void>
  setNotice: (notice: DeliveryNoticeState | null) => void
}) {
  const [target, setTarget] = useState<ConfirmTarget | null>(null)
  const [outcome, setOutcome] = useState<DeliveryConfirmOutcome | null>(null)
  const [reasonCode, setReasonCode] = useState<DeliveryCancelReasonCode | ''>('')
  const [missing, setMissing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ticketRef = useRef<object | null>(null)
  const busyRef = useRef(false)
  const live = useRef({ selectedAccountId, openOrderId, canManage, loadOrders, loadDetail, setNotice })
  live.current = { selectedAccountId, openOrderId, canManage, loadOrders, loadDetail, setNotice }

  const clear = useCallback(() => {
    ticketRef.current = null
    busyRef.current = false
    setBusy(false)
    setTarget(null)
  }, [])

  /* アカウント・権限・開いている注文が変わったら閉じる。別の店や別の注文へ記録させない。 */
  useEffect(() => { clear() }, [selectedAccountId, openOrderId, canManage, clear])
  useEffect(() => () => { ticketRef.current = null }, [])

  const open = useCallback((order: DeliveryOrderDetailData['order']) => {
    if (!canManage || !selectedAccountId || !order.pendingResult || isPendingSending(order.pendingResult)) return
    if (typeof order.version !== 'number' || !Number.isSafeInteger(order.version)) {
      setNotice({ tone: 'danger', text: '注文を読み直してから操作してください。' })
      return
    }
    const ticket = {}
    ticketRef.current = ticket
    setOutcome(null)
    setReasonCode('')
    setMissing(false)
    setError(null)
    setTarget({
      ticket,
      accountId: selectedAccountId,
      orderId: order.id,
      orderNumber: order.orderNumber,
      serviceLabel: order.serviceLabel || knownValue(DELIVERY_SERVICE_LABELS, order.service, '配達サービス'),
      totalAmount: order.totalAmount,
      version: order.version,
      pending: order.pendingResult,
    })
  }, [canManage, selectedAccountId, setNotice])

  const close = useCallback(() => {
    if (!busyRef.current) clear()
  }, [clear])

  const needsReason = target?.pending.action === 'cancel' && outcome === 'applied'

  const submit = useCallback(async () => {
    if (!target || busyRef.current || ticketRef.current !== target.ticket) return
    if (!live.current.canManage || live.current.selectedAccountId !== target.accountId) return
    if (!outcome || (needsReason && !reasonCode)) {
      setMissing(true)
      return
    }
    if (isDeliveryOrderInFlight(target.orderId, target.accountId)) {
      setError(`${PENDING_SENDING_REASON}。`)
      return
    }
    busyRef.current = true
    setBusy(true)
    setError(null)
    const flight = claimDeliveryOrderInFlight({ accountId: target.accountId, storeId: store?.id ?? null, orderId: target.orderId, source: 'single' })
    const isCurrent = () => ticketRef.current === target.ticket
    /* 窓を離れていても、同じ店を見ている間は結果を知らせる。詳細は、同じ注文を開いている時だけ読み直す。 */
    const isSameStore = () => live.current.selectedAccountId === target.accountId
    const reload = async () => {
      await Promise.all([
        live.current.loadOrders(true),
        live.current.openOrderId === target.orderId ? live.current.loadDetail(target.orderId, true) : undefined,
      ])
    }
    try {
      const result = await restaurantDeliveryApi.confirmResult(target.accountId, target.orderId, {
        expectedVersion: target.version,
        expectedPendingId: target.pending.id,
        outcome,
        ...(needsReason && reasonCode ? { reasonCode } : {}),
      })
      /* 別の操作の結果がまだ分からない時は、まとめて受け付けの「確認できない」の知らせも残す。 */
      const remaining = result.pendingResult ?? null
      const remainingUnread = outcome === 'not_applied' && result.pendingResult === undefined
      if (!remaining && !remainingUnread) resolvePersistedUnconfirmedOrder(target.accountId, target.orderId)
      if (isCurrent()) clear()
      if (!isSameStore()) return
      const number = formatOrderNumber(target.orderNumber)
      live.current.setNotice({
        tone: remaining || remainingUnread ? 'warn' : 'success',
        text: remaining
          ? `${number} の「${pendingActionWord(target.pending.action)}」の結果を記録しました。「${pendingActionWord(remaining.action)}」の結果もまだ分かっていません。続けて注文の詳細で記録してください。`
          : remainingUnread
            ? `${number} は「通っていなかった」と記録しました。ほかに確認待ちの操作が残っているか確かめられませんでした。注文の詳細で今の状態を確かめてください。`
            : outcome === 'not_applied'
              ? `${number} は「通っていなかった」と記録しました。もう一度操作できます。`
              : result.orderChanged
                ? `${number} は「通っていた」と記録し、「${result.order.statusLabel}」に進めました。`
                : `${number} は「通っていた」と記録しました。注文は先に進んでいたため、状態は変えていません。`,
      })
      await reload()
    } catch (err) {
      if (err instanceof ApiError && err.code === 'NOTHING_TO_CONFIRM') resolvePersistedUnconfirmedOrder(target.accountId, target.orderId)
      if (!isSameStore()) return
      if (err instanceof ApiError && err.code && CHANGED_CODES.has(err.code)) {
        if (isCurrent()) clear()
        live.current.setNotice({ tone: 'warn', text: `${formatOrderNumber(target.orderNumber)} は、ほかの人が先に記録したか、注文の状態が変わっていました。今の状態を確かめてください。` })
        await reload()
        return
      }
      if (!isCurrent()) {
        live.current.setNotice({ tone: 'danger', text: `${formatOrderNumber(target.orderNumber)} の結果を記録できたか確認できません。注文の詳細で今の状態を確かめてください。` })
        await reload()
        return
      }
      setError(err instanceof ApiError
        ? errorMessage(err, '結果を記録できませんでした。もう一度お試しください。')
        : '通信が途切れたため、記録できたか確認できません。もう一度［結果を記録する］を押してください。先に記録できていた時は、二重には記録されません。')
    } finally {
      releaseDeliveryOrderInFlight(flight)
      if (isCurrent()) {
        busyRef.current = false
        setBusy(false)
      }
    }
  }, [target, outcome, needsReason, reasonCode, store, clear])

  const amount = target ? formatYen(target.totalAmount) : DASH
  const outcomeMissing = missing && !outcome
  const reasonMissing = missing && needsReason && !reasonCode
  const word = target ? pendingActionWord(target.pending.action) : ''

  const dialog = target && canManage && target.accountId === selectedAccountId && target.orderId === openOrderId ? (
    <RsDialog
      open
      title="配達サービスで確かめた結果を記録"
      width={WIDTH}
      top={TOP}
      busy={busy}
      dirty={outcome !== null}
      onCancel={close}
      actions={(
        <>
          <Button onClick={close} disabled={busy}>キャンセル</Button>
          <Button variant="primary" busy={busy} busyLabel="記録中…" widthReserve="idle" onClick={() => { void submit() }}>
            <ClipboardCheck size={16} aria-hidden="true" />結果を記録する
          </Button>
        </>
      )}
    >
      <OperationTargetSummary accounts={[{ id: target.accountId }]} store={store ?? { id: '' }} />
      <p className={styles.dialogLead}>
        {`${formatOrderNumber(target.orderNumber)}（${target.serviceLabel}${amount === DASH ? '' : `・${amount}`}）の「${word}」が通ったか分かっていません。${target.serviceLabel}の画面で注文の状態を見てから選んでください。ここから${target.serviceLabel}へは何も送りません。`}
      </p>
      <RadioCardGroup legend={`${target.serviceLabel}の画面ではどうなっていましたか？`} legendVisible className={styles.outcomeChoices} invalid={outcomeMissing}>
        <RadioCard
          name="delivery-confirm-outcome" value="applied" variant="row" title="通っていた"
          note={appliedResultText(target.pending.action)}
          checked={outcome === 'applied'} disabled={busy} invalid={outcomeMissing}
          onChange={() => { setOutcome('applied'); setMissing(false); setError(null) }}
        />
        <RadioCard
          name="delivery-confirm-outcome" value="not_applied" variant="row" title="通っていなかった"
          note="注文は今の状態のままです。もう一度操作できるようになります。"
          checked={outcome === 'not_applied'} disabled={busy} invalid={outcomeMissing}
          onChange={() => { setOutcome('not_applied'); setMissing(false); setError(null) }}
        />
      </RadioCardGroup>
      {needsReason ? (
        <DialogField label="キャンセルの理由" kind="select" optional={false}>
          <Select
            aria-label="キャンセルの理由" size="full" disabled={busy} value={reasonCode} aria-invalid={reasonMissing || undefined}
            onChange={(value) => { setReasonCode(value as DeliveryCancelReasonCode); setMissing(false) }}
            options={[{ value: '', label: '理由を選ぶ' }, ...CANCEL_REASON_OPTIONS.map((option) => ({ value: option.value, label: option.label }))]}
          />
        </DialogField>
      ) : null}
      {outcomeMissing || reasonMissing ? (
        <Notice tone="danger" density="compact">{outcomeMissing ? '記録できません。どちらかを選んでください。' : '記録できません。キャンセルの理由を選んでください。'}</Notice>
      ) : null}
      {error ? <Notice tone="danger" density="compact">{error}</Notice> : null}
    </RsDialog>
  ) : null

  return { open, isOpen: dialog !== null, dialog }
}
