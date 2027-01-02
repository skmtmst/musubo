'use client'

import { Trash2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, api, type OpsNotifyEmail } from '@/lib/api'
import { describeApiFailure } from '@/components/shared/api-error-message'
import Button from '@/components/shared/button'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import { FieldError } from '@/components/shared/form-controls'
import IconButton from '@/components/shared/icon-button'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import StatusBadge from '@/components/shared/status-badge'
import { TextField } from '@/components/shared/text-field'
import { notifySaved } from '@/components/shared/toast'
import { isStepUpRequired, useStepUpGate } from '@/components/step-up-prompt'
import styles from './notify-emails.module.css'
import { OPS_READONLY_LOCK_REASON } from './use-ops-read-only'

const MAX = 10
/** サーバーが理由つきで断った時の文。 */
const REFUSALS: Record<string, string> = {
  MAIL_FAILED: '確認のメールを送れませんでした。アドレスに間違いがないか確かめて、もう一度お試しください。',
  TOO_SOON: '送ったばかりです。1分ほどおいて、もう一度お試しください。',
  DUPLICATE: 'このアドレスは、もう入っています。画面を読み直してください。',
  INTAKE: 'お問い合わせを受け付けるアドレスなので、宛先にはできません。別のアドレスを入力してください。',
  FULL: `${MAX}件まで追加できます。新しく追加するには、どれかを外してください。`,
  LAST: 'ほかに届く宛先が無いので外せません。先に、別の宛先を追加してください。',
  MISSING: 'この宛先は、もうありません。画面を読み直してください。',
}

/**
 * お問い合わせなど、運営に届くメールの宛先（メンバー管理 › 運営の情報）。
 * 追加した人がメールの［受け取る］を押すまでは「確認待ち」で、まだ届かない。届く宛先が最後の1件の時は外せない。
 */
