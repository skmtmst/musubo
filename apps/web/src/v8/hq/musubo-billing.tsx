'use client'

import { useState } from 'react'
import { Download } from 'lucide-react'
import Card from '@/components/shared/card'
import Button from '@/components/shared/button'
import PermissionGatedButton from '@/components/shared/permission-gated-button'
import ListState from '@/components/shared/list-state'
import BillingForbidden from './billing-forbidden'
import { isForbidden, isForbiddenOrRateLimited } from '@/components/shared/api-error-message'
import { ApiError } from '@/lib/api'
import Notice from '@/components/shared/notice'
import { notifyToast } from '@/components/shared/toast'
import StatusBadge from '@/components/shared/status-badge'
import { DataTable, TableHeadRow, Th, Tr, Td } from '@/components/shared/table'
import { EmptyCell } from '@/components/shared/empty-value'
import { INVOICE_STATUS_LABELS, type BillingInvoice, type BillingSummary } from '@/lib/hq-billing'
import { formatYen } from '@line-crm/shared'
import styles from './musubo-billing.module.css'
import UnpaidCard from './unpaid-card'
import MusuboLineRemovalDialog from './musubo-line-removal-dialog'

type NewPricing = NonNullable<BillingSummary['newPricing']>

const longDate = (value: string | null | undefined): string => {
  const [year, month, day] = (value ?? '').slice(0, 10).split('-').map(Number)
  return year && month && day ? `${year}年${month}月${day}日` : '確認中'
}
/** 請求書は何年分も並ぶので、いつも年から出す。 */
const slashDate = (value: string): string => new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value))
const refundWord = (invoice: BillingInvoice): string | null => !invoice.refundedYen ? null
  : invoice.refundedYen >= invoice.amountYen ? '返金済み' : `${formatYen(invoice.refundedYen)}を返金`
const INVOICE_WORDS: Record<string, string> = { ...INVOICE_STATUS_LABELS, open: 'お支払い待ち' }

