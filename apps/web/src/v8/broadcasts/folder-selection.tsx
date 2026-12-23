'use client'

import type { Folder } from '@line-crm/shared'
import type { ListLeadSelection } from '@/components/shared/list-lead'
import { FolderMovePermissionError, useFolderMove } from '@/components/shared/use-folder-move'
import { api, type ApiBroadcast } from '@/lib/api'
import { canEditBroadcastNow, captureBroadcastWriteAccess, isFromHeadquarters } from './write-access'

export function useBroadcastFolderSelection({ accountId, canEdit, lockedReason, loading = false, broadcasts, folders, resetKey, onChanged }: {
  accountId: string | null
  /** 一覧を読み込んでいる間。送らず、実行中なら読み終わるのを待つ。 */
  loading?: boolean
  /** 絞り込み・検索・ページなど、見えている行の範囲を決める条件。変わると選択を外す。 */
  resetKey: string
  canEdit: boolean
  lockedReason?: string
  broadcasts: ApiBroadcast[]
  folders: Folder[]
  onChanged: () => Promise<void>
}) {
  const permitted = captureBroadcastWriteAccess()
  const items = Array.isArray(broadcasts)
    ? broadcasts
        .filter((broadcast): broadcast is ApiBroadcast => Boolean(broadcast && typeof broadcast === 'object' && !isFromHeadquarters(broadcast)))
        .map(broadcast => ({ ...broadcast, name: broadcast.title }))
    : []
  const selection = useFolderMove({
    accountId, canEdit, loading, items, folders, resetKey, onChanged,
    permission: { lockedReason, canWriteNow: canEditBroadcastNow },
    move: async (item, folderId) => {
      if (!permitted(item)) throw new FolderMovePermissionError()
      const response = await api.broadcasts.update(item.id, { folderId, expectedVersion: item.version ?? 0 })
      if (!response.success) throw new Error(response.error || 'フォルダへ移せませんでした')
    },
  })
  return {
    isSelected: selection.isSelected,
    pageCheckbox: items.length ? selection.pageCheckbox : null,
    checkbox: (broadcast: ApiBroadcast) => broadcast && typeof broadcast === 'object' && items.some(item => item.id === broadcast.id)
      ? selection.checkbox({ ...broadcast, name: broadcast.title }) : null,
    /* 一覧の左はし。統括から届いた配信は、この一覧ではまとめて操作できないので灰色の四角と理由。 */
    pageLeadSelection: items.length ? selection.pageLeadSelection : { ...selection.pageLeadSelection, unavailableReason: selection.pageLeadSelection.unavailableReason ?? 'まとめて操作できる配信がありません' },
    leadSelection: (broadcast: ApiBroadcast): ListLeadSelection => broadcast && typeof broadcast === 'object' && items.some(item => item.id === broadcast.id)
      ? selection.leadSelection({ ...broadcast, name: broadcast.title })
      : { label: `${broadcast?.title ?? '配信'}を選ぶ`, checked: false, onCheckedChange: () => {}, unavailableReason: '統括から届いた配信は、この一覧ではまとめて操作できません' },
    overlays: selection.overlays,
  }
}
