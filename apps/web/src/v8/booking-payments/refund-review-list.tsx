'use client'

import { useEffect, useRef, useState } from 'react'
import TextLink from '@/components/shared/text-link'
import { CONFIGURED_CONTACT_URL } from '@/lib/auth-email'
import Button, { ButtonRow } from '@/components/shared/button'
import PermissionGatedButton from '@/components/shared/permission-gated-button'
import { ApiError } from '@/lib/api'
import Card from '@/components/shared/card'
import Dialog from '@/components/shared/dialog'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import SectionHeader from '@/components/shared/section-header'
import TruncatedText from '@/components/shared/truncated-text'
import { DataTable, TableHeadRow, Td, Th, Tr } from '@/components/shared/table'
import { bookingPaymentAdminApi, type PaymentRefundReview } from '@/lib/api/helpers/booking-payment-admin'
import { formatNumber, formatYen } from '@/lib/format'
import styles from './payments.module.css'

type Load = { accountId: string } & (
  { state: 'loading' } | { state: 'error' } | { state: 'forbidden' } | { state: 'ready'; items: PaymentRefundReview[]; total: number }
)
const amountLabel = (amount: number, currency: string) => !currency?.trim() ? '—'
  : currency.toUpperCase() === 'JPY' ? formatYen(amount) : `${formatNumber(amount)} ${currency.toUpperCase()}`

/** 表示・手順・読取のみ。返金APIや状態更新を呼ばない。 */
export default function RefundReviewList({ accountId, canEdit, refreshRevision = 0 }: { accountId: string; canEdit: boolean; refreshRevision?: number }) {
  const inFlight = useRef(false)
  const [revision, setRevision] = useState(0)
  const [guide, setGuide] = useState(false)
  const [load, setLoad] = useState<Load>({ accountId, state: 'loading' })
  useEffect(() => {
    let alive = true
    inFlight.current = true
    setGuide(false)
    setLoad({ accountId, state: 'loading' })
    void bookingPaymentAdminApi.refundReviews(accountId).then(response => {
      if (!response?.success || !Array.isArray(response.data?.items)) throw new Error('invalid_response')
      if (alive) setLoad({ accountId, state: 'ready', items: response.data.items, total: response.data.total ?? response.data.items.length })
    }).catch(cause => { if (alive) setLoad({ accountId, state: cause instanceof ApiError && cause.status === 403 ? 'forbidden' : 'error' }) })
      .finally(() => { if (alive) inFlight.current = false })
    return () => { alive = false }
  }, [accountId, revision, refreshRevision])
  const current = load.accountId === accountId ? load : { accountId, state: 'loading' as const }
  const reload = () => {
    if (inFlight.current) return
    inFlight.current = true
    setGuide(false)
    setLoad({ accountId, state: 'loading' })
    setRevision(value => value + 1)
  }
  return <section className={styles.records} aria-label="返金の要対応一覧">
    <SectionHeader title="返金の要対応"
      description="お客さまの情報を削除した後、自動で返金できなかった支払いです。通常の検索条件とは別に、古い順に100件まで表示します。"
      actions={<ButtonRow>
        {current.state === 'ready' && current.items.length > 0 ? <PermissionGatedButton allowed={canEdit}
          onClick={() => setGuide(true)}>返金についてのご案内</PermissionGatedButton> : null}
        <Button disabled={current.state === 'loading'} onClick={reload}>要対応を読み直す</Button>
      </ButtonRow>} />
    {current.state === 'loading' ? <ListState kind="loading" title="返金の要対応を読み込んでいます" />
      : current.state === 'forbidden' ? <ListState kind="forbidden" onRetry={reload} />
      : current.state === 'error' ? <ListState kind="error" title="返金の要対応を表示できませんでした" onRetry={reload} />
        : current.items.length === 0 ? <ListState kind="empty" title="返金の要対応はありません" description="読み込んだ記録に、確認が必要な返金はありません。" />
          : <>
            <p className={styles.minor}>全体 {formatNumber(current.total)}件{current.total > 100 ? '（古い順に100件を表示）' : ''}</p>
            <Notice tone="warn">返金はまだ確認できていません。Stripeの画面で直接返金せず、musuboの運営にお問い合わせください。この一覧から自動で返金をやり直すことはありません。</Notice>
            <Card overflow="hidden"><DataTable aria-label="返金の要対応" columnSizing="content">
              <thead><TableHeadRow><Th grow truncate>支払いID</Th><Th align="right" truncate>支払い金額</Th><Th align="right" truncate>返金済み</Th><Th truncate>確認が必要な理由</Th></TableHeadRow></thead>
              <tbody>{current.items.map(item => <Tr key={item.paymentId}>
                <Td grow><TruncatedText value={item.paymentId} /></Td>
                <Td align="right">{amountLabel(item.amount, item.currency)}</Td>
                <Td align="right">{amountLabel(item.refundedAmount, item.currency)}</Td>
                <Td>匿名化後、自動で返金できなかった</Td>
              </Tr>)}</tbody>
            </DataTable></Card>
          </>}
    <Dialog open={guide && canEdit && current.state === 'ready'} title="返金についてのご案内" cancelLabel="閉じる" onCancel={() => setGuide(false)}>
      <p className={styles.minor}>この支払いは自動で返金できません。Stripeの画面で直接返金せず、musuboの運営にお問い合わせください。</p>
      {CONFIGURED_CONTACT_URL ? <TextLink href={CONFIGURED_CONTACT_URL} external>お問い合わせ</TextLink> : null}
    </Dialog>
  </section>
}
