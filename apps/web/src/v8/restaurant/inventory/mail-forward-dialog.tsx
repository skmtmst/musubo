'use client'

import { useEffect, useState } from 'react'
import Button from '@/components/shared/button'
import CopyTextButton, { copyText } from '@/components/shared/copy-text-button'
import { Field } from '@/components/shared/form-controls'
import Notice from '@/components/shared/notice'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import SegmentedControl from '@/components/shared/segmented'
import StatusBadge from '@/components/shared/status-badge'
import { TextField } from '@/components/shared/text-field'
import { Steps } from '@/components/templates'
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

type MailService = 'gmail' | 'outlook' | 'yahoo' | 'other'
const SERVICES: { value: MailService; label: string }[] = [
  { value: 'gmail', label: 'Gmail' }, { value: 'outlook', label: 'Outlook' }, { value: 'yahoo', label: 'Yahoo!' }, { value: 'other', label: 'ほか' },
]

/** 取り込みアドレス。まだ無い時だけ発行できるよう、読み込み中・失敗と分ける。 */
export type IntakeAddressState = { status: 'loading' | 'error' | 'none' } | { status: 'ready'; address: string }

const done = <StatusBadge tone="success">済み</StatusBadge>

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

/** この番号の予約だけを取り込む。最初の予約で自動で入り、違う店の番号だった時はここで直す。 */
function StoreCode({ code, onSave, onEditingChange }: { code: string | null; onSave: (code: string) => Promise<unknown>; onEditingChange?: (editing: boolean) => void }) {
  const saveErrors = useSaveFormErrors()
  const [draft, setDraft] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<'saved' | 'failed' | null>(null)
  const value = draft ?? code ?? ''
  const valid = /^\d{1,12}$/.test(value)
  const editing = draft !== null && draft !== (code ?? '')
  /* 入れかけの番号を、画面側の離脱の確認へ伝える。 */
  useEffect(() => {
    onEditingChange?.(editing)
    return () => onEditingChange?.(false)
  }, [editing, onEditingChange])
  const save = () => {
    setBusy(true)
    setResult(null)
    void onSave(value).then(() => { setDraft(null); setResult('saved') }).catch((error) => { saveErrors.capture(error); setResult('failed') }).finally(() => setBusy(false))
  }
  return (
    <SaveErrorScope errors={saveErrors}><div className={styles.group}>
      <Field label="一休の店舗番号" htmlFor="ikyu-store-code" optional={false}>
        <div className={styles.copyRow}>
          <SaveErrorField names={["storeCode"]}><TextField id="ikyu-store-code" className={styles.code} inputMode="numeric" maxLength={12} value={value} invalid={value !== '' && !valid} aria-describedby="ikyu-store-code-help" onChange={(event) => { setDraft(event.target.value.normalize('NFKC').trim()); setResult(null) }} /></SaveErrorField>
          <Button onClick={save} disabled={!valid || value === code} busy={busy} busyLabel="処理中…">保存</Button>
        </div>
      </Field>
      <p id="ikyu-store-code-help" className={styles.text}>{code ? 'この番号の予約だけを取り込みます。違う店の番号の時は直してください。' : '最初の予約が届くと、自動で入ります。'}番号は、一休の予約メールの件名の「店舗ID」です。</p>
      {result === 'saved' ? <Notice tone="success">店舗番号を保存しました。</Notice> : result === 'failed' ? <Notice tone="danger">店舗番号を保存できませんでした。もう一度押してください。</Notice> : null}
    </div></SaveErrorScope>
  )
}

