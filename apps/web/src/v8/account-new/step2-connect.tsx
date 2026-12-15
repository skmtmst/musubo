import type { ReactNode } from 'react'
import { Check, Copy } from 'lucide-react'
import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import HelpTip from '@/components/shared/help-tip'
import CheckCard from '@/components/shared/check-card'
import CopyTextButton from '@/components/shared/copy-text-button'
import { Field } from '@/components/shared/form-controls'
import Notice from '@/components/shared/notice'
import { ProgressBar, StepMark } from '@/components/shared/progress'
import { SaveErrorField } from '@/components/shared/save-form-errors'
import StatusBadge from '@/components/shared/status-badge'
import { TextField } from '@/components/shared/text-field'
import TruncatedText from '@/components/shared/truncated-text'
import { CreateStepColumns } from '@/components/templates/create-step-columns'
import { LOGIN_ACKS, WEBHOOK_ACKS, allAcked, channelLengthWarning, developerChannelUrl, developerProviderUrl, loginChannelErrors, messagingApiErrors, musuboWebhookUrl, providerIdErrors } from './logic'
import styles from './register.module.css'

export type Step2Field = 'channelId' | 'channelSecret' | 'providerId' | 'loginChannelId' | 'loginChannelSecret'
type InputValues = Record<Step2Field, string>
type Acknowledgements = Record<string, boolean>

const cards = [
  { title: 'Messaging APIのチャネルIDとチャネルシークレット', short: 'Messaging API', node: 'u2cma' },
  { title: 'プロバイダーID', short: 'プロバイダーID', node: 'cJScy' },
  { title: 'Webhookの設定', short: 'Webhookの設定', node: 'mS2r8' },
  { title: 'LINEログインのチャネルIDとチャネルシークレット', short: 'LINEログイン', node: 'NZxjR' },
] as const

/** ［次のステップ］を押せないときの理由（項目ごと）。 */
const NEXT_REASON = [
  'チャネルIDとチャネルシークレットを入れると次へ進めます',
  'プロバイダーIDを入れると次へ進めます',
  'チェックを入れると次へ進めます',
] as const

export function connectionCardsDone(values: InputValues, acks: Acknowledgements) {
  return [
    Object.keys(messagingApiErrors(values)).length === 0,
    Object.keys(providerIdErrors(values)).length === 0,
    Boolean(musuboWebhookUrl(values.channelId)) && allAcked(WEBHOOK_ACKS, acks),
    Object.keys(loginChannelErrors(values)).length === 0 && allAcked(LOGIN_ACKS, acks),
  ]
}

function ConnectionHelp() {
  return <Card className={styles.aside} surface="standard" layout="vertical" contentPadding="var(--tpl-htn-aside-pad)" gap="var(--tpl-htn-aside-gap)">
    {/* Pen A07 H64CY：✓付きの3行。3行目はこの手順で入れる物（12/12 Masato）。「困ったときは」は残す（同）。 */}
    <h2 className={styles.asideH2}>用意するもの</h2>
    <ul className={styles.connectionHelp} data-help-checklist="">
      {['LINE Developers のログイン', 'LINE公式アカウントの管理者権限', 'チャネルIDとチャネルシークレット'].map(item => <li key={item}>
        <Check size={16} aria-hidden="true" className={styles.connectionHelpMark} /><span>{item}</span>
      </li>)}
    </ul>
    <h2 className={styles.asideH2}>困ったときは</h2>
    {/* Pen A07 v02 KHe1U：2つのボタンは枠いっぱいの幅（12/12 手元の見比べで差を直した）。 */}
    <Button fullWidth external href="/manuals/line-connect/index.html">写真つきの手順を見る</Button>
    <Button fullWidth href="/hq/support">サポートに質問する</Button>
  </Card>
}

function Instructions({ items, href, linkLabel, children }: {
  items: string[]
  href: string | null
  linkLabel: string
  children?: ReactNode
}) {
  return <ol className={styles.connectionInstructions}>
    {items.map((item, index) => <li key={item}>
      <span className={styles.stepDot} aria-hidden="true">{index + 1}</span>
      <span>{item}</span>
      {index === 0 && href ? <Button external href={href} aria-label={linkLabel}>開く</Button> : null}
      {index === 1 ? children : null}
    </li>)}
  </ol>
}

