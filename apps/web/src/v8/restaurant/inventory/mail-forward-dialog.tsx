'use client'

import { useState, type ReactNode } from 'react'
import Button from '@/components/shared/button'
import CopyTextButton from '@/components/shared/copy-text-button'
import Notice from '@/components/shared/notice'
import SegmentedControl from '@/components/shared/segmented'
import StatusBadge, { type StatusBadgeTone } from '@/components/shared/status-badge'
import { RsDialog } from '@/v8/restaurant/booking-kit/public/parts/index'
import type { MediaVerification } from './media-verification-card'
import styles from './mail-forward-dialog.module.css'

/*
 * 「一休をつなぐ」窓。一休は通知先に登録できるアドレスの種類が決まっているため、
 * 店に届いたメールのうち一休の分だけを、店のメールの自動転送で musubo へ送ってもらう。
 */

export const IKYU_SENDER = 'from_agent_r@ikyu.com'
const GMAIL_FORWARD_URL = 'https://mail.google.com/mail/#settings/fwdandpop'
const GMAIL_SEARCH_URL = `https://mail.google.com/mail/#search/${encodeURIComponent(`from:${IKYU_SENDER}`)}`
const IKYU_ADMIN_URL = 'https://restaurant.ikyu.com/rsOwner/login'

/** 取り込みアドレス。まだ無い時だけ発行できるよう、読み込み中・失敗と分ける。 */
export type IntakeAddressState = { status: 'loading' | 'error' | 'none' } | { status: 'ready'; address: string }

type StepMark = { tone: StatusBadgeTone; label: string }
const DONE: StepMark = { tone: 'success', label: '済み' }

function Step({ no, title, mark, children }: { no: number; title: string; mark?: StepMark; children: ReactNode }) {
  return (
    <li className={styles.step}>
      <span className={styles.number} aria-hidden="true">{no}</span>
      <div className={styles.stepBody}>
        <p className={styles.stepTitle}>{title}{mark ? <StatusBadge tone={mark.tone}>{mark.label}</StatusBadge> : null}</p>
        {children}
      </div>
    </li>
  )
}

function CopyRow({ value, label }: { value: string; label: string }) {
  return (
    <div className={styles.copyRow}>
      <span className={styles.value} title={value}>{value}</span>
      <CopyTextButton variant="secondary" value={value} aria-label={`${label}をコピー`} />
    </div>
  )
}

function Outside({ href, children }: { href: string; children: ReactNode }) {
  return <span><Button href={href} external>{children}</Button></span>
}

