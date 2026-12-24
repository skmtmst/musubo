'use client'

import { useSaveFormErrors } from '@/components/shared/save-form-errors'
import { notifyToast } from '@/components/shared/toast'
import { api } from '@/lib/api'
import type { MediaItem } from '@line-crm/shared'
import type { Dispatch,RefObject,SetStateAction } from 'react'
import { summarizeBulkDeleteResult } from './media-delete-impact'
import type { BulkRunner } from '@/components/shared/bulk-runner'
import { BULK_CHANGED_NOTICE, BULK_MISSING_REASON } from '@/components/shared/bulk-scope'
import { formatNumber } from '@/lib/format'


type DeleteMediaSelectionContext = {
  items: MediaItem[]
  /** 書き込みは共通の実行の仕組みを通す。候補は今選ばれていて、使っていないと分かっている札。 */
  runner: BulkRunner<MediaItem>
  latestAccountRef: RefObject<string | null>
  load: () => Promise<void>
  loadKpis: () => Promise<void>
  saveErrors: ReturnType<typeof useSaveFormErrors>
  selectedAccountId: string | null
  selectionItems: MediaItem[]
  isCurrent: () => boolean
  setBulkBusy: Dispatch<SetStateAction<boolean>>
  setBulkConfirm: Dispatch<SetStateAction<string[] | null>>
  setBulkProgress: Dispatch<SetStateAction<{ done: number; total: number; } | null>>
  setError: Dispatch<SetStateAction<string>>
  setSelected: Dispatch<SetStateAction<Set<string>>>
}

export async function deleteMediaSelection({ items, runner, latestAccountRef, load, loadKpis, saveErrors, selectedAccountId, selectionItems, setBulkBusy, setBulkConfirm, setBulkProgress, setError, setSelected, isCurrent }: DeleteMediaSelectionContext, ids: string[]) {
    const accountAtRequest = selectedAccountId
    if (!accountAtRequest || runner.blocked) return
    /* 押す直前に、窓の対象が今も選ばれていて消せる札と同じかを ID の組で照らす。違えば送らずに確かめ直してもらう。 */
    const check = runner.verify(ids)
    if (!check.same) {
      setBulkConfirm(check.ids.length ? check.ids : null)
      setError(check.ids.length ? BULK_CHANGED_NOTICE : `選んだ物は${BULK_MISSING_REASON}。選び直してください。`)
      return
    }
    setBulkBusy(true)
    setBulkProgress({ done: 0, total: ids.length })
    setError('')
    /*
      409（再取得時に使用中となっていた場合）も通信失敗も、ここでは
      名前だけ控えて次へ進む。件ごとに文を出すと最後の1件しか残らないため。
    */
    const out = await runner.each(ids, async (item) => {
      const result = await api.media.delete(item.id, accountAtRequest)
      if (!result.success) throw new Error('delete_failed')
    }, { onProgress: done => setBulkProgress({ done, total: ids.length }) })
    if (!out || !isCurrent()) return
    /* 途中で店・条件・権限が変わったら、選択と結果には触らず窓を閉じて読み直す（止めた知らせは仕組みが出す）。 */
    if (out.interrupted || accountAtRequest !== latestAccountRef.current) {
      setBulkBusy(false)
      setBulkConfirm(null)
      setBulkProgress(null)
      if (accountAtRequest === latestAccountRef.current) { void load(); void loadKpis() }
      return
    }
    for (const { cause } of out.failed) saveErrors.capture(cause)
    const failedNames = out.failed.map(({ row }) => row.filename ?? row.id)
    const result = summarizeBulkDeleteResult(out.succeeded.length, failedNames)
    const missingNote = out.missing.length ? `${formatNumber(out.missing.length)} 件は${BULK_MISSING_REASON}でした。` : ''
    if (missingNote) result.message = out.succeeded.length || failedNames.length ? `${result.message}。${missingNote}` : `選んだ物は${BULK_MISSING_REASON}でした。`
    setSelected(new Set())
    setBulkConfirm(null)
    setBulkBusy(false)
    setBulkProgress(null)
    void load()
    void loadKpis()
    if (result.tone === 'success') notifyToast(result.message)
    else setError(result.message)
  }
