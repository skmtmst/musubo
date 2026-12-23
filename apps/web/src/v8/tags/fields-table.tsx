'use client'

import { RowNameLink } from '@/components/shared/table';
import { List } from 'lucide-react';
import { FolderDotName } from '@/components/shared/folder-dot';
import EmptyList from '@/components/shared/empty-list'
import ListState from '@/components/shared/list-state';
import { forbiddenMessageForRole } from '@/components/shared/role-forbidden-message';
import { useStaffRole } from '@/lib/staff-role';
import { RowMenu } from '@/components/shared/row-actions';
import ContextMenu from '@/components/shared/context-menu';
import { ListPager } from '@/components/templates/list-page';
import Pagination from '@/components/shared/pagination';
import { DataTable, TableHeadRow, Th, Tr, Td } from '@/components/shared/table';
import { ListLeadCell, ListLeadTh } from '@/components/shared/list-lead';
import { useListBulk } from '@/components/shared/use-list-bulk';
import { bulkFailureReason } from '@/components/shared/bulk-run-dialog';
import { api } from '@/lib/api';
import { formatNumber } from '@/lib/format';
import type { FriendField } from '@line-crm/shared';
import { DelayedSkeleton } from '@/components/shared/skeleton';
import ReorderHandle from '@/components/shared/reorder-handle';
import { destinationLabel, fieldDeletionBlockedReason, knownUsageCount } from '@/components/friend-fields/field-list';
import styles from './list.module.css';
import TruncatedText from '@/components/shared/truncated-text';
import { emptyValue } from '@/components/shared/empty-value';
import { classifyApiFailure } from '@/components/shared/api-error-message';
import type { useFieldsTab } from './use-fields-tab'
import { fieldTypeWord } from './fields-list-model'

