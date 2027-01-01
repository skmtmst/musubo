'use client'
import { formatYen as yen } from '@line-crm/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DetailContent, DetailSection, DetailFields } from '@/components/shared/detail-content'
import OperationTargetSummary from '@/components/shared/operation-target-summary'
import { Check, Landmark, X } from 'lucide-react'
import { describeApiFailure, japaneseDetailOf, isApiErrorInstance } from '@/components/shared/api-error-message'
import Button from '@/components/shared/button'
import Checkbox from '@/components/shared/checkbox'
import RadioCard, { RadioCardGroup } from '@/components/shared/radio-card'
import Dialog, { DialogActions, DialogColumns } from '@/components/shared/dialog'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import { TableHeadRow, Td, Th } from '@/components/shared/table'
import {
  api,
  type AffiliateAccountSettlementPreview,
  type AffiliateArchiveImpact,
  type AffiliateSettlementPreview,
  type AffiliateSettlementRecord,
} from '@/lib/api'
import { invalidateApiReads } from '@/lib/api/transport/read-cache'
import { formatNumber } from '@/lib/format'
import { formatDate as polishFormatDate } from '@/lib/format'
import { Field } from '@/components/shared/form-controls'
import { emptyValue } from '@/components/shared/empty-value'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import { TextField as SharedTextField } from '@/components/shared/text-field'
import { linkProblemText } from './statement-memory'
import { asSentence, isUncertainFailure } from './uncertain-failure'
import { currentSettlementPeriod } from './display'
import { hasTransfer, isDeletedAffiliate } from './transfer'
import { PAYMENT_ROLE_PENDING, usePaymentLockedReason } from './settled-payments'
import { readHeldPaymentConfirm, replacePaymentConfirm, type HeldPaymentConfirm } from './payment-confirm-memory'
import { REFERRAL_LOCKED_REASON, useReferralChange } from './referral-change'

/*
 * 紹介を止める・アーカイブの確認（AffiliateArchiveDialog）と、1人分の支払い確定
 * （AffiliatePaymentConfirmDialog）ダイアログ。
 */

/** unchecked は、先に送った確定が済んだかを読めていない。読めるまで確定させない。 */
type LoadPhase = 'loading' | 'ready' | 'empty' | 'error' | 'unchecked'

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
      if (openScope.current !== scope || scope?.stale) return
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

/** 取り消し分の残り。unknown は読めない、shop は店のだれかに残りがあることだけが分かる。どちらも無いとは扱わない。 */
type PendingDeduction = { amount: number; maybeMore: boolean; returned?: number } | 'unknown' | 'shop'

/**
 * 月末の締めの見込みから、この人の取り消し分の残りを読む。引ききれない残りは店の合計しか無い。
 * 差し引きが報酬より小さい人は全部引けているので、店に残りがあっても、ほかの人の分と分かる。
 */
async function readPendingDeduction(affiliateId: string, accountId: string): Promise<PendingDeduction> {
  try {
    const response = await api.affiliates.settlementPreview(accountId, currentSettlementPeriod())
    if (!response.success) return 'unknown'
    const row = response.data.affiliates.find((item) => item.affiliateId === affiliateId)
    /* 反映が終わっていない成果があると、見込みの差し引きは当てにならない。 */
    if ((response.data.unsyncedRewards?.count ?? 0) > 0) return 'unknown'
    const carried = response.data.carriedDeduction?.amount
    const returned = row?.returned ?? 0
    if (row && row.deduction < row.grossAmount + returned) return { amount: row.deduction, maybeMore: false, returned }
    if (carried === undefined) return 'unknown'
    if (row && row.deduction > 0) return { amount: row.deduction, maybeMore: carried > 0, returned }
    return carried > 0 ? 'shop' : { amount: 0, maybeMore: false }
  } catch {
    return 'unknown'
  }
}

