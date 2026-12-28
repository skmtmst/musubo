'use client'

import { useEffect, useRef, useState } from 'react'
import { Copy } from 'lucide-react'
import CopyTextButton from '@/components/shared/copy-text-button'
import Dialog from '@/components/shared/dialog'
import Notice from '@/components/shared/notice'
import WaitingDot from '@/components/shared/waiting-dot'
import RadioCard, { RadioCardGroup } from '@/components/shared/radio-card'
import { Steps } from '@/components/templates'
import { AI_APPS, CONNECT_STEPS, DESKTOP_APP, FIND_HINT, KEY_STEPS, type AiApp } from './words'
import { useNewConnection } from './use-new-connection'
import styles from './section.module.css'

/** つなぎ方の案内。Claude と ChatGPT は URL を貼ってログインするだけ。ほかの AI は鍵を作る窓へ進む。 */
export default function AiConnectGuideDialog({ open, url, accountId, accountName, initialApp = 'claude', onConnected, onMakeKey, onClose }: {
  open: boolean
  accountId: string | null
  /** 待っているアカウントの名前。別のアカウントにつなぐと、ここには出ない。 */
  accountName?: string
  /** 窓を開いている間に、AI のアプリの方でつながった時。 */
  onConnected: () => void
  /** 最初に選んでおく AI。「連携」の一覧で選んだ物。 */
  initialApp?: AiApp
  url: string
  onMakeKey: () => void
  onClose: () => void
}) {
  const [app, setApp] = useState<AiApp>(initialApp)
  useEffect(() => { if (open) setApp(initialApp) }, [open, initialApp])
  const { found: connected, stopped } = useNewConnection(open && app !== 'other' ? accountId : null)
  const notify = useRef(onConnected)
  notify.current = onConnected
  useEffect(() => { if (connected) notify.current() }, [connected])
  if (connected) {
    return (
      <Dialog open={open} title={connected.name === DESKTOP_APP ? 'AI とつながりました' : `${connected.name} とつながりました`} description="このまま AI のアプリに戻って、話しかけてください。" designWidth={620} cancelLabel="閉じる" onCancel={onClose}>
        <div className={styles.form}>
          <Notice tone="success">「{connected.accounts.map((account) => account.name).join('・')}」の画面に、入力できるようになりました。</Notice>
          <p className="text-body text-ink">はじめの一言の例：「musubo で、28日と29日は休みにして」</p>
          <p className="text-body text-ink-secondary">AI が出すリンクを押すと、入力された画面が開きます。保存するのは、いつも人です。</p>
        </div>
      </Dialog>
    )
  }
  const steps = app === 'other' ? KEY_STEPS : CONNECT_STEPS[app]
  return (
    <Dialog
      open={open}
      title="AI とつなぐ"
      description="AI のアプリからログインしてつなぎます。鍵を写す手間はありません。"
      designWidth={620}
      footerAlign="center"
      cancelLabel="閉じる"
      confirmLabel="鍵を作る"
      onConfirm={app === 'other' ? onMakeKey : undefined}
      onCancel={onClose}
    >
      <div className={styles.form}>
        <RadioCardGroup legend="使っている AI" legendVisible>
          {AI_APPS.map((item) => (
            <RadioCard key={item.value} name="ai-app" value={item.value} checked={app === item.value} onChange={(next: string) => setApp(next as AiApp)} title={item.title} note={item.note} variant="form" />
          ))}
        </RadioCardGroup>
        <Steps
          label="つなぐ手順"
          layout="guidance"
          steps={steps.map((label) => ({ label, state: 'todo' }))}
          contents={app === 'other' ? undefined : { [steps[1]]: (
            <span className={styles.stepUrl}>
              <code className={styles.code}>{url}</code>
              <CopyTextButton value={url} variant="secondary" icon={<Copy size={16} aria-hidden="true" />} aria-label="つなぐ URL をコピー" />
            </span>
          ) }}
        />
        {app !== 'other' ? <p className="text-caption text-ink-secondary">{FIND_HINT[app]}</p> : null}
        {app === 'other' ? null : stopped
          ? <p role="status" className={styles.waiting}>自動の確認を止めました。つないだ後に、この窓を開き直してください</p>
          : <p role="status" className={styles.waiting}><WaitingDot />{accountName ? `「${accountName}」に` : ''}つながると、この画面に自動で出ます</p>}
      </div>
    </Dialog>
  )
}