/** 設定の中の「請求」。契約 → お支払い方法 → 請求書 → 解約の順に、1枚で見せる。 */
export default function MusuboBilling({ pricing, paymentFailure = null, invoices, invoiceFailed, invoiceError, onRetry,
  portalAvailable, canManagePayment, canUsePortal = canManagePayment, paymentDeniedReason, canEnd = canManagePayment, checking = false, onMoreInvoices = null, onPortal }: {
  pricing: NewPricing
  paymentFailure?: BillingSummary['paymentFailure']
  invoices: BillingInvoice[] | null
  invoiceError?: unknown
  invoiceFailed: boolean
  onRetry: () => void
  portalAvailable: boolean
  canUsePortal?: boolean
  paymentDeniedReason?: string
  canManagePayment: boolean
  /** 解約・LINEを減らす・再開は、オーナーだけ。 */
  canEnd?: boolean
  checking?: boolean
  /** まだ出していない請求書がある時だけ。 */
  onMoreInvoices?: (() => void) | null
  onPortal: () => void
}) {
  const [removalLineId, setRemovalLineId] = useState<string | null>(null)
  const count = pricing.activeLines.length
  const interval = pricing.billingInterval === 'year' ? '年払い' : '月払い'
  const ending = pricing.terminationPhase === 'scheduled' || pricing.terminationPhase === 'ending'
  const ended = pricing.status === 'ended'
  const waiting = pricing.status === 'awaiting_first_line'
  const next = pricing.nextCharge
  const unpaid = paymentFailure !== null
  const stopped = paymentFailure?.state === 'suspended'
  return <div className={styles.page} data-design="MusuboBilling">
    {paymentFailure ? <UnpaidCard failure={paymentFailure} amountYen={pricing.unpaidYen ?? 0}
      count={pricing.unpaidCount} restart={pricing.restartCharge} card={pricing.card ? `${pricing.card.brand} •••• ${pricing.card.last4}` : null} canPay={canUsePortal} deniedReason={paymentDeniedReason} ended={ended} checking={checking} onChangeCard={onPortal}
      onPaid={() => { notifyToast(ended ? 'お支払いが完了しました。' : 'お支払いが完了しました。いつもどおり使えます。', { tone: 'success' }); onRetry() }} onReload={onRetry} /> : null}
    {ending ? <Notice tone="info" action={<PermissionGatedButton allowed={canEnd} need="owner" size="compact" href="/hq/billing/last-line-end">予約を確かめる</PermissionGatedButton>}>
      {`${longDate(pricing.terminationEffectiveAt)}に解約します。その前の日まで使えます。`}</Notice> : null}

    <Card as="section" layout="vertical" padding="default" gap="normal" aria-labelledby="billing-plan">
      <div className={styles.head}>
        <div>
          <h2 id="billing-plan" className={styles.title}>{ended ? '解約しました' : waiting ? 'まだLINEをつないでいません' : `LINEアカウント ${count}個・${interval}`}</h2>
          <p className={styles.muted}>{ended ? '請求書は、これからもここで確かめられます。'
            : waiting ? 'LINEをつなぐと無料期間が始まります。カードを登録しただけでは請求しません。'
              : pricing.status === 'trialing' ? `${longDate(pricing.trialLastFreeDate)}まで無料です。`
                : ending ? '新しい請求はありません。' : stopped ? '止まっている間は、新しい請求をしません。' : `${longDate(pricing.annualRenewal?.date ?? next?.date)}に自動で更新します。`}</p>
        </div>
        {ending || unpaid ? null : ended
          ? <PermissionGatedButton allowed={canEnd} need="owner" href="/hq/billing/resume">利用を再開する</PermissionGatedButton>
          : <PermissionGatedButton allowed={canManagePayment} need="tenantWide" href={waiting ? '/hq/onboarding/card' : '/hq/billing/line-addition'}>{waiting ? '利用を始める準備へ' : 'LINEを追加する'}</PermissionGatedButton>}
      </div>
      {next && !ended && !ending && !stopped ? <dl className={styles.rows}>
        <div className={styles.row}><dt>{pricing.status === 'trialing' ? '最初の請求' : '次の請求'}<span className={styles.muted}>{longDate(next.date)}</span></dt>
          <dd className={styles.amount}>{formatYen(next.amountYen)}<small>（税込）</small></dd></div>
        {next.lines.map((line) => <div className={styles.sub} key={line.label}><dt>{line.label}{line.note ? <span className={styles.muted}>{line.note}</span> : null}</dt><dd>{line.amountYen < 0 ? `−${formatYen(-line.amountYen)}` : formatYen(line.amountYen)}</dd></div>)}
        {pricing.annualRenewal ? <div className={styles.row}><dt>年払いの更新<span className={styles.muted}>{longDate(pricing.annualRenewal.date)}</span></dt>
          <dd>{formatYen(pricing.annualRenewal.amountYen)}<small>（税込）</small></dd></div> : null}
      </dl> : null}
      {next && !ended && !ending && !stopped ? <p className={styles.muted}>友だちの数などが変わると、金額も変わります。</p> : null}
    </Card>

    {count > 1 && !ended ? <section className={styles.block}>
      <h2 className={styles.heading}>つないでいるLINE</h2>
      <Card as="section"><ul className={styles.rows}>{pricing.activeLines.map((line) => {
        const reserved = pricing.lineRemoval?.lineAccountId === line.id
        return <li className={styles.row} key={line.id}><span className={styles.name}>{line.name}{reserved
          ? <span className={styles.muted}>{`${longDate(pricing.lineRemoval?.effectiveAt)}に終了します`}</span> : null}</span>
          {!pricing.quoteId && !ending && !unpaid && (!pricing.lineRemoval || reserved)
            ? <PermissionGatedButton allowed={canEnd} need="owner" type="button" size="compact" onClick={() => setRemovalLineId(line.id)}>{reserved ? '予約を確かめる' : 'このLINEを終了'}</PermissionGatedButton> : null}</li>
      })}</ul></Card>
      {pricing.quoteId ? <p className={styles.muted}>LINEを減らす時は、お問い合わせください。</p>
        : unpaid ? <p className={styles.muted}>LINEの追加と終了は、お支払いの後にできます。</p> : null}
    </section> : null}

    <section className={styles.block}>
      <h2 className={styles.heading}>お支払い方法</h2>
      <Card as="section"><div className={styles.row}>
        {pricing.card ? <span className={styles.name}>{`${pricing.card.brand} •••• ${pricing.card.last4}`}
          <span className={styles.muted}>{`有効期限 ${String(pricing.card.expMonth).padStart(2, '0')}/${pricing.card.expYear}`}</span></span>
          : <span className={styles.name}>{pricing.card === null ? 'カードはまだ登録されていません' : 'カードを読み込めませんでした'}</span>}
        {portalAvailable ? <PermissionGatedButton allowed={canUsePortal} deniedReason={paymentDeniedReason} need="tenantWide" type="button" size="compact" onClick={onPortal}>{pricing.card === null ? 'カードを登録' : 'カードを変更'}</PermissionGatedButton> : null}
      </div></Card>
      <p className={styles.muted}>カードの番号は、musubo には残りません。</p>
    </section>

    <section className={styles.block}>
      <h2 className={styles.heading}>請求書</h2>
      {invoiceFailed ? (isForbidden(invoiceError) ? <BillingForbidden ask="hq" invoices /> : <ListState permissionScope="hq" kind="error"
        title={invoiceError instanceof ApiError && invoiceError.status === 502 ? '決済サービスにつながりませんでした' : isForbiddenOrRateLimited(invoiceError) ? undefined : '請求書を読み込めませんでした'}
        description={isForbiddenOrRateLimited(invoiceError) ? undefined : '通信の状態を確認して、もう一度お試しください。'} error={invoiceError} onRetry={onRetry} />)
        : invoices?.length ? <><div className={styles.wide}><DataTable label="請求書" columnSizing="content" grid={{
          columns: 'var(--mp-invoice-columns)', padding: 'var(--tpl-hq-pay-row-pad)', headPadding: 'var(--tpl-hq-head-pad)',
          gap: 'var(--tpl-hq-col-gap)', bodyTextSize: 'var(--text-caption)', headTextSize: 'var(--text-micro)' }}>
          <thead><TableHeadRow><Th>日付</Th><Th grow>内容</Th><Th align="right">合計</Th><Th>状態</Th><Th>請求書</Th></TableHeadRow></thead>
          <tbody>{invoices.map((invoice) => <Tr key={invoice.id}>
            <Td>{slashDate(invoice.createdAt)}</Td>
            <Td grow>{invoice.description ?? '利用料'}</Td>
            <Td align="right">{formatYen(invoice.amountYen)}</Td>
            <Td><StatusBadge tone={invoice.refundedYen ? 'neutral' : invoice.status === 'paid' ? 'success' : invoice.status === 'open' ? 'danger' : 'neutral'}>{refundWord(invoice) ?? INVOICE_WORDS[invoice.status ?? ''] ?? '確認中'}</StatusBadge></Td>
            <Td align="right" data-list-action-cell>{invoice.pdfUrl ? <Button size="compact" external href={invoice.pdfUrl} aria-label={`${slashDate(invoice.createdAt)}の請求書のPDF`}>
              <Download aria-hidden="true" size={16} />PDF</Button> : invoice.status === 'paid' ? <span className={styles.muted}>作成中</span> : <EmptyCell />}</Td>
          </Tr>)}</tbody></DataTable></div>
          <Card as="section" className={styles.narrow}><ul className={styles.rows}>{invoices.map((invoice) => <li className={styles.row} key={invoice.id}>
            <span className={styles.name}>{`${slashDate(invoice.createdAt)}　${formatYen(invoice.amountYen)}`}<span className={styles.muted}>{invoice.description ?? '利用料'}</span></span>
            <span className={styles.side}>{invoice.status === 'paid' && !invoice.refundedYen ? null : <StatusBadge tone={invoice.status === 'open' ? 'danger' : 'neutral'}>{refundWord(invoice) ?? INVOICE_WORDS[invoice.status ?? ''] ?? '確認中'}</StatusBadge>}
              {invoice.pdfUrl ? <Button size="compact" external href={invoice.pdfUrl} aria-label={`${slashDate(invoice.createdAt)}の請求書のPDF`}>PDF</Button> : invoice.status === 'paid' ? <span className={styles.muted}>作成中</span> : null}</span>
          </li>)}</ul></Card>
          {onMoreInvoices ? <div><Button type="button" size="compact" onClick={onMoreInvoices}>続きを読み込む</Button></div> : null}</>
          : <Card as="section"><p className={styles.row}><span className={styles.muted}>まだ請求書はありません。請求すると、ここに並び、メールでもお知らせします。</span></p></Card>}
    </section>

    {!ended && !waiting && !ending ? <section className={styles.block}>
      <h2 className={styles.heading}>解約</h2>
      <Card as="section"><div className={styles.row}>
        <span className={styles.name}>musubo を解約する<span className={styles.muted}>{!canEnd ? '解約は、オーナーだけができます。オーナーに頼んでください。'
          : pricing.status === 'trialing' ? '無料期間のうちに解約すると、料金はかかりません。'
            : count > 1 ? `LINE ${count}個を、まとめて終わりにします。終わる日を、次の画面で選べます。` : '終わる日を、次の画面で選べます。'}</span></span>
        <PermissionGatedButton allowed={canEnd} need="owner" size="compact" variant="danger-outline" href="/hq/billing/last-line-end">解約</PermissionGatedButton>
      </div></Card>
    </section> : null}
    {removalLineId && <MusuboLineRemovalDialog lineId={removalLineId} activeCount={count}
      onClose={() => setRemovalLineId(null)} onChanged={onRetry} />}
  </div>
}