function deductionText(pending: PendingDeduction): string | null {
  if (pending === 'unknown') return '取り消し分が残っているか、確認できませんでした。残っていても、この確定では差し引かれません。'
  if (pending === 'shop') return 'この店に、差し引ききれていない取り消し分があります。この人の分かは、ここでは分かりません。月末の締めで確かめてください。'
  const back = (pending.returned ?? 0) > 0 ? `前に差し引いた分のうち ${yen(pending.returned ?? 0)} は、月末の締めで返します。この確定には入りません。` : ''
  if (pending.amount <= 0) return back || null
  return `取り消し分 ${yen(pending.amount)} は、この確定では差し引かれません。月末の締めで差し引きます。${pending.maybeMore ? 'これより多く残っているかは、ここでは分かりません。' : ''}${back}`
}

/** 送る前にすでに済んでいた確定。statement が undefined の時は、明細の状態を読めていない。 */
type SettledConfirm = Pick<AffiliateSettlementRecord, 'amount' | 'conversionCount' | 'closedAt'>
  & Partial<Pick<AffiliateSettlementRecord, 'statement' | 'statementState' | 'notificationStatus' | 'notificationRecorded' | 'statementLinkState' | 'targetVersion'>>

function settledStatementText(settled: Pick<SettledConfirm, 'statement' | 'statementState' | 'notificationStatus' | 'notificationRecorded' | 'statementLinkState'>, chosen: boolean | undefined): string {
  if (settled.statement === undefined) return '支払明細とLINEの知らせの状態は、確認できませんでした。'
  if (settled.statement === null) {
    return chosen === false
      ? '支払明細とLINEの知らせは、出さない選択で送ったので出していません。'
      : '支払明細とLINEの知らせは出ていません。「確定した支払いを見る」から出せます。'
  }
  if (settled.statementState === 'preparing') return '支払明細は、作っている途中です。少し待って、「確定した支払いを見る」から確かめてください。'
  if (settled.statementState === 'stalled') return '支払明細は、作る途中で止まりました。「確定した支払いを見る」から、もう一度作れます。'
  if (settled.notificationRecorded === false) return '支払明細は作りました。LINEで知らせたかは記録がありません。'
  if (settled.statementLinkState) return `支払明細は作りました。${linkProblemText(settled.statementLinkState)}。LINEの知らせは送れません。`
  switch (settled.notificationStatus) {
    case 'sent': return '支払明細を作り、LINEで知らせました。'
    case 'skipped': return '支払明細は作りました。LINEにつながっていないため、知らせていません。'
    case 'failed': return '支払明細は作りました。LINEの知らせは送れていません。'
    default: return '支払明細は作りました。LINEの知らせが届いたかは、確認できませんでした。'
  }
}

function settledText(settled: SettledConfirm, chosen: boolean | undefined): string {
  const closedAt = settled.closedAt ? `・${polishFormatDate(settled.closedAt)}` : ''
  return `先に送った支払いは、すでに確定済みでした（${yen(settled.amount)}・${formatNumber(settled.conversionCount)}件${closedAt}）。\n${settledStatementText(settled, chosen)}`
}

/** 確定した後に、明細か知らせで残っていること。statementId がある時は、明細は済んでいて知らせだけが残っている。 */
type StatementRest = { text: string; retryId?: string; statementId?: string }

/** 知らせを文の切れ目で改行する。最後の数文字だけが次の行へ落ちないようにする。 */
function Sentences({ children }: { children: string }) {
  return <span className="whitespace-pre-line">{children}</span>
}

const FIXED_CHOICE_REASON = '先に送った確定の結果が分かるまで、この選択は変えられません。'

