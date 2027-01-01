'use client'

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { withHonorific } from '@line-crm/shared'
import { Check, RotateCcw, Ticket, User } from 'lucide-react'
import StoreDeviceCustomerPicker from '@/components/layout/store-device-customer-picker'
import { describeApiFailure } from '@/components/shared/api-error-message'
import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import Dialog from '@/components/shared/dialog'
import EntitySelect from '@/components/shared/entity-select'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import { isSaveConflict } from '@/components/shared/save-conflict'
import StatusBadge from '@/components/shared/status-badge'
import { notifyToast } from '@/components/shared/toast'
import TruncatedText from '@/components/shared/truncated-text'
import { usePageTitle } from '@/components/shell/page-chrome'
import { ApiError } from '@/lib/api'
import { getApiErrorCode } from '@/lib/api/transport/errors'
import { formatNumber } from '@/lib/format'
import { jstCalendar, jstDate } from '@/lib/jst-datetime'
import {
  restaurantTestApi,
  type StoreCustomerPass,
  type StoreCustomerPassUnusableReason,
  type StoreCustomerPassUse,
} from '@/lib/restaurant-test-api'
import {
  formatStoreDeviceMaskedPhone,
  jstHmFromIso,
  jstTodayYmd,
  useStoreDeviceCheckoutContext,
  type StoreDeviceCheckoutCustomer,
} from '@/lib/store-device-checkout'
import { useIsStoreDevice } from '@/lib/store-device-identity'
import {
  clearStoreDeviceOperator,
  ensureStoreDeviceOperator,
  isStoreDeviceOperatorError,
  requestStoreDeviceOperatorSelection,
  useStoreDeviceOperator,
} from '@/lib/store-device-operator-state'
import styles from './store-device-passes.module.css'

const INTERRUPTED_OP_STORAGE_KEY = 'lh_store_pass_interrupted_v1'

const makeIdempotencyKey = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `pass-op-${Date.now()}-${Math.random().toString(36).slice(2)}`

const pad2 = (n: number) => String(n).padStart(2, '0')

function formatPassDay(iso: string | null | undefined): string {
  if (!iso) return '—'
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return '—'
  return jstDate(new Date(ms)).replaceAll('-', '/')
}

function formatUseTimestamp(iso: string | null | undefined): string {
  if (!iso) return '—'
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return '—'
  const cal = jstCalendar(new Date(ms))
  return `${pad2(cal.getUTCMonth() + 1)}/${pad2(cal.getUTCDate())} ${pad2(cal.getUTCHours())}:${pad2(cal.getUTCMinutes())}`
}

function describeUnusableReason(
  reason: StoreCustomerPassUnusableReason | null,
  pass: StoreCustomerPass,
): { badge: { label: string; tone: 'neutral' | 'warning' | 'info' }; detail: string } {
  switch (reason) {
    case 'used_up':
      return {
        badge: { label: '使い切り', tone: 'neutral' },
        detail: '残り回数が 0 回のため使えません。',
      }
    case 'expired':
      return {
        badge: { label: '期限切れ', tone: 'warning' },
        detail: `有効期限（${formatPassDay(pass.expires_at)}）を過ぎているため使えません。`,
      }
    case 'not_started':
      return {
        badge: { label: '利用開始前', tone: 'info' },
        detail: `利用開始日（${formatPassDay(pass.valid_from)}）より前のため、まだ使えません。`,
      }
    case 'billing_stopped':
      return {
        badge: { label: '支払い確認中', tone: 'warning' },
        detail: 'お支払いが止まっているため現在使えません。管理画面で確認してください。',
      }
    case 'revoked':
      return {
        badge: { label: '失効済み', tone: 'neutral' },
        detail: '管理画面で失効されているため使えません。',
      }
    default:
      return {
        badge: { label: '利用不可', tone: 'neutral' },
        detail: '現在この回数券は使えません。',
      }
  }
}

function classifyOperationFailure(
  caught: unknown,
  action: 'use' | 'reverse',
):
  | { kind: 'operator' }
  | { kind: 'network'; message: string }
  | {
      kind: 'rejected'
      code: 'store_pass_unavailable' | 'store_pass_restore_limit' | 'idempotency_conflict' | 'other'
      message: string
    }
  | { kind: 'refused'; message: string } {
  if (isStoreDeviceOperatorError(caught)) {
    return { kind: 'operator' }
  }
  const status = caught instanceof ApiError ? caught.status : undefined
  const code = getApiErrorCode(caught)
  if (isSaveConflict(caught)) {
    if (code === 'store_pass_restore_limit') {
      return {
        kind: 'rejected',
        code: 'store_pass_restore_limit',
        message:
          '取り消すと購入時の元の枚数を超えるため、この画面からは取り消せません。［一覧を読み直す］で現在の回数を確認し、回数の調整が必要な場合は管理画面の友だち詳細から行ってください。',
      }
    }
    if (code === 'idempotency_conflict') {
      return {
        kind: 'rejected',
        code: 'idempotency_conflict',
        message:
          '同じ操作番号が別の操作で使われているため送信を止めました。［一覧を読み直す］を押して残り回数と使用記録を確認してから、もう一度最初から操作してください。',
      }
    }
    return {
      kind: 'rejected',
      code: code === 'store_pass_unavailable' ? 'store_pass_unavailable' : 'other',
      message:
        action === 'reverse'
          ? 'この使用記録は取り消せません（すでに取り消し済みか、有効期限切れ・失効の可能性があります）。［一覧を読み直す］を押して最新の使用記録を確認してください。'
          : 'この回数券は現在使えません（残り回数が 0 回になったか、有効期限切れ・失効の可能性があります）。［一覧を読み直す］を押して最新の状態を確認してください。',
    }
  }
  if (typeof status !== 'number' || status === 408 || status === 429 || status >= 500) {
    return {
      kind: 'network',
      message:
        '通信に失敗したため、記録できたか確認できませんでした。［もう一度］を押すと二重に減らさず同じ操作キーで確かめます。画面を読み直したときは「使用した記録」を確認してください。',
    }
  }
  return {
    kind: 'refused',
    message: describeApiFailure(caught, action === 'reverse' ? '回数券の取り消し' : '回数券の使用記録'),
  }
}

