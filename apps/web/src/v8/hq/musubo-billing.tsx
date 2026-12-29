'use client'

import { useState } from 'react'
import { Download } from 'lucide-react'
import Card from '@/components/shared/card'
import Button from '@/components/shared/button'
import PermissionGatedButton from '@/components/shared/permission-gated-button'
import Notice from '@/components/shared/notice'
import { notifyToast } from '@/components/shared/toast'
import StatusBadge from '@/components/shared/status-badge'
import { DataTable, TableHeadRow, Th, Tr, Td } from '@/components/shared/table'
import { EmptyCell } from '@/components/shared/empty-value'
import { INVOICE_STATUS_LABELS, type BillingInvoice, type BillingSummary } from '@/lib/hq-billing'
import { formatDate } from '@/lib/format'
import { formatYen } from '@line-crm/shared'
import styles from './musubo-billing.module.css'
import UnpaidCard from './unpaid-card'
import MusuboLineRemovalDialog from './musubo-line-removal-dialog'

type NewPricing = NonNullable<BillingSummary['newPricing']>

const longDate = (value: string | null | undefined): string => {
  const [year, month, day] = (value ?? '').slice(0, 10).split('-').map(Number)
  return year && month && day ? `${year}年${month}月${day}日` : '確認中'
}
const INVOICE_WORDS: Record<string, string> = { ...INVOICE_STATUS_LABELS, open: 'お支払い待ち' }