export function AffiliatePaymentConfirmDialog({
  deletedPayoutStatus,
  target,
  accountId,
  settlement,
  periodTo,
  onClose,
  onConfirmed,
  onShowSettled,
}: {
  deletedPayoutStatus?: 'received'|'paid'|'failed'
  target: { id: string; name: string; amount?: number } | null
  accountId: string
  settlement: AffiliateAccountSettlementPreview['affiliates'][number] | null
  periodTo: string | null
  onClose: () => void
  onConfirmed: () => void
  /** この人の確定した支払いを開く。鍵は、結果を確かめたい確定の操作のもの。 */
  onShowSettled: (settlementKey: string) => void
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
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  /* 結果が分かっていない確定の控え。ある間は、鍵を変えない。 */
  const [held, setHeld] = useState<HeldPaymentConfirm | null>(null)
  const roleReason = usePaymentLockedReason()
  /** 済んだ確定。key はその確定を送った鍵。created は、この窓の送信で確定した後に、明細か知らせで伝えることが残っている時だけ持つ。 */
  const [settled, setSettled] = useState<{ record: SettledConfirm; key: string; chosen?: boolean; created?: StatementRest & { sent: HeldPaymentConfirm } } | null>(null)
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

  const [pendingDeduction, setPendingDeduction] = useState<PendingDeduction>('unknown')

  /**
   * 控えがあれば、先に送った確定が済んだかを鍵で確かめてから、今の対象を読む。
   * 順番が逆だと、読む間に確定された分が残って見える。済んでいた時だけ true。
   */
  const loadGeneration = useRef(0)
  const load = useCallback(async (sent: HeldPaymentConfirm | null, known?: SettledConfirm): Promise<boolean> => {
    const opened = session.current
    if (!targetId || !opened || opened.invalid || opened.targetId !== targetId || opened.accountId !== accountId) return false
    const generation = ++loadGeneration.current
    const left = () => session.current !== opened || opened.invalid || loadGeneration.current !== generation
    setPhase('loading')
    setPreview(null)
    setContact(null)
    setError('')
    if (target?.name === '削除済みの紹介者' && roleReason) {
      setPhase(roleReason === PAYMENT_ROLE_PENDING ? 'loading' : 'empty')
      return false
    }
    let found = known
    if (sent) {
      // 送った後の読み取りは、送る前に始まった取得中の答えを使わない。
      invalidateApiReads('/api/affiliate-payments')
      invalidateApiReads('/api/affiliate-settlements')
      try {
        const records = await api.affiliates.settlementRecords(targetId, accountId, sent.key)
        if (left()) return false
        if (!records.success) throw new Error(records.error)
        found = records.data.items.find((record) => record.matchesKey) ?? known
      } catch {
        if (left()) return false
        if (!known) {
          setPhase('unchecked')
          return false
        }
      }
      if (found) {
        replacePaymentConfirm(accountId, targetId, sent, null)
        setHeld(null)
        setIdempotencyKey(crypto.randomUUID())
        setStatementKey(crypto.randomUUID())
        setSettled({ record: found, key: sent.key, chosen: found.targetVersion ? sent.choices[found.targetVersion] : undefined })
        onConfirmed()
      }
    }
    const done = Boolean(found)
    let loadedPreview: AffiliateSettlementPreview | null = null
    try {
      const [response, deduction] = await Promise.all([api.affiliates.paymentPreview(targetId, accountId), readPendingDeduction(targetId, accountId)])
      if (left()) return done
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
      loadedPreview = response.data
      setPendingDeduction(deduction)
      setPreview(response.data)
      setPhase(response.data.conversionCount === 0 ? 'empty' : 'ready')
    } catch (saveFailure) {
      if (left()) return done
      saveErrors.capture(saveFailure)
      setPhase('error');

      return done
    }
    // 依頼先の連絡手段は別口。削除済みの紹介者は連絡先も消去済みのため取得しない。
    if (isDeletedAffiliate(loadedPreview)) {
      setContact(null)
      return done
    }
    try {
      const detail = await api.affiliates.get(targetId);

      if (left()) return done

      const row = detail.success && detail.data
        ? (detail.data as typeof detail.data & { friendId?: string | null })
        : null
      setContact(row ? { friendId: row.friendId ?? null, email: row.email ?? null } : null)
    } catch (saveFailure) {
      if (left()) return done
      saveErrors.capture(saveFailure)
      setContact(null)
    }
    return done
  }, [accountId, onConfirmed, targetId, saveErrors, roleReason, target?.name])

  /** 控えがあれば、同じ鍵と、送った時の選択で続ける。 */
  const resume = useCallback(() => {
    const saved = targetId ? readHeldPaymentConfirm(accountId, targetId) : null
    setHeld(saved)
    setIdempotencyKey(saved?.key ?? crypto.randomUUID())
    setStatementKey(saved?.statementKey ?? crypto.randomUUID())
    setIssueStatement(saved?.choices[saved.version] ?? true)
    setSettled(null)
    void load(saved)
  }, [accountId, load, targetId])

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
    resume()
  }, [resume, targetId])

  const previousRoleReason = useRef(roleReason)
  useEffect(() => {
    const changed = previousRoleReason.current !== roleReason
    previousRoleReason.current = roleReason
    if (changed && target?.name === '削除済みの紹介者' && session.current && !session.current.invalid) void load(held)
  }, [roleReason, target?.name, load, held])

  /* 一度送った版の選択は、結果が分かるまで変えない。画面・控え・明細の発行は、どれもこの値を使う。 */
  const fixedChoice = preview ? held?.choices[preview.targetVersion] : undefined
  const statementChoice = fixedChoice ?? issueStatement

  /** 送った後に、店を替えた・窓が別の人に替わった・画面を離れた、のどれかが起きたかを見る。 */
  const watchLeaving = () => {
    const opened = session.current
    const from = confirmedScope.current
    return () => !mounted.current || !opened || session.current !== opened || opened.invalid || confirmedScope.current !== from || Boolean(from?.stale)
  }

  /**
   * 明細を作ってLINEで知らせる。確定は送らない。同じ鍵なので、やり直しても明細と知らせは1つだけ。
   * 明細のIDを渡した時は、その明細の知らせだけを送り直し、明細は作らない。
   * 済めば null。伝えることが残れば、その文と、やり直せる時の番号を返す。
   */
  const issueStatementOf = async (settlementId: string, sent: HeldPaymentConfirm, left: () => boolean, statementId?: string): Promise<StatementRest | null> => {
    if (!target || !scope?.accountId) return null
    try {
      const lines = { lineAccountId: scope.accountId, settlementId, affiliateId: target.id }
      const response = statementId
        ? await api.affiliates.resendStatementNotice(statementId, lines)
        : await api.affiliates.createStatement({ ...lines, expectedVersion: 1 }, sent.statementKey)
      if (!response.success) throw new Error(response.error)
      const { notificationStatus: status, notificationRecorded, statementLinkState } = response
      if (status === 'sent') return null
      const issuedId = 'statementId' in response.data ? response.data.statementId : response.data.id
      const text = settledStatementText({ statement: { id: issuedId, createdAt: '', expiresAt: null }, notificationStatus: status, notificationRecorded, statementLinkState }, true)
      return status === 'failed' && response.notificationRetryable && !statementLinkState && issuedId
        ? { text: `${text}知らせだけを送り直せます。`, retryId: settlementId, statementId: issuedId }
        : { text }
    } catch (saveFailure) {
      /* 明細のIDを指した送り直しが断られた時は、その明細が無いか、状態が変わっている。同じIDではやり直させない。 */
      if (statementId && isApiErrorInstance(saveFailure) && [404, 409].includes(saveFailure.status)) {
        invalidateApiReads('/api/affiliate-payments')
        return { text: `${asSentence(describeApiFailure(saveFailure, '送り直し'))}\n「確定した支払いを見る」から、今の状態を確かめてください。` }
      }
      if (!left()) saveErrors.capture(saveFailure)
      return {
        text: statementId
          ? isUncertainFailure(saveFailure)
            ? 'LINEの知らせを送り直せたかは、確認できませんでした。\nやり直しても、届いた知らせをもう一度送ることはありません。'
            : 'LINEの知らせを送り直せませんでした。明細はそのまま残っています。'
          : isUncertainFailure(saveFailure)
          ? '支払明細とLINEの知らせが済んだかは、確認できませんでした。\nやり直しても、明細と知らせは1つだけです。'
          : isApiErrorInstance(saveFailure) && saveFailure.code === 'STATEMENT_PREPARING'
          ? '支払明細を作っている途中です。知らせは送っていません。\n少し待ってから、もう一度押してください。'
          : '支払明細とLINE通知を作れませんでした。明細と知らせだけをやり直せます。',
        retryId: settlementId,
        statementId,
      }
    }
  }

  const retryStatement = async () => {
    const { retryId, sent, statementId } = settled?.created ?? {}
    if (roleReason || !target || !settled || !retryId || !sent || confirmLock.current || invalidSession || !session.current || !scope?.accountId || scope.stale || confirmedScope.current !== scope) return
    const left = watchLeaving()
    const lineAccountId = scope.accountId
    confirmLock.current = true
    setBusy(true)
    setError('')
    try {
      const rest = await issueStatementOf(retryId, sent, left, statementId)
      if (!rest?.retryId) replacePaymentConfirm(lineAccountId, target.id, sent, null)
      if (left()) return
      onConfirmed()
      if (rest) setSettled({ ...settled, created: { ...rest, sent } })
      else onClose()
    } finally {
      confirmLock.current = false
      setBusy(false)
    }
  }

  const confirmPayment = async () => {
    if (!target || !preview || phase !== 'ready' || !idempotencyKey || confirmLock.current || !session.current || session.current.invalid || session.current.targetId !== target.id || session.current.accountId !== accountId || !scope?.accountId || scope.stale || confirmedScope.current !== scope || scope.accountId !== accountId) return
    const lineAccountId = scope.accountId
    const { amount, targetVersion } = preview
    const sent: HeldPaymentConfirm = {
      key: idempotencyKey, operation: crypto.randomUUID(), statementKey, name: target.name, version: targetVersion, unsure: true,
      choices: { ...held?.choices, [targetVersion]: statementChoice },
    }
    const left = watchLeaving()
    /* 返事を待つ間に画面を読み直しても続けられるよう、送る前に残す。控えが窓を開いた時と違えば、送らずに今の控えから確かめ直す。 */
    if (!replacePaymentConfirm(lineAccountId, target.id, held, sent)) {
      resume()
      return
    }
    confirmLock.current = true
    setBusy(true)
    setError('')
    setSettled(null)
    try {
      const response = await api.affiliates.confirmPayment(target.id, {
        lineAccountId,
        expectedAmount: amount,
        idempotencyKey,
        targetVersion,
      })
      if (!response.success) throw new Error(response.error)
      const { kind, settlementId, ...record } = response.data
      if (kind !== 'created') {
        if (left()) return
        await load(sent, record)
        return
      }
      /* 明細が済むまでは、確定済みの控えを残す。店を替えた後なら、明細とLINEへは進まない。 */
      const issue = sent.choices[targetVersion]
      replacePaymentConfirm(lineAccountId, target.id, sent, issue ? { ...sent, unsure: false, confirmed: true } : null)
      if (left()) return
      setHeld(null)
      const rest = issue ? await issueStatementOf(settlementId, sent, left) : null
      if (!rest?.retryId) replacePaymentConfirm(lineAccountId, target.id, sent, null)
      if (left()) return
      onConfirmed()
      if (rest) setSettled({ record, key: sent.key, created: { ...rest, sent } })
      else onClose()
    } catch (saveFailure) {
      if (isUncertainFailure(saveFailure)) {
        if (left()) return
        setHeld(sent)
        // この後に親が読む一覧も、送る前に始まった取得中の答えを使わない。
        invalidateApiReads('/api/affiliate-payments')
        onConfirmed()
        await load(sent)
        return
      }
      if (isApiErrorInstance(saveFailure) && ['SETTLEMENT_CHANGED', 'NOTHING_TO_SETTLE'].includes(saveFailure.code ?? '')) {
        /* 今回の送信は断られたが、同じ鍵の先の送信は処理中かもしれない。控えも鍵も残し、版だけ新しくする。 */
        const kept = { ...sent, unsure: held?.unsure ?? false }
        replacePaymentConfirm(lineAccountId, target.id, sent, kept)
        if (left()) return
        setHeld(kept)
        const found = await load(kept)
        if (!found && !left()) setError('確定する対象が変わったため、今回の送信では確定していません。今の内容を確かめてください。')
        return
      }
      replacePaymentConfirm(lineAccountId, target.id, sent, held)
      if (left()) return
      if (held?.unsure) {
        setError('送り直しを受け付けてもらえませんでした。先に送った確定が済んだかは、まだ分かりません。')
        return
      }
      if (isApiErrorInstance(saveFailure) && ['SETTLEMENT_CARRY_PENDING', 'SETTLEMENT_REWARDS_UNSYNCED'].includes(saveFailure.code ?? '')) {
        setError(japaneseDetailOf(saveFailure) || '確定できませんでした。「月次で締める」から確かめてください。')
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

  const missing = '先に送った確定の記録は、まだ見つかりません（処理中のことがあります）。\n'
  const unsureText = phase === 'unchecked'
    ? held?.confirmed
      ? '支払いは確定しました。支払明細とLINEの知らせが済んだかは、確認できませんでした。\n通信を確かめて、もう一度確かめてください。'
      : '先に送った確定が済んだか、確認できませんでした。確かめられるまで、確定はできません。\n通信を確かめて、もう一度確かめてください。'
    : !held?.unsure || phase === 'loading'
      ? null
      : phase === 'empty'
        ? `${missing}今、確定できる報酬はありません。少し待ってから、もう一度確かめてください。`
        : phase === 'ready' && preview?.targetVersion !== held.version
          ? `${missing}確定する対象は、送った時から変わっています。今の内容を確かめてから押してください。\n先に送った分が後から済んでも、確定は1回だけです。`
          : phase === 'ready'
            ? `${missing}もう一度押しても、確定は1回だけです。`
            : missing.trim()

  const deductionNote = deductionText(pendingDeduction)

  const title = useMemo(
    () => `${target?.name ?? ''} への支払いを確定しますか？`,
    [target],
  )

  if (!target) return null

  const usable = !invalidSession && Boolean(scope?.accountId) && !scope?.stale
  /* この窓で確定した後は、読んであった対象をもう確定させない。 */
  const created = settled?.created
  const deleted = target.name === '削除済みの紹介者' || Boolean(preview && isDeletedAffiliate(preview))
  const receiptOnly = deleted && phase === 'empty' && !held?.unsure && !settled && !invalidSession
  const finished = Boolean(created) || (Boolean(settled) && phase === 'empty')

  return (
    <SaveErrorScope errors={saveErrors}><Dialog open title={receiptOnly ? '削除済みの紹介者の支払い' : finished ? `${target.name} への支払いは確定済みです` : title} description={receiptOnly ? '振り込んだか確かめるための控えです。' : finished ? undefined : '確定すると、この金額で固定されます。'} onCancel={onClose} busy={busy} error={invalidSession ? undefined : error || undefined} designNode="GqFTV" designWidth={960} footer={receiptOnly ? undefined : (<DialogActions align="center" leadingAction={<p className="min-w-0 flex-1 text-xs text-ink-faint">振込そのものはここでは行いません。1件ずつ確定した分は、振込用CSVに入りません。</p>}>

          <>
            <Button type="button" onClick={onClose} disabled={busy} className="gap-1.5"><X size={16} />{finished ? '閉じる' : 'キャンセル'}</Button>
            {usable && settled ? (<Button type="button" disabled={busy} onClick={() => { onClose(); onShowSettled(settled.key) }}>確定した支払いを見る</Button>) : null}
            {usable && created?.retryId ? (<Button type="button" variant="primary" lockedReason={roleReason} onClick={() => { void retryStatement() }} busy={busy} busyLabel="処理中…">{created.statementId ? 'LINEの知らせだけを送り直す' : '明細とLINEの知らせだけをやり直す'}</Button>) : null}
            {usable && !created && (phase === 'unchecked' || (held?.unsure && phase !== 'loading')) ? (
              <Button type="button" disabled={busy} onClick={() => { void load(held) }}>{held?.confirmed ? '今の状態を確かめる' : '確定できたか確かめる'}</Button>
            ) : null}
            {!invalidSession && !created && phase === 'ready' && preview ? (<Button type="button" variant="primary" disabled={busy || !scope?.accountId || scope.stale} title={!scope?.accountId || scope.stale ? '対象を確認し直してください' : undefined} lockedReason={roleReason} onClick={() => { void confirmPayment() }} className="gap-1.5" busy={busy} busyLabel="処理中…">
                <Check size={16} />{`${yen(preview.amount)} で確定する`}
              </Button>) : null}
          </>
        </DialogActions>)}>
        <div className="w-full space-y-3">

      {settled && !invalidSession ? <div><Notice tone="info"><Sentences>{created
        ? `支払いは確定しました（${yen(settled.record.amount)}・${formatNumber(settled.record.conversionCount)}件）。\n${created.text}`
        : settledText(settled.record, settled.chosen)}</Sentences></Notice></div> : null}
      {unsureText && usable ? <div><Notice tone="warn" role="alert"><Sentences>{unsureText}</Sentences></Notice></div> : null}
      {invalidSession ? (
        <>
          <OperationTargetSummary accounts={[{ id: scope?.accountId ?? '' }]} />
          <Notice tone="warn">アカウントが変わりました。窓を閉じて選び直してください</Notice>
        </>
      ) : !scope?.accountId || scope.stale ? (
        <>
          <OperationTargetSummary accounts={[{ id: scope?.accountId ?? '' }]} />
          <Notice tone="warn" message={!scope?.accountId ? '対象のLINEアカウントを確認できません。閉じてから確認し直してください。' : 'アカウントが変わりました。窓を閉じて選び直してください'} />
        </>
      ) : phase === 'loading' ? (
        <>
          <OperationTargetSummary accounts={[{ id: scope?.accountId ?? '' }]} />
          <ListState kind="loading" title="確定する内容を読み込んでいます" />
        </>
      ) : created || phase === 'unchecked' ? (
        <OperationTargetSummary accounts={[{ id: scope?.accountId ?? '' }]} />
      ) : phase === 'error' ? (
        <>
          <OperationTargetSummary accounts={[{ id: scope?.accountId ?? '' }]} />
          <ListState
            kind="error"
            title="確定する内容を表示できませんでした"
            description="金額を0とは扱いません。読み直してから確定してください。"
            onRetry={() => { void load(held) }}
          />
        </>
      ) : receiptOnly ? (
        <DetailContent><DetailSection label="支払いの控え"><DetailFields>
          <div><dt>登録していた名前</dt><dd>{preview?.retainedNameAccess ? preview.retainedName || '名前は残っていません' : 'オーナーか管理者が確かめられます'}</dd></div>
          {target.amount != null ? <div><dt>{deletedPayoutStatus === 'received' ? '振込の確認が要る額' : 'この締めの額'}</dt><dd>{yen(target.amount)}</dd></div> : null}
        </DetailFields></DetailSection><OperationTargetSummary accounts={[{ id: scope?.accountId ?? '' }]} /></DetailContent>
      ) : phase === 'empty' ? (
        <>
          <OperationTargetSummary accounts={[{ id: scope?.accountId ?? '' }]} />
          <ListState
            kind="empty"
            title="確定できる報酬はありません"
            description="保留期間を過ぎた承認済み成果があると、ここに内訳が表示されます。"
          />
        </>
      ) : preview ? (
        <>
        {deleted ? <DetailContent><DetailSection label="支払いの控え"><DetailFields>
          <div><dt>登録していた名前</dt><dd>{preview.retainedNameAccess ? preview.retainedName || '名前は残っていません' : 'オーナーか管理者が確かめられます'}</dd></div>
          {target.amount != null ? <div><dt>{deletedPayoutStatus === 'received' ? '振込の確認が要る額' : 'この締めの額'}</dt><dd>{yen(target.amount)}</dd></div> : null}
        </DetailFields></DetailSection></DetailContent> : null}
        <DialogColumns
          summary={
            <div className="space-y-3">
              <OperationTargetSummary accounts={[{ id: scope?.accountId ?? '' }]} />
              <dl className="grid grid-cols-2 gap-3 rounded-control bg-canvas-sunken p-4 sm:grid-cols-3">
                <div className="min-w-0"><dt className="text-ink-faint text-xs">確定する額</dt><dd className="text-ink mt-1 whitespace-nowrap text-lg font-medium">{yen(preview.amount)}</dd></div>
                <div className="min-w-0"><dt className="text-ink-faint text-xs">成果の件数</dt><dd className="text-ink mt-1 whitespace-nowrap text-lg font-medium">{formatNumber(preview.conversionCount)} 件</dd></div>
                <div className="min-w-0"><dt className="text-ink-faint text-xs">締め日</dt><dd className="text-ink mt-1 whitespace-nowrap text-lg font-medium">{dateLabel(periodTo ?? preview.closeDate)}</dd></div>
              </dl>

              <div className="border-hairline overflow-hidden rounded-control border">
                <table className="w-full text-sm">
                  <thead><TableHeadRow><Th>案件</Th><Th align="right">認めた</Th><Th align="right">1件の報酬</Th><Th align="right">小計</Th></TableHeadRow></thead>
                  <tbody className="divide-hairline divide-y">
                    {preview.breakdown.map((line) => (
                      <tr key={line.offerName}><Td emphasis="name">{line.offerName}</Td><Td align="right">{formatNumber(line.conversions)}件</Td><Td align="right">{line.unitReward == null ? emptyValue('unknown') : yen(line.unitReward)}</Td><Td align="right" emphasis="amount">{yen(line.subtotal)}</Td></tr>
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
            </div>
          }
        >
          <div className="space-y-3">
            {deductionNote ? <div><Notice tone="warn" message={deductionNote} /></div> : null}

            <div className="flex items-center gap-3 rounded-control border border-hairline bg-canvas-sunken px-4 py-3 text-sm">
              <Landmark size={20} className="shrink-0 text-ink-faint" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                {isDeletedAffiliate(preview) ? (
                  <>
                    <p className="text-sm font-semibold text-ink">振込先　口座情報を消去済み</p>
                    <p className="mt-0.5 text-xs text-ink-faint">
                      {deletedPayoutStatus === 'received' ? '書き出したCSVに入っています。振り込んだか確かめてください。' : deletedPayoutStatus === 'paid' ? '支払い済みです。口座の情報を消去しています。' : deletedPayoutStatus === 'failed' ? '振込ができていません。手で精算してください。' : '口座の情報を消したため、自動では振り込めません。手で精算してください。'}
                    </p>
                  </>
                ) : (
                  <>
                    <p className="text-sm font-semibold text-ink">振込先　{settlement?.bankProfileRegistered ? '登録済み' : '登録されていません'}</p>
                    <p className="mt-0.5 text-xs text-ink-faint">
                      口座番号は本人だけに表示します。登録と修正は、本人が自分のLINEから行います。
                    </p>
                  </>
                )}
              </div>
              {/*
                未登録のときは「直す」ではなく、本人へ依頼する実際の導線だけを出す。
                連絡手段が無い・読めなかったときや削除済みの紹介者には、押せる形の飾りは置かない。
              */}
              {!isDeletedAffiliate(preview) && hasTransfer(preview) && !settlement?.bankProfileRegistered ? (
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
                checked={statementChoice}
                onCheckedChange={setIssueStatement}
                disabled={fixedChoice !== undefined}
                aria-description={fixedChoice !== undefined ? FIXED_CHOICE_REASON : undefined}
                description={deleted ? '明細を作ります。LINEにはつながっていないため、お知らせは送りません' : `明細を作り、「支払明細を発行しました。確定額: ${yen(preview.amount)}」と、明細を開くリンクを送ります。`}
              >{deleted ? '支払明細を作成する' : '支払明細を作成して、この方のLINEに知らせる'}</Checkbox></SaveErrorField>
              {fixedChoice !== undefined ? <p className="text-xs text-ink-secondary">{FIXED_CHOICE_REASON}</p> : null}
            </div>
          </div>
        </DialogColumns>
        </>
      ) : null}
        </div>
    </Dialog></SaveErrorScope>
  )
}
