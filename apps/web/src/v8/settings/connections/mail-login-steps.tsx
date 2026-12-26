'use client'

import { useState, type ReactNode } from 'react'
import PasswordField from '@/components/auth/password-field'
import Button from '@/components/shared/button'
import { describeApiFailure, isApiErrorInstance } from '@/components/shared/api-error-message'
import { Field } from '@/components/shared/form-controls'
import Notice from '@/components/shared/notice'
import RadioCard, { RadioCardGroup } from '@/components/shared/radio-card'
import { TextField } from '@/components/shared/text-field'
import { Steps } from '@/components/templates'
import type { AccountEmailLoginInput, AccountEmailProvider } from '@/lib/api'
import { mailboxInputError } from '../sns/email-connection-model'
import styles from './connect-dialog.module.css'

type MailProvider = AccountEmailProvider
/** よく使われる2つを先に置く。 */
const MAIL_PROVIDERS: { value: MailProvider; label: string }[] = [
  { value: 'gmail', label: 'Gmail' }, { value: 'domain', label: 'お店のドメイン' }, { value: 'yahoo', label: 'Yahoo!' }, { value: 'outlook', label: 'Outlook' },
]

const PREPARE: Partial<Record<MailProvider, { label: string; open: string; url: string; presses: string[]; password: string }>> = {
  gmail: {
    label: 'アプリパスワードを作る', open: 'アプリパスワードの画面を開く', url: 'https://myaccount.google.com/apppasswords', password: 'アプリパスワード（16文字）',
    presses: ['お店の Gmail でログインする', 'アプリ名に「musubo」と入れて［作成］を押す', '出てきた16文字をコピーする'],
  },
  yahoo: {
    label: 'メールソフトからの利用を許可する', open: 'Yahoo! JAPAN の設定を開く', url: 'https://accounts.yahoo.co.jp', password: 'Yahoo! JAPAN のパスワード',
    presses: ['パスワードを新しくする（2026年10月から必要）', '［ログインとセキュリティ］→［Yahoo!メールのアクセス範囲］を開く', '「IMAP/POP/SMTPアクセス」を［許可する］にする'],
  },
}

/** つなぎ直す時は、前のアドレスから選んでおく。 */
function guessProvider(address: string): MailProvider {
  const domain = address.split('@')[1]?.toLowerCase() ?? ''
  if (!domain || domain === 'gmail.com') return 'gmail'
  if (domain === 'yahoo.co.jp' || domain === 'ymail.ne.jp') return 'yahoo'
  return /^(outlook|hotmail|live)\./.test(domain) ? 'outlook' : 'domain'
}

function failureCopy(error: unknown, provider: MailProvider): string {
  const code = isApiErrorInstance(error) ? error.code : undefined
  if (code === 'LOGIN_REFUSED') {
    return provider === 'gmail' ? 'Gmail に入れませんでした。いつものパスワードではなく、上で作ったアプリパスワードを入れてください。'
      : provider === 'yahoo' ? 'Yahoo!メールに入れませんでした。パスワードと、上の［許可する］の設定を確かめてください。'
        : 'お店のメールに入れませんでした。メールアドレスとパスワードを確かめてください。'
  }
  if (code === 'GOOGLE_HOSTED') return 'このアドレスは Google のメールで動いています。上で「Gmail」を選んでください。'
  if (code === 'MICROSOFT_HOSTED') return 'このアドレスは Microsoft のメールで動いています。上で「Outlook」を選んでください。'
  if (code === 'SERVER_UNKNOWN') return 'メールのサーバーが見つかりませんでした。レンタルサーバーの契約のメールか管理画面で「メールソフトの設定」を見て、サーバー名を写してください。'
  if (code === 'SEND_REFUSED') return 'メールは読めましたが、送る方の設定で断られました。送信サーバーの名前を確かめてください。'
  return describeApiFailure(error, 'メールの接続')
}

