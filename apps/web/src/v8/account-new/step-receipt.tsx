'use client'

import { useEffect, useState, type CSSProperties } from 'react'
import { CircleCheck, Copy } from 'lucide-react'
import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import CopyTextButton from '@/components/shared/copy-text-button'
import StatusBadge from '@/components/shared/status-badge'
import TruncatedText from '@/components/shared/truncated-text'
import { qrToDataURL } from '@/lib/qr-image'
import type { ReceiptStatus } from './use-registration-receipt'
import styles from './register.module.css'

export const RECEIPT_ADVANCE_MS = 3000
const RECEIPT_WAIT_MS = 60000

export default function StepReceipt({ status, name, basicId, onRetry }: {
  status: ReceiptStatus
  name: string
  basicId: string
  onRetry: () => void
}) {
  const [reminder, setReminder] = useState(false)
  const [qr, setQr] = useState<{ url: string; image: string | null }>()
  const confirmed = status === 'confirmed'
  const interrupted = status === 'error' || status === 'unavailable'
  const accountId = basicId && (basicId.startsWith('@') ? basicId : `@${basicId}`)
  const url = accountId ? `https://line.me/R/ti/p/${encodeURIComponent(accountId)}` : ''
  const qrResult = qr?.url === url ? qr : undefined

  useEffect(() => {
    const timer = setTimeout(() => setReminder(true), RECEIPT_WAIT_MS)
    return () => clearTimeout(timer)
  }, [])

  useEffect(() => {
    if (!url || confirmed) return
    let active = true
    void qrToDataURL(url, { width: 220, margin: 1 }).then(image => {
      if (active) setQr({ url, image })
    }).catch(() => { if (active) setQr({ url, image: null }) })
    return () => { active = false }
  }, [url, confirmed])

  const title = confirmed ? 'つながりました' : 'スマホで友だち追加してください'
  const statusTitle = confirmed ? '受信できました' : interrupted ? '受信を確認できませんでした' : reminder ? 'まだ届いていません' : '受信を待っています'
  const detail = interrupted ? '通信やWebhookの設定を確認し、もう一度お試しください。'
    : reminder ? 'トークで「接続テスト」と送ってください。' : '届くと自動で次へ進みます。'

  return <Card surface="standard" layout="vertical" contentPadding="var(--tpl-htn-panel-pad)"
    gap="var(--tpl-htn-panel-gap)" className={styles.receiptPanel} aria-label={title}
    data-design-node={confirmed ? 'XCNm5' : reminder ? 'VLhBy' : 'Mjv0o'}>
    <div className={styles.qrBlock}>
      {!confirmed && url && qrResult?.image !== null ? <div className={styles.qrFrame}>
        {qrResult?.image
          // eslint-disable-next-line @next/next/no-img-element -- QRの画像データは画面で生成する。
          ? <img src={qrResult.image} alt="友だち追加のQRコード" width={220} height={220} />
          : <p className={styles.qrWait}>QRを作っています…</p>}
      </div> : null}
      <div className={styles.qrSide}>
        {confirmed ? <CircleCheck className={styles.receiptCheck} aria-hidden="true" /> : null}
        <h2 data-step-heading tabIndex={-1} className={styles.panelTitle}>{title}</h2>
        <div className={styles.receiptAccount}>
          <span className={styles.receiptAccountIcon} aria-hidden="true">{name.slice(0, 1) || 'L'}</span>
          <span><strong>{name}</strong>{accountId ? <><br />{accountId}</> : null}</span>
        </div>
        <div className={styles.receiptSummary}>
          <div className={styles.receiptState} role="status" aria-live="polite">
            <p className="text-caption">{statusTitle}</p>
            {!confirmed ? <p className="text-caption">{detail}</p> : null}
          </div>
          {!confirmed && (reminder || interrupted) ? <Button type="button" onClick={onRetry}>もう一度確かめる</Button> : null}
          {!confirmed && !reminder && !interrupted ? <span className={styles.ring} aria-hidden="true" /> : null}
          <StatusBadge tone={confirmed ? 'success' : reminder || interrupted ? 'warning' : 'info'} dot={false}>
            {confirmed ? 'OK' : reminder || interrupted ? '要確認' : '確認中'}
          </StatusBadge>
        </div>
      </div>
    </div>
    {confirmed ? <div className={styles.receiptCountdown}>
      <div className={styles.receiptTrack} aria-hidden="true"><span style={{ '--line-receipt-duration': `${RECEIPT_ADVANCE_MS}ms` } as CSSProperties} /></div>
      <p className="text-body" role="status">3秒後に「使い方」へ進みます</p>
    </div> : <div className={styles.receiptInstructions}>
      <p className="text-body">すでに友だちの方は、このアカウントのトークで「接続テスト」と送ってください。</p>
      {url ? <Card layout="horizontal" surface="muted" corner="control"
        contentPadding="var(--space-8) var(--space-8) var(--space-8) var(--polish-space-card)" gap="var(--tpl-htn-panel-gap)">
        <span className={styles.endpointValue}><TruncatedText value={url} url /></span>
        <CopyTextButton value={url} label="コピーする" variant="secondary" icon={<Copy size={16} aria-hidden="true" />} aria-label="友だち追加のURLをコピー" />
      </Card> : null}
    </div>}
  </Card>
}
