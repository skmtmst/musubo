'use client'
import { formatYen as yen } from '@line-crm/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import OperationTargetSummary from '@/components/shared/operation-target-summary'
import { Check, Landmark, X } from 'lucide-react'
import { isApiErrorInstance } from '@/components/shared/api-error-message'
import Button from '@/components/shared/button'
import Checkbox from '@/components/shared/checkbox'
import RadioCard, { RadioCardGroup } from '@/components/shared/radio-card'
import Dialog, { DialogActions } from '@/components/shared/dialog'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import { TableHeadRow, Th } from '@/components/shared/table'
import {
  api,
  type AffiliateAccountSettlementPreview,
  type AffiliateArchiveImpact,
  type AffiliateSettlementPreview,
} from '@/lib/api'
import { invalidateApiReads } from '@/lib/api/transport/read-cache'
import { formatNumber } from '@/lib/format'
import { formatDate as polishFormatDate } from '@/lib/format'
import { Field } from '@/components/shared/form-controls'
import { emptyValue } from '@/components/shared/empty-value'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import { TextField as SharedTextField } from '@/components/shared/text-field'
import { isUncertainFailure } from './uncertain-failure'
import { currentSettlementPeriod } from './display'
import { usePaymentLockedReason } from './settled-payments'
import { holdPaymentConfirm, readHeldPaymentConfirm, releasePaymentConfirm, type SettledTotal } from './payment-confirm-memory'
import { REFERRAL_LOCKED_REASON, useReferralChange } from './referral-change'

/*
 * 紹介を止める・アーカイブの確認（AffiliateArchiveDialog）と、1人分の支払い確定
 * （AffiliatePaymentConfirmDialog）ダイアログ。
 */

type LoadPhase = 'loading' | 'ready' | 'empty' | 'error'

function dateLabel(value: string | null): string {
  return polishFormatDate(value, { style: 'day', fallback: '—' })
}

const STOP_KINDS = ['pause', 'archive'] as const