type InterruptedMarker = {
  accountId: string
  storeId: string
  friendId: string
  friendName: string
  passName: string
  action: 'use' | 'reverse'
}

function readInterruptedMarker(): InterruptedMarker | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.sessionStorage.getItem(INTERRUPTED_OP_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<InterruptedMarker>
    if (
      typeof parsed.accountId === 'string'
      && typeof parsed.storeId === 'string'
      && typeof parsed.friendId === 'string'
      && typeof parsed.passName === 'string'
      && (parsed.action === 'use' || parsed.action === 'reverse')
    ) {
      return {
        accountId: parsed.accountId,
        storeId: parsed.storeId,
        friendId: parsed.friendId,
        friendName: typeof parsed.friendName === 'string' ? parsed.friendName : '',
        passName: parsed.passName,
        action: parsed.action,
      }
    }
  } catch {
    // ignore storage errors
  }
  return null
}

function writeInterruptedMarker(marker: InterruptedMarker | null): void {
  if (typeof window === 'undefined') return
  try {
    if (!marker) {
      window.sessionStorage.removeItem(INTERRUPTED_OP_STORAGE_KEY)
    } else {
      window.sessionStorage.setItem(INTERRUPTED_OP_STORAGE_KEY, JSON.stringify(marker))
    }
  } catch {
    // ignore storage errors
  }
}

type PendingPassOperation = {
  scopeKey: string
  accountId: string
  storeId: string
  friendId: string
  friendName: string
  passId: string
  passName: string
  expiresAt: string
  action: 'use' | 'reverse'
  operationId: string | null
  remainingBefore: number
  remainingAfter: number
  idempotencyKey: string
  dialogOpen: boolean
  phase: 'confirm' | 'network_error' | 'rejected_error' | 'refused_error'
  errorMessage: string
}

type PassesLoadState = {
  scopeKey: string
  status: 'loading' | 'ready' | 'error'
  items: StoreCustomerPass[]
  error: string
}

