'use client'

import type { FavoriteFilterGroup } from '@/components/shared/favorite-filters-menu';
import { describeApiFailure, isApiErrorInstance, japaneseDetailOf } from '@/components/shared/api-error-message'
import { FolderDotName } from '@/components/shared/folder-dot'
import { useListUrlValue } from '@/components/shared/list-url-state'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, CircleHelp, Download, Hourglass, ListChecks, X } from 'lucide-react'
import { api, type ConversionApprovalItem } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import Button from '@/components/shared/button'
import BulkBar from '@/components/shared/bulk-bar'
import Checkbox from '@/components/shared/checkbox'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import OperationTargetSummary from '@/components/shared/operation-target-summary'
import Dialog from '@/components/shared/dialog'

import KpiBand from '@/components/shared/kpi-band'
import KpiCard from '@/components/shared/kpi-card'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import ListPagination from '@/components/shared/list-pagination'
import { notifyToast } from '@/components/shared/toast'
import TruncatedText from '@/components/shared/truncated-text'
import { RowNameButton, DataTable, TableHeadRow, Td, Th, Tr } from '@/components/shared/table'
import { ListPagePagination } from '@/components/templates'
import {
  approvalReviewReasons,
  downloadCsv,
  formatMonthDayTime,
  formatYen,
  formatYenNullable,
  jstMonthKey,
  listAllConversionApprovals,
  pageCountOf,
  pageOf,
  personName,
  type AffiliateItem,
} from './display'
import { UnconfirmedBulkNote, acknowledgeUnconfirmed, rememberUnconfirmed, settleUnconfirmed, useUnconfirmedBulk, UnconfirmedBulkActions, WholeSentence, type UnconfirmedBulkItem } from './unconfirmed-bulk'
import { FollowupLeftNote, followupLeftOf, forgetFollowupLeft, hasFollowupLeft, noticeVersionOf, rememberFollowupLeft, useFollowupLeft } from './followup-left'
import AttributionSection from './attribution-view'
import { formatBulkMoneyNote } from './bulk-money-note'
import { bulkBreakdown } from './bulk-breakdown'
import BulkOpWizard from './bulk-op'
import { AFFILIATE_TABLE_LAYOUT, AffiliateFrame, useAffiliateShell } from './frame'
import {
  AffiliateToolbar,
  PerPageSelect,
  RetryButton,
  RowMenu,
  SavedSelect,
  StateCard,
  StatusPill,
  ToolbarNotices,
} from './parts'
import styles from './affiliates.module.css'
import { csvFileName } from '@/lib/csv-file-name'
import { emptyValue } from '@/components/shared/empty-value'
import { SaveErrorField } from '@/components/shared/save-form-errors'
import { moneyDeferredRunner } from '@/components/shared/bulk-runner'

/*
 * 成果とアフィリエイト「成果承認」タブ。
 * 承認待ち・承認済み・却下済みの読み込み、個別・一括の承認／却下、
 * 残った処理のやり直し、成果の詳細・成果の付け方表示、CSV書き出しを提供する。
 */

type ApprovalStatus = 'pending' | 'approved' | 'rejected'
type BulkOutcome = 'approved' | 'rejected'
type BulkConfirmMode = 'bulk' | 'single'
type BulkWizardSession = {
  items: ConversionApprovalItem[]
  accountId: string | null
  generation: number
}
type BulkConfirmation = {
  action: BulkOutcome
  mode: BulkConfirmMode
  items: ConversionApprovalItem[]
  initialStatusById: Record<string, ApprovalStatus>
  accountId: string | null
  generation: number
}
type BulkResult = {
  action: BulkOutcome
  accountId: string | null
  generation: number
  labels: Record<string, string>
  succeeded: string[]
  conflicted: Array<{ id: string; currentStatus: string }>
  denied: string[]
  reviewRequired: Array<{ id: string; reasons: string[] }>
  failed: Array<{ id: string; error: string }>
  unknown: string[]
  notSent: string[]
}

const BULK_APPROVAL_BATCH_SIZE = 100
const RESULT_LIST_PREVIEW_LIMIT = 10

/* 通信失敗・時間切れ・5xx は成否を断定できないため「結果を確認できない」に分類する。 */
function isUnknownBulkOutcome(cause: unknown): boolean {
  if (isApiErrorInstance(cause)) {
    return cause.status >= 500 || cause.status === 408 || cause.status <= 0
  }
  if (cause instanceof TypeError) return true
  if (cause instanceof Error) {
    if (cause.name === 'AbortError' || cause.name === 'TimeoutError') return true
    if (/通信できません|時間切れ|タイムアウト|timeout|network|fetch|aborted|ECONN/i.test(cause.message)) return true
    if (/[ぁ-んァ-ヶ一-龠]/u.test(cause.message)) return false
  }
  return true
}

function itemDisplayLabel(item: ConversionApprovalItem): string {
  const rawName = typeof item.friendName === 'string' ? item.friendName.trim() : ''
  const baseName = personName(item.friendName)
  if (item.orderNumber) return `${baseName}（${item.orderNumber}）`
  if (!rawName) return `${baseName}（${item.eventId}）`
  return baseName
}

/* 残った処理のやり直しは承認の状態が変わらないので、残っているかも合わせて見る。 */
const approvalState = (item: ConversionApprovalItem) => `${item.approvalStatus}${hasFollowupLeft(item) ? ':incomplete' : ''}`

export function unconfirmedApproval(item: ConversionApprovalItem): UnconfirmedBulkItem {
  return { id: item.eventId, label: itemDisplayLabel(item), before: approvalState(item), affiliateId: item.affiliateId ?? undefined }
}

function summarizeTargetLabels(ids: readonly string[], labelOf: (id: string) => string, limit = 5): string {
  const shown = ids.slice(0, limit).map(labelOf).join('、')
  return ids.length > limit ? `${shown} ほか${formatNumber(ids.length - limit)}件` : shown
}

const STATUS_WORD: Record<ApprovalStatus, string> = { pending: '承認待ち', approved: '認めた', rejected: '認めなかった' }
const ORDER_STATUS_WORD: Record<string, string> = { current: '有効', refunded: '返金済み', cancelled: '取り消し済み' }
const REWARD_ENTRY_WORD: Record<string, string> = {
  pending: '確定前', approved: '認めた', held: '保留中', payable: '支払える', settled: '締め済み', paid: '支払い済み', reversed: '取り消し',
}

const SAVED_VIEWS = [
  { value: '', label: 'よく使う絞り込み' },
  { value: 'pending', label: '承認待ち（古い順）' },
  { value: 'flagged', label: '確認したほうがよい' },
  { value: 'approved', label: '認めた' },
  { value: 'rejected', label: '認めなかった' },
]