export function AffiliateArchiveDialog({
  target,
  accountId,
  onClose,
  onChanged,
}: {
  target: { id: string; name: string } | null
  accountId?: string | null
  onClose: () => void
  onChanged: () => void
}) {
  const change = useReferralChange({ target, accountId, kinds: STOP_KINDS, onClose, onChanged })
  const { scope, isCurrent, busy, error } = change
  const loadedScopeRef = useRef<typeof scope>(null)
  const openScope = useRef(scope)
  openScope.current = scope
  const [phase, setPhase] = useState<LoadPhase>('loading')
  const [impact, setImpact] = useState<AffiliateArchiveImpact | null>(null)
  const [targetAccountId, setTargetAccountId] = useState<string | null>(null)
  const [choice, setChoice] = useState<'pause' | 'pay_first' | 'archive'>('pause')
  const [confirmationName, setConfirmationName] = useState('')

  const load = useCallback(async () => {
    if (!target) return
    loadedScopeRef.current = null
    setPhase('loading')
    setImpact(null)
    setTargetAccountId(null)
    try {
      const [response, detail] = await Promise.all([
        api.affiliates.archiveImpact(target.id),
        api.affiliates.get(target.id).catch(() => null),
      ])
      if (openScope.current !== scope || scope?.stale) return
      if (!response.success) throw new Error(response.error)
      loadedScopeRef.current = scope
      setTargetAccountId(detail?.success ? detail.data.lineAccountId ?? null : null)
      setImpact(response.data)
      setPhase('ready')
    } catch {
      setPhase('error')
    }
  }, [target, scope])

  useEffect(() => {
    if (!target) return
    setChoice('pause')
    setConfirmationName('')
    void load()
  }, [load, target])

  const apply = () => {
    if (!target || !isCurrent() || loadedScopeRef.current !== scope || phase !== 'ready' || choice === 'pay_first') return
    const archive = choice === 'archive'
    void change.run({
      kind: archive ? 'archive' : 'pause',
      listAccountId: targetAccountId,
      send: () => api.affiliates.archive(target.id, { mode: choice, confirmationName: archive ? confirmationName : undefined }),
    })
  }

  const archiveDisabled = choice === 'archive' && confirmationName !== target?.name

  return (
    <Dialog
      open={Boolean(target)}
      designNode="QX70l"
      title={`「${target?.name ?? ''}」をアーカイブしますか？`}
      description="いま使われている場所を確認してから、紹介だけを止めるか、一覧からアーカイブするかを選びます。"
      busy={busy}
      error={error}
      onCancel={onClose}
      footer={(<DialogActions note={change.locked ? REFERRAL_LOCKED_REASON : undefined}>
          <Button type="button" onClick={onClose} disabled={busy}>キャンセル</Button>
          {choice === 'pay_first' ? (<Button type="button" variant="primary" href="/affiliates?tab=payment">
              支払いの画面へ
            </Button>) : (<Button
              type="button"
              variant="primary"
              disabled={busy || change.locked || phase !== 'ready' || loadedScopeRef.current !== scope || archiveDisabled || scope?.stale}
              aria-description={change.locked ? REFERRAL_LOCKED_REASON : undefined}
              onClick={apply} busy={busy} busyLabel="処理中…">
              {choice === 'pause' ? '紹介を止める' : 'アーカイブする'}
            </Button>)}
        </DialogActions>)}
    >
      <OperationTargetSummary accounts={[{ id: loadedScopeRef.current === scope ? targetAccountId ?? '' : '', name: loadedScopeRef.current === scope && targetAccountId ? undefined : '不明' }]} externalTarget={{ label: '対象件数', name: target ? '1件' : null }} />
      {scope?.stale ? <Notice tone="warn" message="対象が変わりました。閉じて確認し直してください。" /> : null}
      {phase === 'loading' ? (
        <ListState kind="loading" title="使われている場所を確認しています" />
      ) : phase === 'error' ? (
        <div className="grid gap-4">
          {change.outcomeNotice}
          <ListState
            kind="error"
            title="使われている場所を確認できませんでした"
            description="件数を0とは扱いません。読み直してから選んでください。"
            onRetry={() => { void load() }}
          />
        </div>
      ) : impact ? (
        <div className="grid gap-4">
          {change.outcomeNotice}
          <Notice tone="warn" role="alert" heading={<> <h3>アーカイブすると、次の3つが変わります</h3> </>}>

            {/*
              「ここを開く」は確認中の紹介者の明細へ飛ぶ（承認待ちはこの紹介者で絞った成果承認タブ、
              リンクはこの紹介者の内訳を開く）。
            */}
            <dl className="mt-2 divide-y divide-hairline text-sm">
              <div className="flex items-center gap-3 py-2"><div className="min-w-0 flex-1"><dt className="text-xs font-semibold">発行ずみの紹介リンク</dt><dd className="text-ink mt-0.5 font-semibold">{formatNumber(impact.activeLinks)}本</dd></div><Button variant="danger-outline" size="compact" href={`/affiliates?affiliate=${encodeURIComponent(target?.id ?? '')}`}>ここを開く</Button></div>
              <div className="flex items-center gap-3 py-2"><div className="min-w-0 flex-1"><dt className="text-xs font-semibold">支払いを確定していない報酬</dt><dd className="text-ink mt-0.5 font-semibold">{yen(impact.unsettledReward)}</dd></div><Button variant="danger-outline" size="compact" href="/affiliates?tab=payment">ここを開く</Button></div>
              <div className="flex items-center gap-3 py-2"><div className="min-w-0 flex-1"><dt className="text-xs font-semibold">認めるのを待っている成果</dt><dd className="text-ink mt-0.5 font-semibold">{formatNumber(impact.pendingConversions)} 件</dd></div><Button variant="danger-outline" size="compact" href={`/affiliates?tab=approvals&affiliate=${encodeURIComponent(target?.id ?? '')}`}>ここを開く</Button></div>
            </dl>
            <p className="mt-2 text-xs leading-5">
              紹介リンクは開けなくなります。過去の成果・報酬・支払いの記録は消えません。
            </p>
          </Notice>

          <SaveErrorField names={["archive-choice","value","choice"]}><RadioCardGroup legend="どうしますか？">
            {([
              ['pause', '紹介だけを止める（おすすめ）', 'あとから再開できます。過去の記録は残ります。'],
              ['pay_first', `先に ${yen(impact.unsettledReward)} を確定してから、また考える`, '支払いの画面へ移ります。アーカイブはしません。'],
              ['archive', 'このままアーカイブする', '管理一覧から外します。過去の記録は残ります。'],
            ] as const).map(([value, label, description]) => (
              <RadioCard key={value} name="archive-choice" value={value} checked={choice === value} onChange={() => setChoice(value)} title={label} note={description} />
            ))}
          </RadioCardGroup></SaveErrorField>

          <Field label={`確認のため「${target?.name ?? ''}」と打ってください`}><div className="mt-2"><SaveErrorField names={["confirmationName","confirmation_name"]}><SharedTextField
                type="text"
                aria-label={`確認のため「${target?.name ?? ''}」と打ってください`}
                value={confirmationName}
                onChange={(event) => setConfirmationName(event.target.value)}
                autoComplete="off"
              /></SaveErrorField></div></Field>
        </div>
      ) : (
        <ListState kind="empty" title="確認できる情報がありません" />
      )}
    </Dialog>
  )
}

