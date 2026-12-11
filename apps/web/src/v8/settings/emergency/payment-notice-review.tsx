'use client'

/*
 * 運用状態 › 健全性チェックの「決済通知の要確認」。
 *
 * 試験モードの決済（Stripe）から届いた通知のうち、自動で処理できずに止まっている物を読むだけのカード。
 * 口は api.operations.stripeReviews（GET・オーナーと管理者だけ・100件ずつ続きを読む）。個人情報は口が返さない。
 * 支払いを反映する処理がまだ無いので、押せる再処理のボタンは置かない。行には、削除済みのお客さま宛は自動で処理しない理由、
 * それ以外は止まった原因と運用者の次の行動（Stripe の管理画面で確かめ、必要なら手で記録する）を出す。
 * 表の形と列幅は、同じ画面の「確かめていること」の表と同じ値を使う。
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { ApiResponse, StaffMember } from '@line-crm/shared'
import Button from '@/components/shared/button'
import Card, { CardHeader } from '@/components/shared/card'
import HelpTip from '@/components/shared/help-tip'
import ListState, { ListEmptyMessage, PRESETS } from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import StatusBadge from '@/components/shared/status-badge'
import TruncatedText from '@/components/shared/truncated-text'
import { GridTable, GridHeadRow, GridRow, GridCell, type GridTableDesign } from '@/components/shared/grid-table'
import { classifyApiFailure } from '@/components/shared/api-error-message'
import { api, type StripeReviewItem, type StripeReviewPage } from '@/lib/api'
import { formatCount, formatListDateTime, formatNumber, formatYen } from '@/lib/format'
import { canAdministerRole } from '@/lib/staff-role'
import { onlyWhenVisible } from '@/lib/visible-polling'
import screenStyles from './screen.module.css'
import styles from './payment-notice-review.module.css'

const REFRESH_MS = 5 * 60 * 1000

const TABLE_DESIGN: GridTableDesign = {
  columns: 'minmax(0, 1fr) var(--tpl-sb-hc-col-judge) var(--tpl-sb-hc-col-time) var(--tpl-sb-hc-col-how)',
  gap: 'var(--tpl-sb-ec-gap)',
  // 理由は説明の文で数行に折り返すので、行の高さを中身に合わせる（固定の高さだと下の行に重なる）。
  // 中身に合わせる行は rowPadding を左右にも使うため、左右は見出しの行・上の表と同じ --tpl-list-inset にそろえる。
  rowPadding: 'var(--polish-space-field) var(--tpl-list-inset)',
  rowHeight: 'auto',
  headPadding: 'var(--tpl-sb-ec-head-pad)',
  fontSize: 'var(--tpl-sb-band-text)',
  headFontSize: 'var(--tpl-sb-row-sub)',
  headLineHeight: 'var(--tpl-sb-row-sub-lh)',
  headBackground: 'var(--color-surface-pearl)',
}

const HELP = '試験モードの決済（Stripe）から届いた通知のうち、自動で処理できずに止まっているものです。自動で処理を続けている通知は出ません。オーナーと管理者が確認できます。'
const DENIED = '決済通知の要確認は、オーナーと管理者だけが確認できます。必要なときはオーナーか管理者に頼んでください。'
const EMPTY = '要確認はありません。自動で処理を続けている通知は、ここには出ません。'
/** 削除済み以外の行で、止まった原因の後に出す運用者の次の行動。種類（予約・月謝など）は口が返さないので決めつけない。 */
const NEXT_ACTION = 'Stripe の管理画面で支払いを確かめ、必要なら支払いを手で記録してください。'

const DELETED_REASON: Record<string, string> = {
  customer_deleted: '削除済みのお客さまのため自動では処理しません。',
  customer_deleted_unknown: '削除済みのお客さまのため自動では処理しません。削除の時点で処理が終わっていたかは分かりません。',
}

/** なぜ止まっているか。知らない理由は「最後まで進められなかった」にまとめ、コードをそのまま出さない。 */
const CAUSE: Record<string, string> = {
  stripe_binding_overdue: '30日たっても、この決済に対応する記録が見つかりません。',
  stripe_binding_mismatch: '対応する記録と、金額や相手などが合いません。',
  stripe_binding_scope_mismatch: '対応する店またはお客さまが、今は使えない状態です。',
  stripe_api_version_unsupported: '対応していない版の Stripe から届いた通知です。',
  stripe_event_type_unsupported: '対応していない種類の通知です。',
  review_required: '自動の処理を最後まで進められませんでした。',
}

