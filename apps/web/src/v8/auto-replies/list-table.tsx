'use client'

import { PreviewFirst } from '@/components/templates/preview-first'
import { DetailContent, DetailField } from '@/components/shared/detail-content'

import { type ActionMenuItem } from '@/components/shared/action-menu'
import { isForbiddenOrRateLimited } from '@/components/shared/api-error-message'
import BulkBar from '@/components/shared/bulk-bar'
import type { BulkRunnerMark } from '@/components/shared/bulk-runner'
import Button from '@/components/shared/button'
import { ListLeadCell, ListLeadCol, ListLeadTh } from '@/components/shared/list-lead'
import ContextMenu,{ type ContextMenuItem } from '@/components/shared/context-menu'
import DetailPanel from '@/components/shared/detail-panel'
import MessagePhonePreview from '@/components/shared/message-phone-preview'
import type { InsertTokenNames } from '@/components/shared/insert-tokens'
import EmptyList from '@/components/shared/empty-list'
import { emptyValue } from '@/components/shared/empty-value'
import { type FolderDotFolder } from '@/components/shared/folder-dot'
import ListState from '@/components/shared/list-state'
import ReorderHandle from '@/components/shared/reorder-handle'
import { RowMenu } from '@/components/shared/row-actions'
import { RovingTbody } from '@/components/shared/row-roving'
import { DelayedSkeleton, ListSkeleton } from '@/components/shared/skeleton'
import StatusBadge from '@/components/shared/status-badge'
import { DataTable,NameCell,RowNameLink,TableHeadRow,Td,Th,Tr } from '@/components/shared/table'
import TagOverflow from '@/components/shared/tag-overflow'
import TruncatedText from '@/components/shared/truncated-text'
import { withViewTransition } from '@/components/shared/view-transition'
import { formatNumber } from '@/lib/format'
import { Folder as FolderIcon,MessageSquare,Play,Square } from 'lucide-react'
import type { Dispatch,JSX,SetStateAction } from 'react'
import { actionSummary,AutoReply,displayName,PendingToggle,TemplateLite } from './list-model'
import { type SortKey } from './list-options'
import styles from './list.module.css'
import { conditionChips,LOAD_STATE_WORDS,responseTypeWord,stopNote,templateWord,triggerSummary,type LoadState } from './words'

type RenderAutoReplyListContext = {
  bulkRunner: BulkRunnerMark
  /** 条件を1つにした文字。見出しの四角へ渡す（変わったら一覧が選択を外す）。 */
  selectionResetKey: string
  activeAccountName?: string | null
  tokenNames?: InsertTokenNames
  allOnPageSelected: boolean
  canEdit: boolean
  canRunList: () => boolean
  reorderBusy: boolean
  lockedReason?: string
  clearFilters: () => void
  clearSelection: () => void
  dragId: string | null
  dropOn: (targetId: string) => void
  duplicateFeedback: { highlightedId: string | null; clear(): void; mark(sourceId: string, copyId: string): void; order<T extends { id: string; }>(rows: readonly T[], allRows?: readonly T[]): readonly T[]; }
  filterActive: boolean
  folderDotOf: (r: { folderId: string | null; }) => FolderDotFolder | null
  goEdit: (id: string, trackTransition?: boolean) => Promise<void>
  goRuns: (id: string) => Promise<void>
  items: AutoReply[]
  keyboardMove: (id: string, direction: -1 | 1) => void
  liveOrder: { shown: readonly AutoReply[]; overId: string | null; enter: (id: string) => void; dropTarget: (fallback: string) => string; reset: () => void; }
  load: () => Promise<void>
  loadError: unknown
  moveNotice: string
  narrow: boolean
  navigatingEdit: boolean
  navigatingRuns: boolean
  openMenuId: string | null
  openMove: (ids: string[]) => void
  panelId: string | null
  panelIndex: number
  panelRow: AutoReply | null
  requestDelete: (r: AutoReply) => void
  resumableIds: string[]
  router: ReturnType<typeof import('@/components/shared/list-navigation').useListNavigationRouter>
  rowContextItems: (r: AutoReply) => ContextMenuItem[]
  rowMenuItems: (r: AutoReply) => ActionMenuItem[]
  runDuplicate: (duplicateTarget: AutoReply) => Promise<void>
  runToggle: (target?: PendingToggle | null) => void
  selectedAccountId: string | null
  selectedCount: number
  selectedIds: Set<string>
  setConflictOnly: (next: boolean) => void
  setDragId: Dispatch<SetStateAction<string | null>>
  setDuplicateError: (message: string | null) => void
  setOpenMenuId: Dispatch<SetStateAction<string | null>>
  setPage: (next: number) => void
  setPanelId: Dispatch<SetStateAction<string | null>>
  setPendingToggle: Dispatch<SetStateAction<PendingToggle | null>>
  setSelectedIds: Dispatch<SetStateAction<Set<string>>>
  setToggleError: Dispatch<SetStateAction<string>>
  setToggleReason: Dispatch<SetStateAction<string>>
  sortedItems: AutoReply[]
  sortKey: SortKey
  stoppableIds: string[]
  tableHeadCells: JSX.Element
  templateById: Map<string, TemplateLite>
  templateListAvailable: boolean
  toggleAllOnPage: () => void
  toggleFromPanel: (r: AutoReply) => void
  toggleOne: (id: string) => void
  visibleLoadState: LoadState
}

function validCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

export function renderAutoReplyList({ bulkRunner, selectionResetKey, activeAccountName, tokenNames, allOnPageSelected, canEdit, canRunList, lockedReason, reorderBusy, clearFilters, clearSelection, dragId, dropOn, duplicateFeedback, filterActive, folderDotOf, goEdit, goRuns, items, keyboardMove, liveOrder, load, loadError, moveNotice, narrow, navigatingEdit, navigatingRuns, openMenuId, openMove, panelId, panelIndex, panelRow, requestDelete, resumableIds, router, rowContextItems, rowMenuItems, runDuplicate, runToggle, selectedAccountId, selectedCount, selectedIds, setConflictOnly, setDragId, setDuplicateError, setOpenMenuId, setPage, setPanelId, setPendingToggle, setSelectedIds, setToggleError, setToggleReason, sortedItems, sortKey, stoppableIds, tableHeadCells, templateById, templateListAvailable, toggleAllOnPage, toggleFromPanel, toggleOne, visibleLoadState }: RenderAutoReplyListContext) {
  /* 順の番号：評価順のとき、このページの先頭が全体の何番目か（並べ替え中も動かない）。 */
  const orderBase = Math.max(0, Math.min(...liveOrder.shown.map((row) => sortedItems.findIndex((item) => item.id === row.id)).filter((n) => n >= 0), sortedItems.length))
  return <DelayedSkeleton loading={visibleLoadState === 'loading'} skeleton={
    <div className={styles.tableWrap} aria-busy="true" aria-label="読み込んでいます">
      <ListSkeleton rows={4} columns={narrow ? 3 : 4} />
    </div>
  }>{visibleLoadState === 'loading' ? undefined : visibleLoadState === 'error' || visibleLoadState === 'forbidden' ? (
    <ListState kind="error" title={visibleLoadState === 'forbidden' ? LOAD_STATE_WORDS.forbidden.label : '自動応答を読み込めませんでした'} description={visibleLoadState === 'forbidden'
          ? LOAD_STATE_WORDS.forbidden.note
          : isForbiddenOrRateLimited(loadError)
            ? LOAD_STATE_WORDS.error.note
            : '登録したルールは消えていません。数の帯は「—」、道具はそのまま使えます（条件を変えてから試し直せる）。'} data-design-node="G8i4xP" action={<>{visibleLoadState === 'error' && (
        <Button type="button" onClick={() => load()} busyLabel="読み込んでいます…" widthReserve="idle">もう一度読み込む</Button>
      )}</>} />
  ) : sortedItems.length === 0 ? (
    /* 空の一覧にも同じ作成操作を残し、未知は理由なしで止める。 */
    <EmptyList
      data-design-node="G8i4xP"
      icon={<MessageSquare aria-hidden="true" />}
      title="まだ自動応答のルールはありません"
      description="よく届く質問や営業時間外の連絡に、自動で返せます。ひな形からも作れます。"
      create={{ label: 'ルールを作る', onClick: () => { if (canRunList()) router.push('/auto-replies/edit') } }}
      canCreate={canEdit}
      lockedReason={lockedReason ?? null}
      filtered={filterActive}
      onClearFilters={clearFilters}
      filteredTitle="条件に合うルールはありません"
      filteredDescription="「停止中のみ」「時間帯あり」「今月0回」や検索を外すと、すべて出ます"
    />
  ) : (
    <>
      <span className="sr-only" role="status" aria-live="polite">
        {moveNotice}
      </span>
      <div className={narrow ? `${styles.tableWrap} ${styles.narrowTable}` : styles.tableWrap} data-content-in="">
        <DataTable>
          <colgroup>
            {/* ★V8 列の幅＝絵の中身の幅＋欄の間16。端の列は端の24も足す（uE9gf：選ぶ16・つまみ14・返すもの200・回数96・状態60・操作28） */}
            <ListLeadCol ordered />
            {!narrow ? <col style={{ width: 426 }} /> : <col />}
            <col style={{ width: 200 + 16 }} />
            {!narrow && <col style={{ width: 96 + 16 }} />}
            <col style={{ width: 80 + 16 }} />
            <col style={{ width: 28 + 8 + 24 }} />
          </colgroup>
          <thead>
            <TableHeadRow>
                <ListLeadTh ordered selection={{
                  label: 'このページのルールをすべて選択',
                  resetKey: selectionResetKey,
                  checked: allOnPageSelected,
                  indeterminate: !allOnPageSelected && selectedCount > 0,
                  onCheckedChange: () => toggleAllOnPage(),
                  unavailableReason: canEdit ? null : lockedReason ?? null,
                  disabled: !canEdit && !lockedReason,
                }} />
              {tableHeadCells}
            </TableHeadRow>
          </thead>
          <RovingTbody reorderKey={duplicateFeedback.order(liveOrder.shown, items).map((r) => r.id).join(',')}>
            {duplicateFeedback.order(liveOrder.shown, items).map((r, saveFieldIndex) => {
              const name = displayName(r)
              const conflicts = validCount(r.conflictAttentionCount) ? r.conflictAttentionCount : 0
              const periodCount = validCount(r.hits?.period) ? r.hits.period : null
              const totalCount = validCount(r.hits?.total) ? r.hits.total : null
              const actions = actionSummary(r)
              const tpl = templateWord(
                r.templateId,
                templateById.get(r.templateId ?? '')?.name ?? null,
                templateListAvailable,
              )
              return (
                <Tr interactive
                  key={r.id}
                    selected={selectedIds.has(r.id)}
                  data-reorder-id={r.id}
                  onDragEnter={() => liveOrder.enter(r.id)}
                  onDragOver={dragId ? (event) => event.preventDefault() : undefined}
                  onDrop={dragId ? () => dropOn(liveOrder.dropTarget(r.id)) : undefined}
                  className={styles.rowClick}
                  tabIndex={0}
                  detailKey="reply" onOpen={() => setPanelId(panelId === r.id ? null : r.id)}
                   data-row-id={r.id}
                >
                  <ListLeadCell
                    ordered
                    selection={{ label: `${name}を選択`, checked: selectedIds.has(r.id), onCheckedChange: () => toggleOne(r.id), unavailableReason: canEdit ? null : lockedReason ?? null, disabled: !canEdit && !lockedReason }}
                    draggable={canEdit && !reorderBusy && sortKey === 'priority'}
                    onDragStart={() => { if (canRunList()) setDragId(r.id) }}
                    onDragEnd={() => setDragId(null)}
                    order={{
                      kind: 'handle',
                      handle: <ReorderHandle
                        label={name}
                        disabled={!canEdit && !lockedReason}
                        lockedReason={lockedReason}
                        disabledReason={reorderBusy ? '並び順を保存しています' : sortKey !== 'priority' ? '並びを「評価順」にすると動かせます' : null}
                        onMove={(direction) => keyboardMove(r.id, direction)}
                      >
                        <span aria-hidden>⠿</span>
                      </ReorderHandle>,
                      number: sortKey === 'priority' ? formatNumber(orderBase + saveFieldIndex + 1) : null,
                    }}
                  />
                  <NameCell name={<div className={styles.nameRow}>
                      <>
                        {canEdit ? <RowNameLink
                          href={`/auto-replies/edit?id=${encodeURIComponent(r.id)}`}

                          className={styles.cellTitle}
                          onClick={(event) => {
                            event.stopPropagation()

                          }}
                        >
                          <TruncatedText value={String(name ?? '')} />
                        </RowNameLink> : <button type="button" className={styles.cellTitle} title={name} onClick={(event) => { event.stopPropagation(); setPanelId(r.id) }}>{name}</button>}
                      </>

                    </div>} folder={folderDotOf(r)}
                  />
                  <Td className={styles.middleCell}>
                    {/* 絵 uE9gf：1行目「テキストで返す」／「テンプレート『〇〇』」、2行目「＋対応マーク・担当者へ通知」／「なし」。 */}
                    <span className={styles.cellMain} title={tpl.linked ? tpl.note : responseTypeWord(r.responseType).note}>
                      {r.responseType === 'silent'
                        ? '返信しない'
                        : tpl.linked
                          ? `テンプレート「${tpl.label}」`
                          : `${responseTypeWord(r.responseType).label}で返す`}
                    </span>
                    <span className={styles.cellSub} title={actions.join('・') || emptyValue('none')}>
                      {actions.length > 0 ? `＋${actions.join('・')}` : emptyValue('none')}
                    </span>
                  </Td>
                  {!narrow && (
                    <Td align="right"
                      className={styles.countCell}
                      title={`今月 ${periodCount === null ? emptyValue('unknown') : formatNumber(periodCount)}回 ／ 累計 ${totalCount === null ? emptyValue('unknown') : formatNumber(totalCount)}回`}
                    >
                      {/* 数えられていないものを 0 と書かない。0 は「当たらなかった」の意味。 */}
                      <div className={styles.countMain}>
                        {periodCount === null ? emptyValue('unknown') : formatNumber(periodCount)}<span className={styles.kpiUnit}>回</span>
                      </div>
                      <div className={styles.countSub}>{`累計 ${totalCount === null ? emptyValue('unknown') : formatNumber(totalCount)}回`}</div>
                    </Td>
                  )}
                  <Td>
                    <StatusBadge tone={r.isActive ? 'success' : 'neutral'} title={stopNote(r) ?? undefined}>{r.isActive ? '有効' : '停止中'}</StatusBadge>
                      {conflicts > 0 && (
                        <button
                          type="button"
                          className={styles.miniBadgeWarn}
                          title="同じ受信に先に当たるルールがあります。押すと重なりのあるルールだけを表示します"
                          onClick={(event) => {
                            event.stopPropagation()
                            setConflictOnly(true)
                            setPage(1)
                          }}
                        >
                          <StatusBadge tone="warning">{`重なり ${conflicts}`}</StatusBadge>
                        </button>
                      )}
                    {!r.isActive && r.stopReason && (
                      <p className={styles.stateSub} style={{ maxWidth: 140 }} title={stopNote(r) ?? ''}>
                        {r.stopReason}
                      </p>
                    )}
                  </Td>
                    <Td className={styles.menuCell} data-design-node={openMenuId === r.id ? 'IIesG' : undefined}>
                      {/* 横並びにして、メニューの位置の目印（空の span）が行を1段増やさないようにする。 */}
                      <ContextMenu
                        label={`自動応答「${name}」の操作`}
                        items={rowContextItems(r)}
                      >
                        <div className={styles.menuBox}>
                        <RowMenu
                          label={`自動応答「${name}」の操作`}
                          items={rowMenuItems(r)}
                          open={openMenuId === r.id}
                          onOpenChange={(next) => setOpenMenuId(next ? r.id : null)}
                        />
                        </div>
                      </ContextMenu>
                    </Td>
                </Tr>
              )
            })}
          </RovingTbody>
        </DataTable>
      </div>

      {/* 行の詳細パネル（V8「サクサク感」C①・E）。一覧は左に見えたまま。 */}
      {panelRow &&
        (() => {
          const name = displayName(panelRow)
          const trigger = triggerSummary(panelRow)
          const canToggle = panelRow.isActive || panelRow.lifecycleStatus !== 'draft'
          const panelPeriod = validCount(panelRow.hits?.period) ? panelRow.hits.period : null
          const panelTotal = validCount(panelRow.hits?.total) ? panelRow.hits.total : null
          const hasPrev = panelIndex > 0 && panelIndex < items.length
          const hasNext = panelIndex >= 0 && panelIndex < items.length - 1
          const linkedTemplate = panelRow.templateId ? templateById.get(panelRow.templateId) : undefined
          const replyMessageType = linkedTemplate?.messageType ?? panelRow.responseType
          const replyMessageContent = linkedTemplate?.messageContent ?? panelRow.responseContent
          return (
            <DetailPanel
              open
              title={name}
              description={trigger.text}
              onClose={() => setPanelId(null)}
              onPrev={hasPrev ? () => setPanelId(items[panelIndex - 1].id) : undefined}
              onNext={hasNext ? () => setPanelId(items[panelIndex + 1].id) : undefined}
              hasPrev={hasPrev}
              hasNext={hasNext}
              actions={{primary: <Button variant="primary" busy={navigatingEdit} busyLabel="移動中…" widthReserve="idle" onClick={() => goEdit(panelRow.id, true)}>
                    開く
                  </Button>,
secondary: <Button
                    variant="secondary"
                    busy={navigatingRuns}
                    busyLabel="移動中…"
                    widthReserve="idle"
                    onClick={() => goRuns(panelRow.id)}
                   >
                    実行結果を見る
                  </Button>,
menuItems: [{id: 'detail-0', label: "複製する", disabled: !canEdit, "lockedReason": lockedReason, onSelect: () => {
                      if (!canRunList()) return
                      setDuplicateError('')
                      void runDuplicate(panelRow)
                      setPanelId(null)
                    }},
...((canToggle) ? [{id: 'detail-1', label: (panelRow.isActive ? '止める' : '再開する'), disabled: !canEdit, "lockedReason": lockedReason, onSelect: () => toggleFromPanel(panelRow)}] : []),
{id: 'detail-2', label: "削除する", disabled: !canEdit, "lockedReason": lockedReason, onSelect: () => {
                      if (!canRunList()) return
                      setPanelId(null)
                      requestDelete(panelRow)
                    }}]}}
             status={<StatusBadge tone={panelRow.isActive ? 'success' : 'neutral'} title={stopNote(panelRow) ?? undefined}>{panelRow.isActive ? '有効' : '停止中'}</StatusBadge>}>
<DetailContent><PreviewFirst preview={<>{panelRow.responseType !== 'silent' ? <DetailField label="LINEでの見え方"><MessagePhonePreview compact title={null} accountName={activeAccountName} messageType={replyMessageType} messageContent={replyMessageContent} tokenNames={tokenNames} /></DetailField> : null}</>}><DetailField label="きっかけ"><p title={trigger.title}>{trigger.text}</p><TagOverflow label="すべての応答条件">{conditionChips(panelRow).map((label, index) => <span key={`${label}-${index}`} className={styles.condChip} title={label}>{label}</span>)}</TagOverflow></DetailField><DetailField label="応答した回数">今月 {panelPeriod === null ? emptyValue('unknown') : formatNumber(panelPeriod)}回・累計 {panelTotal === null ? emptyValue('unknown') : formatNumber(panelTotal)}回</DetailField></PreviewFirst></DetailContent>
</DetailPanel>
          )
        })()}

      {/* まとめての帯（選ぶと表の下に出る）：止める・再開・フォルダへ移す。 */}
      {selectedCount > 0 ? (
        <BulkBar runner={bulkRunner} filtered={filterActive} count={selectedCount} total={sortedItems.length} onSelectAll={() => setSelectedIds(new Set(sortedItems.map(item => item.id)))} onClear={clearSelection}><Button
            type="button"
            variant="secondary"
            disabled={!canEdit || stoppableIds.length === 0}
            lockedReason={lockedReason}
            disabledReason={canEdit && stoppableIds.length === 0 ? '動いているルールが選ばれていません' : undefined}
            onClick={() => {
              if (!canRunList()) return
              setToggleError('')
              setToggleReason('')
              setPendingToggle({ ids: stoppableIds, names: [], kind: 'stop', accountId: selectedAccountId, fromSelection: true })
            }}
          >
            <Square size={16} aria-hidden="true" style={{ marginRight: 4, verticalAlign: -1 }} />
            まとめて止める
          </Button><Button
            type="button"
            variant="secondary"
            disabled={!canEdit || resumableIds.length === 0}
            lockedReason={lockedReason}
            disabledReason={canEdit && resumableIds.length === 0 ? '停止中のルールが選ばれていません' : undefined}
            onClick={() => {
              if (!canRunList()) return
              setToggleError('')
              runToggle({ ids: resumableIds, names: [], kind: 'resume', accountId: selectedAccountId })
            }}
          >
            <Play size={16} aria-hidden="true" style={{ marginRight: 4, verticalAlign: -1 }} />
            まとめて再開
          </Button><Button
            type="button"
            variant="secondary"
            disabled={!canEdit}
            lockedReason={lockedReason}
            onClick={() => { if (!canRunList()) return; openMove([...selectedIds]) }}
          >
            <FolderIcon size={16} aria-hidden="true" style={{ marginRight: 4, verticalAlign: -1 }} />
            フォルダへ移す
          </Button></BulkBar>
      ) : null}
    </>
  )}</DelayedSkeleton>
}
