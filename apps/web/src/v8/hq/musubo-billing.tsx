'use client'

import { useState } from 'react'
import Card from '@/components/shared/card'
import ListState from '@/components/shared/list-state'
import PermissionGatedButton from '@/components/shared/permission-gated-button'
import Notice from '@/components/shared/notice'
import TextLink from '@/components/shared/text-link'
import KpiBand from '@/components/shared/kpi-band'
import KpiCard from '@/components/shared/kpi-card'
import { isForbidden, isForbiddenOrRateLimited } from '@/components/shared/api-error-message'
import { ApiError } from '@/lib/api'
import type { BillingInvoice, BillingSummary } from '@/lib/hq-billing'
import { formatYen } from '@line-crm/shared'
import BillingForbidden from './billing-forbidden'
import styles from './musubo-billing.module.css'
import MusuboLineRemovalDialog from './musubo-line-removal-dialog'

type NewPricing = NonNullable<BillingSummary['newPricing']>

function shortDate(value: string | null): string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return '確認中'
  const [, month, day] = value.split('-')
  return `${Number(month)}月${Number(day)}日`
}

function statusMessage(pricing: NewPricing): string {
  if (pricing.terminationPhase === 'scheduled') return '最後のLINEの利用終了を予約しています。終了予定日は手続き画面で確認・変更できます。'
  if (pricing.terminationPhase === 'ending') return '最後のLINEの利用終了を確認しています。手続き画面で現在の状態を確認できます。'
  switch (pricing.status) {
    case 'awaiting_first_line': return 'LINEを接続すると無料期間が始まります。クレジットカード登録だけでは請求されません。'
    case 'trialing': return `無料体験中です。無料期間は${shortDate(pricing.trialLastFreeDate)}までです。`
    case 'active': return 'LINEアカウントを利用中です。現在の利用状況を確認できます。'
    case 'past_due': return 'お支払いを確認しています。カード情報と未払い請求を確認してください。'
    case 'ended': return 'LINEの利用を終了しています。請求履歴は引き続き確認できます。'
  }
}