/** お使いのメールを選び、アドレスとパスワードを入れてつなぐ手順。 */
export default function MailLoginSteps({ notice, known, fixedAddress, address: typedAddress, onAddress, busy, lockedReason, onLogin, onForward }: {
  /** つなぎ直す理由。 */
  notice: ReactNode
  /** 前につないだ時の種類。 */
  known: MailProvider | null
  /** つないでいる店のアドレス。別のメールが混ざらないように、つなぎ直す時は変えられない。 */
  fixedAddress: string | null
  address: string
  onAddress: (address: string) => void
  busy: boolean
  lockedReason?: string
  onLogin: (input: AccountEmailLoginInput) => Promise<unknown>
  /** 読むだけの転送へ進む。つないでいる店では使えない。 */
  onForward?: () => void
}) {
  const address = fixedAddress ?? typedAddress
  const [provider, setProvider] = useState<MailProvider>(() => known ?? guessProvider(address))
  const [password, setPassword] = useState('')
  const [servers, setServers] = useState<{ imapHost: string; smtpHost: string } | null>(null)
  const [missing, setMissing] = useState<{ address?: string; password?: string; server?: string }>({})
  const [failure, setFailure] = useState('')
  const prepare = PREPARE[provider]

  const submit = async () => {
    const wrong = { address: mailboxInputError(address) || undefined, password: password ? undefined : 'パスワードを入力してください。', server: servers && (!servers.imapHost.trim() || !servers.smtpHost.trim()) ? 'サーバー名を2つとも入力してください。' : undefined }
    setMissing(wrong)
    if (wrong.address || wrong.password || wrong.server) return
    setFailure('')
    const error = await onLogin({ provider, address: address.trim(), password, ...(servers ? { imapHost: servers.imapHost.trim(), smtpHost: servers.smtpHost.trim() } : {}) })
    if (!error) { setPassword(''); return }
    if (isApiErrorInstance(error) && ['SERVER_UNKNOWN', 'SEND_REFUSED'].includes(error.code ?? '')) setServers((current) => current ?? { imapHost: '', smtpHost: '' })
    setFailure(failureCopy(error, provider))
  }

  const choose = (
    <div className={styles.group}>
      <RadioCardGroup legend="お使いのメール" columns={2}>
        {MAIL_PROVIDERS.map((item) => <RadioCard key={item.value} name="connect-mail-provider" value={item.value} checked={provider === item.value} onChange={() => { setProvider(item.value); setServers(null); setFailure(''); setMissing({}) }} title={item.label} variant="compact" />)}
      </RadioCardGroup>
      {provider === 'domain' ? <p className={styles.text}>info@お店の名前.com のような、レンタルサーバーで作ったメールです。</p> : null}
      {provider === 'outlook' ? <p className={styles.text}>Outlook はパスワードではつなげません。転送で受け取り、返信は Outlook から行います。</p> : null}
    </div>
  )
  const lead = notice ?? <p className={styles.text}>お店に届くメールを受信箱で読めるようにします。設定は最初の1回だけです。</p>
  if (provider === 'outlook') return <>{lead}<Steps label="お使いのメール" layout="guidance" steps={[{ key: 'choose', label: 'お使いのメールを選ぶ', state: 'todo' }]} contents={{ choose: <>{choose}{onForward ? <span><Button variant="primary" lockedReason={lockedReason} onClick={onForward}>転送でつなぐ</Button></span> : null}</> }} /></>

  const login = (
    <div className={styles.group}>
      {failure ? <Notice tone="danger" role="alert" actionLayout="stack-on-narrow" action={onForward ? <Button size="compact" onClick={onForward}>転送で受け取る（読むだけ）</Button> : undefined}>{failure}</Notice> : null}
      {fixedAddress ? <p className={styles.text}>お店のメールアドレス：{fixedAddress}</p> : (
      <Field label="お店のメールアドレス" htmlFor="connect-mail-address" required error={missing.address}>
        <TextField id="connect-mail-address" type="email" inputMode="email" autoComplete="off" maxLength={254} placeholder={provider === 'gmail' ? 'shop@gmail.com' : provider === 'yahoo' ? 'shop@yahoo.co.jp' : 'info@example.com'} value={address} onChange={(event) => { onAddress(event.target.value); setMissing({}) }} />
      </Field>
      )}
      <Field label={prepare?.password ?? 'このメールアドレスのパスワード'} htmlFor="connect-mail-password" required error={missing.password} note="暗号にして保存し、画面には出しません。">
        <PasswordField id="connect-mail-password" autoComplete="new-password" value={password} invalid={Boolean(missing.password)} onChange={(value) => { setPassword(value); setMissing({}) }} />
      </Field>
      {servers ? (
        <>
          <Field label="受信（IMAP）サーバー" htmlFor="connect-mail-imap" required error={missing.server}>
            <TextField id="connect-mail-imap" autoComplete="off" placeholder="sv0000.example.jp" value={servers.imapHost} onChange={(event) => setServers({ ...servers, imapHost: event.target.value })} />
          </Field>
          <Field label="送信（SMTP）サーバー" htmlFor="connect-mail-smtp" required>
            <TextField id="connect-mail-smtp" autoComplete="off" placeholder="sv0000.example.jp" value={servers.smtpHost} onChange={(event) => setServers({ ...servers, smtpHost: event.target.value })} />
          </Field>
        </>
      ) : null}
      <span><Button variant="primary" busy={busy} busyLabel="確かめています…" lockedReason={lockedReason} onClick={() => void submit()}>つなぐ</Button></span>
    </div>
  )
  return (
    <>
    {lead}
    <Steps
      label="メールをつなぐ手順"
      layout="guidance"
      steps={[
        { key: 'choose', label: 'お使いのメールを選ぶ', state: 'todo' },
        ...(prepare ? [{ key: 'prepare', label: prepare.label, state: 'todo' as const }] : []),
        { key: 'login', label: 'アドレスとパスワードを入れる', state: 'todo' },
      ]}
      contents={{
        choose,
        ...(prepare ? { prepare: (
          <>
            <span><Button href={prepare.url} external>{prepare.open}</Button></span>
            <ol className={styles.presses}>{prepare.presses.map((press) => <li key={press}>{press}</li>)}</ol>
            {provider === 'gmail' ? <p className={styles.text}>作れない時は、Google の2段階認証を先にオンにします。</p> : null}
          </>
        ) } : {}),
        login,
      }}
    />
    </>
  )
}
