'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, type ComponentPropsWithoutRef } from 'react'
import { Archive, Check, Lock, Plus, X } from 'lucide-react'
import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import { requestUnsavedAction } from '@/lib/unsaved-action'
import CopyTextButton from '@/components/shared/copy-text-button'
import DateField from '@/components/shared/date-field'
import Dialog from '@/components/shared/dialog'
import { EntityPickerField } from '@/components/shared/entity-picker'
import { Field, FieldError } from '@/components/shared/form-controls'
import IconButton from '@/components/shared/icon-button'
import { InboxHistoryButton } from '@/components/shared/inbox-list'
import ListState from '@/components/shared/list-state'
import MediaSlot from '@/components/shared/media-slot'
import Notice from '@/components/shared/notice'
import PermissionGatedButton from '@/components/shared/permission-gated-button'
import {
  SaveConflictBand,
  SaveConflictCompareDialog,
  saveConflictTitle,
} from '@/components/shared/save-conflict'
import { SaveErrorField, SaveErrorScope } from '@/components/shared/save-form-errors'
import Select from '@/components/shared/select'
import { SettingsFormRow } from '@/components/shared/settings-form-card'
import { DelayedSkeleton, Skeleton } from '@/components/shared/skeleton'
import StatusBadge from '@/components/shared/status-badge'
import StickyBar, { StickyBarAction } from '@/components/shared/sticky-bar'
import { TextArea, TextField } from '@/components/shared/text-field'
import TextLink from '@/components/shared/text-link'
import TimeFieldV8 from '@/components/shared/time-field-v8'
import { formatNumber } from '@/lib/format'
import { UnsavedLeaveDialog } from '@/lib/unsaved-leave-dialog'
import type { SalonChartVisibilityScope } from '@/lib/api/salon-charts'
import {
  SALON_CHART_MAX_PHOTO_BYTES,
  SALON_CHART_MAX_PHOTOS,
  SALON_CHART_PHOTO_ACCEPT,
  SALON_CHART_VISIBILITY_OPTIONS,
  buildSalonChartConflictLines,
  buildVisitTimeLabel,
  countCodePoints,
  formatChartHeadingTitle,
  formatChartListDate,
  formatProtectedDraftCopyText,
  formatReadOnlyVisitDate,
  shortBookingCode,
  visibilityScopeLabel,
} from './salon-chart-model'
import SalonChartNoteCard from './salon-chart-note-card'
import styles from './salon-chart-tab.module.css'
import { useSalonChartController, type SalonChartTabProps } from './use-salon-chart-controller'

function rememberScroll(el: HTMLElement): () => void {
  const positions: [Element, number, number][] = []
  for (let parent = el.parentElement; parent; parent = parent.parentElement) {
    positions.push([parent, parent.scrollTop, parent.scrollLeft])
  }
  return () => { for (const [parent, top, left] of positions) { parent.scrollTop = top; parent.scrollLeft = left } }
}

export function syncAutoGrowTextareaHeight(el: HTMLTextAreaElement | null): void {
  if (!el) return
  const restoreScroll = rememberScroll(el)
  el.style.height = 'auto'
  if (el.scrollHeight > 0) {
    const borderOffset = Math.max(0, el.offsetHeight - el.clientHeight)
    el.style.height = `${el.scrollHeight + borderOffset}px`
  }
  restoreScroll()
}

