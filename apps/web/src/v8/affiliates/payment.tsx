'use client'
import { payoutPreparationFailure, existingPayoutMessage, PAYOUT_UNSURE, downloadPayout } from './payout-preparation'

import { favoriteFilterChoices } from '@/components/shared/favorite-filters-menu';


import { describeApiFailure, isApiErrorInstance } from '@/components/shared/api-error-message'
import { isUncertainFailure } from './uncertain-failure'
import { resendAwayParts, resendFailureText, resendHasProblem, resendToastText, unnotifiedHeading, unnotifiedLine, type StatementResendOutcome } from './statement-resend-outcome'
import { hasAutomaticTransfer, hasNoPayoutFile, hasTransfer, isDeletedAffiliate, lacksBank, MANUAL_ONLY_PAYOUT_REASON, needsManualSettlement, NO_PAYOUT_FILE, transferCounts } from './transfer'
import { useOptionalAccount } from '@/contexts/account-context'
import { invalidateApiReads } from '@/lib/api/transport/read-cache'
import { readHeldPayoutExport } from './payout-export-memory'
import { UnpaidSettlements } from './unpaid-settlements'
import { daysUntilClose } from './payment-dates'
import { acceptLedger, createStatementClock, newStatementMemory, noticeFromLedger, noticeFromResponse, noticeToLedger, type LedgerRead, type ScopedStatementMemory, type FailedStatementRecord, type StatementNoticeState } from './statement-memory'
import { FolderDotName } from '@/components/shared/folder-dot'
import { useListUrlValue } from '@/components/shared/list-url-state'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Banknote, Calendar, CalendarCheck, FileText, Landmark, Lock, TriangleAlert, Wallet } from 'lucide-react'
import {
  api,
  type AffiliateAccountSettlementPreview,
  type AffiliateAccountSettlementResult,
  type AffiliatePaymentSummary,
  type AffiliatePayoutBatch,
  type AffiliateSettlementResume,
} from '@/lib/api'
import { formatNumber } from '@/lib/format'
import Button from '@/components/shared/button'
import KpiBand from '@/components/shared/kpi-band'
import KpiCard from '@/components/shared/kpi-card'
import ListState from '@/components/shared/list-state'
import StatusBadge from '@/components/shared/status-badge'
import Notice from '@/components/shared/notice'
import TruncatedText from '@/components/shared/truncated-text'
import { ActionCell, RowNameButton, DataTable, TableHeadRow, Td, Th, Tr } from '@/components/shared/table'
import { notifyToast } from '@/components/shared/toast'
import { PAYMENT_SECURITY_NOTICE, PaymentPagination } from './payment-footer'
import { currentSettlementPeriod, formatDate, formatMonthDay, formatYen, pageCountOf, pageOf, periodText } from './display'
import { AffiliatePaymentConfirmDialog } from './dialogs'
import { SentenceLines } from './unconfirmed-bulk'
import { UnsyncedRewards } from './unsynced-rewards'
import { SettledPaymentsDrawer, usePaymentLockedReason } from './settled-payments'
import { readHeldClose } from './settlement-close-memory'
import { listOpenPaymentConfirms } from './payment-confirm-memory'
import { AFFILIATE_TABLE_LAYOUT, AffiliateFrame, useAffiliateShell } from './frame'
import {
  BulkStatementConfirmDialog,
  PayoutStepUpDialog,
  SettlementCloseDialog,
  unsyncedFix,
  unsyncedReason,
  OTHER_CLOSE_STATEMENTS,
  closedSummary,
  amountBreakdown,
  hasCloseTargets,
  type ReadLedger,
  type StatementConfirmSnapshot,
  type StatementIssueTarget,
} from './payment-dialogs'
import { AffiliateToolbar, PerPageSelect, RetryButton, RowMenu, SavedSelect, StateCard, StatusPill, ToolbarNotices } from './parts'
import styles from './affiliates.module.css'
import { emptyValue } from '@/components/shared/empty-value'
import { SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'

/*
 * 成果とアフィリエイト「支払い」タブ。
 * - 締め期間は日本時間の暦月で固定する
 * - 締め済み台帳がある場合は settlementCurrent で続きから再開する
 * - アカウント切替時の遅い応答は世代番号で破棄する
 * - 明細発行・銀行用CSVは冪等キー付きで実行し、CSV書き出しは本人確認後に許可する
 * - 0円除外・持ち越し・取消差し引きの明細を案内帯に表示する
 */

type PayoutResumeBatch = Pick<
  AffiliatePayoutBatch,
  'id' | 'state' | 'lineCount' | 'payeeCount' | 'version' | 'totalAmount' | 'excludedDeletedCount' | 'excludedDeletedAmount' | 'receivedDeletedCount' | 'receivedDeletedAmount' | 'failedDeletedAmount' | 'csvPayeeCount' | 'csvAmount'
>

type PaymentFilter = 'all' | 'bank_missing' | 'bank_ok'

type StatementMemberSource = {
  affiliateId: string
  affiliateName: string
  code?: string
  amount?: number
  bankProfileRegistered?: boolean
  transferRequired?: boolean
  payoutStatus?: 'received' | 'paid' | 'failed'
  statementIssued?: boolean
}

type UnnotifiedStatementRecord = {
  affiliateId: string
  affiliateName: string
  /** 送り直しの返事が無く、状態を読み直すまで送り直せない。 */
  uncertain: boolean
} & StatementNoticeState



const MAX_REMEMBERED_STATEMENT_KEYS = 2000
const statementIdempotencyKeys = new Map<string, string>()

function getOrCreateStatementKey(
  accountId: string,
  settlementId: string,
  expectedVersion: number,
  affiliateId: string,
): string {
  const composite = `${accountId}:${settlementId}:${expectedVersion}:${affiliateId}`
  const existing = statementIdempotencyKeys.get(composite)
  if (existing) return existing
  const created = crypto.randomUUID()
  if (statementIdempotencyKeys.size >= MAX_REMEMBERED_STATEMENT_KEYS) {
    const oldest = statementIdempotencyKeys.keys().next().value
    if (oldest !== undefined) statementIdempotencyKeys.delete(oldest)
  }
  statementIdempotencyKeys.set(composite, created)
  return created
}

function isUncertainStatementFailure(err: unknown): boolean {
  if (isApiErrorInstance(err) && err.code === 'STATEMENT_STORAGE_FAILED') return false
  return isUncertainFailure(err)
}

function matchesPaymentFilter(item: StatementMemberSource, query: string, filter: PaymentFilter): boolean {
  const needle = query.trim().toLocaleLowerCase('ja-JP')
  const searchable = isDeletedAffiliate(item)
    ? `${item.affiliateName} 手で精算 口座情報を消去済み`
    : `${item.affiliateName} ${item.code ?? ''}`
  if (needle && !searchable.toLocaleLowerCase('ja-JP').includes(needle)) return false
  if (filter === 'bank_missing') return lacksBank(item)
  if (filter === 'bank_ok') return Boolean(item.bankProfileRegistered) && !isDeletedAffiliate(item)
  return true
}

const SAVED_VIEWS = [
  { value: '', label: 'よく使う絞り込み' },
  { value: 'all', label: '今回払う人' },
  { value: 'bank_missing', label: '振込先が足りない' },
  { value: 'bank_ok', label: '振込先の登録済み' },
]

export default function PaymentTab() {
  const saveErrors = useSaveFormErrors()
  /* 再送には入力欄が無い。一覧の件数欄などへ理由が付いて帯が消えないよう、欄とつながない口で受ける。 */
  const resendErrors = useSaveFormErrors()
  const { readonly, narrow, accountId, accountName: shellAccountName } = useAffiliateShell()
  const optionalAccount = useOptionalAccount()
  const paymentLockedReason = usePaymentLockedReason()
  const resolvedAccountName = useMemo(() => {
    const direct = shellAccountName?.trim()
    if (direct) return direct
    const matched = accountId
      ? optionalAccount?.accounts.find((item) => item.id === accountId)?.name?.trim()
      : ''
    return matched || accountId || ''
  }, [accountId, optionalAccount?.accounts, shellAccountName])
  /* 店の番号。店を替えて戻った時も、前の番号で待っていた返事を今の画面に入れない。 */
  const accountScope = useRef({ id: accountId, generation: 0 })
  if (accountScope.current.id !== accountId) {
    accountScope.current = { id: accountId, generation: accountScope.current.generation + 1 }
  }
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const period = useMemo(() => currentSettlementPeriod(), [])
  const [items, setItems] = useState<AffiliatePaymentSummary[]>([])
  const [preview, setPreview] = useState<AffiliateAccountSettlementPreview | null>(null)
  const unsynced = preview?.unsyncedRewards?.count ? preview.unsyncedRewards : null
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [query, setQuery] = useListUrlValue('q', '')
  const [filter, setFilter] = useListUrlValue<PaymentFilter>('filter', 'all')
  const [saved, setSaved] = useState('')
  const [pageSize, setPageSize] = useListUrlValue('pageSize', 20)
  const [page, setPage] = useListUrlValue('page', 1)
  const [confirmTarget, setConfirmTarget] = useState<{ id: string; name: string; amount?: number } | null>(null)
  /* 確定した支払いを開いている人。店が替わったら出さない。 */
  const [settledTarget, setSettledTarget] = useState<{ id: string; name: string; accountId: string; settlementKey?: string } | null>(null)
  /* 店を替えたら閉じる。元の店へ戻っても、前に開いていた引き出しは出さない。 */
  useEffect(() => { setSettledTarget(null) }, [accountId])
  const [closeOpen, setCloseOpen] = useState(false)
  /* 前の店で開いた締めの窓を、次の店の額で出さない。 */
  useEffect(() => { setCloseOpen(false) }, [accountId])
  const [closed, setClosed] = useState<AffiliateAccountSettlementResult | null>(null)
  const [resumed, setResumed] = useState<AffiliateSettlementResume | null>(null)
  const [batch, setBatch] = useState<PayoutResumeBatch | null>(null)
  const [preparedBatch, setPreparedBatch] = useState<PayoutResumeBatch | null>(null)
  const [operationError, setOperationError] = useState('')
  /* 振込データの準備が済んだか分からない時の知らせ。失敗とは言わない。 */
  const [payoutUnsure, setPayoutUnsure] = useState(false)
  const [busyAccounts, setBusyAccounts] = useState<Record<string, number>>({})
  const operationBusy = Boolean(accountId && (busyAccounts[accountId] ?? 0) > 0)
  const [payoutKey, setPayoutKey] = useState('')
  const scopedMemoryRef = useRef(new Map<string, ScopedStatementMemory>())
  const [, bumpScopedMemory] = useState(0)
  const [statementConfirm, setStatementConfirm] = useState<StatementConfirmSnapshot | null>(null)
  const [statementDialogError, setStatementDialogError] = useState('')
  const statementConfirmRef = useRef<StatementConfirmSnapshot | null>(null)
  statementConfirmRef.current = statementConfirm
  const issuingScopesRef = useRef(new Set<string>())
  /* 同じ締めの振込データがもうあって、作る・書き出すを断られた時の知らせ。 */
  const [existingPayout, setExistingPayout] = useState<PayoutResumeBatch | null>(null)
  /* アカウント切替で遅れて戻った前アカウントの応答を捨てる。 */
  const loadSeq = useRef(0)
  const [statementClock] = useState(createStatementClock)

  const beginAccountBusy = useCallback((targetAccountId: string) => {
    if (!mountedRef.current) return
    setBusyAccounts((prev) => ({ ...prev, [targetAccountId]: (prev[targetAccountId] ?? 0) + 1 }))
  }, [])

  const endAccountBusy = useCallback((targetAccountId: string) => {
    if (!mountedRef.current) return
    setBusyAccounts((prev) => {
      const nextCount = (prev[targetAccountId] ?? 1) - 1
      if (nextCount <= 0) {
        const rest = { ...prev }
        delete rest[targetAccountId]
        return rest
      }
      return { ...prev, [targetAccountId]: nextCount }
    })
  }, [])

  const ensureScopeMemory = useCallback((scopeKey: string): ScopedStatementMemory => {
    const existing = scopedMemoryRef.current.get(scopeKey)
    if (existing) return existing
    const created = newStatementMemory()
    scopedMemoryRef.current.set(scopeKey, created)
    return created
  }, [])

  const acceptScopeLedger = useCallback(
    (scopeKey: string, ledger: AffiliateSettlementResume, read: LedgerRead) => acceptLedger(ensureScopeMemory(scopeKey), ledger, read),
    [ensureScopeMemory],
  )

  /* 今出している締め。次に読んだ台帳が別の締めなら、黙って替えずに知らせる。 */
  const shownClose = useRef<{ accountId: string; result: AffiliateAccountSettlementResult } | null>(null)
  const showClose = useCallback((targetAccountId: string, result: AffiliateAccountSettlementResult) => {
    shownClose.current = { accountId: targetAccountId, result }
    setClosed(result)
  }, [])
  const showLedger = useCallback((targetAccountId: string, ledger: AffiliateSettlementResume) => {
    setResumed(ledger)
    setPreparedBatch(ledger.batch ?? null)
    showClose(targetAccountId, {
      kind: 'created',
      settlementId: ledger.settlementId,
      totalAmount: ledger.totalAmount,
      conversionCount: ledger.conversionCount,
      version: ledger.version,
      closedAt: ledger.closedAt ?? '',
    })
    bumpScopedMemory((v) => v + 1)
  }, [showClose])
  /** 締めの窓が台帳を確かめる時に使う。確かめた台帳をそのまま出し、期間から取り直さない。 */
  const readCloseLedger = async (target: { periodFrom: string; periodTo: string }): Promise<ReadLedger | null> => {
    const targetAccountId = accountId
    if (!targetAccountId) throw new Error('account not selected')
    const read = statementClock.beginRead()
    const response = await api.affiliates.settlementCurrent(targetAccountId, target)
    if (!response.success) throw new Error(response.error)
    const ledger = response.data
    if (!ledger) return null
    return { ledger, show: () => showLedger(targetAccountId, acceptScopeLedger(`${targetAccountId}:${ledger.settlementId}`, ledger, read)) }
  }

  const load = useCallback(async (options?: { background?: boolean }) => {
    const background = options?.background === true
    const seq = ++loadSeq.current
    const read = statementClock.beginRead()
    if (!accountId) {
      setLoadState('error')
      return
    }
    const targetAccountId = accountId
    if (!background) {
      setLoadState('loading')
      setPreview(null)
      setClosed(null)
      setResumed(null)
      setBatch(null)
      setPreparedBatch(null)
      setExistingPayout(null)
      setPayoutKey('')
      setPayoutUnsure(false)
      setOperationError('')
    }
    try {
      const [settlement, summaries, current] = await Promise.all([
        api.affiliates.settlementPreview(targetAccountId, period),
        api.affiliates.paymentSummaries(targetAccountId),
        readonly ? Promise.resolve({ success: true as const, data: null }) : api.affiliates.settlementCurrent(targetAccountId, period),
      ])
      if (!mountedRef.current || seq !== loadSeq.current) return
      if(!summaries.success || !Array.isArray(summaries.data) || !current.success)throw new Error('payment data unavailable')
      if (!settlement.success || !Array.isArray(settlement.data.affiliates)) throw new Error('payment data malformed')
      setItems(summaries.data)
      setPreview(settlement.data)
      const ledger = current?.success && current.data && typeof current.data === 'object' && 'settlementId' in current.data ? current.data : null
      const found = ledger && acceptScopeLedger(`${targetAccountId}:${ledger.settlementId}`, ledger, read)
      if (found) {
        const shown = shownClose.current?.accountId === targetAccountId ? shownClose.current.result : null
        showLedger(targetAccountId, found)
        if (shown && shown.settlementId !== found.settlementId) {
          setOperationError(`この期間には、別の締めもあります。出していた締め（${closedSummary(shown)}）から、新しい締め（${closedSummary(found)}）に替えました。${OTHER_CLOSE_STATEMENTS}`)
        }
      } else {
        setResumed(null)
        setPreparedBatch(null)
        if (background) setClosed(null)
      }
      setLoadState('ready')
    } catch (saveFailure) {
      if (!mountedRef.current || seq !== loadSeq.current) return
      if (background) return
      const fieldFailure = saveErrors.capture(saveFailure)
      setItems([])
      setPreview(null)
      { if (!fieldFailure)
      setLoadState('error') }
    }
  }, [accountId, period, readonly, saveErrors, acceptScopeLedger, showLedger, statementClock])

  useEffect(() => { void load() }, [load])


  const summaries = useMemo(() => new Map(items.map((item) => [item.affiliateId, item])), [items])
  const rows = useMemo(() => (preview?.affiliates ?? []).map(item=>({...item,payoutStatus:resumed?.affiliates.find(member=>member.affiliateId===item.affiliateId)?.payoutStatus})), [preview,resumed])
  const missingBanks = rows.filter(lacksBank)
  const counts = transferCounts(rows)
  const shown = useMemo(
    () => rows.filter((item) => matchesPaymentFilter(item, query, filter)),
    [filter, query, rows],
  )
  const isFiltered = query.trim().length > 0 || filter !== 'all'

  const activeScopeKey = accountId && closed ? `${accountId}:${closed.settlementId}` : null
  const activeScopeMemory = activeScopeKey ? scopedMemoryRef.current.get(activeScopeKey) : undefined
  const issuedAffiliateIds = activeScopeMemory?.issuedIds
  const failedStatements = activeScopeMemory?.problems ?? []
  const statementNoticeStates = activeScopeMemory?.noticeStates
  const uncertainNoticeIds = activeScopeMemory?.uncertainNoticeIds

  /* 締め済み台帳から再開したときは、明細の対象を台帳の内訳から取る。 */
  const settlementMembers = useMemo<StatementMemberSource[]>(
    () => (resumed ? resumed.affiliates : rows),
    [resumed, rows],
  )
  const effectiveIssuedIds = useMemo(
    () => new Set(issuedAffiliateIds ?? []),
    [issuedAffiliateIds],
  )
  const effectiveIssuedIdsRef = useRef(effectiveIssuedIds)
  effectiveIssuedIdsRef.current = effectiveIssuedIds

  const effectiveIssuedCount = useMemo(
    () => settlementMembers.filter((item) => effectiveIssuedIds.has(item.affiliateId)).length,
    [effectiveIssuedIds, settlementMembers],
  )
  const unnotifiedStatements = useMemo<UnnotifiedStatementRecord[]>(() => {
    const records: UnnotifiedStatementRecord[] = []
    for (const member of settlementMembers) {
      if (!effectiveIssuedIds.has(member.affiliateId)) continue
      const local = statementNoticeStates?.[member.affiliateId]
      const resumedMember = resumed?.affiliates.find((item) => item.affiliateId === member.affiliateId)
      const notice = (resumedMember && noticeFromLedger(resumedMember)) ?? local ?? { status: 'unknown' as const, retryable: false, unrecorded: true }
      if (notice.status === 'sent') continue
      const uncertain = notice.status === 'failed' && Boolean(uncertainNoticeIds?.has(member.affiliateId))
      records.push({
        affiliateId: member.affiliateId,
        affiliateName: member.affiliateName,
        ...notice,
        /* 送り直しは、保存済みの明細のIDが分かっている人だけ。 */
        retryable: notice.retryable && Boolean(notice.statementId) && !notice.preparing && !uncertain,
        uncertain,
      })
    }
    return records
  }, [effectiveIssuedIds, resumed, settlementMembers, statementNoticeStates, uncertainNoticeIds])
  const retryableNoticeTargets = useMemo(
    () => unnotifiedStatements.filter((item) => item.status === 'failed' && item.retryable),
    [unnotifiedStatements],
  )
  const needsNoticeReload = unnotifiedStatements.some((item) => item.uncertain || item.preparing)
  const activePayees = closed ? settlementMembers : rows
  const manualPayees = useMemo(
    () => activePayees.filter(needsManualSettlement),
    [activePayees],
  )
  const manualPayeesAmount = useMemo(
    () => manualPayees.reduce((sum, item) => sum + (item.amount ?? 0), 0),
    [manualPayees],
  )
  const excludedDeletedCount = preparedBatch ? preparedBatch.excludedDeletedCount ?? 0 : manualPayees.length
  const excludedDeletedAmount = preparedBatch ? preparedBatch.excludedDeletedAmount ?? 0 : manualPayeesAmount
  const screenTotalAmount = closed ? closed.totalAmount : (preview?.totalAmount ?? 0)
  const transferTargetAmount = preparedBatch
    ? preparedBatch.totalAmount
    : Math.max(0, screenTotalAmount - excludedDeletedAmount)
  /* 自動で振り込める人が1人もいない（全員0円、または削除済みの紹介者のみ）なら、銀行へ渡す物が無い。 */
  const nothingToTransfer = Boolean(closed) && settlementMembers.length > 0 && !settlementMembers.some(hasAutomaticTransfer)
  const manualOnlyTransfer = nothingToTransfer && settlementMembers.some(item=>needsManualSettlement(item)&&(!item.payoutStatus||item.payoutStatus==='failed'))
  /* 作った振込データに、振り込む人が1人もいない。書き出し済みでも、受け取るファイルは無い。 */
  const noPayoutFile = hasNoPayoutFile(preparedBatch)
  const allStatementsIssued = Boolean(closed)
    && settlementMembers.length > 0
    && effectiveIssuedCount >= settlementMembers.length

  const visibleSettlementMembers = useMemo(
    () => settlementMembers.filter((item) => matchesPaymentFilter(item, query, filter)),
    [filter, query, settlementMembers],
  )

  const statementTargets = useMemo<StatementIssueTarget[]>(
    () =>
      visibleSettlementMembers
        .filter((item) => !effectiveIssuedIds.has(item.affiliateId))
        .map((item) => ({
          affiliateId: item.affiliateId,
          affiliateName: item.affiliateName,
          code: item.code ?? '',
          amount: item.amount ?? 0,
        })),
    [effectiveIssuedIds, visibleSettlementMembers],
  )

  const isStatementConfirmStale = statementConfirm !== null && (
    accountId !== statementConfirm.accountId
    || accountScope.current.generation !== statementConfirm.accountGeneration
    || !closed
    || closed.settlementId !== statementConfirm.settlementId
    || closed.version !== statementConfirm.expectedVersion
  )

  const openStatementConfirm = () => {
    if (!closed || !accountId || operationBusy || allStatementsIssued || statementTargets.length === 0) return
    setStatementDialogError('')
    setStatementConfirm({
      accountId,
      accountName: resolvedAccountName || accountId,
      accountGeneration: accountScope.current.generation,
      settlementId: closed.settlementId,
      expectedVersion: closed.version,
      period: { periodFrom: period.periodFrom, periodTo: period.periodTo },
      filtered: isFiltered,
      targets: statementTargets.map((item) => ({ ...item })),
    })
  }

  const issueConfirmedStatements = async () => {
    const snapshot = statementConfirmRef.current
    if (!snapshot || operationBusy) return
    if (
      accountId !== snapshot.accountId
      || accountScope.current.generation !== snapshot.accountGeneration
      || !closed
      || closed.settlementId !== snapshot.settlementId
      || closed.version !== snapshot.expectedVersion
    ) {
      setStatementDialogError('店または締めの状態が変わりました。窓を閉じて対象を確かめ直してください。')
      return
    }
    const scopeKey = `${snapshot.accountId}:${snapshot.settlementId}`
    if (issuingScopesRef.current.has(scopeKey)) return
    const initialTargets = snapshot.targets.filter((item) => !effectiveIssuedIdsRef.current.has(item.affiliateId))
    if (initialTargets.length === 0) {
      setStatementDialogError('')
      setStatementConfirm(null)
      return
    }
    issuingScopesRef.current.add(scopeKey)
    beginAccountBusy(snapshot.accountId)
    setOperationError('')
    setStatementDialogError('')
    try {
      const latestRead = statementClock.beginRead()
      const latest = await api.affiliates.settlementCurrent(snapshot.accountId, snapshot.period)
      const isSameInitialView = mountedRef.current
        && accountScope.current.generation === snapshot.accountGeneration
        && accountScope.current.id === snapshot.accountId
      if (!isSameInitialView) {
        if (mountedRef.current && accountScope.current.id === snapshot.accountId) {
          setStatementDialogError('店または締めの状態が変わりました。窓を閉じて対象を確かめ直してください。')
        }
        return
      }
      if (!latest.success) throw new Error('締めの状態を確認できませんでした。')
      const latestLedger = latest.data && typeof latest.data === 'object' && 'settlementId' in latest.data
        ? latest.data
        : null
      const latestSettlement = latestLedger
        && acceptScopeLedger(`${snapshot.accountId}:${latestLedger.settlementId}`, latestLedger, latestRead)
      if (!latestSettlement) {
        setStatementDialogError('締めの状態を確認できませんでした。窓を閉じて画面を読み直してください。')
        return
      }
      if (
        latestSettlement.settlementId !== snapshot.settlementId
        || latestSettlement.version !== snapshot.expectedVersion
      ) {
        showLedger(snapshot.accountId, latestSettlement)
        setStatementDialogError('店または締めの状態が変わりました。窓を閉じて対象を確かめ直してください。')
        return
      }

      const mem = ensureScopeMemory(scopeKey)
      const serverIssuedIds = mem.issuedIds
      if (mountedRef.current && accountScope.current.id === snapshot.accountId) {
        setResumed(latestSettlement)
        setPreparedBatch(latestSettlement.batch ?? null)
      }
      bumpScopedMemory((v) => v + 1)
      const targetsToSend = initialTargets.filter((item) => !serverIssuedIds.has(item.affiliateId))
      if (targetsToSend.length === 0) {
        notifyToast(`新しく発行した支払明細はありません（${formatNumber(initialTargets.length)} 人分はすでに発行済みでした）。`)
        setStatementConfirm(null)
        return
      }

      const sentIds = targetsToSend.map((item) => item.affiliateId)
      statementClock.stamp(mem, sentIds)
      const settled = await Promise.allSettled(targetsToSend.map((item) => {
        const key = getOrCreateStatementKey(
          snapshot.accountId,
          snapshot.settlementId,
          snapshot.expectedVersion,
          item.affiliateId,
        )
        return api.affiliates.createStatement(
          {
            lineAccountId: snapshot.accountId,
            settlementId: snapshot.settlementId,
            affiliateId: item.affiliateId,
            expectedVersion: snapshot.expectedVersion,
          },
          key,
        )
      }))

      let createdCount = 0
      let replayedCount = initialTargets.length - targetsToSend.length
      let noticeIssueCount = 0
      let noticeSkippedCount = 0
      const newlyIssued: string[] = []
      const noticeUpdates: Record<string, StatementNoticeState> = {}
      const definiteFailures: Array<{ target: StatementIssueTarget; reason: string }> = []
      let uncertainFailures: Array<{ target: StatementIssueTarget; reason: string }> = []

      settled.forEach((result, index) => {
        const target = targetsToSend[index]
        if (result.status === 'fulfilled' && result.value.success) {
          newlyIssued.push(target.affiliateId)
          const wasCreated = result.value.created === true
            || (result.value.created === undefined && result.value.alreadyIssued !== true && result.value.notificationAttempted === true)
          if (wasCreated) createdCount += 1
          else replayedCount += 1

          const notice = noticeFromResponse(result.value, result.value.data?.id)
          noticeUpdates[target.affiliateId] = notice
          if (notice.status === 'skipped') noticeSkippedCount += 1
          else if (notice.status !== 'sent') noticeIssueCount += 1
        } else {
          const cause = result.status === 'rejected'
            ? result.reason
            : new Error(result.value.success ? '' : result.value.error)
          if (isApiErrorInstance(cause) && cause.code === 'STATEMENT_PREPARING') {
            uncertainFailures.push({ target, reason: describeApiFailure(cause, '支払明細の発行') })
          } else if (result.status === 'rejected' && isUncertainStatementFailure(cause)) {
            uncertainFailures.push({
              target,
              reason: '応答が切れたため、発行できたか確認できませんでした。もう一度押すと状態を確かめて未発行なら発行します。',
            })
          } else {
            definiteFailures.push({
              target,
              reason: describeApiFailure(cause, '支払明細の発行'),
            })
          }
        }
      })

      // 応答切れ・5xx があったときは、その場で締めた場合も含めて締め台帳を読み直し、発行済みなら発行済みへ移す
      let syncedWithReconciled = false
      if (uncertainFailures.length > 0) {
        const read = statementClock.beginRead()
        const reconciled = await api.affiliates.settlementCurrent(snapshot.accountId, snapshot.period).catch(() => null)
        const reconciledLedger = reconciled?.success
          && reconciled.data
          && typeof reconciled.data === 'object'
          && 'settlementId' in reconciled.data
          && reconciled.data.settlementId === snapshot.settlementId
          ? reconciled.data
          : null
        const reconciledSettlement = reconciledLedger && acceptScopeLedger(scopeKey, reconciledLedger, read)

        if (reconciledSettlement) {
          syncedWithReconciled = true
          const confirmedByServer = new Map(
            reconciledSettlement.affiliates
              .filter((item) => item.statementIssued)
              .map((item) => [item.affiliateId, item]),
          )
          const stillUncertain: Array<{ target: StatementIssueTarget; reason: string }> = []
          for (const entry of uncertainFailures) {
            const serverMember = confirmedByServer.get(entry.target.affiliateId)
            if (serverMember) {
              newlyIssued.push(entry.target.affiliateId)
              replayedCount += 1
              const notice = noticeFromLedger(serverMember) ?? { status: 'unknown' as const, retryable: false, unrecorded: true }
              noticeUpdates[entry.target.affiliateId] = notice
              if (notice.status === 'skipped') noticeSkippedCount += 1
              else if (notice.status !== 'sent') noticeIssueCount += 1
            } else {
              stillUncertain.push(entry)
            }
          }
          uncertainFailures = stillUncertain
          if (mountedRef.current && accountScope.current.id === snapshot.accountId) {
            setResumed(reconciledSettlement)
            setPreparedBatch(reconciledSettlement.batch ?? null)
          }
        }
      }

      statementClock.stamp(mem, sentIds)
      if (newlyIssued.length > 0 && !syncedWithReconciled) {
        mem.issuedIds = new Set([...mem.issuedIds, ...newlyIssued])
      }
      if (Object.keys(noticeUpdates).length > 0) {
        mem.noticeStates = { ...mem.noticeStates, ...noticeUpdates }
        if (mountedRef.current && accountScope.current.id === snapshot.accountId) {
          setResumed((prev) =>
            prev && prev.settlementId === snapshot.settlementId
              ? {
                  ...prev,
                  affiliates: prev.affiliates.map((item) => {
                    const updatedNotice = noticeUpdates[item.affiliateId]
                    const issuedNow = mem.issuedIds.has(item.affiliateId)
                    return {
                      ...item,
                      statementIssued: issuedNow,
                      ...(updatedNotice ? noticeToLedger(updatedNotice) : {}),
                    }
                  }),
                }
              : prev,
          )
        }
      }

      const remainingProblems: FailedStatementRecord[] = [
        ...definiteFailures.map((entry) => ({
          affiliateId: entry.target.affiliateId,
          affiliateName: entry.target.affiliateName,
          kind: 'failed' as const,
          reason: entry.reason,
        })),
        ...uncertainFailures.map((entry) => ({
          affiliateId: entry.target.affiliateId,
          affiliateName: entry.target.affiliateName,
          kind: 'uncertain' as const,
          reason: entry.reason,
        })),
      ]
      const issuedSet = new Set(newlyIssued)
      const problemMap = new Map(remainingProblems.map((item) => [item.affiliateId, item]))
      mem.problems = [
        ...mem.problems.filter((item) => !issuedSet.has(item.affiliateId) && !problemMap.has(item.affiliateId)),
        ...problemMap.values(),
      ]
      if (mountedRef.current) {
        bumpScopedMemory((v) => v + 1)
      }

      const isSameActiveView = mountedRef.current
        && accountScope.current.generation === snapshot.accountGeneration
        && accountScope.current.id === snapshot.accountId

      if (!isSameActiveView) {
        const parts: string[] = []
        if (createdCount > 0) parts.push(`${formatNumber(createdCount)} 人分を発行`)
        if (replayedCount > 0) parts.push(`${formatNumber(replayedCount)} 人分は発行済み`)
        if (definiteFailures.length > 0) {
          parts.push(
            `${formatNumber(definiteFailures.length)} 人分は失敗（${definiteFailures.map((e) => e.target.affiliateName).join('・')}）`,
          )
        }
        if (uncertainFailures.length > 0) {
          parts.push(
            `${formatNumber(uncertainFailures.length)} 人分は発行できたか未確認（${uncertainFailures.map((e) => e.target.affiliateName).join('・')}）`,
          )
        }
        if (noticeIssueCount > 0) {
          parts.push(`${formatNumber(noticeIssueCount)} 人分はLINEの知らせを要確認`)
        }
        if (noticeSkippedCount > 0) {
          parts.push(`LINEにつながっていない ${formatNumber(noticeSkippedCount)} 人には知らせていません`)
        }
        if (parts.length > 0) {
          const hasProblem = definiteFailures.length > 0 || uncertainFailures.length > 0
          notifyToast(`${snapshot.accountName}の支払明細：${parts.join('／')}。`, {
            tone: hasProblem ? 'error' : 'success',
            duration: 0,
          })
        }
        return
      }

      if (createdCount > 0) {
        const replaySuffix = replayedCount > 0 ? `（${formatNumber(replayedCount)} 人分は発行済みでした）` : ''
        if (noticeIssueCount > 0 && noticeSkippedCount > 0) {
          notifyToast(
            `${formatNumber(createdCount)} 人分の支払明細を発行しました（${formatNumber(noticeIssueCount)} 人分はLINEの知らせを要確認、LINEにつながっていない ${formatNumber(noticeSkippedCount)} 人には知らせていません）${replaySuffix}。`,
          )
        } else if (noticeIssueCount > 0) {
          notifyToast(`${formatNumber(createdCount)} 人分の支払明細を発行しました（${formatNumber(noticeIssueCount)} 人分はLINEの知らせを要確認です）${replaySuffix}。`)
        } else if (noticeSkippedCount > 0) {
          notifyToast(
            `${formatNumber(createdCount)} 人分の支払明細を発行しました（LINEにつながっていない ${formatNumber(noticeSkippedCount)} 人には知らせていません）${replaySuffix}。`,
          )
        } else {
          notifyToast(`${formatNumber(createdCount)} 人分の支払明細を発行し、LINE通知を依頼しました${replaySuffix}。`)
        }
      } else if (remainingProblems.length === 0 && replayedCount > 0) {
        notifyToast(`新しく発行した支払明細はありません（${formatNumber(replayedCount)} 人分はすでに発行済みでした）。`)
      }

      if (remainingProblems.length === 0) {
        setStatementDialogError('')
        setStatementConfirm(null)
      } else {
        const retryTargets = [
          ...definiteFailures.map((entry) => entry.target),
          ...uncertainFailures.map((entry) => entry.target),
        ]
        setStatementConfirm({
          ...snapshot,
          targets: retryTargets,
        })
        if (definiteFailures.length === 0) {
          setStatementDialogError(`${formatNumber(uncertainFailures.length)} 人分の支払明細を発行できたか確認できませんでした。一覧の上の案内を確かめてください。`)
        } else if (uncertainFailures.length === 0) {
          setStatementDialogError(`${formatNumber(definiteFailures.length)} 人分の支払明細を発行できませんでした。一覧の上の案内で理由を確かめてください。`)
        } else {
          setStatementDialogError(`${formatNumber(definiteFailures.length)} 人分を発行できず、${formatNumber(uncertainFailures.length)} 人分は発行できたか確認できませんでした。一覧の上の案内を確かめてください。`)
        }
      }
      if (newlyIssued.length > 0) void load({ background: true })
    } catch (cause) {
      if (
        mountedRef.current
        && accountScope.current.generation === snapshot.accountGeneration
        && accountScope.current.id === snapshot.accountId
      ) {
        const fieldFailure = saveErrors.capture(cause)
        if (!fieldFailure) {
          setStatementDialogError(describeApiFailure(cause, '支払明細の発行'))
        }
      }
    } finally {
      issuingScopesRef.current.delete(scopeKey)
      endAccountBusy(snapshot.accountId)
    }
  }

  const resendStatementNotifications = async () => {
    if (!closed || !accountId || operationBusy || retryableNoticeTargets.length === 0) return
    const scopeAccountId = accountId
    const scopeAccountName = resolvedAccountName || scopeAccountId
    const scopeGeneration = accountScope.current.generation
    const targetSettlementId = closed.settlementId
    const scopePeriod = { periodFrom: period.periodFrom, periodTo: period.periodTo }
    const scopeKey = `${scopeAccountId}:${targetSettlementId}`
    if (issuingScopesRef.current.has(scopeKey)) return
    const targets = retryableNoticeTargets.map((item) => ({ ...item }))

    issuingScopesRef.current.add(scopeKey)
    beginAccountBusy(scopeAccountId)
    setOperationError('')
    const mem = ensureScopeMemory(scopeKey)
    const sentIds = targets.map((item) => item.affiliateId)
    try {
      statementClock.stamp(mem, sentIds)
      const settled = await Promise.allSettled(
        targets.map((item) =>
          api.affiliates.resendStatementNotice(item.statementId!, {
            lineAccountId: scopeAccountId,
            settlementId: targetSettlementId,
            affiliateId: item.affiliateId,
          }),
        ),
      )

      let resentCount = 0
      let stillFailedCount = 0
      let unknownCount = 0
      let skippedCount = 0
      const updates: Record<string, StatementNoticeState> = {}
      let requestFailures: Array<{ target: UnnotifiedStatementRecord; reason: string; uncertain: boolean }> = []

      settled.forEach((result, index) => {
        const target = targets[index]!
        if (result.status === 'fulfilled' && result.value.success) {
          const notice = noticeFromResponse(result.value, target.statementId)
          updates[target.affiliateId] = notice
          if (notice.status === 'failed') stillFailedCount += 1
          else if (notice.status === 'unknown') unknownCount += 1
          else if (notice.status === 'skipped') skippedCount += 1
          else resentCount += 1
        } else {
          const cause = result.status === 'rejected'
            ? result.reason
            : new Error(result.value.success ? '' : result.value.error)
          const uncertain = result.status === 'rejected' && isUncertainStatementFailure(cause)
          requestFailures.push({
            target,
            uncertain,
            reason: uncertain
              ? '返事が無く、送り直せたか確認できませんでした'
              : describeApiFailure(cause, 'LINEの知らせの再送'),
          })
        }
      })

      if (requestFailures.some((item) => item.uncertain)) {
        const read = statementClock.beginRead()
        const reconciled = await api.affiliates.settlementCurrent(scopeAccountId, scopePeriod).catch(() => null)
        const reconciledLedger = reconciled?.success
          && reconciled.data
          && typeof reconciled.data === 'object'
          && 'settlementId' in reconciled.data
          && reconciled.data.settlementId === targetSettlementId
          ? reconciled.data
          : null
        const reconciledSettlement = reconciledLedger && acceptScopeLedger(scopeKey, reconciledLedger, read)

        if (reconciledSettlement) {
          const byId = new Map(reconciledSettlement.affiliates.map((item) => [item.affiliateId, item]))
          const remaining: typeof requestFailures = []
          for (const failure of requestFailures) {
            const serverMember = byId.get(failure.target.affiliateId)
            if (serverMember?.statementIssued && serverMember.statementNotificationStatus === 'sent') {
              resentCount += 1
              updates[failure.target.affiliateId] = noticeFromLedger(serverMember)!
            } else if (serverMember?.statementIssued && serverMember.statementNotificationStatus === 'unknown') {
              unknownCount += 1
              updates[failure.target.affiliateId] = noticeFromLedger(serverMember)!
            } else if (failure.uncertain && serverMember?.statementNotificationStatus === 'skipped') {
              skippedCount += 1
              updates[failure.target.affiliateId] = noticeFromLedger(serverMember)!
            } else if (failure.uncertain && serverMember?.statementNotificationStatus === 'failed' && !serverMember.statementNotificationRetryable) {
              stillFailedCount += 1
              updates[failure.target.affiliateId] = noticeFromLedger(serverMember)!
            } else {
              remaining.push(failure)
            }
          }
          requestFailures = remaining
          if (mountedRef.current && accountScope.current.id === scopeAccountId) {
            setResumed(reconciledSettlement)
            setPreparedBatch(reconciledSettlement.batch ?? null)
          }
        }
      }

      /* 返事が無い人は失敗に数えない。明細の状態を読み直すまで、送り直しの対象からも外す。 */
      const uncertainTargets = requestFailures.filter((item) => item.uncertain).map((item) => item.target)
      const outcome: StatementResendOutcome = {
        resent: resentCount,
        failed: requestFailures.filter((item) => !item.uncertain).map((item) => ({ name: item.target.affiliateName, reason: item.reason })),
        uncertain: uncertainTargets.map((item) => item.affiliateName),
        undelivered: stillFailedCount,
        unknown: unknownCount,
        skipped: skippedCount,
      }
      statementClock.stamp(mem, sentIds)
      /* 前から確認できない人の印は残し、今回返事が来た人だけを外す。 */
      mem.uncertainNoticeIds = new Set([
        ...[...mem.uncertainNoticeIds].filter((id) => !updates[id]),
        ...uncertainTargets.map((item) => item.affiliateId),
      ])
      if (Object.keys(updates).length > 0) {
        mem.noticeStates = { ...mem.noticeStates, ...updates }
        if (mountedRef.current && accountScope.current.id === scopeAccountId) {
          setResumed((prev) =>
            prev && prev.settlementId === targetSettlementId
              ? {
                  ...prev,
                  affiliates: prev.affiliates.map((item) => {
                    const updatedNotice = updates[item.affiliateId]
                    return updatedNotice ? { ...item, ...noticeToLedger(updatedNotice) } : item
                  }),
                }
              : prev,
          )
        }
      }
      if (mountedRef.current) {
        bumpScopedMemory((v) => v + 1)
      }

      const isSameActiveView = mountedRef.current
        && accountScope.current.generation === scopeGeneration
        && accountScope.current.id === scopeAccountId

      if (!isSameActiveView) {
        const parts = resendAwayParts(outcome)
        if (parts.length > 0) {
          notifyToast(`${scopeAccountName}のLINEの知らせ再送：${parts.join('／')}。`, {
            tone: resendHasProblem(outcome) ? 'error' : 'success',
            duration: 0,
          })
        }
        return
      }

      setOperationError(resendFailureText(outcome))
      const toastText = resendToastText(outcome)
      if (toastText) notifyToast(toastText, resendHasProblem(outcome) ? { tone: 'error' } : undefined)
      /* 断られた時は画面の状態が古いことがあるので読み直す。前から確認できない人が残る間は、その印を消さないよう読まない。 */
      const refusedOnly = requestFailures.length > 0 && mem.uncertainNoticeIds.size === 0
      if (uncertainTargets.length === 0 && (refusedOnly || resentCount > 0 || unknownCount > 0 || skippedCount > 0)) {
        void load({ background: true })
      }
    } catch (cause) {
      if (mountedRef.current && accountScope.current.id === scopeAccountId) {
        const fieldFailure = resendErrors.capture(cause)
        if (!fieldFailure) setOperationError(describeApiFailure(cause, 'LINEの知らせの再送'))
      }
    } finally {
      issuingScopesRef.current.delete(scopeKey)
      endAccountBusy(scopeAccountId)
    }
  }

  /** 送り直せたか確認できない人の、いまの状態を台帳から読み直す。何も送らない。 */
  const reloadStatementNotices = async () => {
    if (!closed || !accountId || operationBusy) return
    const scopeAccountId = accountId
    const scopeGeneration = accountScope.current.generation
    const targetSettlementId = closed.settlementId
    const read = statementClock.beginRead()
    beginAccountBusy(scopeAccountId)
    setOperationError('')
    try {
      const current = await api.affiliates
        .settlementCurrent(scopeAccountId, { periodFrom: period.periodFrom, periodTo: period.periodTo })
        .catch(() => null)
      if (!mountedRef.current || accountScope.current.generation !== scopeGeneration || accountScope.current.id !== scopeAccountId) return
      const latest = current?.success && current.data && typeof current.data === 'object' && 'settlementId' in current.data ? current.data : null
      if (!latest || latest.settlementId !== targetSettlementId) {
        setOperationError('明細の状態を読み直せませんでした。通信を確かめて、もう一度お試しください。')
        return
      }
      setResumed(acceptScopeLedger(`${scopeAccountId}:${targetSettlementId}`, latest, read))
      setPreparedBatch(latest.batch ?? null)
      bumpScopedMemory((v) => v + 1)
      notifyToast('明細の状態を読み直しました。')
    } finally {
      endAccountBusy(scopeAccountId)
    }
  }

  const csvExported = Boolean(preparedBatch && preparedBatch.state !== 'created')
  /* 書き出しは済んだのに、返事が途切れるなどでファイルを受け取っていない。 */
  const csvUnreceived = Boolean(csvExported && preparedBatch && readHeldPayoutExport(preparedBatch.id))
  const preparePayout = async () => {
    if (!closed || !accountId || operationBusy) return
    if (preparedBatch) {
      if (noPayoutFile) return
      setBatch(preparedBatch)
      return
    }
    const targetAccountId = accountId
    const key = payoutKey || crypto.randomUUID()
    setPayoutKey(key)
    beginAccountBusy(targetAccountId)
    const generation = accountScope.current.generation
    const stillHere = () => accountScope.current.generation === generation
    setOperationError('')
    setPayoutUnsure(false)
    setExistingPayout(null)
    try {
      const response = await api.affiliates.createPayoutBatch({ lineAccountId: targetAccountId, settlementId: closed.settlementId, expectedVersion: closed.version, bankFormat: 'zengin_csv' }, key)
      if (!response.success) throw new Error(response.error)
      if (!stillHere()) {
        notifyToast('切り替え前の店の振込データを作りました。その店に戻ると続けられます。', { tone: 'info' })
        return
      }
      setPreparedBatch(response.data)
      if (hasNoPayoutFile(response.data)) setExistingPayout(response.data)
      else setBatch(response.data)
    } catch (cause) {
      if (!stillHere()) return
      const failure = await payoutPreparationFailure(cause, targetAccountId, { ...period, settlementId: closed.settlementId })
      if (!stillHere()) return
      if (failure.kind === 'existing' || failure.kind === 'recovered') {
        setPreparedBatch(failure.batch)
        if (failure.kind === 'recovered' && failure.batch.state === 'created' && !hasNoPayoutFile(failure.batch)) setBatch(failure.batch)
        else setExistingPayout(failure.batch)
      } else if (failure.kind === 'uncertain') setPayoutUnsure(true)
      else if (!saveErrors.capture(cause)) setOperationError(failure.message)
    } finally {
      endAccountBusy(targetAccountId)
    }
  }

  const download = downloadPayout

  const ready = loadState === 'ready'
  const pageCount = pageCountOf(shown.length, pageSize)
  const currentPage = Math.min(page, pageCount)
  const paged = pageOf(shown, currentPage, pageSize)
  const closeInDays = daysUntilClose(preview?.periodTo)
  const unsettledYen = items.reduce((sum, item) => sum + (item.unsettledReward ?? 0), 0)

  const errorWord = '読み込めませんでした'
  const stats = (
    <KpiBand>
      <KpiCard loading={loadState === 'loading'}
        presentation="band"
        title="今回 払う額"
        icon={<Banknote size={16} aria-hidden="true" />}
        value={null}
        valueText={ready && preview ? formatYen(preview.totalAmount) : emptyValue('unknown')}
        unit=""
        detail={ready && preview ? counts ?? `${formatNumber(rows.length)} 人・${formatNumber(preview.conversionCount)} 件` : loadState === 'loading' ? null : errorWord}
      />
      <KpiCard loading={loadState === 'loading'}
        presentation="band"
        title="次の締め"
        icon={<Calendar size={16} aria-hidden="true" />}
        value={null}
        valueText={ready && preview ? formatMonthDay(preview.periodTo) : emptyValue('unknown')}
        unit=""
        detail={ready ? (closeInDays == null ? '締めると金額が固定されます' : closeInDays < 0 ? '締め日を過ぎています' : `あと ${formatNumber(closeInDays)}日`) : loadState === 'loading' ? '締めると金額が固定されます' : errorWord}
      />
      <KpiCard
        presentation="band"
        title="次の支払日"
        icon={<CalendarCheck size={16} aria-hidden="true" />}
        value={null}
        valueText="—"
        unit=""
        detail="支払日はアフィリエイターごとの取り決めです"
        detailLayout="single"
      />
      <KpiCard
        presentation="band"
        title="今年 払った合計"
        icon={<Wallet size={16} aria-hidden="true" />}
        value={null}
        valueText="—"
        unit=""
        detail={ready && items.length > 0 ? `まだ払っていない ${formatYen(unsettledYen)}` : '振込の記録がつながると出ます'}
      />
    </KpiBand>
  )

  const stopping = closed ? null : unsynced
  /* 送り直せる知らせだけを警告の数にする。届いたか分からない知らせは送り直さず、確かめた後も残るので、知らせるだけにする。 */
  const noticesToSend = preview?.approvalNoticesLeft ?? 0
  const noticesUnknown = preview?.approvalNoticesUnknown ?? 0
  const closeBox = preview ? (
    <div className={styles.closeBox}>
        <div className={styles.closeCell}>
          <span className={styles.closeTitle}>今回の締め</span>
          <span className={closed ? styles.closeDone : styles.closeYet}>{closed ? '締めました' : accountId && readHeldClose(accountId, preview)?.unsure ? '締めたか確認中です' : 'まだ締めていません'}</span>
        </div>
        <div className={styles.closeCell}>
          <span className={styles.closeLabel}>期間</span>
          <span className={styles.closeValue}>{periodText(preview)}</span>
        </div>
        <div className={styles.closeCell}>
          <span className={styles.closeLabel}>対象</span>
          <span className={styles.closeValue}>{`${formatNumber(rows.length)} 人・${formatNumber(preview.conversionCount)} 件`}</span>
        </div>
        <div className={styles.closeCell}>
          <span className={styles.closeLabel}>合計</span>
          <span className={styles.closeValue}>{formatYen(preview.totalAmount)}</span>
        </div>
        <p className={styles.closeNote}>締めると金額が固定されます。締めたあとの取消は、次の支払いで差し引きます。</p>
        {readonly ? null : (
          <Button
            type="button"
            variant="primary"
            onClick={() => setCloseOpen(true)}
            disabled={!hasCloseTargets(preview) || Boolean(closed) || (unsynced !== null && !readHeldClose(accountId ?? '', preview)?.unsure)}
            title={closed ? 'この期間は締めました' : unsynced ? '反映が終わっていない成果があります' : !hasCloseTargets(preview) ? '締められる成果がありません' : undefined}
          >
            <Lock size={16} aria-hidden="true" /> 期間を締める…
          </Button>
        )}
    </div>
  ) : null

  const definiteFailedCount = failedStatements.filter((item) => item.kind === 'failed').length
  const uncertainFailedCount = failedStatements.filter((item) => item.kind === 'uncertain').length
  const problemHeading = definiteFailedCount === 0
    ? `${formatNumber(uncertainFailedCount)} 人分の支払明細を発行できたか確認できませんでした。もう一度押すと状態を確かめて未発行なら発行します。`
    : uncertainFailedCount === 0
      ? `${formatNumber(definiteFailedCount)} 人分の支払明細を発行できませんでした。もう一度押すと失敗分を試し直せます。`
      : `${formatNumber(definiteFailedCount)} 人分を発行できず、${formatNumber(uncertainFailedCount)} 人分は発行できたか確認できませんでした。もう一度押すと未発行分を試し直せます。`

  const notices = (
    <>
      <ToolbarNotices error={operationError || undefined} warn={payoutUnsure ? PAYOUT_UNSURE : undefined}>
        {failedStatements.length > 0 ? (
          <div className={styles.fullRow}>
            <Notice
              tone={definiteFailedCount > 0 ? 'danger' : 'warn'}
              heading={problemHeading}
            >
              <ul className={styles.resultList}>
                {failedStatements.map((item) => (
                  <li key={item.affiliateId}>{`${item.affiliateName}：${item.reason}`}</li>
                ))}
              </ul>
            </Notice>
          </div>
        ) : null}
        {unnotifiedStatements.length > 0 ? (
          <div className={styles.fullRow}>
            <Notice
              tone="warn"
              actionLayout="stack-on-narrow"
              heading={unnotifiedHeading(unnotifiedStatements)}
              action={
                !readonly && closed && (needsNoticeReload || retryableNoticeTargets.length > 0) ? (
                  <>
                    {needsNoticeReload ? (
                      <Button type="button" onClick={() => { void reloadStatementNotices() }} disabled={operationBusy}>
                        明細の状態を読み直す
                      </Button>
                    ) : null}
                    {retryableNoticeTargets.length > 0 ? (
                      <Button
                        type="button"
                        onClick={() => { void resendStatementNotifications() }}
                        disabled={operationBusy}
                        busy={operationBusy}
                        busyLabel="送信中…"
                      >
                        LINEの知らせだけ送り直す
                      </Button>
                    ) : null}
                  </>
                ) : undefined
              }
            >
              <ul className={styles.resultList}>
                {unnotifiedStatements.map((item) => (
                  <li key={item.affiliateId}>
                    {unnotifiedLine(item)}
                  </li>
                ))}
              </ul>
            </Notice>
          </div>
        ) : null}
        {readonly || !accountId ? null : listOpenPaymentConfirms(accountId).map((person) => (
          <div key={person.id} className={styles.fullRow}>
            <Notice tone="warn" action={<Button type="button" lockedReason={paymentLockedReason} onClick={() => setConfirmTarget({ id: person.id, name: person.name })}>{person.confirmed ? '今の状態を確かめる' : '確定できたか確かめる'}</Button>}>
              {person.confirmed
                ? `${person.name} への支払いは確定しました。支払明細とLINEの知らせが済んだかは、まだ確かめられていません。`
                : `${person.name} への支払いを確定できたか、まだ確かめられていません。`}
            </Notice>
          </div>
        ))}
        {preview?.carriedOver && preview.carriedOver.count > 0 ? (
          <div className={styles.fullRow}><Notice tone="info">{`前の締めから持ち越した分 ${formatNumber(preview.carriedOver.count)} 件・${formatYen(preview.carriedOver.amount)} を含んでいます。締める期間は ${formatDate(preview.periodFrom)}〜${formatDate(preview.periodTo)} です。`}</Notice></div>
        ) : null}
        {stopping || noticesToSend > 0 || noticesUnknown > 0 ? (
          <div className={styles.fullRow}><Notice tone={stopping || noticesToSend > 0 ? 'warn' : 'info'}>
            <SentenceLines sentences={stopping ? unsyncedReason() : noticesToSend > 0
              ? ['承認の知らせが、LINEで届いていないかもしれません。', '締めは止めません。']
              : ['届いたか分からない承認の知らせがあります。', '締めは止めません。']} />
            {accountId ? <UnsyncedRewards key={accountId} accountId={accountId} readonly={readonly} show={stopping ? 'all' : 'notices'} refreshKey={preview} fallback={readonly || !stopping ? [] : unsyncedFix(stopping)} onChanged={() => { void load({ background: true }) }} /> : null}
          </Notice></div>
        ) : null}
        {(preview?.totalDeduction ?? 0) > 0 || (preview?.carriedDeduction?.amount ?? 0) > 0 ? (
          <div className={styles.fullRow}><Notice tone="info">{`締めたあとに取り消された分 ${formatYen(preview?.totalDeduction ?? 0)} を差し引いています。${(preview?.carriedDeduction?.amount ?? 0) > 0 ? `今回引ききれない ${formatYen(preview?.carriedDeduction?.amount ?? 0)} は次回へ繰り越し、正の振込はその分だけ減ります。` : ''}`}</Notice></div>
        ) : null}
        {(preview?.totalReturned ?? 0) > 0 ? (
          <div className={styles.fullRow}><Notice tone="info">{`前に差し引いたあとで認め直された分 ${formatYen(preview?.totalReturned ?? 0)} を、今回の支払いで返します。`}</Notice></div>
        ) : null}
        {preview?.excludedZeroAmount && preview.excludedZeroAmount.count > 0 ? (
          <div className={styles.fullRow}><Notice tone="warn">{`報酬が0円の成果 ${formatNumber(preview.excludedZeroAmount.count)} 件は、支払えないため今回の締め対象から外れています。対象は「期間を締める」の確かめで見られます。`}</Notice></div>
        ) : null}
        {existingPayout ? (
          <div className={styles.fullRow}>
            <Notice
              tone="warn"
              role="alert"
              message={existingPayoutMessage(existingPayout)}
              action={existingPayout.state === 'created' && !hasNoPayoutFile(existingPayout) && !readonly ? (
                <Button type="button" onClick={() => { setBatch(existingPayout); setExistingPayout(null) }}>すでにある振込データを開く</Button>
              ) : undefined}
            />
          </div>
        ) : null}
        {closed ? (
          <div className={styles.fullRow}>
            <Notice tone="success">
              {resumed
                ? allStatementsIssued
                  ? `${formatDate(closed.closedAt)} に締めた記録を読み出しました。全員分の支払明細を発行済みです。${noPayoutFile ? NO_PAYOUT_FILE : csvExported ? '銀行用CSVは書き出し済みです。' : resumed.batch ? '振込用CSVの準備も作成済みです。' : manualOnlyTransfer ? '削除済みの紹介者のみのため、銀行用CSVはありません（手で精算してください）。' : nothingToTransfer ? '振り込む相手はいません。' : '銀行用CSVの準備を続けられます。'}`
                  : `${formatDate(closed.closedAt)} に締めた記録を読み出しました。${effectiveIssuedCount > 0 ? `明細は ${formatNumber(settlementMembers.length)} 人中 ${formatNumber(effectiveIssuedCount)} 人分が発行済みです。` : ''}${noPayoutFile ? NO_PAYOUT_FILE : csvExported ? '銀行用CSVは書き出し済みです。' : resumed.batch ? '振込用CSVの準備も作成済みです。' : manualOnlyTransfer ? '削除済みの紹介者のみのため、銀行用CSVはありません（手で精算してください）。明細は出せます。' : nothingToTransfer ? '振り込む相手はいません。明細は出せます。' : '明細と銀行用CSVの準備を続けられます。'}`
                : allStatementsIssued
                  ? `${formatDate(closed.closedAt)} に ${formatYen(closed.totalAmount)}・${formatNumber(closed.conversionCount)} 件を締めました。全員分の支払明細を発行済みです。`
                  : effectiveIssuedCount > 0
                    ? `${formatDate(closed.closedAt)} に ${formatYen(closed.totalAmount)}・${formatNumber(closed.conversionCount)} 件を締めました。明細は ${formatNumber(settlementMembers.length)} 人中 ${formatNumber(effectiveIssuedCount)} 人分が発行済みです。`
                    : `${formatDate(closed.closedAt)} に ${formatYen(closed.totalAmount)}・${formatNumber(closed.conversionCount)} 件を締めました。${csvExported ? '明細を準備できます。銀行用CSVは書き出し済みです。' : manualOnlyTransfer ? '削除済みの紹介者のみのため、銀行用CSVはありません（手で精算してください）。明細は出せます。' : nothingToTransfer ? '振り込む相手はいません。明細は出せます。' : '明細と銀行用CSVを準備できます。'}`}
            </Notice>
          </div>
        ) : null}
      </ToolbarNotices>
      <div className={styles.fullRow}>
        <div className={styles.noticeStack}>
          {ready && (preparedBatch?.receivedDeletedAmount ?? 0) > 0 ? <Notice tone="warn" message={`削除済みの紹介者 ${formatNumber(preparedBatch?.receivedDeletedCount ?? 0)} 人（${formatYen(preparedBatch?.receivedDeletedAmount ?? 0)}）は、前に受け取ったCSVに入っています。振り込んだか確かめてください。名前は「…」の「明細を見る」で確かめられます。作り直したCSVには入りません。`} /> : null}
          {ready && (preparedBatch?.failedDeletedAmount ?? 0) > 0 ? <Notice tone="warn" message={`振込ができていません。手で精算してください（${formatYen(preparedBatch?.failedDeletedAmount ?? 0)}）。`} /> : null}
          {ready && excludedDeletedCount > 0 ? (
            <Notice tone="warn" role="note" icon={<TriangleAlert size={16} aria-hidden="true" />}>
              {closed
                ? `削除済みの紹介者 ${formatNumber(excludedDeletedCount)} 件（${formatYen(excludedDeletedAmount)}）は、口座の情報を消したため自動では振り込めません。振込用CSVから外しているので、手で精算してください（画面の合計 ${formatYen(screenTotalAmount)} ＝ 振込データ ${formatYen(transferTargetAmount)} ＋ 外した額 ${formatYen(excludedDeletedAmount)}）。`
                : `削除済みの紹介者が ${formatNumber(excludedDeletedCount)} 人（${formatYen(excludedDeletedAmount)}）います。口座の情報を消したため、自動では振り込めません。振込用CSVには入らないので、手で精算してください（画面の合計 ${formatYen(screenTotalAmount)} ＝ 振込用CSVの見込み ${formatYen(transferTargetAmount)} ＋ 手で精算 ${formatYen(excludedDeletedAmount)}）。`}
            </Notice>
          ) : null}
          {ready && missingBanks.length > 0 ? (
            <Notice tone="info" icon={<TriangleAlert size={16} aria-hidden="true" />}>
              {`振込先が登録されていない人が ${formatNumber(missingBanks.length)} 人います（${missingBanks.slice(0, 3).map((item) => item.affiliateName).join('・')}${missingBanks.length > 3 ? ` ほか${formatNumber(missingBanks.length - 3)} 人` : ''}）。締める前に、本人に登録をお願いしてください。`}
            </Notice>
          ) : null}
          {closeBox}
          {accountId && !readonly ? <UnpaidSettlements key={accountId} accountId={accountId} accountName={resolvedAccountName || accountId} currentSettlementId={closed?.settlementId} currentReady={loadState !== 'loading'} /> : null}
        </div>
      </div>
    </>
  )

  const chips = favoriteFilterChoices<PaymentFilter>({ id: 'status', label: "振込先で絞り込む", defaultValue: "all", value: filter, onChange: (value) => { setSaved(''); setFilter(value); setPage(1) }, onClear: () => { setSaved(''); setFilter('all'); setPage(1) }, options: [
      { value: 'all', label: '今回払う人', count: ready ? rows.length : undefined },
      { value: 'bank_missing', label: '振込先が足りない', count: ready ? missingBanks.length : undefined },
    ] })

  const trailing = (
    <>
      <SavedSelect groups={[chips]} value={saved} options={SAVED_VIEWS.filter(option => option.value === 'bank_ok')} onChange={(value) => { setSaved(value); if (value) { setFilter(value as PaymentFilter); setPage(1) } }} />
      <PerPageSelect value={pageSize} onChange={(value) => { setPageSize(value); setPage(1) }} />
    </>
  )

  const toolbar = (
    <AffiliateToolbar
      narrow={narrow}
      notices={notices}
      search={{ placeholder: '名前・振込先で探す', value: query, updateMode: 'immediate', onChange: (value) => { setQuery(value); setPage(1) } }}
      chips={undefined}
      trailing={trailing}
    />
  )

  const table = (
    <div className={styles.tableWrap}>
      <DataTable columnLayout={AFFILIATE_TABLE_LAYOUT}>
        <thead>
          <TableHeadRow data-table-layout="columns">
            <Th grow>払う相手</Th>
            <Th align="right" className={styles.colPayAmount}>今回 払う額</Th>
            <Th collapseAt="narrow" align="right" className={styles.colPayCount}>中身</Th>
            <Th collapseAt="narrow" className={styles.colPayBank}>振込先</Th>
            <Th className={styles.colPayState}>状態</Th>
            <Th className={styles.colPayOps}>操作</Th>
          </TableHeadRow>
        </thead>
        <tbody>
          {paged.map((item) => {
            const summary = summaries.get(item.affiliateId)
            const gross = item.grossAmount ?? item.amount + (item.deduction ?? 0)
            return (
              <Tr key={item.affiliateId} data-table-layout="columns">
                <Td grow><FolderDotName>
                  <span className={styles.stack}>
                    <RowNameButton title={item.affiliateName} onClick={() => setConfirmTarget({ id: item.affiliateId, name: item.affiliateName, amount: item.amount })}>{item.affiliateName}</RowNameButton>

                  </span>
                </FolderDotName></Td>
                <Td align="right" className={styles.colPayAmount}>
                  <span className={styles.stackEnd}>
                    <span className={styles.cellNum}>{formatYen(item.amount)}</span>
                    <span className={styles.rowWrapEnd}><TruncatedText value={(item.returned ?? 0) > 0
                      ? amountBreakdown({ gross, deduction: item.deduction ?? 0, returned: item.returned ?? 0 }, '取消')
                      : `元の報酬 ${formatYen(gross)} − 取消 ${formatYen(item.deduction ?? 0)}`} /></span>
                  </span>
                </Td>
                <Td collapseAt="narrow" align="right" className={styles.colPayCount}><span className={styles.cellNum}>{`${formatNumber(item.conversionCount)} 件`}</span></Td>
                <Td collapseAt="narrow" className={styles.colPayBank}>
                  {isDeletedAffiliate(item) ? (
                    <span className={styles.stack}>
                      <span className={styles.cellNum}>口座情報を消去済み</span>
                      <span className={styles.rowPlan}>{item.payoutStatus === 'received' ? '前のCSVに含まれています' : item.payoutStatus === 'paid' ? '支払済み' : hasTransfer(item) ? '自動では振り込めません' : '今回は精算なし'}</span>
                    </span>
                  ) : item.bankProfileRegistered ? (
                    <span className={styles.stack}>
                      <span className={styles.cellNum}>登録済み</span>
                      <span className={styles.rowPlan}>口座番号は本人だけに表示</span>
                    </span>
                  ) : (
                    /* 絵 ：赤い「未登録」の下に、だれの手待ちかを添える。 */
                    <span className={styles.stack}>
                      <span className={lacksBank(item) ? `${styles.cellNum} ${styles.cellDanger}` : styles.cellNum}>未登録</span>
                      <span className={styles.rowPlan}>{lacksBank(item) ? '本人の登録待ち' : '今回は登録不要'}</span>
                    </span>
                  )}
                </Td>
                <Td className={styles.colPayState}>
                  <span className={styles.stack}>
                    {isDeletedAffiliate(item)
                      ? hasTransfer(item)
                        ? <StatusPill tone="warn">{item.payoutStatus === 'received' ? '振込を確認' : item.payoutStatus === 'paid' ? '支払済み' : '手で精算'}</StatusPill>
                        : <StatusBadge tone="neutral">振込なし</StatusBadge>
                      : hasTransfer(item)
                        ? <StatusBadge tone={item.bankProfileRegistered ? 'success' : 'warning'}>{item.bankProfileRegistered ? '確定できる' : '振込先待ち'}</StatusBadge>
                        : <StatusBadge tone="neutral">振込なし</StatusBadge>}
                    {hasAutomaticTransfer(item) && item.bankProfileRegistered && summary?.holdDays ? <span className={styles.rowPlan}>{`認めてから ${formatNumber(summary.holdDays)}日保留`}</span> : null}
                  </span>
                </Td>
                <ActionCell className={styles.colPayOps}>
                  {/* 行の右端は「…」メニューに統一し、明細確認はその中から開く。 */}
                  <RowMenu
                    label={`${item.affiliateName}の支払いの操作`}
                    items={[{ id: 'detail', label: '明細を見る', onSelect: () => setConfirmTarget({ id: item.affiliateId, name: item.affiliateName, amount: item.amount }) },
                      /* 確定した支払いはオーナーと管理者だけが読める（サーバーも同じ）。閲覧だけの人にも隠さず、灰色と理由で出す。 */
                      { id: 'settled', label: '確定した支払いを見る', lockedReason: paymentLockedReason ?? undefined, onSelect: () => { if (accountId) setSettledTarget({ id: item.affiliateId, name: item.affiliateName, accountId }) } }]}
                  />
                </ActionCell>
              </Tr>
            )
          })}
        </tbody>
      </DataTable>
    </div>
  )

  const body = loadState === 'loading' ? (
    <ListState kind="loading" title="支払いを読み込んでいます" />
  ) : loadState === 'error' ? (
    <StateCard tone="error" title="支払いの集計を読み込めませんでした" description="数の帯は「—」にしています。道具はそのまま使えます。" action={<RetryButton onRetry={() => { void load() }} />} />
  ) : rows.length === 0 ? (
    <StateCard icon={<Wallet size={16} aria-hidden="true" />} title="今回締められる報酬はありません" description="保留期間を過ぎた承認済みの成果があると出ます" />
  ) : shown.length === 0 ? (
    <StateCard title="条件に合うものはありません" description="検索や絞り込みを外すと、すべて出ます" action={<Button type="button" onClick={() => { setQuery(''); setFilter('all'); setSaved('') }}>条件を外す</Button>} />
  ) : (
    <>
      {table}
      <p className={styles.footNote}>{PAYMENT_SECURITY_NOTICE}</p>
    </>
  )

  const pager = ready ? (
    <PaymentPagination total={shown.length} page={currentPage} pageSize={pageSize} pageCount={pageCount} onPageChange={setPage} />
  ) : undefined

  const statementButtonLabel = !closed
    ? '支払明細をまとめて出す'
    : allStatementsIssued
      ? '支払明細は全員分を発行済み'
      : isFiltered
        ? `支払明細をまとめて出す（条件に合う未発行の ${formatNumber(statementTargets.length)} 人）`
        : effectiveIssuedCount > 0
          ? `支払明細をまとめて出す（残り ${formatNumber(statementTargets.length)} 人）`
          : '支払明細をまとめて出す'

  const statementButtonTitle = !closed
    ? '期間を締めると出せます'
    : allStatementsIssued
      ? '全員分の支払明細を発行済みです'
      : statementTargets.length === 0
        ? isFiltered
          ? visibleSettlementMembers.length === 0
            ? '現在の絞り込み条件に合う対象がいません'
            : '条件に合う対象はすべて支払明細を発行済みです'
          : '支払明細を出せる対象がいません'
        : undefined

  const actions = readonly ? undefined : (
    <span className={styles.headActions}>
      <Button
        type="button"
        onClick={() => { void preparePayout() }}
        disabled={!closed || nothingToTransfer || noPayoutFile || operationBusy}
        title={!closed ? '期間を締めると書き出せます' : noPayoutFile ? NO_PAYOUT_FILE : manualOnlyTransfer ? MANUAL_ONLY_PAYOUT_REASON : nothingToTransfer ? settlementMembers.some(hasTransfer) ? 'CSVに含められる紹介者はいません。前のCSVで振り込んだか確かめてください。' : '全員が0円のため、振り込む相手がいません' : undefined} busy={Boolean(operationBusy)} busyLabel="処理中…"
      >
        <Landmark size={16} aria-hidden="true" /> {noPayoutFile ? '銀行用 CSV…' : csvUnreceived ? '銀行用 CSV を受け取る…' : csvExported ? '銀行用 CSV を取り直す…' : preparedBatch ? '銀行用 CSV の出力を再開…' : '銀行用 CSV…'}
      </Button>
      <Button
        type="button"
        onClick={openStatementConfirm}
        disabled={!closed || operationBusy || allStatementsIssued || statementTargets.length === 0}
        title={statementButtonTitle}
        busy={Boolean(operationBusy)}
        busyLabel="処理中…"
      >
        <FileText size={16} aria-hidden="true" /> {statementButtonLabel}
      </Button>
    </span>
  )

  return (
    <SaveErrorScope errors={saveErrors}><AffiliateFrame
      help={PAYMENT_SECURITY_NOTICE}
      actions={actions}
      stats={stats}
      toolbar={toolbar}
      pagination={pager}
      overlays={<>
        <BulkStatementConfirmDialog
          snapshot={statementConfirm}
          busy={operationBusy}
          stale={isStatementConfirmStale}
          error={statementDialogError}
          onClose={() => { if (!operationBusy || isStatementConfirmStale) { setStatementConfirm(null); setStatementDialogError('') } }}
          onConfirm={() => { void issueConfirmedStatements() }}
        />
        {accountId ? <>
          <SettlementCloseDialog
            preview={closeOpen ? preview : null}
            accountId={accountId}
            onClose={() => setCloseOpen(false)}
            onClosed={(result) => {
              const scopeKey = `${accountId}:${result.settlementId}`
              scopedMemoryRef.current.set(scopeKey, newStatementMemory())
              showClose(accountId, result)
              setPayoutKey(crypto.randomUUID())
              bumpScopedMemory((v) => v + 1)
              notifyToast('締めの記録を追記しました。')
            }}
            readLedger={readCloseLedger}
            onFoundClosed={(reason, ledger) => {
              notifyToast(reason === 'duplicate' ? `${periodText(ledger)} は、前に送った操作で締めてありました（${closedSummary(ledger)}）。`
                : `${reason === 'lost' ? '返事は途切れましたが、この期間は締め済みです' : 'この期間は、もう締められています'}（${closedSummary(ledger)}）。`)
            }}
            onPreview={setPreview}
            onSent={() => bumpScopedMemory((v) => v + 1)}
            onUnsyncedChanged={() => { void load({ background: true }) }}
          />
          <PayoutStepUpDialog batch={batch} accountId={accountId} accountName={resolvedAccountName || accountId} period={{ ...period, settlementId: closed?.settlementId }} onFoundExported={setPreparedBatch} onClose={() => setBatch(null)} onAlreadyExported={(exported) => { setPreparedBatch(exported); setExistingPayout(exported) }} onExported={(url, exported) => { setPreparedBatch(current => exported ?? (current ? {...current,state:'exported'} : current)); download(url) }} />
          <AffiliatePaymentConfirmDialog
            deletedPayoutStatus={settlementMembers.find(item=>item.affiliateId===confirmTarget?.id)?.payoutStatus}
            target={confirmTarget}
            accountId={accountId}
            settlement={preview?.affiliates.find((item) => item.affiliateId === confirmTarget?.id) ?? null}
            periodTo={preview?.periodTo ?? null}
            onClose={() => setConfirmTarget(null)}
            onConfirmed={() => { void load() }}
            onShowSettled={(settlementKey) => { if (confirmTarget) setSettledTarget({ ...confirmTarget, accountId, settlementKey }) }}
          />
          <SettledPaymentsDrawer target={settledTarget?.accountId === accountId ? settledTarget : null} accountId={accountId} readonly={readonly} onClose={() => setSettledTarget(null)} />
        </> : null}
      </>}
    >
      {body}
    </AffiliateFrame></SaveErrorScope>
  )
}
