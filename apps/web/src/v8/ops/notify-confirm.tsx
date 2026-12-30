'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import ListState from '@/components/shared/list-state'
import MusuboLogo from '@/components/shared/musubo-logo'
import Notice from '@/components/shared/notice'
import { PageHeading } from '@/components/templates/page-frame'
import { ApiError } from '@/lib/api'
import { authRequest } from '@/lib/auth-email'
import styles from './auth.module.css'

const TITLE = 'メールの宛先の確認'

/**
 * 運営に届くメールの宛先に追加された人が、本人だと確かめる画面（ログインは要らない）。
 * メールの中の `#token=…` を読む。開いただけでは決めず、［受け取る］を押した時に宛先になる。
 */
export default function OpsNotifyConfirmV8() {
  const [token, setToken] = useState('')
  const [email, setEmail] = useState('')
  const [state, setState] = useState<'loading' | 'ready' | 'done' | 'invalid' | 'failed'>('loading')
  const [failure, setFailure] = useState<ApiError | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)

  const check = useCallback(async () => {
    const value = new URLSearchParams(window.location.hash.slice(1)).get('token') ?? ''
    setToken(value)
    if (!value) { setState('invalid'); return }
    setState('loading')
    const response = await authRequest<{ email: string; confirmed: boolean }>('/api/auth/ops-notify-email/check', { token: value })
    if (!alive.current) return
    if (response.ok && response.data) { setEmail(response.data.email); setState(response.data.confirmed ? 'done' : 'ready'); return }
    const retryable = response.status === 0 || response.status === 429 || response.status >= 500
    setFailure(retryable ? new ApiError(response.status, response.error) : null)
    setState(retryable ? 'failed' : 'invalid')
  }, [])
  useEffect(() => { alive.current = true; void check(); return () => { alive.current = false } }, [check])

  const accept = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    const response = await authRequest('/api/auth/ops-notify-email/accept', { token })
    if (!alive.current) return
    setBusy(false)
    if (response.ok) setState('done')
    else setError(response.error || '確認できませんでした。時間をおいて、もう一度お試しください。')
  }

  return (
    <main className={styles.page}>
      <div className={styles.brand}><MusuboLogo size="ops" /><span className={styles.brandSub}>運営コンソール</span></div>
      <Card variant="form" className={styles.card} aria-labelledby="notify-confirm-title">
        {state === 'done' ? <>
          <PageHeading inset="none" title="宛先になりました" titleId="notify-confirm-title" titleAs="h1" subtitleSize="body" subtitle={`これから、${email} に、運営のメールが届きます。この画面は閉じて大丈夫です。`} />
        </> : <>
          <PageHeading inset="none" title={TITLE} titleId="notify-confirm-title" titleAs="h1" subtitleSize="body"
            subtitle={state === 'ready' ? 'musubo の運営に届くお問い合わせなどのメールを、このアドレスで受け取ります。' : undefined} />
          {state === 'loading' ? <ListState permissionScope="ops" kind="loading" title="確認しています" />
            : state === 'failed' ? <ListState permissionScope="ops" kind="error" title="読み込めませんでした" error={failure ?? undefined} onRetry={() => check()} />
            : state === 'invalid' ? <ListState permissionScope="ops" kind="error" title="このメールは、もう使えません" description="届いてから7日たったか、宛先から外されています。追加した人に、もう一度送ってもらってください。" action={null} />
            : <div className={styles.form}>
              {error ? <Notice tone="danger">{error}</Notice> : null}
              <p className={styles.lead}><strong>{email}</strong></p>
              <Button variant="primary" className={styles.wide} busy={busy} busyLabel="確認しています…" onClick={() => void accept()}>受け取る</Button>
            </div>}
        </>}
      </Card>
      {state === 'ready' ? <p className={styles.foot}>心当たりが無い時は、何もせずにこの画面を閉じてください。メールは届きません。</p> : null}
    </main>
  )
}
