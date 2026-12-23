'use client'

import { useEffect, useState } from 'react'
import { Download } from 'lucide-react'
import type { EntryRoute } from '@line-crm/shared'
import { qrToDataURL } from '@/lib/qr-image'
import Button from '@/components/shared/button'
import Card, { CardHeader } from '@/components/shared/card'
import CopyTextButton from '@/components/shared/copy-text-button'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import QrDialog, { referralUrl } from './qr-dialog'
import { routeSlug } from './route-form'
import styles from './detail.module.css'

const STOPPED = '受付を再開すると使えます。'

/** お客さまに配る物。書きかけの末尾では作らず、保存ずみの経路だけを受け取る。 */
export default function RouteShareCard({ route }: { route: EntryRoute }) {
  const url = referralUrl(routeSlug(route))
  const [qr, setQr] = useState<{ url: string; image: string } | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [qrOpen, setQrOpen] = useState(false)
  const stopped = !route.isActive

  useEffect(() => {
    if (stopped) return
    let cancelled = false
    setFailed(false)
    void qrToDataURL(url, { width: 480, margin: 2 })
      .then((image) => { if (!cancelled) setQr({ url, image }) })
      .catch(() => { if (!cancelled) setFailed(true) })
    return () => { cancelled = true }
  }, [url, stopped, attempt])

  return (
    <Card variant="form" gap="normal" aria-labelledby="route-share">
      <CardHeader size="stacked" titleId="route-share" title="お客さまに配る" />
      {stopped ? (
        <Notice tone="warn" message="受付を止めています。URLを開いた人には「受付を終了しました」と出ます。" />
      ) : failed ? (
        <ListState density="compact" kind="error" title="QRコードを作れませんでした" onRetry={() => setAttempt((value) => value + 1)} />
      ) : (
        <div className={styles.qr}>
          {/* eslint-disable-next-line @next/next/no-img-element -- ブラウザの中で作った画像 */}
          {qr?.url === url ? <img src={qr.image} alt={`${route.name}のQRコード`} width={240} height={240} /> : null}
        </div>
      )}
      <div className={styles.share}>
        <span className={styles.shareLabel}>友だち追加URL</span>
        <div className={styles.shareUrl}>
          <span className={styles.shareUrlText} title={url}>{url}</span>
          <CopyTextButton variant="secondary" value={url} aria-label="URLをコピー" />
        </div>
      </div>
      <div className={styles.shareActions}>
        <Button onClick={() => setQrOpen(true)} disabled={stopped} disabledReason={stopped ? STOPPED : undefined}><Download size={16} aria-hidden="true" />QRを保存</Button>
      </div>
      {qrOpen ? <QrDialog route={{ ...route, urlSlug: routeSlug(route) }} onClose={() => setQrOpen(false)} /> : null}
    </Card>
  )
}
