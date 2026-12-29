'use client'

import type { FavoriteFilterGroup } from '@/components/shared/favorite-filters-menu';

import PermissionGatedButton from '@/components/shared/permission-gated-button'
import { bulkFailureReason } from '@/components/shared/bulk-run-dialog'
import {
  BULK_CHANGED_NOTICE,
  BULK_MISSING_REASON,
  pruneSelection,
  sameIds,
} from '@/components/shared/bulk-scope'


import { useListItemHref } from '@/components/shared/list-navigation'
import { useDetailPanelUrl } from '@/components/shared/detail-panel'
import { useListUrlJsonValue } from '@/components/shared/list-url-state'
import { useListUrlValue } from '@/components/shared/list-url-state'
import { jstDate } from '@/lib/jst-datetime'
import CopyTextButton from '@/components/shared/copy-text-button'
import { useSamePageUrl } from '@/lib/use-same-page-url'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Banknote, CircleHelp, Download, Plus, Trophy, Users } from 'lucide-react';
import { api, type ConversionApprovalItem } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import Button from '@/components/shared/button'
import StatusBadge from '@/components/shared/status-badge'
import EmptyList from '@/components/shared/empty-list'
import BulkBar from '@/components/shared/bulk-bar'
import Checkbox, { UnavailableSelection } from '@/components/shared/checkbox'
import { FolderDotName } from '@/components/shared/folder-dot'

import ManagedFolderPanel, { managedFolderNavRows, useManagedFolders, folderDotFor } from '@/components/shared/managed-folder-panel'
import KpiBand from '@/components/shared/kpi-band'
import KpiCard from '@/components/shared/kpi-card'
import ListState from '@/components/shared/list-state'
import Pagination from '@/components/shared/pagination'
import Select from '@/components/shared/select'
import { RowNameLink, DataTable, TableHeadRow, Td, Th, Tr } from '@/components/shared/table'
import { notifyToast } from '@/components/shared/toast'
import { ListPagePagination } from '@/components/templates'
import { ListToolbarOptional } from '@/components/shared/list-toolbar'
import {
  calculateAffiliateReward,
  currentSettlementPeriod,
  deltaText,
  distributionUrl,
  downloadCsv,
  formatYen,
  listAllConversionApprovals,
  pageCountOf,
  pageOf,
  planText,
  previousSettlementPeriod,
  type AffiliateItem,
  type AffiliateLink,
  type AffiliateListRow,
  type AffiliateReportRow,
} from './display'
import { AffiliateArchiveDialog } from './dialogs'
import { AffiliateResumeDialog, followReferralSend, isUnknownReferralOutcome } from './referral-change'
import { beginReferralRead, getReferralMark, settleReferralMarks, startReferralSend, useReferralMarks } from './referral-marks'
import { CheckListSentence, UnconfirmedBulkActions, UnconfirmedBulkNote, acknowledgeUnconfirmed, rememberUnconfirmed, settleUnconfirmed, useUnconfirmedBulk } from './unconfirmed-bulk'
import {
  AffiliateBulkStopDialog,
  BULK_STOP_REQUEST_TIMEOUT_MS,
  bulkStopFailureReason,
  bulkStopUnavailableReason,
  formatBulkTargetWithCode,
  unconfirmedStopReason,
  formatBulkFailureSummary,
  formatBulkInterruptedToast,
  formatBulkStoppedDetail,
  formatBulkStoppedSummary,
  hasAffiliatePendingConversions,
  isRetryableBulkStopFailure,
  type BulkStopFailure,
  type BulkStopOutcome,
  type BulkStopSession,
  type BulkStopTarget,
} from './bulk-stop'
import AffiliateDrawer from './drawer'
import { useFolderMove } from '@/components/shared/use-folder-move'
import MonthlyFlow from './monthly-flow'
import { AFFILIATE_TABLE_LAYOUT, AffiliateFrame, useAffiliateShell } from './frame'
import {
  AffiliateToolbar,
  PerPageSelect,
  RetryButton,
  RowMenu,
  SavedSelect,
  StateCard,
  ToolbarNotices,
} from './parts'
import styles from './affiliates.module.css'
import { csvFileName } from '@/lib/csv-file-name'
import { emptyValue } from '@/components/shared/empty-value'
import { usePaymentLockedReason } from './settled-payments'
import { SaveErrorField, useSaveFormErrors, SaveErrorScope } from '@/components/shared/save-form-errors'
import { moneyDeferredRunner } from '@/components/shared/bulk-runner'


/*
 * 成果とアフィリエイト「アフィリエイター」タブ。
 * ListPage を使い、一覧・集計・承認待ち・今回の締め見込み・紹介リンクコピー・
 * 紹介停止・一括停止・CSV書き出しを提供する。
 */

type FilterKey = 'active' | 'reward'
type SortKey = 'conversions' | 'reward' | 'name' | 'newest'
type GroupKey = 'all' | 'rate' | 'fixed' | 'none' | 'stopped'
type LoadState = 'loading' | 'ready' | 'error'

/* 通信失敗・時間切れ・手動中断・5xx は成否を断定できないため「止まったか確認できない」に分類する。 */
class BulkStopUncertainError extends Error {
  constructor(reason: 'timeout' | 'manual-stop') {
    super(reason)
    this.name = 'BulkStopUncertainError'
  }
}

function isUnknownBulkStopOutcome(cause: unknown): boolean {
  return cause instanceof BulkStopUncertainError || isUnknownReferralOutcome(cause)
}

/** 「よく使う絞り込み」：絞り込みと並びを1つにまとめた見方。 */
const SAVED_VIEWS: Array<{ value: string; label: string; filters: FilterKey[]; sort: SortKey; group?: GroupKey }> = [
  { value: '', label: 'よく使う絞り込み', filters: [], sort: 'conversions' },
  { value: 'active-results', label: '計測中・成果が多い順', filters: ['active'], sort: 'conversions' },
  { value: 'reward', label: '報酬あり・報酬が多い順', filters: ['reward'], sort: 'reward' },
  { value: 'stopped', label: '停止中のみ', filters: [], sort: 'newest', group: 'stopped' },
  { value: 'name', label: '名前順', filters: [], sort: 'name' },
  { value: 'newest', label: '登録が新しい順', filters: [], sort: 'newest' },
]

/*
 * 報酬の決め方ごとの絞り込み条件（保存しない表示フィルタのため、
 * 左のフォルダ列ではなくツールバーの選択欄に配置する）。
 */
const GROUPS: Array<{ key: GroupKey; label: string; match: (row: AffiliateListRow) => boolean }> = [
  { key: 'all', label: '報酬の決め方：すべて', match: () => true },
  { key: 'rate', label: '売上の割合で払う', match: (row) => row.isActive && (row.rewardMode === 'rate' || (!row.rewardMode && row.commissionRate > 0)) },
  { key: 'fixed', label: '1件ごとに払う', match: (row) => row.isActive && (row.rewardMode === 'fixed' || (!row.rewardMode && row.commissionRate <= 0 && row.rewardAmount > 0)) },
  { key: 'none', label: '報酬なし（計測のみ）', match: (row) => row.isActive && (row.rewardMode === 'none' || (!row.rewardMode && row.commissionRate <= 0 && row.rewardAmount <= 0)) },
  { key: 'stopped', label: '停止中', match: (row) => !row.isActive },
]

