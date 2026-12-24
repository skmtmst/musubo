'use client'

import { useEffect, useState, type ReactNode } from 'react'
import Button from '@/components/shared/button'
import CopyTextButton, { copyText } from '@/components/shared/copy-text-button'
import Notice from '@/components/shared/notice'
import SegmentedControl from '@/components/shared/segmented'
import StatusBadge, { type StatusBadgeTone } from '@/components/shared/status-badge'
import { RsDialog } from '@/v8/restaurant/booking-kit/public/parts/index'
import type { MediaVerification } from './media-verification-card'
import styles from './mail-forward-dialog.module.css'

/*
 * 「一休をつなぐ」窓。一休は通知先に登録できるアドレスの種類が決まっているため、
 * 店に届いたメールのうち一休の分だけを、店のメールの自動転送で musubo へ送ってもらう。
 * いま行う手順だけを開き、確認メールや一休のメールが届くと次へ進む。
 */

export const IKYU_SENDER = 'from_agent_r@ikyu.com'
const IKYU_ADMIN_URL = 'https://restaurant.ikyu.com/rsOwner/login'
const POLL_MS = 10_000

/**
 * 差出人が入った状態の、Gmail のフィルタの画面。転送先を足す時もここから入る
 * （転送の設定を直接開くと［転送先アドレスを追加］が出ないことがある）。
 */
export function gmailFilterUrl(account?: string | null): string {
  return `https://mail.google.com/mail/${account ? `?authuser=${encodeURIComponent(account)}` : ''}#create-filter/from=${encodeURIComponent(IKYU_SENDER)}`
}

/** 取り込みアドレス。まだ無い時だけ発行できるよう、読み込み中・失敗と分ける。 */
export type IntakeAddressState = { status: 'loading' | 'error' | 'none' } | { status: 'ready'; address: string }

type StepMark = { tone: StatusBadgeTone; label: string }
const DONE: StepMark = { tone: 'success', label: '済み' }

function Step({ no, title, mark, open = true, children }: { no: number; title: string; mark?: StepMark; open?: boolean; children: ReactNode }) {
  return (
    <li className={styles.step} data-open={open || undefined} aria-current={open ? 'step' : undefined}>
      <span className={styles.number} aria-hidden="true">{no}</span>
      <div className={styles.stepBody}>
        <p className={styles.stepTitle}>{title}{mark ? <StatusBadge tone={mark.tone}>{mark.label}</StatusBadge> : null}</p>
        {open ? children : null}
      </div>
    </li>
  )
}

function Presses({ items }: { items: string[] }) {
  return <ol className={styles.presses}>{items.map((item) => <li key={item}>{item}</li>)}</ol>
}

function CopyRow({ value, label }: { value: string; label: string }) {
  return (
    <div className={styles.copyRow}>
      <span className={styles.value} title={value}>{value}</span>
      <CopyTextButton variant="secondary" value={value} aria-label={`${label}をコピー`} />
    </div>
  )
}

