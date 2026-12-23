'use client'

import { useEffect, useState } from 'react'
import { displayFormName, type Folder } from '@line-crm/shared'
import { api, ApiError, fetchApi } from '@/lib/api'
import BulkBar from '@/components/shared/bulk-bar'
import Button from '@/components/shared/button'
import BulkRunDialog, { bulkFailureReason, type BulkRunAction } from '@/components/shared/bulk-run-dialog'
import { ListLeadCell, ListLeadTh } from '@/components/shared/list-lead'
import { UNFILED_VALUE, type Form } from './model'

type FormBulkKey = 'move' | 'stop' | 'archive' | 'delete'

const failure = bulkFailureReason

/**
 * 回答フォームの一覧：左はしの四角と、まとめて操作（フォルダへ移す・受付を止める・アーカイブ・削除）。
 * どれも「…」の1件用と同じ口を1件ずつ呼ぶ。版（revision）は1件ごとに影響の口で読み直す。
 */
export function useFormBulk({ forms, accountId, canEdit, folders, onChanged }: {
  forms: Form[]
  accountId: string | null | undefined
  canEdit: boolean
  folders: Folder[]
  onChanged: () => void
}) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [action, setAction] = useState<FormBulkKey | null>(null)
  useEffect(() => { setSelected(new Set()); setAction(null) }, [accountId])
  const shownIds = forms.map(form => form.id)
  const shownSelected = shownIds.filter(id => selected.has(id))
  const targets = forms.filter(form => selected.has(form.id))
  const readonlyReason = canEdit ? null : '閲覧のみのため選べません'
  const toggle = (id: string, checked: boolean) => setSelected(current => { const next = new Set(current); if (checked) next.add(id); else next.delete(id); return next })

  const leadTh = <ListLeadTh selection={{
    label: '表示中の回答フォームをすべて選ぶ',
    checked: shownIds.length > 0 && shownSelected.length === shownIds.length,
    indeterminate: shownSelected.length > 0 && shownSelected.length < shownIds.length,
    unavailableReason: readonlyReason ?? (shownIds.length === 0 ? '選べる回答フォームがありません' : null),
    onCheckedChange: checked => setSelected(current => { const next = new Set(current); for (const id of shownIds) { if (checked) next.add(id); else next.delete(id) } return next }),
  }} />
  const leadCell = (form: Form) => <ListLeadCell selection={{
    label: `${displayFormName(form.name)}を選ぶ`,
    checked: selected.has(form.id),
    unavailableReason: readonlyReason,
    onCheckedChange: checked => toggle(form.id, checked),
  }} />

  const impact = async (form: Form) => {
    if (!accountId) throw new Error('LINE公式アカウントを選んでください')
    const result = await api.forms.deleteImpact(form.id, accountId)
    if (!result.success) throw new Error('今の状態を確かめられませんでした')
    return result.data
  }
  const actions: Record<FormBulkKey, BulkRunAction<Form>> = {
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
          const res = await api.forms.update(form.id, accountId!, { isActive: false, expectedContentRevision: found.contentRevision })
          if (!res.success) throw new Error('止められませんでした')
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

  const bar = canEdit && selected.size > 0 ? <BulkBar count={selected.size} total={shownIds.length} onSelectAll={() => setSelected(new Set(shownIds))} onClear={() => setSelected(new Set())}>
    <Button type="button" onClick={() => setAction('move')}>フォルダへ移す</Button>
    <Button type="button" onClick={() => setAction('stop')}>受付を止める</Button>
    <Button type="button" onClick={() => setAction('archive')}>アーカイブ</Button>
    <Button type="button" variant="text" textTone="danger" onClick={() => setAction('delete')}>削除</Button>
  </BulkBar> : null

  const dialog = action ? <BulkRunDialog<Form>
    noun="回答フォーム"
    targets={targets}
    getId={form => form.id}
    getName={form => displayFormName(form.name)}
    action={actions[action]}
    onFinish={({ failedIds }) => { setSelected(new Set(failedIds)); onChanged() }}
    onClose={() => setAction(null)}
  /> : null

  return { leadTh, leadCell, bar, dialog, isSelected: (id: string) => selected.has(id) }
}
