'use client'

import PageLoadFrame from '@/components/templates/page-load-frame'

import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { RotateCw } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import type { MusuboLineResumptionState } from '@/lib/api/features/musubo-line-resumption'
import type { LineResumeCompleteView } from '@/lib/musubo-line-resumption-types'
import ListState from '@/components/shared/list-state'
import { isForbidden, isForbiddenOrRateLimited } from '@/components/shared/api-error-message'
import BillingForbidden from './billing-forbidden'
import Button from '@/components/shared/button'
import TextLink from '@/components/shared/text-link'
import Notice from '@/components/shared/notice'
import StepUpPrompt, { isStepUpRequired, type StepUpRequest } from '@/components/step-up-prompt'
import { LineResumptionComplete, LineResumptionConnectionRecovery, LineResumptionPaymentRecovery,
  LineResumptionHandover, LineResumptionReview } from './line-resumption'

const reviewPath = '/hq/billing/resume'
const cardPath = '/hq/billing/resume/card'
const completePath = '/hq/billing/resume/complete'

export function MusuboLineResumptionReviewPage() {
  usePageTitle('LINEの利用再開')
  usePageCrumbs([{ label: '統括の設定', href: '/hq/settings' }, { label: '請求', href: '/hq/billing' }])
  const router = useRouter()
  const [state, setState] = useState<MusuboLineResumptionState | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadFailure, setLoadFailure] = useState<unknown>(undefined)
  const [reloadCount, setReloadCount] = useState(0)
  const [recoveryId, setRecoveryId] = useState<string | null | undefined>(undefined)
  const load = useCallback(async () => {
    const result = await api.musuboLineResumption.get()
    if (!result.success) throw new Error(result.error)
    setState(result.data)
  }, [])
  useEffect(() => {
    let disposed = false
    void load().catch((caught: unknown) => {
      if (disposed) return
      if (caught instanceof ApiError && caught.code === 'MUSUBO_RESUMPTION_LINE_RECONNECT') {
        const data = caught.data as { previousLineAccountId?: unknown } | null
        setRecoveryId(typeof data?.previousLineAccountId === 'string' ? data.previousLineAccountId : null)
      } else {
        setLoadFailure(caught)
      }
    }).finally(() => {
      if (!disposed) setLoading(false)
    })
    return () => { disposed = true }
  }, [load, reloadCount])
  const retryLoad = useCallback(() => {
    setLoadFailure(undefined)
    setLoading(true)
    setReloadCount(count => count + 1)
  }, [])
  if (recoveryId !== undefined) return <LineResumptionConnectionRecovery lineAccountId={recoveryId}
    onBack={() => router.push('/hq/billing')} />
  if (loading) return <PageLoadFrame title="LINEの利用再開"><ListState kind="loading"
    title="再開時の料金を確認しています" /></PageLoadFrame>
  if (!state && isForbidden(loadFailure)) return <PageLoadFrame title="LINEの利用再開"><BillingForbidden ask="owner" /></PageLoadFrame>
  if (!state && loadFailure instanceof ApiError && loadFailure.status === 409 && !loadFailure.code) {
    return <PageLoadFrame title="LINEの利用再開"><ListState kind="error" title="利用再開の手続きを進められません"
      description="利用終了後の再開対象を確認できないため、再開時の料金を表示できません。請求の画面で契約の状態を確かめてください。解決しない場合は、サポートへお問い合わせください。"
      actionLayout="row"
      action={<>
        <Button type="button" variant="secondary" onClick={retryLoad}><RotateCw aria-hidden="true" size={16} />もう一度読み込む</Button>
        <Button href="/hq/billing" variant="secondary">請求の画面を開く</Button>
        <Button href="/hq/support" variant="text" textTone="accent">サポートに質問する</Button>
      </>} /></PageLoadFrame>
  }
  if (!state) {
    const sharedCopy = isForbiddenOrRateLimited(loadFailure)
    return <PageLoadFrame title="LINEの利用再開"><ListState kind="error" error={loadFailure} permissionScope="owner"
      title={sharedCopy ? undefined : '再開時の料金を表示できませんでした'}
      description={sharedCopy ? undefined : '通信の状態を確認して、もう一度読み込んでください。'}
      onRetry={retryLoad} /></PageLoadFrame>
  }
  const accept = async () => {
    const result = await api.musuboLineResumption.accept()
    if (!result.success) { await load(); throw new Error(result.error) }
    router.push(cardPath)
  }
  const payOutstanding = async () => {
    const result = await api.hqBilling.invoices()
    if (!result.success) throw new Error(result.error)
    const invoice = result.data.find((item) =>
      (item.status === 'open' || item.status === 'uncollectible') && item.hostedUrl)
    if (!invoice?.hostedUrl) throw new Error('請求書を確認できませんでした')
    window.location.assign(invoice.hostedUrl)
  }
  return <LineResumptionReview view={state.review} onContinue={accept}
    onPayOutstanding={payOutstanding} onBack={() => router.push('/hq/billing')} />
}

