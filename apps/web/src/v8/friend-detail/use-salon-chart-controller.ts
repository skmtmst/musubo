'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ApiError } from '@/lib/api'
import { describeApiFailure } from '@/components/shared/api-error-message'
import { PERMISSION_LOCK_REASON } from '@/components/shared/permission-lock'
import { isSaveConflict, useSaveConflict } from '@/components/shared/save-conflict'
import { useSaveFormErrors } from '@/components/shared/save-form-errors'
import { notifyToast } from '@/components/shared/toast'
import { usePermissionLockReason } from '@/components/shared/use-permission-lock-reason'
import { useUnsavedGuard } from '@/lib/use-unsaved-guard'
import {
  salonChartsApi,
  type SalonChartBookingSummary,
  type SalonChartDetail,
  type SalonChartOverview,
} from '@/lib/api/salon-charts'
import {
  SALON_CHART_MAX_PHOTOS,
  buildVisitTimeLabel,
  countCodePoints,
  createDraftFromRecord,
  createInitialNewDraft,
  isSalonChartDraftDirty,
  mergeSalonChartItems,
  toDraftPhotoFromUploaded,
  validateSalonChartPhotoFile,
  type SalonChartDraft,
} from './salon-chart-model'
import { useSalonChartPhotos } from './use-salon-chart-photos'

export type SalonChartEditorMode =
  | { kind: 'empty' }
  | { kind: 'restricted'; message: string }
  | { kind: 'status_message'; title: string; description: string }
  | { kind: 'create'; draftSessionId: string; booking: SalonChartBookingSummary | null }
  | { kind: 'edit'; chart: SalonChartDetail }

export type SalonChartPendingNavigation =
  | { kind: 'select_chart'; chartId: string }
  | { kind: 'select_restricted'; chartId: string }
  | { kind: 'new_walkin' }

export interface SalonChartTabProps {
  friendId: string
  accountId: string | null
  initialChartId: string | null
  initialBookingId: string | null
  onDraftCopy?: (text: string) => void
  onClearUrlTarget?: () => void
  onOverviewMeta?: (meta: { hasAnyContent: boolean; exactChartCount?: number; readOnly?: boolean }) => void
}

function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16)
    const v = c === 'x' ? r : (r & 0x3) | 0x8
    return v.toString(16)
  })
}

function extractConflictRecord(error: unknown): { currentRecord: SalonChartDetail | null; updatedAt: string } {
  if (!(error instanceof ApiError) || !error.data || typeof error.data !== 'object') {
    return { currentRecord: null, updatedAt: '' }
  }
  const rec = error.data as Record<string, unknown>
  const currentRecord = rec.currentChart && typeof rec.currentChart === 'object'
    ? (rec.currentChart as SalonChartDetail)
    : null
  const updatedAt = typeof rec.updatedAt === 'string'
    ? rec.updatedAt
    : currentRecord?.updatedAt ?? ''
  return { currentRecord, updatedAt }
}

function matchesSubmittedRecord(chart: SalonChartDetail, payload: Parameters<typeof salonChartsApi.create>[1]): boolean {
  const actual = {
    bookingId: chart.bookingId, staffId: chart.staffId, visitDate: chart.visitDate,
    visitTimeLabel: chart.visitTimeLabel, menuSummary: chart.menuSummary,
    visibilityScope: chart.visibilityScope, treatmentSummary: chart.treatmentSummary,
    formulaNote: chart.formulaNote, nextProposal: chart.nextProposal, cautionNote: chart.cautionNote,
    photos: chart.photos.map(photo => ({ id: photo.id, caption: photo.caption })),
  }
  return Object.entries(actual).every(([key, value]) => JSON.stringify(value) === JSON.stringify(payload[key as keyof typeof payload]))
}