export default function AffiliatorsTab() {
  const saveErrors = useSaveFormErrors()
  const samePageUrl = useSamePageUrl()
  const { readonly, rolePending, narrow, accountId, accountName = null, setCount, focusAffiliateId } = useAffiliateShell()
  const settlementPeriod = useMemo(() => currentSettlementPeriod(), [])

  /* ===== 一覧 ===== */
  const { folders, error: folderError, reload: reloadFolders } = useManagedFolders('affiliate', accountId)
  const [folderId, setFolderId] = useListUrlValue('folderId', 'all')
  const folderAccount = useRef(accountId)
  useEffect(() => { if (folderAccount.current !== accountId) { folderAccount.current = accountId; setFolderId('all'); setPage(1) } }, [accountId, setFolderId])
  const [rows, setRows] = useState<AffiliateListRow[]>([])
  const [loadState, setLoadState] = useState<LoadState>('loading')

  /* ===== 数の帯の元 ===== */
  const [pendingItems, setPendingItems] = useState<ConversionApprovalItem[]>([])
  const [approvalState, setApprovalState] = useState<LoadState>('loading')
  const [approvalTruncated, setApprovalTruncated] = useState(false)
  const [paymentTotal, setPaymentTotal] = useState<number | null>(null)
  const [paymentState, setPaymentState] = useState<LoadState>('loading')
  const [monthly, setMonthly] = useState<{ count: number; delta: number | null } | null>(null)
  const [monthlyState, setMonthlyState] = useState<LoadState>('loading')

  /* ===== 見せ方 ===== */
  const [query, setQuery] = useListUrlValue('q', '')
  const [filters, setFilters] = useListUrlJsonValue<FilterKey[]>('filters', [])
  const [group, setGroup] = useState<GroupKey>('all')
  const [sort, setSort] = useListUrlValue<SortKey>('sort', 'conversions')
  const [saved, setSaved] = useState('')
  const [pageSize, setPageSize] = useListUrlValue('pageSize', 20)
  const [page, setPage] = useListUrlValue('page', 1)

  /* ===== 操作 ===== */
  const [archiveTarget, setArchiveTarget] = useState<{ id: string; name: string } | null>(null)
  const [resumeTarget, setResumeTarget] = useState<{ id: string; name: string } | null>(null)
  const [drawerId, setDrawerId] = useDetailPanelUrl('affiliate')
  const itemHref = useListItemHref()
  const [drawerEdit, setDrawerEdit] = useState(false)
  const [drawerPayment, setDrawerPayment] = useState(false)
  const paymentLockedReason = usePaymentLockedReason()
  const [monthlyFlowOpen, setMonthlyFlowOpen] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [bulkSession, setBulkSession] = useState<BulkStopSession | null>(null)
  const [busySessionIds, setBusySessionIds] = useState<Set<number>>(() => new Set())
  const [bulkError, setBulkError] = useState('')
  const [bulkFailures, setBulkFailures] = useState<BulkStopFailure[]>([])
  const [bulkAlreadyStopped, setBulkAlreadyStopped] = useState<BulkStopTarget[]>([])
  const [bulkUnknown, setBulkUnknown] = useState<BulkStopTarget[]>([])
  const [bulkNotSent, setBulkNotSent] = useState<BulkStopTarget[]>([])
  const [bulkRetryableIds, setBulkRetryableIds] = useState<string[]>([])
  const [bulkAckSnapshot, setBulkAckSnapshot] = useState<Set<string>>(() => new Set())
  const [lastBulkOutcome, setLastBulkOutcome] = useState<BulkStopOutcome | null>(null)
  const [dialogCloseGen, setDialogCloseGen] = useState(0)
  const [linkBaseUrl, setLinkBaseUrl] = useState<string | null>(null)

  const accountGenRef = useRef<{ id: string | null; generation: number }>({
    id: accountId,
    generation: 0,
  })
  if (accountGenRef.current.id !== accountId) {
    accountGenRef.current = {
      id: accountId,
      generation: accountGenRef.current.generation + 1,
    }
  }
  const listLoadVersionRef = useRef(0)
  const approvalsLoadVersionRef = useRef(0)
  const nextBulkSessionIdRef = useRef(0)
  const runningSessionIdsRef = useRef(new Set<number>())
  const manualStopCallbacksRef = useRef(new Map<number, () => void>())
  const doneBySessionRef = useRef(new Map<number, Set<string>>())
  const alreadyStoppedBySessionRef = useRef(new Map<number, Set<string>>())
  const dialogCloseGenRef = useRef(0)
  const bulkSessionRef = useRef<BulkStopSession | null>(null)
  bulkSessionRef.current = bulkSession
  const bulkRetryableIdsRef = useRef<string[]>([])
  bulkRetryableIdsRef.current = bulkRetryableIds
  const bulkFailuresRef = useRef<BulkStopFailure[]>([])
  bulkFailuresRef.current = bulkFailures
  const lastBulkOutcomeRef = useRef<BulkStopOutcome | null>(null)
  const updateLastBulkOutcome = useCallback((next: BulkStopOutcome | null) => {
    lastBulkOutcomeRef.current = next
    setLastBulkOutcome(next)
  }, [])

  useEffect(() => {
    setRows([])
    setPendingItems([])
    setApprovalTruncated(false)
    setApprovalState('loading')
    updateLastBulkOutcome(null)
  }, [accountId, updateLastBulkOutcome])
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      manualStopCallbacksRef.current.clear()
    }
  }, [])

  /* 配布URLの土台（短縮ドメイン）。取れなくても /r/ で作れる。 */
  useEffect(() => {
    let cancelled = false
    void api.accountSettings.getLinkBaseUrl().then((res) => {
      if (cancelled || !res.success || !res.data) return
      setLinkBaseUrl(res.data)
    }).catch(() => { /* 取れなくても /r/ で作れる */ })
    return () => { cancelled = true }
  }, [])

  const clearBulkDialog = useCallback(() => {
    if (bulkSessionRef.current !== null) {
      dialogCloseGenRef.current += 1
      setDialogCloseGen(dialogCloseGenRef.current)
    }
    bulkSessionRef.current = null
    setBulkAckSnapshot(new Set())
    setBulkSession(null)
    setBulkError('')
    setBulkFailures([])
    setBulkAlreadyStopped([])
    setBulkUnknown([])
    setBulkNotSent([])
    setBulkRetryableIds([])
  }, [])

  const reconcileBulkOutcome = useCallback(
    (nextRows: AffiliateListRow[], targetAccountId: string | null) => {
      const current = lastBulkOutcomeRef.current
      if (!current || current.accountId !== targetAccountId || current.unknown.length === 0) return
      const stoppedIds = new Set(nextRows.filter((row) => !row.isActive).map((row) => row.id))
      const confirmed = current.unknown.filter((item) => stoppedIds.has(item.id))
      if (confirmed.length === 0) return
      const stillUnknown = current.unknown.filter((item) => !stoppedIds.has(item.id))
      const nextDoneCount = current.doneCount + confirmed.length

      const activeSession = bulkSessionRef.current
      if (activeSession && activeSession.accountId === targetAccountId) {
        const doneSet = doneBySessionRef.current.get(activeSession.sessionId)
        if (doneSet) {
          for (const item of confirmed) doneSet.add(item.id)
          const alreadySet = alreadyStoppedBySessionRef.current.get(activeSession.sessionId) ?? new Set<string>()
          setBulkAckSnapshot(new Set([...doneSet, ...alreadySet]))
        }
      }

      if (stillUnknown.length === 0 && current.failures.length === 0 && current.notSent.length === 0) {
        updateLastBulkOutcome(null)
        setSelected(new Set())
        if (activeSession && activeSession.accountId === targetAccountId) {
          clearBulkDialog()
        }
        notifyToast(`${formatNumber(nextDoneCount)} 人の紹介を止めました。`)
        return
      }

      const nextOutcome: BulkStopOutcome = {
        ...current,
        doneCount: nextDoneCount,
        unknown: stillUnknown,
      }
      updateLastBulkOutcome(nextOutcome)
      if (activeSession && activeSession.accountId === targetAccountId) {
        setBulkUnknown(stillUnknown)
        if (stillUnknown.length > 0 || nextOutcome.notSent.length > 0) {
          setBulkError(formatBulkStoppedSummary(nextOutcome))
        } else if (nextOutcome.failures.length > 0) {
          const retryNote =
            bulkRetryableIdsRef.current.length > 0
              ? 'もう一度押すと未完了の人だけやり直します。'
              : '閉じて一覧の状態を確かめてください。'
          setBulkError(
            `${formatNumber(nextDoneCount)} 人を止めました。${formatNumber(nextOutcome.failures.length)} 人は止められませんでした。${retryNote}`,
          )
        }
      }
    },
    [clearBulkDialog, updateLastBulkOutcome],
  )

  const loadList = useCallback(async (options: { background?: boolean } = {}) => {
    const startAccountId = accountId
    const startAccountGen = accountGenRef.current.generation
    const requestVersion = ++listLoadVersionRef.current
    const isLatest = () =>
      mounted.current &&
      accountGenRef.current.id === startAccountId &&
      accountGenRef.current.generation === startAccountGen &&
      listLoadVersionRef.current === requestVersion

    if (!startAccountId) { setLoadState('ready'); return }
    if (!options.background) setLoadState('loading')
    const readAt = beginReferralRead()
    try {
      const [affiliatesRes, reportRes] = await Promise.all([api.affiliates.list(startAccountId), api.affiliates.allReport()])
      if (!affiliatesRes.success || !reportRes.success) throw new Error('fetch failed')
      const affiliates = affiliatesRes.data as unknown as AffiliateItem[]
      const report = new Map((reportRes.data as unknown as AffiliateReportRow[]).map((r) => [r.affiliateId, r]))
      if (!isLatest()) return
      settleReferralMarks(affiliates, readAt)
      settleUnconfirmed('stop', startAccountId, new Map(affiliates.map((item) => [item.id, item.isActive ? 'active' : 'stopped'])))
      const mappedRows: AffiliateListRow[] = affiliates.map((a) => {
        const rep = report.get(a.id)
        return {
          ...a,
          totalClicks: rep?.totalClicks ?? 0,
          totalConversions: rep?.totalConversions ?? 0,
          totalRevenue: rep?.totalRevenue ?? 0,
          rewardAmount: calculateAffiliateReward({
            commissionRate: a.commissionRate,
            totalRevenue: rep?.totalRevenue ?? 0,
            confirmedFixedReward: rep?.confirmedReward ?? 0,
          }),
          linkCount: rep?.linkCount ?? 0,
          friendAdds: rep?.friendAdds ?? 0,
        }
      })
      setRows(mappedRows)
      setLoadState('ready')
      reconcileBulkOutcome(mappedRows, startAccountId)
    } catch {
      if (!isLatest() || options.background) return
      setRows([])
      setLoadState('error')
    }
  }, [accountId, reconcileBulkOutcome])

  const loadApprovals = useCallback(async (options: { fresh?: boolean } = {}) => {
    const startAccountId = accountId
    const startAccountGen = accountGenRef.current.generation
    const requestVersion = ++approvalsLoadVersionRef.current
    const isLatest = () =>
      mounted.current &&
      accountGenRef.current.id === startAccountId &&
      accountGenRef.current.generation === startAccountGen &&
      approvalsLoadVersionRef.current === requestVersion

    setApprovalState('loading')
    try {
      // 件数取得（affiliates.tsx）と同じ条件のため、同時に実行された場合は1本にまとまる。
      const pending = await listAllConversionApprovals('pending', 0, { accountId: startAccountId, fresh: options.fresh })
      if (!isLatest()) return
      setPendingItems(pending.items)
      setApprovalTruncated(pending.truncated)
      setApprovalState('ready')
    } catch {
      if (isLatest()) setApprovalState('error')
    }
  }, [accountId])

  const loadPayment = useCallback(async () => {
    if (!accountId) {
      setPaymentState('error')
      setPaymentTotal(null)
      return
    }
    setPaymentState('loading')
    try {
      const res = await api.affiliates.settlementPreview(accountId, settlementPeriod)
      if (!mounted.current) return
      if (!res.success || !Array.isArray(res.data.affiliates)) {
        setPaymentState('error')
        setPaymentTotal(null)
        return
      }
      setPaymentTotal(res.data.totalAmount)
      setPaymentState('ready')
    } catch (saveFailure) {
      saveErrors.capture(saveFailure);

      if (mounted.current) {
        setPaymentState('error')
        setPaymentTotal(null)
      }
    }
  }, [accountId, settlementPeriod, saveErrors]);


  const loadMonthly = useCallback(async () => {
    setMonthlyState('loading')
    try {
      const prev = previousSettlementPeriod(settlementPeriod.periodFrom)
      const [res, prevRes] = await Promise.all([
        api.affiliates.allReport({ startDate: settlementPeriod.periodFrom, endDate: settlementPeriod.periodTo }),
        api.affiliates.allReport({ startDate: prev.periodFrom, endDate: prev.periodTo }),
      ])
      if (!res.success) throw new Error('monthly report failed')
      const total = (arr: unknown) => (arr as Array<{ totalConversions: number }>).reduce((sum, row) => sum + row.totalConversions, 0)
      const current = total(res.data)
      if (!mounted.current) return
      setMonthly({ count: current, delta: prevRes.success ? current - total(prevRes.data) : null })
      setMonthlyState('ready')
    } catch {
      if (mounted.current) {
        setMonthly(null)
        setMonthlyState('error')
      }
    }
  }, [settlementPeriod])

  useEffect(() => {
    void loadList()
    void loadApprovals()
    void loadMonthly()
  }, [loadList, loadApprovals, loadMonthly])
  useEffect(() => { void loadPayment() }, [loadPayment])

  /* タブの名の横の件数。 */
  useEffect(() => {
    if (loadState === 'ready') setCount('affiliates', formatNumber(rows.length))
  }, [loadState, rows.length, setCount])
  useEffect(() => {
    if (approvalState === 'ready') setCount('approvals', formatNumber(pendingItems.length))
  }, [approvalState, pendingItems.length, setCount])

  /* ===== 絞り込み ===== */
  const groupRows = useMemo(() => {
    const match = GROUPS.find((g) => g.key === group)?.match ?? (() => true)
    return rows.filter(match).filter(row => folderId === 'all' || (folderId === 'unfiled' ? !row.folderId : row.folderId === folderId))
  }, [group, rows, folderId])
  const shownRows = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase('ja-JP')
    return groupRows
      .filter((row) => {
        if (needle && !`${row.name} ${row.code}`.toLocaleLowerCase('ja-JP').includes(needle)) return false
        if (filters.includes('active') && !row.isActive) return false
        if (filters.includes('reward') && row.rewardAmount <= 0) return false
        return true
      })
      .toSorted((a, b) => {
        if (sort === 'name') return a.name.localeCompare(b.name, 'ja-JP')
        if (sort === 'reward') return b.rewardAmount - a.rewardAmount
        if (sort === 'newest') return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        return b.totalConversions - a.totalConversions || b.rewardAmount - a.rewardAmount
      })
  }, [filters, groupRows, query, sort])

  const pageCount = pageCountOf(shownRows.length, pageSize)
  const currentPage = Math.min(page, pageCount)
  const pagedRows = pageOf(shownRows, currentPage, pageSize)
  const activeCount = rows.filter((row) => row.isActive).length
  const rewardCount = rows.filter((row) => row.rewardAmount > 0).length
  const pendingCount = pendingItems.length
  const ready = loadState === 'ready'

  const resetPage = (change: () => void) => { change(); setPage(1) }
  const resetConditions = () => {
    setQuery('')
    setFilters([])
    setGroup('all')
    setFolderId('all')
    setSaved('')
    setPage(1)
  }
  const toggleFilter = (key: FilterKey, on: boolean) => resetPage(() => {
    setSaved('')
    setFilters((cur) => (on ? [...cur, key] : cur.filter((value) => value !== key)))
  })

  /* ===== 行の操作 ===== */
  const openDrawer = useCallback((id: string, edit: boolean, payment = false) => {
    setDrawerId(id)
    setDrawerEdit(edit)
    setDrawerPayment(payment)
  }, [])

  /* `?affiliate=` で来たとき、その人の引き出しを最初から開く（1回だけ）。 */
  const focusHandled = useRef(false)
  useEffect(() => {
    if (focusHandled.current || !focusAffiliateId || !ready) return
    focusHandled.current = true
    if (rows.some((row) => row.id === focusAffiliateId)) openDrawer(focusAffiliateId, false)
  }, [focusAffiliateId, ready, rows, openDrawer])

  const copyFirstLink = useCallback(async (row: AffiliateListRow) => {
    try {
      const res = await api.affiliates.links(row.id)
      if (!res.success) throw new Error('links failed')
      const links = res.data as unknown as AffiliateLink[]
      const link = links.find((item) => Boolean(item.is_active)) ?? links[0]
      if (!link) {
        throw new Error('この人には紹介リンクがまだありません。')
      }
      const url = distributionUrl(link.ref_code, linkBaseUrl)
      if (!url) throw new Error('URLを読み込めませんでした')
      return url
    } catch {
      throw new Error('紹介リンクを読み込めませんでした。')
    }
  }, [linkBaseUrl, openDrawer])

  /* まとめて「紹介を止める」。行ごとの確かめは「…」の紹介を止めるが担う。 */
  const pendingAffiliateIds = useMemo(
    () => new Set(pendingItems.map((item) => item.affiliateId).filter(Boolean)),
    [pendingItems],
  )
  const markVersion = useReferralMarks()
  const stopUnavailableReason = useCallback(
    (row: AffiliateListRow) => bulkStopUnavailableReason(row, approvalState, approvalTruncated, pendingAffiliateIds, unconfirmedStopReason(getReferralMark(row.id))),
    // 印は部品の外にあるため、番号が進んだ時に選べる人を数え直す。
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [approvalState, approvalTruncated, pendingAffiliateIds, markVersion],
  )
  const stoppablePagedRows = useMemo(
    () => pagedRows.filter((row) => stopUnavailableReason(row) === null),
    [pagedRows, stopUnavailableReason],
  )
  const stoppablePagedIds = useMemo(() => stoppablePagedRows.map((row) => row.id), [stoppablePagedRows])
  const selectedStoppableRows = useMemo(
    () => stoppablePagedRows.filter((row) => selected.has(row.id)),
    [stoppablePagedRows, selected],
  )
  const excludedPendingOnPage = useMemo(
    () => pagedRows.filter((row) => row.isActive && hasAffiliatePendingConversions(row, pendingAffiliateIds)),
    [pagedRows, pendingAffiliateIds],
  )
  const resetKey = [folderId, query, filters.join(','), group, sort, pageSize, currentPage].join('|')
  const bulkScopeKey = `${accountId ?? ''}\u0000${readonly ? 'ro' : 'rw'}\u0000${resetKey}`
  const scopeGenRef = useRef<{ key: string; generation: number }>({
    key: bulkScopeKey,
    generation: 0,
  })
  if (scopeGenRef.current.key !== bulkScopeKey) {
    scopeGenRef.current = {
      key: bulkScopeKey,
      generation: scopeGenRef.current.generation + 1,
    }
  }
  const currentScopeGeneration = scopeGenRef.current.generation + dialogCloseGen
  const dialogBusy = bulkSession !== null && busySessionIds.has(bulkSession.sessionId)

  const liveBulkState = useRef({
    accountId,
    scopeGeneration: scopeGenRef.current.generation + dialogCloseGenRef.current,
    readonly,
    rolePending,
    approvalState,
    approvalTruncated,
    pagedRows,
    stoppablePagedRows,
    pendingAffiliateIds,
    selected,
  })
  liveBulkState.current = {
    accountId,
    scopeGeneration: scopeGenRef.current.generation + dialogCloseGenRef.current,
    readonly,
    rolePending,
    approvalState,
    approvalTruncated,
    pagedRows,
    stoppablePagedRows,
    pendingAffiliateIds,
    selected,
  }

  const previousScopeKey = useRef(bulkScopeKey)
  useEffect(() => {
    if (previousScopeKey.current === bulkScopeKey) return
    previousScopeKey.current = bulkScopeKey
    setSelected(new Set())
    clearBulkDialog()
  }, [bulkScopeKey, clearBulkDialog])

  useEffect(() => {
    if (loadState === 'error' || approvalState === 'error' || approvalTruncated) {
      setSelected((cur) => (cur.size === 0 ? cur : new Set()))
      return
    }
    if (loadState !== 'ready' || approvalState !== 'ready') return
    setSelected((cur) => pruneSelection(cur, stoppablePagedIds))
  }, [loadState, approvalState, approvalTruncated, stoppablePagedIds])

  const setSessionBusy = useCallback((sessionId: number, active: boolean) => {
    setBusySessionIds((cur) => {
      const has = cur.has(sessionId)
      if (active === has) return cur
      const next = new Set(cur)
      if (active) next.add(sessionId)
      else next.delete(sessionId)
      return next
    })
  }, [])

  const archiveWithSessionControl = useCallback(
    (sessionId: number, request: ReturnType<typeof api.affiliates.archive>) =>
      new Promise<Awaited<ReturnType<typeof api.affiliates.archive>>>((resolve, reject) => {
        let settled = false
        const finish = (fn: () => void) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          manualStopCallbacksRef.current.delete(sessionId)
          fn()
        }
        const timer = setTimeout(() => {
          finish(() => reject(new BulkStopUncertainError('timeout')))
        }, BULK_STOP_REQUEST_TIMEOUT_MS)
        manualStopCallbacksRef.current.set(sessionId, () => {
          finish(() => reject(new BulkStopUncertainError('manual-stop')))
        })
        request.then(
          (res) => finish(() => resolve(res)),
          (err) => finish(() => reject(err)),
        )
      }),
    [],
  )

  const stopRemainingForCurrentSession = useCallback(() => {
    const active = bulkSessionRef.current
    if (!active) return
    manualStopCallbacksRef.current.get(active.sessionId)?.()
  }, [])

  const openBulkStopDialog = () => {
    if (readonly || rolePending || selectedStoppableRows.length === 0) return
    const sessionId = ++nextBulkSessionIdRef.current
    const scopeGeneration = scopeGenRef.current.generation + dialogCloseGenRef.current
    doneBySessionRef.current.set(sessionId, new Set())
    alreadyStoppedBySessionRef.current.set(sessionId, new Set())
    setBulkAckSnapshot(new Set())
    setBulkError('')
    setBulkFailures([])
    setBulkAlreadyStopped([])
    setBulkUnknown([])
    setBulkNotSent([])
    setBulkRetryableIds([])
    const nextSession: BulkStopSession = {
      sessionId,
      accountId,
      accountName,
      scopeGeneration,
      targets: selectedStoppableRows.map((row) => ({ id: row.id, name: row.name, code: row.code })),
      excludedPending: excludedPendingOnPage.map((row) => ({ id: row.id, name: row.name, code: row.code })),
      started: false,
    }
    bulkSessionRef.current = nextSession
    setBulkSession(nextSession)
  }

  const runBulkArchive = useCallback(async (): Promise<boolean | undefined> => {
    const session = bulkSession
    if (!session || runningSessionIdsRef.current.has(session.sessionId)) return undefined
    const live = liveBulkState.current
    if (
      live.scopeGeneration !== session.scopeGeneration ||
      live.accountId !== session.accountId ||
      live.readonly ||
      live.rolePending
    ) {
      return undefined
    }
    if (live.approvalState !== 'ready' || live.approvalTruncated) {
      setBulkError('承認待ちの成果を確認できませんでした。閉じて一覧を読み直してください。')
      return undefined
    }

    if (!session.started) {
      const nowTargets = live.stoppablePagedRows
        .filter((row) => live.selected.has(row.id))
        .map((row) => ({ id: row.id, name: row.name, code: row.code }))
      const nowExcluded = live.pagedRows
        .filter((row) => row.isActive && hasAffiliatePendingConversions(row, live.pendingAffiliateIds))
        .map((row) => ({ id: row.id, name: row.name, code: row.code }))
      const pinnedIds = session.targets.map((target) => target.id)
      const nowIds = nowTargets.map((target) => target.id)
      if (!sameIds(pinnedIds, nowIds)) {
        setBulkSession((cur) =>
          cur && cur.sessionId === session.sessionId
            ? { ...cur, targets: nowTargets, excludedPending: nowExcluded }
            : cur,
        )
        setBulkError(BULK_CHANGED_NOTICE)
        return undefined
      }
      setBulkSession((cur) => (cur && cur.sessionId === session.sessionId ? { ...cur, started: true } : cur))
    }

    const sessionId = session.sessionId
    const doneSet = doneBySessionRef.current.get(sessionId) ?? new Set<string>()
    doneBySessionRef.current.set(sessionId, doneSet)
    const alreadySet = alreadyStoppedBySessionRef.current.get(sessionId) ?? new Set<string>()
    alreadyStoppedBySessionRef.current.set(sessionId, alreadySet)

    const retryFilter = session.started && bulkRetryableIds.length > 0 ? new Set(bulkRetryableIds) : null
    const queue = session.targets.filter(
      (target) =>
        !doneSet.has(target.id) &&
        !alreadySet.has(target.id) &&
        (!retryFilter || retryFilter.has(target.id)),
    )
    if (queue.length === 0) return undefined
    const queuedIds = new Set(queue.map((target) => target.id))
    const carriedFailures: Array<BulkStopFailure & { retryable: boolean }> = []
    if (retryFilter) {
      for (const prev of bulkFailuresRef.current) {
        if (queuedIds.has(prev.id) || doneSet.has(prev.id) || alreadySet.has(prev.id)) continue
        const liveRow = live.pagedRows.find((row) => row.id === prev.id)
        if (liveRow && !liveRow.isActive) {
          alreadySet.add(prev.id)
          continue
        }
        carriedFailures.push({ ...prev, retryable: false })
      }
    }

    const startAccountId = session.accountId
    const startAccountName = session.accountName
    const startScopeGeneration = session.scopeGeneration
    const isCurrent = () =>
      mounted.current &&
      liveBulkState.current.scopeGeneration === startScopeGeneration &&
      liveBulkState.current.accountId === startAccountId &&
      !liveBulkState.current.readonly &&
      !liveBulkState.current.rolePending

    runningSessionIdsRef.current.add(sessionId)
    setSessionBusy(sessionId, true)
    setBulkError('')

    const failures: Array<BulkStopFailure & { retryable: boolean }> = []
    const unknownItems: BulkStopTarget[] = []
    const notSentItems: BulkStopTarget[] = []
    let interrupted = false
    let inFlightDone = 0

    try {
      for (let index = 0; index < queue.length; index += 1) {
        const target = queue[index]!
        if (!isCurrent()) {
          notSentItems.push(...queue.slice(index))
          interrupted = true
          break
        }
        const currentState = liveBulkState.current
        if (currentState.approvalState !== 'ready' || currentState.approvalTruncated) {
          notSentItems.push(...queue.slice(index))
          interrupted = true
          break
        }
        const liveRow = currentState.pagedRows.find((row) => row.id === target.id)
        if (!liveRow) {
          failures.push({ id: target.id, name: target.name, reason: BULK_MISSING_REASON, retryable: false })
          continue
        }
        if (!liveRow.isActive) {
          alreadySet.add(target.id)
          setSelected((cur) => {
            if (!cur.has(target.id)) return cur
            const next = new Set(cur)
            next.delete(target.id)
            return next
          })
          continue
        }
        if (hasAffiliatePendingConversions(liveRow, currentState.pendingAffiliateIds)) {
          failures.push({
            id: target.id,
            name: liveRow.name,
            reason: '承認待ちの成果があるため止めていません',
            retryable: false,
          })
          continue
        }

        const unconfirmed = unconfirmedStopReason(getReferralMark(target.id))
        if (unconfirmed) {
          failures.push({ id: target.id, name: liveRow.name, reason: unconfirmed, retryable: false })
          continue
        }

        const sent = startReferralSend(target.id, 'pause', startAccountId)
        const request = api.affiliates.archive(target.id, { mode: 'pause', requireNoPendingConversions: true })
        followReferralSend(sent, request)
        try {
          const res = await archiveWithSessionControl(sessionId, request)
          if (!res.success) {
            const detail = res.error
              ? bulkFailureReason(
                  new Error(res.error),
                  '止められなかった理由が分かりません（一覧を読み直して状態を確かめてください）',
                )
              : '止められなかった理由が分かりません（一覧を読み直して状態を確かめてください）'
            failures.push({
              id: target.id,
              name: liveRow.name,
              reason: detail,
              retryable: true,
            })
            if (!isCurrent()) {
              notSentItems.push(...queue.slice(index + 1))
              interrupted = true
              break
            }
            continue
          }
          if (!isCurrent()) {
            inFlightDone += 1
            notSentItems.push(...queue.slice(index + 1))
            interrupted = true
            break
          }
          doneSet.add(target.id)
          setRows((cur) => cur.map((row) => (row.id === target.id ? { ...row, isActive: false } : row)))
          setSelected((cur) => {
            if (!cur.has(target.id)) return cur
            const next = new Set(cur)
            next.delete(target.id)
            return next
          })
        } catch (cause) {
          if (isUnknownBulkStopOutcome(cause)) {
            if (cause instanceof BulkStopUncertainError) {
              /* 待つのをやめた後に返事が来たら、今の状態を読み直す。 */
              const reread = () => {
                if (mounted.current && liveBulkState.current.accountId === startAccountId) void loadList({ background: true })
              }
              void request.then(reread, reread)
            }
            const unknownItem = { id: target.id, name: liveRow.name, code: liveRow.code }
            unknownItems.push(unknownItem)
            rememberUnconfirmed('stop', startAccountId, [{ id: target.id, label: formatBulkTargetWithCode(unknownItem), before: 'active' }])
            notSentItems.push(...queue.slice(index + 1))
            if (!isCurrent()) interrupted = true
            break
          }
          const retryable = isRetryableBulkStopFailure(cause)
          failures.push({
            id: target.id,
            name: liveRow.name,
            reason: bulkStopFailureReason(cause),
            retryable,
          })
          if (!isCurrent()) {
            notSentItems.push(...queue.slice(index + 1))
            interrupted = true
            break
          }
        }
      }

      if (!mounted.current) return undefined

      const orderById = new Map(session.targets.map((target, idx) => [target.id, idx]))
      const mergedFailures = [...carriedFailures, ...failures].toSorted(
        (a, b) => (orderById.get(a.id) ?? 0) - (orderById.get(b.id) ?? 0),
      )
      const allAlreadyStopped = session.targets.filter((target) => alreadySet.has(target.id))
      const doneTotal = session.targets.filter((target) => doneSet.has(target.id)).length + inFlightDone
      const failureList = mergedFailures.map(({ id, name, reason }) => ({ id, name, reason }))

      if (interrupted) {
        const sameAccountNow = liveBulkState.current.accountId === startAccountId
        notifyToast(
          formatBulkInterruptedToast({
            accountName: startAccountName,
            sameAccount: sameAccountNow,
            doneCount: doneTotal,
            alreadyStoppedCount: allAlreadyStopped.length,
            failures: failureList,
            unknown: unknownItems,
            notSentCount: notSentItems.length,
          }),
          { tone: unknownItems.length > 0 || failureList.length > 0 ? 'error' : 'info' },
        )
        if (sameAccountNow) {
          void loadList({ background: true })
          void loadApprovals({ fresh: true })
        }
        return undefined
      }

      setBulkAckSnapshot(new Set([...doneSet, ...alreadySet]))
      setBulkAlreadyStopped(allAlreadyStopped)

      if (unknownItems.length > 0 || notSentItems.length > 0) {
        const outcome: BulkStopOutcome = {
          accountId: startAccountId,
          doneCount: doneTotal,
          alreadyStopped: allAlreadyStopped,
          failures: failureList,
          unknown: unknownItems,
          notSent: notSentItems,
        }
        setBulkFailures(failureList)
        setBulkUnknown(unknownItems)
        setBulkNotSent(notSentItems)
        setBulkRetryableIds([])
        updateLastBulkOutcome(outcome)
        setSelected(new Set())
        setBulkError(formatBulkStoppedSummary(outcome))
        void loadList({ background: true })
        void loadApprovals({ fresh: true })
        return false
      }

      if (failureList.length > 0) {
        const retryIds = mergedFailures.filter((item) => item.retryable).map((item) => item.id)
        setBulkFailures(failureList)
        setBulkUnknown([])
        setBulkNotSent([])
        setBulkRetryableIds(retryIds)
        updateLastBulkOutcome({
          accountId: startAccountId,
          doneCount: doneTotal,
          alreadyStopped: allAlreadyStopped,
          failures: failureList,
          unknown: [],
          notSent: [],
        })
        setSelected(new Set(retryIds))
        const alreadyNote =
          allAlreadyStopped.length > 0 ? `（ほか ${formatNumber(allAlreadyStopped.length)} 人はすでに止まっていました）` : ''
        const retryNote = retryIds.length > 0 ? 'もう一度押すと未完了の人だけやり直します。' : '閉じて一覧の状態を確かめてください。'
        setBulkError(`${formatNumber(doneTotal)} 人を止めました${alreadyNote}。${formatNumber(failureList.length)} 人は止められませんでした。${retryNote}`)
        return false
      }

      updateLastBulkOutcome(null)
      setSelected(new Set())
      if (allAlreadyStopped.length > 0 && doneTotal > 0) {
        notifyToast(
          `${formatNumber(doneTotal)} 人の紹介を止めました（ほか ${formatNumber(allAlreadyStopped.length)} 人はすでに止まっていました）。`,
        )
      } else if (allAlreadyStopped.length > 0) {
        notifyToast(`選んだ ${formatNumber(allAlreadyStopped.length)} 人はすでに紹介が止まっていました。`)
      } else {
        notifyToast(`${formatNumber(doneTotal)} 人の紹介を止めました。`)
      }
      void loadList()
      void loadApprovals({ fresh: true })
      return true
    } finally {
      runningSessionIdsRef.current.delete(sessionId)
      manualStopCallbacksRef.current.delete(sessionId)
      if (mounted.current) setSessionBusy(sessionId, false)
    }
  }, [
    archiveWithSessionControl,
    bulkRetryableIds,
    bulkSession,
    clearBulkDialog,
    loadApprovals,
    loadList,
    setSessionBusy,
    updateLastBulkOutcome,
  ])

  const exportCsv = () => {
    downloadCsv(csvFileName("アフィリエイター"), [
      ['名前', '紹介コード', '紹介リンク数', '友だち追加', '成果', '承認済み報酬'],
      ...shownRows.map((row) => [row.name, row.code, row.linkCount, row.friendAdds, row.totalConversions, Math.round(row.rewardAmount)]),
    ])
  }

  /* ===== 数の帯（4マス） ===== */
  const errorWord = '読み込めませんでした'
  const stats = (
    <KpiBand>
      <KpiCard loading={loadState === 'loading'}
        presentation="band"
        title="アフィリエイター"
        icon={<Users size={16} aria-hidden="true" />}
        value={ready ? rows.length : null}
        unit="人"
        detail={ready ? `計測中 ${formatNumber(activeCount)}・停止中 ${formatNumber(rows.length - activeCount)}` : loadState === 'loading' ? null : errorWord}
      />
      <KpiCard loading={monthlyState === 'loading'}
        presentation="band"
        title="今月の成果"
        icon={<Trophy size={16} aria-hidden="true" />}
        value={monthlyState === 'ready' && monthly ? monthly.count : null}
        unit="件"
        detail={monthlyState === 'ready' && monthly ? deltaText(monthly.delta) : monthlyState === 'loading' ? null : errorWord}
      />
      <KpiCard loading={paymentState === 'loading'}
        presentation="band"
        title="今月の報酬"
        icon={<Banknote size={16} aria-hidden="true" />}
        value={null}
        valueText={paymentState === 'ready' && paymentTotal != null ? formatYen(paymentTotal) : emptyValue('unknown')}
        unit=""
        detail={paymentState === 'ready' ? `承認待ち ${formatNumber(pendingCount)} 件は入っていない` : paymentState === 'loading' ? null : errorWord}
      />
      <KpiCard loading={approvalState === 'loading'}
        presentation="band"
        title="承認待ち"
        icon={<CircleHelp size={16} aria-hidden="true" />}
        value={approvalState === 'ready' ? pendingCount : null}
        unit="件"
        detail={approvalState === 'ready' ? (approvalTruncated ? '直近の分まで表示' : '認めると報酬に入ります') : approvalState === 'loading' ? '認めると報酬に入ります' : errorWord}
      />
    </KpiBand>
  )

  const createButton = (full: boolean) => (
    <PermissionGatedButton allowed={!readonly} variant="primary" className={full ? 'v8-folder-create w-full' : undefined} href="/affiliates/new" aria-label="アフィリエイターを作る" title="アフィリエイターを作る">
        {!full && <Plus size={16} aria-hidden="true" />} アフィリエイターを作る
      </PermissionGatedButton>
  )

  const groupCount = (key: GroupKey) => rows.filter(GROUPS.find((g) => g.key === key)?.match ?? (() => true)).length
  const chooseFolder = (id: string) => resetPage(() => setFolderId(id))
  const folderPanel = (
    <ManagedFolderPanel kind="affiliate" accountId={accountId} folders={folders}
      onChanged={async () => { await reloadFolders(); await loadList() }} canManage={!readonly} createAction={createButton(true)}
      itemLabel="アフィリエイター" activeId={folderId} onSelect={chooseFolder}
      allCount={ready ? rows.length : null} error={folderError}
      unfiledCount={ready ? rows.filter(row => !row.folderId).length : null}
      countOf={folder => ready ? rows.filter(row => row.folderId === folder.id).length : null}
      onDeleted={id => { if (folderId === id) chooseFolder('all'); void loadList() }} />
  )
  const folderMove = useFolderMove({ accountId, canEdit: !readonly, pending: rolePending, loading: loadState === 'loading', items: pagedRows, folders,
    resetKey,
    move: async (row, targetId) => { const result = await api.affiliates.update(row.id, { folderId: targetId }); if (!result.success) throw new Error(result.error) },
    onChanged: async () => { await loadList(); await reloadFolders() },
  })

  const folderSelect = (
    <div className={styles.narrowFolder}>
      <SaveErrorField names={["group"]}><Select
        aria-label="報酬の決め方"
        value={group}
        options={GROUPS.map((item) => ({ value: item.key, label: item.key === 'all' || !ready ? item.label : `${item.label} ${groupCount(item.key)}` }))}
        onChange={(value) => resetPage(() => setGroup(value as GroupKey))}
      /></SaveErrorField>
    </div>
  )

  const chips: FavoriteFilterGroup = { id: 'status', heading: '状態', items: [
    { id: 'active', label: '計測中', count: ready ? activeCount : undefined, selected: filters.includes('active'), onSelect: () => toggleFilter('active', !filters.includes('active')) },
    { id: 'reward', label: '報酬あり', count: ready ? rewardCount : undefined, selected: filters.includes('reward'), onSelect: () => toggleFilter('reward', !filters.includes('reward')) },
  ] }

  const trailing = (
    <>
      <SavedSelect groups={[chips]}
        value={saved}
        options={SAVED_VIEWS.map((view) => ({ value: view.value, label: view.label }))}
        onChange={(value) => {
          const view = SAVED_VIEWS.find((v) => v.value === value)
          if (!view) return
          resetPage(() => {
            setSaved(value)
            setFilters([...view.filters])
            setSort(view.sort)
            setGroup(view.group ?? 'all')
          })
        }}
      />
      <PerPageSelect value={pageSize} onChange={(value) => resetPage(() => setPageSize(value))} />
    </>
  )

  const closedBulkOutcome = bulkSession ? null : lastBulkOutcome
  const rereadList = () => {
    void loadList()
    void loadApprovals({ fresh: true })
  }
  /* 前の操作で止まったか分からない人。いまの結果の知らせに出ている人は、そちらに任せる。 */
  const heldStops = useUnconfirmedBulk('stop', accountId)
  const earlierStops = bulkSession ? [] : heldStops.filter((item) => !closedBulkOutcome?.unknown.some((entry) => entry.id === item.id))
  const bulkStoppedWarn =
    closedBulkOutcome && (closedBulkOutcome.unknown.length > 0 || closedBulkOutcome.notSent.length > 0)
      ? formatBulkStoppedDetail(closedBulkOutcome)
      : undefined
  const bulkStoppedWarnNode = bulkStoppedWarn ? (
    <>
      {bulkStoppedWarn}
      <CheckListSentence />
      <UnconfirmedBulkActions
        onReload={rereadList}
        onAcknowledge={closedBulkOutcome && closedBulkOutcome.unknown.length > 0 ? () => {
          acknowledgeUnconfirmed('stop', accountId, closedBulkOutcome.unknown.map((item) => item.id))
          updateLastBulkOutcome(null)
        } : undefined}
      />
    </>
  ) : undefined
  const bulkFailureNotice =
    closedBulkOutcome && !bulkStoppedWarn && closedBulkOutcome.failures.length > 0
      ? formatBulkFailureSummary(closedBulkOutcome.failures, closedBulkOutcome.alreadyStopped)
      : undefined
  const hasBulkNotice = Boolean(bulkStoppedWarn || bulkFailureNotice || earlierStops.length > 0)
  const approvalWarning = !readonly && approvalState === 'error' ? (
    <>
      承認待ちの成果を確認できなかったため、まとめて紹介を止める操作を止めています。{' '}
      <Button type="button" variant="text" size="inline" onClick={() => { void loadApprovals({ fresh: true }) }}>
        もう一度読み込む
      </Button>
    </>
  ) : !readonly && approvalState === 'ready' && approvalTruncated ? (
    '承認待ちの成果が多いため一部のみ表示しています。まとめて紹介を止める代わりに、行の「…」から個別に確認して止めてください。'
  ) : undefined
  const earlierStopsNode = earlierStops.length > 0 ? (
    <UnconfirmedBulkNote
      items={earlierStops}
      subject="前の操作で止まったか確認できない紹介者"
      unit="人"
      onReload={rereadList}
      onAcknowledge={() => acknowledgeUnconfirmed('stop', accountId, earlierStops.map((item) => item.id))}
    />
  ) : undefined
  const warnNodes = [bulkStoppedWarnNode, earlierStopsNode, approvalWarning].filter(Boolean)
  const combinedWarn = warnNodes.length > 1 ? <>{warnNodes.map((node, index) => <div key={index}>{node}</div>)}</> : warnNodes[0]
  const notices = (
    <ToolbarNotices
      error={bulkFailureNotice}
      warn={combinedWarn}
      info={!hasBulkNotice && !approvalWarning && approvalState === 'ready' && pendingCount > 0
        ? `承認待ちの成果が ${formatNumber(pendingCount)} 件あります。「成果承認」で認めると、次の締めで報酬に入ります。`
        : undefined}
    />
  )

  const toolbar = (
    <AffiliateToolbar
      narrow={narrow}
      notices={notices}
      search={{ placeholder: '名前・紹介コードで探す', value: query, onChange: (value) => resetPage(() => setQuery(value)) }}
      chips={<><ListToolbarOptional compact label="報酬の決め方">{folderSelect}</ListToolbarOptional></>}
      trailing={trailing}
      narrowLead={<>{createButton(false)}{folderSelect}</>}
    />
  )

  const allChecked = stoppablePagedRows.length > 0 && stoppablePagedRows.every((row) => selected.has(row.id))
  const someChecked = !allChecked && stoppablePagedRows.some((row) => selected.has(row.id))
  const headerUnavailableReason = approvalState === 'loading'
    ? '承認待ちの成果を確認しています'
    : approvalState !== 'ready' || approvalTruncated
      ? '承認待ちの成果を確認できないため、まとめて選べません'
      : 'このページにまとめて止められる紹介者はいません'
  const setChecked = (ids: string[], checked: boolean) => setSelected((cur) => {
    const allowed = new Set(stoppablePagedIds)
    const next = new Set(cur)
    for (const id of ids) {
      if (checked && allowed.has(id)) next.add(id)
      else next.delete(id)
    }
    return next
  })

  const table = (
    <div className={styles.tableWrap}>
      <DataTable columnLayout={AFFILIATE_TABLE_LAYOUT}>
        <thead>
          <TableHeadRow data-table-layout="columns">
            <Th className={styles.colCheck}>
              {readonly ? <UnavailableSelection label="このページの全員を選ぶ" /> : stoppablePagedRows.length === 0 ? (
                <UnavailableSelection label="このページの全員を選ぶ" reason={headerUnavailableReason} />
              ) : (
                <SaveErrorField names={["allChecked","checked","all_checked"]}><Checkbox
                  aria-label="このページの全員を選ぶ"
                  checked={allChecked}
                  indeterminate={someChecked}
                  onCheckedChange={(checked) => setChecked(stoppablePagedIds, checked)}
                /></SaveErrorField>
              )}
            </Th>
            <Th grow>アフィリエイター</Th>
            <Th className={styles.colState}>状態</Th>
            <Th align="right" className={styles.colLinks}>紹介リンク</Th>
            <Th collapseAt="narrow" align="right" className={styles.colFriends}>友だち追加</Th>
            <Th align="right" className={styles.colConv}>成果</Th>
            <Th align="right" className={styles.colReward}>報酬</Th>
            <Th className={styles.colOps}>操作</Th>
          </TableHeadRow>
        </thead>
        <tbody>
          {pagedRows.map((row, saveFieldIndex) => {
            const unavailableReason = stopUnavailableReason(row)
            return (
              <Tr selected={selected.has(row.id) && unavailableReason === null} key={row.id} data-table-layout="columns" data-row-id={row.id} detailKey="affiliate" onOpen={() => { setDrawerId(current => current === row.id ? null : row.id); setDrawerEdit(false); setDrawerPayment(false) }}>
                <Td className={styles.colCheck}>
                  {readonly ? <UnavailableSelection label={`${row.name}を選ぶ`} /> : unavailableReason !== null ? (
                    <UnavailableSelection label={`${row.name}を選ぶ`} reason={unavailableReason} />
                  ) : (
                    <SaveErrorField names={[`pagedRows.${saveFieldIndex}.id`,"id","row.id","checked"]}><Checkbox
                      aria-label={`${row.name}を選ぶ`}
                      checked={selected.has(row.id)}
                      onCheckedChange={(checked) => setChecked([row.id], checked)}
                    /></SaveErrorField>
                  )}
                </Td>
                <Td grow>
                  <span className={narrow ? styles.stack : `${styles.stack} ${styles.dotStack}`}>
                    <FolderDotName folder={folderDotFor(folders, row.folderId)}>
                      {nameButton(row)}
                    </FolderDotName>
                  </span>
                </Td>
                <Td className={styles.colState}><StatusBadge tone={row.isActive ? 'success' : 'neutral'}>{row.isActive ? '計測中' : '停止中'}</StatusBadge></Td>
                <Td align="right" className={styles.colLinks}><span className={styles.cellNum}>{`${formatNumber(row.linkCount)}本`}</span></Td>
                <Td collapseAt="narrow" align="right" className={styles.colFriends}><span className={styles.cellNum}>{`${formatNumber(row.friendAdds)} 人`}</span></Td>
                <Td align="right" className={styles.colConv}><span className={styles.cellNum}>{`${formatNumber(row.totalConversions)} 件`}</span></Td>
                <Td align="right" className={styles.colReward}><span className={styles.cellNum}>{formatYen(row.rewardAmount)}</span></Td>
                <Td className={styles.colOps}>
                  <span className={styles.rowActions}>
                    <Button type="button" onClick={() => openDrawer(row.id, false)}>成果を見る</Button>
                    <RowMenu
                      label={`${row.name}の操作`}
                      items={[
                        { id: 'copy', label: '紹介リンクをコピー', content: <CopyTextButton role="menuitem" label="紹介リンクをコピー" value={row.id} getValue={() => copyFirstLink(row)} aria-label="紹介リンクをコピー" />, onSelect: () => {} },
                        ...(readonly ? [] : [
                          { id: 'move', label: 'フォルダへ移す', onSelect: () => folderMove.open(row) },
                          { id: 'edit', label: '編集', onSelect: () => openDrawer(row.id, true) },
                          { id: 'settled', label: '確定した支払いを見る', lockedReason: paymentLockedReason ?? undefined, onSelect: () => openDrawer(row.id, false, true) },
                          ...(row.isActive ? [{ id: 'archive', label: '紹介を止める', tone: 'danger' as const, dividerBefore: true, onSelect: () => setArchiveTarget({ id: row.id, name: row.name }) }] : [{ id: 'resume', label: '紹介を再開する', onSelect: () => setResumeTarget({ id: row.id, name: row.name }) }]),
                        ]),
                      ]}
                    />
                  </span>
                </Td>
              </Tr>
            )
          })}
        </tbody>
      </DataTable>
    </div>
  )

  const body = loadState === 'loading' ? (
    <ListState kind="loading" title="アフィリエイターを読み込んでいます" />
  ) : loadState === 'error' ? (
    <StateCard
      tone="error"
      title="アフィリエイターを読み込めませんでした"
      description="数の帯は「—」にしています。道具はそのまま使えます。"
      action={<RetryButton onRetry={() => { void loadList() }} />}
    />
  ) : shownRows.length === 0 ? (
    /* 修正案 D-2：空の一覧。 */
    <EmptyList
      icon={<Users aria-hidden="true" />}
      title="まだアフィリエイターがいません"
      description="紹介してくれる人を登録して、その人だけの紹介リンクを作ります。"
      create={{ label: '最初のアフィリエイターを登録する', href: '/affiliates/new' }}
      canCreate={!readonly}
      filtered={rows.length > 0}
      onClearFilters={resetConditions}
    />
  ) : (
    <>
      {table}
      <BulkBar
        runner={moneyDeferredRunner('affiliator-archive')}
        filtered={Boolean(query.trim() || filters.length || group !== 'all' || folderId !== 'all')}
        onClear={() => setSelected(new Set())}
        count={readonly ? 0 : selectedStoppableRows.length}
        unit="人"
        hint="このページで選んだ人の紹介をまとめて止めます（承認待ちの成果がある人は対象外）"
      >
        <Button
          type="button"
          variant="secondary"
          onClick={openBulkStopDialog}
          disabled={rolePending || selectedStoppableRows.length === 0}
        >
          まとめて紹介を止める
        </Button>
      </BulkBar>
    </>
  )

  const pager = ready && shownRows.length > 0 ? (
    <ListPagePagination>
      <Pagination page={currentPage} pageCount={pageCount} onPageChange={setPage} range={{ total: shownRows.length, first: (currentPage - 1) * pageSize + 1, last: Math.min(currentPage * pageSize, shownRows.length), unit: '人' }} />
    </ListPagePagination>
  ) : undefined

  function nameButton(row: { id: string; name: string }) {
    return (
      <RowNameLink onOpen={() => openDrawer(row.id, false)} href={itemHref('affiliate', row.id)} title={row.name}>
        {row.name}
      </RowNameLink>
    )
  }
  const drawerRow = drawerId ? rows.find((row) => row.id === drawerId) ?? null : null

  return (
    <SaveErrorScope errors={saveErrors}><AffiliateFrame
      actions={
        <>
        <Button type="button" onClick={() => setMonthlyFlowOpen(true)}>今月の流れを確認</Button>
        <Button onClick={exportCsv} disabled={shownRows.length === 0}>
          <Download size={16} aria-hidden="true" /> CSVで書き出す
        </Button>
        </>
      }
      stats={stats}
      folderNav={{ rows: managedFolderNavRows('affiliate', folders), activeId: folderId, onSelect: chooseFolder, createAction: createButton(false) }}
      folders={folderPanel}
      toolbar={toolbar}
      pagination={pager}
      overlays={<>
        {folderMove.overlays}
        <MonthlyFlow open={monthlyFlowOpen} accountId={accountId} onClose={() => setMonthlyFlowOpen(false)} />
        <AffiliateResumeDialog
          target={resumeTarget}
          accountId={accountId}
          readonly={readonly}
          onClose={() => setResumeTarget(null)}
          onChanged={() => { void loadList({ background: true }) }}
        />
        <AffiliateArchiveDialog
          target={archiveTarget}
          accountId={accountId}
          onClose={() => setArchiveTarget(null)}
          onChanged={() => { void loadList(); void loadApprovals({ fresh: true }) }}
        />
        <AffiliateBulkStopDialog
          session={bulkSession}
          currentAccountId={accountId}
          currentScopeGeneration={currentScopeGeneration}
          readonly={readonly}
          rolePending={rolePending}
          busy={dialogBusy}
          error={bulkError}
          failures={bulkFailures}
          alreadyStopped={bulkAlreadyStopped}
          unknown={bulkUnknown}
          notSent={bulkNotSent}
          retryableIds={new Set(bulkRetryableIds)}
          retryableCount={bulkRetryableIds.length}
          acknowledgedIds={bulkAckSnapshot}
          onStopRemaining={stopRemainingForCurrentSession}
          onConfirm={runBulkArchive}
          onSuccess={clearBulkDialog}
          onCancel={() => {
            clearBulkDialog()
            void loadList()
            void loadApprovals({ fresh: true })
          }}
        />
        {drawerRow ? (
          <AffiliateDrawer
            affiliate={drawerRow}
            accountId={accountId}
            readonly={readonly}
            startInEdit={drawerEdit}
            startInPayment={drawerPayment}
            linkBaseUrl={linkBaseUrl}
            onClose={() => {
              setDrawerId(null)
            }}
            onChanged={() => { void loadList(); void loadApprovals({ fresh: true }) }}
            onStopRequest={(id, name) => setArchiveTarget({ id, name })}
          />
        ) : null}
      </>}
    >
      {body}
    </AffiliateFrame></SaveErrorScope>
  )
}