export default function FieldsTable({ accountId, canEdit, host, items, loaded, status, error, errorCause, query, setQuery, type, setType, folderFilter, setFolderFilter, pageSize, page, setPage, dragId, setDragId, leavingId, openMenuId, setOpenMenuId, openFieldDetail, load, visible, pages, currentPage, liveOrder, bodyRef, move, keyboardMove, rowMenuItems, fieldContextItems, folderDotOf, filterActive, createButton }: ReturnType<typeof useFieldsTab>) {
  const staffRole = useStaffRole()
  const ready = loaded && (status === 'ready' || status === 'loading')
  /* 一覧の左はしの四角と、まとめて削除（「…」の削除を1件ずつくり返す）。共通項目は動かせず選べない。 */
  const bulkRun = host ? host.bulkRemove : async (id: string) => {
    if (!accountId) throw new Error('アカウントを選び直してください')
    const response = await api.friendFields.delete(id, accountId)
    if (!response.success) throw new Error('削除できませんでした')
  }
  const bulk = useListBulk<FriendField>({
    items: liveOrder.shown,
    getId: (field) => field.id,
    getName: (field) => field.name,
    noun: '友だち情報欄',
    accountId,
    resetKey: [query, type, folderFilter, pageSize, page].join('|'),
    canEdit,
    pending: staffRole === null,
    hint: host ? undefined : '使われている項目と共通項目は、まとめて削除できません',
    onChanged: () => { if (host) host.reload(); else void load() },
    actions: bulkRun ? [{
      key: 'delete', button: '削除', label: '削除する', destructive: true,
      applies: (field) => !field.isInherited && (host ? true : fieldDeletionBlockedReason(field) === null),
      skipReason: host ? undefined : '共通項目と、使われている項目は「…」から1件ずつ',
      run: async (field) => { try { await bulkRun(field.id) } catch (cause) { throw new Error(bulkFailureReason(cause, '削除できませんでした')) } },
    }] : [],
  })
  const inheritedReason = '共通項目は移行後に操作できます'
  return status === 'forbidden' ? (
    <ListState kind="forbidden" title="友だち情報欄を見る権限がありません" description={forbiddenMessageForRole(staffRole, host ? 'hq' : 'store', { error: errorCause })} onRetry={() => load({ userInitiated: true })} />
  ) : status === 'error' ? (
    <ListState kind="error" error={errorCause} title="友だち情報欄を読み込めませんでした" description={classifyApiFailure(errorCause) === 'rateLimited' ? undefined : (error || undefined)} onRetry={() => load({ userInitiated: true })} />
  ) : ready && (items.length === 0 || visible.length === 0) ? (
    <EmptyList icon={<List aria-hidden="true" />} title="まだ情報欄がありません" description="友だちに入力してもらう項目（誕生日・住まいなど）を作れます。" action={createButton(false)} filtered={filterActive} onClearFilters={() => { setQuery(''); setType('all'); setFolderFilter('') }} />
  ) : (
    <DelayedSkeleton loading={!ready} skeleton={<div className={styles.skeleton} aria-busy="true" />}>
      <DataTable className={styles.table}>
        <thead>
          <TableHeadRow>
            <ListLeadTh ordered selection={bulk.pageSelection} />
            <Th className={styles.searchColName}>項目名</Th>
            <Th className={styles.fieldColType}>種類</Th>
            <Th className={styles.fieldColType}>入っている人</Th>
            <Th className={styles.fieldColType}>回答フォーム</Th>
            <Th className={styles.fieldColPlace}>出す場所</Th>
            <Th className={styles.colMenu}><span className="sr-only">操作</span></Th>
          </TableHeadRow>
        </thead>
        <tbody ref={bodyRef}>
          {liveOrder.shown.map((field, rowIndex) => {
            const usage = knownUsageCount(field)
            const key = `{{field.${field.fieldKey}}}`
            return (
              <Tr
                interactive
                key={field.id}
                data-reorder-id={field.id}
                onDragEnter={() => { if (canEdit && dragId && !field.isInherited) liveOrder.enter(field.id) }}
                onDragOver={canEdit && dragId && !field.isInherited ? (event) => event.preventDefault() : undefined}
                onDrop={canEdit && dragId && !field.isInherited ? () => void move(liveOrder.dropTarget(field.id)) : undefined}
                className={`${styles.row} ${styles.fieldRow}`}
                leaving={leavingId === field.id}
                tabIndex={0}
                detailKey="field" onOpen={() => openFieldDetail(field.id)}
                 data-row-id={field.id}
                selected={bulk.isSelected(field.id) || undefined}
              >
                <ListLeadCell
                  ordered
                  selection={field.isInherited ? { ...bulk.rowSelection(field), unavailableReason: canEdit ? inheritedReason : bulk.rowSelection(field).unavailableReason } : bulk.rowSelection(field)}
                  draggable={canEdit && !field.isInherited}
                  onDragStart={() => { if (!canEdit || field.isInherited) return; setDragId(field.id) }}
                  onDragEnd={() => setDragId(null)}
                  order={field.isInherited ? { kind: 'locked', reason: '共通項目は移行後に並び替えできます' } : {
                    kind: 'handle',
                    handle: canEdit ? <ReorderHandle
                      label={field.name}
                      onMove={(direction) => { if (!canEdit || field.isInherited) return; void keyboardMove(field.id, direction) }}
                    >
                      <span aria-hidden>⠿</span>
                    </ReorderHandle> : null,
                    /* 番号は保存した並び順の位置。絞り込み中は全体の位置ではないので出さない。 */
                    number: filterActive ? null : formatNumber((currentPage - 1) * pageSize + rowIndex + 1),
                  }}
                />
                <Td className={styles.searchColName}>
                  <ContextMenu label={`項目「${field.name}」の操作`} items={fieldContextItems(field)}>
                    <div className={styles.nameRow}>
                      <FolderDotName folder={folderDotOf(field.folderId)}>
                        {canEdit && !host ? (
                          <RowNameLink href={`/tags/fields/edit?id=${encodeURIComponent(field.id)}`} className={styles.name}  onClick={(event) => event.stopPropagation()}><TruncatedText value={String(field.name ?? '')} /></RowNameLink>
                        ) : host && canEdit ? <RowNameLink href="#" className={styles.name}  onClick={(event) => { event.preventDefault(); event.stopPropagation(); host.onEdit(field.id) }}><TruncatedText value={String(field.name ?? '')} /></RowNameLink> : <span className={styles.name} ><TruncatedText value={String(field.name ?? '')} /></span>}
                      </FolderDotName>
                    </div>

                  </ContextMenu>
                </Td>
                <Td className={styles.fieldColType}><span className={styles.cellText}>{fieldTypeWord(field.type)}</span></Td>
                <Td className={styles.fieldColType}><span className={styles.cellText}>{usage === null ? emptyValue('unknown') : `${usage}人`}</span></Td>
                <Td className={styles.fieldColType}>
                  <span className={styles.cellText} title={field.formUsageCount === undefined ? '回答フォームの使用数は未集計' : undefined}>
                    {field.formUsageCount === undefined || field.formUsageCount === 0 ? emptyValue('unknown') : `${field.formUsageCount}つ`}
                  </span>
                </Td>
                <Td className={styles.fieldColPlace}><span className={styles.cellText} title={host ? undefined : destinationLabel(field)}>{host ? emptyValue('unknown') : destinationLabel(field)}</span></Td>
                {/* 統括の［配る］は行の「…」の中（B-253：行の右端は「…」1つ）。 */}
                <Td className={styles.colMenu}>
                  <span className={styles.menuAnchor}>
                    {(!host || canEdit) ? <RowMenu
                      size="row"
                      label={`項目「${field.name}」の操作`}
                      items={rowMenuItems(field)}
                      open={openMenuId === field.id}
                      onOpenChange={(next) => setOpenMenuId(next ? field.id : null)}
                    /> : null}
                  </span>
                </Td>
              </Tr>
            )
          })}
        </tbody>
      </DataTable>

      <ListPager>
        <Pagination page={currentPage} pageCount={pages} onPageChange={setPage} ariaLabel="友だち情報欄のページ送り"
          range={{ total: visible.length, first: (currentPage - 1) * pageSize + 1, last: Math.min(currentPage * pageSize, visible.length) }} />
      </ListPager>
      {bulk.bar}
      {bulk.dialog}

    </DelayedSkeleton>
  )
}