export default function MailForwardDialog({ open, intake, verification, connected, lastReceived, issuing, onIssue, onRetry, onStart, onClose }: {
  open: boolean
  intake: IntakeAddressState
  verification?: MediaVerification | null
  connected: boolean
  /** 最後に一休のメールが届いた日時（表示用の文字）。 */
  lastReceived?: string | null
  issuing: boolean
  onIssue: () => void
  onRetry: () => void
  onStart: (verificationId: string) => void
  onClose: () => void
}) {
  const [mail, setMail] = useState<'gmail' | 'other'>('gmail')
  const status = verification?.status
  const confirmUrl = status === 'waiting' || status === 'checking' ? verification?.url : null
  const ready = intake.status === 'ready'
  const addressRow = intake.status === 'ready' ? <CopyRow value={intake.address} label="取り込みアドレス" />
    : intake.status === 'loading' ? <p className={styles.text}>アドレスを読み込んでいます…</p>
      : intake.status === 'error' ? <Notice tone="danger" action={<Button size="compact" onClick={onRetry}>もう一度読み込む</Button>}>アドレスを読み込めませんでした。</Notice>
        : <span><Button variant="primary" onClick={onIssue} busy={issuing} busyLabel="処理中…">取り込みアドレスを発行する</Button></span>
  const check = (no: number) => (
    <Step no={no} title="届くか確かめる">
      <p className={styles.text}>一休の管理画面で［テスト送信］を押します。musubo に届くと「接続済み」に変わります。</p>
      <Outside href={IKYU_ADMIN_URL}>一休の管理画面を開く</Outside>
    </Step>
  )

  return (
    <RsDialog open={open} title="一休をつなぐ" width={600} top={80} onCancel={onClose} actions={<Button onClick={onClose}>閉じる</Button>}>
      <div className={styles.body}>
        {connected ? <>
          <Notice tone="success">一休とつながっています。届いた予約は、予約台帳に自動で入ります。</Notice>
          {lastReceived ? <p className={styles.text}>最後に届いた：{lastReceived}</p> : null}
          <div className={styles.stepBody}><p className={styles.label}>転送先のアドレス</p>{addressRow}</div>
        </> : <>
          <p className={styles.text}>お店に届く一休の予約メールを、musubo へ自動で転送します。設定は最初の1回だけです。</p>
          {mail === 'gmail' ? <div className={styles.phoneOnly}><Notice tone="warn">Gmail の転送はスマホのアプリでは設定できません。パソコンでこの画面を開いてください。</Notice></div> : null}
          <SegmentedControl aria-label="一休の予約メールが届くメール" value={mail} onChange={setMail} options={[{ value: 'gmail', label: 'Gmail' }, { value: 'other', label: 'ほかのメール' }]} />
          {mail === 'gmail' ? (
            <ol className={styles.steps}>
              <Step no={1} title="Gmail に転送先を足す" mark={verification && status !== 'expired' ? DONE : undefined}>
                <p className={styles.text}>{ready ? '一休のメールが届く Gmail を開き、［転送先アドレスを追加］にこのアドレスを貼ります。' : '最初に、musubo で受け取るためのアドレスを用意します。'}</p>
                {addressRow}
                {ready ? <Outside href={GMAIL_FORWARD_URL}>Gmail の転送設定を開く</Outside> : null}
              </Step>
              <Step no={2} title="転送を確認する" mark={status === 'checking' ? { tone: 'info', label: '確認中' } : status === 'expired' ? { tone: 'danger', label: '期限切れ' } : undefined}>
                {confirmUrl ? <>
                  <p className={styles.text}>{status === 'checking' ? '開いた先で［確認］を押したら、3へ進んでください。' : 'Google から確認メールが届きました。お店の Gmail なら、開いた先で［確認］を押します。'}</p>
                  {verification?.requester ? <p className={styles.text}>転送元：<strong>{verification.requester}</strong></p> : null}
                  <span><Button variant={status === 'checking' ? 'secondary' : 'primary'} href={confirmUrl} external onClick={() => { if (verification) onStart(verification.id) }}>{status === 'checking' ? '確認ページをもう一度開く' : '確認ページを開く'}</Button></span>
                </> : <p className={styles.text}>{status === 'expired' ? '確認の期限が切れました。1の画面で［確認メールを再送信］を押すと、新しいボタンが出ます。' : '1が済むと、ここに確認のボタンが出ます。'}</p>}
              </Step>
              <Step no={3} title="一休のメールだけを転送する">
                <p className={styles.text}>開いた画面で、検索欄の右端の「検索オプションを表示」→［フィルタを作成］→［次のアドレスに転送する］の順に押します。1のアドレスを選び、［フィルタを作成］を押します。</p>
                <Outside href={GMAIL_SEARCH_URL}>Gmail で一休のメールを開く</Outside>
              </Step>
              {check(4)}
            </ol>
          ) : (
            <ol className={styles.steps}>
              <Step no={1} title="一休のメールだけを転送する">
                <p className={styles.text}>{ready ? 'お使いのメールの自動転送で、差出人と転送先を次のとおりにします。' : '最初に、musubo で受け取るためのアドレスを用意します。'}</p>
                {ready ? <><p className={styles.label}>差出人</p><CopyRow value={IKYU_SENDER} label="一休の差出人" /><p className={styles.label}>転送先</p></> : null}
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
