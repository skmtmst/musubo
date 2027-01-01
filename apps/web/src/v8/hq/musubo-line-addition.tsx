'use client'

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import type { MusuboLineAdditionPending, MusuboLineAdditionState, MusuboLineAdditionTarget } from '@/lib/api/features/musubo-line-addition'
import { PageContent, PageFooter, PageFrame, PageHeading } from '@/components/templates/page-frame'
import { Steps } from '@/components/templates/steps'
import Dialog from '@/components/shared/dialog'
import Card from '@/components/shared/card'
import Button from '@/components/shared/button'
import CheckCard from '@/components/shared/check-card'
import Notice from '@/components/shared/notice'
import ListState from '@/components/shared/list-state'
import { isForbidden, isForbiddenOrRateLimited } from '@/components/shared/api-error-message'
import { RotateCw } from 'lucide-react'
import BillingForbidden from './billing-forbidden'
import StepUpPrompt, { isStepUpRequired, type StepUpRequest } from '@/components/step-up-prompt'
import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome'
import { RegistrationPaymentRecovery } from './musubo-payment-recovery'
import { readLineAdditionBlock, type LineAdditionBlock } from '@/lib/musubo-line-addition-block'
import AdditionalLinePayment from './additional-line-payment'
import styles from './musubo-line-addition.module.css'

const billingPath = '/hq/billing/line-addition'
const yen = (value: number) => '¥' + new Intl.NumberFormat('ja-JP').format(value)
const dateTime = (value: string) => new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: 'long', day: 'numeric',
  hour: '2-digit', minute: '2-digit',
}).format(new Date(value))

/**
 * 読み込めない理由ごとの見出し・説明・次の行動。押しても直らない理由に再試行を出さない。
 * termination・individual_quote は請求の概要で確かめた理由、ほかは Worker の code。
 */
type AdditionBlockReason = LineAdditionBlock | 'contract' | 'quote_change' | 'no_line' | 'customer' | 'not_configured' | 'restarting'
const blockCopy: Record<AdditionBlockReason, { title: string; body: string; href: string; label: string }> = {
  restarting: { title: 'お支払いの後の手続きが終わるまで、LINEを追加できません', body: '数分たってから、この画面を開き直してください。準備が終わらない場合はサポートへご連絡ください。', href: '/hq/support', label: 'サポートに質問する' },
  termination: { title: '利用終了の予約中は、LINEを追加できません', body: '追加するには、先に終了の予約を取り消してください。',
    href: '/hq/billing', label: '請求の画面を開く' },
  individual_quote: { title: '11個目からは、個別にお見積もりします', body: 'サポートへご連絡ください。',
    href: '/hq/support', label: 'サポートに質問する' },
  contract: { title: '今の契約では、LINEを追加できません',
    body: '契約が始まる前か終了したあと、または請求の準備が整っていない間は追加できません。請求の画面で契約の状態を確かめてください。',
    href: '/hq/billing', label: '請求の画面を開く' },
  // 見積もりの変更が要る時。何個目からかは契約ごとに違う（12→13 や年払いでも出る）ので、個数を言わない。
  quote_change: { title: '現在の契約では、LINEを追加できません',
    body: '追加するには、契約内容の変更が必要です。サポートへご連絡ください。',
    href: '/hq/support', label: 'サポートに質問する' },
  no_line: { title: '使っているLINEがないため、追加できません',
    body: 'LINEを1つ以上使っているときに追加できます。アカウントの一覧で、LINEの状態を確かめてください。',
    href: '/accounts', label: 'アカウントの一覧を開く' },
  customer: { title: 'お支払いの登録を確認できないため、追加できません',
    body: 'お支払い先の登録が見つかりません。サポートへご連絡ください。', href: '/hq/support', label: 'サポートに質問する' },
  not_configured: { title: '決済の準備ができていないため、追加できません',
    body: 'musuboの決済の設定が済んでいません。サポートへご連絡ください。', href: '/hq/support', label: 'サポートに質問する' },
}
// 応答の code で引くので Map にする（'constructor' など継承の名前を理由と取り違えない）。
const blockByCode = new Map<string, AdditionBlockReason>([
  ['MUSUBO_LINE_ADDITION_RESTARTING', 'restarting'],
  ['MUSUBO_LINE_ADDITION_QUOTE_REQUIRED', 'quote_change'],
  ['MUSUBO_LINE_ADDITION_NO_ACTIVE_LINE', 'no_line'],
  ['MUSUBO_LINE_ADDITION_CUSTOMER_UNAVAILABLE', 'customer'],
  ['MUSUBO_BILLING_NOT_CONFIGURED', 'not_configured'],
])

