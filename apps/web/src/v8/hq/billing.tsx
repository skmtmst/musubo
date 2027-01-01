'use client'

import { PageContent } from '@/components/templates/page-frame'

/*
 * ★V8 統括の請求。
 *
 * 新料金の契約がある統括は MusuboBilling が中身を出す。契約の記録が無い統括（課金の対象外・昔の契約）には、
 * 契約の帯・いまの料金の単価表（PriceGuide）・支払い履歴を出す。昔の3プランと、その申込・変更の口は出さない。
 */
import HelpTip from '@/components/shared/help-tip'
import { CreditCard, Download } from 'lucide-react'
import { useSearchParams } from 'next/navigation'
import { useListNavigationRouter as useRouter } from '@/components/shared/list-navigation'
import { Suspense, useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { ListPage, SettingsPage } from '@/components/templates'
import SettingsInnerNav from '@/components/layout/settings-inner-nav'
import { DataTable, TableHeadRow, Th, Tr, Td } from '@/components/shared/table'
import Button from '@/components/shared/button'
import PermissionGatedButton from '@/components/shared/permission-gated-button'
import TruncatedText from '@/components/shared/truncated-text'
import StatusBadge from '@/components/shared/status-badge'
import ListState from '@/components/shared/list-state'
import { isForbidden, isForbiddenOrRateLimited } from '@/components/shared/api-error-message'
import Notice from '@/components/shared/notice'
import KpiBand from '@/components/shared/kpi-band'
import KpiCard from '@/components/shared/kpi-card'
import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome'
import { api, ApiError } from '@/lib/api'
import { fetchHqBillingMetrics } from '@/lib/api/helpers/hq-billing'
import { readPermissionSessionSnapshot, SESSION_SNAPSHOT_CHANGED } from '@/lib/session-snapshot'
import { useStaffRole, canAdministerRole, useTenantAdministratorAccess } from '@/lib/staff-role'
import {
  INVOICE_STATUS_LABELS,
  billingBanner,
  billingPlanPrice,
  yen,
  type BillingInvoice,
  type BillingSummary,
} from '@/lib/hq-billing'
import { BILLING_PORTAL_FORBIDDEN, billingFailureMessage } from './billing-failure'
import BillingForbidden from './billing-forbidden'
import HqSettingsNavV8, { useHqSettingsFolderNav } from './settings-nav'
import styles from './billing.module.css'
import MusuboBilling from './musubo-billing'
import PriceGuide from './price-guide'
import { formatDate as polishFormatDate } from '@/lib/format'
import { emptyValue, EmptyCell } from '@/components/shared/empty-value'

type LoadStatus = 'loading' | 'ready' | 'error' | 'forbidden'
type BillingMetrics = Awaited<ReturnType<typeof fetchHqBillingMetrics>>['data']

/** 絵の言葉。まだ払われていない請求は「請求中」。 */
const INVOICE_WORDS: Record<string, string> = { ...INVOICE_STATUS_LABELS, open: '請求中' }

const TITLE = '請求'
const DESCRIPTION = '契約・お支払い方法・請求書を確かめ、解約もここからできます。変えられるのは、オーナーと管理者です。'
const subscribeSession = (listener: () => void) => {
  window.addEventListener(SESSION_SNAPSHOT_CHANGED, listener)
  return () => window.removeEventListener(SESSION_SNAPSHOT_CHANGED, listener)
}
const serverSession = () => null

/** store＝店の「設定」の中から開いた時。中身は統括の設定と同じで、左の列と戻り先だけが店の物になる。 */
export default function HqBillingV8() { return <BillingScreen place="hq" /> }

export function BillingScreen({ place }: { place: 'hq' | 'store' }) {
  return (
    <Suspense fallback={null}>
      <BillingInner place={place} />
    </Suspense>
  )
}

/** 支払い履歴の日付（絵は「2026/10/01」）。 */
function invoiceDate(iso: string): string {
  return polishFormatDate(iso, { style: 'list-day', fallback: '—' })
}

function BillingInner({ place }: { place: 'hq' | 'store' }) {
  // ★V8 上の帯のパンくずは「ホーム › 統括の設定 › 画面名」。
  usePageTitle('請求')
  usePageCrumbs([place === 'store' ? { label: '設定', href: '/settings/customer-look' } : { label: '統括の設定', href: '/hq/settings' }])
  const settingsNav = useHqSettingsFolderNav('billing')
  const params = useSearchParams()
  const router = useRouter()
  const checkoutResult = params.get('checkout')
  /* 役割はサーバ（/api/staff/me）から読む。手元の保存値は使わない。 */
  const role = useStaffRole() ?? ''
  const tenantWide = useTenantAdministratorAccess()
  const session = useSyncExternalStore(subscribeSession, readPermissionSessionSnapshot, serverSession)
  const readingImpersonation = session?.impersonation?.mode === 'read'
  const paymentDeniedReason = session?.impersonation ? '代理ログイン中はできません。お客さまのオーナーに頼んでください。' : undefined
  const canUsePortal = canAdministerRole(role) && !session?.impersonation
  const canManagePayment = canAdministerRole(role) && !readingImpersonation
  const canResumeLine = role === 'owner' && !readingImpersonation

  const [status, setStatus] = useState<LoadStatus>('loading')
  const [summary, setSummary] = useState<BillingSummary | null>(null)
  const [summaryError, setSummaryError] = useState<unknown>(null)
  const [metrics, setMetrics] = useState<BillingMetrics | null>(null)
  const [metricsLoading, setMetricsLoading] = useState(false)
  const [metricsFailed, setMetricsFailed] = useState(false)
  const [metricsAttempt, setMetricsAttempt] = useState(0)
  const [invoices, setInvoices] = useState<BillingInvoice[] | null>(null)
  /* 履歴だけの取得失敗は概要と分けて保持し、失敗を空配列 `[]` と混同しない。 */
  const [invoiceFailed, setInvoiceFailed] = useState(false)
  /* 履歴の 502（決済サービス不通）も決済サービス障害として案内するための保持値。 */
  const [invoiceError, setInvoiceError] = useState<unknown>(null)
  /* 続きの請求書の位置。無ければ、全部出している。 */
  const [invoicesAfter, setInvoicesAfter] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')

  const load = useCallback(async (reload = false) => {
    setStatus('loading')
    setSummaryError(null)
    setInvoiceFailed(false)
    setInvoiceError(null)
    try {
      const [summaryRes, invoiceRes] = await Promise.all([
        api.hqBilling.summary(reload ? { cache: 'reload' } : undefined, 'billing'),
        api.hqBilling.invoices().catch((caught: unknown) => {
          setInvoiceError(caught)
          return null
        }),
      ])
      if (!summaryRes.success) throw new Error(summaryRes.error)
      setSummary(summaryRes.data)
      setInvoices(invoiceRes?.success ? invoiceRes.data : null)
      setInvoicesAfter(invoiceRes?.success ? invoiceRes.nextAfter ?? null : null)
      setInvoiceFailed(!invoiceRes?.success)
      setStatus('ready')
    } catch (caught) {
      setSummaryError(caught)
      setStatus(isForbidden(caught) ? 'forbidden' : 'error')
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    let cancelled = false
    setMetrics(null)
    setMetricsFailed(false)
    if (!canAdministerRole(role)) {
      setMetricsLoading(false)
      return () => { cancelled = true }
    }
    setMetricsLoading(true)
    void fetchHqBillingMetrics().then((res) => {
      if (cancelled) return
      if (res.success) setMetrics(res.data)
      else setMetricsFailed(true)
    }).catch(() => {
      if (!cancelled) setMetricsFailed(true)
    }).finally(() => {
      if (!cancelled) setMetricsLoading(false)
    })
    return () => { cancelled = true }
  }, [role, metricsAttempt])

  // Checkout から戻った直後は Webhook がまだ届いていないことがある。少し待って読み直す。
  useEffect(() => {
    if (checkoutResult !== 'success') return
    const timer = setTimeout(() => void load(true), 4000)
    return () => clearTimeout(timer)
  }, [checkoutResult, load])

  const moreInvoices = async () => {
    if (!invoicesAfter || busy) return
    setBusy('invoices')
    setError('')
    try {
      const res = await api.hqBilling.invoices(invoicesAfter)
      if (!res.success) throw new Error(res.error)
      setInvoices((shown) => [...(shown ?? []), ...res.data])
      setInvoicesAfter(res.nextAfter ?? null)
    } catch {
      setError('続きの請求書を読み込めませんでした。もう一度お試しください。')
    } finally { setBusy(null) }
  }

  const portal = async () => {
    setBusy('portal')
    setError('')
    try {
      const res = await api.hqBilling.portal(place)
      if (!res.success) throw new Error(res.error)
      window.location.href = res.data.url
      return true
    } catch (caught) {
      setError(billingFailureMessage(caught, '支払い方法の管理画面の表示', BILLING_PORTAL_FORBIDDEN, { role, tenantWide, scope: 'hq' }))
      setBusy(null)
      return false
    }
  }

  const invoiceUnreachable = invoiceError instanceof ApiError && invoiceError.status === 502

  /*
   * 設定の画面はどれも「左に設定の列・右に中身」にそろえる（メンバーと同じ）。
   * 数の帯も右の中身の先頭に置き、左の列より上へ横いっぱいに張り出さない。
   */
  const metricsBand = status === 'ready' && canAdministerRole(role) ? (
    <KpiBand data-template-region="stats">
      <KpiCard title="今月の請求" value={metrics?.thisMonthBilledYen} valueText={metrics?.thisMonthBilledYen != null ? yen(metrics.thisMonthBilledYen) : undefined} unit="" detail={metricsLoading ? null : metricsFailed ? '読み込めませんでした' : metrics?.thisMonthBilledYen == null ? '今月の請求は未取得' : '保存済みの請求から集計'} loading={metricsLoading} onRetry={metricsFailed ? () => setMetricsAttempt((attempt) => attempt + 1) : undefined} />
      <KpiCard title="契約中" value={metrics?.contractCount} unit="契約" detail={metricsLoading ? null : metricsFailed ? '読み込めませんでした' : metrics?.activeAccountCount != null && metrics.trialCount != null ? `稼働中 ${metrics.activeAccountCount}・トライアル ${metrics.trialCount}` : '未取得'} help="統括単位の契約数です。LINEアカウントごとの契約数ではありません。稼働中とトライアルは、LINEアカウントの数です。" loading={metricsLoading} />
      <KpiCard title="未払い" value={metrics?.unpaidInvoiceCount} unit="件" detail={metricsLoading ? null : metricsFailed ? '読み込めませんでした' : metrics?.unpaidInvoiceCount == null ? '請求の記録は未取得' : '保存済みの請求から集計'} loading={metricsLoading} />
      <KpiCard title="次の請求日" value={null} valueText={metrics?.nextBillingAt ? polishFormatDate(metrics.nextBillingAt, { style: 'list-day' }) : undefined} unit="" detail={metricsLoading ? null : metricsFailed ? '読み込めませんでした' : metrics?.nextBillingAt ? '現在の契約の更新日' : '予定は未取得'} loading={metricsLoading} />
    </KpiBand>
  ) : null

  const showReadOnlyNotice = status === 'ready' && !summary?.newPricing && role !== 'staff' && !canManagePayment && !session?.impersonation
  const frame = (body: React.ReactNode, showLegacyMetrics = true) => place === 'store' ? (
    <SettingsPage readOnlyBand={showReadOnlyNotice ? 'hq' : undefined} readOnlyNeed="tenantWide" layout="narrow-nav" title={TITLE} help={DESCRIPTION} navigation={<SettingsInnerNav inline />}>{showLegacyMetrics ? metricsBand : null}{body}</SettingsPage>
  ) : (
    <ListPage boardId="JB8V1" contentSurface="board" readOnlyBand={showReadOnlyNotice ? 'hq' : undefined} readOnlyNeed="tenantWide" title={TITLE} help={DESCRIPTION} folders={<HqSettingsNavV8 active="billing" />} folderNav={settingsNav}>
      <PageContent>{showLegacyMetrics ? metricsBand : null}{body}</PageContent>
    </ListPage>
  )

  if (status === 'loading') return frame(<ListState permissionScope="hq" kind="loading" title="契約状況を読み込んでいます" />, false)
  // 担当者は見られない（権限表: 課金プランは担当者 不可。閲覧のみは閲覧できる）。
  if (status === 'forbidden' || role === 'staff') return frame(<BillingForbidden ask="hq" impersonating={readingImpersonation} />, false)
  if (summaryError instanceof ApiError && summaryError.status === 401) {
    return frame(
      <ListState
        permissionScope="hq"
        kind="error"
        title="ログインの状態を確認できませんでした"
        description="ログインの有効期限が切れた可能性があります。ログインし直すか、もう一度読み込んでください。"
        actionLayout="row"
        action={<>
          <Button href="/login" variant="primary">ログインし直す</Button>
          <Button type="button" variant="secondary" onClick={() => void load(true)}>もう一度読み込む</Button>
        </>}
      />,
      false,
    )
  }
  if (summaryError instanceof ApiError && (summaryError.status === 503 || summaryError.status === 404)) {
    return frame(
      <ListState
        permissionScope="hq"
        kind="error"
        title="契約と料金の設定をまだ確認できません"
        description="料金の設定がまだ完了していないか、契約状況を確認できない状態です。時間をおいて読み直すか、お問い合わせからご連絡ください。"
        actionLayout="row"
        action={<>
          <Button type="button" variant="secondary" onClick={() => void load(true)}>もう一度読み込む</Button>
          <Button href="/hq/support" variant="secondary">お問い合わせ</Button>
        </>}
      />,
      false,
    )
  }
  if (status === 'error' || !summary) {
    const sharedCopy = isForbiddenOrRateLimited(summaryError)
    return frame(
      <ListState
        permissionScope="hq"
        kind="error"
        error={summaryError ?? undefined}
        title={sharedCopy ? undefined : '契約状況を読み込めませんでした'}
        description={sharedCopy ? undefined : '通信の状態を確認して、もう一度お試しください。'}
        onRetry={() => void load(true)}
      />,
      false,
    )
  }

  if (summary.newPricing && role && !canAdministerRole(role)) return frame(<BillingForbidden ask="hq" impersonating={readingImpersonation} />, false)
  if (summary.newPricing) {
    return frame(<>
      {error ? <Notice tone="danger" message={error} /> : null}
      <MusuboBilling pricing={summary.newPricing} paymentFailure={summary.paymentFailure} invoices={invoices} invoiceFailed={invoiceFailed}
        invoiceError={invoiceError}
        onRetry={() => { if (params.get('payment')) router.replace(place === 'store' ? '/settings/billing' : '/hq/billing'); void load(true) }} portalAvailable={summary.portalAvailable}
        canManagePayment={canManagePayment} canUsePortal={canUsePortal} paymentDeniedReason={paymentDeniedReason} canEnd={canResumeLine} checking={params.get('payment') === 'checking'}
        onMoreInvoices={invoicesAfter ? () => { void moreInvoices() } : null} onPortal={() => { void portal() }} />
    </>, false)
  }

  const banner = billingBanner(summary)
  /* 契約が無い（無料期間・終了後）統括は、運営に続け方を聞く。課金の対象外と契約中には出さない。 */
  const needsContact = summary.state === 'trialing' || summary.state === 'trial_expired' || summary.state === 'canceled'

  return frame(
    <>
      {checkoutResult === 'success' ? (
        <Notice tone="info" message="お申し込みを受け付けました。決済の確認が済むと「契約中」に変わります（数秒〜1分ほどかかります）。" />
      ) : null}
      {checkoutResult === 'cancel' ? (
        <Notice tone="info" message="お申し込みを中止しました。" />
      ) : null}

      {banner.tone === 'info' ? (
        <p className={styles.contract} data-design="Status"><ContractText summary={summary} /></p>
      ) : (
        <div data-design="Status"><Notice tone={banner.tone} message={bannerSentence(banner.title, banner.body)} /></div>
      )}
      {summary.paymentFailure ? (
        <div className={styles.recoveryAction}>
          <PermissionGatedButton allowed={canUsePortal} deniedReason={paymentDeniedReason} need="tenantWide" onClick={() => router.push('/hq/billing/payment-recovery')}>
            未払いのお支払いを確認
          </PermissionGatedButton>
        </div>
      ) : null}

      {error ? <Notice tone="danger">{error}</Notice> : null}

      <PriceGuide />
      {summary.portalAvailable || needsContact ? (
        <div className={styles.recoveryAction}>
          {summary.portalAvailable ? (
            <PermissionGatedButton allowed={canUsePortal} deniedReason={paymentDeniedReason} need="tenantWide" onClick={() => void portal()} disabled={busy !== null} busy={busy === 'portal'} busyLabel="開いています…">
              <CreditCard aria-hidden="true" className={styles.buttonIcon} />支払い方法を管理
            </PermissionGatedButton>
          ) : null}
          {needsContact ? <Button onClick={() => router.push('/hq/support')}>お問い合わせ</Button> : null}
        </div>
      ) : null}

      <section className={styles.history} data-design="History">
        <h2 className={styles.historyTitle}>支払い履歴</h2>
        {invoiceFailed ? (
          isForbidden(invoiceError) ? (
            <BillingForbidden ask="hq" invoices />
          ) : (
            <ListState permissionScope="hq"
              kind="error"
              title={invoiceUnreachable ? '決済サービスにつながりませんでした' : '支払い履歴を読み込めませんでした'}
              description={invoiceUnreachable ? '少し待って、もう一度読み込んでください。' : undefined}
              error={invoiceError ?? undefined}
              onRetry={() => void load(true)}
            />
          )
        ) : invoices === null || invoices.length === 0 ? (
          <p className={styles.empty}>まだ支払いはありません。請求があると、ここに記録が並びます。</p>
        ) : (
          <DataTable label="支払い履歴" columnSizing="content" grid={{
            columns: 'var(--tpl-hq-col-date) minmax(0, 1fr) var(--tpl-hq-col-amount) var(--tpl-rt-col-130) max(var(--tpl-hq-col-receipt), var(--row-action-width, 0px))',
            padding: 'var(--tpl-hq-pay-row-pad)',
            headPadding: 'var(--tpl-hq-head-pad)',
            gap: 'var(--tpl-hq-col-gap)',
            bodyTextSize: 'var(--text-caption)',
            headTextSize: 'var(--text-micro)',
          }}>
            <thead><TableHeadRow>
              <Th>日付</Th>
              <Th grow>内容</Th>
              <Th align="right">金額</Th>
              <Th>状態</Th>
              <Th>領収書</Th>
            </TableHeadRow></thead>
            <tbody>{invoices.map((inv) => (
              <Tr key={inv.id}>
                <Td>{invoiceDate(inv.createdAt)}</Td>
                <Td grow><TruncatedText value={inv.description ?? inv.number ?? emptyValue('unknown')} /></Td>
                <Td align="right">{yen(inv.amountYen)}</Td>
                <Td>
                  <StatusBadge tone={inv.status === 'paid' ? 'success' : inv.status === 'open' || inv.status === 'draft' ? 'info' : 'neutral'}>{INVOICE_WORDS[inv.status ?? ''] ?? inv.status ?? emptyValue('unknown')}</StatusBadge>
                </Td>
                <Td align="right" data-list-action-cell>
                  {inv.hostedUrl ? (
                    <Button size="compact" external href={inv.hostedUrl}>
                      <Download aria-hidden="true" className={styles.buttonIcon} />領収書
                    </Button>
                  ) : (
                    <EmptyCell />
                  )}
                </Td>
              </Tr>
            ))}</tbody>
          </DataTable>
        )}
      </section>
    </>,
  )
}

/** 見出しと本文の間に句点を入れる。見出しが句点で終わっていれば重ねない。 */
function bannerSentence(title: string, body: string): string {
  return `${title}${/[。！？]$/u.test(title) ? '' : '。'}${body}`
}

/** 契約の帯（板の灰色の箱）。契約中は絵の文面、ほかは帯の文面をそのまま出す。 */
function ContractText({ summary }: { summary: BillingSummary }) {
  if (summary.state === 'active' && summary.planName) {
    const current = summary.plans.find((plan) => plan.current)
    const basis = summary.planInterval === 'year' ? '年払い' : summary.planInterval === 'month' ? '月払い' : null
    const price = current ? billingPlanPrice(current, summary.planInterval === 'year' ? 'year' : 'month') : null
    const amount = price ? ` ${yen(summary.planInterval === 'year' && price.yearlyYen !== null ? price.yearlyYen : price.monthlyYen)}` : ''
    return (
      <>
        <span>いまのプラン：{summary.planName}（{[basis, amount].filter(Boolean).join('')}）{summary.currentPeriodEndsLabel ? `・次回の更新日 ${summary.currentPeriodEndsLabel}` : ''}</span>
        <HelpTip label="お支払いの説明">支払い方法の変更と解約は、「支払い方法を管理」から開く画面で行います。</HelpTip>
      </>
    )
  }
  const banner = billingBanner(summary)
  return <>{bannerSentence(banner.title, banner.body)}</>
}
