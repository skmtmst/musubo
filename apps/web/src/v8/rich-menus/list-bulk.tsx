'use client'

import { api, type RichMenuGroupListItem } from '@/lib/api'
import { bulkFailureReason, type BulkRunAction } from '@/components/shared/bulk-run-dialog'
import { useListBulk } from '@/components/shared/use-list-bulk'

/**
 * リッチメニューの一覧：左はしの四角と、まとめて操作。
 * 「…」のうち、まとめてやって安全なのは下書きの削除だけ。公開中の取り下げ・表示先の変更・
 * 既定の印の付いた下書きは1件ずつ確かめる（ここでは対象外として数える）。
 */
export function useRichMenuBulk({ groups, accountId, resetKey, canEdit, pending = false, loading = false, onChanged }: {
  groups: readonly RichMenuGroupListItem[]
  accountId: string | null | undefined
  /** 検索・フォルダ・絞り込み・並び・件数・ページ。変わると選択を外す。 */
  resetKey: string
  canEdit: boolean
  pending?: boolean
  /** 一覧を読み込んでいる間。始めず、実行中なら読み終わるのを待つ。 */
  loading?: boolean
  onChanged: () => void
}) {
  const remove: BulkRunAction<RichMenuGroupListItem> = {
    label: '削除する',
    destructive: true,
    applies: group => group.status === 'draft' && !group.isDefaultForAll,
    skipReason: '公開中と、既定の印が付いた下書きは「…」から1件ずつ',
    note: '下書きだけを削除します。公開中のメニューには触りません。',
    run: async (group) => {
      if (!Number.isSafeInteger(group.version) || (group.version ?? 0) < 1) throw new Error('版を確かめられません。読み直してください')
      try {
        const res = await api.richMenuGroups.delete(group.id, group.version)
        if (!res.success) throw new Error('削除できませんでした')
      } catch (cause) {
        throw new Error(bulkFailureReason(cause, '削除できませんでした'))
      }
    },
  }

  const bulk = useListBulk<RichMenuGroupListItem>({
    items: groups,
    getId: group => group.id,
    getName: group => group.name,
    noun: 'リッチメニュー',
    accountId,
    resetKey,
    canEdit,
    pending,
    loading,
    onChanged,
    hint: 'まとめて削除できるのは下書きだけです',
    actions: [{ key: 'delete', button: '削除', ...remove }],
  })
  return { headSelection: bulk.pageSelection, rowSelection: bulk.rowSelection, bar: bulk.bar, dialog: bulk.dialog, isSelected: bulk.isSelected }
}
