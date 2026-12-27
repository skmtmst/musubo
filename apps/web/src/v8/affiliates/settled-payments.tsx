'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { DetailSectionTitle } from '@/components/shared/detail-content'
import { describeApiFailure } from '@/components/shared/api-error-message'
import Button from '@/components/shared/button'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import Drawer from '@/components/shared/drawer'
import ListState, { ListEmptyMessage } from '@/components/shared/list-state'
import StatusBadge from '@/components/shared/status-badge'
import Notice from '@/components/shared/notice'
import { notifyToast } from '@/components/shared/toast'
import { extendedStatementExpiresAt, extendedStatementUntilText } from '@line-crm/shared'
import { api, type AffiliateSettlementRecord } from '@/lib/api'
import { invalidateApiReads } from '@/lib/api/transport/read-cache'
import { formatNumber } from '@/lib/format'
import { canAdministerRole, useStaffIdentityLoad, useStaffRole } from '@/lib/staff-role'
import { formatDate, formatMonthDay, formatYen } from './display'
import { readHeldPaymentConfirm, replacePaymentConfirm } from './payment-confirm-memory'
import { linkProblemText } from './statement-memory'
import { SentenceLines } from './unconfirmed-bulk'
import { hasTransfer } from './transfer'
import { asSentence, isUncertainFailure } from './uncertain-failure'
import styles from './affiliate-drawer.module.css'

/** 確定と明細はオーナー・管理者だけ。役割を読めるまでは、どちらとも決めずに押せなくする。 */
export const PAYMENT_ROLE_REASON = 'オーナーと管理者だけが使えます'
export const PAYMENT_ROLE_PENDING = '権限を確かめています。続く時は、画面を読み直してください'
export function usePaymentLockedReason(): string | null {
  const role = useStaffRole()
  if (role === null) return PAYMENT_ROLE_PENDING
  return canAdministerRole(role) ? null : PAYMENT_ROLE_REASON
}

type Person = {
  id: string
  name: string
  /** LINEの友だちとつながっているか。分からない時は undefined。 */
  lineLinked?: boolean
}

type Action = 'issue' | 'resend' | 'extend'
const ACTION_LABEL = { issue: '明細を作る', resend: '知らせだけ送り直す', extend: '期限を30日延ばして知らせ直す' } as const
/** 断られた時・結果が分からない時の文で使う、操作の呼び名。 */
const ACTION_NAME = { issue: '作成', resend: '送り直し', extend: '期限の延長' } as const
const ACTION_UNSURE = { issue: '明細を作れたか', resend: '知らせを送り直せたか', extend: '期限を延ばせたか' } as const
const EXTEND_BLOCKED = { store_unready: 'この店はLINEの設定が終わっていないため、延ばせません', not_linked: 'この方はLINEにつながっていないため、延ばせません' } as const

/** 文の中の日付。「1/23」。今年でない時は年も付ける。 */
const dayText = (iso: string | null) => formatMonthDay(iso).split('/').map(Number).join('/')

/** 確定1件の、明細と知らせの状態。色だけに頼らず文で伝える。 */
function recordState(record: AffiliateSettlementRecord): { text: string; action: Action | 'reload' | null; locked?: string } {
  if (!record.statement) {
    return record.statementIssuable
      ? { text: '明細はまだ作っていません', action: 'issue' }
      : { text: 'この確定からは明細を作れません', action: null }
  }
  if (record.statementState === 'preparing') return { text: '明細を作っている途中です。少し待って読み直してください', action: 'reload' }
  if (record.statementState === 'stalled') {
    return record.statementIssuable
      ? { text: '明細を作る途中で止まりました。もう一度作れます', action: 'issue' }
      : { text: '明細を作る途中で止まりました', action: null }
  }
  if (record.statementExpired) {
    const locked = record.statementExtendBlocked ? EXTEND_BLOCKED[record.statementExtendBlocked] : undefined
    return { text: `リンクの期限が${dayText(record.statement.expiresAt)}に切れました${locked ? `。${locked}` : ''}`, action: 'extend', locked }
  }
  if (record.statementExtendedAt && record.statement.expiresAt) {
    const extended = `${dayText(record.statementExtendedAt)} に期限を ${extendedStatementUntilText(record.statement.expiresAt)} まで延ばし`
    if (record.notificationStatus === 'sent') return { text: `${extended}、LINEで知らせました`, action: null }
    if (record.statementLinkState) return { text: `${extended}ました。${linkProblemText(record.statementLinkState)}。LINEの知らせは送れません`, action: null }
    if (record.notificationStatus === 'failed') return { text: `${extended}ました。LINEの知らせは送れませんでした`, action: record.notificationRetryable ? 'resend' : null }
    if (record.notificationStatus === 'skipped') return { text: `${extended}ました。LINEにつながっていないため知らせていません`, action: null }
    return { text: `${extended}ました。知らせが届いたか確認できません。本人に確かめてください`, action: null }
  }
  if (record.notificationRecorded === false) return { text: '明細は作りました。知らせたかは記録がありません', action: null }
  if (record.statementLinkState) return { text: `${linkProblemText(record.statementLinkState)}。LINEの知らせは送れません`, action: null }
  switch (record.notificationStatus) {
    case 'sent': return { text: '明細を作り、LINEで知らせました', action: null }
    case 'skipped': return { text: '明細は作りました。LINEにつながっていないため知らせていません', action: null }
    case 'failed': return { text: '明細は作りました。LINEの知らせは送れませんでした', action: record.notificationRetryable ? 'resend' : null }
    default: return { text: '明細は作りました。知らせが届いたか確認できません。本人に確かめてください', action: null }
  }
}