function AutoGrowTextArea({ paired = false, ...props }: ComponentPropsWithoutRef<typeof TextArea> & { paired?: boolean }) {
  const innerRef = useRef<HTMLTextAreaElement | null>(null)
  const lastWidthRef = useRef<number>(-1)

  const sync = useCallback(() => {
    const el = innerRef.current
    if (!el) return
    if (!paired) { syncAutoGrowTextareaHeight(el); return }
    const row = el.closest('[data-paired-fields]')
    const fields = Array.from(row?.querySelectorAll('textarea') ?? [])
    const restoreScroll = rememberScroll(el)
    fields.forEach(field => { field.style.height = 'auto'; field.style.resize = 'none' })
    const height = Math.max(...fields.map(field => field.scrollHeight + Math.max(0, field.offsetHeight - field.clientHeight)))
    if (height > 0) fields.forEach(field => { field.style.height = `${height}px` })
    restoreScroll()
  }, [paired])

  useLayoutEffect(() => {
    sync()
  }, [props.value, props.readOnly, sync])

  useEffect(() => {
    const el = innerRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    lastWidthRef.current = el.clientWidth
    const observer = new ResizeObserver(() => {
      if (!innerRef.current) return
      const width = innerRef.current.clientWidth
      if (width !== lastWidthRef.current) {
        lastWidthRef.current = width
        sync()
      }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [sync])

  return <TextArea {...props} ref={innerRef} />
}

export default function SalonChartTab(props: SalonChartTabProps) {
  const { friendId, accountId, initialChartId, initialBookingId } = props
  const {
    recoveryChartId,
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
    overviewRefreshError,
    overviewRefreshing,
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
  } = useSalonChartController(props)

  useEffect(() => {
    props.onDraftCopy?.(isDirty ? formatProtectedDraftCopyText(draft) : '')
  }, [draft, isDirty, props.onDraftCopy])

  if (loadStatus === 'loading') {
    return (
      <div className={styles.root} aria-busy="true" aria-label="カルテを読み込んでいます">
        <DelayedSkeleton
          loading
          skeleton={
            <div className={styles.columns}>
              <div className={styles.leftRail}>
                <Card layout="vertical" padding="default" gap="tight">
                  <div className={styles.skeletonStack}>
                    <Skeleton width="55%" height={20} />
                    <Skeleton width="100%" height={72} />
                  </div>
                </Card>
                <Card layout="vertical" padding="default" gap="tight">
                  <div className={styles.skeletonStack}>
                    <Skeleton width="45%" height={20} />
                    <Skeleton width="100%" height={68} />
                    <Skeleton width="100%" height={68} />
                    <Skeleton width="100%" height={68} />
                  </div>
                </Card>
              </div>
              <div className={styles.rightMain}>
                <Card layout="vertical" padding="default" gap="normal">
                  <div className={styles.skeletonStack}>
                    <Skeleton width="48%" height={24} />
                    <Skeleton width="100%" height={36} />
                    <Skeleton width="100%" height={110} />
                    <Skeleton width="100%" height={96} />
                  </div>
                </Card>
              </div>
            </div>
          }
        />
      </div>
    )
  }

  if (loadStatus === 'error' || !overview) {
    return (
      <div className={styles.root}>
        <ListState
          kind="error"
          title="カルテを読み込めませんでした"
          error={loadError ?? undefined}
          onRetry={() => void loadFirstPage({ reload: true, silent: true })}
        />
      </div>
    )
  }

  const visitCountLabel = !overview.paging.hasMore
    ? `これまでの記録 ${formatNumber(overview.items.length)} 件`
    : `${formatNumber(overview.items.length)} 件以上`

  const headingTitle = editorMode.kind === 'create'
    ? formatChartHeadingTitle(draft.visitDate, true)
    : editorMode.kind === 'edit'
      ? formatChartHeadingTitle(draft.visitDate || editorMode.chart.visitDate, false)
      : '来店カルテ'

  const currentStaffName = (() => {
    if (draft.staffId) {
      const found = overview.staffOptions.find((s) => s.id === draft.staffId)
      if (found) return found.displayName
      if (editorMode.kind === 'edit' && editorMode.chart.staffId === draft.staffId) {
        return `${editorMode.chart.staffName || '退職したスタッフ'}${editorMode.chart.staffIsRetired ? '（退職）' : ''}`
      }
    }
    return '未設定'
  })()

  const shownTimeSummary = buildVisitTimeLabel(draft) || '時刻未設定'
  const linkedBookingId = draft.bookingId
  const hasPendingScanPhoto = draft.photos.some((p) => p.scanStatus === 'pending')
  const zoomedPhoto = zoomPhotoId ? draft.photos.find((p) => p.id === zoomPhotoId) ?? null : null
  const zoomedPhotoState = zoomPhotoId ? photoStateOf(zoomPhotoId) : null

  const compareLines = conflict.latest
    ? buildSalonChartConflictLines(draft, conflict.latest, overview.staffOptions)
    : null

  const showEditorForm = editorMode.kind === 'create' || editorMode.kind === 'edit'
  const showSaveStickyBar = showEditorForm && !isPreviousStoreRecord

  return (
    <div className={styles.root}>
      <Notice
        tone="info"
        heading="見られる人：この店舗のスタッフ全員（お客さまには非公開）"
      >
        お客さまのLINE・予約画面には一切表示されません。予約の詳細画面の「この予約のカルテを開く」からも、該当日の記録が直接開きます。
      </Notice>

      {overviewRefreshError ? <ListState kind="error" title="一覧と毎回の注意を最新にできていません" action={<Button variant="secondary" busy={overviewRefreshing} busyLabel="読み込み中…" onClick={() => void loadFirstPage({ reload: true, silent: true, preserveDraft: true })}>もう一度読み込む</Button>} /> : null}
      <div className={styles.columns}>
        {/* 左列（320px）：毎回の注意（固定）＋ 来店履歴 */}
        <div className={styles.leftRail}>
          <SalonChartNoteCard
            friendId={friendId}
            accountId={accountId}
            note={overview.note}
            previousNotes={overview.previousNotes}
            visitCountLabel={overview.items.length > 0 ? visitCountLabel : null}
            canEditNote={canEditNote}
            noteLockReason={noteLockReason}
            onSaved={async () => {
              const currentId = editorMode.kind === 'edit' ? editorMode.chart.id : null
              await loadFirstPage({ chartId: currentId, reload: true, silent: true, preserveDraft: true })
            }}
          />

          <Card layout="vertical" padding="default" gap="var(--polish-space-field)">
            <div className={styles.historyHead}>
              <div className={styles.historyTitleGroup}>
                <h3 className={styles.historyTitle}>来店履歴</h3>
                <p className={styles.historySub}>予約の詳細からも該当日のカルテを直接開けます</p>
              </div>
              <PermissionGatedButton
                allowed={canCreate}
                deniedReason={createLockReason}
                size="compact"
                variant="secondary"
                disabled={(saving && !refreshingSaved) || archiving || uploadingPhotoCount > 0}
                onClick={() => requestNavigation({ kind: 'new_walkin' })}
              >
                <Plus size={16} aria-hidden="true" />来店を追加
              </PermissionGatedButton>
            </div>

            {overview.items.length === 0 ? (
              <ListState
                kind="empty"
                density="compact"
                title="まだカルテがありません"
                description="来店ごとの施術や薬剤を記録すると、新しい順にここへ並びます。"
              />
            ) : (
              <div className={styles.historyList} role="list" aria-label="来店カルテの履歴">
                {overview.items.map((item) => {
                  const dateInfo = formatChartListDate(item.visitDate)
                  const isSelected = activeListChartId === item.id && editorMode.kind !== 'create'
                  const prevLabel = item.isFromPreviousStore
                    ? item.previousStoreLabel ?? `前の店：${item.previousStoreName || '前の店舗'}`
                    : null

                  if (item.restricted) {
                    const restrictedMeta = `担当 ${item.staffName || '未設定'}`
                    return (
                      <div key={item.id} role="listitem">
                        <Card
                          as="button"
                          padding="compact"
                          selected={isSelected}
                          className={styles.historyEntry}
                          aria-label={`${dateInfo.full} の来店カルテ（担当・管理者のみ）を開く`}
                          aria-current={isSelected ? 'true' : undefined}
                          onClick={() => requestNavigation({ kind: 'select_restricted', chartId: item.id })}
                        >
                          <div className={styles.historyItemInner}>
                            <div className={styles.historyItemTop}>
                              <span className={styles.historyDate} title={dateInfo.full}>{dateInfo.short}</span>
                              <StatusBadge tone="neutral" size="compact">担当・管理者</StatusBadge>
                            </div>
                            {prevLabel ? (
                              <div className={styles.badgeRow}>
                                <StatusBadge tone="neutral" size="compact">{prevLabel}</StatusBadge>
                              </div>
                            ) : null}
                            <p className={styles.historyMeta} title={restrictedMeta}>{restrictedMeta}</p>
                          </div>
                        </Card>
                      </div>
                    )
                  }

                  const summaryLine = item.menuSummary.trim() || item.treatmentPreview.trim() || '施術記録'
                  const metaLine = [
                    `担当 ${item.staffName || '未設定'}`,
                    `写真 ${formatNumber(item.photoCount)}枚`,
                    item.bookingId ? `予約 ${shortBookingCode(item.bookingId)}` : '予約なし',
                  ].join('・')

                  return (
                    <div key={item.id} role="listitem">
                      <Card
                        as="button"
                        padding="compact"
                        selected={isSelected}
                        className={styles.historyEntry}
                        aria-label={`${dateInfo.full} ${summaryLine} の来店カルテを開く`}
                        aria-current={isSelected ? 'true' : undefined}
                        onClick={() => requestNavigation({ kind: 'select_chart', chartId: item.id })}
                      >
                        <div className={styles.historyItemInner}>
                          <div className={styles.historyItemTop}>
                            <span className={styles.historyDate} title={dateInfo.full}>{dateInfo.short}</span>
                            <StatusBadge
                              tone={item.visibilityScope === 'all_staff' ? 'info' : 'neutral'}
                              size="compact"
                            >
                              {item.visibilityScope === 'all_staff' ? '店舗全員' : '担当・管理者'}
                            </StatusBadge>
                          </div>
                          {prevLabel ? (
                            <div className={styles.badgeRow}>
                              <StatusBadge tone="neutral" size="compact">{prevLabel}</StatusBadge>
                            </div>
                          ) : null}
                          <p className={styles.historyMenu} title={summaryLine}>{summaryLine}</p>
                          <p className={styles.historyMeta} title={metaLine}>{metaLine}</p>
                        </div>
                      </Card>
                    </div>
                  )
                })}
              </div>
            )}

            {overview.paging.hasMore && overview.paging.nextCursor ? (
              <div className={styles.loadMoreArea}>
                {loadMoreError ? (
                  <>
                    <Notice tone="danger" density="compact">
                      続きを読み込めませんでした。もう一度お試しください。
                    </Notice>
                    <Button
                      variant="secondary"
                      disabled={loadingMore}
                      busy={loadingMore}
                      busyLabel="読み込み中…"
                      onClick={() => void handleLoadMore()}
                    >
                      もう一度読み込む
                    </Button>
                  </>
                ) : (
                  <InboxHistoryButton
                    context="list"
                    busy={loadingMore}
                    onClick={() => void handleLoadMore()}
                  >
                    さらに読み込む
                  </InboxHistoryButton>
                )}
              </div>
            ) : null}
          </Card>
        </div>

        {/* 右列：選択中または新規作成中のカルテ */}
        <div className={styles.rightMain}>
          {detailLoading ? (
            <Card layout="vertical" padding="default" gap="normal">
              <DelayedSkeleton
                loading
                skeleton={
                  <div className={styles.skeletonStack}>
                    <Skeleton width="45%" height={24} />
                    <Skeleton width="100%" height={36} />
                    <Skeleton width="100%" height={110} />
                  </div>
                }
              />
            </Card>
          ) : editorMode.kind === 'restricted' ? (
            <Card padding="roomy">
              <ListState
                kind="empty"
                emptyPreset="readonly"
                icon={<Lock size={20} aria-hidden="true" />}
                title={editorMode.message}
                description="担当スタッフ本人と、この店舗のオーナー・管理者のみ内容を確認できます。"
              />
            </Card>
          ) : editorMode.kind === 'status_message' ? (
            <Card padding="roomy">
              <ListState
                kind="empty"
                emptyPreset="readonly"
                title={editorMode.title}
                description={editorMode.description}
              />
            </Card>
          ) : editorMode.kind === 'empty' ? (
            <Card padding="roomy">
              <ListState
                kind="empty"
                title="最初のカルテを書く"
                description="施術内容や使った薬剤・配合、仕上がりの写真を記録しておくと、次回の来店時にすぐ確認できます。"
                action={
                  <PermissionGatedButton
                    allowed={canCreate}
                    deniedReason={createLockReason}
                    variant="primary"
                    onClick={() => requestNavigation({ kind: 'new_walkin' })}
                  >
                    来店カルテを作る
                  </PermissionGatedButton>
                }
              />
            </Card>
          ) : (
            <>
              {conflict.conflict ? (
                <>
                <SaveConflictBand
                  footer={<><CopyTextButton value={formatProtectedDraftCopyText(draft)} label="下書きをコピーする" aria-label="下書きをコピーする" /><p className={styles.photoNote}>写真と写真の説明はコピーに含まれません。</p></>}
                  title={saveConflictTitle(conflict.conflict.updatedAt, 'カルテ', headingTitle)}
                  compareBusy={conflict.compareBusy}
                  onCompare={() => void conflict.compare()}
                  onReload={() => requestUnsavedAction(() => void conflict.reloadLatest())}
                />
                </>
              ) : null}

              {midEditRestricted ? (
                <Notice
                  tone="warn"
                  role="alert"
                  heading="このカルテは担当スタッフとオーナー・管理者のみに変更されました"
                  action={<CopyTextButton value={formatProtectedDraftCopyText(draft)} label="下書きをコピーする" aria-label="下書きをコピーする" />}
                >
                  下書きをコピーして管理者に確認してください。入力していた文字と選んだ写真は消さずに保護しています。写真と写真の説明はコピーに含まれません。
                </Notice>
              ) : null}

              {saveError ? (
                <Notice tone="danger" message={saveError} footer="写真と写真の説明はコピーに含まれません。" onClose={() => setSaveError('')}
                  action={<><CopyTextButton value={formatProtectedDraftCopyText(draft)} label="下書きをコピーする" aria-label="下書きをコピーする" />{recoveryChartId ? <Button variant="secondary" onClick={() => requestNavigation({ kind: 'select_chart', chartId: recoveryChartId })}>この予約のカルテを開く</Button> : null}</>} />
              ) : null}

              {isPreviousStoreRecord && editorMode.kind === 'edit' ? (
                <Notice tone="info" density="compact">
                  {`${editorMode.chart.previousStoreLabel ?? `前の店：${editorMode.chart.previousStoreName || '前の店舗'}`}で記録されたカルテのため、閲覧のみできます。`}
                </Notice>
              ) : !canEditCurrentRecord && !midEditRestricted && !overview.permissions.readOnly ? (
                <Notice tone="info" density="compact">
                  このカルテは閲覧のみできます。
                </Notice>
              ) : null}

              <SaveErrorScope errors={formErrors}>
                <Card layout="vertical" padding="default" gap="var(--polish-space-card)">
                  <div className={styles.chartHead}>
                    <div className={styles.chartHeadTop}>
                      <h3 className={styles.chartTitle} title={headingTitle}>{headingTitle}</h3>
                      <div className={styles.badgeRow}>
                        {isPreviousStoreRecord && editorMode.kind === 'edit' ? (
                          <StatusBadge tone="neutral">
                            {editorMode.chart.previousStoreLabel ?? `前の店：${editorMode.chart.previousStoreName || '前の店舗'}`}
                          </StatusBadge>
                        ) : null}
                        <StatusBadge tone="info">お客さま非公開</StatusBadge>
                      </div>
                    </div>
                    <p className={styles.chartSub}>
                      <span className={styles.chartSubItem}>
                        <span>{shownTimeSummary}</span>
                        <span className={styles.chartSubSep} aria-hidden="true">／</span>
                      </span>
                      <span className={styles.chartSubItem}>
                        <span className={styles.chartSubText} title={`担当：${currentStaffName}`}>
                          {`担当：${currentStaffName}`}
                        </span>
                        {linkedBookingId ? (
                          <span className={styles.chartSubSep} aria-hidden="true">／</span>
                        ) : null}
                      </span>
                      {linkedBookingId ? (
                        <span className={styles.chartSubItem}>
                          {isPreviousStoreRecord ? (
                            <span title={linkedBookingId}>{`予約 ${shortBookingCode(linkedBookingId)}`}</span>
                          ) : (
                            <TextLink
                              inline
                              href={`/booking/bookings/detail?id=${encodeURIComponent(linkedBookingId)}`}
                            >
                              {`予約 ${shortBookingCode(linkedBookingId)}`}
                            </TextLink>
                          )}
                        </span>
                      ) : null}
                    </p>
                  </div>

                  <div className={styles.formStack}>
                    <Field
                      label="この記録を見られる人の範囲"
                      optional={false}
                    >
                      {!canEditCurrentRecord ? (
                        <TextField
                          readOnly
                          aria-label="この記録を見られる人の範囲"
                          value={visibilityScopeLabel(draft.visibilityScope)}
                        />
                      ) : (
                        <SaveErrorField names={['visibilityScope']}>
                          <Select
                            size="full"
                            aria-label="この記録を見られる人の範囲"
                            value={draft.visibilityScope}
                            disabled={saving || archiving || midEditRestricted}
                            options={SALON_CHART_VISIBILITY_OPTIONS}
                            onChange={(next) =>
                              setDraft((prev) => ({
                                ...prev,
                                visibilityScope: next as SalonChartVisibilityScope,
                              }))
                            }
                          />
                        </SaveErrorField>
                      )}
                    </Field>

                    <SettingsFormRow layout="columns" keepColumns>
                      <Field
                        label="来店日"
                        required={canEditCurrentRecord}
                        optional={false}
                      >
                        {!canEditCurrentRecord ? (
                          <TextField
                            readOnly
                            aria-label="来店日"
                            value={formatReadOnlyVisitDate(draft.visitDate)}
                          />
                        ) : (
                          <SaveErrorField names={['visitDate']}>
                            <DateField
                              aria-label="来店日"
                              value={draft.visitDate}
                              clearable={false}
                              disabled={saving || archiving}
                              onChange={(next) => setDraft((prev) => ({ ...prev, visitDate: next }))}
                            />
                          </SaveErrorField>
                        )}
                      </Field>

                      <Field label="担当スタッフ" optional={canEditCurrentRecord}>
                        {!canEditCurrentRecord ? (
                          <TextField
                            readOnly
                            aria-label="担当スタッフ"
                            value={currentStaffName}
                          />
                        ) : (
                          <SaveErrorField names={['staffId']}>
                            <EntityPickerField
                              label="担当スタッフ"
                              ariaLabel="担当スタッフ"
                              noun="担当スタッフ"
                              placeholder="担当未設定"
                              clearable
                              items={staffPickerItems}
                              value={draft.staffId}
                              disabled={saving || archiving || midEditRestricted}
                              onChange={(next) => setDraft((prev) => ({ ...prev, staffId: next }))}
                            />
                          </SaveErrorField>
                        )}
                      </Field>
                    </SettingsFormRow>

                    {draft.startTime && draft.endTime && draft.endTime < draft.startTime ? <Notice tone="info" message="翌日の終了として保存します" /> : null}
                    {(editorMode.kind === 'create' ? editorMode.booking : editorMode.kind === 'edit' ? editorMode.chart.bookingSummary : null)?.status === 'cancelled' ? <StatusBadge tone="neutral">取り消した予約</StatusBadge> : null}
                    <SettingsFormRow layout="columns" keepColumns>
                      <Field label="開始時刻" optional={canEditCurrentRecord}>
                        <SaveErrorField names={['visitTimeLabel']}>
                          <TimeFieldV8
                            aria-label="開始時刻"
                            value={draft.startTime}
                            minuteStep={15}
                            readOnly={!canEditCurrentRecord}
                            disabled={canEditCurrentRecord && (saving || archiving)}
                            onChange={(next) =>
                              setDraft((prev) => ({ ...prev, startTime: next, customTimeLabel: '' }))
                            }
                          />
                        </SaveErrorField>
                      </Field>

                      <Field label="終了時刻" optional={canEditCurrentRecord}>
                        <TimeFieldV8
                          aria-label="終了時刻"
                          value={draft.endTime}
                          minuteStep={15}
                          allowEndOfDay
                          readOnly={!canEditCurrentRecord}
                          disabled={canEditCurrentRecord && (saving || archiving)}
                          onChange={(next) =>
                            setDraft((prev) => ({ ...prev, endTime: next, customTimeLabel: '' }))
                          }
                        />
                      </Field>
                    </SettingsFormRow>

                    <Field
                      label="メニュー"
                      optional={canEditCurrentRecord}
                      count={canEditCurrentRecord ? { value: countCodePoints(draft.menuSummary), max: 200 } : undefined}
                    >
                      <SaveErrorField names={['menuSummary']}>
                        <TextField
                          value={draft.menuSummary}
                          maxLength={canEditCurrentRecord ? 200 : undefined}
                          placeholder={canEditCurrentRecord ? '例：カット＋透明感カラー＋超音波TR' : undefined}
                          readOnly={!canEditCurrentRecord}
                          disabled={canEditCurrentRecord && (saving || archiving)}
                          onChange={(event) =>
                            setDraft((prev) => ({ ...prev, menuSummary: event.target.value }))
                          }
                        />
                      </SaveErrorField>
                    </Field>

                    <Field
                      label="施術内容"
                      required={canEditCurrentRecord}
                      optional={false}
                      count={canEditCurrentRecord ? { value: countCodePoints(draft.treatmentSummary), max: 4000 } : undefined}
                    >
                      <SaveErrorField names={['treatmentSummary']}>
                        <AutoGrowTextArea
                          rows={4}
                          maxLength={canEditCurrentRecord ? 4000 : undefined}
                          value={draft.treatmentSummary}
                          placeholder={canEditCurrentRecord ? '施術した内容や仕上がりのポイントを入力してください' : undefined}
                          readOnly={!canEditCurrentRecord}
                          disabled={canEditCurrentRecord && (saving || archiving)}
                          onChange={(event) =>
                            setDraft((prev) => ({ ...prev, treatmentSummary: event.target.value }))
                          }
                        />
                      </SaveErrorField>
                    </Field>

                    <Field
                      label="使った薬剤・配合"
                      optional={canEditCurrentRecord}
                      count={canEditCurrentRecord ? { value: countCodePoints(draft.formulaNote), max: 4000 } : undefined}
                    >
                      <SaveErrorField names={['formulaNote']}>
                        <AutoGrowTextArea
                          rows={3}
                          maxLength={canEditCurrentRecord ? 4000 : undefined}
                          value={draft.formulaNote}
                          placeholder={canEditCurrentRecord ? '例：根元：オーシャン 8番（オキシ 4.5%・15分）' : undefined}
                          readOnly={!canEditCurrentRecord}
                          disabled={canEditCurrentRecord && (saving || archiving)}
                          onChange={(event) =>
                            setDraft((prev) => ({ ...prev, formulaNote: event.target.value }))
                          }
                        />
                      </SaveErrorField>
                    </Field>

                    <Field
                      label="写真（仕上がり・施術前の控え）"
                      optional={canEditCurrentRecord}
                      help="1回の来店につき最大6枚まで追加できます。お客さまには一切公開されません。"
                      error={
                        !isPreviousStoreRecord
                        && draft.photos.length >= SALON_CHART_MAX_PHOTOS
                        && photoUploadError
                          ? photoUploadError
                          : undefined
                      }
                    >
                      <div className={styles.photoGrid}>
                        {draft.photos.map((photo, index) => {
                          const view = photoStateOf(photo.id)
                          const captionLabel = photo.caption.trim() || photo.filename || `写真 ${index + 1}`
                          return (
                            <div key={photo.id} className={styles.photoItem}>
                              <div className={styles.photoBoxWrap}>
                                {photo.scanStatus === 'pending' ? (
                                  <Card layout="media" padding="rows" edge="hairline" overflow="hidden">
                                    <div className={styles.photoStateBox} role="status">
                                      <p className={styles.photoStateText}>検査中</p>
                                      {(editorMode.kind === 'edit' || editorMode.kind === 'create') ? (
                                        <Button
                                          size="compact"
                                          variant="secondary"
                                          onClick={() => void handleRefreshPendingPhotos()}
                                        >
                                          再確認
                                        </Button>
                                      ) : null}
                                    </div>
                                  </Card>
                                ) : photo.scanStatus === 'quarantined' || photo.scanStatus === 'rejected' ? (
                                  <Card layout="media" padding="rows" edge="hairline" overflow="hidden">
                                    <div className={styles.photoStateBox}>
                                      <FieldError id={`salon-chart-photo-blocked-${photo.id}`}>
                                        安全を確認できませんでした
                                      </FieldError>
                                    </div>
                                  </Card>
                                ) : view.status === 'loading' ? (
                                  <Card layout="media" padding="rows" edge="hairline" overflow="hidden">
                                    <div className={styles.photoFrame} aria-busy="true">
                                      <Skeleton width="100%" height="100%" />
                                    </div>
                                  </Card>
                                ) : view.status === 'error' || !view.url ? (
                                  <Card layout="media" padding="rows" edge="hairline" overflow="hidden">
                                    <div className={styles.photoStateBox}>
                                      <FieldError id={`salon-chart-photo-error-${photo.id}`}>
                                        読み込めませんでした
                                      </FieldError>
                                      <Button
                                        size="compact"
                                        variant="secondary"
                                        onClick={() => retryPhoto(photo.id)}
                                      >
                                        再試行
                                      </Button>
                                    </div>
                                  </Card>
                                ) : (
                                  <Card
                                    as="button"
                                    layout="media"
                                    padding="rows"

                                    edge="hairline"
                                    overflow="hidden"
                                    aria-label={`「${captionLabel}」を拡大表示`}
                                    onClick={() => setZoomPhotoId(photo.id)}
                                  >
                                    <span className={styles.photoFrame}>
                                      {/* Blob URL は認証付き fetch から生成した同一オリジン資源 */}
                                      {/* eslint-disable-next-line @next/next/no-img-element */}
                                      <img
                                        src={view.url}
                                        alt={captionLabel}
                                        className={styles.photoImage}
                                      />
                                    </span>
                                  </Card>
                                )}

                                {!isPreviousStoreRecord ? (
                                  <span className={styles.photoRemoveCorner}>
                                    <IconButton
                                      size="row"
                                      aria-label="外す"
                                      title="外す"
                                      lockedReason={fieldLockReason}
                                      disabled={saving || archiving}
                                      onClick={() => handleRemovePhoto(photo.id)}
                                    >
                                      <X size={14} aria-hidden="true" />
                                    </IconButton>
                                  </span>
                                ) : null}
                              </div>

                              <TextField
                                value={canEditCurrentRecord ? photo.caption : captionLabel}
                                maxLength={canEditCurrentRecord ? 100 : undefined}
                                textSize="caption"
                                padding="xs"
                                placeholder={canEditCurrentRecord ? '説明（例：仕上がり・後ろ姿）' : undefined}
                                title={captionLabel}
                                aria-label={`写真${index + 1}の説明`}
                                readOnly={!canEditCurrentRecord}
                                disabled={canEditCurrentRecord && (saving || archiving)}
                                onChange={(event) => {
                                  const value = event.target.value
                                  setDraft((prev) => ({
                                    ...prev,
                                    photos: prev.photos.map((p) =>
                                      p.id === photo.id ? { ...p, caption: value } : p,
                                    ),
                                  }))
                                }}
                              />
                            </div>
                          )
                        })}

                        {!isPreviousStoreRecord && draft.photos.length < SALON_CHART_MAX_PHOTOS ? (
                          <MediaSlot
                            kind="image"
                            size="compact"
                            title="写真を追加"
                            chooseLabel="写真を追加"
                            accept={SALON_CHART_PHOTO_ACCEPT}
                            maxBytes={SALON_CHART_MAX_PHOTO_BYTES}
                            busy={uploadingPhotoCount > 0}
                            error={photoUploadError || undefined}
                            disabled={saving || archiving || midEditRestricted}
                            lockedReason={fieldLockReason}
                            controlsBelow
                            onFiles={(files) => void handlePhotoFiles(files)}
                          />
                        ) : null}
                      </div>

                      {!isPreviousStoreRecord && draft.photos.length >= SALON_CHART_MAX_PHOTOS ? (
                        <p className={styles.photoNote}>写真は上限の 6 枚まで追加されています。</p>
                      ) : null}
                      {isPreviousStoreRecord && draft.photos.length === 0 ? (
                        <p className={styles.photoNote}>写真はありません。</p>
                      ) : null}
                    </Field>

                    <div data-paired-fields>
                    <SettingsFormRow layout="columns" keepColumns>
                      <Field
                        label="次回の提案"
                        optional={canEditCurrentRecord}
                        count={canEditCurrentRecord ? { value: countCodePoints(draft.nextProposal), max: 2000 } : undefined}
                      >
                        <SaveErrorField names={['nextProposal']}>
                          <AutoGrowTextArea paired
                            rows={4}
                            maxLength={canEditCurrentRecord ? 2000 : undefined}
                            value={draft.nextProposal}
                            placeholder={canEditCurrentRecord ? '例：次回は1.5か月後に根元のリタッチと集中保湿トリートメントをご案内する。' : undefined}
                            readOnly={!canEditCurrentRecord}
                            disabled={canEditCurrentRecord && (saving || archiving)}
                            onChange={(event) =>
                              setDraft((prev) => ({ ...prev, nextProposal: event.target.value }))
                            }
                          />
                        </SaveErrorField>
                      </Field>

                      <Field
                        label="この日の注意・引き継ぎ"
                        optional={canEditCurrentRecord}
                        count={canEditCurrentRecord ? { value: countCodePoints(draft.cautionNote), max: 2000 } : undefined}
                      >
                        <SaveErrorField names={['cautionNote']}>
                          <AutoGrowTextArea paired
                            rows={4}
                            maxLength={canEditCurrentRecord ? 2000 : undefined}
                            value={draft.cautionNote}
                            placeholder={canEditCurrentRecord ? '例：耳うしろに保護オイルを塗布して刺激なし。シャンプー時の湯温は38℃で対応。' : undefined}
                            readOnly={!canEditCurrentRecord}
                            disabled={canEditCurrentRecord && (saving || archiving)}
                            onChange={(event) =>
                              setDraft((prev) => ({ ...prev, cautionNote: event.target.value }))
                            }
                          />
                        </SaveErrorField>
                      </Field>
                    </SettingsFormRow></div>
                  </div>
                </Card>
              </SaveErrorScope>

              {/* 前の店舗で誤って作成されたカルテは編集不可だが、オーナー・管理者だけは保管できる。 */}
              {isPreviousStoreRecord && editorMode.kind === 'edit' ? (
                <StickyBar
                  outlined
                  leadAction={
                    <StickyBarAction
                      label="このカルテを保管する"
                      icon={Archive}
                      lockedReason={archiveLockReason}
                      disabled={archiving}
                      onClick={() => {
                        setArchiveError('')
                        setArchiveDialogOpen(true)
                      }}
                    />
                  }
                  actions={null}
                  status="引き継ぎ前の店舗の記録（閲覧のみ）"
                />
              ) : null}
            </>
          )}
        </div>
      </div>

      {/* ページ末尾の操作帯（画面下に浮かせない position: static）。 */}
      {showSaveStickyBar ? (
        <StickyBar
          outlined
          leadAction={
            editorMode.kind === 'edit' ? (
              <StickyBarAction
                label="このカルテを保管する"
                icon={Archive}
                lockedReason={archiveLockReason}
                disabled={saving || archiving || uploadingPhotoCount > 0}
                onClick={() => {
                  setArchiveError('')
                  setArchiveDialogOpen(true)
                }}
              />
            ) : undefined
          }
          actions={
            <>
              <PermissionGatedButton
                allowed={canEditCurrentRecord}
                deniedReason={fieldLockReason}
                variant="secondary"
                disabled={saving || archiving || !isDirty}
                onClick={handleResetDraft}
              >
                入力を戻す
              </PermissionGatedButton>
              <PermissionGatedButton
                allowed={canEditCurrentRecord}
                deniedReason={fieldLockReason}
                variant="primary"
                icon={<Check size={16} aria-hidden="true" />}
                disabled={
                  saving
                  || detailLoading
                  || archiving
                  || uploadingPhotoCount > 0
                  || hasPendingScanPhoto
                  || midEditRestricted
                }
                disabledReason={
                  uploadingPhotoCount > 0
                    ? '写真のアップロードが完了するまでお待ちください。'
                    : hasPendingScanPhoto
                      ? '写真の安全確認が完了するまでお待ちください。'
                      : undefined
                }
                busy={saving}
                busyLabel="保存中…"
                onClick={() => void handleSaveRecord()}
              >
                カルテを保存する
              </PermissionGatedButton>
            </>
          }
          status={`閲覧範囲：${
            draft.visibilityScope === 'assigned_and_managers'
              ? '担当スタッフとオーナー・管理者のみ（お客さま非公開）'
              : 'この店舗のスタッフ全員（お客さま非公開）'
          }`}
        />
      ) : null}

      {/* 写真の拡大確認窓（閲覧のみスタッフも利用可） */}
      <Dialog
        open={Boolean(zoomedPhoto && zoomedPhotoState?.status === 'ready' && zoomedPhotoState.url)}
        size="large"
        title={zoomedPhoto?.caption.trim() || zoomedPhoto?.filename || '施術写真'}
        onCancel={() => setZoomPhotoId(null)}
      >
        {zoomedPhoto && zoomedPhotoState?.url ? (
          <div className={styles.zoomContainer}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={zoomedPhotoState.url}
              alt={zoomedPhoto.caption.trim() || zoomedPhoto.filename}
              className={styles.zoomImage}
            />
          </div>
        ) : null}
      </Dialog>

      {/* 誤記カルテの論理保管確認窓（オーナー・管理者のみ） */}
      <ConfirmDialog
        open={archiveDialogOpen && editorMode.kind === 'edit'}
        title={`「${headingTitle}」を保管しますか？`}
        description="保管すると来店履歴の一覧から外れ、添付されている写真データは消去されます。誤って作成したカルテを整理するときに実行してください。"
        confirmLabel="保管する"
        cancelLabel="キャンセル"
        destructive
        busy={archiving}
        busyLabel="保管中…"
        error={archiveError || undefined}
        onConfirm={() => void handleConfirmArchive()}
        onCancel={() => {
          if (!archiving) setArchiveDialogOpen(false)
        }}
      />

      {/* カルテ切り替え時の未保存破棄確認窓 */}
      <UnsavedLeaveDialog
        open={pendingNav !== null}
        action="switch"
        subject="カルテへの変更"
        busy={(saving && !refreshingSaved) || archiving || uploadingPhotoCount > 0}
        onConfirm={() => {
          if (pendingNav) void executeNavigation(pendingNav)
        }}
        onCancel={() => setPendingNav(null)}
      />

      {/* 409 版競合の比較窓 */}
      <SaveConflictCompareDialog
        open={conflict.compareOpen}
        error={conflict.compareError}
        lines={compareLines}
        onReload={() => requestUnsavedAction(() => void conflict.reloadLatest())}
        onCancel={conflict.closeCompare}
      />

      {/* 別タブ・別画面への離脱確認窓 */}
      <UnsavedLeaveDialog
        open={leaveTarget !== null}
        subject="カルテへの変更"
        busy={(saving && !refreshingSaved) || archiving || uploadingPhotoCount > 0}
        onConfirm={confirmLeave}
        onCancel={cancelLeave}
      />
    </div>
  )
}