export default function NotifyEmailsCard({ access }: { access: 'unknown' | 'readonly' | 'writer' }) {
  const [rows, setRows] = useState<OpsNotifyEmail[] | null>(null)
  const [loadError, setLoadError] = useState<unknown>(null)
  const [value, setValue] = useState('')
  const [fieldError, setFieldError] = useState('')
  const [error, setError] = useState('')
  const [removing, setRemoving] = useState<OpsNotifyEmail | null>(null)
  const [removeError, setRemoveError] = useState('')
  const [busy, setBusy] = useState<'add' | 'resend' | 'remove' | null>(null)
  const busyRef = useRef(false)
  const { gate, prompt } = useStepUpGate()

  const load = useCallback(async () => {
    setLoadError(null)
    try {
      const response = await api.ops.notifyEmails.list()
      if (!response.success) throw new Error(response.error)
      setRows(response.data)
    } catch (caught) { setLoadError(caught) }
  }, [])
  useEffect(() => { void load() }, [load])

  const once = async (kind: 'add' | 'resend' | 'remove', work: () => Promise<OpsNotifyEmail[] | null>, done: () => void, failed: (caught: unknown) => void) => {
    if (busyRef.current || access !== 'writer') return
    busyRef.current = true
    setBusy(kind)
    setError('')
    try {
      const next = await work()
      if (next) { setRows(next); done() }
    } catch (caught) { failed(caught) } finally { busyRef.current = false; setBusy(null) }
  }
  const read = (response: Awaited<ReturnType<typeof api.ops.notifyEmails.add>>) => {
    if (!response.success) throw new Error(response.error)
    return response.data
  }
  const messageOf = (caught: unknown, action: string) => (caught instanceof ApiError && caught.code && REFUSALS[caught.code]) || describeApiFailure(caught, action, { scope: 'ops' })
  const failed = (action: string) => (caught: unknown) => setError(messageOf(caught, action))
  const add = () => {
    const email = value.trim()
    if (!/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;".]+$/.test(email)) { setFieldError('メールアドレスを正しく入力してください'); return }
    if (rows?.some((row) => row.email.toLowerCase() === email.toLowerCase())) { setFieldError('このアドレスは、もう入っています'); return }
    void once('add', async () => {
      try { return read(await api.ops.notifyEmails.add(email)) } catch (caught) {
        if (!isStepUpRequired(caught)) throw caught
        const token = await gate('ops_notify_email.add', 'メールの宛先を追加する')
        return token ? read(await api.ops.notifyEmails.add(email, token)) : null
      }
    }, () => { setValue(''); notifySaved('確認のメールを送りました') }, failed('宛先を追加する操作'))
  }
  const resend = (row: OpsNotifyEmail) => void once('resend', async () => read(await api.ops.notifyEmails.resend(row.email)),
    () => notifySaved('確認のメールをもう一度送りました'), failed('確認のメールを送る操作'))
  const remove = () => once('remove', async () => (removing ? read(await api.ops.notifyEmails.remove(removing.email)) : null),
    () => { setRemoving(null); notifySaved('宛先から外しました') }, (caught) => setRemoveError(messageOf(caught, '宛先から外す操作')))

  const lock = access === 'readonly' ? OPS_READONLY_LOCK_REASON : undefined
  const off = busy !== null || access === 'unknown'
  const full = (rows?.length ?? 0) >= MAX
  const receiving = rows?.filter((row) => row.state === 'on').length ?? 0

  return (
    <section className={styles.card} aria-labelledby="notify-emails-title">
      <h3 className={styles.title} id="notify-emails-title">運営に届くメールの宛先</h3>
      <p className={styles.note}>お問い合わせが届いた時や、請求で確認が必要な時に、ここの全員へメールが届きます。</p>
      {loadError ? <ListState permissionScope="ops" kind="error" title="宛先を表示できませんでした" error={loadError} onRetry={() => load()} />
        : !rows ? <ListState permissionScope="ops" kind="loading" title="読み込んでいます" />
        : <>
          <ul className={styles.list}>{rows.map((row) => {
            const last = row.state === 'on' && receiving === 1
            return <li key={row.email} className={styles.row}>
              <span className={styles.address}>{row.email}</span>
              {row.state === 'waiting' ? <span className={styles.waiting}>
                <StatusBadge tone="warning">確認待ち</StatusBadge>
                <Button variant="text" lockedReason={lock} disabled={off} onClick={() => resend(row)}>もう一度送る</Button>
              </span> : null}
              <IconButton size="row" aria-label={`${row.email} を外す`} lockedReason={lock ?? (last ? 'ほかに届く宛先が無いので外せません。先に、別の宛先を追加してください。' : undefined)} disabled={off} onClick={() => { setRemoveError(''); setRemoving(row) }}><Trash2 aria-hidden="true" /></IconButton>
            </li>
          })}</ul>
          {full ? <p className={styles.note}>{MAX}件まで追加できます。新しく追加するには、どれかを外してください。</p> : <>
            <form className={styles.add} noValidate onSubmit={(event) => { event.preventDefault(); add() }}>
              <TextField type="email" aria-label="追加するメールアドレス" autoComplete="off" value={value} maxLength={254} disabled={off || access !== 'writer'} invalid={!!fieldError} aria-describedby="notify-emails-help" placeholder="メールアドレス" onChange={(event) => { setValue(event.target.value); setFieldError('') }} />
              <Button type="submit" variant="primary" lockedReason={lock} disabled={off} busy={busy === 'add'} busyLabel="送っています…" widthReserve="idle">追加</Button>
            </form>
            <FieldError>{fieldError}</FieldError>
            <p className={styles.note} id="notify-emails-help">その人に確認のメールが届きます。メールの「受け取る」を押すと、宛先になります。</p>
          </>}
          {error ? <Notice tone="danger">{error}</Notice> : null}
        </>}
      <ConfirmDialog
        open={removing !== null}
        title="このアドレスを宛先から外しますか？"
        description={removing?.state === 'waiting' ? `${removing.email} に送った確認のメールは、使えなくなります。` : `${removing?.email ?? ''} に、運営のメールが届かなくなります。ほかの宛先には、これまでどおり届きます。`}
        confirmLabel="外す"
        destructive
        busy={busy === 'remove'}
        error={removeError}
        onConfirm={() => remove()}
        onCancel={() => { if (!busy) setRemoving(null) }}
      />
      {prompt}
    </section>
  )
}
