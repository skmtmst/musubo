'use client'

import { useState } from 'react'
import Button from '@/components/shared/button'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import Notice from '@/components/shared/notice'
import { api } from '@/lib/api'

/** 公開中のメニューを編集している間の知らせ。変更をやめると控えを片付け、公開中の内容を開き直す。 */
export function EditingPublishedNotice({ originalId, disabled, onDiscarded }: {
  /** 控えがある時の、元のメニューの番号。控えが無いか、編集できない人なら null。 */
  originalId: string | null
  disabled: boolean
  onDiscarded: (originalId: string) => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function discard() {
    if (!originalId || busy) return
    setBusy(true)
    setError('')
    try {
      const res = await api.richMenuGroups.discardEdit(originalId)
      if (!res.success) throw new Error(res.error)
      await onDiscarded(originalId)
      setOpen(false)
    } catch {
      setError('変更を消せませんでした。しばらくおいてから、もう一度お試しください。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Notice tone="info" action={originalId ? <Button variant="text" textTone="danger" disabled={disabled} onClick={() => { setError(''); setOpen(true) }}>変更をやめる</Button> : undefined}>
        公開中のメニューを直しています。「公開する」を押すまで、お客さまの画面は変わりません。
      </Notice>
      <ConfirmDialog open={open} title="直した内容を消しますか？" description="まだ公開していない変更を消して、いま公開中の内容に戻します。お客さまの画面は変わりません。"
        destructive confirmLabel="変更を消す" busy={busy} error={error || undefined} onConfirm={() => discard()} onCancel={() => { if (!busy) setOpen(false) }} />
    </>
  )
}
