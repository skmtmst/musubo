'use client'

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  canStoreDeviceCancelCheckoutOperation,
  withHonorific,
  type CustomerCoupon,
} from '@line-crm/shared'
import { Check, Ticket, User } from 'lucide-react'
import StoreDeviceCustomerPicker from '@/components/layout/store-device-customer-picker'
import { describeApiFailure } from '@/components/shared/api-error-message'
import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import Dialog from '@/components/shared/dialog'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import { SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import StatusBadge from '@/components/shared/status-badge'
import { notifyToast } from '@/components/shared/toast'
import TruncatedText from '@/components/shared/truncated-text'
import { usePageTitle } from '@/components/shell/page-chrome'
import { restaurantTestApi } from '@/lib/restaurant-test-api'
import {
  formatStoreDeviceMaskedPhone,
  jstHmFromIso,
  readCouponUnsettledWrite,
  replyCouponUnsettledWrite,
  startCouponUnsettledWrite,
  subscribeCouponUnsettledWrites,
  useStoreDeviceCheckoutContext,
  type CouponUnsettledPayload,
  type StoreDeviceCheckoutCustomer,
} from '@/lib/store-device-checkout'
import {
  ensureStoreDeviceOperator,
  isStoreDeviceOperatorError,
  requestStoreDeviceOperatorSelection,
} from '@/lib/store-device-operator-state'
import styles from './store-device-coupons.module.css'

const newRequestId = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `req-${Date.now()}-${Math.random().toString(36).slice(2)}`

function reloadCurrentPage(): void {
  window.location.reload()
}

function stateBadgeForCoupon(coupon: CustomerCoupon) {
  if (coupon.state === 'usable') {
    return <StatusBadge tone="success">利用可能</StatusBadge>
  }
  if (coupon.state === 'upcoming') {
    return <StatusBadge tone="info">{`${coupon.startShort} から利用可`}</StatusBadge>
  }
  if (coupon.state === 'used') {
    return <StatusBadge tone="neutral">使用済み</StatusBadge>
  }
  return <StatusBadge tone="warning">期限切れ</StatusBadge>
}

export default function StoreDeviceCoupons() {
  const saveErrors = useSaveFormErrors()
  usePageTitle('クーポン')

  const {
    accountId,
    selectedStoreId,
    storeLoading,
    storeError,
    reloadStores,
    canAct,
    writeLockedReason,
    markSyncedNow,
    markNetworkErrorIfOffline,
    registerRetryHandler,
  } = useStoreDeviceCheckoutContext()

  const cancelPolicyAllowed = canStoreDeviceCancelCheckoutOperation()

  const [selectedCustomer, setSelectedCustomer] = useState<StoreDeviceCheckoutCustomer | null>(null)
  const [pickerReload, setPickerReload] = useState(0)

  const [usableCoupons, setUsableCoupons] = useState<CustomerCoupon[]>([])
  const [pastCoupons, setPastCoupons] = useState<CustomerCoupon[]>([])
  const [couponsLoading, setCouponsLoading] = useState(false)
  const [couponsError, setCouponsError] = useState('')
  const [couponsReload, setCouponsReload] = useState(0)

  const [confirmCoupon, setConfirmCoupon] = useState<CustomerCoupon | null>(null)
  const [confirmError, setConfirmError] = useState('')
  const [usingCoupon, setUsingCoupon] = useState(false)
  const useLockRef = useRef(false)

  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    registerRetryHandler(async () => {
      setPickerReload((n) => n + 1)
      setCouponsReload((n) => n + 1)
    })
  }, [registerRetryHandler])

  const loadSeqRef = useRef(0)
  const loadCoupons = useCallback(
    async (customer: StoreDeviceCheckoutCustomer | null) => {
      if (!accountId || !selectedStoreId || !customer) {
        setUsableCoupons([])
        setPastCoupons([])
        setCouponsError('')
        setCouponsLoading(false)
        return
      }
      const seq = ++loadSeqRef.current
      setCouponsLoading(true)
      setCouponsError('')
      try {
        const res = await restaurantTestApi.customerCoupons(
          accountId,
          selectedStoreId,
          customer.friendId,
        )
        if (!mountedRef.current || seq !== loadSeqRef.current) return
        setUsableCoupons(res.data.usable ?? [])
        setPastCoupons(res.data.past ?? [])
        markSyncedNow()
      } catch (caught) {
        if (!mountedRef.current || seq !== loadSeqRef.current) return
        const offline = markNetworkErrorIfOffline(caught)
        setCouponsError(
          offline
            ? '通信が切れているためお客さまのクーポン情報を読み込めませんでした。'
            : describeApiFailure(caught, 'クーポンの読み込み'),
        )
      } finally {
        if (mountedRef.current && seq === loadSeqRef.current) {
          setCouponsLoading(false)
        }
      }
    },
    [accountId, markNetworkErrorIfOffline, markSyncedNow, selectedStoreId],
  )

  useEffect(() => {
    void loadCoupons(selectedCustomer)
  }, [couponsReload, loadCoupons, selectedCustomer])

  const couponWrite = useSyncExternalStore(
    subscribeCouponUnsettledWrites,
    () => (accountId ? readCouponUnsettledWrite(accountId) : null),
    () => null,
  )

  const executeUseCoupon = useCallback(
    async (payload: CouponUnsettledPayload) => {
      if (!accountId || !canAct || usingCoupon || useLockRef.current) return
      const write = startCouponUnsettledWrite(accountId, payload, newRequestId)
      if (!write) return
      useLockRef.current = true
      setUsingCoupon(true)
      setConfirmError('')
      try {
        const res = await restaurantTestApi.useCustomerCoupon(accountId, payload.couponId, {
          storeId: payload.storeId,
          friendId: payload.friendId,
          requestId: write.requestId,
        })
        replyCouponUnsettledWrite(write, null)
        if (!mountedRef.current) return
        markSyncedNow()
        setConfirmCoupon(null)
        notifyToast(res.data.message || 'クーポンの使用を記録しました')
        setCouponsReload((n) => n + 1)
      } catch (caught) {
        const unknown = replyCouponUnsettledWrite(write, caught)
        if (unknown) {
          if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            markNetworkErrorIfOffline(caught)
          }
          if (mountedRef.current) {
            setConfirmCoupon(null)
          }
          return
        }
        if (!mountedRef.current) return
        if (isStoreDeviceOperatorError(caught)) {
          setConfirmCoupon(null)
          requestStoreDeviceOperatorSelection({
            reason: describeApiFailure(caught, '担当者の確認'),
          })
          return
        }
        const fieldFailure = saveErrors.capture(caught)
        if (!fieldFailure) {
          const detail = describeApiFailure(caught, 'クーポンの使用記録')
          setConfirmError(detail)
          setCouponsReload((n) => n + 1)
        }
      } finally {
        useLockRef.current = false
        if (mountedRef.current) {
          setUsingCoupon(false)
        }
      }
    },
    [accountId, canAct, markNetworkErrorIfOffline, markSyncedNow, saveErrors, usingCoupon],
  )

  const handleRequestUseCoupon = (coupon: CustomerCoupon) => {
    if (!selectedCustomer || writeLockedReason || couponWrite || coupon.state !== 'usable') return
    ensureStoreDeviceOperator(
      selectedStoreId,
      () => {
        setConfirmError('')
        setConfirmCoupon(coupon)
      },
      'クーポンを使用済みにする前に、あなたの名前（担当者）を選んでください。',
    )
  }

  const handleConfirmUseCoupon = () => {
    if (!confirmCoupon || !selectedCustomer || !selectedStoreId) return
    const payload: CouponUnsettledPayload = {
      storeId: selectedStoreId,
      friendId: selectedCustomer.friendId,
      friendName: selectedCustomer.customerName || selectedCustomer.displayName,
      couponId: confirmCoupon.id,
      couponTitle: confirmCoupon.title,
    }
    ensureStoreDeviceOperator(
      selectedStoreId,
      () => {
        void executeUseCoupon(payload)
      },
      'クーポンを使用済みにする前に、あなたの名前（担当者）を選んでください。',
    )
  }

  const handleRetryUnsettledCoupon = () => {
    if (!couponWrite) return
    ensureStoreDeviceOperator(
      selectedStoreId,
      () => {
        void executeUseCoupon(couponWrite.payload)
      },
      'クーポンの使用結果を確かめる前に、あなたの名前（担当者）を選んでください。',
    )
  }

  if (storeLoading) {
    return (
      <SaveErrorScope errors={saveErrors}>
        <div className={styles.stateBox}>
          <ListState kind="loading" />
        </div>
      </SaveErrorScope>
    )
  }

  if (storeError && !selectedStoreId) {
    return (
      <SaveErrorScope errors={saveErrors}>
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
      </SaveErrorScope>
    )
  }

  const customerPrimaryName = selectedCustomer
    ? selectedCustomer.customerName || selectedCustomer.displayName
    : ''
  const customerStartHm = jstHmFromIso(selectedCustomer?.startsAt)
  const customerPhone = formatStoreDeviceMaskedPhone(selectedCustomer?.maskedPhone)

  return (
    <SaveErrorScope errors={saveErrors}>
      <div className={styles.layout} data-store-device-page="coupons">
        <div className={styles.leftCol}>
          <StoreDeviceCustomerPicker
            accountId={accountId}
            storeId={selectedStoreId}
            selectedCustomer={selectedCustomer}
            onSelectCustomer={(customer) => {
              setSelectedCustomer(customer)
              setConfirmCoupon(null)
              setConfirmError('')
            }}
            onSynced={markSyncedNow}
            onNetworkError={markNetworkErrorIfOffline}
            reloadToken={pickerReload}
          />
        </div>

        <div className={styles.rightCol}>
          {couponWrite ? (
            <Notice
              tone="warn"
              statusWord={false}
              heading={
                couponWrite.phase === 'unknown'
                  ? `クーポン使用（${withHonorific(couponWrite.payload.friendName)}・${couponWrite.payload.couponTitle}）の結果が分かりません`
                  : `クーポン使用（${withHonorific(couponWrite.payload.friendName)}・${couponWrite.payload.couponTitle}）の結果を確かめています`
              }
              message={
                couponWrite.phase !== 'unknown'
                  ? '通信が戻るまでそのままお待ちください'
                  : couponWrite.refused
                    ? '画面を読み直して、使用済みになっているか確認してください'
                    : '［確かめる］を押すと、二重に使わずに同じ内容で確かめます'
              }
              action={
                canAct && couponWrite.phase === 'unknown' ? (
                  <>
                    {!couponWrite.refused ? (
                      <Button
                        type="button"
                        variant="secondary"
                        size="compact"
                        busy={usingCoupon}
                        busyLabel="確認中…"
                        onClick={handleRetryUnsettledCoupon}
                      >
                        確かめる
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      variant="secondary"
                      size="compact"
                      onClick={reloadCurrentPage}
                    >
                      画面を読み直す
                    </Button>
                  </>
                ) : undefined
              }
            />
          ) : null}

          <Card as="section" className={styles.mainPanel} aria-label="お客さまの保有クーポン">
            <div className={styles.panelTop}>
              <div>
                <h2 className={styles.pageTitle}>クーポンを使う</h2>
                <p className={styles.pageSubtitle}>
                  お客さまが受け取り済みのクーポンを確認し、お会計時に使用済みにします
                </p>
              </div>
            </div>

            {!selectedCustomer ? (
              <div className={styles.unselectedBox}>
                <div className={styles.unselectedIcon} aria-hidden="true">
                  <Ticket size={24} />
                </div>
                <h2 className={styles.unselectedTitle}>左の一覧からお客さまを選んでください</h2>
                <p className={styles.unselectedNote}>
                  お会計のお客さまを選ぶと、その方が保有している利用可能なクーポンと使用済み履歴を確認できます。
                </p>
              </div>
            ) : (
              <div className={styles.customerBody}>
                <div className={styles.selectedHeader}>
                  <div className={styles.selectedTitleWrap}>
                    <User size={18} aria-hidden="true" className={styles.selectedUserIcon} />
                    <div>
                      <h2 className={styles.selectedName}>{withHonorific(customerPrimaryName)}</h2>
                      {selectedCustomer.customerName
                      && selectedCustomer.displayName
                      && selectedCustomer.customerName !== selectedCustomer.displayName ? (
                        <p className={styles.selectedSub}>{`LINE：${selectedCustomer.displayName}`}</p>
                      ) : null}
                    </div>
                  </div>
                  <div className={styles.selectedMeta}>
                    {customerStartHm ? <span>{customerStartHm}</span> : null}
                    {selectedCustomer.tableLabel ? <span>{selectedCustomer.tableLabel}</span> : null}
                    {customerPhone ? <span className={styles.tabular}>{customerPhone}</span> : null}
                  </div>
                </div>

                {couponsError ? (
                  <Notice
                    tone="danger"
                    role="alert"
                    message={couponsError}
                    action={
                      <Button
                        type="button"
                        variant="secondary"
                        size="compact"
                        onClick={() => setCouponsReload((n) => n + 1)}
                      >
                        もう一度読み込む
                      </Button>
                    }
                  />
                ) : couponsLoading && usableCoupons.length === 0 && pastCoupons.length === 0 ? (
                  <ListState kind="loading" />
                ) : (
                  <div className={styles.sectionsWrap}>
                    <section className={styles.couponSection} aria-label="使えるクーポン">
                      <div className={styles.sectionHeader}>
                        <h3 className={styles.sectionTitle}>使えるクーポン</h3>
                        <span className={styles.sectionCount}>{`${usableCoupons.length}枚`}</span>
                      </div>

                      {usableCoupons.length === 0 ? (
                        <p className={styles.emptySectionText}>
                          現在使えるクーポンはありません。
                        </p>
                      ) : (
                        <div className={styles.couponList}>
                          {usableCoupons.map((coupon) => {
                            const upcoming = coupon.state === 'upcoming'
                            const disabled =
                              upcoming || Boolean(writeLockedReason) || Boolean(couponWrite)
                            const disabledReason = upcoming
                              ? 'まだクーポンの利用期間に入っていません'
                              : couponWrite
                                ? '直前の使用結果を確かめてから操作してください'
                                : undefined
                            return (
                              <div key={coupon.id} className={styles.couponCard}>
                                <div className={styles.couponInfo}>
                                  <div className={styles.couponTitleRow}>
                                    {coupon.kindLabel ? (
                                      <StatusBadge tone="info">{coupon.kindLabel}</StatusBadge>
                                    ) : null}
                                    <h4 className={styles.couponTitle}>
                                      <TruncatedText value={coupon.title} />
                                    </h4>
                                    {stateBadgeForCoupon(coupon)}
                                  </div>

                                  {coupon.benefit ? (
                                    <p className={styles.couponBenefit}>
                                      {coupon.beforePrice ? (
                                        <span className={styles.beforePrice}>{coupon.beforePrice}</span>
                                      ) : null}
                                      <strong>{coupon.benefit}</strong>
                                    </p>
                                  ) : null}

                                  <div className={styles.couponMetaRow}>
                                    {coupon.periodShort ? <span>{`期限：${coupon.periodShort}`}</span> : null}
                                    {coupon.countLabel ? <span>{coupon.countLabel}</span> : null}
                                    {coupon.remainingUses !== null ? (
                                      <span>{`残り ${coupon.remainingUses}回`}</span>
                                    ) : null}
                                  </div>

                                  {coupon.conditions ? (
                                    <p className={styles.couponConditions}>{`条件：${coupon.conditions}`}</p>
                                  ) : null}
                                  {upcoming ? (
                                    <p className={styles.couponConditions}>
                                      {`利用期間前です（${coupon.startShort} から利用できます）`}
                                    </p>
                                  ) : null}
                                </div>

                                <div className={styles.couponAction}>
                                  <Button
                                    type="button"
                                    variant="primary"
                                    disabled={disabled}
                                    lockedReason={writeLockedReason ?? disabledReason}
                                    onClick={() => handleRequestUseCoupon(coupon)}
                                  >
                                    <Check size={17} aria-hidden="true" />
                                    このクーポンを使う
                                  </Button>
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </section>

                    {pastCoupons.length > 0 ? (
                      <section className={styles.couponSection} aria-label="使用済み・期限切れ">
                        <div className={styles.sectionHeader}>
                          <h3 className={styles.sectionTitle}>使用済み・期限切れ</h3>
                          <span className={styles.sectionCount}>{`${pastCoupons.length}枚`}</span>
                        </div>
                        <div className={styles.couponList}>
                          {pastCoupons.map((coupon) => (
                            <div
                              key={`${coupon.id}-${coupon.receiptId}`}
                              className={`${styles.couponCard} ${styles.couponCardPast}`}
                            >
                              <div className={styles.couponInfo}>
                                <div className={styles.couponTitleRow}>
                                  <h4 className={styles.couponTitle}>
                                    <TruncatedText value={coupon.title} />
                                  </h4>
                                  {stateBadgeForCoupon(coupon)}
                                </div>
                                <div className={styles.couponMetaRow}>
                                  {coupon.periodShort ? <span>{`期限：${coupon.periodShort}`}</span> : null}
                                  <span>{`使用回数：${coupon.usedCount}回`}</span>
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      </section>
                    ) : null}

                    <p className={styles.policyNote}>
                      {cancelPolicyAllowed
                        ? '使用記録は担当者名つきで保存されます。'
                        : '使用済みにしたクーポンの取り消しは管理画面から行えます。使う前に内容を確かめてください。'}
                    </p>
                  </div>
                )}
              </div>
            )}
          </Card>

          <Dialog
            open={confirmCoupon !== null}
            title="このクーポンを使用済みにしますか？"
            confirmLabel="使う"
            cancelLabel="キャンセル"
            busy={usingCoupon}
            busyLabel="記録中…"
            error={confirmError || undefined}
            onCancel={() => {
              if (!usingCoupon) {
                setConfirmCoupon(null)
                setConfirmError('')
              }
            }}
            onConfirm={handleConfirmUseCoupon}
          >
            {confirmCoupon && selectedCustomer ? (
              <div className={styles.confirmBody}>
                <div className={styles.confirmSummary}>
                  <p className={styles.confirmCustomer}>
                    {`お客さま：${withHonorific(customerPrimaryName)}`}
                  </p>
                  <p className={styles.confirmCouponTitle}>{confirmCoupon.title}</p>
                  {confirmCoupon.benefit ? (
                    <p className={styles.confirmBenefit}>{confirmCoupon.benefit}</p>
                  ) : null}
                  {confirmCoupon.conditions ? (
                    <p className={styles.confirmCondition}>{`利用条件：${confirmCoupon.conditions}`}</p>
                  ) : null}
                </div>
                <Notice tone="info">
                  使用済みにするとお客さまのLINE画面でも使用済みに変わります。お会計の内容とあわせてご確認ください。
                </Notice>
              </div>
            ) : null}
          </Dialog>
        </div>
      </div>
    </SaveErrorScope>
  )
}