export default function ApprovalsTab() {
  const { readonly, narrow, setCount, focusAffiliateId, accountId } = useAffiliateShell()
  const accountScope = useRef({ id: accountId, generation: 0 })
  if (accountScope.current.id !== accountId) accountScope.current = { id: accountId, generation: accountScope.current.generation + 1 }

  const [status, setStatus] = useState<ApprovalStatus>('pending')
  const [affiliateFilter, setAffiliateFilter] = useListUrlValue<string | null>('affiliateFilter', null)
  const appliedFocus = useRef<string | null>(null)
  useEffect(() => {
    if (!focusAffiliateId || appliedFocus.current === focusAffiliateId) return
    appliedFocus.current = focusAffiliateId
    setAffiliateFilter(focusAffiliateId)
  }, [focusAffiliateId, setAffiliateFilter])
  const [items, setItems] = useState<ConversionApprovalItem[]>([])
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [holdDays, setHoldDays] = useState<number | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [unknownSingleNotice, setUnknownSingleNotice] = useState<{ message: string; ask: string; eventId: string; needsReload: boolean } | null>(null)
  const [actioning, setActioning] = useState<string | null>(null)
  const [query, setQuery] = useListUrlValue('q', '')
  const [flaggedOnly, setFlaggedOnly] = useListUrlValue('flaggedOnly', false)
  const [pageSize, setPageSize] = useListUrlValue('pageSize', 20)
  const [page, setPage] = useListUrlValue('page', 1)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [detailItem, setDetailItem] = useState<ConversionApprovalItem | null>(null)
  const [truncatedStatuses, setTruncatedStatuses] = useState<ApprovalStatus[]>([])
  const [loadingMore, setLoadingMore] = useState(false)
  const loadVersion = useRef(0)
  const [bulkConfirm, setBulkConfirm] = useState<BulkConfirmation | null>(null)
  const activeBulkConfirm = useRef<BulkConfirmation | null>(null)
  const [bulkResult, setBulkResult] = useState<BulkResult | null>(null)
  const [bulkWizard, setBulkWizard] = useState<BulkWizardSession | null>(null)

  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  /* 承認・却下の直後は fresh を指定し、操作より先に走っていた読み込み結果を使い回さない。 */
  const loadItems = useCallback(async (options: { fresh?: boolean; preserveSelection?: boolean; background?: boolean; keepUnknownNotice?: boolean } = {}): Promise<boolean> => {
    if (accountScope.current.id !== accountId) return false
    const scope = accountScope.current
    const version = ++loadVersion.current
    const current = () => mounted.current && accountScope.current === scope && loadVersion.current === version
    setLoadingMore(false)
    if (!options.background) setLoadState('loading')
    try {
      const statuses = ['pending', 'approved', 'rejected'] as const
      const results = await Promise.all(statuses.map((value) => listAllConversionApprovals(value, 0, { accountId, fresh: options.fresh })))
      if (!current()) return false
      const loaded = results.flatMap((result) => result.items)
      setItems(loaded)
      settleUnconfirmed('approval', accountId, new Map(loaded.map((item) => [item.eventId, approvalState(item)])))
      setTruncatedStatuses(statuses.filter((_, index) => results[index].truncated))
      if (!options.preserveSelection) setSelected(new Set())
      if (!options.keepUnknownNotice) setUnknownSingleNotice(null)
      setLoadState('ready')
      return true
    } catch {
      if (current() && !options.background) setLoadState('error')
      return false
    }
  }, [accountId])

  /* 保留期間（KPI）：登録されたアフィリエイターの保留日数のうち、いちばん長いもの。 */
  const loadHoldDays = useCallback(async () => {
    if (accountScope.current.id !== accountId) return
    const scope = accountScope.current
    setHoldDays(null)
    try {
      const res = await api.affiliates.list(accountId ?? undefined)
      if (!mounted.current || accountScope.current !== scope || !res.success) return
      const days = (res.data as unknown as AffiliateItem[]).map((a) => a.holdDays).filter((d): d is number => typeof d === 'number')
      setHoldDays(days.length > 0 ? Math.max(...days) : null)
    } catch { /* 取れないときは「—」 */ }
  }, [accountId])

  useEffect(() => {
    void loadItems()
    void loadHoldDays()
  }, [loadItems, loadHoldDays])

  const loadMoreItems = useCallback(async () => {
    if (loadingMore || truncatedStatuses.length === 0 || accountScope.current.id !== accountId) return
    const scope = accountScope.current
    const version = loadVersion.current
    const current = () => mounted.current && accountScope.current === scope && loadVersion.current === version
    setLoadingMore(true)
    try {
      const results = await Promise.all(truncatedStatuses.map(async (value) => {
        const already = items.filter((item) => item.approvalStatus === value).length
        const result = await listAllConversionApprovals(value, already, { accountId })
        return { status: value, ...result }
      }))
      if (!current()) return
      setItems((current) => {
        const incoming = results.flatMap((result) => result.items)
        const incomingById = new Map(incoming.map((item) => [item.eventId, item]))
        const merged = current.map((item) => incomingById.get(item.eventId) ?? item)
        const seen = new Set(current.map((item) => item.eventId))
        return [...merged, ...incoming.filter((item) => !seen.has(item.eventId))]
      })
      setTruncatedStatuses(results.filter((result) => result.truncated).map((result) => result.status))
    } catch {
      if (current()) setActionError('続きを読み込めませんでした。もう一度お試しください。')
    } finally {
      if (current()) setLoadingMore(false)
    }
  }, [accountId, items, loadingMore, truncatedStatuses])

  const actioningLock = useRef(false)
  const decideOne = useCallback(async (eventId: string, expectedStatus: ApprovalStatus, action: BulkOutcome) => {
    if (actioningLock.current || actioning) return
    const startGeneration = accountScope.current.generation
    actioningLock.current = true
    setActioning(eventId)
    setActionError(null)
    setUnknownSingleNotice(null)
    const target = items.find((item) => item.eventId === eventId)
    try {
      const res = action === 'approved'
        ? await api.conversionApprovals.approve(eventId, expectedStatus)
        : await api.conversionApprovals.reject(eventId, expectedStatus)
      if (!mounted.current || accountScope.current.generation !== startGeneration) return
      if (res.success) {
        forgetFollowupLeft(accountId, [eventId])
        if (res.data?.notice) notifyToast(res.data.notice, { tone: 'error' })
        await loadItems({ fresh: true })
      } else if (res.code === 'approval_conflict') {
        setActionError('ほかの人が先に判断しました。一覧を読み直しました。')
        await loadItems({ fresh: true })
      } else {
        setActionError(res.error ?? `${action === 'approved' ? '承認' : '却下'}できませんでした。通信を確かめて、もう一度お試しください。`)
      }
    } catch (e) {
      const left = followupLeftOf(e)
      if (left) {
        rememberFollowupLeft(accountId, [{
          id: eventId, action, message: left, noticeVersion: noticeVersionOf(e),
          label: target ? itemDisplayLabel(target) : eventId, affiliateId: target?.affiliateId ?? undefined,
        }])
        if (mounted.current && accountScope.current.generation === startGeneration) await loadItems({ fresh: true })
        return
      }
      if (isUnknownBulkOutcome(e) && target) rememberUnconfirmed('approval', accountId, [unconfirmedApproval(target)])
      if (mounted.current && accountScope.current.generation === startGeneration) {
        if (isUnknownBulkOutcome(e)) {
          const reloaded = await loadItems({ fresh: true, background: true, keepUnknownNotice: true })
          if (!mounted.current || accountScope.current.generation !== startGeneration) return
          const which = target ? `${itemDisplayLabel(target)} の成果は、` : ''
          if (reloaded) {
            setUnknownSingleNotice({
              message: `${which}結果を確認できません。一覧を読み直しましたので、`,
              ask: '今の状態を確かめてください。',
              eventId,
              needsReload: false,
            })
          } else {
            setUnknownSingleNotice({
              message: `${which}結果を確認できません。一覧も読み直せませんでした。通信を確かめて、`,
              ask: '読み直してから今の状態を確かめてください。',
              eventId,
              needsReload: true,
            })
          }
        } else {
          // 直す入力は無いので、断られた理由と手で払う額をそのまま出す。
          setActionError(isApiErrorInstance(e) && e.code === 'approval_return_limit'
            ? japaneseDetailOf(e) || '認め直せませんでした。この成果は、自動で返せる回数の上限に達しています。対象の金額を確かめる必要があるため、手で振り込まずに、運営にお問い合わせください。'
            : describeApiFailure(e, '承認・却下'))
        }
      }
    } finally {
      if (accountScope.current.generation === startGeneration) {
        actioningLock.current = false
        setActioning(null)
      }
    }
  }, [accountId, actioning, items, loadItems])

  const resultLabelOf = useCallback((eventId: string, labels?: Record<string, string>) => {
    if (labels && labels[eventId]) return labels[eventId]
    const item = items.find((entry) => entry.eventId === eventId)
    return item ? itemDisplayLabel(item) : eventId
  }, [items])

  const bulkAcknowledged = useRef<{ confirmation: BulkConfirmation | null; ids: Set<string> }>({ confirmation: null, ids: new Set() })
  const [bulkAckIds, setBulkAckIds] = useState<Set<string>>(() => new Set())
  const [bulkReviewRequired, setBulkReviewRequired] = useState(false)
  useEffect(() => { if (bulkConfirm) setActionError(null); setBulkReviewRequired(false) }, [bulkConfirm])

  /* 店舗が切り替わったら、まとめて操作の窓・確認窓・結果・選択・エラーをすべて初期化する。 */
  const previousAccountId = useRef(accountId)
  useEffect(() => {
    if (previousAccountId.current === accountId) return
    previousAccountId.current = accountId
    setBulkWizard(null)
    activeBulkConfirm.current = null
    setBulkConfirm(null)
    setBulkResult(null)
    setActionError(null)
    setUnknownSingleNotice(null)
    setBulkReviewRequired(false)
    setSelected(new Set())
    setDetailItem(null)
    bulkAcknowledged.current = { confirmation: null, ids: new Set() }
    setBulkAckIds(new Set())
    actioningLock.current = false
    setActioning(null)
  }, [accountId])

  const runBulkDecide = useCallback(async (confirmation: BulkConfirmation, targets: ConversionApprovalItem[]) => {
    if (
      activeBulkConfirm.current !== confirmation ||
      confirmation.generation !== accountScope.current.generation ||
      confirmation.accountId !== accountId
    ) {
      return false
    }
    const { action, mode } = confirmation
    const startGeneration = confirmation.generation
    const startAccountId = confirmation.accountId
    const safeTargets = targets.filter((item) => {
      if (startAccountId && item.lineAccountId !== startAccountId) return false
      if (mode === 'bulk') {
        if (item.approvalStatus !== 'pending') return false
        if (approvalReviewReasons(item).length > 0) return false
      } else {
        const expected = confirmation.initialStatusById[item.eventId]
        if (expected && item.approvalStatus !== expected) return false
      }
      return true
    })
    if (safeTargets.length === 0) return false

    if (bulkAcknowledged.current.confirmation !== confirmation) {
      bulkAcknowledged.current = { confirmation, ids: new Set() }
    }
    const acknowledged = bulkAcknowledged.current.ids
    const pending = safeTargets.filter((item) => !acknowledged.has(item.eventId))
    if (pending.length === 0) return false

    setActioning(action === 'approved' ? 'bulk' : 'bulk-reject')
    setActionError(null)
    const labels: Record<string, string> = {}
    for (const item of targets) labels[item.eventId] = itemDisplayLabel(item)
    const chunks: ConversionApprovalItem[][] = []
    for (let offset = 0; offset < pending.length; offset += BULK_APPROVAL_BATCH_SIZE) {
      chunks.push(pending.slice(offset, offset + BULK_APPROVAL_BATCH_SIZE))
    }
    const conflicted: Array<{ id: string; currentStatus: string }> = []
    const denied: string[] = []
    const reviewRequired: Array<{ id: string; reasons: string[] }> = []
    const failed: Array<{ id: string; error: string }> = []
    const unknown: string[] = []
    const notSent: string[] = []
    const isSwitched = () =>
      activeBulkConfirm.current !== confirmation ||
      accountScope.current.generation !== startGeneration ||
      accountScope.current.id !== startAccountId
    const definiteFailedCount = () =>
      conflicted.length + denied.length + reviewRequired.length + failed.length
    const stoppedCounts = () => bulkBreakdown([
      ['結果を確認できない', unknown.length],
      ['失敗', definiteFailedCount()],
      ['していない', notSent.length],
      ['済み', acknowledged.size],
    ], '件')
    const notifySwitchedAccount = () => {
      const done = acknowledged.size
      const definiteFailed = definiteFailedCount()
      const sameAccountNow = accountScope.current.id === startAccountId
      if (sameAccountNow) {
        void loadItems({ fresh: true })
      }
      if (definiteFailed === 0 && unknown.length === 0 && notSent.length === 0) {
        notifyToast(
          sameAccountNow
            ? `途中で店舗が切り替わりましたが、${formatNumber(done)} 件の成果を${action === 'approved' ? '認めました' : '却下しました'}。一覧を読み直します。`
            : `切り替え前のアカウントで ${formatNumber(done)} 件の成果を${action === 'approved' ? '認めました' : '却下しました'}。`,
          { tone: 'info' },
        )
        return
      }
      const tail = sameAccountNow
        ? '一覧を読み直します。'
        : '元のアカウントに戻って一覧を読み直し、今の状態を確かめてください。'
      notifyToast(
        `切り替え前のアカウントでのまとめて処理は、途中で止まりました（${stoppedCounts()}）。${tail}`,
        { tone: 'error' },
      )
    }
    const notifyUnmountedStop = () => {
      const done = acknowledged.size
      const definiteFailed = definiteFailedCount()
      if (definiteFailed === 0 && unknown.length === 0 && notSent.length === 0) return
      notifyToast(
        `画面を離れたためまとめて処理を途中で止めました（${stoppedCounts()}）。元の画面に戻って一覧を読み直し、今の状態を確かめてください。`,
        { tone: 'error' },
      )
    }

    try {
      for (let index = 0; index < chunks.length; index += 1) {
        if (!mounted.current) {
          for (const rest of chunks.slice(index)) {
            for (const item of rest) notSent.push(item.eventId)
          }
          notifyUnmountedStop()
          return undefined
        }
        if (isSwitched()) {
          for (const rest of chunks.slice(index)) {
            for (const item of rest) notSent.push(item.eventId)
          }
          notifySwitchedAccount()
          return undefined
        }
        const chunk = chunks[index]!
        const payload = chunk.map((item) => ({
          id: item.eventId,
          status: action,
          expectedStatus: confirmation.initialStatusById[item.eventId] ?? item.approvalStatus,
        }))
        try {
          const res = startAccountId
            ? await api.conversionApprovals.bulkDecide(payload, { lineAccountId: startAccountId })
            : await api.conversionApprovals.bulkDecide(payload)
          if (res.success && res.data) {
            res.data.succeeded.forEach((id) => acknowledged.add(id))
            const noticeUnknown = res.data.noticeUnknown?.length ?? 0
            if (noticeUnknown > 0) notifyToast(`${noticeUnknown} 件は、LINEの知らせが届いたか分かりません。支払いの画面で、対象の紹介者を確かめてください。`, { tone: 'error' })
            conflicted.push(...res.data.conflicted)
            denied.push(...res.data.denied)
            reviewRequired.push(...(res.data.reviewRequired ?? []))
            /* 判断が保存済みの成果は済みに数え、残った処理は別の知らせでやり直す。 */
            const left = res.data.failed.filter((entry) => entry.decision === 'saved')
            left.forEach((entry) => acknowledged.add(entry.id))
            rememberFollowupLeft(startAccountId, left.map((entry) => ({
              id: entry.id, action, message: entry.error, label: labels[entry.id] ?? entry.id, noticeVersion: entry.left === 'notice' ? entry.approvedAt : undefined,
              affiliateId: chunk.find((item) => item.eventId === entry.id)?.affiliateId ?? undefined,
            })))
            const unread = new Set(res.data.failed.filter((entry) => entry.decision === 'unknown').map((entry) => entry.id))
            unknown.push(...unread)
            rememberUnconfirmed('approval', startAccountId, chunk.filter((item) => unread.has(item.eventId)).map(unconfirmedApproval))
            failed.push(...res.data.failed.filter((entry) => !entry.decision))
            if (!mounted.current) {
              for (const rest of chunks.slice(index + 1)) {
                for (const item of rest) notSent.push(item.eventId)
              }
              notifyUnmountedStop()
              return undefined
            }
            if (isSwitched()) {
              for (const rest of chunks.slice(index + 1)) {
                for (const item of rest) notSent.push(item.eventId)
              }
              notifySwitchedAccount()
              return undefined
            }
          } else {
            const reason = !res.success && res.error ? res.error : 'まとめて処理が拒否されました'
            for (const item of chunk) failed.push({ id: item.eventId, error: reason })
            for (const rest of chunks.slice(index + 1)) {
              for (const item of rest) notSent.push(item.eventId)
            }
            if (!mounted.current) {
              notifyUnmountedStop()
              return undefined
            }
            if (isSwitched()) {
              notifySwitchedAccount()
              return undefined
            }
            break
          }
        } catch (cause) {
          if (isUnknownBulkOutcome(cause)) {
            for (const item of chunk) unknown.push(item.eventId)
            rememberUnconfirmed('approval', startAccountId, chunk.map(unconfirmedApproval))
          } else {
            const reason = describeApiFailure(cause, action === 'approved' ? '承認' : '却下')
            for (const item of chunk) failed.push({ id: item.eventId, error: reason })
          }
          for (const rest of chunks.slice(index + 1)) {
            for (const item of rest) notSent.push(item.eventId)
          }
          if (!mounted.current) {
            notifyUnmountedStop()
            return undefined
          }
          if (isSwitched()) {
            notifySwitchedAccount()
            return undefined
          }
          break
        }
      }

      setBulkAckIds(new Set(acknowledged))

      const excludedIds = new Set([...acknowledged, ...reviewRequired.map((entry) => entry.id), ...unknown])
      setSelected((current) => new Set([...current].filter((id) => !excludedIds.has(id))))
      setBulkResult({
        action,
        accountId: startAccountId,
        generation: startGeneration,
        labels,
        succeeded: [...acknowledged],
        conflicted,
        denied,
        reviewRequired,
        failed,
        unknown,
        notSent,
      })

      const definiteFailed = definiteFailedCount()
      const totalLeftovers = definiteFailed + unknown.length + notSent.length
      if (totalLeftovers > 0) {
        const labelOf = (id: string) => resultLabelOf(id, labels)
        if (unknown.length > 0 || notSent.length > 0) {
          setBulkReviewRequired(true)
          const finished = bulkBreakdown([['失敗', definiteFailed], ['済み', acknowledged.size]], '件')
          setActionError([
            notSent.length > 0 ? '途中で処理を止めました。' : '',
            unknown.length > 0 ? `結果を確認できない ${formatNumber(unknown.length)} 件：${summarizeTargetLabels(unknown, labelOf)}。` : '',
            notSent.length > 0 ? `していない ${formatNumber(notSent.length)} 件：${summarizeTargetLabels(notSent, labelOf)}。` : '',
            finished ? `${finished}。` : '',
            '閉じて一覧を読み直し、今の状態を確かめてください。',
          ].join(''))
          return false
        }
        const stopRetry =
          conflicted.length > 0 ||
          denied.length > 0 ||
          (reviewRequired.length > 0 && failed.length === 0)
        setBulkReviewRequired(stopRetry)
        if (reviewRequired.length > 0 && conflicted.length === 0 && denied.length === 0 && failed.length === 0) {
          const detail = reviewRequired
            .map((entry) => `${labelOf(entry.id)}（${entry.reasons.join('・')}）`)
            .join('、')
          setActionError(`${acknowledged.size} 件を保存しました。${reviewRequired.length} 件は確認が必要な成果のため対象から外しました：${detail}。閉じて行ごとに詳細を確認してください。`)
        } else if (reviewRequired.length > 0) {
          setActionError(`${acknowledged.size} 件を保存しました。${definiteFailed} 件は保存できませんでした（要確認のため対象外 ${reviewRequired.length} 件）。${stopRetry ? '閉じて最新の判断と詳細を確認してください。' : 'もう一度押すと未完了だけやり直します。'}`)
        } else {
          setActionError(`${acknowledged.size} 件を保存しました。${definiteFailed} 件は保存できませんでした。${conflicted.length || denied.length ? '閉じて最新の判断と権限を確認してください。' : 'もう一度押すと未完了だけやり直します。'}`)
        }
        return false
      }
      setSelected(new Set())
      setBulkAckIds(new Set())
      activeBulkConfirm.current = null
      setBulkConfirm(null)
      void loadItems({ fresh: true })
      return true
    } finally {
      if (mounted.current && accountScope.current.generation === startGeneration) setActioning(null)
    }
  }, [accountId, loadItems, resultLabelOf])

  const scoped = useMemo(() => items
    .filter((item) => !accountId || item.lineAccountId === accountId)
    .filter((item) => !affiliateFilter || item.affiliateId === affiliateFilter), [accountId, affiliateFilter, items])
  const affiliateFilterName = affiliateFilter ? (items.find((item) => item.affiliateId === affiliateFilter)?.affiliateName ?? null) : null

  const retryBulkLeftovers = useCallback(() => {
    if (!bulkResult || bulkResult.generation !== accountScope.current.generation || bulkResult.accountId !== accountId) return
    if (bulkResult.unknown.length > 0) return
    const ids = new Set([
      ...bulkResult.conflicted.map((entry) => entry.id),
      ...bulkResult.denied,
      ...bulkResult.failed.map((entry) => entry.id),
      ...bulkResult.notSent,
    ])
    const retryable = scoped.filter((item) => ids.has(item.eventId) && item.approvalStatus === 'pending' && approvalReviewReasons(item).length === 0)
    setBulkResult(null)
    if (retryable.length === 0) {
      setSelected(new Set())
      return
    }
    setSelected(new Set(retryable.map((item) => item.eventId)))
    const initialStatusById: Record<string, ApprovalStatus> = {}
    for (const item of retryable) initialStatusById[item.eventId] = item.approvalStatus
    setBulkAckIds(new Set())
    const confirmation: BulkConfirmation = {
      action: bulkResult.action,
      mode: 'bulk',
      items: retryable,
      initialStatusById,
      accountId,
      generation: accountScope.current.generation,
    }
    activeBulkConfirm.current = confirmation
    setBulkConfirm(confirmation)
  }, [accountId, bulkResult, scoped])

  const counts: Record<ApprovalStatus, number> = {
    pending: scoped.filter((item) => item.approvalStatus === 'pending').length,
    approved: scoped.filter((item) => item.approvalStatus === 'approved').length,
    rejected: scoped.filter((item) => item.approvalStatus === 'rejected').length,
  }
  const pendingItems = scoped.filter((item) => item.approvalStatus === 'pending')
  const flaggedCount = pendingItems.filter((item) => approvalReviewReasons(item).length > 0).length
  const oldestPendingDays = pendingItems.length === 0 ? null : Math.max(...pendingItems.map((item) => {
    const at = new Date(item.createdAt).getTime()
    return Number.isFinite(at) ? Math.floor(Math.max(0, Date.now() - at) / 86_400_000) : 0
  }))
  const month = jstMonthKey()
  const approvedThisMonth = scoped.filter((item) => item.approvalStatus === 'approved' && jstMonthKey(item.createdAt) === month)
  const rejectedThisMonth = scoped.filter((item) => item.approvalStatus === 'rejected' && jstMonthKey(item.createdAt) === month)
  /* 今月認めた成果の報酬の合計（成果額ではなく、払う額）。 */
  const approvedMonthYen = approvedThisMonth.reduce((sum, item) => sum + (item.rewardAmount ?? 0), 0)

  useEffect(() => {
    if (loadState === 'ready' && !affiliateFilter) setCount('approvals', formatNumber(counts.pending))
  }, [affiliateFilter, counts.pending, loadState, setCount])

  const shownItems = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase('ja-JP')
    return scoped
      .filter((item) => item.approvalStatus === status)
      .filter((item) => !flaggedOnly || approvalReviewReasons(item).length > 0)
      .filter((item) => !needle || [item.friendName, item.affiliateName, item.offerName, item.conversionPointName, item.orderNumber]
        .filter(Boolean).join(' ').toLocaleLowerCase('ja-JP').includes(needle))
      .toSorted((a, b) => (status === 'pending'
        ? new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
        : new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()))
  }, [scoped, flaggedOnly, query, status])

  const pageCount = pageCountOf(shownItems.length, pageSize)
  const currentPage = Math.min(page, pageCount)
  const pagedItems = pageOf(shownItems, currentPage, pageSize)
  const safePendingIds = pagedItems.filter((item) => item.approvalStatus === 'pending' && approvalReviewReasons(item).length === 0).map((item) => item.eventId)
  const allSafeSelected = safePendingIds.length > 0 && safePendingIds.every((eventId) => selected.has(eventId))
  const ready = loadState === 'ready'

  const clearSelections = () => setSelected(new Set())
  const resetPage = (change: () => void) => { change(); setPage(1); clearSelections() }
  const pickStatus = (next: ApprovalStatus, flagged = false) => resetPage(() => {
    setStatus(next)
    setFlaggedOnly(flagged)
  })

  useEffect(() => {
    if (loadState !== 'ready') return
    const selectableIds = new Set(
      scoped
        .filter((item) => item.approvalStatus === 'pending' && approvalReviewReasons(item).length === 0)
        .map((item) => item.eventId),
    )
    setSelected((current) => {
      if (current.size === 0) return current
      const next = new Set([...current].filter((id) => selectableIds.has(id)))
      return next.size === current.size ? current : next
    })
  }, [loadState, scoped])

  const openBulkConfirm = useCallback((
    action: BulkOutcome,
    from?: ConversionApprovalItem[],
    options: { mode?: BulkConfirmMode; accountId?: string | null; generation?: number } = {},
  ) => {
    if (actioning) return
    const expectedGeneration = options.generation ?? accountScope.current.generation
    const expectedAccountId = options.accountId !== undefined ? options.accountId : accountId
    if (expectedGeneration !== accountScope.current.generation || expectedAccountId !== accountId) return
    const mode = options.mode ?? 'bulk'
    const candidates = from ?? scoped.filter((item) => selected.has(item.eventId) && item.approvalStatus === 'pending' && approvalReviewReasons(item).length === 0)
    const validCandidates = candidates.filter((item) => !accountId || item.lineAccountId === accountId)
    if (validCandidates.length === 0) return
    const initialStatusById: Record<string, ApprovalStatus> = {}
    for (const item of validCandidates) initialStatusById[item.eventId] = item.approvalStatus
    setBulkResult(null)
    setBulkAckIds(new Set())
    const confirmation: BulkConfirmation = {
      action,
      mode,
      items: validCandidates,
      initialStatusById,
      accountId,
      generation: accountScope.current.generation,
    }
    activeBulkConfirm.current = confirmation
    setBulkConfirm(confirmation)
  }, [accountId, actioning, scoped, selected])

  const openBulkWizard = () => {
    if (actioning) return
    const targets = scoped.filter((item) => selected.has(item.eventId) && item.approvalStatus === 'pending' && approvalReviewReasons(item).length === 0)
    if (targets.length === 0) return
    setBulkResult(null)
    setBulkWizard({ items: targets, accountId, generation: accountScope.current.generation })
  }

  const scopedById = useMemo(() => new Map(scoped.map((item) => [item.eventId, item])), [scoped])
  const resolveSessionTargets = useCallback((
    sessionItems: ConversionApprovalItem[],
    mode: BulkConfirmMode,
    initialStatusById?: Record<string, ApprovalStatus>,
  ) => {
    const targets: ConversionApprovalItem[] = []
    const excluded: Array<{ item: ConversionApprovalItem; reasons: string[] }> = []
    let singleStatusChanged = false
    for (const original of sessionItems) {
      const latest = scopedById.get(original.eventId) ?? (loadState === 'ready' ? null : original)
      if (!latest) {
        if (mode === 'single' && loadState === 'ready') singleStatusChanged = true
        continue
      }
      if (accountId && latest.lineAccountId !== accountId) continue
      if (mode === 'single') {
        const expected = initialStatusById?.[original.eventId] ?? original.approvalStatus
        if (latest.approvalStatus !== expected) {
          singleStatusChanged = true
          continue
        }
      }
      if (mode === 'bulk' && latest.approvalStatus !== 'pending') continue
      const reasons = approvalReviewReasons(latest)
      if (mode === 'bulk' && reasons.length > 0) {
        excluded.push({ item: latest, reasons })
        continue
      }
      targets.push(latest)
    }
    return { targets, excluded, singleStatusChanged }
  }, [accountId, loadState, scopedById])

  const currentGeneration = accountScope.current.generation
  const activeWizard = bulkWizard && bulkWizard.generation === currentGeneration && bulkWizard.accountId === accountId ? bulkWizard : null
  const activeConfirm = bulkConfirm && bulkConfirm.generation === currentGeneration && bulkConfirm.accountId === accountId ? bulkConfirm : null
  const activeResult = bulkResult && bulkResult.generation === currentGeneration && bulkResult.accountId === accountId ? bulkResult : null

  const wizardResolved = useMemo(
    () => (activeWizard ? resolveSessionTargets(activeWizard.items, 'bulk') : { targets: [], excluded: [], singleStatusChanged: false }),
    [activeWizard, resolveSessionTargets],
  )
  const confirmResolved = useMemo(
    () => (activeConfirm ? resolveSessionTargets(activeConfirm.items, activeConfirm.mode, activeConfirm.initialStatusById) : { targets: [], excluded: [], singleStatusChanged: false }),
    [activeConfirm, resolveSessionTargets],
  )
  const remainingConfirmTargets = useMemo(
    () => confirmResolved.targets.filter((item) => !bulkAckIds.has(item.eventId)),
    [bulkAckIds, confirmResolved.targets],
  )
  const confirmMoneyNote = useMemo(
    () =>
      formatBulkMoneyNote(
        remainingConfirmTargets.map((item) => ({
          rewardAmountYen: item.rewardAmount ?? null,
          conversionValueYen: item.value ?? null,
        })),
        { action: activeConfirm?.action },
      ),
    [activeConfirm?.action, remainingConfirmTargets],
  )

  const exportCsv = () => {
    downloadCsv(csvFileName("成果の承認"), [
      ['日時', '友だち', 'アフィリエイター', 'アカウント', '案件', '成果地点', '注文番号', '金額', '確認状態'],
      ...shownItems.map((item) => [
        formatMonthDayTime(item.createdAt),
        personName(item.friendName),
        item.affiliateName ?? '名前を読み込めませんでした',
        item.lineAccountName ?? 'アカウント未設定',
        item.offerName ?? emptyValue('unconfigured'),
        item.conversionPointName ?? emptyValue('unconfigured'),
        item.orderNumber ?? '',
        item.value ?? '',
        approvalReviewReasons(item).join('・') || '問題なし',
      ]),
    ])
  }

  const errorWord = '読み込めませんでした'
  const stats = (
    <KpiBand>
      <KpiCard loading={loadState === 'loading'}
        presentation="band"
        title="承認待ち"
        icon={<CircleHelp size={16} aria-hidden="true" />}
        value={ready ? counts.pending : null}
        unit="件"
        detail={ready ? (oldestPendingDays == null ? 'いまはありません' : `いちばん古いもの ${formatNumber(oldestPendingDays)}日前`) : loadState === 'loading' ? null : errorWord}
      />
      <KpiCard loading={loadState === 'loading'}
        presentation="band"
        title="今月 認めた"
        icon={<Check size={16} aria-hidden="true" />}
        value={ready ? approvedThisMonth.length : null}
        unit="件"
        detail={ready ? formatYen(approvedMonthYen) : loadState === 'loading' ? null : errorWord}
      />
      <KpiCard loading={loadState === 'loading'}
        presentation="band"
        title="今月 認めなかった"
        icon={<X size={16} aria-hidden="true" />}
        value={ready ? rejectedThisMonth.length : null}
        unit="件"
        detail={ready || loadState === 'loading' ? 'テスト注文・取り消し' : errorWord}
      />
      <KpiCard
        presentation="band"
        title="保留期間"
        icon={<Hourglass size={16} aria-hidden="true" />}
        value={holdDays}
        unit="日"
        detail={holdDays == null ? 'アフィリエイターごとに決めます' : '過ぎた成果が次の締めに入る'}
      />
    </KpiBand>
  )

  const chips: FavoriteFilterGroup = { id: 'affiliate', heading: '紹介者', items: affiliateFilter ? [
    { id: affiliateFilter, label: `紹介者：${affiliateFilterName ?? '名前を確認できません'}`, selected: true,
      title: '紹介者の絞りを外して、すべての成果に戻ります', onSelect: () => resetPage(() => setAffiliateFilter(null)) },
  ] : [] }

  const trailing = (
    <>
      <SavedSelect groups={[chips]} defaultValue="pending"
        value={flaggedOnly ? 'flagged' : status}
        options={SAVED_VIEWS.filter((option) => option.value).map((option) => ({
          ...option, count: ready ? option.value === 'flagged' ? flaggedCount : counts[option.value as ApprovalStatus] : undefined,
        }))}
        onChange={(value) => {
          if (value === 'flagged') pickStatus('pending', true)
          else if (value === 'approved' || value === 'rejected' || value === 'pending') pickStatus(value)
        }}
      />
      <PerPageSelect value={pageSize} onChange={(value) => resetPage(() => setPageSize(value))} />
    </>
  )

  const singleWarn = !activeConfirm && !activeResult && unknownSingleNotice ? (
    <>
      {unknownSingleNotice.message}
      <WholeSentence>{unknownSingleNotice.ask}</WholeSentence>
      <UnconfirmedBulkActions
        onReload={unknownSingleNotice.needsReload ? () => { void loadItems({ fresh: true }) } : undefined}
        onAcknowledge={() => {
          acknowledgeUnconfirmed('approval', accountId, [unknownSingleNotice.eventId])
          setUnknownSingleNotice(null)
        }}
      />
    </>
  ) : undefined

  /* 前の操作で結果が分からない成果。いまの結果の欄に出ている成果は、そちらに任せる。 */
  const heldApprovals = useUnconfirmedBulk('approval', accountId)
  const earlierApprovals = activeConfirm ? [] : heldApprovals.filter((item) => !activeResult?.unknown.includes(item.id) && !(singleWarn && item.id === unknownSingleNotice?.eventId))
  const followups = useFollowupLeft(accountId)
  const notices = (
    <ToolbarNotices
      warn={singleWarn}
      error={!activeConfirm && !activeResult ? (actionError ?? undefined) : undefined}
    >
      {followups.length > 0 && !activeConfirm && !readonly ? (
        <div className={styles.fullRow}>
          <Notice tone="warn">
            <FollowupLeftNote items={followups} accountId={accountId} disabled={actioning !== null} onSettled={() => { void loadItems({ fresh: true }) }} />
          </Notice>
        </div>
      ) : null}
      {earlierApprovals.length > 0 ? (
        <div className={styles.fullRow}>
          <Notice tone="warn">
            <UnconfirmedBulkNote
              items={earlierApprovals}
              subject="前の操作で結果を確認できない成果"
              unit="件"
              onReload={() => { void loadItems({ fresh: true }) }}
              onAcknowledge={() => acknowledgeUnconfirmed('approval', accountId, earlierApprovals.map((item) => item.id))}
            />
          </Notice>
        </div>
      ) : null}
    </ToolbarNotices>
  )

  const toolbar = (
    <AffiliateToolbar
      singleRow
      narrow={narrow}
      notices={notices}
      search={{ placeholder: '名前・注文番号で探す', value: query, onChange: (value) => resetPage(() => setQuery(value)) }}
      chips={undefined}
      trailing={trailing}
    />
  )

  const canSelect = !readonly && status === 'pending'

  const table = (
    <div className={styles.tableWrap}>
      <DataTable columnLayout={AFFILIATE_TABLE_LAYOUT}>
        <thead>
          <TableHeadRow data-table-layout="columns">
            <Th className={styles.colCheck}>
              {canSelect ? (
                <SaveErrorField names={["allSafeSelected","selected","all_safe_selected"]}><Checkbox
                  aria-label="このページの確認不要な成果をすべて選ぶ"
                  checked={allSafeSelected}
                  onCheckedChange={(checked) => setSelected((current) => {
                    const next = new Set(current)
                    for (const eventId of safePendingIds) {
                      if (checked) next.add(eventId)
                      else next.delete(eventId)
                    }
                    return next
                  })}
                /></SaveErrorField>
              ) : null}
            </Th>
            <Th grow>友だち</Th>
            <Th className={styles.colApAffiliate}>紹介した人</Th>
            <Th collapseAt="narrow" className={styles.colApAccount}>アカウント</Th>
            <Th className={styles.colApOffer}>案件と成果地点</Th>
            <Th align="right" className={styles.colApReward}>報酬</Th>
            <Th className={styles.colApCheck}>確認</Th>
            <Th className={styles.colApOps}>決める</Th>
          </TableHeadRow>
        </thead>
        <tbody>
          {pagedItems.map((item, saveFieldIndex) => {
            const reasons = approvalReviewReasons(item)
            const needsReview = reasons.length > 0
            const pending = item.approvalStatus === 'pending'
            return (
              <Tr selected={selected.has(item.eventId)} key={item.eventId} data-table-layout="columns" onOpen={() => setDetailItem(item)}>
                <Td className={styles.colCheck}>
                  {canSelect ? (
                    <SaveErrorField names={[`pagedItems.${saveFieldIndex}.eventId`,`pagedItems.${saveFieldIndex}.event_id`,"eventId","item.eventId","selected","event_id","id","item.event_id"]}><Checkbox
                      aria-label={`${personName(item.friendName)}の成果を選ぶ`}
                      checked={selected.has(item.eventId)}
                      disabled={needsReview}
                      title={needsReview ? '確認が必要な成果はまとめて認められません' : undefined}
                      onCheckedChange={(checked) => setSelected((current) => {
                        const next = new Set(current)
                        if (checked) next.add(item.eventId)
                        else next.delete(item.eventId)
                        return next
                      })}
                    /></SaveErrorField>
                  ) : null}
                </Td>
                <Td grow><FolderDotName>
                  <span className={styles.stack}>
                    <RowNameButton title={personName(item.friendName)} onClick={() => setDetailItem(item)}>{personName(item.friendName)}</RowNameButton>

                  </span>
                </FolderDotName></Td>
                <Td className={styles.colApAffiliate}><span className={styles.cellNum} title={item.affiliateName ?? undefined}>{item.affiliateName ?? '名前を読み込めませんでした'}</span></Td>
                <Td collapseAt="narrow" className={styles.colApAccount}><span className={styles.cellNum} title={item.lineAccountName ?? undefined}>{item.lineAccountName ?? 'アカウント未設定'}</span></Td>
                <Td className={styles.colApOffer}>
                  <span className={styles.stack}>
                    <span className={styles.cellNum} title={item.offerName ?? undefined}>{item.offerName ?? '案件は未設定'}</span>
                    <span className={styles.rowWrap}><TruncatedText value={`${item.conversionPointName ?? '成果地点は未設定'}・成果額 ${formatYenNullable(item.value)}`} /></span>
                  </span>
                </Td>
                <Td align="right" className={styles.colApReward}>
                  <span className={styles.cellNum}>{item.rewardAmount != null ? formatYen(item.rewardAmount) : '未確定'}</span>
                </Td>
                <Td className={styles.colApCheck}>
                  {needsReview
                    ? <span title={reasons.join('・')}><StatusPill tone="warn">要確認</StatusPill></span>
                    : <StatusPill tone="active">問題なし</StatusPill>}
                </Td>
                <Td className={styles.colApOps}>
                  <span className={styles.rowActions}>
                    {pending && !readonly ? (
                      <Button type="button" disabled={actioning !== null} busy={actioning === item.eventId} busyLabel="処理しています…" onClick={() => decideOne(item.eventId, item.approvalStatus, 'approved')}>認める</Button>
                    ) : null}
                    <RowMenu
                      label={`${personName(item.friendName)}の成果の操作`}
                      items={[
                        ...(!readonly && pending ? [
                          { id: 'approve', label: '認める', disabled: actioning !== null, disabledReason: 'ほかの判断を反映しています', onSelect: () => { void decideOne(item.eventId, item.approvalStatus, 'approved') } },
                          { id: 'reject', label: '認めない（却下）', disabled: actioning !== null, disabledReason: 'ほかの判断を反映しています', onSelect: () => openBulkConfirm('rejected', [item], { mode: 'single' }) },
                        ] : []),
                        ...(!readonly && hasFollowupLeft(item) ? [
                          { id: 'redo', label: '残りの処理をやり直す', disabled: actioning !== null, disabledReason: 'ほかの判断を反映しています', onSelect: () => { if (item.approvalStatus !== 'pending') void decideOne(item.eventId, item.approvalStatus, item.approvalStatus) } },
                        ] : []),
                        { id: 'detail', label: '詳細と成果の付け方を見る', onSelect: () => setDetailItem(item) },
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

  const resetAll = () => {
    setQuery('')
    setFlaggedOnly(false)
    setStatus('pending')
    setAffiliateFilter(null)
    setPage(1)
    clearSelections()
  }

  const body = loadState === 'loading' ? (
    <ListState kind="loading" title="成果を読み込んでいます" />
  ) : loadState === 'error' ? (
    <StateCard tone="error" title="成果を読み込めませんでした" description="数の帯は「—」にしています。道具はそのまま使えます。" action={<RetryButton onRetry={() => { void loadItems() }} />} />
  ) : items.length === 0 ? (
    <StateCard icon={<ListChecks size={16} aria-hidden="true" />} title="承認待ちの成果はありません" description="新しい成果が来るとここに出ます" />
  ) : shownItems.length === 0 ? (
    <StateCard title="条件に合うものはありません" description="検索や絞り込みを外すと、すべて出ます" action={<Button type="button" onClick={resetAll}>条件を外す</Button>} />
  ) : (
    <>
      {table}

      {truncatedStatuses.length > 0 ? (
        <div className={styles.subSection}>
          <Notice tone="info">
            {`件数が多いため${truncatedStatuses.map((value) => STATUS_WORD[value]).join('・')}の一部はまだ読み込んでいません。`}
          </Notice>
          <div><Button type="button" onClick={() => { void loadMoreItems() }} disabled={loadingMore} busy={loadingMore} busyLabel="読み込んでいます">さらに読み込む</Button></div>
        </div>
      ) : null}
      {activeResult && !activeConfirm ? (
        <div className={styles.subSection} role="status" aria-label="まとめて処理の結果">
          <Notice tone={activeResult.conflicted.length + activeResult.denied.length + activeResult.reviewRequired.length + activeResult.failed.length + activeResult.unknown.length + activeResult.notSent.length > 0 ? 'warn' : 'success'}>
            {`まとめて処理の結果：${activeResult.unknown.length > 0 || activeResult.notSent.length > 0
              ? bulkBreakdown([
                ['結果を確認できない', activeResult.unknown.length],
                ['失敗', activeResult.conflicted.length + activeResult.denied.length + activeResult.reviewRequired.length + activeResult.failed.length],
                ['していない', activeResult.notSent.length],
                ['済み', activeResult.succeeded.length],
              ], '件')
              : bulkBreakdown([
                ['成功', activeResult.succeeded.length],
                ['要確認のため対象外', activeResult.reviewRequired.length],
                ['ほかの人が先に判断', activeResult.conflicted.length],
                ['権限なし', activeResult.denied.length],
                ['失敗', activeResult.failed.length],
              ], '件')}`}
          </Notice>
          <ul className={styles.resultList}>
            {activeResult.unknown.slice(0, RESULT_LIST_PREVIEW_LIMIT).map((eventId) => (
              <li key={`unknown-${eventId}`}>{`結果を確認できない：${resultLabelOf(eventId, activeResult.labels)}（一覧を読み直して今の状態を確かめてください）`}</li>
            ))}
            {activeResult.unknown.length > RESULT_LIST_PREVIEW_LIMIT ? (
              <li key="unknown-more">{`結果を確認できない対象 ほか ${formatNumber(activeResult.unknown.length - RESULT_LIST_PREVIEW_LIMIT)} 件（一覧を読み直して今の状態を確かめてください）`}</li>
            ) : null}
            {activeResult.reviewRequired.map((entry) => (
              <li key={`review-${entry.id}`}>{`要確認のため対象から外しました：${resultLabelOf(entry.id, activeResult.labels)}（${entry.reasons.join('・')}）`}</li>
            ))}
            {activeResult.conflicted.map((entry) => (
              <li key={`conflict-${entry.id}`}>{`先に判断されました：${resultLabelOf(entry.id, activeResult.labels)}（いま${entry.currentStatus === 'approved' ? '承認済み' : entry.currentStatus === 'rejected' ? '却下済み' : '未判断'}）`}</li>
            ))}
            {activeResult.denied.map((eventId) => <li key={`denied-${eventId}`}>{`権限がありません：${resultLabelOf(eventId, activeResult.labels)}`}</li>)}
            {activeResult.failed.map((entry) => <li key={`failed-${entry.id}`}>{`失敗しました：${resultLabelOf(entry.id, activeResult.labels)}（${entry.error}）`}</li>)}
            {activeResult.notSent.slice(0, RESULT_LIST_PREVIEW_LIMIT).map((eventId) => (
              <li key={`not-sent-${eventId}`}>{`していない（途中で止めたため未送信）：${resultLabelOf(eventId, activeResult.labels)}`}</li>
            ))}
            {activeResult.notSent.length > RESULT_LIST_PREVIEW_LIMIT ? (
              <li key="not-sent-more">{`していない対象 ほか ${formatNumber(activeResult.notSent.length - RESULT_LIST_PREVIEW_LIMIT)} 件`}</li>
            ) : null}
          </ul>
          <div className={styles.headActions}>
            {activeResult.unknown.length > 0 ? (
              <Button type="button" onClick={() => { setBulkResult(null); void loadItems({ fresh: true }) }}>一覧を読み直す</Button>
            ) : activeResult.conflicted.length + activeResult.denied.length + activeResult.failed.length + activeResult.notSent.length > 0 ? (
              <Button type="button" onClick={retryBulkLeftovers}>残りを選び直して再試行</Button>
            ) : null}
            <Button type="button" onClick={() => setBulkResult(null)}>閉じる</Button>
          </div>
        </div>
      ) : null}
      <BulkBar runner={moneyDeferredRunner('conversion-approval')} filtered={Boolean(query.trim() || flaggedOnly || affiliateFilter)} count={canSelect ? selected.size : 0} onClear={clearSelections} total={shownItems.filter(item => item.approvalStatus === 'pending' && approvalReviewReasons(item).length === 0).length} onSelectAll={() => setSelected(new Set(shownItems.filter(item => item.approvalStatus === 'pending' && approvalReviewReasons(item).length === 0).map(item => item.eventId)))} hint="対象を確認してから操作を選んでください">
        <Button type="button" onClick={openBulkWizard}><ListChecks size={16} aria-hidden="true" /> 操作を選択する</Button>
      </BulkBar>
    </>
  )

  const pager = ready ? (
    <ListPagePagination>
      <ListPagination total={shownItems.length} page={currentPage} pageSize={pageSize} unit="件" onPageChange={(value) => { setPage(value); clearSelections() }} />
    </ListPagePagination>
  ) : undefined

  return (
    <AffiliateFrame
      explanation={`認めた成果は、保留期間${holdDays == null ? '' : `（${formatNumber(holdDays)}日）`}を過ぎると次の締めで報酬に入ります。締める前なら「認めない」に変えると、今回の支払いから外れます。`}
      listHelp={readonly
          ? '行の「…」から 詳細と成果の付け方を見る。'
          : '行の「…」から 認める・認めない・詳細を見る。左のチェックで選ぶと、画面の下から一括バーが出ます。「操作を選ぶ」→ 認める／認めない → 確かめる → 結果 の順。却下の理由はまだ記録できません。'}
      actions={<Button onClick={exportCsv} disabled={shownItems.length === 0}><Download size={16} aria-hidden="true" /> CSVで書き出す</Button>}
      stats={stats}
      toolbar={toolbar}
      pagination={pager}
      overlays={<>
        {detailItem ? (
          <Dialog open title="成果の詳細" onCancel={() => setDetailItem(null)}>
            <dl className={styles.detailList}>
              <div><dt>友だち</dt><dd>{personName(detailItem.friendName)}</dd></div>
              <div><dt>紹介した人</dt><dd>{detailItem.affiliateName ?? '名前を読み込めませんでした'}</dd></div>
              <div><dt>案件</dt><dd>{detailItem.offerName ?? '案件は未設定'}</dd></div>
              <div><dt>いつ・どこで</dt><dd>{`${formatMonthDayTime(detailItem.createdAt)}・${detailItem.lineAccountName ?? 'アカウント未設定'}・${detailItem.conversionPointName ?? '成果地点は未設定'}・${formatYenNullable(detailItem.value)}`}</dd></div>
              {detailItem.orderNumber ? (
                <div><dt>起こりになった注文</dt><dd>{`${detailItem.orderNumber}${detailItem.orderStatus ? `（${ORDER_STATUS_WORD[detailItem.orderStatus] ?? detailItem.orderStatus}）` : '（注文は見つかりません）'}`}</dd></div>
              ) : null}
              {detailItem.sameOrderDuplicate ? (
                <div><dt>重複の候補</dt><dd>同じ注文・同じ成果地点の成果がほかにもあります。二重に認めないか注文番号で確かめてください。</dd></div>
              ) : null}
              <div><dt>確定した報酬</dt><dd>{detailItem.rewardAmount != null ? formatYen(detailItem.rewardAmount) : '未確定'}</dd></div>
              <div><dt>支払い確定の状態</dt><dd>{detailItem.rewardEntryStatus ? (REWARD_ENTRY_WORD[detailItem.rewardEntryStatus] ?? detailItem.rewardEntryStatus) : 'まだ確定していません'}</dd></div>
            </dl>
            <AttributionSection eventId={detailItem.eventId} />
          </Dialog>
        ) : null}
        {activeWizard ? (
          <BulkOpWizard
            open
            targets={wizardResolved.targets.map((item) => ({
              id: item.eventId,
              displayName: item.affiliateName ?? personName(item.friendName),
              rewardAmountYen: item.rewardAmount ?? null,
              conversionValueYen: item.value ?? null,
            }))}
            excludedTargets={wizardResolved.excluded.map(({ item, reasons }) => ({ id: item.eventId, displayName: personName(item.friendName), reasons }))}
            onReselect={() => setBulkWizard(null)}
            onClose={() => setBulkWizard(null)}
            onChoose={(action) => {
              const session = activeWizard
              setBulkWizard(null)
              openBulkConfirm(action, session.items, { mode: 'bulk', accountId: session.accountId, generation: session.generation })
            }}
          />
        ) : null}
        {activeConfirm ? (
          <ConfirmDialog
            open
            title={activeConfirm.action === 'approved'
              ? `選んだ${formatNumber(remainingConfirmTargets.length)} 件を認めますか`
              : `選んだ${formatNumber(remainingConfirmTargets.length)} 件を認めない（却下）にしますか`}
            description="1件ずつ同じ判断の決まりで処理します。ほかの人が先に判断した成果は上書きせず残します。"
            confirmLabel={activeConfirm.action === 'approved' ? '認める' : '認めない（却下）'}
            destructive={activeConfirm.action === 'rejected'}
            busy={actioning !== null}
            error={actionError || undefined}
            confirmDisabled={
              bulkReviewRequired ||
              confirmResolved.singleStatusChanged ||
              activeConfirm.generation !== accountScope.current.generation ||
              activeConfirm.accountId !== accountId ||
              remainingConfirmTargets.length === 0
            }
            confirmDisabledReason={
              confirmResolved.singleStatusChanged
                ? 'ほかの判断が入りました。閉じて確かめてください。'
                : remainingConfirmTargets.length === 0
                  ? '確認が必要な成果のためまとめて処理できません。閉じて行ごとに詳細を確認してください。'
                  : activeResult && activeResult.unknown.length > 0
                    ? '結果を確認できない成果があるため、閉じて一覧を読み直し、今の状態を確かめてください。'
                    : activeResult && activeResult.notSent.length > 0
                      ? '途中で処理を止めたため、閉じて一覧を読み直し、今の状態を確かめてください。'
                      : activeResult && activeResult.reviewRequired.length > 0 && activeResult.conflicted.length === 0 && activeResult.denied.length === 0
                        ? '閉じて行ごとに詳細を確認してください。'
                        : '閉じて最新の判断と権限を確認してください。'
            }
            onSuccess={() => { activeBulkConfirm.current = null; setBulkConfirm(null); setBulkAckIds(new Set()) }}
            onConfirm={() =>
              activeBulkConfirm.current === activeConfirm &&
              !confirmResolved.singleStatusChanged &&
              activeConfirm.generation === accountScope.current.generation &&
              activeConfirm.accountId === accountId &&
              remainingConfirmTargets.length > 0
                ? runBulkDecide(activeConfirm, remainingConfirmTargets)
                : false
            }
            onCancel={() => { activeBulkConfirm.current = null; setBulkConfirm(null); setBulkAckIds(new Set()); setActionError(null); void loadItems({ fresh: true, preserveSelection: true }) }}
          >
            <OperationTargetSummary
              accounts={Array.from(new Map((remainingConfirmTargets.length > 0 ? remainingConfirmTargets : activeConfirm.items).map(item => [item.lineAccountId ?? '', { id: item.lineAccountId ?? '', name: item.lineAccountId ? item.lineAccountName : '不明' }])).values())}
              showAccountCount
              externalTarget={
                remainingConfirmTargets.length > 0
                  ? {
                      label: `対象の成果（${formatNumber(remainingConfirmTargets.length)} 件）`,
                      name: confirmMoneyNote,
                    }
                  : undefined
              }
            />
            {confirmResolved.singleStatusChanged ? (
              <Notice tone="warn">ほかの判断が入りました。閉じて確かめてください。</Notice>
            ) : null}
            {confirmResolved.excluded.length > 0 ? (
              <Notice tone="warn">
                {`要確認になった成果 ${formatNumber(confirmResolved.excluded.length)} 件を対象から外しました：${confirmResolved.excluded
                  .map(({ item, reasons }) => `${personName(item.friendName)}（${reasons.join('・')}）`)
                  .join('、')}`}
              </Notice>
            ) : null}
            <ul className={styles.resultList}>
              {remainingConfirmTargets.map((item) => (
                <li key={item.eventId}>{`${personName(item.friendName)}／${item.affiliateName ?? '紹介者名を読み込めませんでした'}／${item.offerName ?? '案件は未設定'}`}</li>
              ))}
            </ul>
          </ConfirmDialog>
        ) : null}
      </>}
    >
      {body}
    </AffiliateFrame>
  )
}
