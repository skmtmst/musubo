'use client'

import { displayFormName, type Folder } from '@line-crm/shared'
import { api, ApiError, fetchApi } from '@/lib/api'
import { bulkFailureReason, type BulkRunAction } from '@/components/shared/bulk-run-dialog'
import { PERMISSION_LOCK_REASON } from '@/components/shared/permission-lock'
import { useListBulk } from '@/components/shared/use-list-bulk'
import { ListLeadCell, ListLeadTh } from '@/components/shared/list-lead'
import { UNFILED_VALUE, type Form } from './model'

type FormBulkKey = 'move' | 'stop' | 'archive' | 'delete'

const failure = bulkFailureReason

/** まとめて操作の1件分の更新。入力欄の無い操作なので、失敗は投げて結果の欄に理由を出す。 */
async function updateFormForBulk(formId: string, accountId: string, payload: Parameters<typeof api.forms.update>[2]) {
  const res = await api.forms.update(formId, accountId, payload)
  if (!res.success) throw new Error('止められませんでした')
}

/**
 * 回答フォームの一覧：左はしの四角と、まとめて操作（フォルダへ移す・受付を止める・アーカイブ・削除）。
 * どれも「…」の1件用と同じ口を1件ずつ呼ぶ。版（revision）は1件ごとに影響の口で読み直す。
 */
export function useFormBulk({ forms, accountId, resetKey, canEdit, canManage, pending = false, folders, onChanged }: {
  forms: Form[]
  accountId: string | null | undefined
  /** 絞り込み・検索・ページ・フォルダ。変わると選択を外す。 */
  resetKey: string
  canEdit: boolean
  /** 受付を止める・アーカイブ・削除は、サーバと同じくオーナーか管理者だけ。 */
  canManage: boolean
  pending?: boolean
  folders: Folder[]
  onChanged: () => void
}) {
  const impact = async (form: Form) => {
    if (!accountId) throw new Error('LINE公式アカウントを選んでください')
    const result = await api.forms.deleteImpact(form.id, accountId)
    if (!result.success) throw new Error('今の状態を確かめられませんでした')
    return result.data
  }
  const runs: Record<FormBulkKey, BulkRunAction<Form>> = {
    move: {
      label: 'フォルダへ移す',
      folders: [{ value: UNFILED_VALUE, label: '未分類' }, ...folders.map(folder => ({ value: folder.id, label: folder.name }))],
      run: async (form, { folderId }) => {
        if (!accountId) throw new Error('LINE公式アカウントを選んでください')
        const next = folderId === UNFILED_VALUE ? null : folderId
        if ((form.folderId ?? null) === next) return
        try {
          const res = await fetchApi<{ success: boolean }>(`/api/forms/${form.id}?account_id=${encodeURIComponent(accountId)}`, { method: 'PUT', body: JSON.stringify({ folderId: next }) })
          if (!res.success) throw new Error('移せませんでした')
        } catch (cause) { throw new Error(cause instanceof ApiError && cause.status === 422 ? 'そのフォルダはありません' : failure(cause, '移せませんでした')) }
      },
    },
    stop: {
      label: '受付を止める',
      applies: form => form.isActive && form.status !== 'archived',
      skipReason: '受付中ではありません',
      note: '止めたあとも、集まった回答は残ります。',
      run: async (form) => {
        try {
          const found = await impact(form)
          await updateFormForBulk(form.id, accountId!, { isActive: false, expectedContentRevision: found.contentRevision })
        } catch (cause) { throw new Error(failure(cause, '止められませんでした')) }
      },
    },
    archive: {
      label: 'アーカイブする',
      applies: form => form.status !== 'archived',
      skipReason: 'もうアーカイブ済みです',
      note: '一覧から隠します。集まった回答と友だち情報に保存した答えは残ります。',
      run: async (form) => {
        try {
          const found = await impact(form)
          if (!found.canArchive) throw new Error('今はアーカイブできません')
          const res = await api.forms.archive(form.id, accountId!, found.revision)
          if (!res.success) throw new Error('アーカイブできませんでした')
        } catch (cause) { throw new Error(failure(cause, 'アーカイブできませんでした')) }
      },
    },
    delete: {
      label: '削除する',
      destructive: true,
      note: '削除できるのは、未公開・回答なし・利用先なしのフォームだけです。それ以外はできなかった物として残ります。',
      run: async (form) => {
        try {
          const found = await impact(form)
          if (!found.canDelete) throw new Error('未公開・回答なし・利用先なしのフォームだけ削除できます')
          const res = await api.forms.remove(form.id, accountId!, found.revision)
          if (!res.success) throw new Error('削除できませんでした')
        } catch (cause) { throw new Error(failure(cause, '削除できませんでした')) }
      },
    },
  }

  const managerLock = canManage ? null : PERMISSION_LOCK_REASON.manager
  const bulk = useListBulk<Form>({
    items: forms,
    getId: form => form.id,
    getName: form => displayFormName(form.name),
    noun: '回答フォーム',
    accountId,
    resetKey,
    canEdit,
    pending,
    onChanged,
    actions: [
      { key: 'move', button: 'フォルダへ移す', ...runs.move },
      { key: 'stop', button: '受付を止める', lockedReason: managerLock, ...runs.stop },
      { key: 'archive', button: 'アーカイブ', lockedReason: managerLock, ...runs.archive },
      { key: 'delete', button: '削除', lockedReason: managerLock, ...runs.delete },
    ],
  })
  const leadTh = <ListLeadTh selection={bulk.pageSelection} />
  const leadCell = (form: Form) => <ListLeadCell selection={bulk.rowSelection(form)} />
  return { leadTh, leadCell, bar: bulk.bar, dialog: bulk.dialog, isSelected: bulk.isSelected }
}
