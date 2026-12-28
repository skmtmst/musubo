'use client'

import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome'

import { useCallback, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { RotateCw } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import type { MusuboFinalLineEndState } from '@/lib/api/features/musubo-final-line-end'
import PageLoadFrame from '@/components/templates/page-load-frame'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import Button from '@/components/shared/button'
import { isForbidden, isForbiddenOrRateLimited, japaneseDetailOf } from '@/components/shared/api-error-message'
import BillingForbidden from './billing-forbidden'
import StepUpPrompt, { isStepUpRequired, type StepUpRequest } from '@/components/step-up-prompt'
import LastLineEnd, { type LastLineEndSchedule } from './last-line-end'

const instant = (date: string | null) => date ? `${date}T00:00:00+09:00` : undefined

export default function MusuboFinalLineEndPage() {
  usePageTitle('LINEの利用終了')
  usePageCrumbs([{ label: '統括の設定', href: '/hq/settings' }, { label: '請求', href: '/hq/billing' }])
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

  if (loading) return <PageLoadFrame title="LINEの利用終了"><ListState kind="loading" title="利用終了の状態を確認しています" /></PageLoadFrame>
  // 利用終了はオーナーだけの操作。403 はオーナーへ頼む1枚、429（混み合い）は共通の待ち案内、
  // code のない 409 は原因を断定せず、再試行と請求・問い合わせへの案内を併せて出す。
  if (!end && isForbidden(loadFailure)) return <PageLoadFrame title="LINEの利用終了"><BillingForbidden ask="owner" /></PageLoadFrame>
  if (!end && loadFailure instanceof ApiError && loadFailure.status === 409 && !loadFailure.code) {
    return <PageLoadFrame title="LINEの利用終了"><ListState kind="error" title="利用終了の手続きを進められません"
      description="最後のLINEの利用状態を確認できないため、利用終了の手続きを進められません。請求の画面で契約の状態を確かめてください。解決しない場合は、サポートへお問い合わせください。"
      actionLayout="row"
      action={<>
        <Button type="button" variant="secondary" onClick={retryLoad}><RotateCw aria-hidden="true" size={16} />もう一度読み込む</Button>
        <Button href="/hq/billing" variant="secondary">請求の画面を開く</Button>
        <Button href="/hq/support" variant="text" textTone="accent">サポートに質問する</Button>
      </>} /></PageLoadFrame>
  }
  if (!end) return <PageLoadFrame title="LINEの利用終了"><ListState kind="error" error={loadFailure} permissionScope="owner"
    title={isForbiddenOrRateLimited(loadFailure) ? undefined : '利用終了の状態を表示できませんでした'} onRetry={retryLoad} /></PageLoadFrame>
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
      phase={end.phase} scheduledEndAt={end.scheduledEndAt ?? undefined} endedAt={end.endedAt ?? undefined}
      lineAccountId={end.lineAccountId} saves={end.saves} endedLines={end.endedLines}
      unpaidInvoiceYen={end.unpaidInvoiceYen}
      onSchedule={() => change('schedule')} onEndNow={() => change('now')}
      onCancelSchedule={() => change('cancel')} onBack={() => router.push('/accounts')} />
    {stepUp && <StepUpPrompt request={stepUp} onDone={() => setStepUp(null)}
      onClose={() => setStepUp(null)} />}
  </>
}
