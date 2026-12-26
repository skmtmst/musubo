'use client'

import { useEffect, useState } from 'react'
import { Copy } from 'lucide-react'
import CopyTextButton from '@/components/shared/copy-text-button'
import Dialog from '@/components/shared/dialog'
import RadioCard, { RadioCardGroup } from '@/components/shared/radio-card'
import { AI_APPS, CONNECT_STEPS, KEY_STEPS, type AiApp } from './words'
import styles from './section.module.css'

/** つなぎ方の案内。Claude と ChatGPT は URL を貼ってログインするだけ。ほかの AI は鍵を作る窓へ進む。 */
export default function AiConnectGuideDialog({ open, url, initialApp = 'claude', onMakeKey, onClose }: {
  open: boolean
  /** 最初に選んでおく AI。「連携」の一覧で選んだ物。 */
  initialApp?: AiApp
  url: string
  onMakeKey: () => void
  onClose: () => void
}) {
  const [app, setApp] = useState<AiApp>(initialApp)
  useEffect(() => { if (open) setApp(initialApp) }, [open, initialApp])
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
        <ol className={styles.steps}>
          {steps.map((step, index) => (
            <li key={step} className={styles.step}>
              <span className={styles.stepNumber} aria-hidden="true">{index + 1}</span>
              <div className={styles.stepBody}>
                {step}
                {index === 1 && app !== 'other' ? (
                  <span className={styles.stepUrl}>
                    <code className={styles.code}>{url}</code>
                    <CopyTextButton value={url} variant="secondary" icon={<Copy size={16} aria-hidden="true" />} aria-label="つなぐ URL をコピー" />
                  </span>
                ) : null}
              </div>
            </li>
          ))}
        </ol>
      </div>
    </Dialog>
  )
}
