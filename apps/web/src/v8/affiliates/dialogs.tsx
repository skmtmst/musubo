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
      if (
        !response.success ||
        !response.data ||
        typeof response.data.activeLinks !== 'number' ||
        !Number.isFinite(response.data.activeLinks) ||
        typeof response.data.unsettledReward !== 'number' ||
        !Number.isFinite(response.data.unsettledReward) ||
        typeof response.data.pendingConversions !== 'number' ||
        !Number.isFinite(response.data.pendingConversions)
      ) {
        throw new Error(response.success ? 'invalid impact' : response.error)
      }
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
      ) : null}
    </Dialog>
  )
}

export function AffiliatePaymentConfirmDialog({
  target,
  accountId,
  settlement,
  periodTo,
  onClose,
  onConfirmed,
}: {
  target: { id: string; name: string } | null
  accountId: string
  settlement: AffiliateAccountSettlementPreview['affiliates'][number] | null
  periodTo: string | null
  onClose: () => void
  onConfirmed: () => void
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
  const targetId = target?.id
  const session = useRef<{ targetId: string; accountId: string; invalid: boolean } | null>(null)
  const invalidSession = Boolean(session.current && targetId && (session.current.invalid || session.current.targetId !== targetId || session.current.accountId !== accountId))
  const [issueStatement, setIssueStatement] = useState(false)
  const [statementKey, setStatementKey] = useState('')
  /** 済んだ確定。retryId は、この窓で確定した後に明細と知らせが済まなかった時だけ持つ。 */
  const [settled, setSettled] = useState<{ amount: number; conversionCount: number; retryId?: string } | null>(null)
  // 確定の実行中は×と同じくEscapeでも閉じない。共通の約束（初期フォーカス・
  // Tabの循環・起点へのフォーカス復帰・背面スクロール停止）もそろえる。
  /*
    振込先の登録・修正は本人が自分のLINEから行うため、運用者側からは本人への依頼導線のみ提供する。
    依頼手段（LINE友だち・メール）が取得できないときは null のままにし、動作しないボタンは置かない。
  */
  const [contact, setContact] = useState<{ friendId: string | null; email: string | null } | null>(null)

  const load = useCallback(async (fresh = false) => {
    const opened = session.current
    if (!targetId || !opened || opened.invalid || opened.targetId !== targetId || opened.accountId !== accountId) return
    setPhase('loading')
    setPreview(null)
    setContact(null)
    setError('')
    // 送った後の読み取りは、送る前に始まった取得中の答えを使わない。
    if (fresh) invalidateApiReads('/api/affiliate-payments')
    try {
      const response = await api.affiliates.paymentPreview(targetId, accountId)
      if (session.current !== opened || opened.invalid) return
      if (
        !response.success ||
        !response.data ||
        typeof response.data.amount !== 'number' ||
        !Number.isFinite(response.data.amount) ||
        typeof response.data.conversionCount !== 'number' ||
        !Number.isFinite(response.data.conversionCount) ||
        !Array.isArray(response.data.breakdown)
      ) {
        throw new Error(response.success ? 'invalid preview' : response.error)
      }
      /* 版が無い返事では、見た対象と同じものだけを確定できる保証が無い。 */
      if (response.data.conversionCount > 0 && !response.data.targetVersion) throw new Error('対象の版を確認できませんでした')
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
    setIdempotencyKey(crypto.randomUUID())
    setStatementKey(crypto.randomUUID())
    setSettled(null)
    setIssueStatement(true)
    void load()
  }, [load, targetId])

  /** 明細を作ってLINEで知らせる。確定は送らない。同じ鍵なので、やり直しても明細と知らせは1つだけ。 */
  const issueStatementOf = async (settlementId: string): Promise<boolean> => {
    if (!target || !scope?.accountId) return false
    try {
      const statement = await api.affiliates.createStatement({
        lineAccountId: scope.accountId,
        settlementId,
        affiliateId: target.id,
        expectedVersion: 1,
      }, statementKey)
      if (!statement.success) throw new Error(statement.error)
      if (statement.notificationStatus !== 'failed' || !statement.notificationRetryable) return true
      setError('支払明細は作成しましたが、LINEの知らせを送れませんでした。知らせだけを送り直せます。')
    } catch (saveFailure) {
      if (!saveErrors.capture(saveFailure)) setError('支払いは確定しましたが、支払明細とLINE通知を作れませんでした。確定はそのままで、明細と知らせだけをやり直せます。')
    }
    onConfirmed()
    return false
  }

  const retryStatement = async () => {
    if (!settled?.retryId || confirmLock.current || invalidSession || !session.current || !scope?.accountId || scope.stale || confirmedScope.current !== scope) return
    confirmLock.current = true
    setBusy(true)
    setError('')
    try {
      if (!await issueStatementOf(settled.retryId)) return
      onConfirmed()
      onClose()
    } finally {
      confirmLock.current = false
      setBusy(false)
    }
  }

  const confirmPayment = async () => {
    if (!target || !preview || phase !== 'ready' || !idempotencyKey || confirmLock.current || !session.current || session.current.invalid || session.current.targetId !== target.id || session.current.accountId !== accountId || !scope?.accountId || scope.stale || confirmedScope.current !== scope || scope.accountId !== accountId) return
    confirmLock.current = true
    setBusy(true)
    setError('')
    try {
      const response = await api.affiliates.confirmPayment(target.id, {
        lineAccountId: scope.accountId,
        expectedAmount: preview.amount,
        idempotencyKey,
        targetVersion: preview.targetVersion,
      })
      if (!response.success) {
        setError(response.error)
        return
      }
      const { kind, settlementId, amount, conversionCount } = response.data
      if (kind !== 'created') {
        setSettled({ amount, conversionCount })
        onConfirmed()
        return
      }
      if (issueStatement && !await issueStatementOf(settlementId)) {
        setSettled({ amount, conversionCount, retryId: settlementId })
        return
      }
      onConfirmed()
      onClose()
    } catch (saveFailure) {
      if (isApiErrorInstance(saveFailure) && ['SETTLEMENT_CHANGED', 'NOTHING_TO_SETTLE'].includes(saveFailure.code ?? '')) {
        /* 鍵は変えない。先に送った確定が遅れて届いても、同じ鍵なら1回だけで済む。 */
        await load(true)
        setError('確定する対象が変わったため、今回の送信では確定していません。今の内容を確かめてください。')
        return
      }
      const fieldFailure = saveErrors.capture(saveFailure)

      { if (!fieldFailure)

      setError('支払いを確定できませんでした。内容を読み直してください。') }
    } finally {
      confirmLock.current = false
      setBusy(false)
    }
  }

  const title = useMemo(
    () => `${target?.name ?? ''} への支払いを確定しますか？`,
    [target],
  )

  if (!target) return null

  return (
    <SaveErrorScope errors={saveErrors}><Dialog open title={settled ? `${target.name} への支払いは確定済みです` : title} description={settled ? undefined : '確定すると金額が固定され、振込用のデータに入ります。'} onCancel={onClose} busy={busy} error={invalidSession ? undefined : error || undefined} designNode="GqFTV" designWidth={960} footer={(<DialogActions leadingAction={<p className="min-w-0 flex-1 text-xs text-ink-faint">振込そのものはここでは行いません。振込用CSVを書き出して銀行で処理してください。</p>}>

          <>
            <Button type="button" onClick={onClose} disabled={busy} className="gap-1.5"><X size={16} />{settled ? '閉じる' : 'キャンセル'}</Button>
            {!invalidSession && settled?.retryId && scope?.accountId && !scope.stale ? (<Button type="button" variant="primary" onClick={() => { void retryStatement() }} busy={busy} busyLabel="処理中…">明細とLINEの知らせだけをやり直す</Button>) : null}
            {!invalidSession && !settled && phase === 'ready' && preview ? (<Button type="button" variant="primary" disabled={busy || !scope?.accountId || scope.stale} title={!scope?.accountId || scope.stale ? '対象を確認し直してください' : undefined} onClick={() => { void confirmPayment() }} className="gap-1.5" busy={busy} busyLabel="処理中…">
                <Check size={16} />{`${yen(preview.amount)} で確定する`}
              </Button>) : null}
          </>
        </DialogActions>)}>
        <div className="space-y-3 px-6 py-5">
      <OperationTargetSummary accounts={[{ id: scope?.accountId ?? '' }]} />
      {invalidSession ? (
        <Notice tone="warn">アカウントが変わりました。窓を閉じて選び直してください</Notice>
      ) : !scope?.accountId || scope.stale ? (
        <Notice tone="warn" message={!scope?.accountId ? '対象のLINEアカウントを確認できません。閉じてから確認し直してください。' : 'アカウントが変わりました。窓を閉じて選び直してください'} />
      ) : settled ? (
        <Notice tone="info" message={settled.retryId
          ? `支払いは確定しました（${yen(settled.amount)}・${formatNumber(settled.conversionCount)}件）。もう一度確定する必要はありません。`
          : `この支払いはすでに確定済みでした（${yen(settled.amount)}・${formatNumber(settled.conversionCount)}件）。今回の操作では、支払明細の作成もLINEの知らせもしていません。明細とLINEは、まだこの画面からは出せません。`} />
      ) : phase === 'loading' ? (
        <ListState kind="loading" title="確定する内容を読み込んでいます" />
      ) : phase === 'error' ? (
        <ListState
          kind="error"
          title="確定する内容を表示できませんでした"
          description="金額を0とは扱いません。読み直してから確定してください。"
          onRetry={() => { void load() }}
        />
      ) : phase === 'empty' ? (
        <ListState
          kind="empty"
          title="確定できる報酬はありません"
          description="保留期間を過ぎた承認済み成果があると、ここに内訳が表示されます。"
        />
      ) : preview ? (
        <div className="space-y-3">
          <dl className="grid grid-cols-2 gap-3 rounded-control bg-canvas-sunken p-4 sm:grid-cols-4">
            <div className="bg-canvas-sunken rounded-control p-3"><dt className="text-ink-faint text-xs">確定する額</dt><dd className="text-ink mt-1 text-lg font-medium">{yen(preview.amount)}</dd></div>
            <div className="bg-canvas-sunken rounded-control p-3"><dt className="text-ink-faint text-xs">成果の件数</dt><dd className="text-ink mt-1 text-lg font-medium">{formatNumber(preview.conversionCount)} 件</dd></div>
            <div className="bg-canvas-sunken rounded-control p-3"><dt className="text-ink-faint text-xs">締め日</dt><dd className="text-ink mt-1 text-lg font-medium">{dateLabel(periodTo ?? preview.closeDate)}</dd></div>
            <div className="bg-canvas-sunken rounded-control p-3"><dt className="text-ink-faint text-xs">支払日</dt><dd className="mt-1 text-lg font-medium text-success">{dateLabel(preview.paymentDate)}</dd></div>
          </dl>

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
          <Notice tone="warn" message="確定したあとに成果を却下しても、この支払いからは外れません。次の未確定期間へマイナス調整として残します。" />
          {/*
            明細の作成とLINE通知は createStatement の単一処理で同時に実行されるため、
            実際の動作に合わせて1つのチェックボックスにまとめている。
          */}
          <div className="space-y-2">
            <SaveErrorField names={["issueStatement","issue_statement"]}><Checkbox
              checked={issueStatement}
              onCheckedChange={setIssueStatement}
              description={`内訳が入った明細を作り、「${dateLabel(preview.paymentDate)} に ${yen(preview.amount)} をお振込みします」と届きます。`}
            >支払明細を作成して、この方のLINEに知らせる</Checkbox></SaveErrorField>
          </div>
        </div>
      ) : null}
        </div>
    </Dialog></SaveErrorScope>
  )
}
