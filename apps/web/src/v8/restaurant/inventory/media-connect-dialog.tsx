'use client'

import { useEffect, useState, type ReactNode } from 'react'
import Button from '@/components/shared/button'
import CopyTextButton, { copyText } from '@/components/shared/copy-text-button'
import Notice from '@/components/shared/notice'
import StatusBadge from '@/components/shared/status-badge'
import { Steps } from '@/components/templates'
import { RsDialog } from '@/v8/restaurant/booking-kit/public/parts/index'
import type { IntakeAddressState } from './mail-forward-dialog'
import { MEDIA_CONNECT_GUIDES, type MediaConnectCode, type MediaConnectGuide } from './media-connect-guides'
import type { MediaVerification } from './media-verification-card'
import styles from './mail-forward-dialog.module.css'

/*
 * 「食べログをつなぐ」などの窓。予約サイトの通知先に musubo のアドレスを足してもらい、
 * 確認のメールと1通目の予約メールが届くと、自動で次の手順へ進む。いま行う手順だけを開く。
 */

const POLL_MS = 10_000
const done = <StatusBadge tone="success">済み</StatusBadge>

/** 確認ページを開いた後に期限が切れると、確認中のままリンクと番号だけが消える。通知先を足す所からやり直す。 */
const lapsed = (verification: MediaVerification): boolean =>
  verification.status === 'expired' || (verification.status === 'checking' && verification.method !== 'auto_link' && !verification.url && !verification.pin)

/** いま行う手順。1=通知先に足す、2=確認する、3=届くのを待つ。 */
function currentStep(verification: MediaVerification | null | undefined): 1 | 2 | 3 {
  if (!verification || lapsed(verification)) return 1
  if (verification.status === 'checking') return 3
  return 2
}

function AddressRow({ intake, issuing, onIssue, onRetry }: { intake: IntakeAddressState; issuing: boolean; onIssue: () => void; onRetry: () => void }) {
  if (intake.status === 'ready') {
    return (
      <div className={styles.copyRow}>
        <span className={styles.value} title={intake.address}>{intake.address}</span>
        <CopyTextButton variant="secondary" value={intake.address} aria-label="取り込みアドレスをコピー" />
      </div>
    )
  }
  if (intake.status === 'loading') return <p className={styles.text}>アドレスを読み込んでいます…</p>
  if (intake.status === 'error') return <Notice tone="danger" action={<Button size="compact" onClick={onRetry}>もう一度読み込む</Button>}>アドレスを読み込めませんでした。</Notice>
  return (
    <>
      <p className={styles.text}>最初に、musubo で受け取るためのアドレスを用意します。</p>
      <span><Button variant="primary" onClick={onIssue} busy={issuing} busyLabel="処理中…">取り込みアドレスを発行する</Button></span>
    </>
  )
}

function ConfirmStep({ guide, verification, onStart }: { guide: MediaConnectGuide; verification: MediaVerification; onStart: (id: string) => void }) {
  if (verification.pin) {
    return (
      <>
        <p className={styles.text}>{guide.name}から暗証番号が届きました。{guide.name}の［通知先の設定］に入れて、［認証］を押します。</p>
        <div className={styles.copyRow}>
          <span className={styles.pin}>{verification.pin}</span>
          <CopyTextButton variant="primary" aria-label="暗証番号をコピー" getValue={async () => { onStart(verification.id); return verification.pin ?? '' }} />
        </div>
        <span><Button href={guide.adminUrl} external>{guide.name}の管理画面を開く</Button></span>
      </>
    )
  }
  if (guide.confirm === 'automatic' && verification.status !== 'auto_failed') {
    return <p className={styles.text}>{guide.name}から確認のメールが届きました。musubo が自動で確認しています。そのままお待ちください。</p>
  }
  return (
    <>
      <p className={styles.text}>{guide.name}から確認のメールが届きました。{guide.confirm === 'login_link' ? `${guide.name}にログインした状態で、` : ''}下のボタンから確認を済ませます。{guide.limit ? `${guide.limit}以内に行ってください。` : ''}</p>
      {verification.url ? <span><Button variant="primary" href={verification.url} external onClick={() => onStart(verification.id)}>確認ページを開く</Button></span> : null}
    </>
  )
}

