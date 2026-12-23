'use client'

import { useEffect, useState } from 'react'
import { api, type RichMenuGroupListItem } from '@/lib/api'
import BulkBar from '@/components/shared/bulk-bar'
import Button from '@/components/shared/button'
import BulkRunDialog, { bulkFailureReason, type BulkRunAction } from '@/components/shared/bulk-run-dialog'
import type { ListLeadSelection } from '@/components/shared/list-lead'

/**
 * リッチメニューの一覧：左はしの四角と、まとめて操作。
 * 「…」のうち、まとめてやって安全なのは下書きの削除だけ。公開中の取り下げ・表示先の変更・
 * 既定の印の付いた下書きは1件ずつ確かめる（ここでは対象外として数える）。
 */
export function useRichMenuBulk({ groups, accountId, canEdit, onChanged }: {
  groups: readonly RichMenuGroupListItem[]
  accountId: string | null | undefined
  canEdit: boolean
  onChanged: () => void
}) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [open, setOpen] = useState(false)
  useEffect(() => { setSelected(new Set()); setOpen(false) }, [accountId])
  const shownIds = groups.map(group => group.id)
  const shownSelected = shownIds.filter(id => selected.has(id))
  const readonlyReason = canEdit ? null : '閲覧のみのため選べません'

  const headSelection: ListLeadSelection = {
    label: '表示中のリッチメニューをすべて選ぶ',
    checked: shownIds.length > 0 && shownSelected.length === shownIds.length,
    indeterminate: shownSelected.length > 0 && shownSelected.length < shownIds.length,
    unavailableReason: readonlyReason ?? (shownIds.length === 0 ? '選べるリッチメニューがありません' : null),
    onCheckedChange: checked => setSelected(current => { const next = new Set(current); for (const id of shownIds) { if (checked) next.add(id); else next.delete(id) } return next }),
  }
  const rowSelection = (group: RichMenuGroupListItem): ListLeadSelection => ({
    label: `${group.name}を選ぶ`,
    checked: selected.has(group.id),
    unavailableReason: readonlyReason,
    onCheckedChange: checked => setSelected(current => { const next = new Set(current); if (checked) next.add(group.id); else next.delete(group.id); return next }),
  })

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

  const bar = canEdit && selected.size > 0 ? <BulkBar count={selected.size} total={shownIds.length} onSelectAll={() => setSelected(new Set(shownIds))} onClear={() => setSelected(new Set())} hint="まとめて削除できるのは下書きだけです">
    <Button type="button" variant="text" textTone="danger" onClick={() => setOpen(true)}>削除</Button>
  </BulkBar> : null

  const dialog = open ? <BulkRunDialog<RichMenuGroupListItem>
    noun="リッチメニュー"
    targets={groups.filter(group => selected.has(group.id))}
    getId={group => group.id}
    getName={group => group.name}
    action={remove}
    onFinish={({ failedIds }) => { setSelected(new Set(failedIds)); onChanged() }}
    onClose={() => setOpen(false)}
  /> : null

  return { headSelection, rowSelection, bar, dialog, isSelected: (id: string) => selected.has(id) }
}