const EVENT_LABEL: Record<string, string> = {
  'invoice.paid': '請求書の支払い完了',
  'invoice.payment_failed': '請求書の支払い失敗',
  'invoice.payment_action_required': '請求書の支払いに操作が必要',
  'invoice.voided': '請求書の取り消し',
  'invoice.finalized': '請求書の確定',
  'setup_intent.succeeded': '支払い方法の登録完了',
  'setup_intent.setup_failed': '支払い方法の登録失敗',
  'setup_intent.canceled': '支払い方法の登録取り消し',
  'checkout.session.completed': '決済ページの完了',
  'checkout.session.expired': '決済ページの期限切れ',
  'payment_intent.succeeded': '支払いの完了',
  'payment_intent.payment_failed': '支払いの失敗',
  'payment_intent.processing': '支払いの処理中',
  'payment_intent.canceled': '支払いの取り消し',
}

const KIND_LABEL: Record<string, string> = {
  invoice: '請求書の通知',
  setup_intent: '支払い方法の登録の通知',
  'checkout.session': '決済ページの通知',
  payment_intent: '支払いの通知',
}

const own = (table: Record<string, string>, key: string | null): string | undefined =>
  key !== null && Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined

export type PaymentReviewAccess = 'read' | 'denied' | 'unknown'

/** 口はオーナー・管理者だけに開く（閲覧のみでも読める）。スタッフ・閲覧専用の役割は 403 になる。 */
export function paymentReviewAccess(identity: Pick<StaffMember, 'role' | 'readOnly'> | null): PaymentReviewAccess {
  if (!identity) return 'unknown'
  return canAdministerRole(identity.role) ? 'read' : 'denied'
}

function kindText(item: StripeReviewItem): string {
  return own(EVENT_LABEL, item.eventType) ?? own(KIND_LABEL, item.objectKind) ?? '種類が分からない通知'
}

/** Stripe の金額は通貨の最小単位。円はそのまま、ほかの通貨は小数の桁に直す。 */
function amountText(amount: number | null, currency: string | null): string | null {
  if (amount === null) return null
  if (currency === null) return `${formatNumber(amount)}（通貨不明）`
  if (currency === 'jpy') return formatYen(amount)
  try {
    const format = new Intl.NumberFormat('ja-JP', { style: 'currency', currency: currency.toUpperCase() })
    return format.format(amount / 10 ** (format.resolvedOptions().maximumFractionDigits ?? 0))
  } catch {
    return `${formatNumber(amount)}（${currency.toUpperCase()}）`
  }
}

function isDeleted(item: StripeReviewItem): boolean {
  return own(DELETED_REASON, item.reason) !== undefined
}

function reasonText(item: StripeReviewItem): string {
  return own(DELETED_REASON, item.reason) ?? `${own(CAUSE, item.reason) ?? CAUSE.review_required}${NEXT_ACTION}`
}

type Loaded = { items: StripeReviewItem[]; hasMore: boolean; nextCursor: string | null }
type View = { status: 'loading' } | { status: 'failed'; error: unknown } | { status: 'ready'; page: Loaded }

/** 成功で形の合う応答だけを一覧にする。読めない応答を 0 件に見せない。 */
function readPage(response: ApiResponse<StripeReviewPage>): Loaded {
  if (!response.success || !response.data || !Array.isArray(response.data.items)) throw new Error('決済通知の要確認を読めませんでした。')
  const { items, hasMore, nextCursor } = response.data
  return { items, hasMore: hasMore === true, nextCursor: typeof nextCursor === 'string' && nextCursor ? nextCursor : null }
}

export function PaymentNoticeReviewCard({ accountId, access, refreshRequest = 0 }: {
  accountId: string | null
  access: PaymentReviewAccess
  /** 「いますぐ確かめる」を押した回数。増えたら読み直す。 */
  refreshRequest?: number
}) {
  if (!accountId) return null
  // アカウントを替えたら作り直し、前のアカウントの応答と続きの読み込みを捨てる。
  return <ReviewCard key={accountId} accountId={accountId} access={access} refreshRequest={refreshRequest} />
}