export function useSalonChartController({
  friendId,
  accountId,
  initialChartId,
  initialBookingId,
  onClearUrlTarget,
  onDraftCopy,
  onOverviewMeta,
}: SalonChartTabProps) {
  const scopeRef = useRef({ friendId, accountId, generation: 0 })
  if (scopeRef.current.friendId !== friendId || scopeRef.current.accountId !== accountId) {
    scopeRef.current = { friendId, accountId, generation: scopeRef.current.generation + 1 }
  }
  const currentGeneration = scopeRef.current.generation
  const handledTargetRef = useRef<string | null>(null)
  const retryTargetRef = useRef({ chartId: initialChartId, bookingId: initialBookingId })
  const mountedRef = useRef(true)
  const clearUrlTarget = useCallback(() => {
    if (!mountedRef.current) return
    handledTargetRef.current = JSON.stringify([friendId, accountId, null, null])
    onClearUrlTargetRef.current?.()
  }, [friendId, accountId])

  const [renderedGeneration, setRenderedGeneration] = useState(currentGeneration)
  const [loadStatus, setLoadStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [loadError, setLoadError] = useState<unknown>(null)
  const [overview, setOverview] = useState<SalonChartOverview | null>(null)
  const [editorMode, setEditorMode] = useState<SalonChartEditorMode>({ kind: 'empty' })
  const [baselineDraft, setBaselineDraft] = useState<SalonChartDraft>(() => createInitialNewDraft({}))
  const [draft, setDraft] = useState<SalonChartDraft>(() => createInitialNewDraft({}))
  const [activeListChartId, setActiveListChartId] = useState<string | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)

  const [loadingMore, setLoadingMore] = useState(false)
  const [loadMoreError, setLoadMoreError] = useState(false)

  const [uploadingPhotoCount, setUploadingPhotoCount] = useState(0)
  const [photoUploadError, setPhotoUploadError] = useState('')
  const [zoomPhotoId, setZoomPhotoId] = useState<string | null>(null)

  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [recoveryChartId, setRecoveryChartId] = useState<string | null>(null)
  const [midEditRestricted, setMidEditRestricted] = useState(false)

  const [archiveDialogOpen, setArchiveDialogOpen] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const [archiveError, setArchiveError] = useState('')

  const [pendingNav, setPendingNav] = useState<SalonChartPendingNavigation | null>(null)

  const overviewAbortRef = useRef<AbortController | null>(null)
  const detailAbortRef = useRef<AbortController | null>(null)
  const moreAbortRef = useRef<AbortController | null>(null)
  const photoUploadAbortsRef = useRef<Set<AbortController>>(new Set())
  const updateAttemptRef = useRef<SalonChartDraft | null>(null)
  const createAttemptRef = useRef<Parameters<typeof salonChartsApi.create>[1] | null>(null)
  const idempotencyKeyRef = useRef<string>(newIdempotencyKey())
  const conflictChartRef = useRef<SalonChartDetail | null>(null)
  const [refreshingSaved, setRefreshingSaved] = useState(false)
  const saveOperationRef = useRef(0)
  const savingRef = useRef(false)
  const archivingRef = useRef(false)
  const requestSeqRef = useRef(0)
  const selectionSeqRef = useRef(0)
  const [overviewRefreshError, setOverviewRefreshError] = useState(false)
  const [overviewRefreshing, setOverviewRefreshing] = useState(false)

  const formErrors = useSaveFormErrors()
  const formErrorsRef = useRef(formErrors)
  formErrorsRef.current = formErrors
  const onOverviewMetaRef = useRef(onOverviewMeta)
  onOverviewMetaRef.current = onOverviewMeta
  const onClearUrlTargetRef = useRef(onClearUrlTarget)
  onClearUrlTargetRef.current = onClearUrlTarget

  // 友だち・店舗を切り替えた最初の描画フレームで前の状態を完全に捨て、遅れて届く通信もすべて中断する。
  if (renderedGeneration !== currentGeneration) {
    overviewAbortRef.current?.abort()
    overviewAbortRef.current = null
    detailAbortRef.current?.abort()
    detailAbortRef.current = null
    moreAbortRef.current?.abort()
    moreAbortRef.current = null
    for (const ctrl of photoUploadAbortsRef.current) ctrl.abort()
    photoUploadAbortsRef.current.clear()
    updateAttemptRef.current = null
    retryTargetRef.current = { chartId: initialChartId, bookingId: initialBookingId }
    conflictChartRef.current = null
    saveOperationRef.current += 1
    setRefreshingSaved(false)
    savingRef.current = false
    archivingRef.current = false
    idempotencyKeyRef.current = newIdempotencyKey()

    setOverviewRefreshError(false)
    setOverviewRefreshing(false)
    setRecoveryChartId(null)
    createAttemptRef.current = null
    setRenderedGeneration(currentGeneration)
    setLoadStatus('loading')
    setLoadError(null)
    setOverview(null)
    setEditorMode({ kind: 'empty' })
    const fresh = createInitialNewDraft({})
    setBaselineDraft(fresh)
    setDraft(fresh)
    setActiveListChartId(null)
    setDetailLoading(false)
    setLoadingMore(false)
    setLoadMoreError(false)
    setUploadingPhotoCount(0)
    setPhotoUploadError('')
    setZoomPhotoId(null)
    setSaving(false)
    setSaveError('')
    setMidEditRestricted(false)
    setArchiveDialogOpen(false)
    setArchiving(false)
    setArchiveError('')
    setPendingNav(null)
  }

  useEffect(() => {
    mountedRef.current = true
    return () => {
      handledTargetRef.current = null
      mountedRef.current = false
      overviewAbortRef.current?.abort()
      detailAbortRef.current?.abort()
      moreAbortRef.current?.abort()
      for (const ctrl of photoUploadAbortsRef.current) ctrl.abort()
      photoUploadAbortsRef.current.clear()
    }
  }, [])

  const applySelectedRecord = useCallback(
    (chart: SalonChartDetail) => {
      updateAttemptRef.current = null
      const nextDraft = createDraftFromRecord(chart)
      setEditorMode({ kind: 'edit', chart })
      setBaselineDraft(nextDraft)
      setDraft(nextDraft)
      setActiveListChartId(chart.id)
      setSaveError('')
      setRecoveryChartId(null)
      setPhotoUploadError('')
      setMidEditRestricted(false)
      conflictChartRef.current = null
      formErrorsRef.current.reset()
    },
    [],
  )

  const applyNewDraft = useCallback(
    (booking: SalonChartBookingSummary | null, data: SalonChartOverview | null) => {
      const selfStaffId = data?.staffOptions.find((s) => s.isSelf)?.id ?? null
      const nextDraft = createInitialNewDraft({ booking, defaultStaffId: selfStaffId })
      const sessionId = newIdempotencyKey()
      idempotencyKeyRef.current = sessionId
      updateAttemptRef.current = null
      retryTargetRef.current = { chartId: null, bookingId: null }
      createAttemptRef.current = null
      setEditorMode({ kind: 'create', draftSessionId: sessionId, booking })
      setBaselineDraft(nextDraft)
      setDraft(nextDraft)
      setActiveListChartId(null)
      setSaveError('')
      setRecoveryChartId(null)
      setPhotoUploadError('')
      setMidEditRestricted(false)
      conflictChartRef.current = null
      formErrorsRef.current.reset()
    },
    [],
  )

  const applyOverviewResponse = useCallback(
    (data: SalonChartOverview) => {
      setOverview(data)
      onOverviewMetaRef.current?.({
        hasAnyContent: data.hasAnyContent,
        exactChartCount: !data.paging.hasMore ? data.items.length : undefined,
        readOnly: data.permissions.readOnly,
      })

      const { selection } = data
      if (selection.status === 'selected' && data.selectedChart) {
        applySelectedRecord(data.selectedChart)
        return
      }
      if (selection.status === 'booking_draft' && data.requestedBooking) {
        if (data.requestedBooking.canCreateChart && data.permissions.canCreate) {
          applyNewDraft(data.requestedBooking, data)
        } else {
          setActiveListChartId(null)
          setEditorMode({
            kind: 'status_message',
            title: selection.message || 'この予約のカルテはまだ作成されていません',
            description: data.requestedBooking.isFromPreviousStore
              ? '引き継ぎ前の店舗で受け付けた予約のため、新規のカルテは作成できません。'
              : '閲覧のみの権限のため、新しいカルテは作成できません。作成は担当スタッフまたはオーナー・管理者に頼んでください。',
          })
        }
        return
      }
      if (selection.status === 'restricted') {
        setActiveListChartId(selection.chartId)
        setEditorMode({
          kind: 'restricted',
          message: selection.message || 'この日のカルテは担当スタッフとオーナー・管理者のみ閲覧できます',
        })
        return
      }
      if (selection.status === 'archived') {
        setActiveListChartId(null)
        setEditorMode({
          kind: 'status_message',
          title: selection.message || 'このカルテは保管されました',
          description: '左の来店履歴からほかのカルテを選ぶか、新しく来店を追加してください。',
        })
        return
      }
      if (selection.status === 'not_found' || selection.status === 'booking_not_found') {
        setActiveListChartId(null)
        setEditorMode({
          kind: 'status_message',
          title: selection.message || '指定された記録が見つかりません',
          description: '削除または保管された可能性があります。左の来店履歴から選び直してください。',
        })
        return
      }
      setActiveListChartId(null)
      setEditorMode({ kind: 'empty' })
    },
    [applyNewDraft, applySelectedRecord],
  )

  const loadFirstPage = useCallback(
    async (target?: { chartId?: string | null; bookingId?: string | null; reload?: boolean; silent?: boolean; preserveDraft?: boolean }) => {
      if (!friendId) return
      overviewAbortRef.current?.abort()
      moreAbortRef.current?.abort()
      const controller = new AbortController()
      overviewAbortRef.current = controller
      const seq = ++requestSeqRef.current
      const selectionSeq = selectionSeqRef.current
      setOverviewRefreshing(true)
      setLoadingMore(false)
      const generationAtStart = scopeRef.current.generation
      const requestedAccountId = accountId

      if (!target?.silent) {
        setLoadStatus('loading')
        setLoadError(null)
      }
      setLoadMoreError(false)

      const selectionTarget = target && ('chartId' in target || 'bookingId' in target)
        ? { chartId: target.chartId ?? null, bookingId: target.bookingId ?? null }
        : retryTargetRef.current
      retryTargetRef.current = selectionTarget
      try {
        const res = await salonChartsApi.overview(friendId, {
          limit: 20,
          ...selectionTarget,
          accountId: requestedAccountId,
          reload: target?.reload ?? false,
          signal: controller.signal,
        })
        if (
          controller.signal.aborted
          || seq !== requestSeqRef.current
          || !mountedRef.current
          || generationAtStart !== scopeRef.current.generation
          || requestedAccountId !== scopeRef.current.accountId
        ) {
          return
        }
        if (!res.success) {
          setLoadError(new Error(res.error || 'カルテを読み込めませんでした'))
          if (target?.silent) { setOverviewRefreshError(true); return }
          setLoadStatus('error')
          return
        }
        if (target?.preserveDraft || selectionSeq !== selectionSeqRef.current) {
          setOverview(res.data)
          onOverviewMetaRef.current?.({ hasAnyContent: res.data.hasAnyContent, exactChartCount: !res.data.paging.hasMore ? res.data.items.length : undefined, readOnly: res.data.permissions.readOnly })
        } else applyOverviewResponse(res.data)
        setOverviewRefreshError(false)
        setLoadStatus('ready')
      } catch (caught) {
        if (
          controller.signal.aborted
          || seq !== requestSeqRef.current
          || !mountedRef.current
          || generationAtStart !== scopeRef.current.generation
          || requestedAccountId !== scopeRef.current.accountId
        ) {
          return
        }
        if (target?.silent) { setOverviewRefreshError(true); return }
        setLoadError(caught)
        setLoadStatus('error')
      } finally {
        if (seq === requestSeqRef.current && generationAtStart === scopeRef.current.generation) setOverviewRefreshing(false)
      }
    },
    [friendId, accountId, applyOverviewResponse],
  )

  useEffect(() => {
    const targetKey = JSON.stringify([friendId, accountId, initialChartId, initialBookingId])
    if (handledTargetRef.current === targetKey) return
    handledTargetRef.current = targetKey
    void loadFirstPage({
      chartId: initialChartId,
      bookingId: initialChartId ? null : initialBookingId,
    })
  }, [friendId, accountId, initialChartId, initialBookingId, loadFirstPage])

  const permissions = overview?.permissions
  const canCreate = Boolean(permissions?.canCreate && !permissions?.readOnly)
  const canEditNote = Boolean(permissions?.canEditNote && !permissions?.readOnly)
  const isPreviousStoreRecord = editorMode.kind === 'edit' && editorMode.chart.isFromPreviousStore
  const canEditCurrentRecord = Boolean(
    !midEditRestricted
    && !permissions?.readOnly
    && (
      (editorMode.kind === 'create' && canCreate)
      || (editorMode.kind === 'edit' && editorMode.chart.canEdit && !editorMode.chart.isFromPreviousStore)
    ),
  )
  const canArchiveCurrentRecord = Boolean(
    editorMode.kind === 'edit'
    && editorMode.chart.canArchive
    && permissions?.canArchive
    && !permissions?.readOnly,
  )

  const standardFeatureLock = usePermissionLockReason(canCreate, 'feature')
  const createLockReason = canCreate
    ? undefined
    : standardFeatureLock ?? (permissions?.readOnly ? PERMISSION_LOCK_REASON.viewer : PERMISSION_LOCK_REASON.feature)

  const standardNoteLock = usePermissionLockReason(canEditNote, 'feature')
  const noteLockReason = canEditNote
    ? undefined
    : standardNoteLock ?? (permissions?.readOnly ? PERMISSION_LOCK_REASON.viewer : PERMISSION_LOCK_REASON.feature)

  const standardEditLock = usePermissionLockReason(canEditCurrentRecord, 'feature')
  const fieldLockReason = isPreviousStoreRecord || midEditRestricted || canEditCurrentRecord
    ? undefined
    : standardEditLock ?? (permissions?.readOnly ? PERMISSION_LOCK_REASON.viewer : PERMISSION_LOCK_REASON.feature)

  const standardArchiveLock = usePermissionLockReason(canArchiveCurrentRecord, 'manager')
  const archiveLockReason = canArchiveCurrentRecord
    ? undefined
    : standardArchiveLock ?? (permissions?.readOnly ? PERMISSION_LOCK_REASON.viewer : PERMISSION_LOCK_REASON.manager)

  const isDirty = (editorMode.kind === 'create' || editorMode.kind === 'edit')
    && isSalonChartDraftDirty(draft, baselineDraft)

  const handleResetDraft = useCallback(() => {
    createAttemptRef.current = null
    updateAttemptRef.current = null
    onDraftCopy?.('')
    setDraft(baselineDraft)
    setSaveError('')
    setPhotoUploadError('')
    formErrorsRef.current.reset()
    if (editorMode.kind === 'create') {
      idempotencyKeyRef.current = newIdempotencyKey()
    }
  }, [baselineDraft, editorMode.kind, onDraftCopy])

  const { leaveTarget, confirmLeave, cancelLeave } = useUnsavedGuard({
    dirty: isDirty,
    busy: (saving && !refreshingSaved) || archiving || uploadingPhotoCount > 0,
    onDiscard: handleResetDraft,
  })

  const conflictContextKey = `${friendId}::${accountId ?? ''}::${editorMode.kind === 'edit' ? editorMode.chart.id : editorMode.kind}`
  const conflict = useSaveConflict<SalonChartDetail>({
    contextKey: conflictContextKey,
    fetchLatest: async () => {
      if (conflictChartRef.current) return conflictChartRef.current
      if (editorMode.kind !== 'edit') return null
      const res = await salonChartsApi.get(friendId, editorMode.chart.id, { accountId })
      if (!res.success) return null
      conflictChartRef.current = res.data.chart
      return res.data.chart
    },
    reload: async () => {
      const targetId = editorMode.kind === 'edit' ? editorMode.chart.id : conflictChartRef.current?.id ?? null
      conflictChartRef.current = null
      conflict.clear()
      await loadFirstPage({ chartId: targetId, reload: true })
    },
  })

  const chartScopeKey = editorMode.kind === 'edit'
    ? `chart:${editorMode.chart.id}`
    : editorMode.kind === 'create'
      ? `draft:${editorMode.draftSessionId}`
      : editorMode.kind

  const { stateOf: photoStateOf, retryPhoto } = useSalonChartPhotos({
    friendId,
    accountId,
    chartScopeKey,
    photos: editorMode.kind === 'edit' || editorMode.kind === 'create' ? draft.photos : [],
  })

  const executeNavigation = useCallback(
    async (nav: SalonChartPendingNavigation) => {
      if ((savingRef.current && !refreshingSaved) || archivingRef.current || uploadingPhotoCount > 0) return
      selectionSeqRef.current += 1
      detailAbortRef.current?.abort()
      setDetailLoading(false)
      if (refreshingSaved) {
        saveOperationRef.current += 1
        savingRef.current = false
        setSaving(false)
        setRefreshingSaved(false)
      }
      setPendingNav(null)
      clearUrlTarget()
      conflict.clear()
      if (nav.kind === 'new_walkin') {
        applyNewDraft(null, overview)
        return
      }
      if (nav.kind === 'select_restricted') {
        detailAbortRef.current?.abort()
        setDetailLoading(false)
        setActiveListChartId(nav.chartId)
        setEditorMode({
          kind: 'restricted',
          message: 'この日のカルテは担当スタッフとオーナー・管理者のみ閲覧できます',
        })
        return
      }
      // 閲覧可能な履歴カードを選んだら最新詳細を取得する。
      detailAbortRef.current?.abort()
      const controller = new AbortController()
      detailAbortRef.current = controller
      const generationAtStart = scopeRef.current.generation
      const requestedAccountId = accountId
      setDetailLoading(true)
      setSaveError('')
      try {
        const res = await salonChartsApi.get(friendId, nav.chartId, {
          accountId: requestedAccountId,
          signal: controller.signal,
        })
        if (
          controller.signal.aborted
          || !mountedRef.current
          || generationAtStart !== scopeRef.current.generation
          || requestedAccountId !== scopeRef.current.accountId
        ) {
          return
        }
        if (!res.success) {
          setSaveError(res.error || 'カルテを読み込めませんでした。')
          return
        }
        applySelectedRecord(res.data.chart)
      } catch (caught) {
        if (
          controller.signal.aborted
          || !mountedRef.current
          || generationAtStart !== scopeRef.current.generation
          || requestedAccountId !== scopeRef.current.accountId
        ) {
          return
        }
        if (caught instanceof ApiError && caught.status === 403) {
          setEditorMode({
            kind: 'restricted',
            message: 'この日のカルテは担当スタッフとオーナー・管理者のみ閲覧できます',
          })
          return
        }
        if (caught instanceof ApiError && caught.status === 410) {
          setEditorMode({
            kind: 'status_message',
            title: 'このカルテは保管されました',
            description: '最新の一覧を読み直して確認してください。',
          })
          return
        }
        setSaveError(describeApiFailure(caught, 'カルテの読み込み'))
      } finally {
        if (!controller.signal.aborted && generationAtStart === scopeRef.current.generation) {
          setDetailLoading(false)
        }
      }
    },
    [accountId, applyNewDraft, applySelectedRecord, clearUrlTarget, conflict, friendId, overview, refreshingSaved, uploadingPhotoCount],
  )

  const requestNavigation = useCallback(
    (nav: SalonChartPendingNavigation) => {
      if ((saving && !refreshingSaved) || archiving || uploadingPhotoCount > 0) return
      if (nav.kind === 'select_chart' && editorMode.kind === 'edit' && editorMode.chart.id === nav.chartId && !detailLoading) {
        return
      }
      if (isDirty) {
        setPendingNav(nav)
        return
      }
      void executeNavigation(nav)
    },
    [archiving, detailLoading, editorMode, executeNavigation, isDirty, saving, refreshingSaved, uploadingPhotoCount],
  )

  const handleLoadMore = async () => {
    const cursor = overview?.paging.nextCursor
    if (!cursor || loadingMore) return
    moreAbortRef.current?.abort()
    const controller = new AbortController()
    moreAbortRef.current = controller
    const generationAtStart = scopeRef.current.generation
    const requestedAccountId = accountId

    setLoadingMore(true)
    setLoadMoreError(false)
    try {
      const res = await salonChartsApi.overview(friendId, {
        limit: 20,
        cursor,
        accountId: requestedAccountId,
        signal: controller.signal,
      })
      if (
        controller.signal.aborted
        || !mountedRef.current
        || generationAtStart !== scopeRef.current.generation
        || requestedAccountId !== scopeRef.current.accountId
      ) {
        return
      }
      if (!res.success) {
        setLoadMoreError(true)
        return
      }
      setOverview((prev) => {
        if (!prev) return res.data
        const mergedItems = mergeSalonChartItems(prev.items, res.data.items)
        onOverviewMetaRef.current?.({
          hasAnyContent: prev.hasAnyContent || res.data.hasAnyContent,
          exactChartCount: !res.data.paging.hasMore ? mergedItems.length : undefined,
          readOnly: prev.permissions.readOnly,
        })
        return {
          ...prev,
          items: mergedItems,
          paging: res.data.paging,
        }
      })
    } catch {
      if (
        controller.signal.aborted
        || !mountedRef.current
        || generationAtStart !== scopeRef.current.generation
        || requestedAccountId !== scopeRef.current.accountId
      ) {
        return
      }
      setLoadMoreError(true)
    } finally {
      if (!controller.signal.aborted && generationAtStart === scopeRef.current.generation) {
        setLoadingMore(false)
      }
    }
  }

  const handlePhotoFiles = async (files: File[]) => {
    if (!canEditCurrentRecord || saving || archiving || files.length === 0) return
    setPhotoUploadError('')
    let plannedCount = draft.photos.length
    const generationAtStart = scopeRef.current.generation

    for (const file of files) {
      if (generationAtStart !== scopeRef.current.generation || !mountedRef.current) break;
      const validation = validateSalonChartPhotoFile(file, plannedCount)
      if (!validation.ok) {
        setPhotoUploadError(validation.reason)
        break
      }
      plannedCount += 1
      const controller = new AbortController()
      photoUploadAbortsRef.current.add(controller)
      const requestedAccountId = accountId
      setUploadingPhotoCount((c) => c + 1)

      try {
        const res = await salonChartsApi.uploadPhoto(friendId, file, {
          mimeType: validation.mimeType,
          filename: file.name,
          accountId: requestedAccountId,
          signal: controller.signal,
        })
        if (
          controller.signal.aborted
          || !mountedRef.current
          || generationAtStart !== scopeRef.current.generation
          || requestedAccountId !== scopeRef.current.accountId
        ) {
          continue
        }
        if (!res.success) {
          plannedCount -= 1
          setPhotoUploadError(res.error || '写真をアップロードできませんでした')
          continue
        }
        const added = toDraftPhotoFromUploaded(res.data.photo, res.data.scanStatus)
        setDraft((prev) => {
          if (prev.photos.length >= SALON_CHART_MAX_PHOTOS || prev.photos.some((p) => p.id === added.id)) {
            return prev
          }
          return { ...prev, photos: [...prev.photos, added] }
        })
      } catch (caught) {
        if (
          controller.signal.aborted
          || !mountedRef.current
          || generationAtStart !== scopeRef.current.generation
          || requestedAccountId !== scopeRef.current.accountId
        ) {
          continue
        }
        plannedCount -= 1
        if (caught instanceof ApiError && caught.status === 422 && caught.code === 'file_scan_blocked') {
          setPhotoUploadError('安全を確認できませんでした。別の画像を選んでください')
        } else if (caught instanceof ApiError && caught.status === 400) {
          setPhotoUploadError('JPEG・PNG・WebPの画像を選んでください')
        } else {
          setPhotoUploadError(describeApiFailure(caught, '写真のアップロード'))
        }
      } finally {
        photoUploadAbortsRef.current.delete(controller)
        if (generationAtStart === scopeRef.current.generation) {
          setUploadingPhotoCount((c) => Math.max(0, c - 1))
        }
      }
    }
  }

  const handleRemovePhoto = (photoId: string) => {
    if (!canEditCurrentRecord || saving || archiving) return
    setPhotoUploadError('')
    setDraft((prev) => ({
      ...prev,
      photos: prev.photos.filter((p) => p.id !== photoId),
    }))
  }

  const handleRefreshPendingPhotos = async () => {
    setPhotoUploadError('')
    const generation = scopeRef.current.generation
    const pending = draft.photos.filter(photo => photo.scanStatus === 'pending')
    for (const photo of pending) {
      try {
        await salonChartsApi.fetchPhotoBlob(photo.id, { accountId })
        if (!mountedRef.current || generation !== scopeRef.current.generation) return
        setDraft(prev => ({ ...prev, photos: prev.photos.map(item => item.id === photo.id ? { ...item, scanStatus: 'clean' } : item) }))
      } catch {
        if (!mountedRef.current || generation !== scopeRef.current.generation) return
        setPhotoUploadError('写真をまだ確認できません。少し待って再確認するか、写真を外してください。')
      }
    }
  }

  const handleSaveRecord = async () => {
    if (detailLoading || !canEditCurrentRecord || savingRef.current || archivingRef.current || uploadingPhotoCount > 0) return
    setSaveError('')
    formErrors.reset()

    const localErrors: Record<string, string> = {}
    if (!draft.visitDate.trim()) {
      localErrors.visitDate = '来店日を入力してください'
    }
    if (!draft.treatmentSummary.trim()) {
      localErrors.treatmentSummary = '施術内容を入力してください'
    } else if (countCodePoints(draft.treatmentSummary) > 4000) {
      localErrors.treatmentSummary = '施術内容は4,000文字以内で入力してください'
    }
    if (countCodePoints(draft.formulaNote) > 4000) {
      localErrors.formulaNote = '使った薬剤・配合は4,000文字以内で入力してください'
    }
    if (countCodePoints(draft.nextProposal) > 2000) {
      localErrors.nextProposal = '次回の提案は2,000文字以内で入力してください'
    }
    if (countCodePoints(draft.cautionNote) > 2000) {
      localErrors.cautionNote = 'この日の注意・引き継ぎは2,000文字以内で入力してください'
    }
    if (countCodePoints(draft.menuSummary) > 200) {
      localErrors.menuSummary = 'メニューは200文字以内で入力してください'
    }
    if (
      draft.visibilityScope === 'assigned_and_managers'
      && !permissions?.canBypassAssignedRestriction
      && (!draft.staffId || !permissions?.myStaffIds.includes(draft.staffId))
    ) {
      localErrors.staffId = '「担当スタッフとオーナー・管理者のみ」にする場合は、担当スタッフにご自身を選んでください'
    }
    if (draft.photos.some((p) => p.scanStatus === 'quarantined' || p.scanStatus === 'rejected')) {
      setPhotoUploadError('安全を確認できなかった写真を取り除いてから保存してください')
      return
    }
    if (Object.keys(localErrors).length > 0) {
      formErrors.apply(localErrors)
      return
    }

    const payload = {
      bookingId: draft.bookingId,
      staffId: draft.staffId || null,
      visitDate: draft.visitDate.trim(),
      visitTimeLabel: buildVisitTimeLabel(draft),
      menuSummary: draft.menuSummary,
      visibilityScope: draft.visibilityScope,
      treatmentSummary: draft.treatmentSummary,
      formulaNote: draft.formulaNote,
      nextProposal: draft.nextProposal,
      cautionNote: draft.cautionNote,
      photos: draft.photos.map((p) => ({ id: p.id, caption: p.caption })),
    }

    const saveOperation = ++saveOperationRef.current
    savingRef.current = true
    setSaving(true)
    const generationAtStart = scopeRef.current.generation
    const requestedAccountId = accountId

    try {
      if (editorMode.kind === 'create') {
        const res = await salonChartsApi.create(
          friendId,
          payload,
          idempotencyKeyRef.current,
          { accountId: requestedAccountId },
        )
        if (
          !mountedRef.current
          || generationAtStart !== scopeRef.current.generation
          || requestedAccountId !== scopeRef.current.accountId
        ) {
          return
        }
        if (!res.success) {
          setSaveError(res.error || 'カルテを保存できませんでした。もう一度お試しください。')
          return
        }
        if (res.data.replayed && !matchesSubmittedRecord(res.data.chart, payload)) {
          conflictChartRef.current = res.data.chart
          conflict.mark(res.data.chart.updatedAt)
          return
        }
        updateAttemptRef.current = null
        conflict.clear()
        setEditorMode({ kind: 'edit', chart: res.data.chart })
        setActiveListChartId(res.data.chart.id)
        setBaselineDraft(draft)
        setRefreshingSaved(true)
        notifyToast('カルテを保存しました', { tone: 'success' })
        clearUrlTarget()
        // 保存後は古い nextCursor を使い続けず、必ず先頭（1ページ目）から取り直す。
        await loadFirstPage({ chartId: res.data.chart.id, reload: true, silent: true, preserveDraft: true })
      } else if (editorMode.kind === 'edit') {
        const res = await salonChartsApi.update(
          friendId,
          editorMode.chart.id,
          {
            ...payload,
            expectedVersion: editorMode.chart.lockVersion,
          },
          { accountId: requestedAccountId },
        )
        if (
          !mountedRef.current
          || generationAtStart !== scopeRef.current.generation
          || requestedAccountId !== scopeRef.current.accountId
        ) {
          return
        }
        if (!res.success) {
          setSaveError(res.error || 'カルテを保存できませんでした。もう一度お試しください。')
          return
        }
        updateAttemptRef.current = null
        conflict.clear()
        setEditorMode({ kind: 'edit', chart: res.data.chart })
        setActiveListChartId(res.data.chart.id)
        setBaselineDraft(draft)
        setRefreshingSaved(true)
        notifyToast('カルテを保存しました', { tone: 'success' })
        await loadFirstPage({ chartId: res.data.chart.id, reload: true, silent: true, preserveDraft: true })
      }
    } catch (caught) {
      if (
        !mountedRef.current
        || generationAtStart !== scopeRef.current.generation
        || requestedAccountId !== scopeRef.current.accountId
      ) {
        return
      }
      if (editorMode.kind === 'create' && (!(caught instanceof ApiError) || caught.status >= 500)) createAttemptRef.current ??= payload
      if (caught instanceof ApiError && (caught.status === 400 || caught.status === 422)) {
        updateAttemptRef.current = null
        if (caught.fields?.photos) {
          setPhotoUploadError(caught.fields.photos)
        }
        if (formErrors.capture(caught)) {
          return
        }
      }
      if (caught instanceof ApiError && caught.status === 403 && caught.code === 'chart_restricted') {
        // 競合中に他担当の限定カルテへ変えられた場合：相手の最新本文は出さず、自分の下書きだけを保護表示する。
        conflict.clear()
        setMidEditRestricted(true)
        return
      }
      if (isSaveConflict(caught) && caught instanceof ApiError && ['photo_attach_conflict', 'file_scan_pending', 'photo_uploading'].includes(caught.code ?? '')) {
        if (caught.code !== 'photo_attach_conflict') {
          setDraft(prev => ({ ...prev, photos: prev.photos.map(photo => ({ ...photo, scanStatus: 'pending' })) }))
        }
        setPhotoUploadError(caught.code === 'photo_attach_conflict' ? `写真を添付できません。選んだ写真（${draft.photos.map(photo => photo.filename || photo.id).join('、')}）を確認し、選び直してください。` : '写真を確認中です。再確認してから保存してください。')
        return
      }
      if (isSaveConflict(caught) && caught instanceof ApiError && ['booking_chart_already_exists', 'idempotency_conflict'].includes(caught.code ?? '')) {
        setSaveError(caught.code === 'booking_chart_already_exists' ? 'この予約のカルテは作成済みです。下書きをコピーしてから、この予約のカルテを開いてください。' : '保存できている可能性があります。下書きをコピーし、来店履歴で保存内容を確認してください。')
        if (caught.code === 'idempotency_conflict' && createAttemptRef.current) {
          try {
            const replay = await salonChartsApi.create(friendId, createAttemptRef.current, idempotencyKeyRef.current, { accountId })
            if (!mountedRef.current || generationAtStart !== scopeRef.current.generation) return
            if (replay.success) {
              if (!matchesSubmittedRecord(replay.data.chart, createAttemptRef.current)) {
                conflictChartRef.current = replay.data.chart
                conflict.mark(replay.data.chart.updatedAt)
                return
              }
              setRecoveryChartId(null)
              setEditorMode({ kind: 'edit', chart: replay.data.chart })
              setBaselineDraft(createDraftFromRecord(replay.data.chart))
              setActiveListChartId(replay.data.chart.id)
              setSaveError('保存済みのカルテを確認しました。書き足した内容は残っています。内容を確認して保存してください。')
              return
            }
          } catch (replayError) {
            if (!mountedRef.current || generationAtStart !== scopeRef.current.generation) return
            if (replayError instanceof ApiError && (replayError.status === 403 || replayError.status === 410 || replayError.code === 'idempotency_target_unavailable')) { setSaveError('保存先を開けません。下書きをコピーして担当スタッフまたは管理者に確認してください。'); return }
            setSaveError('保存内容を確認できません。下書きをコピーし、来店履歴を確認してください。')
          }
        }
        try {
        const result = await salonChartsApi.overview(friendId, { bookingId: draft.bookingId, accountId, reload: true })
        if (!mountedRef.current || generationAtStart !== scopeRef.current.generation) return
        if (result.success) {
          setOverview(result.data)
          const selected = result.data.selectedChart
          const match = draft.bookingId
            ? selected?.bookingId === draft.bookingId ? selected : result.data.items.find(item => item.bookingId === draft.bookingId)
            : null
          setRecoveryChartId(match?.id ?? null)
          if (result.data.selection.status === 'restricted') setSaveError('この予約のカルテは担当スタッフまたは管理者に確認してください。下書きをコピーして残せます。')
        }
        } catch {
          // 一覧を確認できなくても、下書きと次の操作の案内を残す。
        }
        return
      }
      if (isSaveConflict(caught) && caught instanceof ApiError && caught.code !== 'version_conflict') {
        const messages: Record<string, string> = {
          idempotency_target_unavailable: '保存先は保管されたか閲覧範囲が変わりました。下書きをコピーして担当スタッフまたは管理者に確認してください。',
          friend_deleting: 'この友だちは削除中です。下書きをコピーして管理者に確認してください。',
          chart_from_previous_store: '前の店のカルテは変更できません。下書きをコピーして管理者に確認してください。',
          tenant_purging: 'この店舗は削除中です。下書きをコピーして管理者に確認してください。',
        }
        setSaveError(messages[caught.code ?? ''] ?? '保存できませんでした。下書きを残しています。時間をおいてもう一度お試しください。')
        return
      }
      if (isSaveConflict(caught)) {
        const extracted = extractConflictRecord(caught)
        if (extracted.currentRecord && updateAttemptRef.current
          && JSON.stringify(createDraftFromRecord(extracted.currentRecord)) === JSON.stringify(updateAttemptRef.current)) {
          setEditorMode({ kind: 'edit', chart: extracted.currentRecord })
          setBaselineDraft(createDraftFromRecord(extracted.currentRecord))
          updateAttemptRef.current = null
          setSaveError('保存済みの内容を確認しました。書き足した内容を確認して保存してください。')
          return
        }
        conflictChartRef.current = extracted.currentRecord
        conflict.mark(extracted.updatedAt)
        return
      }
      if (editorMode.kind === 'edit' && (!(caught instanceof ApiError) || caught.status >= 500)) updateAttemptRef.current ??= draft
      setSaveError(describeApiFailure(caught, 'カルテの保存'))
    } finally {
      if (saveOperation === saveOperationRef.current && generationAtStart === scopeRef.current.generation) {
        savingRef.current = false
        setSaving(false)
        setRefreshingSaved(false)
      }
    }
  }

  const handleConfirmArchive = async () => {
    if (editorMode.kind !== 'edit' || !canArchiveCurrentRecord || archivingRef.current || savingRef.current) return
    archivingRef.current = true
    setArchiving(true)
    setArchiveError('')
    const targetRecord = editorMode.chart
    const generationAtStart = scopeRef.current.generation
    const requestedAccountId = accountId

    try {
      const res = await salonChartsApi.archive(
        friendId,
        targetRecord.id,
        targetRecord.lockVersion,
        { accountId: requestedAccountId },
      )
      if (
        !mountedRef.current
        || generationAtStart !== scopeRef.current.generation
        || requestedAccountId !== scopeRef.current.accountId
      ) {
        return
      }
      if (!res.success) {
        setArchiveError(res.error || 'カルテを保管できませんでした。もう一度お試しください。')
        return
      }
      setArchiveDialogOpen(false)
      conflict.clear()
      setEditorMode({ kind: 'status_message', title: 'このカルテは保管されました', description: '左の来店履歴からほかのカルテを選ぶか、新しく来店を追加してください。' })
      setActiveListChartId(null)
      setOverview(prev => prev ? { ...prev, items: prev.items.filter(item => item.id !== targetRecord.id) } : prev)
      notifyToast('カルテを保管しました', { tone: 'success' })
      clearUrlTarget()
      await loadFirstPage({ chartId: null, bookingId: null, reload: true, silent: true })
    } catch (caught) {
      if (
        !mountedRef.current
        || generationAtStart !== scopeRef.current.generation
        || requestedAccountId !== scopeRef.current.accountId
      ) {
        return
      }
      if (isSaveConflict(caught) && caught instanceof ApiError && caught.code === 'version_conflict') {
        setArchiveDialogOpen(false)
        const extracted = extractConflictRecord(caught)
        conflictChartRef.current = extracted.currentRecord
        conflict.mark(extracted.updatedAt)
        return
      }
      setArchiveError(describeApiFailure(caught, 'カルテの保管'))
    } finally {
      archivingRef.current = false
      if (generationAtStart === scopeRef.current.generation) {
        setArchiving(false)
      }
    }
  }

  const staffPickerItems = useMemo(() => {
    const list = (overview?.staffOptions ?? []).map((staff) => ({
      id: staff.id,
      name: staff.isSelf ? `${staff.displayName}（自分）` : staff.displayName,
    }))
    if (
      editorMode.kind === 'edit'
      && editorMode.chart.staffId
      && !list.some((opt) => opt.id === editorMode.chart.staffId)
    ) {
      list.unshift({
        id: editorMode.chart.staffId,
        name: `${editorMode.chart.staffName || '退職したスタッフ'}（退職・無効）`,
      })
    }
    return list
  }, [editorMode, overview?.staffOptions])

  return {
    recoveryChartId,
    overviewRefreshError,
    overviewRefreshing,
    loadStatus,
    loadError,
    overview,
    editorMode,
    draft,
    setDraft,
    activeListChartId,
    detailLoading,
    loadingMore,
    loadMoreError,
    uploadingPhotoCount,
    photoUploadError,
    zoomPhotoId,
    setZoomPhotoId,
    saving,
    saveError,
    setSaveError,
    midEditRestricted,
    archiveDialogOpen,
    setArchiveDialogOpen,
    archiving,
    archiveError,
    setArchiveError,
    pendingNav,
    setPendingNav,
    formErrors,
    canCreate,
    canEditNote,
    isPreviousStoreRecord,
    canEditCurrentRecord,
    createLockReason,
    noteLockReason,
    fieldLockReason,
    archiveLockReason,
    isDirty,
    refreshingSaved,
    leaveTarget,
    confirmLeave,
    cancelLeave,
    conflict,
    photoStateOf,
    retryPhoto,
    staffPickerItems,
    loadFirstPage,
    handleResetDraft,
    executeNavigation,
    requestNavigation,
    handleLoadMore,
    handlePhotoFiles,
    handleRemovePhoto,
    handleRefreshPendingPhotos,
    handleSaveRecord,
    handleConfirmArchive,
  }
}
