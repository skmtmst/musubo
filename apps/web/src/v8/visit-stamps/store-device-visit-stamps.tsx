'use client'

import { friendHonorific as withHonorific } from './display'

import { notifyStampGrant } from './grant-notification'

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  canStoreDeviceCancelCheckoutOperation,
  type VisitStampCard,
  type VisitStampCurrentTier,
  type VisitStampIssuedCard,
  type VisitStampWallet,
} from '@line-crm/shared'
import { Gift, Minus, Plus, QrCode, Stamp, User } from 'lucide-react'
import StoreDeviceCustomerPicker from '@/components/layout/store-device-customer-picker'
import { describeApiFailure } from '@/components/shared/api-error-message'
import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import { Field } from '@/components/shared/form-controls'
import IconButton from '@/components/shared/icon-button'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import { SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import Select from '@/components/shared/select'
import StatusBadge from '@/components/shared/status-badge'
import { TextField } from '@/components/shared/text-field'
import { notifyToast } from '@/components/shared/toast'
import TruncatedText from '@/components/shared/truncated-text'
import { usePageTitle } from '@/components/shell/page-chrome'
import { formatNumber as polishFormatNumber } from '@/lib/format'
import {
  formatStoreDeviceMaskedPhone,
  jstHmFromIso,
  useStoreDeviceCheckoutContext,
  type StoreDeviceCheckoutCustomer,
} from '@/lib/store-device-checkout'
import {
  ensureStoreDeviceOperator,
  isStoreDeviceOperatorError,
  requestStoreDeviceOperatorSelection,
} from '@/lib/store-device-operator-state'
import { visitStampMilestoneApi, visitStampsApi } from '@/lib/visit-stamps-api'
import { currentCardText } from './current-card'
import {
  MANUAL_REASONS,

  manualReasonText,
  slotCount,
  sortedRewards,
  type ManualReason,
} from './display'
import {
  holdStampOperation,
  readHeldStampOperations,
  releaseStampOperation,
  subscribeHeldStampOperations,
  type HeldStampOperation,
  type StampOperationKey,
} from './held-operation-memory'
import {
  fullCardText,
  issuedCardLine,
  loadAllPreviousCards,
  previousCardsInlineText,
  rewardGroupText,
} from './milestone'
import { HeldOperationNotice, pendingOperationId } from './milestone-current-card'
import { StaffQr } from './qr'
import { storeStampCard } from './store-card'
import styles from './store-device-visit-stamps.module.css'
import { UnsettledNotice, reloadPage } from './unsettled-notice'
import {
  readUnsettledWrite,
  replyUnsettledWrite,
  startUnsettledWrite,
  subscribeUnsettledWrites,
} from './unsettled-writes'

type StoreDeviceReason = 'checkout' | ManualReason

type StoreDeviceGrantPayload = {
  cardId: string
  friendId: string
  friendName: string
  count: number
  reason: string
  source: 'paper' | 'manual'
}

const REASON_OPTIONS: Array<{ value: StoreDeviceReason; label: string }> = [
  { value: 'checkout', label: 'お会計時の押印' },
  ...MANUAL_REASONS.map((item) => ({ value: item.value, label: item.label })),
]

const GROUP_BADGE_TONE = {
  unreached: 'neutral',
  available: 'success',
  selected: 'info',
  used: 'neutral',
  expired: 'warning',
} as const

const newRequestId = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `req-${Date.now()}-${Math.random().toString(36).slice(2)}`

function formatGrantReason(reason: StoreDeviceReason, memo: string): string {
  if (reason === 'checkout') {
    const trimmed = memo.trim()
    return trimmed ? `お会計時の押印：${trimmed}` : 'お会計時の押印'
  }
  return manualReasonText(reason, memo)
}

function isMilestoneWallet(value: unknown): value is VisitStampWallet {
  return (
    Boolean(value)
    && typeof value === 'object'
    && (value as VisitStampWallet).rewardRule === 'milestone'
    && Array.isArray((value as VisitStampWallet).rewardGroups)
  )
}

function isCurrentTier(value: unknown): value is VisitStampCurrentTier {
  return (
    Boolean(value)
    && typeof value === 'object'
    && typeof (value as VisitStampCurrentTier).cardId === 'string'
    && Number.isFinite((value as VisitStampCurrentTier).balance)
  )
}

export default function StoreDeviceVisitStamps() {
  const saveErrors = useSaveFormErrors()
  usePageTitle('来店スタンプ')

  const {
    accountId,
    storeName,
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

  const [cards, setCards] = useState<VisitStampCard[] | null>(null)
  const [cardsLoading, setCardsLoading] = useState(true)
  const [cardsError, setCardsError] = useState('')
  const [selectedCustomer, setSelectedCustomer] = useState<StoreDeviceCheckoutCustomer | null>(null)
  const [pickerReload, setPickerReload] = useState(0)

  const [walletLoading, setWalletLoading] = useState(false)
  const [walletError, setWalletError] = useState('')
  const [milestoneWallet, setMilestoneWallet] = useState<VisitStampWallet | null>(null)
  const [issuedHistory, setIssuedHistory] = useState<VisitStampIssuedCard[] | null>(null)
  const [balanceTier, setBalanceTier] = useState<VisitStampCurrentTier | null>(null)
  const [walletReload, setWalletReload] = useState(0)

  const [count, setCount] = useState(1)
  const [reason, setReason] = useState<StoreDeviceReason>('checkout')
  const [memo, setMemo] = useState('')
  const [granting, setGranting] = useState(false)
  const grantLockRef = useRef(false)
  const [qrOpen, setQrOpen] = useState(false)

  const [heldList, setHeldList] = useState<readonly HeldStampOperation[]>([])
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    setHeldList(accountId ? readHeldStampOperations(accountId) : [])
    return subscribeHeldStampOperations((targetAccountId) => {
      if (targetAccountId === accountId) {
        setHeldList(accountId ? readHeldStampOperations(accountId) : [])
      }
    })
  }, [accountId])

  const loadCards = useCallback(async () => {
    if (!accountId) {
      setCards([])
      setCardsLoading(false)
      return
    }
    setCardsLoading(true)
    setCardsError('')
    try {
      const res = await visitStampsApi.cards(accountId)
      if (!mountedRef.current) return
      setCards(Array.isArray(res.data) ? res.data : [])
      markSyncedNow()
    } catch (caught) {
      if (!mountedRef.current) return
      const offline = markNetworkErrorIfOffline(caught)
      setCardsError(
        offline
          ? '通信が切れているためスタンプカード情報を読み込めませんでした。'
          : describeApiFailure(caught, 'スタンプカードの読み込み'),
      )
    } finally {
      if (mountedRef.current) {
        setCardsLoading(false)
      }
    }
  }, [accountId, markNetworkErrorIfOffline, markSyncedNow])

  useEffect(() => {
    void loadCards()
  }, [loadCards])

  useEffect(() => {
    registerRetryHandler(async () => {
      await loadCards()
      setPickerReload((n) => n + 1)
      setWalletReload((n) => n + 1)
    })
  }, [loadCards, registerRetryHandler])

  const card = useMemo(() => storeStampCard(cards ?? [], accountId), [accountId, cards])

  const walletSeqRef = useRef(0)
  useEffect(() => {
    if (!card || !accountId || !selectedCustomer) {
      setMilestoneWallet(null)
      setIssuedHistory(null)
      setBalanceTier(null)
      setWalletError('')
      setWalletLoading(false)
      return
    }
    const seq = ++walletSeqRef.current
    setWalletLoading(true)
    setWalletError('')
    const friendId = selectedCustomer.friendId
    const friendLabelName = selectedCustomer.customerName || selectedCustomer.displayName

    if (card.rewardRule === 'milestone') {
      void (async () => {
        try {
          const res = await visitStampMilestoneApi.wallet(card.id, accountId, friendId)
          if (!mountedRef.current || seq !== walletSeqRef.current) return
          const loadedWallet = isMilestoneWallet(res?.data?.wallet) ? res.data.wallet : null
          setMilestoneWallet(loadedWallet)
          setBalanceTier(null)
          if (loadedWallet) {
            try {
              const all = !loadedWallet.issuedCardId ? [] : await loadAllPreviousCards(
                async (cursor) => (await visitStampMilestoneApi.issues(card.id, accountId, friendId, cursor)).data,
                loadedWallet.issuedCardId,
              )
              if (mountedRef.current && seq === walletSeqRef.current) {
                setIssuedHistory(all)
              }
            } catch {
              if (mountedRef.current && seq === walletSeqRef.current) {
                setIssuedHistory(null)
              }
            }
          } else {
            setIssuedHistory(null)
          }
          markSyncedNow()
        } catch (caught) {
          if (!mountedRef.current || seq !== walletSeqRef.current) return
          const pendingId = pendingOperationId(caught)
          if (pendingId) {
            holdStampOperation({
              key: { operationId: pendingId, cardId: card.id, accountId, friendId },
              friendName: friendLabelName,
              what: 'スタンプの処理',
            })
          } else {
            const offline = markNetworkErrorIfOffline(caught)
            setWalletError(
              offline
                ? '通信が切れているため現在のスタンプ数を確認できませんでした。'
                : describeApiFailure(caught, 'スタンプ数の確認'),
            )
          }
        } finally {
          if (mountedRef.current && seq === walletSeqRef.current) {
            setWalletLoading(false)
          }
        }
      })()
    } else {
      void (async () => {
        try {
          const res = await visitStampsApi.current(card.id, accountId, friendId)
          if (!mountedRef.current || seq !== walletSeqRef.current) return
          setBalanceTier(isCurrentTier(res?.data) ? res.data : null)
          setMilestoneWallet(null)
          setIssuedHistory(null)
          markSyncedNow()
        } catch (caught) {
          if (!mountedRef.current || seq !== walletSeqRef.current) return
          const offline = markNetworkErrorIfOffline(caught)
          setWalletError(
            offline
              ? '通信が切れているため現在のスタンプ数を確認できませんでした。'
              : describeApiFailure(caught, 'スタンプ数の確認'),
          )
        } finally {
          if (mountedRef.current && seq === walletSeqRef.current) {
            setWalletLoading(false)
          }
        }
      })()
    }
  }, [accountId, card, markNetworkErrorIfOffline, markSyncedNow, selectedCustomer, walletReload])

  const grantWrite = useSyncExternalStore(
    subscribeUnsettledWrites,
    () => (accountId ? readUnsettledWrite<StoreDeviceGrantPayload>(accountId, 'grant') : null),
    () => null,
  )

  const sendGrant = useCallback(
    async (payload: StoreDeviceGrantPayload) => {
      if (!accountId || !canAct || granting || grantLockRef.current) return
      const write = startUnsettledWrite(accountId, 'grant', payload, newRequestId)
      if (!write) return
      grantLockRef.current = true
      setGranting(true)
      try {
        const granted = await visitStampsApi.grant(payload.cardId, {
          accountId,
          friendId: payload.friendId,
          count: payload.count,
          reason: payload.reason,
          requestId: write.requestId,
          source: payload.source,
        })
        replyUnsettledWrite(write, null)
        if (!mountedRef.current) return
        markSyncedNow()
        notifyStampGrant(payload.count, granted?.data?.grantedTo)
        setCount(1)
        setMemo('')
        setWalletReload((n) => n + 1)
      } catch (caught) {
        const pendingId = pendingOperationId(caught)
        const unknown = replyUnsettledWrite(write, caught)
        if (pendingId) {
          holdStampOperation({
            key: {
              operationId: pendingId,
              cardId: payload.cardId,
              accountId,
              friendId: payload.friendId,
            },
            friendName: payload.friendName,
            what: 'スタンプの押印',
          })
          return
        }
        if (unknown) {
          if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            markNetworkErrorIfOffline(caught)
          }
          return
        }
        if (!mountedRef.current) return
        if (isStoreDeviceOperatorError(caught)) {
          requestStoreDeviceOperatorSelection({
            reason: describeApiFailure(caught, '担当者の確認'),
          })
          return
        }
        const fieldFailure = saveErrors.capture(caught)
        if (!fieldFailure) {
          notifyToast(describeApiFailure(caught, 'スタンプの押印'), { tone: 'error' })
        }
      } finally {
        grantLockRef.current = false
        if (mountedRef.current) {
          setGranting(false)
        }
      }
    },
    [accountId, canAct, granting, markNetworkErrorIfOffline, markSyncedNow, saveErrors],
  )

  const handlePressStamp = () => {
    if (!card || !selectedCustomer || writeLockedReason || grantWrite) return
    const payload: StoreDeviceGrantPayload = {
      cardId: card.id,
      friendId: selectedCustomer.friendId,
      friendName: selectedCustomer.customerName || selectedCustomer.displayName,
      count,
      reason: formatGrantReason(reason, memo),
      source: reason === 'paper' ? 'paper' : 'manual',
    }
    ensureStoreDeviceOperator(
      selectedStoreId,
      () => {
        void sendGrant(payload)
      },
      'スタンプを押す前に、あなたの名前（担当者）を選んでください。',
    )
  }

  const handleRetryUnsettledGrant = () => {
    if (!grantWrite) return
    ensureStoreDeviceOperator(
      selectedStoreId,
      () => {
        void sendGrant(grantWrite.payload)
      },
      '押印の結果を確かめる前に、あなたの名前（担当者）を選んでください。',
    )
  }

  const handleOpenQr = () => {
    if (!card || writeLockedReason) return
    ensureStoreDeviceOperator(
      selectedStoreId,
      () => {
        setQrOpen(true)
      },
      'QR を出す前に、あなたの名前（担当者）を選んでください。',
    )
  }

  const handleHeldDone = useCallback((key: StampOperationKey) => {
    if (!releaseStampOperation(key)) return
    if (mountedRef.current) {
      setWalletReload((n) => n + 1)
    }
  }, [])

  if (storeLoading || (cardsLoading && cards === null)) {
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

  if (cardsError && cards === null) {
    return (
      <SaveErrorScope errors={saveErrors}>
        <div className={styles.stateBox}>
          <Notice
            tone="danger"
            role="alert"
            message={cardsError}
            action={
              <Button type="button" variant="secondary" size="compact" onClick={() => void loadCards()}>
                もう一度読み込む
              </Button>
            }
          />
        </div>
      </SaveErrorScope>
    )
  }

  const totalSlots = card ? slotCount(card.settings) : 10
  const maxGrantCount = Math.max(20, totalSlots)
  const rewards = card ? sortedRewards(card.settings.rewards) : []
  const heldForStore = heldList.filter((item) => item.key.accountId === accountId)
  const customerPrimaryName = selectedCustomer
    ? selectedCustomer.customerName || selectedCustomer.displayName
    : ''
  const customerStartHm = jstHmFromIso(selectedCustomer?.startsAt)
  const customerPhone = formatStoreDeviceMaskedPhone(selectedCustomer?.maskedPhone)
  const milestoneCardLine = milestoneWallet
    ? issuedCardLine({
        ordinal: milestoneWallet.ordinal,
        progress: milestoneWallet.progress,
        slotCount: milestoneWallet.slotCount,
      })
    : null
  const milestoneFull = milestoneWallet ? fullCardText(milestoneWallet) : null

  return (
    <SaveErrorScope errors={saveErrors}>
      <div className={styles.layout} data-store-device-page="visit-stamps">
        <div className={styles.leftCol}>
          <StoreDeviceCustomerPicker
            accountId={accountId}
            storeId={selectedStoreId}
            selectedCustomer={selectedCustomer}
            onSelectCustomer={(customer) => {
              setSelectedCustomer(customer)
              setCount(1)
              setMemo('')
            }}
            onSynced={markSyncedNow}
            onNetworkError={markNetworkErrorIfOffline}
            reloadToken={pickerReload}
          />
        </div>

        <div className={styles.rightCol}>
          {!card ? (
            <Card as="section" className={styles.cardSummary} aria-label="来店スタンプカード">
              <h2 className={styles.pageTitle}>来店スタンプ</h2>
              <p className={styles.emptyCardNote}>
                この店舗で有効な来店スタンプカードはまだ設定されていません。管理画面からカードを作成すると、この端末で押印できるようになります。
              </p>
            </Card>
          ) : (
            <>
              <Card as="section" className={styles.cardSummary} aria-label="来店スタンプカードの概要">
                <div className={styles.cardSummaryTop}>
                  <div className={styles.cardSummaryTitleGroup}>
                    <div className={styles.titleRow}>
                      <h2 className={styles.pageTitle}>
                        <TruncatedText value={card.name} />
                      </h2>
                      <StatusBadge tone="info">{`${polishFormatNumber(totalSlots)} マス`}</StatusBadge>
                    </div>
                    {rewards.length > 0 ? (
                      <div className={styles.rewardList} aria-label="カードの特典">
                        {rewards.map((reward) => (
                          <span key={reward.id} className={styles.rewardChip}>
                            <Gift size={15} aria-hidden="true" />
                            <span>{`${polishFormatNumber(reward.stamps)}個：${reward.name}`}</span>
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>

                  <div className={styles.qrActionWrap}>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={Boolean(writeLockedReason)}
                      lockedReason={writeLockedReason}
                      onClick={handleOpenQr}
                    >
                      <QrCode size={17} aria-hidden="true" />
                      QR を出す
                    </Button>
                  </div>
                </div>
              </Card>

              {grantWrite ? (
                <UnsettledNotice
                  write={grantWrite}
                  what={`押印（${(withHonorific(grantWrite.payload.friendName) || 'お名前未登録')}・${polishFormatNumber(grantWrite.payload.count)} 個）`}
                  canAct={canAct}
                  busy={granting}
                  onRetry={handleRetryUnsettledGrant}
                  onReload={reloadPage}
                />
              ) : null}

              {heldForStore.map((held) => (
                <HeldOperationNotice key={held.key.operationId} held={held} onDone={handleHeldDone} />
              ))}

              <Card as="section" className={styles.actionPanel} aria-label="スタンプを押す">
                {!selectedCustomer ? (
                  <div className={styles.unselectedBox}>
                    <div className={styles.unselectedIcon} aria-hidden="true">
                      <Stamp size={24} />
                    </div>
                    <h2 className={styles.unselectedTitle}>左の一覧からお客さまを選んでください</h2>
                    <p className={styles.unselectedNote}>
                      お会計のお客さまを選ぶと、現在のスタンプ数を確認してその場で押印できます。お客さまのスマートフォンで読み取っていただく場合は、右上の［QR を出す］も使えます。
                    </p>
                  </div>
                ) : (
                  <div className={styles.customerActionBody}>
                    <div className={styles.selectedHeader}>
                      <div className={styles.selectedTitleWrap}>
                        <User size={18} aria-hidden="true" className={styles.selectedUserIcon} />
                        <div>
                          <h2 className={styles.selectedName}>{(withHonorific(customerPrimaryName) || 'お名前未登録')}</h2>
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

                    <div className={styles.walletBox} aria-label="今のカードの状態">
                      {walletError ? (
                        <Notice
                          tone="danger"
                          role="alert"
                          message={walletError}
                          action={
                            <Button
                              type="button"
                              variant="secondary"
                              size="compact"
                              onClick={() => setWalletReload((n) => n + 1)}
                            >
                              もう一度読み込む
                            </Button>
                          }
                        />
                      ) : walletLoading && !milestoneWallet && !balanceTier ? (
                        <p className={styles.walletLoading}>現在のスタンプ数を確認しています…</p>
                      ) : card.rewardRule === 'milestone' && milestoneWallet ? (
                        <div className={styles.walletDetails}>
                          <div className={styles.walletHeadlineRow}>
                            <span className={styles.walletLabel}>今のカード</span>
                            <strong className={styles.walletProgress}>
                              {milestoneCardLine
                                ?? `${polishFormatNumber(milestoneWallet.balance)} / ${polishFormatNumber(totalSlots)} 個`}
                            </strong>
                            <span className={styles.walletSub}>
                              {previousCardsInlineText(issuedHistory)}
                            </span>
                          </div>
                          {milestoneFull ? (
                            <Notice tone="success" heading={milestoneFull.title} message={milestoneFull.note} />
                          ) : null}
                          {(milestoneWallet.rewardGroups ?? []).length > 0 ? (
                            <div className={styles.groupBadges}>
                              {(milestoneWallet.rewardGroups ?? []).map((group) => {
                                const text = rewardGroupText(group, milestoneWallet.progress ?? 0)
                                return (
                                  <StatusBadge
                                    key={group.stamps}
                                    tone={GROUP_BADGE_TONE[group.status]}
                                    title={`${text.title}：${text.note}`}
                                  >
                                    {`${polishFormatNumber(group.stamps)}個　${group.status === 'available' ? '使えます' : text.note}`}
                                  </StatusBadge>
                                )
                              })}
                            </div>
                          ) : null}
                        </div>
                      ) : balanceTier ? (
                        <div className={styles.walletHeadlineRow}>
                          <strong className={styles.walletProgress}>{currentCardText(balanceTier)}</strong>
                        </div>
                      ) : (
                        <p className={styles.walletLoading}>まだスタンプの記録はありません（初回押印でカードが始まります）</p>
                      )}
                    </div>

                    <div className={styles.grantForm}>
                      <div className={styles.stepperSection}>
                        <span className={styles.controlLabel}>押す個数</span>
                        <div className={styles.stepperControls}>
                          <IconButton
                            aria-label="1個へらす"
                            disabled={count <= 1 || granting || Boolean(grantWrite) || Boolean(writeLockedReason)}
                            onClick={() => setCount((n) => Math.max(1, n - 1))}
                          >
                            <Minus size={18} aria-hidden="true" />
                          </IconButton>
                          <strong className={styles.countDisplay}>{`${polishFormatNumber(count)} 個`}</strong>
                          <IconButton
                            aria-label="1個ふやす"
                            disabled={
                              count >= maxGrantCount
                              || granting
                              || Boolean(grantWrite)
                              || Boolean(writeLockedReason)
                            }
                            onClick={() => setCount((n) => Math.min(maxGrantCount, n + 1))}
                          >
                            <Plus size={18} aria-hidden="true" />
                          </IconButton>
                          <span className={styles.countHint}>{`1〜${polishFormatNumber(maxGrantCount)} 個`}</span>
                        </div>
                      </div>

                      <div className={styles.fieldsGrid}>
                        <Field label="押印の区分" optional={false}>
                          <Select
                            aria-label="押印の区分"
                            size="full"
                            textSize="body"
                            value={reason}
                            onChange={(val) => setReason(val as StoreDeviceReason)}
                            options={REASON_OPTIONS}
                            disabled={granting || Boolean(grantWrite) || Boolean(writeLockedReason)}
                          />
                        </Field>
                        <Field label="メモ">
                          <TextField
                            aria-label="押印のメモ"
                            value={memo}
                            onChange={(event) => setMemo(event.target.value)}
                            maxLength={80}
                            placeholder="必要なときだけ入力"
                            disabled={granting || Boolean(grantWrite) || Boolean(writeLockedReason)}
                          />
                        </Field>
                      </div>

                      <div className={styles.submitRow}>
                        <p className={styles.policyNote}>
                          {cancelPolicyAllowed
                            ? '押した記録は担当者名つきで保存されます。'
                            : '押し間違いの取り消しは管理画面から行えます。個数を確かめてから押してください。'}
                        </p>
                        <Button
                          type="button"
                          variant="primary"
                          busy={granting}
                          busyLabel="押印中…"
                          disabled={Boolean(writeLockedReason) || Boolean(grantWrite)}
                          lockedReason={
                            writeLockedReason
                            ?? (grantWrite ? '直前の押印結果を確かめてから操作してください' : undefined)
                          }
                          onClick={handlePressStamp}
                        >
                          <Stamp size={17} aria-hidden="true" />
                          {`${polishFormatNumber(count)} 個 スタンプを押す`}
                        </Button>
                      </div>
                    </div>
                  </div>
                )}
              </Card>

              {qrOpen && accountId ? (
                <StaffQr
                  key={`${card.id}:${card.version}`}
                  card={card}
                  accountId={accountId}
                  shop={storeName || card.name}
                  onClose={() => setQrOpen(false)}
                />
              ) : null}
            </>
          )}
        </div>
      </div>
    </SaveErrorScope>
  )
}
