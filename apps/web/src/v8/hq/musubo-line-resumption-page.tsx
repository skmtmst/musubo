'use client'

import PageLoadFrame from '@/components/templates/page-load-frame'

import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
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
  const [error, setError] = useState('')
  const [recoveryId, setRecoveryId] = useState<string | null | undefined>(undefined)
  const load = useCallback(async () => {
    const result = await api.musuboLineResumption.get()
    if (!result.success) throw new Error(result.error)
    setState(result.data)
  }, [])
  useEffect(() => { void load().catch((caught: unknown) => {
    if (caught instanceof ApiError && caught.code === 'MUSUBO_RESUMPTION_LINE_RECONNECT') {
      const data = caught.data as { previousLineAccountId?: unknown } | null
      setRecoveryId(typeof data?.previousLineAccountId === 'string' ? data.previousLineAccountId : null)
    } else setError('再開時の料金を表示できませんでした。')
  }) }, [load])
  if (recoveryId !== undefined) return <LineResumptionConnectionRecovery lineAccountId={recoveryId}
    onBack={() => router.push('/hq/billing')} />
  if (!state) return <PageLoadFrame title="LINEの利用再開">{<ListState kind={error ? 'error' : 'loading'}
    title={error || '再開時の料金を確認しています'} />}</PageLoadFrame>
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
  const [error, setError] = useState('')
  const [stepUp, setStepUp] = useState<StepUpRequest | null>(null)
  const load = useCallback(async () => {
    let resume: Awaited<ReturnType<typeof api.musuboLineResumption.get>>
    try { resume = await api.musuboLineResumption.get() }
    catch (caught) {
      if (caught instanceof ApiError && caught.code === 'MUSUBO_RESUMPTION_LINE_RECONNECT') {
        router.push(reviewPath); return
      }
      throw caught
    }
    const card = await api.hqBilling.cardStatus()
    if (!resume.success) {
      const complete = await api.musuboLineResumption.complete()
      if (complete.success) { router.push(completePath); return }
      throw new Error('再開の状態を確認できませんでした')
    }
    if (!card.success) throw new Error('カードの状態を確認できませんでした')
    setState(resume.data); setCardReady(card.data.registered)
  }, [router])
  useEffect(() => { void load().catch(() => setError('再開の状態を確認できませんでした。')) }, [load])
  if (!state || cardReady === null) return <PageLoadFrame title="LINEの利用再開">{<ListState kind={error ? 'error' : 'loading'}
    title={error || 'カードと再開条件を確認しています'} />}</PageLoadFrame>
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
    onCardUpdate={updateCard} onRecheck={load} />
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

function ResumptionChecking({ onRecheck, rechecking = false, completeHelp = false }: { onRecheck: () => void; rechecking?: boolean; completeHelp?: boolean }) {
  return <div role="status">
    <Notice tone="info" heading="お支払いとLINE接続を確認しています"
      message="再開の結果を確認中です。重複したお支払いは行わず、結果が確定すると利用を再開します。"
      action={<><Button type="button" variant="secondary" busy={rechecking} busyLabel="読み込んでいます" onClick={onRecheck}>状態を再確認する</Button>{completeHelp && <CompleteHelp />}</>} />
  </div>
}

function CompleteHelp() {
  return <><TextLink href="/hq/billing">請求の画面へ</TextLink>{' ／ '}<TextLink href="/hq/support">お問い合わせ</TextLink></>
}

type CompleteStatus = 'loading' | 'pending' | 'payment_required' | 'payment_expired' | 'not_eligible' | 'not_resumed' | 'failed'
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
      if (resume.data.reconciliationPending && resume.data.payment) return { status: resume.data.payment.kind }
      return { status: resume.data.reconciliationPending ? 'pending' : 'not_resumed' }
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'MUSUBO_RESUMPTION_LINE_RECONNECT') return { status: 'not_resumed' }
      if (caught instanceof ApiError && caught.status === 409) return { status: 'not_eligible' }
      // 再開の状態の読みの失敗も残す（403 は権限の1枚、429 は待ち秒数の案内にするため）。
      return { status: 'failed', failure: caught }
    }
  }, [])
  // 最新の読み込みの結果だけを使う。捨てた読み込み（開発時の二重実行・閉じた画面）の古い応答で上書きしない。
  const request = useRef(0)
  const inFlight = useRef(false)
  const reload = useCallback(async (showLoading: boolean) => {
    if (!showLoading && inFlight.current) return
    inFlight.current = true
    const id = ++request.current
    if (showLoading) setStatus('loading')
    else setRechecking(true)
    try {
      const next = await load()
      if (id !== request.current) return
      if ('view' in next) { setView(next.view); return }
      setFailure(next.failure)
      setStatus(next.status)
    } finally { if (id === request.current) { inFlight.current = false; setRechecking(false) } }
  }, [load])
  useEffect(() => {
    void reload(true)
    return () => { request.current += 1 }
  }, [reload])
  if (view) return <LineResumptionComplete view={view} onAccounts={() => router.push('/accounts')} />
  if (status === 'loading') return <PageLoadFrame title="LINEの利用再開"><ListState kind="loading" title="利用再開の結果を確認しています" /></PageLoadFrame>
  if (status === 'pending') return <PageLoadFrame title="LINEの利用再開"><ResumptionChecking completeHelp rechecking={rechecking} onRecheck={() => void reload(false)} /></PageLoadFrame>
  if (status === 'not_eligible' || status === 'payment_required' || status === 'payment_expired') return <PageLoadFrame title="LINEの利用再開"><ListState kind="error"
    title={status === 'not_eligible' ? '再開の対象を確認できませんでした' : status === 'payment_expired' ? 'お支払いの期限が切れています' : 'お支払いが完了していません'}
    description={status === 'not_eligible' ? '利用中など、再開の対象外になっている可能性があります。今回の再開や決済の成功は確認できていません。請求の画面で現在の利用状況を確認してください。分からない場合はお問い合わせください。' : '利用の再開は完了していません。請求の画面でお支払いの状況を確認してください。分からない場合はお問い合わせください。'}
    action={<><Button type="button" variant="secondary" busy={rechecking} busyLabel="読み込んでいます" onClick={() => void reload(false)}>もう一度読み込む</Button><CompleteHelp /></>} actionLayout="row" /></PageLoadFrame>
  if (status === 'not_resumed') return <PageLoadFrame title="LINEの利用再開"><ListState kind="error" title="利用の再開はまだ完了していません"
    description="再開の手続きが終わっていません。再開時の料金を確かめて、手続きを進めてください。"
    action={<><TextLink href={reviewPath}>再開の手続きへ進む</TextLink><CompleteHelp /></>} actionLayout="row" /></PageLoadFrame>
  if (isForbidden(failure)) return <PageLoadFrame title="LINEの利用再開"><BillingForbidden ask="owner" /></PageLoadFrame>
  // 429（混み合い）は共通の待ち案内に任せる。
  const sharedCopy = isForbiddenOrRateLimited(failure)
  return <PageLoadFrame title="LINEの利用再開"><ListState kind="error" error={failure} permissionScope="owner"
    title={sharedCopy ? undefined : '利用再開の結果を表示できませんでした'}
    description={sharedCopy ? undefined : '決済の結果をまだ確かめられていません。少し待ってから読み直してください。'}
    action={<><Button type="button" variant="secondary" busy={rechecking} busyLabel="読み込んでいます" onClick={() => void reload(false)}>もう一度読み込む</Button><CompleteHelp /></>} actionLayout="row" /></PageLoadFrame>
}
