'use client'

import { useRef } from 'react'
import { bulkFailureReason } from '@/components/shared/bulk-run-dialog'
import { useListBulk } from '@/components/shared/use-list-bulk'
import { api, type BroadcastMessageAsset } from '@/lib/api'
import type { Template } from './list-model'

export type CarouselListItem = BroadcastMessageAsset & { nativeTemplate?: Template }
export const nativeOf = (item: BroadcastMessageAsset) => (item as CarouselListItem).nativeTemplate
const UNFILED_VALUE = 'unfiled'

/*
 * まとめて選ぶ。読み直しの間は一覧が空になるので、直前の行を持ち続けて結果の窓と「失敗した分だけやり直す」を残す。
 * 素材のフォルダを変える口は本文の保存と1つで、公開中の素材に「未公開の変更」を作ってしまうため、
 * 「フォルダへ移す」は置き場だけを変えられるテンプレートのカルーセルにだけ出す。
 */
export function useAssetBulk({ enabled, ready, rows, noun, accountId, resetKey, canEdit, pending, folders, onChanged }: {
  enabled: boolean
  ready: boolean
  rows: BroadcastMessageAsset[]
  noun: string
  accountId: string
  resetKey: string
  canEdit: boolean
  pending: boolean
  folders: readonly { id: string; name: string }[]
  onChanged: () => void
}) {
  const shownRows = useRef<BroadcastMessageAsset[]>([])
  if (ready) shownRows.current = rows
  return useListBulk<BroadcastMessageAsset>({
    items: enabled ? shownRows.current : [],
    getId: item => item.id,
    getName: item => item.name,
    noun,
    accountId,
    resetKey,
    canEdit,
    pending,
    loading: !ready,
    onChanged,
    actions: [{
      key: 'move', button: 'フォルダへ移す', label: 'フォルダへ移す', onlyWhenApplies: true,
      applies: item => Boolean(nativeOf(item)),
      skipReason: 'まとめて移せない種類です。1件ずつ編集で変えられます',
      folders: [{ value: UNFILED_VALUE, label: '未分類' }, ...folders.map(folder => ({ value: folder.id, label: folder.name }))],
      run: async (item, { folderId: target }) => {
        try {
          const result = await api.templates.update(nativeOf(item)!.id, { folderId: target === UNFILED_VALUE ? null : target })
          if (!result.success) throw new Error('移せませんでした')
        } catch (cause) { throw new Error(bulkFailureReason(cause, '移せませんでした')) }
      },
    }, {
      key: 'delete', button: 'まとめて削除する', label: '削除する', destructive: true,
      applies: item => { const template = nativeOf(item); return !template || template.usageCount === 0 },
      skipReason: '使っている、または使用先を確かめられない物です。先に使用先を差し替えてください',
      run: async item => {
        try {
          const template = nativeOf(item)
          if (template && !(Number.isSafeInteger(template.confirmationRevision) && template.confirmationRevision! > 0)) throw new Error('今の状態を確かめられませんでした。読み直してください')
          const result = template
            ? await api.templates.bulkDelete([{ id: template.id, expectedRevision: template.confirmationRevision! }])
            : await api.broadcastMessageAssets.delete(item.id)
          if (!result.success) throw new Error('削除できませんでした')
        } catch (cause) { throw new Error(bulkFailureReason(cause, '削除できませんでした')) }
      },
    }],
  })
}
