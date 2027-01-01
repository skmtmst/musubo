'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { withHonorific } from '@line-crm/shared'
import { Search, User, X } from 'lucide-react'
import { describeApiFailure } from '@/components/shared/api-error-message'
import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import StatusBadge from '@/components/shared/status-badge'
import { TextField } from '@/components/shared/text-field'
import TruncatedText from '@/components/shared/truncated-text'
import { restaurantTestApi } from '@/lib/restaurant-test-api'
import {
  formatStoreDeviceMaskedPhone,
  jstHmFromIso,
  jstTodayYmd,
  type StoreDeviceCheckoutCustomer,
} from '@/lib/store-device-checkout'
import styles from './store-device-customer-picker.module.css'

function statusBadgeForReservation(status: string | null) {
  if (status === 'visited' || status === 'seated') {
    return <StatusBadge tone="success">来店中</StatusBadge>
  }
  if (status === 'departed') {
    return <StatusBadge tone="neutral">退店済み</StatusBadge>
  }
  if (status === 'confirmed' || status === 'pending') {
    return <StatusBadge tone="info">本日予約</StatusBadge>
  }
  return null
}

export default function StoreDeviceCustomerPicker({
  accountId,
  storeId,
  selectedCustomer,
  onSelectCustomer,
  onSynced,
  onNetworkError,
  reloadToken = 0,
  disabled = false,
}: {
  accountId: string
  storeId: string
  selectedCustomer: StoreDeviceCheckoutCustomer | null
  onSelectCustomer: (customer: StoreDeviceCheckoutCustomer | null) => void
  onSynced?: () => void
  onNetworkError?: (error: unknown) => boolean
  reloadToken?: number
  disabled?: boolean
}) {
  const [searchInput, setSearchInput] = useState('')
  const [activeQuery, setActiveQuery] = useState('')
  const [inputHintError, setInputHintError] = useState('')
  const [items, setItems] = useState<StoreDeviceCheckoutCustomer[]>([])
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const requestSeq = useRef(0)
  const prevScopeRef = useRef(`${accountId}\u0000${storeId}`)

  useEffect(() => {
    const scope = `${accountId}\u0000${storeId}`
    if (prevScopeRef.current !== scope) {
      prevScopeRef.current = scope
      requestSeq.current += 1
      setItems([])
      setLoadError('')
    }
  }, [accountId, storeId])

  const loadList = useCallback(
    async (query: string) => {
      if (!accountId || !storeId) return
      const seq = ++requestSeq.current
      setLoading(true)
      setLoadError('')
      try {
        const res = await restaurantTestApi.checkoutCustomers(
          accountId,
          query ? { storeId, q: query } : { storeId, date: jstTodayYmd() },
        )
        if (seq !== requestSeq.current) return
        setItems(res.data ?? [])
        onSynced?.()
      } catch (error) {
        if (seq !== requestSeq.current) return
        const offline = onNetworkError?.(error) ?? false
        setLoadError(
          offline
            ? '通信が切れているためお客さま一覧を更新できませんでした。'
            : describeApiFailure(error, 'お客さま一覧の読み込み'),
        )
      } finally {
        if (seq === requestSeq.current) {
          setLoading(false)
        }
      }
    },
    [accountId, onNetworkError, onSynced, storeId],
  )

  useEffect(() => {
    void loadList(activeQuery)
  }, [activeQuery, loadList, reloadToken])

  const handleSearchSubmit = (event: React.FormEvent) => {
    event.preventDefault()
    const trimmed = searchInput.trim()
    if (!trimmed) {
      setInputHintError('')
      setActiveQuery('')
      return
    }
    if (trimmed.length < 2) {
      setInputHintError('2文字以上（電話番号は下4桁または全文）で入力してください。')
      return
    }
    setInputHintError('')
    setActiveQuery(trimmed)
  }

  const handleClearSearch = () => {
    setSearchInput('')
    setInputHintError('')
    setActiveQuery('')
  }

  return (
    <Card as="section" className={styles.panel} aria-label="お客さまを選ぶ">
      <div className={styles.header}>
        <h2 className={styles.title}>お客さまを選ぶ</h2>
        <p className={styles.subtitle}>
          お会計のお客さまをタップするか、お名前・電話番号（下4桁または全文）で探します
        </p>
      </div>

      <form className={styles.searchForm} onSubmit={handleSearchSubmit}>
        <div className={styles.searchRow}>
          <div className={styles.searchInputWrap}>
            <TextField
              aria-label="お名前・電話番号で探す"
              value={searchInput}
              onChange={(event) => {
                setSearchInput(event.target.value)
                if (inputHintError) setInputHintError('')
              }}
              maxLength={100}
              placeholder="名前・電話番号"
            />
          </div>
          <Button
            type="submit"
            variant="secondary"
            widthReserve="idle"
            className={styles.searchAction}
            busy={loading && Boolean(activeQuery)}
            busyLabel="探す"
          >
            <Search size={16} aria-hidden="true" />
            探す
          </Button>
          {activeQuery || searchInput ? (
            <Button
              type="button"
              variant="secondary"
              className={styles.searchAction}
              aria-label="検索をクリア"
              onClick={handleClearSearch}
            >
              <X size={16} aria-hidden="true" />
              クリア
            </Button>
          ) : null}
        </div>
        {inputHintError ? <p className={styles.errorHint} role="alert">{inputHintError}</p> : null}
      </form>

      <div className={styles.listSection}>
        <div className={styles.listHeader}>
          <span className={styles.listHeading}>
            {activeQuery ? `「${activeQuery}」の検索結果` : '今日のご来店（LINE友だち）'}
          </span>
          <span className={styles.listCount}>{`${items.length}名`}</span>
        </div>

        {loadError && items.length === 0 ? (
          <Notice
            tone="danger"
            role="alert"
            message={loadError}
            action={
              <Button
                type="button"
                variant="secondary"
                size="compact"
                onClick={() => {
                  void loadList(activeQuery)
                }}
              >
                もう一度読み込む
              </Button>
            }
          />
        ) : loading && items.length === 0 ? (
          <ListState kind="loading" />
        ) : items.length === 0 ? (
          <p className={styles.emptyText}>
            {activeQuery
              ? '該当するLINE友だちが見つかりません。電話番号は下4桁またはハイフンなし全文で探してください。'
              : '本日のLINE連携予約はありません。上の検索欄からお名前または電話番号で探せます。'}
          </p>
        ) : (
          <div className={styles.customerList} role="list">
            {items.map((item) => {
              const selected = selectedCustomer?.friendId === item.friendId
              const primaryName = item.customerName || item.displayName
              const showLineSub =
                Boolean(item.customerName)
                && Boolean(item.displayName)
                && item.customerName !== item.displayName
              const startHm = jstHmFromIso(item.startsAt)
              const phoneLabel = formatStoreDeviceMaskedPhone(item.maskedPhone)
              return (
                <button
                  key={item.friendId}
                  type="button"
                  disabled={disabled}
                  className={`${styles.customerCard} ${selected ? styles.customerCardSelected : ''}`}
                  aria-pressed={selected}
                  onClick={() => {
                    if (disabled) return
                    onSelectCustomer(selected ? null : item)
                  }}
                >
                  <div className={styles.customerTop}>
                    <span className={styles.customerNameWrap}>
                      <User size={16} aria-hidden="true" className={styles.customerIcon} />
                      <span className={styles.customerName}>
                        <TruncatedText value={withHonorific(primaryName)} />
                      </span>
                    </span>
                    <span className={styles.badgeWrap}>
                      {selected ? (
                        <StatusBadge tone="success">選択中</StatusBadge>
                      ) : (
                        statusBadgeForReservation(item.status)
                      )}
                    </span>
                  </div>
                  {showLineSub ? (
                    <span className={styles.lineName}>
                      <TruncatedText value={`LINE：${item.displayName}`} />
                    </span>
                  ) : null}
                  {startHm || item.tableLabel || phoneLabel ? (
                    <div className={styles.customerMeta}>
                      {startHm ? <span className={styles.metaChip}>{startHm}</span> : null}
                      {item.tableLabel ? <span className={styles.metaChip}>{item.tableLabel}</span> : null}
                      {phoneLabel ? <span className={styles.phoneChip}>{phoneLabel}</span> : null}
                    </div>
                  ) : null}
                </button>
              )
            })}
          </div>
        )}
      </div>
    </Card>
  )
}