export default function MailForwardDialog({ open, intake, verification, connected, lastReceived, storeCode, onSaveStoreCode, onEditingChange, issuing, onIssue, onRetry, onRefresh, onStart, onClose }: {
  open: boolean
  intake: IntakeAddressState
  verification?: MediaVerification | null
  connected: boolean
  /** 最後に一休のメールが届いた日時（表示用の文字）。 */
  lastReceived?: string | null
  storeCode?: string | null
  onSaveStoreCode: (code: string) => Promise<unknown>
  /** 店舗番号を入れかけの間は true。 */
  onEditingChange?: (editing: boolean) => void
  issuing: boolean
  onIssue: () => void
  onRetry: () => void
  /** 開いている間、届いたかを読み直す。 */
  onRefresh: () => void
  onStart: (verificationId: string) => void
  onClose: () => void
}) {
  const [mail, setMail] = useState<MailService>('gmail')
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
  /* 確認ページを開いたまま期限が過ぎると、確認中のままリンクだけが消える。転送先を足す所からやり直す。 */
  const lapsed = status === 'expired' || (status === 'checking' && !confirmUrl)
  const current = registered || (status === 'checking' && !lapsed) ? 3 : status === 'waiting' ? 2 : 1
  const addressRow = intake.status === 'ready' ? <CopyRow value={intake.address} label="取り込みアドレス" />
    : intake.status === 'loading' ? <p className={styles.text}>アドレスを読み込んでいます…</p>
      : intake.status === 'error' ? <Notice tone="danger" action={<Button size="compact" onClick={onRetry}>もう一度読み込む</Button>}>アドレスを読み込めませんでした。</Notice>
        : <><p className={styles.text}>最初に、musubo で受け取るためのアドレスを用意します。</p><span><Button variant="primary" onClick={onIssue} busy={issuing} busyLabel="処理中…">取り込みアドレスを発行する</Button></span></>
  const confirmForwarding = (primary: boolean) => confirmUrl ? <>
    {verification?.requester ? <p className={styles.text}>転送元：<strong>{verification.requester}</strong></p> : null}
    <span><Button variant={primary ? 'primary' : 'secondary'} href={confirmUrl} external onClick={() => { if (verification) onStart(verification.id) }}>{verification?.startedAt || status === 'checking' ? '確認ページをもう一度開く' : '確認ページを開く'}</Button></span>
  </> : null
  const forwardAction = <>
    <span><Button variant="primary" href={gmailFilterUrl(verification?.requester)} external>もう一度 Gmail を開く</Button></span>
    <Presses items={['［フィルタを作成］を押す', '［次のアドレスに転送する］に印を付け、musubo のアドレスを選ぶ', '［フィルタを作成］を押す']} />
  </>
  const check = <>
    <p className={styles.text}>一休の管理画面の［店舗］→［店舗設定］で、［メール＆FAX送信テスト］を押します。届くと、この画面が「つながりました」に変わります。</p>
    <span><Button href={IKYU_ADMIN_URL} external>一休の管理画面を開く</Button></span>
  </>
  const addAddress = <>
    {lapsed ? <Notice tone="warn">確認の期限が切れました。もう一度、転送先を足してください。</Notice> : null}
    {intake.status === 'ready' ? <>
      <span><Button variant="primary" href={gmailFilterUrl()} external onClick={() => { void copyText(intake.address).catch(() => undefined) }}>コピーして Gmail を開く</Button></span>
      <Presses items={['［フィルタを作成］を押す', '［転送先アドレスを追加］を押し、次の画面でも同じボタンを押す', 'アドレスを貼り付けて、［次へ］→［続行］→［OK］を押す']} />
      <p className={styles.text}>済むと、この画面が自動で次へ進みます。</p>
      {addressRow}
      <span><Button variant="text" onClick={() => setRegistered(true)}>転送先はもう足してある</Button></span>
    </> : addressRow}
  </>
  const confirmStep = <>
    <p className={styles.text}>{status === 'checking' ? '開いた先で［確認］を押したら、3へ進んでください。' : 'Google から確認メールが届きました。お店の Gmail なら、開いた先で［確認］を押します。'}</p>
    {confirmForwarding(status !== 'checking')}
  </>
  const addressPair = intake.status === 'ready' ? <>
    <p className={styles.label}>差出人</p><CopyRow value={IKYU_SENDER} label="一休の差出人" />
    <p className={styles.label}>転送先</p>{addressRow}
  </> : addressRow
  const otherForward = mail === 'outlook' ? <>
    <Presses items={['ブラウザの Outlook で、歯車 →［メール］→［ルール］→［新しいルールを追加］を押す', '条件は［差出人］を選び、下の差出人を入れる', 'アクションは［リダイレクト先］を選び、下の転送先を入れて［保存］を押す']} />
    {addressPair}
    <p className={styles.text}>［転送先］ではなく［リダイレクト先］を選びます。会社のメールでは、管理者が外への転送を止めていることがあります。</p>
  </> : <>
    <p className={styles.text}>お使いのメールの管理画面で、次の差出人のメールだけを転送します。差出人を変えずに送る転送を選んでください。</p>
    {addressPair}
  </>
  const toGmail = <span><Button variant="primary" onClick={() => setMail('gmail')}>Gmail の手順へ進む</Button></span>
  const addGmail = <>
    <Presses items={['一休の管理画面で［店舗］→［店舗設定］→［内容を編集する］を押す', '「システム利用メールアドレスCC」の最後に ; と Gmail のアドレスを足して保存する']} />
    <p className={styles.text}>今あるアドレスは消さずに残します。登録できない時は、一休に「メール公式ドメイン」へ gmail.com を足すよう頼んでください。</p>
    <span><Button href={IKYU_ADMIN_URL} external>一休の管理画面を開く</Button></span>
  </>

  return (
    <RsDialog open={open} title="一休をつなぐ" width={600} top={80} onCancel={onClose} actions={<Button onClick={onClose}>閉じる</Button>}>
      <div className={styles.body}>
        {connected ? <>
          <Notice tone="success">一休とつながりました。届いた予約は、予約台帳に自動で入ります。</Notice>
          {lastReceived ? <p className={styles.text}>最後に届いた：{lastReceived}</p> : null}
          <StoreCode code={storeCode ?? null} onSave={onSaveStoreCode} onEditingChange={onEditingChange} />
          <div className={styles.group}><p className={styles.label}>転送先のアドレス</p>{addressRow}</div>
          {confirmUrl ? <div className={styles.group}><p className={styles.text}>別の Gmail から、転送の申請が届いています。お店の Gmail の時だけ、開いた先で［確認］を押してください。</p>{confirmForwarding(false)}</div> : null}
        </> : <>
          <p className={styles.text}>お店に届く一休の予約メールを、musubo へ自動で転送します。設定は最初の1回だけです。</p>
          {mail === 'gmail' ? <div className={styles.phoneOnly}><Notice tone="warn">Gmail の転送はスマホのアプリでは設定できません。パソコンでこの画面を開いてください。</Notice></div> : null}
          <SegmentedControl aria-label="一休の予約メールが届くメール" value={mail} onChange={setMail} options={SERVICES} />
          {mail === 'gmail' ? (
            <Steps
              label="Gmail でつなぐ手順"
              layout="guidance"
              steps={[{ key: 'add', label: 'Gmail に転送先を足す', state: 'todo' }, { key: 'confirm', label: '転送を確認する', state: 'todo' }, { key: 'forward', label: '一休のメールだけを転送する', state: 'todo' }, { key: 'check', label: '届くか確かめる', state: 'todo' }]}
              contents={{
                ...(current === 1 ? { add: addAddress } : {}),
                ...(current === 2 || (confirmUrl && status === 'checking') ? { confirm: confirmStep } : {}),
                ...(current === 3 ? { forward: forwardAction, check } : {}),
              }}
              marks={{
                ...(current > 1 ? { add: done } : {}),
                ...(status === 'checking' && !lapsed ? { confirm: <StatusBadge tone="info">確認中</StatusBadge> } : current > 2 ? { confirm: done } : {}),
              }}
            />
          ) : mail === 'yahoo' ? <>
            <Notice tone="warn">Yahoo!メールは、一休のメールだけを転送できません。全部のメールが転送され、Yahoo!メールに残らなくなります。Gmail でも受け取るようにしてつなぎます。</Notice>
            <Steps
              label="Yahoo!メールの店がつなぐ手順"
              layout="guidance"
              steps={[{ key: 'add', label: '一休の予約メールを Gmail にも届ける', state: 'todo' }, { key: 'gmail', label: 'Gmail でつなぐ', state: 'todo' }]}
              contents={{ add: addGmail, gmail: toGmail }}
            />
          </> : <>
            <Steps
              label="ほかのメールでつなぐ手順"
              layout="guidance"
              steps={[{ key: 'forward', label: '一休のメールだけを転送する', state: 'todo' }, { key: 'check', label: '届くか確かめる', state: 'todo' }]}
              contents={{ forward: otherForward, check }}
            />
            <p className={styles.text}>つながらない時は、［Yahoo!］の手順で、Gmail でも受け取るようにしてください。</p>
          </>}
        </>}
      </div>
    </RsDialog>
  )
}