export default function MusuboBilling({ pricing, invoices, invoiceFailed, invoiceError, onRetry,
  portalAvailable, canManagePayment, canResumeLine = false, onPortal }: {
  pricing: NewPricing
  invoices: BillingInvoice[] | null
  invoiceFailed: boolean
  invoiceError?: unknown
  onRetry: () => void
  portalAvailable: boolean
  canManagePayment: boolean
  canResumeLine?: boolean
  onPortal: () => void
}) {
  const [removalLineId, setRemovalLineId] = useState<string | null>(null)
  const openInvoices = invoices?.filter((invoice) => invoice.status === 'open').length ?? null
  const firstCharge = pricing.status === 'awaiting_first_line' ? 'LINE接続後に確定'
    : shortDate(pricing.firstChargeDate)
  const invoiceUnreachable = invoiceError instanceof ApiError && invoiceError.status === 502
  const invoiceSharedCopy = isForbiddenOrRateLimited(invoiceError)
  return <div className={styles.page} data-design="MusuboBilling">
    <KpiBand appearance="cards" maxColumns={4}>
      <KpiCard title="今月の請求" value={null} valueText={pricing.status === 'trialing' ? '¥0' : '確認中'} unit="" detail="" />
      <KpiCard title="有効なLINE" value={pricing.activeLines.length} unit="個" detail="" />
      <KpiCard title="未払い" value={openInvoices} valueText={openInvoices === null ? '確認中' : undefined} unit="件" detail="" />
      <KpiCard title="初回請求日" value={null} valueText={firstCharge} unit="" detail="" />
    </KpiBand>
    <Notice tone={pricing.status === 'past_due' ? 'danger' : 'info'} message={statusMessage(pricing)} />
    <h2 className={styles.heading}>現在の利用と次の請求</h2>
    <div className={styles.columns}>
      <Card as="section" layout="vertical" padding="default" gap="normal">
        <div className={styles.cardHead}><h3>有効なLINEアカウント</h3><strong>{pricing.activeLines.length}個</strong></div>
        {pricing.activeLines.length ? <ul className={styles.lineList}>{pricing.activeLines.map((line) =>
          <li className={styles.lineRow} key={line.id}><span className={styles.itemName}>{line.name}</span><span className={styles.lineActions}>
            <span className={styles.active}>{pricing.lineRemoval?.lineAccountId === line.id
              ? '利用終了予約中' : '利用中'}</span>
            {pricing.activeLines.length === 2 && !pricing.quoteId
              && (!pricing.lineRemoval || pricing.lineRemoval.lineAccountId === line.id)
              ? <PermissionGatedButton allowed={canResumeLine} need="owner" type="button" variant="text" onClick={() => setRemovalLineId(line.id)}>
                {pricing.lineRemoval ? '予約を確認' : '利用を終了'}</PermissionGatedButton> : null}
          </span></li>)}</ul>
          : <p className={styles.muted}>まだLINEは接続されていません。</p>}
        {pricing.status !== 'ended' ? <div className={styles.actions}>
          {pricing.terminationPhase === 'scheduled' || pricing.terminationPhase === 'ending'
            ? <PermissionGatedButton allowed={canResumeLine} need="owner" variant="secondary" href="/hq/billing/last-line-end">利用終了の状況を確認</PermissionGatedButton>
            : <>
          <PermissionGatedButton allowed={canManagePayment} need="tenantWide" href={pricing.status === 'awaiting_first_line' ? '/hq/onboarding/card' : '/hq/billing/line-addition'}>
            {pricing.status === 'awaiting_first_line' ? '利用開始の準備へ' : 'LINEを追加する'}
          </PermissionGatedButton>
          {pricing.activeLines.length === 1 && <PermissionGatedButton allowed={canResumeLine} need="owner" variant="secondary" href="/hq/billing/last-line-end">最後のLINEの利用を終了する</PermissionGatedButton>}
          </>}
        </div> : null}
        {pricing.status === 'ended' ? <div className={styles.actions}>
          <PermissionGatedButton allowed={canResumeLine} need="owner" href="/hq/billing/resume">LINEの利用を再開する</PermissionGatedButton>
        </div> : null}
      </Card>
      <Card as="section" layout="vertical" padding="default" gap="normal">
        <div className={styles.cardHead}><h3>次回のお支払い予定料金</h3></div>
        {pricing.contractedCore ? <>
          <p className={styles.amount}>{formatYen(pricing.contractedCore.amountYen)}<small>／{pricing.contractedCore.interval === 'year' ? '年' : '月'}（税込・LINE基本料金）</small></p>
          <p className={styles.muted}>契約枠{pricing.contractedCore.lineCapacity}個分の基本料金です。接続数が少なくても無料期間終了後に請求します。オプションは実際の利用で別に計算します。</p>
        </> : pricing.estimatedPrice ? <>
          {pricing.billingInterval === 'month' ? <p className={styles.amount}>{formatYen(pricing.estimatedPrice.monthlyTotalYen)}<small>／月（税込）</small></p>
            : <><p className={styles.amount}>{formatYen(pricing.estimatedPrice.annualLineChargeYen)}<small>／年（税込・LINE基本料金）</small></p>
              <p className={styles.option}>オプション {formatYen(pricing.estimatedPrice.optionsMonthlyYen)}／月（税込）</p></>}
          <p className={styles.muted}>申込時の友だち数による概算です。確定額は接続後に確認できます。</p>
        </> : <p className={styles.muted}>接続するLINEと料金条件が確定すると表示されます。</p>}
        {pricing.firstChargeDate ? <p className={styles.date}>初回請求予定日：{shortDate(pricing.firstChargeDate)}</p> : null}
        {portalAvailable ? <PermissionGatedButton allowed={canManagePayment} need="tenantWide" type="button" variant="text" onClick={onPortal}>カード情報を確認・変更 →</PermissionGatedButton> : null}
      </Card>
    </div>
    <section className={styles.history}>
      <h2 className={styles.heading}>支払い履歴</h2>
      {invoiceFailed ? (
        isForbidden(invoiceError) ? (
          <BillingForbidden ask="hq" />
        ) : (
          <ListState
            permissionScope="hq"
            kind="error"
            title={invoiceUnreachable ? '決済サービスにつながりませんでした' : invoiceSharedCopy ? undefined : '支払い履歴を読み込めませんでした'}
            description={invoiceUnreachable ? '少し待って、もう一度読み込んでください。' : invoiceSharedCopy ? undefined : '通信の状態を確認して、もう一度お試しください。'}
            error={invoiceError ?? undefined}
            onRetry={onRetry}
          />
        )
      )
        : invoices?.length ? <ul className={styles.invoiceList}>{invoices.map((invoice) =>
          <li className={styles.invoiceRow} key={invoice.id}><span className={styles.itemName}>{invoice.description ?? invoice.number ?? '請求'}</span>
            <strong>{formatYen(invoice.amountYen)}</strong>
            {invoice.hostedUrl ? <TextLink external href={invoice.hostedUrl}>明細を見る</TextLink> : null}</li>)}</ul>
          : <p className={styles.muted}>まだお支払いはありません。</p>}
    </section>
    {removalLineId && <MusuboLineRemovalDialog lineId={removalLineId}
      onClose={() => setRemovalLineId(null)} onChanged={onRetry} />}
  </div>
}