export function MusuboLineResumptionCardPage() {
  usePageTitle('LINEの利用再開')
  usePageCrumbs([{ label: '統括の設定', href: '/hq/settings' }, { label: '請求', href: '/hq/billing' }])
  const router = useRouter()
  const [state, setState] = useState<MusuboLineResumptionState | null>(null)
  const [cardReady, setCardReady] = useState<boolean | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadFailure, setLoadFailure] = useState<unknown>(undefined)
  const [reloadCount, setReloadCount] = useState(0)
  const [error, setError] = useState('')
  const [stepUp, setStepUp] = useState<StepUpRequest | null>(null)
  const load = useCallback(async () => {
    let resume: Awaited<ReturnType<typeof api.musuboLineResumption.get>>
    let redirected = false
    try { resume = await api.musuboLineResumption.get() }
    catch (caught) {
      if (caught instanceof ApiError && caught.code === 'MUSUBO_RESUMPTION_LINE_RECONNECT') {
        router.push(reviewPath)
        redirected = true
        return { redirected }
      }
      throw caught
    }
    const card = await api.hqBilling.cardStatus()
    if (!resume.success) {
      const complete = await api.musuboLineResumption.complete()
      if (complete.success) {
        router.push(completePath)
        redirected = true
        return { redirected }
      }
      throw new Error('再開の状態を確認できませんでした')
    }
    if (!card.success) throw new Error('カードの状態を確認できませんでした')
    setState(resume.data); setCardReady(card.data.registered)
    return { redirected }
  }, [router])
  useEffect(() => {
    let disposed = false
    let redirecting = false
    void load().then((res) => {
      if (res?.redirected) redirecting = true
    }).catch((caught: unknown) => {
      if (!disposed) setLoadFailure(caught)
    }).finally(() => {
      if (!disposed && !redirecting) setLoading(false)
    })
    return () => { disposed = true }
  }, [load, reloadCount])
  const retryLoad = useCallback(() => {
    setLoadFailure(undefined)
    setLoading(true)
    setReloadCount(count => count + 1)
  }, [])
  if (loading) return <PageLoadFrame title="LINEの利用再開"><ListState kind="loading"
    title="カードと再開条件を確認しています" /></PageLoadFrame>
  if ((!state || cardReady === null) && isForbidden(loadFailure)) {
    return <PageLoadFrame title="LINEの利用再開"><BillingForbidden ask="owner" /></PageLoadFrame>
  }
  if ((!state || cardReady === null) && loadFailure instanceof ApiError && loadFailure.status === 409 && !loadFailure.code) {
    return <PageLoadFrame title="LINEの利用再開"><ListState kind="error" title="利用再開の手続きを進められません"
      description="利用終了後の再開対象を確認できないため、カードと再開条件を表示できません。請求の画面で契約の状態を確かめてください。解決しない場合は、サポートへお問い合わせください。"
      actionLayout="row"
      action={<>
        <Button type="button" variant="secondary" onClick={retryLoad}><RotateCw aria-hidden="true" size={16} />もう一度読み込む</Button>
        <Button href="/hq/billing" variant="secondary">請求の画面を開く</Button>
        <Button href="/hq/support" variant="text" textTone="accent">サポートに質問する</Button>
      </>} /></PageLoadFrame>
  }
  if (!state || cardReady === null) {
    const sharedCopy = isForbiddenOrRateLimited(loadFailure)
    return <PageLoadFrame title="LINEの利用再開"><ListState kind="error" error={loadFailure} permissionScope="owner"
      title={sharedCopy ? undefined : '再開の状態を確認できませんでした'}
      description={sharedCopy ? undefined : '通信の状態を確認して、もう一度読み込んでください。'}
      onRetry={retryLoad} /></PageLoadFrame>
  }
  if (!state.consented) return <PageLoadFrame title="LINEの利用再開">{<ListState kind="error" title="料金の確認が必要です"
    description="再開時の料金が変わったか、未払いが発生しました。料金を読み直してください。"
    action={<TextLink href={reviewPath}>料金を確認する</TextLink>} />}</PageLoadFrame>
  const updateCard = async () => {
    const result = await api.hqBilling.cardSetup(undefined, true)
    if (!result.success) throw new Error(result.error)
    window.location.assign(result.data.url)
  }
  if (state.reconciliationPending && state.payment) return <LineResumptionPaymentRecovery
    hostedInvoiceUrl={state.payment.hostedInvoiceUrl}
    expired={state.payment.kind === 'payment_expired'}
    onCardUpdate={updateCard} onRecheck={async () => { await load() }} />
  if (state.reconciliationPending) return <PageLoadFrame title="LINEの利用再開"><ResumptionChecking onRecheck={() => void load()} /></PageLoadFrame>
  const primary = async (token?: string) => {
    if (!cardReady) {
      const result = await api.hqBilling.cardSetup(undefined, true)
      if (!result.success) throw new Error(result.error)
      window.location.assign(result.data.url)
      return
    }
    try {
      const result = await api.musuboLineResumption.connect(token)
      if (!result.success) throw new Error(result.error)
      if (result.data.active) router.push(completePath)
      else await load()
    } catch (caught) {
      if (!token && isStepUpRequired(caught)) {
        setStepUp({ purpose: 'line_account.connect', action: 'LINEの利用を再開する',
          retry: async (grant) => { await primary(grant) } })
        return
      }
      await load().catch(() => undefined)
      throw caught
    }
  }
  return <>
    {error && <Notice tone="danger" role="alert">{error}</Notice>}
    <LineResumptionHandover phase={cardReady ? 'ready' : 'card_required'}
      onPrimary={() => primary()} onBack={() => router.push(reviewPath)} />
    {stepUp && <StepUpPrompt request={stepUp} onDone={() => setStepUp(null)}
      onClose={() => setStepUp(null)} />}
  </>
}

