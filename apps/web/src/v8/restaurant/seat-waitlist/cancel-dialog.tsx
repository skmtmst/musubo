'use client'
import { useRef, useState, type ReactNode } from 'react'
import { withHonorific } from '@line-crm/shared'
import Dialog from '@/components/shared/dialog'
import OperationTargetSummary from '@/components/shared/operation-target-summary'
import { notifyToast } from '@/components/shared/toast'
import { restaurantTestApi, type SeatWaitlistEntry } from '@/lib/restaurant-test-api'
import { describeActionFailure, useActionError } from '@/lib/use-action-error'

type Target = { entry: SeatWaitlistEntry; generation: number }

/**
 * 待ちを取り消す確かめの窓。開いた時の行の版（confirmation_revision）で送り、版が変わっていたら口が 409 で断る。
 * 失敗しても窓は閉じず、理由を窓の中に残して一覧を読み直す（やり直せる）。
 * アカウント・店を切り替えるたびに世代を進める。前の世代の窓は閉じ、残っていた押し口からも送らず、
 * 前の世代で送った取り消しの結果（知らせ・理由・読み直し）は今の窓へ出さない。同じ店へ戻っても前の窓は開き直さない。
 * 送っている間の印と二度押しの錠は世代ごとに持つ（切り替えた先の窓は、前の店の返事を待たずに押せる）。
 */
export function useSeatWaitlistCancel({ accountId, storeId, storeName, scope, reload }: {
  accountId: string
  storeId: string
  storeName?: string
  /** 一覧を読んだアカウント・店の印（useSeatWaitlist の scope）。 */
  scope: string
  reload: () => Promise<void>
}): { open: (entry: SeatWaitlistEntry) => void; dialog: ReactNode } {
  const generationRef = useRef({ scope, id: 0 })
  if (generationRef.current.scope !== scope) generationRef.current = { scope, id: generationRef.current.id + 1 }
  const generation = generationRef.current.id
  const [target, setTarget] = useState<Target | null>(null)
  const [busyGeneration, setBusyGeneration] = useState<number | null>(null)
  const sending = useRef<number | null>(null)
  const action = useActionError(String(generation))
  const busy = busyGeneration === generation

  const open = (entry: SeatWaitlistEntry) => {
    if (sending.current === generation) return
    action.clear()
    setTarget({ entry, generation })
  }
  const close = () => {
    if (sending.current === generation) return
    action.clear()
    setTarget(null)
  }
  const runCancel = async () => {
    if (!target || target.generation !== generationRef.current.id || sending.current === target.generation) return
    const request = target.generation
    const current = () => request === generationRef.current.id
    sending.current = request
    setBusyGeneration(request)
    action.clear()
    try {
      const revision = target.entry.confirmation_revision
      if (revision === undefined || !Number.isSafeInteger(revision)) throw new Error('確認した版がありません')
      await restaurantTestApi.cancelSeatWaitlist(accountId, target.entry.id, revision)
      if (!current()) return
      setTarget(null)
      notifyToast(`${withHonorific(target.entry.customer_name, 'さま')}のキャンセル待ちを取り消しました。`)
      await reload()
    } catch (caught) {
      if (!current()) return
      action.setError(describeActionFailure(caught, '取り消し'))
      await reload()
    } finally {
      // 切り替えた後に返っても、その世代の印と錠だけを外す（今の世代の送信中の印は消さない）。
      if (sending.current === request) sending.current = null
      setBusyGeneration((value) => (value === request ? null : value))
    }
  }

  const shown = target && target.generation === generation ? target : null
  const dialog = (
    <Dialog
      open={shown !== null}
      title="キャンセル待ちを取り消しますか？"
      description={`${withHonorific(shown?.entry.customer_name ?? '', 'さま')}の待ちを取り消します。知らせた後の待ちなら、押さえていた席は次の方へ回ります。`}
      confirmLabel="取り消す"
      tone="destructive"
      confirmation
      busy={busy}
      error={action.error}
      onCancel={close}
      onConfirm={() => void runCancel()}
    >
      <OperationTargetSummary accounts={[{ id: accountId }]} store={{ id: storeId, name: storeName }} />
    </Dialog>
  )
  return { open, dialog }
}
