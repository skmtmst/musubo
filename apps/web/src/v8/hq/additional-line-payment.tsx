'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowRight, LoaderCircle } from 'lucide-react'
import { api } from '@/lib/api'
import type { MusuboLineAdditionPending } from '@/lib/api/features/musubo-line-addition'
import { formatYen } from '@line-crm/shared'
import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import Notice from '@/components/shared/notice'
import StatusBadge from '@/components/shared/status-badge'
import { PageContent, PageFooter, PageFrame, PageHeading } from '@/components/templates/page-frame'
import styles from './musubo-line-addition.module.css'

const titles = {
  waiting: 'お支払いへ進む',
  processing: 'お支払いを確認しています',
  failed: 'お支払いを確認できませんでした',
  expired: 'お支払いの期限が切れました',
}

type Props = {
  addition?: MusuboLineAdditionPending
  state: 'waiting' | 'processing' | 'expired'
  onRefresh?: () => Promise<void>
  onRestart?: () => void
  restarting?: boolean
}

export default function AdditionalLinePayment({ addition, state, onRefresh, onRestart, restarting }: Props) {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState(false)
  const busyLock = useRef(false)
  const userOpenedPayment = useRef(false)
  const reconcile = useRef(onRefresh)
  reconcile.current = onRefresh
  const accountId = addition?.lineAccountId
  useEffect(() => {
    if (!accountId) return
    let active = true
    void api.lineAccounts.get(encodeURIComponent(accountId)).then(response => {
      if (active && response.success) setName(response.data.displayName ?? response.data.name)
    }).catch(() => { /* 決済を続けられる。 */ })
    return () => { active = false }
  }, [accountId])

  const refresh = useCallback(async () => {
    if (busyLock.current || !reconcile.current) return
    busyLock.current = true
    setBusy(true)
    setFailure(false)
    try { await reconcile.current() }
    catch { setFailure(true) }
    finally { busyLock.current = false; setBusy(false) }
  }, [])

  useEffect(() => {
    if (!accountId || state === 'expired') return
    const onFocus = () => {
      if (!userOpenedPayment.current) return
      userOpenedPayment.current = false
      void refresh()
    }
    window.addEventListener('focus', onFocus)
    const timer = state === 'processing' ? setTimeout(() => void refresh(), 2500) : undefined
    return () => { window.removeEventListener('focus', onFocus); clearTimeout(timer) }
  }, [accountId, refresh, state])

  const view = state === 'expired' ? state : busy ? 'processing' : failure ? 'failed' : state
  const payment = addition?.paymentUrl
  const deadline = addition ? new Date(addition.expiresAt) : null
  const deadlineLabel = deadline && Number.isFinite(deadline.getTime()) ? new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(deadline) : null
  return <PageFrame kind="wizard" hasFooter>
    <PageHeading title={view === 'waiting' ? 'LINEを追加する' : titles[view]} />
    <PageContent>
      <div className={styles.quoteContent}>
        <Card as="section" layout="vertical" padding="default" gap="normal">
          <div role="status" aria-live="polite">
            {view === 'processing' ? <div className={styles.paymentStatus}>
              <LoaderCircle size={20} className={styles.paymentSpinner} aria-hidden="true" />
              <div><strong>{titles.processing}</strong><p className="text-body">終わると自動で次へ進みます。</p></div>
            </div> : view === 'failed' ? <Notice tone="danger">{titles.failed}</Notice>
              : <StatusBadge dot={false} tone={view === 'expired' ? 'warning' : 'neutral'}>{view === 'expired' ? '期限切れ' : 'お支払い待ち'}</StatusBadge>}
          </div>
          {name ? <h2>{name}</h2> : null}
          {addition ? <div className={styles.due}><span>お支払い金額</span><strong>{formatYen(addition.amountDueYen)}</strong></div> : null}
          {deadlineLabel ? <p className={styles.explanation}>お支払いの期限 {deadlineLabel}</p> : null}
          {view === 'expired' ? <p className={styles.explanation}>現在の追加料金を確認して、もう一度お手続きください。</p> : null}
        </Card>
      </div>
    </PageContent>
    <PageFooter shadowInset leadAction={<Button href="/accounts">アカウント一覧へ</Button>}
      actions={view === 'expired' ? onRestart
        ? <Button type="button" variant="primary" busy={restarting} onClick={onRestart}>追加料金を確認する</Button>
        : <Button href="/hq/billing/line-addition" variant="primary">追加料金を確認する</Button>
      : <>
        {(view !== 'processing' || !busy) && onRefresh ? <Button type="button" busy={busy} onClick={() => refresh()}>状態を再確認</Button> : null}
        {view !== 'processing' && payment ? <Button variant="primary" external href={payment} onClick={() => { userOpenedPayment.current = true }}>
          {view === 'failed' ? 'もう一度支払う' : titles.waiting}<ArrowRight size={16} aria-hidden="true" />
        </Button> : null}
      </>} />
  </PageFrame>
}
