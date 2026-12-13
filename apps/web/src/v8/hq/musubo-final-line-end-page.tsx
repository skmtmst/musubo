'use client'

import { useCallback, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import type { MusuboFinalLineEndState } from '@/lib/api/features/musubo-final-line-end'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import Button from '@/components/shared/button'
import { isForbidden, isForbiddenOrRateLimited, japaneseDetailOf } from '@/components/shared/api-error-message'
import BillingForbidden from './billing-forbidden'
import StepUpPrompt, { isStepUpRequired, type StepUpRequest } from '@/components/step-up-prompt'
import LastLineEnd, { type LastLineEndSchedule } from './last-line-end'

const instant = (date: string | null) => date ? `${date}T00:00:00+09:00` : undefined

export default function MusuboFinalLineEndPage() {
  const router = useRouter()
  const [end, setEnd] = useState<MusuboFinalLineEndState | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [loadFailure, setLoadFailure] = useState<unknown>(undefined)
  const [reloadCount, setReloadCount] = useState(0)
  const [stepUp, setStepUp] = useState<StepUpRequest | null>(null)
  const [now] = useState(() => new Date().toISOString())
  const load = useCallback(async () => {
    const result = await api.musuboFinalLineEnd.get()
    if (!result.success) throw new Error(result.error)
    setEnd(result.data)
  }, [])
  useEffect(() => {
    let disposed = false
    void load().catch((caught: unknown) => { if (!disposed) setLoadFailure(caught) })
      .finally(() => { if (!disposed) setLoading(false) })
    return () => { disposed = true }
  }, [load, reloadCount])
  const retryLoad = useCallback(() => {
    setLoadFailure(undefined)
    setLoading(true)
    setReloadCount(count => count + 1)
  }, [])

  const change = async (action: 'schedule' | 'now' | 'cancel', token?: string) => {
    setError('')
    try {
      const result = await api.musuboFinalLineEnd.change(action, token)
      if (!result.success) throw new Error(result.error)
      setEnd(result.data.end)
    } catch (caught) {
      if (!token && isStepUpRequired(caught)) {
        setStepUp({ purpose: 'line_account.archive',
          action: action === 'cancel' ? '利用終了の予約を取り消す' : '最後のLINEの利用を終了する',
          retry: async (grant) => { await change(action, grant) },
        })
        return
      }
      await load().catch(() => undefined)
      setError(japaneseDetailOf(caught)
        || '状態を確認できませんでした。内容を読み直してから再度お試しください。')
    }
  }

  if (loading) return <ListState kind="loading" title="利用終了の状態を確認しています" />
  // 利用終了はオーナーだけの操作。403 はオーナーへ頼む1枚、429（混み合い）は共通の待ち案内、
  // 409 は状態を確認できず手続きを進められない理由と案内、通信の失敗はその場で読み直す。
  if (!end && isForbidden(loadFailure)) return <BillingForbidden ask="owner" />
  if (!end && loadFailure instanceof ApiError && loadFailure.status === 409) {
    return <ListState kind="error" title="利用終了の手続きを進められません"
      description="最後のLINEの利用状態を確認できないため、利用終了の手続きを進められません。請求の画面で契約の状態を確かめてください。解決しない場合は、サポートへお問い合わせください。"
      action={<>
        <Button href="/hq/billing" variant="secondary">請求の画面を開く</Button>
        <Button href="/hq/support" variant="text" textTone="accent">サポートに質問する</Button>
      </>} />
  }
  if (!end) return <ListState kind="error" error={loadFailure} permissionScope="owner"
    title={isForbiddenOrRateLimited(loadFailure) ? undefined : '利用終了の状態を表示できませんでした'} onRetry={retryLoad} />
  const schedule: LastLineEndSchedule = {
    billingState: end.billingState === 'trialing' ? 'trialing' : 'active',
    interval: end.interval,
    trialFirstChargeAt: instant(end.firstChargeDate),
    nextMonthlyChargeAt: instant(end.nextMonthlyChargeDate),
    nextAnnualRenewalAt: instant(end.nextAnnualRenewalDate),
  }
  return <>
    {error && <Notice tone="danger" role="alert">{error}</Notice>}
    <LastLineEnd lineName={end.lineName} schedule={schedule} now={now}
      phase={end.phase} scheduledEndAt={end.scheduledEndAt ?? undefined}
      unpaidInvoiceYen={end.unpaidInvoiceYen}
      onSchedule={() => change('schedule')} onEndNow={() => change('now')}
      onCancelSchedule={() => change('cancel')} onBack={() => router.push('/accounts')} />
    {stepUp && <StepUpPrompt request={stepUp} onDone={() => setStepUp(null)}
      onClose={() => setStepUp(null)} />}
  </>
}
