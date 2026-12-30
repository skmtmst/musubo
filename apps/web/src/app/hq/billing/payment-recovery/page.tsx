'use client'

import { useCallback, useEffect, useState } from 'react'
import { useListNavigationRouter as useRouter } from '@/components/shared/list-navigation'
import { PageContent, PageFrame, PageHeading } from '@/components/templates/page-frame'
import ListState from '@/components/shared/list-state'
import Button from '@/components/shared/button'
import { isForbidden, isForbiddenOrRateLimited } from '@/components/shared/api-error-message'
import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome'
import { api, ApiError } from '@/lib/api'
import type { BillingPaymentFailureView } from '@/lib/hq-billing'
import BillingForbidden from '@/v8/hq/billing-forbidden'
import MusuboPaymentRecovery from '@/v8/hq/musubo-payment-recovery'

type LoadState = 'loading' | 'ready' | 'forbidden' | 'error'

function isStripePaymentUrl(value: string, host: 'invoice.stripe.com' | 'billing.stripe.com') {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.hostname === host
  } catch {
    return false
  }
}

export default function BillingPaymentRecoveryPage() {
  usePageTitle('お支払いの確認')
  usePageCrumbs([{ label: '統括の設定', href: '/hq/settings' }, { label: '請求', href: '/hq/billing' }])
  const router = useRouter()
  const [state, setState] = useState<LoadState>('loading')
  const [loadError, setLoadError] = useState<unknown>(undefined)
  const [failure, setFailure] = useState<BillingPaymentFailureView | null>(null)

  const load = useCallback(async () => {
    setState('loading')
    setLoadError(undefined)
    try {
      // 新しい料金の会社は「請求」の中で、今日の合計を見てから支払う。
      const summary = await api.hqBilling.summary({ cache: 'reload' })
      if (summary.success && summary.data.newPricing) { router.replace('/hq/billing'); return }
      const result = await api.hqBilling.paymentFailure({ cache: 'reload' })
      if (!result.success) throw new Error(result.error)
      setFailure(result.data)
      setState('ready')
    } catch (error) {
      setLoadError(error)
      setState(isForbidden(error) ? 'forbidden' : 'error')
    }
  }, [router])

  useEffect(() => { void load() }, [load])

  const frame = (content: React.ReactNode, withHeading = true) => (
    <PageFrame kind="detail" heightMode="viewport">
      {withHeading && <PageHeading title="お支払いの確認" />}
      <PageContent>{content}</PageContent>
    </PageFrame>
  )

  if (state === 'loading') return frame(<ListState permissionScope="hq" kind="loading" title="お支払い状況を確認しています" />)
  if (state === 'forbidden') return frame(<BillingForbidden ask="hq" />)
  if (state === 'error' && loadError instanceof ApiError && loadError.status === 401) {
    return frame(<ListState permissionScope="hq" kind="error"
      title="ログインの状態を確認できませんでした"
      description="ログインの有効期限が切れた可能性があります。ログインし直すか、もう一度読み込んでください。"
      actionLayout="row"
      action={<>
        <Button href="/login" variant="primary">ログインし直す</Button>
        <Button type="button" variant="secondary" onClick={() => void load()}>もう一度読み込む</Button>
      </>} />)
  }
  if (state === 'error') {
    const sharedCopy = isForbiddenOrRateLimited(loadError)
    return frame(<ListState permissionScope="hq" kind="error" error={loadError}
      title={sharedCopy ? undefined : 'お支払い状況を読み込めませんでした'}
      description={sharedCopy ? undefined : '通信の状態を確認して、もう一度読み込んでください。'}
      onRetry={() => void load()} />)
  }
  if (!failure) return frame(<section aria-label="お支払い状況">
    <h2>未払いのご請求はありません</h2>
    <p className="text-body">お支払いの記録と次回の請求予定は請求画面で確認できます。</p>
    <Button onClick={() => router.push('/hq/billing')}>請求を確認する</Button>
  </section>)

  return frame(<MusuboPaymentRecovery
    view={failure.state === 'recovered' ? {
      kind: 'invoice', state: 'recovered', amountYen: failure.amountYen,
      invoiceDate: failure.invoiceCreatedAt, graceDeadline: failure.graceDeadlineAt,
      paidAt: failure.paidAt, nextChargeAt: failure.nextChargeAt,
    } : {
      kind: 'invoice', state: failure.state, amountYen: failure.amountYen,
      invoiceDate: failure.invoiceCreatedAt, graceDeadline: failure.graceDeadlineAt,
    }}
    onPrimary={async () => {
      if (failure.state === 'recovered') { router.push('/hq/billing'); return }
      if (failure.paymentUrl && isStripePaymentUrl(failure.paymentUrl, 'invoice.stripe.com')) {
        window.location.assign(failure.paymentUrl)
        return
      }
      const result = await api.hqBilling.portal()
      if (!result.success || !isStripePaymentUrl(result.data.url, 'billing.stripe.com')) throw new Error('invalid_payment_url')
      window.location.assign(result.data.url)
    }}
    onSecondary={() => router.push(failure.state === 'recovered' ? '/accounts' : '/hq/billing')}
  />, false)
}