function additionHref(additionId: string) {
  return billingPath + '?' + new URLSearchParams({ additionId })
}

function matchesTarget(addition: MusuboLineAdditionPending | undefined, target: MusuboLineAdditionTarget) {
  return 'accountId' in target ? addition?.lineAccountId === target.accountId : addition?.id === target.additionId
}

function AdditionEntry() {
  const params = useSearchParams()
  const accountId = params.get('accountId')
  const additionId = params.get('additionId')
  const ambiguous = params.getAll('accountId').length > 1 || params.getAll('additionId').length > 1
  const target = useMemo<MusuboLineAdditionTarget | undefined>(() => {
    if (accountId && additionId === null) return { accountId }
    if (additionId && accountId === null) return { additionId }
    return undefined
  }, [accountId, additionId])
  if (ambiguous || (!target && (accountId !== null || additionId !== null))) return <RegistrationPaymentRecovery state="unavailable" />
  const key = accountId ? 'account:' + accountId : additionId ? 'addition:' + additionId : ''
  return <MusuboLineAdditionPage key={key} target={target} />
}

export default function AdditionPage() {
  return <Suspense fallback={<ListState kind="loading" title="登録の状態を確認しています" />}><AdditionEntry /></Suspense>
}

function MusuboLineAdditionPage({ target }: { target?: MusuboLineAdditionTarget }) {
  const router = useRouter()
  const [state, setState] = useState<MusuboLineAdditionState | null>(null)
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'failed' | 'unavailable'>('loading')
  const [retryCount, setRetryCount] = useState(0)
  const [busy, setBusy] = useState(false)
  const [agreed, setAgreed] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [blocked, setBlocked] = useState<AdditionBlockReason | null>(null)
  const [loadError, setLoadError] = useState<unknown>(undefined)
  const [error, setError] = useState('')
  const [stepUp, setStepUp] = useState<StepUpRequest | null>(null)
  const busyLock = useRef(false)
  const linkedId = state?.pending?.lineAccountId ? state.pending.id : null
  const recovering = Boolean(target || linkedId || state?.expired)
  usePageTitle(recovering ? 'お支払い' : 'LINEを追加する')
  usePageCrumbs(recovering
    ? [{ label: 'アカウント', href: '/accounts' }, { label: 'LINE追加', href: billingPath }]
    : [{ label: 'アカウント', href: '/accounts' }])

  useEffect(() => {
    let disposed = false
    void api.musuboLineAddition.get(target).then(result => {
      if (!result.success) throw new Error(result.error)
      if (disposed) return
      if (target && !matchesTarget(result.data.addition, target)) {
        setLoadState('unavailable')
        return
      }
      setState(result.data)
      setLoadState('ready')
    }).catch(async caught => {
      if (disposed) return
      const coded = caught instanceof ApiError && caught.code ? blockByCode.get(caught.code) : undefined
      if (coded) {
        setBlocked(coded)
      } else if (!target && caught instanceof ApiError && caught.status === 409) {
        const reason = await readLineAdditionBlock()
        if (disposed) return
        setBlocked(reason ?? (caught.code === 'MUSUBO_LINE_ADDITION_UNAVAILABLE' ? 'contract' : null))
      }
      setLoadError(caught)
      // 対象付きでも 403 は権限の案内へ通す（再開できない対象と取り違えない）。
      const unavailable = target && caught instanceof ApiError && [400, 404].includes(caught.status)
      setLoadState(unavailable ? 'unavailable' : 'failed')
    })
    return () => { disposed = true }
  }, [target, retryCount])

  useEffect(() => {
    if (!target && linkedId) router.replace(additionHref(linkedId))
  }, [linkedId, router, target])

  const retryLoad = useCallback(() => {
    setBlocked(null)
    setLoadError(undefined)
    setLoadState('loading')
    setRetryCount(count => count + 1)
  }, [])

  const acceptAddition = async (token?: string) => {
    if (!state || busyLock.current) return
    busyLock.current = true
    setBusy(true)
    setError('')
    try {
      const amountDueYen = state.pending?.amountDueYen ?? state.price.dueNowYen
      const result = await api.musuboLineAddition.accept({ amountDueYen, activeLineCount: state.activeLineCount }, token)
      if (!result.success) throw new Error(result.error)
      if (result.data.lineAccountId) {
        router.push(additionHref(result.data.id))
      } else if (result.data.canConnect) {
        router.push('/accounts/new?addition=1')
      } else {
        retryLoad()
      }
    } catch (caught) {
      if (!token && isStepUpRequired(caught)) {
        setStepUp({ purpose: 'line_account.connect', action: 'LINEの追加料金を確定する', retry: acceptAddition })
      } else setError('決済状況を確認できませんでした。内容を読み直して再度お試しください。')
    } finally {
      busyLock.current = false
      setBusy(false)
    }
  }

  if (loadState === 'loading') return <ListState kind="loading" title={target ? '登録の状態を確認しています' : 'LINE追加料金を確認しています'} />
  if (loadState === 'unavailable') return <RegistrationPaymentRecovery state="unavailable" />
  if (loadState === 'failed' && blocked) {
    const copy = blockCopy[blocked]
    return <AdditionFrame title={copy.title}
      footer={<PageFooter actions={<Button href={copy.href} variant="primary">{copy.label}</Button>} />}>
      <Card as="section" layout="vertical" padding="default" gap="normal">
        <p className="text-body">{copy.body}</p>
      </Card>
    </AdditionFrame>
  }
  // 理由の code が無い 409（理由を返す前の Worker を含む）は、対象外とも一時の失敗とも断定しない。
  // 再試行を残し、契約の状態を確かめられる請求の画面へも進めるようにする。
  if (loadState === 'failed' && isForbidden(loadError)) return <BillingForbidden ask="hq" />
  // 理由の code が無い 409 は、再試行と請求の画面への道を同じ失敗のカードの中の操作として並べる。
  // ListState は onRetry を渡すと追加の操作をカードの外に出すので、再試行も action の中に置く。
  if (loadState === 'failed' && !target && loadError instanceof ApiError && loadError.status === 409) {
    return <ListState kind="error" error={loadError} permissionScope="hq" title="LINE追加料金を表示できませんでした"
      action={<>
        <Button type="button" variant="secondary" onClick={retryLoad}><RotateCw aria-hidden="true" size={16} />もう一度読み込む</Button>
        <Button href="/hq/billing" variant="text" textTone="accent">請求の画面で契約の状態を確かめる</Button>
      </>} />
  }
  // 429（混み合い）は共通の待ち案内に任せる。
  if (loadState === 'failed' || !state) return <ListState kind="error" error={loadError} permissionScope="hq"
    title={isForbiddenOrRateLimited(loadError) ? undefined : 'LINE追加料金を表示できませんでした'} onRetry={retryLoad} />

  const addition = state.addition ?? state.pending
  if (target || linkedId) {
    if (!addition?.lineAccountId) return <RegistrationPaymentRecovery state="unavailable" />
    if (addition.status === 'activated') {
      const registrationHref = '/accounts/new?' + new URLSearchParams({ resume: addition.lineAccountId, addition: '1' })
      return <ActivatedAddition href={registrationHref} />
    }
    if (state.expired || addition.status === 'expired' || addition.status === 'cancelled') {
      return <AdditionalLinePayment addition={addition} state="expired" />
    }
    const refresh = async () => {
      const result = await api.musuboLineAddition.reconcile({ additionId: addition.id }).catch((caught: unknown) => {
        if (caught instanceof ApiError && [400, 403, 404].includes(caught.status)) {
          setLoadState('unavailable')
          return null
        }
        throw caught
      })
      if (!result) return
      if (!result.success) throw new Error(result.error)
      if (result.data.id !== addition.id || result.data.lineAccountId !== addition.lineAccountId) {
        setLoadState('unavailable')
        return
      }
      const updated = result.data
      setState(current => current ? { ...current, addition: updated } : current)
    }
    return <AdditionalLinePayment key={addition.id} addition={addition} state={addition.status === 'paid' ? 'processing' : 'waiting'}
      onRefresh={refresh} />
  }

  const pending = state.pending
  const ordinal = state.price.addedLineOrdinal
  const confirm = stepUp && <StepUpPrompt request={stepUp} onDone={() => setStepUp(null)} onClose={() => setStepUp(null)} />
  if (state.expired) {
    return <>
      <AdditionalLinePayment state="expired" onRestart={() => void acceptAddition()} restarting={busy} />
      {error && <Notice tone="danger" message={error} />}
      {confirm}
    </>
  }
  if (pending && !pending.canConnect) return <RegistrationPaymentRecovery state="unavailable" />

  const annual = state.recurringAfter.coreInterval === 'year'
  return <AdditionFrame title="LINEを追加する" footer={<PageFooter shadowInset
    leadAction={<Button href="/accounts">キャンセル</Button>}
    status={!pending?.canConnect && !agreed ? '追加料金に同意すると進めます' : undefined}
    actions={pending?.canConnect ? <Button href="/accounts/new?addition=1" variant="primary">事前確認へ進む</Button>
      : <Button type="button" busy={busy} variant="primary" disabled={!agreed}
        onClick={() => void acceptAddition()}>事前確認へ進む</Button>} />}>
    {error && <Notice tone="danger" message={error} />}
    <Card as="section" layout="vertical" padding="default" gap="normal" className={styles.quoteCard}>
      <h2>{ordinal}個目のLINEを追加します</h2>
      <div className={styles.quoteTotals}>
        <div className={styles.due}><span>今回のお支払い（税込）</span><strong>{yen(pending?.amountDueYen ?? state.price.dueNowYen)}</strong></div>
        <div className={styles.due}><span>{annual ? '今後のお支払い' : '来月から'}</span>
          <strong>{annual ? `年 ${yen(state.recurringAfter.coreYen)}`
            : `月 ${yen(state.recurringAfter.coreYen + state.recurringAfter.optionsYen)}`}</strong>
          {annual ? <span>オプション 月 {yen(state.recurringAfter.optionsYen)}</span> : null}
        </div>
      </div>
      <div className={styles.priceRows}>
        <div><span>LINEの基本料金（+{yen(state.price.coreIncrementYen)}）</span><strong>{yen(state.recurringAfter.coreYen)}／{annual ? '年' : '月'}</strong></div>
        {state.price.headquartersIncrementMonthlyYen > 0 ?
          <div><span>統括の料金（+{yen(state.price.headquartersIncrementMonthlyYen)}）</span>
            <strong>{yen(state.price.headquartersIncrementMonthlyYen)}／月</strong></div> : null}
      </div>
      <p className={styles.explanation}>お支払いが確認できると、新しいLINEが使えるようになります。いまのLINEはそのまま使えます。</p>
    </Card>
    <div className={styles.consent}>
      {!pending?.canConnect ? <CheckCard size="row" checked={agreed} onChange={setAgreed}
        title="追加料金と、カードへの請求に同意します" /> : null}
      <Button type="button" variant="text" textTone="accent" onClick={() => setDetailsOpen(true)}>料金の条件を見る</Button>
    </div>
    <Dialog open={detailsOpen} title="料金の条件" onCancel={() => setDetailsOpen(false)}>
      <p className="text-body">基本料金と統括の料金は、表示されている請求周期でお支払いいただきます。</p>
      {pending ? <p className="text-body">追加の保留期限は{dateTime(pending.expiresAt)}です。</p> : null}
    </Dialog>
    {confirm}
  </AdditionFrame>
}

function ActivatedAddition({ href }: { href: string }) {
  const router = useRouter()
  useEffect(() => { router.replace(href) }, [href, router])
  return <RegistrationPaymentRecovery state="activated" registrationHref={href} />
}

function AdditionFrame({ title, footer, children }: { title: string; footer: React.ReactNode; children: React.ReactNode }) {
  return <PageFrame kind="wizard" hasFooter>
    <PageHeading title={title} steps={<Steps label="登録の進捗"
      steps={['追加料金', '事前確認', 'LINE接続', '使い方', '完了'].map((label, index) => ({
        key: String(index), label, state: index === 0 ? 'current' : 'todo',
      }))} />} />
    <PageContent><div className={styles.quoteContent}>{children}</div></PageContent>
    {footer}
  </PageFrame>
}