export default function MediaConnectDialog({ open, code, intake, verification, connected, lastReceived, adminUrl, issuing, onIssue, onRetry, onRefresh, onStart, onClose, connectedActions }: {
  open: boolean
  code: MediaConnectCode
  intake: IntakeAddressState
  verification?: MediaVerification | null
  connected: boolean
  lastReceived?: string | null
  /** お店が登録した管理画面の URL。無ければサイトの入口を開く。 */
  adminUrl?: string | null
  issuing: boolean
  onIssue: () => void
  onRetry: () => void
  onRefresh: () => void
  onStart: (verificationId: string) => void
  onClose: () => void
  /** つながった後に進む先。 */
  connectedActions?: ReactNode
}) {
  const guide = { ...MEDIA_CONNECT_GUIDES[code], ...(adminUrl ? { adminUrl } : {}) }
  const [opened, setOpened] = useState(false)
  useEffect(() => { if (!open) setOpened(false) }, [open])
  useEffect(() => {
    if (!open || connected) return
    const refresh = () => { if (!document.hidden) onRefresh() }
    const timer = window.setInterval(refresh, POLL_MS)
    document.addEventListener('visibilitychange', refresh)
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', refresh) }
  }, [open, connected, onRefresh])

  const step = currentStep(verification)
  const address = <AddressRow intake={intake} issuing={issuing} onIssue={onIssue} onRetry={onRetry} />
  const add = (
    <>
      {verification && lapsed(verification) ? <Notice tone="warn">確認の期限が切れました。もう一度、通知先に足してください。</Notice> : null}
      {intake.status === 'ready' ? (
        <>
          <span><Button variant="primary" href={guide.adminUrl} external onClick={() => { setOpened(true); void copyText(intake.address).catch(() => undefined) }}>コピーして管理画面を開く</Button></span>
          <ol className={styles.presses}>{guide.add.map((item) => <li key={item}>{item}</li>)}</ol>
          {address}
          <p className={styles.text}>今ある通知先は消さずに、足してください。{code === 'retty' ? '3つとも埋まっている時は、使っていない1つを書き換えます。' : ''}</p>
          {opened ? <p className={styles.text} role="status">登録すると、この画面が自動で次へ進みます。</p> : null}
        </>
      ) : address}
    </>
  )
  const wait = <p className={styles.text}>次の予約メールが届くと、この画面が「つながりました」に変わります。画面は閉じてもかまいません。</p>

  return (
    <RsDialog open={open} title={connected ? guide.name : `${guide.name}をつなぐ`} width={600} top={80} onCancel={onClose} actions={<>{connected ? connectedActions : null}<Button onClick={onClose}>閉じる</Button></>}>
      <div className={styles.body}>
        {connected ? (
          <>
            <Notice tone="success">{guide.name}とつながりました。届いた予約は、予約台帳に自動で入ります。</Notice>
            {lastReceived ? <p className={styles.text}>最後に届いた：{lastReceived}</p> : <p className={styles.text}>まだ予約メールは届いていません。</p>}
            <div className={styles.group}><p className={styles.label}>取り込みアドレス</p>{address}</div>
          </>
        ) : (
          <>
            <p className={styles.text}>{guide.name}から届く予約のお知らせメールを、musubo でも受け取れるようにします。設定は最初の1回だけです。</p>
            <Steps
              label={`${guide.name}をつなぐ手順`}
              layout="guidance"
              steps={[
                { key: 'add', label: `${guide.name}の通知先に足す`, state: 'todo' },
                { key: 'confirm', label: guide.confirm === 'pin' ? '暗証番号を入れる' : guide.confirm === 'automatic' ? '確認（自動）' : '確認ページを開く', state: 'todo' },
                { key: 'check', label: '予約メールが届くのを待つ', state: 'todo' },
              ]}
              contents={{
                ...(step === 1 ? { add } : {}),
                ...(verification && (step === 2 || (step === 3 && (verification.pin || verification.url))) ? { confirm: <ConfirmStep guide={guide} verification={verification} onStart={onStart} /> } : {}),
                ...(step === 3 ? { check: wait } : {}),
              }}
              marks={{
                ...(step > 1 ? { add: done } : {}),
                ...(step === 3 ? { confirm: <StatusBadge tone="info">確認中</StatusBadge> } : {}),
              }}
            />
          </>
        )}
      </div>
    </RsDialog>
  )
}