async function readSettledTotal(affiliateId: string, accountId: string): Promise<SettledTotal | null> {
  try {
    const response = await api.affiliates.paymentSummaries(accountId)
    const row = response.success ? response.data.find((item) => item.affiliateId === affiliateId) : undefined
    return row ? { amount: row.settledReward, conversionCount: row.settledConversions } : null
  } catch {
    return null
  }
}

/** 取り消し分の残り。unknown は読めない、shop は店のだれかに残りがあることだけが分かる。どちらも無いとは扱わない。 */
type PendingDeduction = { amount: number; maybeMore: boolean } | 'unknown' | 'shop'

/**
 * 月末の締めの見込みから、この人の取り消し分の残りを読む。引ききれない残りは店の合計しか無い。
 * 差し引きが報酬より小さい人は全部引けているので、店に残りがあっても、ほかの人の分と分かる。
 */
async function readPendingDeduction(affiliateId: string, accountId: string): Promise<PendingDeduction> {
  try {
    const response = await api.affiliates.settlementPreview(accountId, currentSettlementPeriod())
    if (!response.success) return 'unknown'
    const row = response.data.affiliates.find((item) => item.affiliateId === affiliateId)
    const carried = response.data.carriedDeduction?.amount
    if (row && row.deduction < row.grossAmount) return { amount: row.deduction, maybeMore: false }
    if (carried === undefined) return 'unknown'
    if (row && row.deduction > 0) return { amount: row.deduction, maybeMore: carried > 0 }
    return carried > 0 ? 'shop' : { amount: 0, maybeMore: false }
  } catch {
    return 'unknown'
  }
}

function deductionText(pending: PendingDeduction): string | null {
  if (pending === 'unknown') return '取り消し分が残っているか、確認できませんでした。残っていても、この確定では差し引かれません。'
  if (pending === 'shop') return 'この店に、差し引ききれていない取り消し分があります。この人の分かは、ここでは分かりません。月末の締めで確かめてください。'
  if (pending.amount <= 0) return null
  return `取り消し分 ${yen(pending.amount)} は、この確定では差し引かれません。月末の締めで差し引きます。${pending.maybeMore ? 'これより多く残っているかは、ここでは分かりません。' : ''}`
}