function StoreDevicePassesInner() {
  usePageTitle('回数券')
  const searchParams = useSearchParams()
  const isStoreDevice = useIsStoreDevice()

  const {
    accountId,
    storeName,
    stores,
    selectedStoreId,
    setSelectedStoreId,
    storeLoading,
    storeError,
    reloadStores,
    canAct,
    writeLockedReason,
    markSyncedNow,
    markNetworkErrorIfOffline,
    registerRetryHandler,
  } = useStoreDeviceCheckoutContext()

  const activeOperator = useStoreDeviceOperator(selectedStoreId || undefined)

  const urlStoreId = searchParams?.get('storeId')?.trim() ?? ''
  const urlFriendId = searchParams?.get('friendId')?.trim() ?? ''
  const urlReservationId = searchParams?.get('reservationId')?.trim() ?? ''
  const urlDate = searchParams?.get('date')?.trim() ?? ''
  const urlQuery = searchParams?.get('q')?.trim() ?? ''

  const [selectedCustomer, setSelectedCustomer] = useState<StoreDeviceCheckoutCustomer | null>(null)
  const [customerScopeKey, setCustomerScopeKey] = useState('')
  const [pickerReload, setPickerReload] = useState(0)
  const [passesReload, setPassesReload] = useState(0)
  const [deepLinkError, setDeepLinkError] = useState('')
  const [deepLinkUnresolved, setDeepLinkUnresolved] = useState(false)
  const [deepLinkLoading, setDeepLinkLoading] = useState(false)
  const [deepLinkRetry, setDeepLinkRetry] = useState(0)

  const selectionGenRef = useRef(0)
  const hasManualSelectionRef = useRef(false)
  const navSignature = `${urlStoreId}\u0000${urlReservationId}\u0000${urlFriendId}\u0000${urlDate}\u0000${urlQuery}`
  const lastNavSignatureRef = useRef(navSignature)
  if (lastNavSignatureRef.current !== navSignature) {
    lastNavSignatureRef.current = navSignature
    hasManualSelectionRef.current = false
    selectionGenRef.current += 1
  }

  const [passesState, setPassesState] = useState<PassesLoadState>({
    scopeKey: '',
    status: 'loading',
    items: [],
    error: '',
  })

  const [pendingOp, setPendingOp] = useState<PendingPassOperation | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const inFlightRef = useRef(false)
  const [lastResultMessage, setLastResultMessage] = useState<{ scopeKey: string; text: string } | null>(null)
  const [reloadCheckNotice, setReloadCheckNotice] = useState<{ scopeKey: string; text: string } | null>(null)

  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const appliedUrlStoreRef = useRef('')
  useEffect(() => {
    if (!urlStoreId || stores.length === 0) return
    const key = `${accountId}:${urlStoreId}`
    if (appliedUrlStoreRef.current === key) return
    if (stores.some((item) => item.id === urlStoreId)) {
      appliedUrlStoreRef.current = key
      if (selectedStoreId !== urlStoreId) {
        setSelectedStoreId(urlStoreId)
      }
    }
  }, [accountId, selectedStoreId, setSelectedStoreId, stores, urlStoreId])

  const storeScopeKey = `${accountId}\u0000${selectedStoreId}`
  const activeCustomer = customerScopeKey === storeScopeKey ? selectedCustomer : null
  const currentStoreScopeRef = useRef(storeScopeKey)
  currentStoreScopeRef.current = storeScopeKey

  const prevStoreScopeRef = useRef(storeScopeKey)
  useEffect(() => {
    if (prevStoreScopeRef.current === storeScopeKey) return
    prevStoreScopeRef.current = storeScopeKey
    selectionGenRef.current += 1
    loadSeqRef.current += 1
    if (
      urlStoreId
      && selectedStoreId
      && selectedStoreId !== urlStoreId
      && appliedUrlStoreRef.current === `${accountId}:${urlStoreId}`
    ) {
      hasManualSelectionRef.current = true
    }
    setSelectedCustomer(null)
    setCustomerScopeKey('')
    setDeepLinkError('')
    setDeepLinkUnresolved(false)
    setDeepLinkLoading(false)
    setLastResultMessage(null)
    setReloadCheckNotice(null)
    setPendingOp((prev) => (prev?.phase === 'network_error' ? { ...prev, dialogOpen: false } : null))
  }, [accountId, selectedStoreId, storeScopeKey, urlStoreId])

  const selectCustomerForCurrentStore = useCallback(
    (customer: StoreDeviceCheckoutCustomer | null) => {
      if (inFlightRef.current) return
      hasManualSelectionRef.current = true
      selectionGenRef.current += 1
      loadSeqRef.current += 1
      setSelectedCustomer(customer)
      setCustomerScopeKey(customer ? storeScopeKey : '')
      setDeepLinkLoading(false)
      setDeepLinkError('')
      setDeepLinkUnresolved(false)
      setPendingOp((prev) => (prev?.phase === 'network_error' ? { ...prev, dialogOpen: false } : null))
      setLastResultMessage(null)
      setReloadCheckNotice(null)
    },
    [storeScopeKey],
  )

  // 予約の詳細から遷移したとき（予約ID一致のみ）、または画面再読込時に直前の操作対象 friendId が記録されているときだけ対象を引き当てる
  // 名前検索の結果（1件でも）からの自動選択や、人が手動で選んだ後の上書きは一切行わない
  const appliedDeepLinkRef = useRef('')
  useEffect(() => {
    if (!accountId || !selectedStoreId) return
    if (hasManualSelectionRef.current) return
    if (urlStoreId && stores.some((s) => s.id === urlStoreId) && selectedStoreId !== urlStoreId) {
      return
    }
    const interrupted = !urlReservationId && !urlFriendId ? readInterruptedMarker() : null
    const interruptedFriendId =
      interrupted && interrupted.accountId === accountId && interrupted.storeId === selectedStoreId
        ? interrupted.friendId
        : ''
    if (!urlReservationId && !urlFriendId && !interruptedFriendId) return

    const linkKey = `${accountId}:${selectedStoreId}:${urlReservationId}:${urlFriendId}:${interruptedFriendId}:${urlDate}:${deepLinkRetry}`
    if (appliedDeepLinkRef.current === linkKey) return
    appliedDeepLinkRef.current = linkKey

    let active = true
    const gen = ++selectionGenRef.current
    const targetAccountId = accountId
    const targetStoreId = selectedStoreId
    const targetStoreScope = `${targetAccountId}\u0000${targetStoreId}`
    setDeepLinkLoading(true)
    setDeepLinkError('')
    setDeepLinkUnresolved(false)
    const lookupDate =
      urlReservationId && /^\d{4}-\d{2}-\d{2}$/.test(urlDate) ? urlDate : jstTodayYmd()

    const canApplyAutoSelection = () =>
      active
      && mountedRef.current
      && !hasManualSelectionRef.current
      && gen === selectionGenRef.current
      && currentStoreScopeRef.current === targetStoreScope

    void (async () => {
      try {
        const byDate = await restaurantTestApi.checkoutCustomers(targetAccountId, {
          storeId: targetStoreId,
          date: lookupDate,
        })
        if (!canApplyAutoSelection()) return
        const list = byDate.data ?? []

        if (urlReservationId) {
          // 予約詳細から来たときは reservationId が完全一致する本人のみを自動選択する（名前検索や先頭要素へのフォールバックは禁止）
          const exactReservationMatch =
            list.find(
              (item) =>
                Boolean(item.reservationId)
                && item.reservationId === urlReservationId
                && (!urlFriendId || item.friendId === urlFriendId),
            ) ?? null
          if (exactReservationMatch) {
            setSelectedCustomer(exactReservationMatch)
            setCustomerScopeKey(targetStoreScope)
            setDeepLinkUnresolved(false)
          } else {
            setDeepLinkUnresolved(true)
          }
        } else if (urlFriendId) {
          const exactFriendMatch = list.find((item) => item.friendId === urlFriendId) ?? null
          setSelectedCustomer(
            exactFriendMatch ?? {
              friendId: urlFriendId,
              displayName: urlQuery || 'LINEのお客さま',
              customerName: urlQuery || null,
              maskedPhone: null,
              reservationId: null,
              tableLabel: null,
              startsAt: null,
              status: null,
            },
          )
          setCustomerScopeKey(targetStoreScope)
        } else if (interruptedFriendId && interrupted) {
          // 中断印の friendId が日別一覧に無い場合も、別人の検索結果へフォールバックせず記録された本人 ID だけを照合する
          const exactInterruptedMatch =
            list.find((item) => item.friendId === interruptedFriendId) ?? null
          setSelectedCustomer(
            exactInterruptedMatch ?? {
              friendId: interruptedFriendId,
              displayName: interrupted.friendName || 'LINEのお客さま',
              customerName: interrupted.friendName || null,
              maskedPhone: null,
              reservationId: null,
              tableLabel: null,
              startsAt: null,
              status: null,
            },
          )
          setCustomerScopeKey(targetStoreScope)
        }
        markSyncedNow()
      } catch (caught) {
        if (!canApplyAutoSelection()) return
        const offline = markNetworkErrorIfOffline(caught)
        setDeepLinkError(
          offline
            ? '通信が切れているため予約のお客さま情報を読み込めませんでした。'
            : describeApiFailure(caught, 'お客さま情報の読み込み'),
        )
      } finally {
        if (canApplyAutoSelection()) {
          setDeepLinkLoading(false)
        }
      }
    })()

    return () => {
      active = false
    }
  }, [
    accountId,
    deepLinkRetry,
    markNetworkErrorIfOffline,
    markSyncedNow,
    selectedStoreId,
    stores,
    urlDate,
    urlFriendId,
    urlQuery,
    urlReservationId,
    urlStoreId,
  ])

  useEffect(() => {
    registerRetryHandler(async () => {
      setPickerReload((n) => n + 1)
      setPassesReload((n) => n + 1)
    })
  }, [registerRetryHandler])

  const passScopeKey =
    accountId && selectedStoreId && activeCustomer
      ? `${accountId}\u0000${selectedStoreId}\u0000${activeCustomer.friendId}`
      : ''
  const currentPassScopeRef = useRef(passScopeKey)
  currentPassScopeRef.current = passScopeKey
  const pendingOpRef = useRef(pendingOp)
  pendingOpRef.current = pendingOp

  const loadSeqRef = useRef(0)
  const loadPasses = useCallback(
    async (scope: string, targetAccountId: string, targetStoreId: string, targetFriendId: string) => {
      if (!scope || !targetAccountId || !targetStoreId || !targetFriendId) return
      const seq = ++loadSeqRef.current
      setPassesState({
        scopeKey: scope,
        status: 'loading',
        items: [],
        error: '',
      })
      try {
        const res = await restaurantTestApi.customerPasses(
          targetAccountId,
          targetStoreId,
          targetFriendId,
        )
        if (!mountedRef.current || seq !== loadSeqRef.current || currentPassScopeRef.current !== scope) return
        setPassesState({
          scopeKey: scope,
          status: 'ready',
          items: Array.isArray(res.data) ? res.data : [],
          error: '',
        })
        const interrupted = readInterruptedMarker()
        if (
          interrupted
          && interrupted.accountId === targetAccountId
          && interrupted.storeId === targetStoreId
          && interrupted.friendId === targetFriendId
        ) {
          writeInterruptedMarker(null)
          setReloadCheckNotice({
            scopeKey: scope,
            text: `直前の通信が中断されたため、最新の回数券一覧と使用記録を先に読み直しました。「${interrupted.passName}」が下の使用記録に反映されているか確かめてから操作してください（自動での再送はしていません）。`,
          })
        }
        markSyncedNow()
      } catch (caught) {
        if (!mountedRef.current || seq !== loadSeqRef.current || currentPassScopeRef.current !== scope) return
        const offline = markNetworkErrorIfOffline(caught)
        setPassesState({
          scopeKey: scope,
          status: 'error',
          items: [],
          error: offline
            ? '通信が切れているためお客さまの回数券を読み込めませんでした。'
            : describeApiFailure(caught, '回数券の読み込み'),
        })
      }
    },
    [markNetworkErrorIfOffline, markSyncedNow],
  )

  useEffect(() => {
    if (!passScopeKey || !activeCustomer) {
      loadSeqRef.current += 1
      return
    }
    void loadPasses(passScopeKey, accountId, selectedStoreId, activeCustomer.friendId)
  }, [accountId, activeCustomer, loadPasses, passScopeKey, passesReload, selectedStoreId])

  // 店や友だちを切り替えた瞬間から前の人の券を絶対に出さない
  const scopedReady = passesState.scopeKey === passScopeKey
  const visibleStatus: 'idle' | 'loading' | 'ready' | 'error' = !passScopeKey
    ? 'idle'
    : scopedReady
      ? passesState.status
      : 'loading'
  const visiblePasses = scopedReady && passesState.status === 'ready' ? passesState.items : []
  const visibleLoadError = scopedReady && passesState.status === 'error' ? passesState.error : ''

  const usablePasses = useMemo(
    () => visiblePasses.filter((item) => item.unusableReason === null),
    [visiblePasses],
  )
  const unusablePasses = useMemo(
    () => visiblePasses.filter((item) => item.unusableReason !== null),
    [visiblePasses],
  )
  const activeUses = useMemo(() => {
    const entries: Array<{ pass: StoreCustomerPass; use: StoreCustomerPassUse }> = []
    for (const pass of visiblePasses) {
      for (const use of pass.uses ?? []) {
        entries.push({ pass, use })
      }
    }
    entries.sort(
      (a, b) =>
        Date.parse(b.use.created_at) - Date.parse(a.use.created_at)
        || b.use.id.localeCompare(a.use.id),
    )
    return entries
  }, [visiblePasses])

  const scopedPendingOp =
    pendingOp && pendingOp.accountId === accountId && pendingOp.storeId === selectedStoreId
      ? pendingOp
      : null
  const currentCustomerOp =
    scopedPendingOp && scopedPendingOp.scopeKey === passScopeKey ? scopedPendingOp : null
  const hasUnsettledNetworkOp = scopedPendingOp?.phase === 'network_error'

  const runWithOperator = useCallback(
    (fn: () => void, reason: string, expectedScope: string) => {
      const expectedGen = selectionGenRef.current
      const guarded = () => {
        if (
          !mountedRef.current
          || currentPassScopeRef.current !== expectedScope
          || selectionGenRef.current !== expectedGen
        ) {
          return
        }
        fn()
      }
      if (isStoreDevice) {
        ensureStoreDeviceOperator(selectedStoreId, guarded, reason)
      } else {
        guarded()
      }
    },
    [isStoreDevice, selectedStoreId],
  )

  const handleRequestUse = (pass: StoreCustomerPass) => {
    if (!activeCustomer || !passScopeKey || writeLockedReason || hasUnsettledNetworkOp || inFlightRef.current) {
      return
    }
    if (pass.unusableReason !== null) return
    const targetCustomer = activeCustomer
    const targetScope = passScopeKey
    const targetAccountId = accountId
    const targetStoreId = selectedStoreId
    runWithOperator(
      () => {
        setLastResultMessage(null)
        setReloadCheckNotice(null)
        setPendingOp({
          scopeKey: targetScope,
          accountId: targetAccountId,
          storeId: targetStoreId,
          friendId: targetCustomer.friendId,
          friendName: targetCustomer.customerName || targetCustomer.displayName,
          passId: pass.id,
          passName: pass.name,
          expiresAt: pass.expires_at,
          action: 'use',
          operationId: null,
          remainingBefore: pass.remaining,
          remainingAfter: Math.max(0, pass.remaining - 1),
          idempotencyKey: makeIdempotencyKey(),
          dialogOpen: true,
          phase: 'confirm',
          errorMessage: '',
        })
      },
      '回数券を使う前に、操作する担当者を選んでください。',
      targetScope,
    )
  }

  const handleRequestReverse = (pass: StoreCustomerPass, use: StoreCustomerPassUse) => {
    if (!activeCustomer || !passScopeKey || writeLockedReason || hasUnsettledNetworkOp || inFlightRef.current) {
      return
    }
    const targetCustomer = activeCustomer
    const targetScope = passScopeKey
    const targetAccountId = accountId
    const targetStoreId = selectedStoreId
    runWithOperator(
      () => {
        setLastResultMessage(null)
        setReloadCheckNotice(null)
        setPendingOp({
          scopeKey: targetScope,
          accountId: targetAccountId,
          storeId: targetStoreId,
          friendId: targetCustomer.friendId,
          friendName: targetCustomer.customerName || targetCustomer.displayName,
          passId: pass.id,
          passName: pass.name,
          expiresAt: pass.expires_at,
          action: 'reverse',
          operationId: use.id,
          remainingBefore: pass.remaining,
          remainingAfter: pass.remaining + 1,
          idempotencyKey: makeIdempotencyKey(),
          dialogOpen: true,
          phase: 'confirm',
          errorMessage: '',
        })
      },
      '使用記録を取り消す前に、操作する担当者を選んでください。',
      targetScope,
    )
  }

  const executePendingOperation = useCallback(
    async (op: PendingPassOperation) => {
      if (!canAct || writeLockedReason || inFlightRef.current) return
      inFlightRef.current = true
      setSubmitting(true)
      setPendingOp((prev) =>
        prev && prev.idempotencyKey === op.idempotencyKey ? { ...prev, errorMessage: '' } : prev,
      )
      writeInterruptedMarker({
        accountId: op.accountId,
        storeId: op.storeId,
        friendId: op.friendId,
        friendName: op.friendName,
        passName: op.passName,
        action: op.action,
      })

      try {
        const res =
          op.action === 'reverse' && op.operationId
            ? await restaurantTestApi.reverseCustomerPass(
                op.accountId,
                op.passId,
                op.operationId,
                { storeId: op.storeId, friendId: op.friendId },
                op.idempotencyKey,
              )
            : await restaurantTestApi.useCustomerPass(
                op.accountId,
                op.passId,
                { storeId: op.storeId, friendId: op.friendId },
                op.idempotencyKey,
              )

        writeInterruptedMarker(null)
        if (!mountedRef.current) return
        markSyncedNow()
        const remainingAfter = Number(res.data.operation.remaining_after)
        const summaryText =
          op.action === 'reverse'
            ? `「${op.passName}」の使用を取り消しました（残り ${formatNumber(remainingAfter)} 回）。`
            : `「${op.passName}」を 1 回使いました（残り ${formatNumber(remainingAfter)} 回）。`
        setPendingOp((prev) => (prev?.idempotencyKey === op.idempotencyKey ? null : prev))
        setLastResultMessage({ scopeKey: op.scopeKey, text: summaryText })
        notifyToast(summaryText)
        if (currentPassScopeRef.current === op.scopeKey) {
          setPassesReload((n) => n + 1)
        }
      } catch (caught) {
        const classified = classifyOperationFailure(caught, op.action)
        if (classified.kind === 'operator') {
          writeInterruptedMarker(null)
          if (!mountedRef.current) return
          clearStoreDeviceOperator()
          requestStoreDeviceOperatorSelection({
            reason: describeApiFailure(caught, '担当者の確認'),
            onSelected: () => {
              if (
                !mountedRef.current
                || currentPassScopeRef.current !== op.scopeKey
                || pendingOpRef.current?.idempotencyKey !== op.idempotencyKey
                || !pendingOpRef.current?.dialogOpen
              ) {
                return
              }
              void executePendingOperation(op)
            },
          })
          return
        }

        if (classified.kind === 'network') {
          if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            markNetworkErrorIfOffline(caught)
          }
          if (!mountedRef.current) return
          // 通信失敗時は同じ Idempotency-Key を保持したまま［もう一度］で再送可能にする
          setPendingOp((prev) =>
            prev && prev.idempotencyKey === op.idempotencyKey
              ? { ...prev, phase: 'network_error', errorMessage: classified.message }
              : prev,
          )
          return
        }

        writeInterruptedMarker(null)
        if (!mountedRef.current) return
        setPendingOp((prev) =>
          prev && prev.idempotencyKey === op.idempotencyKey
            ? {
                ...prev,
                phase: classified.kind === 'rejected' ? 'rejected_error' : 'refused_error',
                errorMessage: classified.message,
              }
            : prev,
        )
      } finally {
        inFlightRef.current = false
        if (mountedRef.current) {
          setSubmitting(false)
        }
      }
    },
    [canAct, markNetworkErrorIfOffline, markSyncedNow, writeLockedReason],
  )

  const handleConfirmSubmit = () => {
    if (!currentCustomerOp || inFlightRef.current) return
    if (
      !activeCustomer
      || activeCustomer.friendId !== currentCustomerOp.friendId
      || selectedStoreId !== currentCustomerOp.storeId
      || accountId !== currentCustomerOp.accountId
    ) {
      setPendingOp((prev) => (prev?.phase === 'network_error' ? { ...prev, dialogOpen: false } : null))
      return
    }
    if (currentCustomerOp.phase === 'rejected_error') {
      // 409 の後は古いキーを再送せず、一覧を読み直して確認する（失敗理由自体は帯に残す）
      setPendingOp((prev) => (prev ? { ...prev, dialogOpen: false } : null))
      setPassesReload((n) => n + 1)
      return
    }
    const targetOp = currentCustomerOp
    runWithOperator(
      () => {
        void executePendingOperation(targetOp)
      },
      targetOp.action === 'reverse'
        ? '使用記録を取り消す前に、操作する担当者を選んでください。'
        : '回数券を使う前に、操作する担当者を選んでください。',
      targetOp.scopeKey,
    )
  }

  const handleReloadAndInspect = () => {
    if (submitting) return
    setPendingOp((prev) => {
      if (!prev) return null
      if (prev.phase === 'confirm') return null
      return { ...prev, dialogOpen: false }
    })
    setPassesReload((n) => n + 1)
  }

  if (storeLoading) {
    return (
      <div className={styles.stateBox}>
        <ListState kind="loading" title="店舗情報を読み込んでいます" />
      </div>
    )
  }

  if (storeError && !selectedStoreId) {
    return (
      <div className={styles.stateBox}>
        <Notice
          tone="danger"
          role="alert"
          message={storeError}
          action={
            <Button type="button" variant="secondary" size="compact" onClick={() => void reloadStores()}>
              もう一度読み込む
            </Button>
          }
        />
      </div>
    )
  }

  const customerPrimaryName = activeCustomer
    ? activeCustomer.customerName || activeCustomer.displayName
    : ''
  const customerStartHm = jstHmFromIso(activeCustomer?.startsAt)
  const customerPhone = formatStoreDeviceMaskedPhone(activeCustomer?.maskedPhone)
  const dialogOp = currentCustomerOp?.dialogOpen ? currentCustomerOp : null

  return (
    <div className={styles.layout} data-store-device-page="passes">
      <div className={styles.leftCol}>
        {!isStoreDevice && stores.length > 1 ? (
          <div className={styles.storeSelectRow}>
            <EntitySelect
              aria-label="店舗"
              size="full"
              disabled={submitting}
              value={selectedStoreId}
              onChange={(nextStoreId) => {
                if (inFlightRef.current) return
                hasManualSelectionRef.current = true
                selectionGenRef.current += 1
                setSelectedStoreId(nextStoreId)
                setSelectedCustomer(null)
                setCustomerScopeKey('')
                setDeepLinkUnresolved(false)
                setPendingOp(null)
                setLastResultMessage(null)
              }}
              options={stores.map((store) => ({ value: store.id, label: store.name }))}
            />
          </div>
        ) : null}

        <StoreDeviceCustomerPicker
          accountId={accountId}
          storeId={selectedStoreId}
          selectedCustomer={activeCustomer}
          onSelectCustomer={selectCustomerForCurrentStore}
          onSynced={markSyncedNow}
          onNetworkError={markNetworkErrorIfOffline}
          reloadToken={pickerReload}
          disabled={submitting}
        />
      </div>

      <div className={styles.rightCol}>
        {deepLinkError ? (
          <Notice
            tone="danger"
            role="alert"
            message={deepLinkError}
            action={
              <Button
                type="button"
                variant="secondary"
                size="compact"
                onClick={() => {
                  appliedDeepLinkRef.current = ''
                  setDeepLinkRetry((n) => n + 1)
                }}
              >
                もう一度読み込む
              </Button>
            }
          />
        ) : null}

        {deepLinkUnresolved && !activeCustomer ? (
          <Notice
            tone="warn"
            role="status"
            message="予約のお客さまを自動で特定できませんでした。別のお客さまの回数券を誤って使わないよう、左の一覧またはお名前・電話番号の検索からご本人を選んでください。"
            action={
              <Button
                type="button"
                variant="secondary"
                size="compact"
                onClick={() => setDeepLinkUnresolved(false)}
              >
                閉じる
              </Button>
            }
          />
        ) : null}

        {scopedPendingOp && !scopedPendingOp.dialogOpen && scopedPendingOp.phase === 'network_error' ? (
          <Notice
            tone="warn"
            role="alert"
            heading={`回数券の${scopedPendingOp.action === 'reverse' ? '取り消し' : '使用'}（${withHonorific(scopedPendingOp.friendName)}・${scopedPendingOp.passName}）の結果が未確認です`}
            message={scopedPendingOp.errorMessage}
            action={
              <div className={styles.noticeActions}>
                <Button
                  type="button"
                  variant="secondary"
                  size="compact"
                  busy={submitting}
                  busyLabel="送信中…"
                  lockedReason={writeLockedReason}
                  onClick={() => {
                    const targetOp = scopedPendingOp
                    const expectedStoreScope = `${targetOp.accountId}\u0000${targetOp.storeId}`
                    if (isStoreDevice) {
                      ensureStoreDeviceOperator(
                        selectedStoreId,
                        () => {
                          if (
                            !mountedRef.current
                            || currentStoreScopeRef.current !== expectedStoreScope
                            || pendingOpRef.current?.idempotencyKey !== targetOp.idempotencyKey
                          ) {
                            return
                          }
                          void executePendingOperation(targetOp)
                        },
                        '結果を確認する前に、操作する担当者を選んでください。',
                      )
                    } else {
                      void executePendingOperation(targetOp)
                    }
                  }}
                >
                  もう一度
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="compact"
                  disabled={submitting}
                  onClick={() => setPassesReload((n) => n + 1)}
                >
                  一覧を読み直す
                </Button>
                <Button
                  type="button"
                  variant="text"
                  size="compact"
                  disabled={submitting}
                  onClick={() => {
                    writeInterruptedMarker(null)
                    setPendingOp(null)
                  }}
                >
                  確認済みにする
                </Button>
              </div>
            }
          />
        ) : null}

        {currentCustomerOp && !currentCustomerOp.dialogOpen && currentCustomerOp.phase !== 'network_error' && currentCustomerOp.errorMessage ? (
          <Notice
            tone="danger"
            role="alert"
            message={currentCustomerOp.errorMessage}
            action={
              <div className={styles.noticeActions}>
                <Button
                  type="button"
                  variant="secondary"
                  size="compact"
                  onClick={() => setPassesReload((n) => n + 1)}
                >
                  一覧を読み直す
                </Button>
                <Button
                  type="button"
                  variant="text"
                  size="compact"
                  onClick={() => setPendingOp(null)}
                >
                  閉じる
                </Button>
              </div>
            }
          />
        ) : null}

        {reloadCheckNotice && reloadCheckNotice.scopeKey === passScopeKey ? (
          <Notice
            tone="warn"
            role="status"
            message={reloadCheckNotice.text}
            action={
              <Button
                type="button"
                variant="secondary"
                size="compact"
                onClick={() => setReloadCheckNotice(null)}
              >
                閉じる
              </Button>
            }
          />
        ) : null}

        {lastResultMessage && lastResultMessage.scopeKey === passScopeKey ? (
          <Notice tone="success" role="status" message={lastResultMessage.text} />
        ) : null}

        <div className={styles.rightMainWrap}>
          <Card as="section" contentPadding="var(--space-24)" layout="vertical" gap="var(--space-12)" aria-label="お客さまの保有回数券">
            <div className={styles.panelTop}>
              <div>
                <h2 data-page-title className={styles.pageTitle}>回数券を使用済みにする</h2>
                <p className={styles.pageSubtitle}>
                  お会計のときに使う回数券を選び、残り回数をお客さまと確認して「1回使う」を押します。
                </p>
              </div>
              <StatusBadge tone="info">{storeName}</StatusBadge>
            </div>

            {deepLinkLoading && !activeCustomer ? (
              <ListState kind="loading" title="お客さま情報を読み込んでいます" />
            ) : !activeCustomer ? (
              <div className={styles.unselectedBox}>
                <div className={styles.unselectedIcon} aria-hidden="true">
                  <Ticket size={24} />
                </div>
                <h3 className={styles.unselectedTitle}>左の一覧からお客さまを選んでください</h3>
                <p className={styles.unselectedNote}>
                  本日の予約客をタップするか、お名前・電話番号（下4桁または全文）で探すと、この店舗で使える回数券と使用記録を確認できます。
                </p>
              </div>
            ) : (
              <div className={styles.customerBody}>
                <div className={styles.selectedHeader}>
                  <div className={styles.selectedTitleWrap}>
                    <User size={18} aria-hidden="true" className={styles.selectedUserIcon} />
                    <div>
                      <h3 className={styles.selectedName}>{withHonorific(customerPrimaryName)}</h3>
                      {activeCustomer.customerName
                      && activeCustomer.displayName
                      && activeCustomer.customerName !== activeCustomer.displayName ? (
                        <p className={styles.selectedSub}>{`LINE：${activeCustomer.displayName}`}</p>
                      ) : null}
                    </div>
                  </div>
                  <div className={styles.selectedMeta}>
                    {customerStartHm ? <span className={styles.tabular}>{customerStartHm}</span> : null}
                    {activeCustomer.tableLabel ? <span>{activeCustomer.tableLabel}</span> : null}
                    {customerPhone ? <span className={styles.tabular}>{customerPhone}</span> : null}
                    {isStoreDevice ? (
                      <StatusBadge tone="neutral">
                        {activeOperator ? `操作担当：${activeOperator.name}` : '操作担当：未選択'}
                      </StatusBadge>
                    ) : null}
                  </div>
                </div>

                {visibleStatus === 'error' ? (
                  <Notice
                    tone="danger"
                    role="alert"
                    message={visibleLoadError}
                    action={
                      <Button
                        type="button"
                        variant="secondary"
                        size="compact"
                        onClick={() => setPassesReload((n) => n + 1)}
                      >
                        もう一度読み込む
                      </Button>
                    }
                  />
                ) : visibleStatus === 'loading' ? (
                  <ListState kind="loading" title="回数券を読み込んでいます" />
                ) : visiblePasses.length === 0 ? (
                  <p className={styles.emptySectionText}>
                    この店舗で持っている回数券はありません。
                  </p>
                ) : (
                  <div className={styles.sectionsWrap}>
                    <section className={styles.passSection} aria-label="使える回数券">
                      <div className={styles.sectionHeader}>
                        <h3 className={styles.sectionTitle}>使える回数券</h3>
                        <span className={styles.sectionCount}>{`${formatNumber(usablePasses.length)}件`}</span>
                      </div>

                      {usablePasses.length === 0 ? (
                        <p className={styles.emptySectionText}>現在使える回数券はありません。</p>
                      ) : (
                        <div className={styles.passList}>
                          {usablePasses.map((pass, index) => {
                            const unsettledReason = hasUnsettledNetworkOp
                              ? '直前の通信結果を確認してから操作してください'
                              : undefined
                            const isPrimary = index === 0 && dialogOp === null
                            return (
                              <div key={pass.id} className={styles.passRow}>
                                <div className={styles.passInfo}>
                                  <div className={styles.passTitleRow}>
                                    <StatusBadge tone="success">利用可能</StatusBadge>
                                    <h4 className={styles.passName}>
                                      <TruncatedText value={pass.name} />
                                    </h4>
                                  </div>
                                  <div className={styles.passRemainingRow}>
                                    <p className={styles.passRemaining}>
                                      {`残り ${formatNumber(pass.remaining)} 回`}
                                    </p>
                                  </div>
                                  <div className={styles.passMetaRow}>
                                    <span className={styles.tabular}>
                                      {`有効期限：${formatPassDay(pass.expires_at)} まで`}
                                    </span>
                                  </div>
                                </div>

                                <div className={styles.passAction}>
                                  <Button
                                    type="button"
                                    variant={isPrimary ? 'primary' : 'secondary'}
                                    disabled={submitting}
                                    lockedReason={writeLockedReason ?? unsettledReason}
                                    onClick={() => handleRequestUse(pass)}
                                  >
                                    <Ticket size={16} aria-hidden="true" />
                                    1回使う
                                  </Button>
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </section>

                    {unusablePasses.length > 0 ? (
                      <section className={styles.passSection} aria-label="使えない回数券">
                        <div className={styles.sectionHeader}>
                          <h3 className={styles.sectionTitle}>使えない回数券</h3>
                          <span className={styles.sectionCount}>{`${formatNumber(unusablePasses.length)}件`}</span>
                        </div>
                        <div className={styles.passList}>
                          {unusablePasses.map((pass) => {
                            const info = describeUnusableReason(pass.unusableReason, pass)
                            return (
                              <div key={pass.id} className={`${styles.passRow} ${styles.passRowMuted}`}>
                                <div className={styles.passInfo}>
                                  <div className={styles.passTitleRow}>
                                    <StatusBadge tone={info.badge.tone}>{info.badge.label}</StatusBadge>
                                    <h4 className={styles.passName}>
                                      <TruncatedText value={pass.name} />
                                    </h4>
                                  </div>
                                  <div className={styles.passMetaRow}>
                                    <span className={`${styles.passRemaining} ${styles.passRemainingMuted}`}>
                                      {pass.unusableReason === 'revoked' ? `残り 0 回（失効前は ${formatNumber(pass.remaining)} 回）` : `残り ${formatNumber(pass.remaining)} 回`}
                                    </span>
                                    <span className={styles.tabular}>
                                      {`有効期限：${formatPassDay(pass.expires_at)} まで`}
                                    </span>
                                  </div>
                                  <p className={styles.passReason}>{info.detail}</p>
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      </section>
                    ) : null}

                    <section className={styles.passSection} aria-label="使用した記録">
                      <div className={styles.sectionHeader}>
                        <h3 className={styles.sectionTitle}>使用した記録</h3>
                        <span className={styles.sectionCount}>{`${formatNumber(activeUses.length)}件`}</span>
                      </div>

                      {activeUses.length === 0 ? (
                        <p className={styles.emptySectionText}>
                          取り消せる使用記録はありません。
                        </p>
                      ) : (
                        <div className={styles.passList}>
                          {activeUses.map(({ pass, use }) => {
                            const expiredOrRevoked =
                              pass.unusableReason === 'expired'
                                ? '有効期限を過ぎたあとは取り消せません'
                                : pass.unusableReason === 'revoked'
                                  ? '失効済みの回数券は取り消せません'
                                  : undefined
                            const unsettledReason = hasUnsettledNetworkOp
                              ? '直前の通信結果を確認してから操作してください'
                              : undefined
                            return (
                              <div key={use.id} className={styles.useRecordRow}>
                                <div className={styles.useRecordMain}>
                                  <Check size={16} aria-hidden="true" />
                                  <span className={styles.tabular}>
                                    {formatUseTimestamp(use.created_at)}
                                  </span>
                                  <span>{pass.name}</span>
                                  <span className={styles.useRecordSub}>
                                    {`残り ${formatNumber(use.remaining_before)} 回 → ${formatNumber(use.remaining_after)} 回`}
                                  </span>
                                </div>
                                <Button
                                  type="button"
                                  variant="secondary"
                                  size="compact"
                                  disabled={submitting || Boolean(expiredOrRevoked)}
                                  disabledReason={expiredOrRevoked}
                                  lockedReason={writeLockedReason ?? unsettledReason}
                                  onClick={() => handleRequestReverse(pass, use)}
                                >
                                  <RotateCcw size={16} aria-hidden="true" />
                                  取り消す
                                </Button>
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </section>
                  </div>
                )}
              </div>
            )}
          </Card>
        </div>

        <Dialog
          open={dialogOp !== null}
          confirmation
          title={
            dialogOp?.action === 'reverse'
              ? '回数券の使用を取り消しますか？'
              : '回数券を 1 回使いますか？'
          }
          description={
            dialogOp?.action === 'reverse'
              ? '間違えて使用済みにした記録を取り消し、残り回数を 1 回戻します。'
              : 'お会計の内容と使用後の残り回数をお客さまと確認してから確定してください。'
          }
          confirmLabel={
            dialogOp?.phase === 'rejected_error'
              ? '一覧を読み直す'
              : dialogOp?.action === 'reverse'
                ? '取り消す'
                : '1回使う'
          }
          confirmRetry={dialogOp?.phase === 'network_error'}
          cancelLabel={dialogOp?.phase === 'network_error' ? '一覧を読み直す' : 'キャンセル'}
          busy={submitting}
          busyLabel="記録中…"
          error={dialogOp?.errorMessage || undefined}
          onCancel={handleReloadAndInspect}
          onConfirm={handleConfirmSubmit}
        >
          {dialogOp ? (
            <div className={styles.confirmBody}>
              <div className={styles.confirmSummary}>
                <p className={styles.confirmCustomer}>{withHonorific(dialogOp.friendName)}</p>
                <p className={styles.confirmPassTitle}>{dialogOp.passName}</p>
                <p className={styles.confirmTransition}>
                  {dialogOp.action === 'reverse'
                    ? `残り ${formatNumber(dialogOp.remainingBefore)} 回 → 取り消し後 ${formatNumber(dialogOp.remainingAfter)} 回`
                    : `残り ${formatNumber(dialogOp.remainingBefore)} 回 → 使用後 ${formatNumber(dialogOp.remainingAfter)} 回`}
                </p>
                <p className={styles.confirmMeta}>
                  {`有効期限：${formatPassDay(dialogOp.expiresAt)} まで ／ 店舗：${storeName}${isStoreDevice && activeOperator ? ` ／ 操作担当：${activeOperator.name}` : ''}`}
                </p>
              </div>
              {dialogOp.action === 'use' ? (
                <p className={styles.confirmExpiryWarn}>
                  有効期限を過ぎたあとは、使用の取り消しができません。
                </p>
              ) : null}
            </div>
          ) : null}
        </Dialog>
      </div>
    </div>
  )
}

export default function StoreDevicePasses() {
  return (
    <Suspense fallback={<ListState kind="loading" title="読み込んでいます" />}>
      <StoreDevicePassesInner />
    </Suspense>
  )
}