function ConfirmSettings({ items, acks, errors, onChange }: {
  items: typeof WEBHOOK_ACKS
  acks: Acknowledgements
  errors: Record<string, string>
  onChange: (key: string, next: boolean) => void
}) {
  return <div className={styles.ackList} role="group" aria-label="終わったらチェック">
    <div className={styles.connectionSummary}>
      <strong className={styles.connectionLabel}>終わったらチェック</strong>
      <StatusBadge dot={false} aria-live="polite">{items.filter(ack => acks[ack.key]).length} / {items.length}</StatusBadge>
    </div>
    {items.map(ack => <div key={ack.key}>
      <SaveErrorField names={[ack.key]}><CheckCard size="row" checked={Boolean(acks[ack.key])}
        invalid={Boolean(errors[ack.key])} describedBy={errors[ack.key] ? `connect-${ack.key}` : undefined}
        title={ack.label} onChange={next => onChange(ack.key, next)} /></SaveErrorField>
      {errors[ack.key] ? <p id={`connect-${ack.key}`} className={styles.connectionError}>{errors[ack.key]}</p> : null}
    </div>)}
  </div>
}

export default function Step2Connect({
  sub, values, fieldErrors, touchedFields, acks, usesOtherTool, onUpdate, onValidateField, onToggleAck, onBackTo, onNext, result, account, footer,
}: {
  sub: number
  values: InputValues
  fieldErrors: Record<string, string>
  touchedFields: Partial<Record<Step2Field, boolean>>
  acks: Acknowledgements
  usesOtherTool: boolean
  onUpdate: (key: Step2Field, value: string) => void
  onValidateField: (key: Step2Field) => void
  onToggleAck: (key: string, next: boolean) => void
  onBackTo: (step: number) => void
  /** ［次のステップ］。入力やチェックでは進めず、このボタンを押したときだけ次の項目へ移る。 */
  onNext: () => void
  result?: ReactNode
  /** Pen A07 H64CY：4つの入力の下、左の列の真ん中に［保存して閉じる］［接続を確かめる］と理由の1行。 */
  footer?: ReactNode
  account?: ReactNode
}) {
  const done = connectionCardsDone(values, acks)
  /* Pen A07 H64CY：済んだ行は「名前＋設定済み」。プロバイダーIDだけ値を出す。 */
  const summaries = ['設定済み', values.providerId, '設定済み', '設定済み']
  const webhookUrl = musuboWebhookUrl(values.channelId)
  const field = (key: Step2Field, id: string, label: string, placeholder: string, secret = false) => {
    const warning = touchedFields[key] && !fieldErrors[key] ? channelLengthWarning(key, values[key]) : null
    const snake = key.replace(/[A-Z]/g, letter => '_' + letter.toLowerCase())
    return <div className={styles.acField}>
      <Field htmlFor={id} label={label} error={fieldErrors[key]}>
        <SaveErrorField names={[key, `form.${key}`, snake, `form.${snake}`]}>
          <TextField id={id} type={secret ? 'password' : 'text'} autoComplete={secret ? 'new-password' : undefined}
            inputMode={secret ? undefined : 'numeric'} value={values[key]} placeholder={placeholder} required
            aria-invalid={Boolean(fieldErrors[key]) || undefined} aria-describedby={warning ? `warning-${id}` : undefined}
            onChange={event => onUpdate(key, event.target.value)}
            onBlur={() => onValidateField(key)}
            onKeyDown={event => {
              // Enter では次の項目へ進めない。欄の確かめだけ行う。
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
              event.preventDefault()
              onValidateField(key)
            }} />
        </SaveErrorField>
      </Field>
      {warning ? <p id={`warning-${id}`} className={styles.inputWarning} role="status">{warning}</p> : null}
    </div>
  }

  const content = [
    <>
      <Instructions href="https://manager.line.biz/" linkLabel="LINE公式アカウントマネージャーを開く" items={[
        'LINE公式アカウントマネージャーの「設定」→「Messaging API」を開く',
        '2つの「コピー」を押して、下に貼り付ける',
      ]} />
      <div className={styles.acInputs}>
        {field('channelId', 'v8-channel-id', 'チャネルID', '例：2001234567')}
        {field('channelSecret', 'v8-channel-secret', 'チャネルシークレット', 'コピーした値を貼り付ける', true)}
      </div>
    </>,
    <>
      <Instructions href="https://developers.line.biz/console/" linkLabel="LINE Developersを開く" items={[
        'LINE Developersで「プロバイダー設定」を開く',
        '「プロバイダーID」をコピーして、下に貼り付ける',
      ]} />
      {field('providerId', 'v8-provider-id', 'プロバイダーID', '例：2005648758')}
    </>,
    <>
      <Instructions href={developerChannelUrl(values.channelId)} linkLabel="Messaging API設定を開く" items={[
        'LINE Developersの「Messaging API設定」を開く',
        '下のURLを「Webhook URL」に貼り付けて「更新」を押す',
        '出てきた3つのスイッチをONにする',
      ]}>
        <div className={styles.webhookUrlRow}>
          <Card layout="horizontal" surface="bordered" corner="control" contentPadding="var(--space-8) var(--space-12)">
            <span className={`${styles.endpointValue} ${fieldErrors.webhookUrlPasted ? styles.connectionError : ''}`}><TruncatedText value={webhookUrl || '—'} /></span>
          </Card>
          <CopyTextButton value={webhookUrl} label="コピーする" variant="secondary" icon={<Copy size={16} aria-hidden="true" />}
            aria-label="Webhook URLをコピー" disabled={!webhookUrl} />
        </div>
      </Instructions>
      {usesOtherTool ? <Notice tone="warn" heading="いま入っているURLは、musuboのURLに置きかわります">
        ほかのツールの受信は止まります。URLの控えが必要なら、先に保存してください。
      </Notice> : null}
      <ConfirmSettings items={WEBHOOK_ACKS} acks={acks} errors={fieldErrors} onChange={onToggleAck} />
    </>,
    <>
      <Instructions href={developerProviderUrl(values.providerId)} linkLabel="LINE Developersのプロバイダーを開く" items={[
        'LINE Developersで、入力2と同じプロバイダーの「LINEログイン」を開く',
        'チャネルIDとチャネルシークレットをコピーして、下に貼り付ける',
      ]} />
      <div className={styles.acInputs}>
        {field('loginChannelId', 'v8-login-channel-id', 'チャネルID（LINEログイン）', '例：2007654321')}
        {field('loginChannelSecret', 'v8-login-channel-secret', 'チャネルシークレット（LINEログイン）', 'コピーした値を貼り付ける', true)}
      </div>
      <ConfirmSettings items={LOGIN_ACKS} acks={acks} errors={fieldErrors} onChange={onToggleAck} />
    </>,
  ]
  return <CreateStepColumns previewTitle="用意するもの・困ったときは" preview={<ConnectionHelp />} data-design-node={cards[sub - 1]?.node ?? 'NZxjR'}>
    <div className={styles.connectionStack}>
      {account}
      <div className={styles.connectionProgress}>
        <StatusBadge dot={false}>入力 {Math.min(sub, cards.length)} / {cards.length}</StatusBadge>
        <ProgressBar className={styles.connectionProgressBar} appearance="onboarding" label="入力の進み具合" value={done.filter(Boolean).length} max={cards.length} />
      </div>
      {cards.map((card, index) => index + 1 === sub
        ? <Card key={card.short} as="section" surface="standard" layout="vertical" contentPadding="var(--tpl-htn-panel-pad)" gap="var(--tpl-htn-panel-gap)" aria-label={card.title} data-connection-input={index + 1}>
          {/* Pen A07 H64CY：Webhookの設定だけ題の横に ？ */}
          {index === 2
            ? <div className={styles.panelTitleRow}><h2 data-step-heading tabIndex={-1} className={styles.panelTitle}>{card.title}</h2><HelpTip label="Webhookの設定の説明">LINE Developers で Webhook を設定すると、お客さまから届いたメッセージが musubo に届きます。</HelpTip></div>
            : <h2 data-step-heading tabIndex={-1} className={styles.panelTitle}>{card.title}</h2>}
          {content[index]}
          {/* Pen A07 H64CY：押せない理由は赤い文字で左、［戻る］［次のステップ］は右。 */}
          <div className={styles.connectionNav}>
            {index < cards.length - 1 && !done[index] ? <p id={`connection-next-reason-${index + 1}`} className={styles.connectionReason} role="status">{NEXT_REASON[index]}</p> : null}
            <span className={styles.connectionNavButtons}>
              {index > 0 ? <Button type="button" aria-label={`${cards[index - 1].short}へ戻る`} onClick={() => onBackTo(index)}>戻る</Button> : null}
              {index < cards.length - 1 ? <Button type="button" variant="primary" disabled={!done[index]}
                aria-describedby={!done[index] ? `connection-next-reason-${index + 1}` : undefined} onClick={onNext}>次のステップ</Button> : null}
            </span>
          </div>
        </Card>
        : done[index] || index + 1 <= sub ? <Card key={card.short} surface="standard" layout="horizontal"
          contentPadding="var(--tpl-htn-note-pad)" gap="var(--tpl-htn-gap-s)" className={styles.connectionSummary}>
          <StepMark done={done[index]} />
          <strong className={styles.connectionLabel}>{card.short}</strong><span className={`${styles.connectionSummaryValue} ${styles.connectionValue}`}>{done[index] ? summaries[index] : '未完了'}</span>
          <Button type="button" aria-label={`${card.short}を変更する`} onClick={() => onBackTo(index + 1)}>変更する</Button>
        </Card>
        : <Card key={card.short} surface="standard" layout="horizontal" data-connection-locked={index + 1}>
          <div className={styles.connectionLocked}>
            <StepMark done={false} className={styles.connectionLockedMark} />
            <strong className={styles.connectionLabel}>{card.short}</strong>
            <span className={styles.connectionLockedNote}>前の項目が終わると入力できます</span>
          </div>
        </Card>)}
      {result}
      {footer}
    </div>
  </CreateStepColumns>
}