/** 読めた合計だけを伝える。合計はほかの画面の確定でも増えるので、この操作の結果は言わない。 */
function settledText(before: SettledTotal | null, now: SettledTotal | null): string {
  if (!now) return '確定済みの金額は読めませんでした。もう一度読み直してください。'
  const total = `今の確定済みは ${yen(now.amount)}（${formatNumber(now.conversionCount)} 件）です。`
  if (!before) return `${total}支払いの一覧で確かめてください。`
  const added = { amount: now.amount - before.amount, conversionCount: now.conversionCount - before.conversionCount }
  if (added.amount === 0 && added.conversionCount === 0) return `${total}窓を開いた時から増えていません。反映が遅れていることもあるので、少し待ってもう一度読み直してください。`
  const change = added.amount >= 0 && added.conversionCount >= 0
    ? `窓を開いた時から ${yen(added.amount)}（${formatNumber(added.conversionCount)} 件）増えています。`
    : `窓を開いた時の ${yen(before.amount)}（${formatNumber(before.conversionCount)} 件）から変わっています。`
  return `${total}${change}この操作の分かは、ここでは分かりません。支払いの一覧で確かめてください。この操作では、支払明細とLINEの知らせは出していません。`
}

export function AffiliatePaymentConfirmDialog({
  target,
  accountId,
  settlement,
  periodTo,
  onClose,
  onConfirmed,
  onShowSettled,
}: {
  target: { id: string; name: string } | null
  accountId: string
  settlement: AffiliateAccountSettlementPreview['affiliates'][number] | null
  periodTo: string | null
  onClose: () => void
  onConfirmed: () => void
  /** この人の確定した支払いを開く。鍵は、結果を確かめたい確定の操作のもの。 */
  onShowSettled?: (settlementKey: string) => void
}) {
  const saveErrors = useSaveFormErrors()
  const confirmedScope = useRef<{ targetId: string; accountId: string; stale: boolean } | null>(null)
  if (!target) {
    if (confirmedScope.current) confirmedScope.current.stale = true
    confirmedScope.current = null
  }
  else if (!confirmedScope.current || confirmedScope.current.targetId !== target.id) {
    if (confirmedScope.current) confirmedScope.current.stale = true
    confirmedScope.current = { targetId: target.id, accountId, stale: false }
  }
  else if (confirmedScope.current.accountId !== accountId) confirmedScope.current.stale = true
  const scope = confirmedScope.current

  const [phase, setPhase] = useState<LoadPhase>('loading')
  const [preview, setPreview] = useState<AffiliateSettlementPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [idempotencyKey, setIdempotencyKey] = useState('')
  const confirmLock = useRef(false)
  /* 確定できたか分からない送信の中身。ある間は、同じ鍵と同じ金額の送り直しだけを許す。 */
  const [unsure, setUnsure] = useState<SettledTotal | null>(null)
  const targetId = target?.id
  const session = useRef<{ targetId: string; accountId: string; invalid: boolean } | null>(null)
  const invalidSession = Boolean(session.current && targetId && (session.current.invalid || session.current.targetId !== targetId || session.current.accountId !== accountId))
  const [issueStatement, setIssueStatement] = useState(false)
  const [statementKey, setStatementKey] = useState('')
  // 確定の実行中は×と同じくEscapeでも閉じない。共通の約束（初期フォーカス・
  // Tabの循環・起点へのフォーカス復帰・背面スクロール停止）もそろえる。
  /*
    振込先の登録・修正は本人が自分のLINEから行うため、運用者側からは本人への依頼導線のみ提供する。
    依頼手段（LINE友だち・メール）が取得できないときは null のままにし、動作しないボタンは置かない。
  */
  const [contact, setContact] = useState<{ friendId: string | null; email: string | null } | null>(null)

  /* この人の確定済みの合計。送る前と今を比べて、確定が済んだかを示す。 */
  const [settledBefore, setSettledBefore] = useState<SettledTotal | null>(null)
  const [settledNow, setSettledNow] = useState<SettledTotal | null>(null)

  /* 結果や明細を、確定した支払いの欄で確かめられる操作の鍵。 */
  const [settledKey, setSettledKey] = useState<string | null>(null)
  const roleReason = usePaymentLockedReason()
  const [pendingDeduction, setPendingDeduction] = useState<PendingDeduction>('unknown')

  const load = useCallback(async (sent: typeof unsure = null) => {
    const opened = session.current
    if (!targetId || !opened || opened.invalid || opened.targetId !== targetId || opened.accountId !== accountId) return
    setPhase('loading')
    setPreview(null)
    setContact(null)
    setError('')
    // 送った後の読み取りは、送る前に始まった取得中の答えを使わない。
    if (sent) {
      invalidateApiReads('/api/affiliate-payments')
      invalidateApiReads('/api/affiliate-settlements')
    }
    try {
      const [response, settled, deduction] = await Promise.all([api.affiliates.paymentPreview(targetId, accountId), readSettledTotal(targetId, accountId), readPendingDeduction(targetId, accountId)])
      if (session.current !== opened || opened.invalid) return
      if (!response.success) throw new Error(response.error)
      if (sent) setSettledNow(settled)
      else setSettledBefore(settled)
      setPendingDeduction(deduction)
      setPreview(response.data)
      setPhase(response.data.conversionCount === 0 ? 'empty' : 'ready')
    } catch (saveFailure) {
      if (session.current !== opened || opened.invalid) return
      saveErrors.capture(saveFailure)
      setPhase('error');

      return
    }
    // 依頼先の連絡手段は別口。ここが落ちても確定の画面自体は止めない。
    try {
      const detail = await api.affiliates.get(targetId);

      if (session.current !== opened || opened.invalid) return

      const row = detail.success && detail.data
        ? (detail.data as typeof detail.data & { friendId?: string | null })
        : null
      setContact(row ? { friendId: row.friendId ?? null, email: row.email ?? null } : null)
    } catch (saveFailure) {
      if (session.current !== opened || opened.invalid) return
      saveErrors.capture(saveFailure)
      setContact(null)
    }
  }, [accountId, targetId, saveErrors])

  useEffect(() => {
    if (!targetId) {
      session.current = null
      return
    }
    if (session.current && (session.current.invalid || session.current.targetId !== targetId || session.current.accountId !== accountId)) {
      session.current.invalid = true
      setPhase('error')
      setError('')
      return
    }
    if (session.current) return
    session.current = { targetId, accountId, invalid: false }
    /* 確定できたか分からないまま閉じた窓なら、同じ鍵で続ける。新しい鍵では送らせない。 */
    const held = readHeldPaymentConfirm(accountId, targetId)
    setIdempotencyKey(held?.key ?? crypto.randomUUID())
    setStatementKey(held?.statementKey ?? crypto.randomUUID())
    setIssueStatement(true)
    const sent = held ? { amount: held.amount, conversionCount: held.conversionCount } : null
    setUnsure(sent)
    setSettledBefore(held?.before ?? null)
    setSettledKey(held?.key ?? null)
    void load(sent)
  }, [load, targetId])

  const confirmPayment = async () => {
    if (!target || !preview || phase !== 'ready' || !idempotencyKey || confirmLock.current || !session.current || session.current.invalid || session.current.targetId !== target.id || session.current.accountId !== accountId || !scope?.accountId || scope.stale || confirmedScope.current !== scope || scope.accountId !== accountId) return
    const sent = unsure ?? { amount: preview.amount, conversionCount: preview.conversionCount }
    const lineAccountId = scope.accountId
    confirmLock.current = true
    setBusy(true)
    setError('')
    holdPaymentConfirm(lineAccountId, target.id, { ...sent, key: idempotencyKey, statementKey, before: settledBefore })
    try {
      const response = await api.affiliates.confirmPayment(target.id, {
        lineAccountId,
        expectedAmount: sent.amount,
        idempotencyKey,
      })
      if (!response.success) throw new Error(response.error)
      releasePaymentConfirm(lineAccountId, target.id)
      setUnsure(null)
      setSettledKey(null)
      if (issueStatement) {
        try {
          const statement = await api.affiliates.createStatement({
            lineAccountId,
            settlementId: response.data.settlementId,
            affiliateId: target.id,
            expectedVersion: 1,
          }, statementKey)
          if (!statement.success) throw new Error(statement.error)
          if (statement.notificationStatus === 'failed' && statement.notificationRetryable) {
            onConfirmed()
            setSettledKey(idempotencyKey)
            setError('支払明細は作成しましたが、LINEの知らせを送れませんでした。もう一度押すと知らせだけ送り直せます。')
            return
          }
        } catch (saveFailure) {
          const fieldFailure = saveErrors.capture(saveFailure)
          onConfirmed()
          setSettledKey(idempotencyKey)
          { if (!fieldFailure)

          setError(isUncertainFailure(saveFailure)
            ? '支払いは確定しました。支払明細を作れたかは、確認できませんでした。「確定した支払いを見る」で確かめてください。'
            : '支払いは確定しましたが、支払明細とLINE通知を作れませんでした。同じ画面でもう一度お試しください。') }
          return
        }
      }
      onConfirmed()
      onClose()
    } catch (saveFailure) {
      if (isUncertainFailure(saveFailure)) {
        setUnsure(sent)
        setSettledKey(idempotencyKey)
        // この後に親が読む一覧も、送る前に始まった取得中の答えを使わない。
        invalidateApiReads('/api/affiliate-payments')
        onConfirmed()
        await load(sent)
        return
      }
      if (unsure) {
        /* 鍵と金額を照合した断り（409）だけが、先に送った確定の結果を教えてくれる。ほかの断りでは、まだ分からないまま。 */
        if (!isApiErrorInstance(saveFailure) || saveFailure.status !== 409) {
          setError('送り直しを受け付けてもらえませんでした。先に送った確定が済んだかは、まだ分かりません。')
          return
        }
        releasePaymentConfirm(lineAccountId, target.id)
        setUnsure(null)
        /* 済んでいた時だけ、その確定の記録を開ける口を残す。 */
        if (saveFailure.code !== 'IDEMPOTENCY_CONFLICT') setSettledKey(null)
        setIdempotencyKey(crypto.randomUUID())
        setStatementKey(crypto.randomUUID())
        invalidateApiReads('/api/affiliate-payments')
        invalidateApiReads('/api/affiliate-settlements')
        onConfirmed()
        await load()
        setError(saveFailure.code === 'IDEMPOTENCY_CONFLICT'
          ? `先に送った ${yen(sent.amount)}（${formatNumber(sent.conversionCount)} 件）の確定は、済んでいました。この操作では、支払明細とLINEの知らせは出していません。`
          : '支払いを確定できませんでした。金額か件数が変わっています。今の内容を読み直したので、確かめてください。')
        return
      }
      releasePaymentConfirm(lineAccountId, target.id)
      const fieldFailure = saveErrors.capture(saveFailure)

      { if (!fieldFailure)

      setError('支払いを確定できませんでした。内容を読み直してください。') }
    } finally {
      confirmLock.current = false
      setBusy(false)
    }
  }

  const changedSinceSent = Boolean(unsure && preview && (preview.amount !== unsure.amount || preview.conversionCount !== unsure.conversionCount))
  const unsureText = unsure
    ? `支払いを確定できたか、確認できませんでした。${phase === 'loading'
      ? '今の状態を読み直しています。'
      : phase === 'error'
        ? '今の状態も読み直せませんでした。通信を確かめて、読み直してください。'
        : phase === 'empty'
          ? `読み直したところ、確定できる報酬は残っていません。${settledText(settledBefore, settledNow)}`
          : `読み直したところ、まだ確定していない報酬が ${yen(preview?.amount ?? 0)} あります。${changedSinceSent
            ? `先に送った ${yen(unsure.amount)} の確定が済んだか分かるまで、今の金額では確定できません。同じ確定を送り直すと、済んだかが分かります。`
            : 'もう一度押すと、同じ確定を送り直します。'}同じ成果は二重に確定しません。`}`
    : null

  const deductionNote = deductionText(pendingDeduction)

  const title = useMemo(
    () => `${target?.name ?? ''} への支払いを確定しますか？`,
    [target],
  )

  if (!target) return null

  return (
    <SaveErrorScope errors={saveErrors}><Dialog open title={title} description="確定すると、この金額で固定されます。" onCancel={onClose} busy={busy} error={invalidSession ? undefined : error || undefined} designNode="GqFTV" designWidth={960} footer={(<DialogActions leadingAction={<p className="min-w-0 flex-1 text-xs text-ink-faint">振込そのものはここでは行いません。1件ずつ確定した分は、振込用CSVに入りません。</p>}>

          <>
            <Button type="button" onClick={onClose} disabled={busy} className="gap-1.5"><X size={16} />キャンセル</Button>
            {!invalidSession && phase === 'ready' && preview ? (<Button type="button" variant="primary" disabled={busy || !scope?.accountId || scope.stale} title={!scope?.accountId || scope.stale ? '対象を確認し直してください' : undefined} lockedReason={roleReason} onClick={() => { void confirmPayment() }} className="gap-1.5" busy={busy} busyLabel="処理中…">
                <Check size={16} />{changedSinceSent && unsure ? `先に送った ${yen(unsure.amount)} の確定を送り直す` : `${yen(preview.amount)} で確定する`}
              </Button>) : null}
            {!invalidSession && settledKey && onShowSettled && !busy && scope?.accountId && !scope.stale ? (
              <Button type="button" onClick={() => { onClose(); onShowSettled(settledKey) }}>確定した支払いを見る</Button>
            ) : null}
            {!invalidSession && phase === 'empty' && unsure && scope?.accountId && !scope.stale ? (
              <Button type="button" onClick={() => { void load(unsure) }}>今の状態を読み直す</Button>
            ) : null}
          </>
        </DialogActions>)}>
        <div className="space-y-3 px-6 py-5">
      <OperationTargetSummary accounts={[{ id: scope?.accountId ?? '' }]} />
      {unsureText && !invalidSession && scope?.accountId && !scope.stale ? <div><Notice tone="warn" role="alert" message={unsureText} /></div> : null}
      {invalidSession ? (
        <Notice tone="warn">アカウントが変わりました。窓を閉じて選び直してください</Notice>
      ) : !scope?.accountId || scope.stale ? (
        <Notice tone="warn" message={!scope?.accountId ? '対象のLINEアカウントを確認できません。閉じてから確認し直してください。' : 'アカウントが変わりました。窓を閉じて選び直してください'} />
      ) : phase === 'loading' ? (
        <ListState kind="loading" title="確定する内容を読み込んでいます" />
      ) : phase === 'error' ? (
        <ListState
          kind="error"
          title="確定する内容を表示できませんでした"
          description="金額を0とは扱いません。読み直してから確定してください。"
          onRetry={() => { void load(unsure) }}
        />
      ) : phase === 'empty' ? (
        <ListState
          kind="empty"
          title="確定できる報酬はありません"
          description="保留期間を過ぎた承認済み成果があると、ここに内訳が表示されます。"
        />
      ) : preview ? (
        <div className="space-y-3">
          <dl className="grid grid-cols-2 gap-3 rounded-control bg-canvas-sunken p-4 sm:grid-cols-[1fr_1fr_1.4fr_1.4fr]">
            <div className="bg-canvas-sunken rounded-control p-3"><dt className="text-ink-faint text-xs">{changedSinceSent ? 'まだ確定していない額' : '確定する額'}</dt><dd className="text-ink mt-1 text-lg font-medium">{yen(preview.amount)}</dd></div>
            <div className="bg-canvas-sunken rounded-control p-3"><dt className="text-ink-faint text-xs">成果の件数</dt><dd className="text-ink mt-1 text-lg font-medium">{formatNumber(preview.conversionCount)} 件</dd></div>
            <div className="bg-canvas-sunken rounded-control p-3"><dt className="text-ink-faint text-xs">締め日</dt><dd className="text-ink mt-1 whitespace-nowrap text-lg font-medium">{dateLabel(periodTo ?? preview.closeDate)}</dd></div>
            <div className="bg-canvas-sunken rounded-control p-3"><dt className="text-ink-faint text-xs">支払日</dt><dd className="mt-1 whitespace-nowrap text-lg font-medium text-success">{dateLabel(preview.paymentDate)}</dd></div>
          </dl>

          {deductionNote ? <div><Notice tone="warn" message={deductionNote} /></div> : null}

          <div className="border-hairline overflow-hidden rounded-control border">
            <table className="w-full text-sm">
              <thead><TableHeadRow><Th>案件</Th><Th align="right">認めた</Th><Th align="right">1件の報酬</Th><Th align="right">小計</Th></TableHeadRow></thead>
              <tbody className="divide-hairline divide-y">
                {preview.breakdown.map((line) => (
                  <tr key={line.offerName}><td className="text-ink px-3 py-2 font-medium">{line.offerName}</td><td className="text-ink-secondary px-3 py-2 text-right">{formatNumber(line.conversions)}件</td><td className="text-ink-secondary px-3 py-2 text-right">{line.unitReward == null ? emptyValue('unknown') : yen(line.unitReward)}</td><td className="text-ink px-3 py-2 text-right font-semibold">{yen(line.subtotal)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          {/*
            プレビューAPIは承認済み成果のみを返し却下・保留件数は含まないため、
            取得できない件数は推測で出さず、内訳の対象範囲を文章で説明する。
          */}
          <p className="text-ink-faint text-xs">
            この内訳には、認めて保留期間を過ぎた成果だけが入っています。却下した成果と保留期間中の成果は含まれません。
          </p>

          <div className="flex items-center gap-3 rounded-control border border-hairline bg-canvas-sunken px-4 py-3 text-sm">
            <Landmark size={20} className="shrink-0 text-ink-faint" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-ink">振込先　{settlement?.bankProfileRegistered ? '登録済み' : '登録されていません'}</p>
              <p className="mt-0.5 text-xs text-ink-faint">
                口座番号は本人だけに表示します。登録と修正は、本人が自分のLINEから行います。
              </p>
            </div>
            {/*
              未登録のときは「直す」ではなく、本人へ依頼する実際の導線だけを出す。
              連絡手段が無い・読めなかったときは、押せる形の飾りは置かない。
            */}
            {!settlement?.bankProfileRegistered ? (
              contact?.friendId ? (
                <Button href={`/chats?friend=${encodeURIComponent(contact.friendId)}`}>
                  本人にLINEで依頼する
                </Button>
              ) : contact?.email ? (
                <Button href={`mailto:${contact.email}?subject=${encodeURIComponent('振込先の登録について')}`}>
                  メールで依頼する
                </Button>
              ) : contact ? (
                <span className="text-ink-faint shrink-0 text-xs">
                  連絡先がありません。紹介者の管理画面で登録してください。
                </span>
              ) : (
                <span className="text-ink-faint shrink-0 text-xs">
                  連絡先を確認できませんでした。紹介者の管理画面で確認してください。
                </span>
              )
            ) : null}
          </div>
          <div><Notice tone="warn" message="確定したあとに成果を却下しても、この支払いからは外れません。次の未確定期間へマイナス調整として残します。" /></div>
          {/*
            明細の作成とLINE通知は createStatement の単一処理で同時に実行されるため、
            実際の動作に合わせて1つのチェックボックスにまとめている。
          */}
          <div className="space-y-2">
            <SaveErrorField names={["issueStatement","issue_statement"]}><Checkbox
              checked={issueStatement}
              onCheckedChange={setIssueStatement}
              description={`明細を作り、「支払明細を発行しました。確定額: ${yen((unsure ?? preview).amount)}」と、明細を開くリンクを送ります。`}
            >支払明細を作成して、この方のLINEに知らせる</Checkbox></SaveErrorField>
          </div>
        </div>
      ) : null}
        </div>
    </Dialog></SaveErrorScope>
  )
}
