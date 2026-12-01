'use client'

import { useId } from 'react'
import { ArrowRight } from 'lucide-react'
import Button from '@/components/shared/button'
import { PageFooter } from '@/components/templates/page-frame'
import styles from './precheck-footer.module.css'

export default function PrecheckFooter({ reason, onSaveAndClose }: {
  reason: string | null
  onSaveAndClose: () => void
}) {
  const reasonId = useId()

  return <PageFooter
    shadowInset
    className={styles.footer}
    leadAction={<Button type="button" variant="secondary" onClick={onSaveAndClose}>保存して閉じる</Button>}
    actions={<div className={styles.proceed}>
      <Button type="submit" form="account-registration" variant="primary" disabled={Boolean(reason)} aria-describedby={reason ? reasonId : undefined}>
        LINE接続へ進む<ArrowRight size={16} aria-hidden="true" />
      </Button>
      {reason ? <span id={reasonId} className={styles.reason} role="status">{reason}</span> : null}
    </div>}
  />
}
