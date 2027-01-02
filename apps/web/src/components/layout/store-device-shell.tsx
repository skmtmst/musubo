'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import {
  STORE_DEVICE_IDLE_LOCK_MS,
  STORE_DEVICE_PERMISSION_KEY,
  computeStoreDeviceSessionExpiryMs,
} from '@line-crm/shared'
import { Calendar, Check, ChevronDown, Lock, LogOut, Menu, Plus, Stamp, Ticket, TriangleAlert, User, X } from 'lucide-react'
import { describeApiFailure } from '@/components/shared/api-error-message'
import Button from '@/components/shared/button'
import EntitySelect from '@/components/shared/entity-select'
import Notice from '@/components/shared/notice'
import StatusBadge from '@/components/shared/status-badge'
import { dismissAllToasts } from '@/components/shared/toast'
import { useStoreDeviceChrome } from '@/components/shell/store-device-chrome'
import SessionLostNotice from '@/components/session-lost-notice'
import { useAccount } from '@/contexts/account-context'
import { api } from '@/lib/api'
import { logoutAndGoToLogin } from '@/lib/logout'
import { restaurantTestApi } from '@/lib/restaurant-test-api'
import {
  cancelPendingStoreDeviceServerTouch,
  captureStoreDeviceSessionTarget,
  finishStoreDeviceServerLogout,
  confirmStoreDeviceLogoutAfterReconnect,
  flushUrgentStoreDeviceServerTouchOnOnline,
  probeLockedStoreDeviceSessionWithoutTarget,
  returnToStoreDeviceLoginIfDenied,
  notifyStoreDeviceServerTouchIfDue,
  revokeStoreDeviceServerSession,
} from '@/lib/store-device-session-revoke'
import {
  STORE_DEVICE_OPERATOR_PROMPT_EVENT,
  STORE_DEVICE_SERVER_TOUCH_INTERVAL_MS,
  clearStoreDeviceOperator,
  ensureStoreDeviceLastActiveAt,
  ensureStoreDeviceOperator,
  ensureStoreDeviceSessionStartedAt,
  getStoreDeviceIdleElapsedMs,
  getStoreDeviceLastActiveAt,
  getStoreDeviceLockReason,
  getStoreDevicePendingLogout,
  setStoreDeviceLockReason,
  setStoreDeviceOperator,
  setStoreDevicePendingLogout,
  syncStoreDeviceStateFromStorage,
  touchStoreDeviceLastActiveAt,
  useStoreDeviceLockReason,
  useStoreDeviceOperator,
  useStoreDevicePendingLogout,
  type StoreDeviceOperatorPromptRequest,
} from '@/lib/store-device-operator-state'
import styles from './store-device-shell.module.css'

type OperatorCandidate = {
  id: string
  name: string
  isActive: boolean
  isStoreDevice: boolean
}

function hasStoredStoreDeviceMarker(): boolean {
  if (typeof window === 'undefined') return true
  try {
    for (const key of ['lh_staff_permissions', 'lh_staff_view_permissions'] as const) {
      const raw = window.localStorage.getItem(key)
      if (!raw) continue
      const parsed: unknown = JSON.parse(raw)
      if (Array.isArray(parsed) && parsed.includes(STORE_DEVICE_PERMISSION_KEY)) {
        return true
      }
    }
  } catch {
    return false
  }
  return false
}