export default function MailForwardDialog({ open, intake, verification, connected, lastReceived, issuing, onIssue, onRetry, onRefresh, onStart, onClose }: {
  open: boolean
  intake: IntakeAddressState
  verification?: MediaVerification | null
  connected: boolean
  /** 最後に一休のメールが届いた日時（表示用の文字）。 */
  lastReceived?: string | null
  issuing: boolean
  onIssue: () => void
  onRetry: () => void
  /** 開いている間、届いたかを読み直す。 */
  onRefresh: () => void
  onStart: (verificationId: string) => void
  onClose: () => void
}) {
  const [mail, setMail] = useState<'gmail' | 'other'>('gmail')
  const [registered, setRegistered] = useState(false)
  useEffect(() => { if (!open) setRegistered(false) }, [open])
  useEffect(() => {
    if (!open || connected) return
    const timer = window.setInterval(() => { if (!document.hidden) onRefresh() }, POLL_MS)
    const onVisible = () => { if (!document.hidden) onRefresh() }
    document.addEventListener('visibilitychange', onVisible)
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible) }
  }, [open, connected, onRefresh])

  const status = verification?.status
  const confirmUrl = verification && status !== 'expired' ? verification.url : null
  const current = registered || status === 'checking' ? 3 : status === 'waiting' ? 2 : 1
  const addressRow = intake.status === 'ready' ? <CopyRow value={intake.address} label="取り込みアドレス" />
    : intake.status === 'loading' ? <p className={styles.text}>アドレスを読み込んでいます…</p>
      : intake.status === 'error' ? <Notice tone="danger" action={<Button size="compact" onClick={onRetry}>もう一度読み込む</Button>}>アドレスを読み込めませんでした。</Notice>
        : <><p className={styles.text}>最初に、musubo で受け取るためのアドレスを用意します。</p><span><Button variant="primary" onClick={onIssue} busy={issuing} busyLabel="処理中…">取り込みアドレスを発行する</Button></span></>
  const confirm = (primary: boolean) => confirmUrl ? <>
    {verification?.requester ? <p className={styles.text}>転送元：<strong>{verification.requester}</strong></p> : null}
    <span><Button variant={primary ? 'primary' : 'secondary'} href={confirmUrl} external onClick={() => { if (verification && !connected) onStart(verification.id) }}>{primary ? '確認ページを開く' : '確認ページをもう一度開く'}</Button></span>
  </> : null
  const check = (no: number, isOpen = true) => (
    <Step no={no} title="届くか確かめる" open={isOpen}>
      <p className={styles.text}>一休の管理画面の［店舗］→［店舗設定］で、［メール＆FAX送信テスト］を押します。届くと、この画面が「つながりました」に変わります。</p>
      <span><Button href={IKYU_ADMIN_URL} external>一休の管理画面を開く</Button></span>
    </Step>
  )

  return (
    <RsDialog open={open} title="一休をつなぐ" width={600} top={80} onCancel={onClose} actions={<Button onClick={onClose}>閉じる</Button>}>
      <div className={styles.body}>
        {connected ? <>
          <Notice tone="success">一休とつながりました。届いた予約は、予約台帳に自動で入ります。</Notice>
          {lastReceived ? <p className={styles.text}>最後に届いた：{lastReceived}</p> : null}
          <div className={styles.stepBody}><p className={styles.label}>転送先のアドレス</p>{addressRow}</div>
          {confirmUrl ? <div className={styles.stepBody}><p className={styles.text}>別の Gmail から、転送の申請が届いています。お店の Gmail の時だけ、開いた先で［確認］を押してください。</p>{confirm(false)}</div> : null}
        </> : <>
          <p className={styles.text}>お店に届く一休の予約メールを、musubo へ自動で転送します。設定は最初の1回だけです。</p>
          {mail === 'gmail' ? <div className={styles.phoneOnly}><Notice tone="warn">Gmail の転送はスマホのアプリでは設定できません。パソコンでこの画面を開いてください。</Notice></div> : null}
          <SegmentedControl aria-label="一休の予約メールが届くメール" value={mail} onChange={setMail} options={[{ value: 'gmail', label: 'Gmail' }, { value: 'other', label: 'ほかのメール' }]} />
          {mail === 'gmail' ? (
            <ol className={styles.steps}>
              <Step no={1} title="Gmail に転送先を足す" open={current === 1} mark={current > 1 ? DONE : undefined}>
                {status === 'expired' ? <Notice tone="warn">確認の期限が切れました。もう一度、転送先を足してください。</Notice> : null}
                {intake.status === 'ready' ? <>
                  <span><Button variant="primary" href={gmailFilterUrl()} external onClick={() => { void copyText(intake.address).catch(() => undefined) }}>コピーして Gmail を開く</Button></span>
                  <Presses items={['［フィルタを作成］を押す', '［転送先アドレスを追加］を押し、次の画面でも同じボタンを押す', 'アドレスを貼り付けて、［次へ］→［続行］→［OK］を押す']} />
                  <p className={styles.text}>済むと、この画面が自動で次へ進みます。</p>
                  {addressRow}
                  <span><Button variant="text" onClick={() => setRegistered(true)}>転送先はもう足してある</Button></span>
                </> : addressRow}
              </Step>
              <Step no={2} title="転送を確認する" open={current === 2 || Boolean(confirmUrl && status === 'checking')} mark={status === 'checking' ? { tone: 'info', label: '確認中' } : current > 2 ? DONE : undefined}>
                <p className={styles.text}>{status === 'checking' ? '開いた先で［確認］を押したら、3へ進んでください。' : 'Google から確認メールが届きました。お店の Gmail なら、開いた先で［確認］を押します。'}</p>
                {confirm(status !== 'checking')}
              </Step>
              <Step no={3} title="一休のメールだけを転送する" open={current === 3}>
                <span><Button variant="primary" href={gmailFilterUrl(verification?.requester)} external>もう一度 Gmail を開く</Button></span>
                <Presses items={['［フィルタを作成］を押す', '［次のアドレスに転送する］に印を付け、musubo のアドレスを選ぶ', '［フィルタを作成］を押す']} />
              </Step>
              {check(4, current === 3)}
            </ol>
          ) : (
            <ol className={styles.steps}>
              <Step no={1} title="一休のメールだけを転送する">
                {intake.status === 'ready' ? <><p className={styles.text}>お使いのメールの自動転送で、差出人と転送先を次のとおりにします。</p><p className={styles.label}>差出人</p><CopyRow value={IKYU_SENDER} label="一休の差出人" /><p className={styles.label}>転送先</p></> : null}
                {addressRow}
              </Step>
              {check(2)}
            </ol>
          )}
        </>}
      </div>
    </RsDialog>
  )
}
