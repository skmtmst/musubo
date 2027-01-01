'use client'

/*
 * 公開オフで発行した直後の窓。QRコードはまだ使えないので出さず、
 * 発行したURLと、次にすること（受付を始める・一覧へ）だけを出す。
 */
import { useRef, useState } from 'react'
import { api, ApiError } from '@/lib/api'
import CopyTextButton from '@/components/shared/copy-text-button'
import Dialog from '@/components/shared/dialog'
import { Field } from '@/components/shared/form-controls'
import { describeApiFailure } from '@/components/shared/api-error-message'
import { notifySaved } from '@/components/shared/toast'
import { TextField } from '@/components/shared/text-field'
import { referralUrl } from '../qr-dialog'
import { routeSlug } from '../route-form'
import styles from './create.module.css'

export default function StoppedPublishedDialog({ route, onStarted, onClose }: {
  route: { id: string; refCode: string; urlSlug?: string; name: string; updatedAt: string }
  onStarted: () => void
  onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)
  const url = referralUrl(routeSlug(route))
  const start = async () => {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    try {
      const response = await api.entryRoutes.update(route.id, { isActive: true, expectedUpdatedAt: route.updatedAt })
      if (!response.success) throw new Error(response.error)
      notifySaved('受付を始めました。')
      onStarted()
    } catch (cause) {
      setError(cause instanceof ApiError && cause.status === 409
        ? 'ほかの人が先にこのURLを変えています。一覧で今の状態を確かめてください。'
        : describeApiFailure(cause, '受付の開始'))
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return (
    <Dialog open title="公開オフで発行しました" size="small"
      description="いまはこのURLを開いても友だち追加できません。受付を始めると、URLとQRコードが使えます。"
      confirmLabel="受付を始める" cancelLabel="一覧へ" busy={busy} error={error || undefined}
      onConfirm={() => void start()} onCancel={onClose}>
      <Field label="発行したURL" htmlFor="inflow-stopped-url" optional={false}>
        <div className={styles.issuedUrl}>
          <TextField id="inflow-stopped-url" readOnly value={url} />
          <CopyTextButton variant="secondary" value={url} aria-label="発行したURLをコピー" />
        </div>
      </Field>
    </Dialog>
  )
}
