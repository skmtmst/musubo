'use client'

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { Calendar, LogOut, Menu, Plus, User, X } from 'lucide-react'
import Button from '@/components/shared/button'
import EntitySelect from '@/components/shared/entity-select'
import StatusBadge from '@/components/shared/status-badge'
import { useStoreDeviceChrome } from '@/components/shell/store-device-chrome'
import SessionLostNotice from '@/components/session-lost-notice'
import { useAccount } from '@/contexts/account-context'
import { logoutAndGoToLogin } from '@/lib/logout'
import { useStaffIdentity } from '@/lib/staff-role'
import styles from './store-device-shell.module.css'

export default function StoreDeviceShell({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? '/'
  const router = useRouter()
  const identity = useStaffIdentity()
  const { accounts, selectedAccountId } = useAccount()
  const chrome = useStoreDeviceChrome()
  const [menuOpen, setMenuOpen] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)
  const openButtonRef = useRef<HTMLButtonElement | null>(null)
  const closeButtonRef = useRef<HTMLButtonElement | null>(null)

  useLayoutEffect(() => {
    document.documentElement.dataset.storeDevice = 'true'
    return () => {
      delete document.documentElement.dataset.storeDevice
    }
  }, [])

  useEffect(() => {
    setMenuOpen(false)
  }, [pathname])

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

  const selectedAccount = accounts.find((item) => item.id === selectedAccountId) ?? accounts[0] ?? null
  const displayStoreName = chrome.storeName || selectedAccount?.name || '店舗端末'
  const operatorName = identity?.name?.trim() || '未設定'
  const onReservationsPage = pathname === '/restaurant-test/reservations' || pathname.startsWith('/restaurant-test/reservations/')

  const handleLogout = async () => {
    if (loggingOut) return
    setLoggingOut(true)
    await logoutAndGoToLogin('/login')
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
                onChange={chrome.onSelectStore}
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
          {chrome.readOnly ? (
            <StatusBadge tone="neutral">閲覧のみ</StatusBadge>
          ) : null}
          <span className={styles.operatorSlot} data-store-device-operator-slot="">
            {`担当：${operatorName}`}
          </span>
          {chrome.canWrite && chrome.onOpenCreate ? (
            <Button
              presentation="restaurant"
              variant="primary"
              disabled={chrome.createDisabled}
              onClick={chrome.onOpenCreate}
            >
              <Plus size={16} aria-hidden="true" />
              予約を入れる
            </Button>
          ) : null}
        </div>
      </header>

      <main id="main-content" tabIndex={-1} aria-label="予約台帳の内容" className={styles.main}>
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
          <nav
            id="store-device-menu"
            className={styles.menuPanel}
            aria-label="店舗端末メニュー"
          >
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
            </div>
            <div className={styles.menuFoot}>
              <div className={styles.menuOperatorStatus} data-store-device-menu-operator="">
                <User size={20} aria-hidden="true" />
                <span>現在の担当</span>
                <span className={styles.menuOperatorName}>{operatorName}</span>
              </div>
              <button
                type="button"
                className={styles.menuItem}
                disabled={loggingOut}
                onClick={() => { void handleLogout() }}
              >
                <LogOut size={20} aria-hidden="true" />
                <span>{loggingOut ? 'ログアウトしています…' : 'ログアウト'}</span>
              </button>
            </div>
          </nav>
        </>
      ) : null}
    </div>
  )
}
