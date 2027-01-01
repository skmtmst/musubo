'use client'

import { useEffect, useRef, useState } from 'react'
import { Pencil, Plus, UserRound } from 'lucide-react'
import { api, type OpsReplySignature } from '@/lib/api'
import { opsCall } from '@/components/ops/ops-ui'
import Button from '@/components/shared/button'
import Checkbox from '@/components/shared/checkbox'
import Dialog from '@/components/shared/dialog'
import { DialogFormRow } from '@/components/shared/dialog-form-row'
import { Field } from '@/components/shared/form-controls'
import Notice from '@/components/shared/notice'
import { SaveErrorField } from '@/components/shared/save-form-errors'
import { TextArea } from '@/components/shared/text-field'
import { notifySaved } from '@/components/shared/toast'
import { fillSignature, SENDER_MARK, SIGNATURE_MAX, SIGNATURE_SAMPLE, type useReplySignature } from './use-reply-signature'
import styles from './reply-signature.module.css'

/** 返信の欄の下。付く署名をそのまま見せ、この返信だけ外す・署名を直す入口を置く。 */
export default function ReplySignature({ signature, attached, onAttachedChange, disabled, lockedReason }: {
  signature: ReturnType<typeof useReplySignature>
  attached: boolean
  onAttachedChange: (attached: boolean) => void
  disabled: boolean
  lockedReason?: string
}) {
  const [editing, setEditing] = useState(false)
  if (signature.failed) return <Notice tone="danger" action={<Button onClick={() => { void signature.load() }}>もう一度読み込む</Button>}>署名を読み込めませんでした。このまま送ると、署名は付きません。</Notice>
  if (!signature.value) return null
  const empty = !signature.text
  return (
    <div className={styles.box}>
      <div className={styles.head}>
        {empty ? <span className={styles.none}>署名はまだありません</span> : <Checkbox checked={attached} disabled={disabled} onCheckedChange={onAttachedChange}>署名を付ける</Checkbox>}
        <Button variant="text" lockedReason={lockedReason} onClick={() => setEditing(true)}>{empty ? <Plus aria-hidden="true" /> : <Pencil aria-hidden="true" />}{empty ? '署名を登録' : '署名を編集'}</Button>
      </div>
      {!empty && attached ? <p className={styles.preview} aria-label="付く署名">{signature.text}</p> : null}
      <SignatureDialog open={editing} value={signature.value} onClose={() => setEditing(false)} onSaved={signature.setValue} />
    </div>
  )
}

function SignatureDialog({ open, value, onClose, onSaved }: { open: boolean; value: OpsReplySignature; onClose: () => void; onSaved: (value: OpsReplySignature) => void }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const field = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { if (open) { setText(value.updatedAt === null ? SIGNATURE_SAMPLE : value.text); setError('') } }, [open, value.text, value.updatedAt])
  const insertName = () => {
    const from = field.current?.selectionStart ?? text.length, to = field.current?.selectionEnd ?? from
    setText(`${text.slice(0, from)}${SENDER_MARK}${text.slice(to)}`)
  }
  const save = async () => {
    setBusy(true)
    setError('')
    const res = await opsCall(api.ops.support.saveSignature({ text: text.trim(), expectedUpdatedAt: value.updatedAt }))
    setBusy(false)
    if (!res.success) { setError(res.error || '署名を保存できませんでした。時間をおいて、もう一度お試しください。'); return }
    onSaved(res.data)
    notifySaved('署名を保存しました')
    onClose()
  }
  const preview = fillSignature(text, value.senderName)
  return (
    <Dialog open={open} contentLayout="form" title="メールの署名" confirmLabel="保存する" busy={busy} error={error || undefined} onConfirm={() => save()} onCancel={() => { if (!busy) onClose() }}>
      <DialogFormRow>
        <Notice tone="info">新規のお客さまへの返信の最後に付きます。運営のみんなで同じ署名を使い、担当者の名前だけ、送る人の名前に変わります。</Notice>
      </DialogFormRow>
      <Field label="署名" htmlFor="reply-signature">
        <SaveErrorField names={['text']}><TextArea ref={field} id="reply-signature" rows={7} value={text} maxLength={SIGNATURE_MAX} disabled={busy} onChange={(event) => setText(event.target.value)} /></SaveErrorField>
      </Field>
      <div className={styles.insert}><Button variant="secondary" disabled={busy} onClick={insertName}><UserRound aria-hidden="true" />担当者の名前を入れる</Button></div>
      <Field label={`お客さまに届く形（${value.senderName} が送る時）`} readOnly>
        <p className={styles.preview}>{preview || '空のまま保存すると、署名は付きません。'}</p>
      </Field>
    </Dialog>
  )
}