function ResumptionChecking({ onRecheck, rechecking = false }: { onRecheck: () => void; rechecking?: boolean }) {
  return <div role="status">
    <Notice tone="info" heading="お支払いとLINE接続を確認しています"
      message="再開の結果を確認中です。重複したお支払いは行わず、結果が確定すると利用を再開します。"
      action={<Button type="button" variant="secondary" busy={rechecking} onClick={onRecheck}>状態を再確認する</Button>} />
  </div>
}

type CompleteStatus = 'loading' | 'pending' | 'not_resumed' | 'failed'
type CompleteResult = { view: LineResumeCompleteView } | { status: Exclude<CompleteStatus, 'loading'>; failure?: unknown }

export function MusuboLineResumptionCompletePage() {
  usePageTitle('LINEの利用再開')
  usePageCrumbs([{ label: '統括の設定', href: '/hq/settings' }, { label: '請求', href: '/hq/billing' }])
  const router = useRouter()
  const [view, setView] = useState<LineResumeCompleteView | null>(null)
  const [status, setStatus] = useState<CompleteStatus>('loading')
  const [failure, setFailure] = useState<unknown>(undefined)
  const [rechecking, setRechecking] = useState(false)
  // 完了の結果は確定した再開だけが返す。409 は「未再開」と「決済の確定待ち」の両方なので、
  // 再開の状態を読み直して分ける。どちらとも確かめられなければ、成功も未再開も断定しない。
  const load = useCallback(async (): Promise<CompleteResult> => {
    try {
      const result = await api.musuboLineResumption.complete()
      if (!result.success) throw new Error(result.error)
      return { view: result.data }
    } catch (caught) {
      if (!(caught instanceof ApiError) || caught.status !== 409) return { status: 'failed', failure: caught }
    }
    try {
      const resume = await api.musuboLineResumption.get()
      if (!resume.success) return { status: 'failed', failure: new Error(resume.error) }
      return { status: resume.data.reconciliationPending ? 'pending' : 'not_resumed' }
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'MUSUBO_RESUMPTION_LINE_RECONNECT') return { status: 'not_resumed' }
      // 再開の状態の読みの失敗も残す（403 は権限の1枚、429 は待ち秒数の案内にするため）。
      return { status: 'failed', failure: caught }
    }
  }, [])
  // 最新の読み込みの結果だけを使う。捨てた読み込み（開発時の二重実行・閉じた画面）の古い応答で上書きしない。
  const request = useRef(0)
  const reload = useCallback(async (showLoading: boolean) => {
    const id = ++request.current
    if (showLoading) setStatus('loading')
    else setRechecking(true)
    try {
      const next = await load()
      if (id !== request.current) return
      if ('view' in next) { setView(next.view); return }
      setFailure(next.failure)
      setStatus(next.status)
    } finally { if (id === request.current) setRechecking(false) }
  }, [load])
  useEffect(() => {
    void reload(true)
    return () => { request.current += 1 }
  }, [reload])
  if (view) return <LineResumptionComplete view={view} onAccounts={() => router.push('/accounts')} />
  if (status === 'loading') return <PageLoadFrame title="LINEの利用再開"><ListState kind="loading" title="利用再開の結果を確認しています" /></PageLoadFrame>
  if (status === 'pending') return <PageLoadFrame title="LINEの利用再開"><ResumptionChecking rechecking={rechecking} onRecheck={() => void reload(false)} /></PageLoadFrame>
  if (status === 'not_resumed') return <PageLoadFrame title="LINEの利用再開"><ListState kind="error" title="利用の再開はまだ完了していません"
    description="再開の手続きが終わっていません。再開時の料金を確かめて、手続きを進めてください。"
    action={<TextLink href={reviewPath}>再開の手続きへ進む</TextLink>} /></PageLoadFrame>
  if (isForbidden(failure)) return <PageLoadFrame title="LINEの利用再開"><BillingForbidden ask="owner" /></PageLoadFrame>
  // 429（混み合い）は共通の待ち案内に任せる。
  const sharedCopy = isForbiddenOrRateLimited(failure)
  return <PageLoadFrame title="LINEの利用再開"><ListState kind="error" error={failure} permissionScope="owner"
    title={sharedCopy ? undefined : '利用再開の結果を表示できませんでした'}
    description={sharedCopy ? undefined : '決済の結果をまだ確かめられていません。少し待ってから読み直してください。'}
    onRetry={() => void reload(true)} /></PageLoadFrame>
}