/** 設定の中の「請求」。契約 → お支払い方法 → 請求書 → 解約の順に、1枚で見せる。 */
export default function MusuboBilling({ pricing, paymentFailure = null, invoices, invoiceFailed, onRetry,
  portalAvailable, canManagePayment, onPortal }: {
  pricing: NewPricing
  paymentFailure?: BillingSummary['paymentFailure']
  invoices: BillingInvoice[] | null
  invoiceFailed: boolean
  onRetry: () => void
  portalAvailable: boolean
  canManagePayment: boolean
  onPortal: () => void
}) {
  const [removalLineId, setRemovalLineId] = useState<string | null>(null)
  const count = pricing.activeLines.length
  const interval = pricing.billingInterval === 'year' ? '年払い' : '月払い'
  const ending = pricing.terminationPhase === 'scheduled' || pricing.terminationPhase === 'ending'
  const ended = pricing.status === 'ended'
  const waiting = pricing.status === 'awaiting_first_line'
  const next = pricing.nextCharge
  return <div className={styles.page} data-design="MusuboBilling">
    {paymentFailure ? <UnpaidCard failure={paymentFailure} amountYen={pricing.unpaidYen ?? 0}
      card={pricing.card ? `•••• ${pricing.card.last4}` : null} canPay={canManagePayment} onChangeCard={onPortal}
      onPaid={() => { notifyToast('お支払いが完了しました。いつもどおり使えます。', { tone: 'success' }); onRetry() }} /> : null}
    {ending ? <Notice tone="info" action={<Button size="compact" href="/hq/billing/last-line-end">予約を確かめる</Button>}>
      {`${longDate(pricing.terminationEffectiveAt)}に利用を終了します。その前の日まで使えます。`}</Notice> : null}

    <Card as="section" layout="vertical" padding="default" gap="normal" aria-labelledby="billing-plan">
      <div className={styles.head}>
        <div>
          <h2 id="billing-plan" className={styles.title}>{ended ? 'ご利用は終了しています' : waiting ? 'まだLINEをつないでいません' : `LINEアカウント ${count}個・${interval}`}</h2>
          <p className={styles.muted}>{ended ? '請求書は、これからもここで確かめられます。'
            : waiting ? 'LINEをつなぐと無料期間が始まります。カードを登録しただけでは請求しません。'
              : pricing.status === 'trialing' ? `${longDate(pricing.trialLastFreeDate)}まで無料です。`
                : ending ? '新しい請求はありません。' : `${longDate(pricing.annualRenewal?.date ?? next?.date)}に自動で更新します。`}</p>
        </div>
        {canManagePayment && !ending ? <Button href={ended ? '/hq/billing/resume' : waiting ? '/hq/onboarding/card' : '/hq/billing/line-addition'}>
          {ended ? '利用を再開する' : waiting ? '利用を始める準備へ' : 'LINEを追加する'}</Button> : null}
      </div>
      {next && !ended && !ending ? <dl className={styles.rows}>
        <div className={styles.row}><dt>{pricing.status === 'trialing' ? '最初の請求' : '次の請求'}<span className={styles.muted}>{longDate(next.date)}</span></dt>
          <dd className={styles.amount}>{formatYen(next.amountYen)}<small>（税込）</small></dd></div>
        {next.lines.map((line) => <div className={styles.sub} key={line.label}><dt>{line.label}</dt><dd>{formatYen(line.amountYen)}</dd></div>)}
        {pricing.annualRenewal ? <div className={styles.row}><dt>年払いの更新<span className={styles.muted}>{longDate(pricing.annualRenewal.date)}</span></dt>
          <dd>{formatYen(pricing.annualRenewal.amountYen)}<small>（税込）</small></dd></div> : null}
      </dl> : null}
      {next && !ended && !ending ? <p className={styles.muted}>友だちの数などが変わると、金額も変わります。</p> : null}
    </Card>

    {count > 1 && !ended ? <section className={styles.block}>
      <h2 className={styles.heading}>つないでいるLINE</h2>
      <Card as="section"><ul className={styles.rows}>{pricing.activeLines.map((line) => {
        const reserved = pricing.lineRemoval?.lineAccountId === line.id
        return <li className={styles.row} key={line.id}><span className={styles.name}>{line.name}{reserved
          ? <span className={styles.muted}>{`${longDate(pricing.lineRemoval?.effectiveAt)}に終了します`}</span> : null}</span>
          {canManagePayment && !pricing.quoteId && !ending && (!pricing.lineRemoval || reserved)
            ? <Button type="button" size="compact" onClick={() => setRemovalLineId(line.id)}>{reserved ? '予約を確かめる' : 'このLINEを終了'}</Button> : null}</li>
      })}</ul></Card>
    </section> : null}

    <section className={styles.block}>
      <h2 className={styles.heading}>お支払い方法</h2>
      <Card as="section"><div className={styles.row}>
        {pricing.card ? <span className={styles.name}>{`${pricing.card.brand} •••• ${pricing.card.last4}`}
          <span className={styles.muted}>{`有効期限 ${String(pricing.card.expMonth).padStart(2, '0')}/${pricing.card.expYear}`}</span></span>
          : <span className={styles.name}>{pricing.card === null ? 'カードはまだ登録されていません' : 'カードを読み込めませんでした'}</span>}
        {portalAvailable ? <PermissionGatedButton allowed={canManagePayment} type="button" size="compact" onClick={onPortal}>カードを変更</PermissionGatedButton> : null}
      </div></Card>
      <p className={styles.muted}>カードの番号は、musubo には残りません。</p>
    </section>

    <section className={styles.block}>
      <h2 className={styles.heading}>請求書</h2>
      {invoiceFailed ? <div className={styles.muted}>請求書を読み込めませんでした。<Button type="button" variant="text" onClick={onRetry}>再読み込み</Button></div>
        : invoices?.length ? <><div className={styles.wide}><DataTable label="請求書" columnSizing="content" grid={{
          columns: 'var(--mp-invoice-columns)', padding: 'var(--tpl-hq-pay-row-pad)', headPadding: 'var(--tpl-hq-head-pad)',
          gap: 'var(--tpl-hq-col-gap)', bodyTextSize: 'var(--text-caption)', headTextSize: 'var(--text-micro)' }}>
          <thead><TableHeadRow><Th>日付</Th><Th grow>内容</Th><Th align="right">合計</Th><Th>状態</Th><Th>請求書</Th></TableHeadRow></thead>
          <tbody>{invoices.map((invoice) => <Tr key={invoice.id}>
            <Td>{formatDate(invoice.createdAt, { style: 'list-day', fallback: '—' })}</Td>
            <Td grow>{invoice.description ?? '利用料'}</Td>
            <Td align="right">{formatYen(invoice.amountYen)}</Td>
            <Td><StatusBadge tone={invoice.status === 'paid' ? 'success' : invoice.status === 'open' ? 'danger' : 'neutral'}>{INVOICE_WORDS[invoice.status ?? ''] ?? '確認中'}</StatusBadge></Td>
            <Td align="right" data-list-action-cell>{invoice.pdfUrl ? <Button size="compact" external href={invoice.pdfUrl} aria-label={`${formatDate(invoice.createdAt, { style: 'list-day', fallback: '' })}の請求書のPDF`}>
              <Download aria-hidden="true" size={16} />PDF</Button> : invoice.status === 'paid' ? <span className={styles.muted}>作成中</span> : <EmptyCell />}</Td>
          </Tr>)}</tbody></DataTable></div>
          <Card as="section" className={styles.narrow}><ul className={styles.rows}>{invoices.map((invoice) => <li className={styles.row} key={invoice.id}>
            <span className={styles.name}>{`${formatDate(invoice.createdAt, { style: 'list-day', fallback: '—' })}　${formatYen(invoice.amountYen)}`}<span className={styles.muted}>{invoice.description ?? '利用料'}</span></span>
            <span className={styles.side}>{invoice.status === 'paid' ? null : <StatusBadge tone={invoice.status === 'open' ? 'danger' : 'neutral'}>{INVOICE_WORDS[invoice.status ?? ''] ?? '確認中'}</StatusBadge>}
              {invoice.pdfUrl ? <Button size="compact" external href={invoice.pdfUrl} aria-label={`${formatDate(invoice.createdAt, { style: 'list-day', fallback: '' })}の請求書のPDF`}>PDF</Button> : null}</span>
          </li>)}</ul></Card></>
          : <Card as="section"><p className={styles.row}><span className={styles.muted}>まだ請求書はありません。請求すると、ここに並び、メールでもお知らせします。</span></p></Card>}
    </section>

    {!ended && !waiting && canManagePayment && !ending ? <section className={styles.block}>
      <h2 className={styles.heading}>解約</h2>
      <Card as="section"><div className={styles.row}>
        <span className={styles.name}>musubo の利用を終了する<span className={styles.muted}>{pricing.status === 'trialing' ? '無料期間のうちに終了すると、料金はかかりません。' : '終了する日を、次の画面で選べます。'}</span></span>
        <Button size="compact" variant="danger-outline" href="/hq/billing/last-line-end">解約</Button>
      </div></Card>
    </section> : null}
    {removalLineId && <MusuboLineRemovalDialog lineId={removalLineId} activeCount={count}
      onClose={() => setRemovalLineId(null)} onChanged={onRetry} />}
  </div>
}