type StatementSend = Awaited<ReturnType<typeof api.affiliates.createStatement | typeof api.affiliates.resendStatementNotice | typeof api.affiliates.extendStatement>>
/**
 * 明細か知らせを送る（期限の延長も）。断られた理由も結果として返す。
 * この操作には入力欄が無いので、理由は欄へ渡さず、呼ぶ側が一覧の上に出す。
 */
async function sendStatement(send: () => Promise<StatementSend>): Promise<{ response?: StatementSend; failure?: unknown }> {
  try {
    const response = await send()
    return response.success ? { response } : { failure: new Error(response.error) }
  } catch (failure) {
    return { failure }
  }
}

/** 1人の確定した支払いの一覧。明細を後から1回だけ作り、送れなかった知らせだけを送り直す。 */
export function SettledPayments({ person, accountId, readonly, settlementKey }: {
  person: Person
  accountId: string
  readonly: boolean
  /** 直前の確定の操作の鍵。渡すと、その確定に印を付ける。 */
  settlementKey?: string | null
}) {
  const roleReason = usePaymentLockedReason()
  const pendingRole = roleReason === PAYMENT_ROLE_PENDING
  const identity = useStaffIdentityLoad()
  const hidden = readonly || roleReason !== null
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading')
  const [records, setRecords] = useState<AffiliateSettlementRecord[]>([])
  const [truncated, setTruncated] = useState(false)
  const [loadError, setLoadError] = useState<unknown>(null)
  const [target, setTarget] = useState<{ record: AffiliateSettlementRecord; action: Action; key: string; until: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState('')
  const [unsure, setUnsure] = useState<Action | null>(null)
  const generation = useRef(0)
  /* 送っている間の操作。人や店が替わると外すので、遅い返事は今の欄に触れない。 */
  const sending = useRef<object | null>(null)

  const load = useCallback(async () => {
    const mine = ++generation.current
    setPhase('loading')
    setLoadError(null)
    invalidateApiReads('/api/affiliate-payments')
    try {
      const response = await api.affiliates.settlementRecords(person.id, accountId, settlementKey)
      if (generation.current !== mine) return
      if (!response.success) throw new Error(response.error)
      if (!Array.isArray(response.data?.items)) throw new Error('確定した支払いを読み込めませんでした')
      /* 結果待ちだった確定の記録が見つかれば、済んだと分かるので、確定の窓に残した控えを外す。 */
      const held = readHeldPaymentConfirm(accountId, person.id)
      if (settlementKey && held?.key === settlementKey && response.data.items.some((record) => record.matchesKey)) {
        replacePaymentConfirm(accountId, person.id, held, null)
      }
      setRecords(response.data.items)
      setTruncated(response.data.truncated)
      setPhase('ready')
    } catch (failure) {
      if (generation.current !== mine) return
      setLoadError(failure)
      setPhase('error')
    }
  }, [accountId, person.id, settlementKey])

  useEffect(() => {
    if (hidden) return
    setTarget(null)
    setUnsure(null)
    setRefused('')
    setBusy(false)
    void load()
    return () => { generation.current += 1; sending.current = null }
  }, [hidden, load])

  const run = async () => {
    if (!target || sending.current) return
    const { record, action, key } = target
    const mine = {}
    sending.current = mine
    const here = () => sending.current === mine
    setBusy(true)
    setRefused('')
    setUnsure(null)
    const scope = { lineAccountId: accountId, settlementId: record.settlementId, affiliateId: person.id }
    try {
      const { response, failure } = await sendStatement(() => action === 'resend'
        ? api.affiliates.resendStatementNotice(record.statement!.id, scope)
        : action === 'extend'
        ? api.affiliates.extendStatement(record.statement!.id, { ...scope, expectedExpiresAt: record.statement!.expiresAt! })
        : api.affiliates.createStatement({ ...scope, expectedVersion: record.version }, key))
      if (!response) {
        if (!here()) {
          notifyToast(isUncertainFailure(failure)
            ? `${person.name} の${ACTION_UNSURE[action]}、確認できていません。もう一度開いて確かめてください。`
            : `${person.name}：${describeApiFailure(failure, ACTION_NAME[action])}`, { tone: 'error' })
          return
        }
        /* 断られた時は、窓を開いた時の版や状態が古いことがある。閉じて、今の状態から選び直してもらう。 */
        if (isUncertainFailure(failure)) setUnsure(action)
        else setRefused(asSentence(describeApiFailure(failure, ACTION_NAME[action])))
        setTarget(null)
        await load()
        return
      }
      if (action === 'extend') {
        notifyToast(response.notificationStatus === 'sent'
          ? `${person.name} の明細の期限を延ばし、LINEで知らせました。`
          : response.notificationStatus === 'skipped'
            ? `${person.name} の明細の期限は延ばしました。LINEにつながっていないため知らせていません。`
            : `${person.name} の明細の期限は延ばしました。LINEの知らせを確かめてください。`)
      } else if (response.notificationStatus === 'sent') {
        notifyToast(action !== 'resend' ? `${person.name} の支払明細を作り、LINEで知らせました。`
          : response.notificationAttempted === false ? `${person.name} へのLINEの知らせは、すでに送れていました。`
            : `${person.name} へLINEの知らせを送り直しました。`)
      } else if (response.notificationStatus === 'skipped') {
        notifyToast(action === 'resend'
          ? `${person.name} へのLINEの知らせは送っていません。LINEにつながっていないためです。`
          : `${person.name} の支払明細を作りました。LINEにはつながっていません。`)
      } else {
        notifyToast('支払明細はありますが、LINEの知らせを確かめてください。')
      }
      if (!here()) return
      setTarget(null)
      await load()
    } finally {
      if (here()) {
        sending.current = null
        setBusy(false)
      }
    }
  }

  const missingKey = Boolean(settlementKey) && phase === 'ready' && !records.some((record) => record.matchesKey)
  const amount = target ? formatYen(target.record.amount) : ''

  return (
    <section className={styles.section} aria-label="確定した支払い">
      <div className={styles.sectionNote}><DetailSectionTitle>確定した支払い</DetailSectionTitle></div>
      {pendingRole && !readonly ? (
        identity.failed
          ? <ListState kind="error" title="権限を確かめられませんでした" onRetry={identity.retry} />
          : <ListState kind="loading" title="権限を確かめています" />
      ) : hidden ? (
        <ListEmptyMessage appearance="caption">確定した支払いは、オーナーと管理者だけが見られます。</ListEmptyMessage>
      ) : <>
        {unsure && phase !== 'loading' ? (
          <div className={styles.sectionNote}>
            <Notice tone="warn" role="alert" message={`${ACTION_UNSURE[unsure]}、確認できませんでした。${phase === 'ready' ? '下に、読み直した今の状態を出しています。' : '通信を確かめて、読み直してください。'}`} />
          </div>
        ) : null}
        {refused && phase !== 'loading' ? (
          <div className={styles.sectionNote}>
            <Notice tone="warn" role="alert" message={`${refused}${phase === 'ready' ? '下に、読み直した今の状態を出しています。' : ''}`} />
          </div>
        ) : null}
        {missingKey ? (
          <div className={styles.sectionNote}>
            <Notice tone="warn">
              さきほどの確定の記録は見つかりません。まだ処理が続いていることもあるので、少し待って読み直してください。
              <Button type="button" variant="text" size="inline" onClick={() => { void load() }}>読み直す</Button>
            </Notice>
          </div>
        ) : null}
        {phase === 'loading' ? (
          <ListState kind="loading" title="確定した支払いを読み込んでいます" />
        ) : phase === 'error' ? (
          <ListState kind="error" title="今の状態を読めませんでした" error={loadError ?? undefined} onRetry={() => { void load() }} />
        ) : records.length === 0 ? (
          <ListEmptyMessage appearance="caption">確定した支払いはまだありません。</ListEmptyMessage>
        ) : (
          <div className={styles.list}>
            {records.map((record) => {
              const state = recordState(record)
              return (
                <div key={record.settlementId} className={styles.listRow}>
                  <span className={styles.listText}>
                    <span className={styles.listName}>{`${formatYen(record.amount)}（${formatNumber(record.conversionCount)} 件）`}</span>
                    <span className={styles.listSub}>{`${formatDate(record.closedAt)}に${record.kind === 'single' ? '1件ずつ確定' : '期間の締めで確定'}`}</span>
                    {hasTransfer(record) ? null : <span className={styles.listSub}>{`差し引き ${formatYen(record.deduction ?? 0)}${record.returned ? `・返す分 ${formatYen(record.returned)}` : ''} で0円になり、振込はありません`}</span>}
                    <span className={styles.note}>{state.text}</span>
                  </span>
                  {record.matchesKey ? <StatusBadge tone="success">さきほどの確定</StatusBadge> : null}
                  {state.action === 'reload' ? (
                    <Button type="button" onClick={() => { void load() }}>読み直す</Button>
                  ) : state.action ? (
                    <Button type="button" disabled={Boolean(state.locked)} title={state.locked} onClick={() => {
                      setRefused('')
                      setTarget({
                        record, action: state.action as Action, key: crypto.randomUUID(),
                        until: extendedStatementUntilText(extendedStatementExpiresAt()),
                      })
                    }}>
                      {ACTION_LABEL[state.action]}
                    </Button>
                  ) : null}
                </div>
              )
            })}
          </div>
        )}
        {phase === 'ready' && truncated ? <p className={styles.note}>{`新しい ${formatNumber(records.length)} 件だけを出しています。`}</p> : null}
      </>}
      <ConfirmDialog
        open={target !== null}
        title={target?.action === 'extend' ? `${person.name} の明細の期限を30日延ばしますか？` : target?.action === 'resend' ? `${person.name} へLINEの知らせを送り直しますか？` : `${person.name} への支払明細を作りますか？`}
        description={!target || target.action === 'extend' ? '' : target.action === 'resend'
          ? `${amount} の支払明細を開くリンクを、この方のLINEにもう一度送ります。明細は作り直しません。`
          : `${formatDate(target.record.closedAt)}に確定した ${amount}（${formatNumber(target.record.conversionCount)} 件）の明細を作ります。${person.lineLinked === false ? 'LINEにつながっていないため、知らせは届きません。' : person.lineLinked ? 'この方のLINEにも知らせます。' : 'LINEにつながっている方には、LINEでも知らせます。'}確定した金額は変わりません。`}
        confirmLabel={target?.action === 'extend' ? '延ばして知らせる' : target?.action === 'resend' ? '送り直す' : person.lineLinked === false ? '明細を作る' : '明細を作って知らせる'}
        busy={busy}
        onConfirm={() => { void run() }}
        onCancel={() => { if (!busy) setTarget(null) }}
      >
        {target?.action === 'extend' ? (
          <p className="text-callout"><SentenceLines sentences={[
            `${amount} の明細を ${target.until} まで開けるようにし、`, 'LINEでもう一度知らせます。',
            '番号・金額・PDFは変わりません。', '前に送ったリンクも、また開けます。',
          ]} /></p>
        ) : null}
      </ConfirmDialog>
    </section>
  )
}

/** 支払いの一覧から開く、1人の確定した支払いの引き出し。 */
export function SettledPaymentsDrawer({ target, accountId, readonly, onClose }: {
  target: { id: string; name: string; settlementKey?: string | null } | null
  accountId: string
  readonly: boolean
  onClose: () => void
}) {
  if (!target) return null
  return (
    <Drawer open title={target.name} description="確定した支払いと、明細・LINEの知らせの状態" width="editor" heightMode="viewport" contentSpacing="sections" initialFocus="panel" onClose={onClose}>
      <SettledPayments key={`${accountId}:${target.id}`} person={target} accountId={accountId} readonly={readonly} settlementKey={target.settlementKey} />
    </Drawer>
  )
}