export default function StoreDeviceShell({
  children,
  idleTimeoutMs = STORE_DEVICE_IDLE_LOCK_MS,
}: {
  children: ReactNode
  idleTimeoutMs?: number
}) {
  const pathname = usePathname() ?? '/'
  const router = useRouter()
  const { accounts, selectedAccountId } = useAccount()
  const chrome = useStoreDeviceChrome()
  const selectedAccount = accounts.find((item) => item.id === selectedAccountId) ?? accounts[0] ?? null
  const effectiveAccountId = chrome.lineAccountId || selectedAccountId || selectedAccount?.id || ''
  const effectiveStoreId = chrome.selectedStoreId || ''
  const activeOperator = useStoreDeviceOperator(effectiveStoreId || undefined)
  const lockReason = useStoreDeviceLockReason()
  const pendingLogout = useStoreDevicePendingLogout()

  const [bfcacheBlocked, setBfcacheBlocked] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)
  const [reloginNeedsConfirmation, setReloginNeedsConfirmation] = useState(false)
  const [reloginWaitingOnline, setReloginWaitingOnline] = useState(false)
  const awaitingReloginRef = useRef(typeof window !== 'undefined' && window.localStorage.getItem('lh_store_device_relogin_requested') === '1')
  const [sessionExpired, setSessionExpired] = useState(false)
  const sessionCutoffTriggeredRef = useRef(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerReason, setPickerReason] = useState<string | null>(null)
  const [staffLoading, setStaffLoading] = useState(false)
  const [staffError, setStaffError] = useState<string | null>(null)
  const [verifyingId, setVerifyingId] = useState<string | null>(null)
  const [candidates, setCandidates] = useState<OperatorCandidate[]>([])
  const pendingActionRef = useRef<(() => void) | null>(null)

  const openButtonRef = useRef<HTMLButtonElement | null>(null)
  const closeButtonRef = useRef<HTMLButtonElement | null>(null)

  // 開いた瞬間に30分を超えている場合は初回描画から中身をマウントしない
  const initialIdleElapsed = getStoreDeviceIdleElapsedMs()
  const expiredOnOpen =
    lockReason === null
    && idleTimeoutMs > 0
    && initialIdleElapsed !== null
    && initialIdleElapsed >= idleTimeoutMs
  const locked = lockReason !== null || expiredOnOpen || bfcacheBlocked
  const effectiveLockReason: 'manual' | 'idle' =
    lockReason ?? (expiredOnOpen ? 'idle' : 'manual')

  useEffect(() => {
    if (locked) return
    void captureStoreDeviceSessionTarget()
    const onOnline = () => {
      if (!window.localStorage.getItem('lh_store_device_revoke_target')) {
        void captureStoreDeviceSessionTarget()
      }
    }
    window.addEventListener('online', onOnline)
    return () => window.removeEventListener('online', onOnline)
  }, [locked])

  const lockScreen = useCallback((reason: 'manual' | 'idle', revoke = true) => {
    cancelPendingStoreDeviceServerTouch()
    pendingActionRef.current = null
    setMenuOpen(false)
    setPickerOpen(false)
    setPickerReason(null)
    dismissAllToasts()
    clearStoreDeviceOperator()
    setStoreDevicePendingLogout(true)
    setStoreDeviceLockReason(reason)
    if (revoke) void revokeStoreDeviceServerSession(true)
  }, [])

  useLayoutEffect(() => {
    document.documentElement.dataset.storeDevice = 'true'
    syncStoreDeviceStateFromStorage()
    const currentLock = getStoreDeviceLockReason()
    const currentIdleElapsed = getStoreDeviceIdleElapsedMs()
    if (
      currentLock === null
      && idleTimeoutMs > 0
      && currentIdleElapsed !== null
      && currentIdleElapsed >= idleTimeoutMs
    ) {
      lockScreen('idle')
    } else if (currentLock === null) {
      ensureStoreDeviceLastActiveAt()
    } else if (getStoreDevicePendingLogout()) {
      void revokeStoreDeviceServerSession(true)
    }
    return () => {
      delete document.documentElement.dataset.storeDevice
    }
  }, [idleTimeoutMs, lockScreen])

  // 戻るボタン（bfcache）での復元やタブ復帰時に、ロック済み・ログアウト済み・30分超過なら即座に画面を隠す
  useEffect(() => {
    const checkResumeState = (event?: Event) => {
      syncStoreDeviceStateFromStorage()
      const persisted = Boolean(event && 'persisted' in event && (event as PageTransitionEvent).persisted)
      if (!hasStoredStoreDeviceMarker()) {
        setBfcacheBlocked(true)
        if (persisted) {
          void revokeStoreDeviceServerSession(true)
        }
        return
      }
      if (getStoreDeviceLockReason() !== null) {
        if (getStoreDevicePendingLogout()) {
          void revokeStoreDeviceServerSession(true)
        }
        return
      }
      const resumeIdleElapsed = getStoreDeviceIdleElapsedMs()
      if (idleTimeoutMs > 0 && resumeIdleElapsed !== null && resumeIdleElapsed >= idleTimeoutMs) {
        lockScreen('idle')
      }
    }

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkResumeState()
      }
    }
    window.addEventListener('pageshow', checkResumeState)
    window.addEventListener('popstate', checkResumeState)
    window.addEventListener('focus', checkResumeState)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pageshow', checkResumeState)
      window.removeEventListener('popstate', checkResumeState)
      window.removeEventListener('focus', checkResumeState)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [idleTimeoutMs, lockScreen])

  // オフライン中にロックしてログアウト通信が未完了だった場合、通信が戻った時点で先にサーバーセッションを消去する
  useEffect(() => {
    if (!locked || !pendingLogout) return
    const flushPendingLogout = async () => {
      const hasTarget = Boolean(window.localStorage.getItem('lh_store_device_revoke_target'))
      const result = awaitingReloginRef.current
        ? await confirmStoreDeviceLogoutAfterReconnect()
        : !hasTarget
          ? await probeLockedStoreDeviceSessionWithoutTarget()
          : null
      if (result === 'active') { setSessionExpired(false); setReloginNeedsConfirmation(true); return }
      const revoked = result === null ? await revokeStoreDeviceServerSession(true) : result === 'done'
      if (revoked) {
        setReloginNeedsConfirmation(false)
        setReloginWaitingOnline(false)
        if (awaitingReloginRef.current) {
          awaitingReloginRef.current = false
          setLoggingOut(true)
          await logoutAndGoToLogin('/login', true)
        }
      }
    }
    const onOnline = () => {
      void flushPendingLogout()
    }
    window.addEventListener('online', onOnline)
    const retry = window.setInterval(onOnline, 45_000)
    return () => { window.removeEventListener('online', onOnline); window.clearInterval(retry) }
  }, [locked, pendingLogout])

  useEffect(() => {
    setMenuOpen(false)
  }, [pathname])

  // 通信断の間でも朝4時（日本時間）と16時間のログイン期限で予約内容を隠して自動ログアウトする
  useEffect(() => {
    const startedAtMs = ensureStoreDeviceSessionStartedAt()
    const expiryMs = computeStoreDeviceSessionExpiryMs(startedAtMs)

    const checkCutoff = () => {
      if (sessionCutoffTriggeredRef.current) return
      if (Date.now() < expiryMs) return
      sessionCutoffTriggeredRef.current = true
      pendingActionRef.current = null
      setMenuOpen(false)
      setPickerOpen(false)
      setPickerReason(null)
      dismissAllToasts()
      setSessionExpired(true)
      void handleLogout()
    }

    checkCutoff()
    if (sessionCutoffTriggeredRef.current) return

    let timerId = 0
    const scheduleNext = () => {
      const remaining = expiryMs - Date.now()
      if (remaining <= 0) {
        checkCutoff()
        return
      }
      timerId = window.setTimeout(() => {
        checkCutoff()
        if (!sessionCutoffTriggeredRef.current) {
          scheduleNext()
        }
      }, Math.min(remaining, 15_000))
    }
    scheduleNext()

    const onWake = () => checkCutoff()
    window.addEventListener('focus', onWake)
    document.addEventListener('visibilitychange', onWake)
    return () => {
      window.clearTimeout(timerId)
      window.removeEventListener('focus', onWake)
      document.removeEventListener('visibilitychange', onWake)
    }
  }, [])

  // 30分無操作で全タブ同時にロック（最終操作時刻は localStorage で全タブ共有し、ロック中は予約の中身をDOMから外す）
  useEffect(() => {
    if (locked || idleTimeoutMs <= 0) return
    let timerId = 0

    const scheduleFromLatestActive = () => {
      window.clearTimeout(timerId)
      const now = Date.now()
      if (getStoreDeviceLastActiveAt() === null) {
        ensureStoreDeviceLastActiveAt(now)
      }
      const elapsed = getStoreDeviceIdleElapsedMs(now) ?? 0
      const remaining = idleTimeoutMs - elapsed
      if (remaining <= 0) {
        lockScreen('idle')
        return
      }
      timerId = window.setTimeout(() => {
        if ((getStoreDeviceIdleElapsedMs() ?? 0) >= idleTimeoutMs) {
          lockScreen('idle')
        } else {
          scheduleFromLatestActive()
        }
      }, remaining)
    }

    scheduleFromLatestActive()

    const onHumanActivity = (event: Event) => {
      const now = Date.now()
      touchStoreDeviceLastActiveAt(now)
      scheduleFromLatestActive()
      if (event.type !== 'focusin') {
        notifyStoreDeviceServerTouchIfDue(now, STORE_DEVICE_SERVER_TOUCH_INTERVAL_MS, idleTimeoutMs)
      }
    }

    const onOnline = () => {
      flushUrgentStoreDeviceServerTouchOnOnline(Date.now(), STORE_DEVICE_SERVER_TOUCH_INTERVAL_MS, idleTimeoutMs)
    }

    const events = ['pointerdown', 'keydown', 'touchstart', 'wheel', 'input', 'click', 'focusin'] as const
    for (const eventName of events) {
      window.addEventListener(eventName, onHumanActivity, { passive: true })
    }
    window.addEventListener('online', onOnline)
    return () => {
      window.clearTimeout(timerId)
      cancelPendingStoreDeviceServerTouch()
      window.removeEventListener('online', onOnline)
      for (const eventName of events) {
        window.removeEventListener(eventName, onHumanActivity)
      }
    }
  }, [locked, idleTimeoutMs, lockScreen])

  const loadCandidates = useCallback(async () => {
    if (!effectiveAccountId) {
      setCandidates([])
      return
    }
    setStaffLoading(true)
    setStaffError(null)
    try {
      const res = await api.staff.list(effectiveAccountId)
      if (!res.success) {
        setStaffError(res.error || '担当者一覧の取得に失敗しました。')
        setCandidates([])
        return
      }
      const rows: unknown[] = Array.isArray(res.data) ? res.data : []
      const list = rows
        .map((member: unknown): OperatorCandidate => {
          const raw = (member ?? {}) as Record<string, unknown>
          return {
            id: String(raw.id ?? ''),
            name: String(raw.name ?? '').trim(),
            isActive: Boolean(raw.isActive),
            isStoreDevice: Boolean(raw.isStoreDevice),
          }
        })
        .filter(
          (item: OperatorCandidate) =>
            Boolean(item.id && item.name && item.isActive && !item.isStoreDevice),
        )
      setCandidates(list)
    } catch (error) {
      setStaffError(describeApiFailure(error, '担当者一覧の取得'))
    } finally {
      setStaffLoading(false)
    }
  }, [effectiveAccountId])

  const openOperatorPicker = useCallback(
    (reason?: string | null, onSelected?: () => void) => {
      if (locked) return
      pendingActionRef.current = onSelected ?? null
      setPickerReason(reason ?? null)
      setStaffError(null)
      setPickerOpen(true)
      void loadCandidates()
    },
    [locked, loadCandidates],
  )

  useEffect(() => {
    const onPrompt = (event: Event) => {
      const detail = (event as CustomEvent<StoreDeviceOperatorPromptRequest>).detail
      openOperatorPicker(detail?.reason ?? null, detail?.onSelected)
    }
    window.addEventListener(STORE_DEVICE_OPERATOR_PROMPT_EVENT, onPrompt)
    return () => window.removeEventListener(STORE_DEVICE_OPERATOR_PROMPT_EVENT, onPrompt)
  }, [openOperatorPicker])

  useEffect(() => {
    if (!menuOpen) return
    closeButtonRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setMenuOpen(false)
        openButtonRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [menuOpen])

  useEffect(() => {
    if (!pickerOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !verifyingId) {
        event.preventDefault()
        pendingActionRef.current = null
        setPickerOpen(false)
        setPickerReason(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [pickerOpen, verifyingId])

  const displayStoreName = chrome.storeName || selectedAccount?.name || '店舗端末'
  const onPassesPage =
    pathname === '/restaurant-test/reservations/passes'
    || pathname.startsWith('/restaurant-test/reservations/passes/')
  const onReservationsPage =
    !onPassesPage
    && (pathname === '/restaurant-test/reservations' || pathname.startsWith('/restaurant-test/reservations/'))
  const onVisitStampsPage = pathname === '/visit-stamps' || pathname.startsWith('/visit-stamps/')
  const onCouponsPage = pathname === '/coupons' || pathname.startsWith('/coupons/')
  const mainLabel = onVisitStampsPage
    ? '来店スタンプの内容'
    : onCouponsPage
      ? 'クーポンの内容'
      : onPassesPage
        ? '回数券の内容'
        : '予約台帳の内容'

  const handleLogout = async () => {
    if (loggingOut) return
    awaitingReloginRef.current = true
    window.localStorage.setItem('lh_store_device_relogin_requested', '1')
    lockScreen('manual', false)
    const revoked = await finishStoreDeviceServerLogout(true)
    if (!revoked) { if (returnToStoreDeviceLoginIfDenied()) return; setReloginWaitingOnline(true); return }
    awaitingReloginRef.current = false
    setLoggingOut(true)
    await logoutAndGoToLogin('/login', true)
  }

  const handleUnlockRelogin = async () => {
    if (loggingOut) return
    awaitingReloginRef.current = true
    window.localStorage.setItem('lh_store_device_relogin_requested', '1')
    if (!await finishStoreDeviceServerLogout(true)) { if (returnToStoreDeviceLoginIfDenied()) return; setReloginWaitingOnline(true); return }
    awaitingReloginRef.current = false
    setReloginWaitingOnline(false)
    setLoggingOut(true)
    await logoutAndGoToLogin('/login', true)
  }

  const handleSelectCandidate = async (candidate: OperatorCandidate) => {
    if (verifyingId) return
    if (!effectiveAccountId || !effectiveStoreId) {
      setStaffError('店舗情報を読み込んでから担当者を選んでください。')
      return
    }
    setVerifyingId(candidate.id)
    setStaffError(null)
    try {
      const res = await restaurantTestApi.verifyStoreDeviceOperator(
        effectiveAccountId,
        effectiveStoreId,
        candidate.id,
      )
      const verified = res.data.operator
      setStoreDeviceOperator({
        id: verified.id,
        name: verified.name,
        storeId: verified.storeId,
      })
      const resume = pendingActionRef.current
      pendingActionRef.current = null
      setPickerOpen(false)
      setPickerReason(null)
      if (resume) {
        window.setTimeout(() => resume(), 0)
      }
    } catch (error) {
      setStaffError(describeApiFailure(error, '担当者の切り替え'))
      void loadCandidates()
    } finally {
      setVerifyingId(null)
    }
  }

  if (sessionExpired) {
    return (
      <div
        className={styles.root}
        data-store-device-shell="true"
        data-store-device-session-expired="true"
      >
        <header className={styles.topbar} aria-label="店舗端末ヘッダー">
          <div className={styles.brand}>
            <h1 className={styles.storeName}>{displayStoreName}</h1>
          </div>
          <div className={styles.topRight}>
            <StatusBadge tone="neutral">ログアウト中</StatusBadge>
          </div>
        </header>
        <main id="main-content" tabIndex={-1} aria-label="ログアウト中" className={styles.lockScreen}>
          <section className={styles.lockCard}>
            <span className={styles.lockIconWrap} aria-hidden="true">
              <LogOut size={28} />
            </span>
            <h2 className={styles.lockTitle}>営業日の切り替え時刻のためログアウトしました</h2>
            <p className={styles.lockDescription}>
              お客さまの予約内容と個人情報を保護するため、予約台帳の表示を終了しログイン画面へ移動しています。
            </p>
          </section>
        </main>
      </div>
    )
  }

  if (locked) {
    return (
      <div className={styles.root} data-store-device-shell="true" data-store-device-locked="true">
        <SessionLostNotice />
        <header className={styles.topbar} aria-label="店舗端末ヘッダー">
          <div className={styles.brand}>
            <h1 className={styles.storeName}>{displayStoreName}</h1>
          </div>
          <div className={styles.topRight}>
            <StatusBadge tone="neutral">画面ロック中</StatusBadge>
          </div>
        </header>
        <main id="main-content" tabIndex={-1} aria-label="画面ロック中" className={styles.lockScreen}>
          <section className={styles.lockCard}>
            <span className={styles.lockIconWrap} aria-hidden="true">
              <Lock size={28} />
            </span>
            <h2 className={styles.lockTitle}>
              {effectiveLockReason === 'idle'
                ? '30分間操作がなかったため画面をロックしました'
                : '画面をロックしています'}
            </h2>
            <p className={styles.lockDescription}>
              お客さまの予約内容と個人情報を守るため、予約台帳の表示と自動更新を止めています。入力途中の未保存データは破棄されました。続けるには再ログインしてください。
            </p>
            {reloginWaitingOnline || pendingLogout ? (
              <Notice
                tone="warn"
                role="alert"
                message={reloginNeedsConfirmation ? "ログインが残っています。「再ログインして解除」を押してください。" : "ログアウトの完了を待っています。通信が戻るとログアウトを終えます。"}
              />
            ) : null}
            <div className={styles.lockActions}>
              <Button
                type="button"
                presentation="restaurant"
                variant="primary"
                busy={loggingOut}
                busyLabel="ログイン画面へ移動しています…"
                disabled={loggingOut}
                onClick={() => {
                  void handleUnlockRelogin()
                }}
              >
                <LogOut size={16} aria-hidden="true" />
                再ログインして解除
              </Button>
            </div>
          </section>
        </main>
      </div>
    )
  }

  return (
    <div className={styles.root} data-store-device-shell="true">
      <SessionLostNotice />
      <header className={styles.topbar} aria-label="店舗端末ヘッダー">
        <div className={styles.brand}>
          <button
            ref={openButtonRef}
            type="button"
            className={styles.menuButton}
            aria-label="メニューを開く"
            aria-expanded={menuOpen}
            aria-controls="store-device-menu"
            onClick={() => setMenuOpen(true)}
          >
            <Menu size={24} strokeWidth={2.2} aria-hidden="true" />
          </button>
          {chrome.stores.length > 1 && chrome.onSelectStore ? (
            <div className={styles.storePickerWrap}>
              <EntitySelect
                aria-label="店舗"
                size="full"
                value={chrome.selectedStoreId}
                onChange={(nextStoreId) => {
                  clearStoreDeviceOperator()
                  chrome.onSelectStore?.(nextStoreId)
                }}
                options={chrome.stores.map((store) => ({ value: store.id, label: store.name }))}
              />
            </div>
          ) : (
            <h1 className={styles.storeName}>{displayStoreName}</h1>
          )}
        </div>
        <div className={styles.topRight}>
          {chrome.updatedAtLabel ? (
            <span className={styles.syncText} aria-live="polite">
              <span className={styles.syncDot} aria-hidden="true" />
              <span>{`${chrome.updatedAtLabel} 更新`}</span>
            </span>
          ) : null}
          {chrome.readOnly ? <StatusBadge tone="neutral">閲覧のみ</StatusBadge> : null}
          <button
            type="button"
            className={`${styles.operatorButton} ${!activeOperator && !chrome.readOnly ? styles.operatorButtonUnset : ''}`}
            data-store-device-operator-slot=""
            aria-label="操作している担当者"
            aria-haspopup="dialog"
            aria-expanded={pickerOpen}
            onClick={() => openOperatorPicker()}
          >
            <span>{activeOperator ? `担当：${activeOperator.name}` : '担当を選ぶ'}</span>
            <ChevronDown size={16} aria-hidden="true" />
          </button>
          {chrome.canWrite && chrome.onOpenCreate ? (
            <Button
              presentation="restaurant"
              variant="primary"
              disabled={chrome.createDisabled}
              lockedReason={chrome.createLockedReason ?? undefined}
              onClick={() => {
                if (chrome.createLockedReason) return
                ensureStoreDeviceOperator(
                  effectiveStoreId,
                  () => chrome.onOpenCreate?.(),
                  '予約を入れる前に、操作する担当者を選んでください。',
                )
              }}
            >
              {chrome.createLabel ? (
                chrome.createLabel
              ) : (
                <>
                  <Plus size={16} aria-hidden="true" />
                  予約を入れる
                </>
              )}
            </Button>
          ) : null}
        </div>
      </header>

      {chrome.offlineBanner ? (
        <Notice
          tone={chrome.offlineBanner.kind === 'verifying' ? 'warn' : 'danger'}
          statusWord={false}
          role="alert"
          className={styles.offlineBanner}
          data-store-device-offline-banner={chrome.offlineBanner.kind}
          heading={
            <span className={styles.offlineHeadline}>
              <TriangleAlert size={18} aria-hidden="true" />
              <span>{chrome.offlineBanner.headline}</span>
            </span>
          }
          action={
            <Button
              type="button"
              variant="secondary"
              busy={chrome.offlineBanner.reconnecting}
              busyLabel="接続中…"
              widthReserve="idle"
              onClick={() => {
                void chrome.offlineBanner?.onRetry()
              }}
            >
              もう一度つなぐ
            </Button>
          }
        >
          {chrome.offlineBanner.description}
        </Notice>
      ) : null}

      <main id="main-content" tabIndex={-1} aria-label={mainLabel} className={styles.main}>
        {children}
      </main>

      {menuOpen ? (
        <>
          <div
            className={styles.scrim}
            aria-hidden="true"
            onClick={() => {
              setMenuOpen(false)
              openButtonRef.current?.focus()
            }}
          />
          <nav id="store-device-menu" className={styles.menuPanel} aria-label="店舗端末メニュー">
            <div className={styles.menuHead}>
              <button
                ref={closeButtonRef}
                type="button"
                className={styles.menuButton}
                aria-label="メニューを閉じる"
                onClick={() => {
                  setMenuOpen(false)
                  openButtonRef.current?.focus()
                }}
              >
                <X size={24} strokeWidth={2.2} aria-hidden="true" />
              </button>
              <span className={styles.storeName}>{displayStoreName}</span>
            </div>
            <div className={styles.menuList}>
              <button
                type="button"
                className={styles.menuItem}
                aria-current={onReservationsPage ? 'page' : undefined}
                onClick={() => {
                  setMenuOpen(false)
                  if (!onReservationsPage) {
                    router.push('/restaurant-test/reservations')
                  }
                }}
              >
                <Calendar size={20} aria-hidden="true" />
                <span>予約台帳</span>
              </button>
              <button
                type="button"
                className={styles.menuItem}
                aria-current={onVisitStampsPage ? 'page' : undefined}
                onClick={() => {
                  setMenuOpen(false)
                  if (!onVisitStampsPage) {
                    router.push('/visit-stamps')
                  }
                }}
              >
                <Stamp size={20} aria-hidden="true" />
                <span>来店スタンプ</span>
              </button>
              <button
                type="button"
                className={styles.menuItem}
                aria-current={onCouponsPage ? 'page' : undefined}
                onClick={() => {
                  setMenuOpen(false)
                  if (!onCouponsPage) {
                    router.push('/coupons')
                  }
                }}
              >
                <Ticket size={20} aria-hidden="true" />
                <span>クーポン</span>
              </button>
              <button
                type="button"
                className={styles.menuItem}
                aria-current={onPassesPage ? 'page' : undefined}
                onClick={() => {
                  setMenuOpen(false)
                  if (!onPassesPage) {
                    router.push('/restaurant-test/reservations/passes')
                  }
                }}
              >
                <Ticket size={20} aria-hidden="true" />
                <span>回数券</span>
              </button>
            </div>
            <div className={styles.menuFoot}>
              <button
                type="button"
                className={styles.menuItem}
                data-store-device-menu-operator=""
                onClick={() => {
                  setMenuOpen(false)
                  openOperatorPicker()
                }}
              >
                <User size={20} aria-hidden="true" />
                <span>担当を切り替える</span>
                <span className={styles.menuOperatorName}>
                  {activeOperator ? activeOperator.name : '未選択'}
                </span>
              </button>
              <button
                type="button"
                className={styles.menuItem}
                onClick={() => lockScreen('manual')}
              >
                <Lock size={20} aria-hidden="true" />
                <span>画面をロック</span>
              </button>
              <button
                type="button"
                className={styles.menuItem}
                disabled={loggingOut}
                onClick={() => {
                  void handleLogout()
                }}
              >
                <LogOut size={20} aria-hidden="true" />
                <span>{loggingOut ? 'ログアウトしています…' : 'ログアウト'}</span>
              </button>
            </div>
          </nav>
        </>
      ) : null}

      {pickerOpen ? (
        <div
          className={styles.pickerOverlay}
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget && !verifyingId) {
              pendingActionRef.current = null
              setPickerOpen(false)
              setPickerReason(null)
            }
          }}
        >
          <section
            className={styles.pickerDialog}
            role="dialog"
            aria-modal="true"
            aria-label="担当を切り替える"
          >
            <header className={styles.pickerHeader}>
              <div>
                <h2 className={styles.pickerTitle}>担当を切り替える</h2>
                <p className={styles.pickerSubtitle}>
                  操作するスタッフをタップしてください（暗証番号は不要です）
                </p>
              </div>
              <button
                type="button"
                className={styles.pickerClose}
                aria-label="閉じる"
                disabled={Boolean(verifyingId)}
                onClick={() => {
                  pendingActionRef.current = null
                  setPickerOpen(false)
                  setPickerReason(null)
                }}
              >
                <X size={20} aria-hidden="true" />
              </button>
            </header>

            <div className={styles.pickerBody}>
              {pickerReason ? <Notice tone="warn" role="status" message={pickerReason} /> : null}
              {staffError ? <Notice tone="danger" role="alert" message={staffError} /> : null}

              {staffLoading ? (
                <p className={styles.pickerEmpty}>店舗のスタッフを読み込んでいます…</p>
              ) : candidates.length === 0 ? (
                <p className={styles.pickerEmpty}>
                  この店舗で選べる有効なスタッフが見つかりません。管理画面のスタッフ設定を確認してください。
                </p>
              ) : (
                <div className={styles.pickerGrid}>
                  {candidates.map((candidate) => {
                    const selected = activeOperator?.id === candidate.id
                    const verifying = verifyingId === candidate.id
                    return (
                      <button
                        key={candidate.id}
                        type="button"
                        disabled={Boolean(verifyingId)}
                        className={`${styles.pickerOption} ${selected ? styles.pickerOptionSelected : ''}`}
                        onClick={() => {
                          void handleSelectCandidate(candidate)
                        }}
                      >
                        <span className={styles.pickerOptionName}>
                          {selected ? <Check size={16} aria-hidden="true" /> : <User size={16} aria-hidden="true" />}
                          <span>{candidate.name}</span>
                        </span>
                        {verifying ? (
                          <span className={styles.pickerOptionMeta}>確認中…</span>
                        ) : selected ? (
                          <StatusBadge tone="success">選択中</StatusBadge>
                        ) : null}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          </section>
        </div>
      ) : null}
    </div>
  )
}