function ReviewCard({ accountId, access, refreshRequest }: { accountId: string; access: PaymentReviewAccess; refreshRequest: number }) {
  const titleId = useId()
  const [view, setView] = useState<View>({ status: 'loading' })
  const [loadingMore, setLoadingMore] = useState(false)
  const [moreFailed, setMoreFailed] = useState(false)
  const generation = useRef(0)
  const active = useRef(true)
  const moreLock = useRef(false)
  const loadedOnce = useRef(false)

  /** 最初の1ページを読む。silent のときは今の表示を残したまま差し替える。 */
  const load = useCallback(async (silent: boolean) => {
    const mine = ++generation.current
    moreLock.current = false
    setLoadingMore(false)
    setMoreFailed(false)
    if (!silent) setView({ status: 'loading' })
    try {
      const page = readPage(await api.operations.stripeReviews(accountId))
      if (!active.current || mine !== generation.current) return
      setView({ status: 'ready', page })
    } catch (error) {
      if (!active.current || mine !== generation.current) return
      setView({ status: 'failed', error })
    }
  }, [accountId])

  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
      generation.current += 1
    }
  }, [])

  useEffect(() => {
    if (access !== 'read') return
    void load(loadedOnce.current)
    loadedOnce.current = true
  }, [access, load, refreshRequest])

  useEffect(() => {
    if (access !== 'read') return
    const timer = window.setInterval(onlyWhenVisible(() => { void load(true) }), REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [access, load])

  const loadMore = async () => {
    if (view.status !== 'ready' || !view.page.nextCursor || moreLock.current) return
    const cursor = view.page.nextCursor
    const mine = generation.current
    moreLock.current = true
    setLoadingMore(true)
    setMoreFailed(false)
    try {
      const next = readPage(await api.operations.stripeReviews(accountId, cursor))
      if (!active.current || mine !== generation.current) return
      setView((current) => current.status === 'ready'
        ? { status: 'ready', page: { items: [...current.page.items, ...next.items], hasMore: next.hasMore, nextCursor: next.nextCursor } }
        : current)
    } catch {
      if (!active.current || mine !== generation.current) return
      setMoreFailed(true)
    } finally {
      if (mine === generation.current) {
        moreLock.current = false
        if (active.current) setLoadingMore(false)
      }
    }
  }

  const forbidden = access === 'denied' || (view.status === 'failed' && classifyApiFailure(view.error) === 'forbidden')
  const page = access === 'read' && view.status === 'ready' ? view.page : null
  const meta = page ? `試験モード・${formatCount(page.items.length, '件')}${page.hasMore ? '以上' : ''}` : '試験モード'

  return (
    <Card layout="vertical" overflow="hidden" contentPadding="0 0 var(--space-16)" gap="var(--space-8)" aria-labelledby={titleId}>
      <CardHeader titleId={titleId} title="決済通知の要確認" meta={meta} help={<HelpTip label="決済通知の要確認の説明">{HELP}</HelpTip>} />
      {forbidden ? (
        <div className={styles.body}><ListEmptyMessage>{DENIED}</ListEmptyMessage></div>
      ) : view.status === 'failed' ? (
        <div className={styles.body}>
          <ListState
            kind="error"
            error={view.error}
            title="決済通知の要確認を読み込めませんでした"
            description={classifyApiFailure(view.error) === 'rateLimited' ? undefined : PRESETS.error.description}
            onRetry={() => void load(false)}
          />
        </div>
      ) : !page ? (
        <div className={styles.body}><ListState kind="loading" title="決済通知の要確認を読み込んでいます" /></div>
      ) : page.items.length === 0 ? (
        <div className={styles.body}><ListEmptyMessage>{EMPTY}</ListEmptyMessage></div>
      ) : (
        <>
          <GridTable label="決済通知の要確認の一覧" framed={false} design={TABLE_DESIGN}>
            <div role="rowgroup">
              <GridHeadRow>
                <GridCell role="columnheader">通知</GridCell>
                <GridCell role="columnheader">状態</GridCell>
                <GridCell role="columnheader">発生日時</GridCell>
                <GridCell role="columnheader">理由</GridCell>
              </GridHeadRow>
            </div>
            <div role="rowgroup">
              {page.items.map((item, index) => {
                const kind = kindText(item)
                const detail = [amountText(item.amount, item.currency), item.paymentId ?? '決済IDなし'].filter(Boolean).join('・')
                return (
                  <GridRow key={`${item.paymentId ?? 'none'}-${item.occurredAt ?? 'unknown'}-${index}`}>
                    <GridCell role="cell" className={screenStyles.stack}>
                      <span className={screenStyles.main} title={kind}>{kind}</span>
                      <span className={screenStyles.sub}><TruncatedText value={detail} /></span>
                    </GridCell>
                    <GridCell role="cell" className={screenStyles.judge}>
                      {isDeleted(item) ? <StatusBadge tone="neutral">削除済み</StatusBadge> : <StatusBadge tone="caution">要確認</StatusBadge>}
                    </GridCell>
                    <GridCell role="cell"><TruncatedText value={item.occurredAt === null ? '—' : formatListDateTime(item.occurredAt * 1000)} /></GridCell>
                    <GridCell role="cell"><span className={styles.reason}>{reasonText(item)}</span></GridCell>
                  </GridRow>
                )
              })}
            </div>
          </GridTable>
          {page.hasMore && page.nextCursor ? (
            <div className={styles.more}>
              {moreFailed ? <Notice tone="danger" role="alert">続きを読み込めませんでした。時間をおいて、もう一度「続きを読み込む」を押してください。</Notice> : null}
              <Button variant="secondary" size="compact" type="button" onClick={() => void loadMore()} disabled={loadingMore} busy={loadingMore} busyLabel="読み込んでいます">続きを読み込む</Button>
            </div>
          ) : null}
        </>
      )}
    </Card>
  )
}
