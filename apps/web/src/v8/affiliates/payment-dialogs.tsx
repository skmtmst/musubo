'use client'
import { readStaffIdentity } from '@/lib/staff-identity-state'
import { reconcilePayoutExport, announceAwayPayout } from './payout-export-memory'
import { whosePassword } from '@/components/shared/step-up-dialog'
import { describeApiFailure, isApiErrorInstance } from '@/components/shared/api-error-message'
import { useEffect, useRef, useState } from 'react'
import { CircleHelp, Download, FileText, Lock } from 'lucide-react'
import {
  api,
  type AffiliateAccountSettlementPreview,
  type AffiliateAccountSettlementResult,
  type AffiliatePayoutBatch,
  type AffiliateSettlementResume,
} from '@/lib/api'
import { formatNumber } from '@/lib/format'
import { isUncertainFailure } from './uncertain-failure'
import { beginClose, readHeldClose, replaceHeldClose, type HeldClose } from './settlement-close-memory'
import { readSessionSnapshot } from '@/lib/session-snapshot'
import Button from '@/components/shared/button'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import Dialog from '@/components/shared/dialog'
import OperationTargetSummary from '@/components/shared/operation-target-summary'
import OtpInput from '@/components/shared/otp-input'
import { formatDate, formatYen, periodText } from './display'
import styles from './affiliates.module.css'
import { Field } from '@/components/shared/form-controls'
import { SaveErrorField, useSaveFormErrors, SaveErrorScope } from '@/components/shared/save-form-errors'
import Notice from '@/components/shared/notice'
import { TextField as SharedTextField } from '@/components/shared/text-field'
import { notifyToast } from '@/components/shared/toast'
import { invalidateApiReads } from '@/lib/api/transport/read-cache'
import { holdPayoutExport, readHeldPayoutExport, releasePayoutExport } from './payout-export-memory'
import { NO_PAYOUT_FILE, hasNoPayoutFile, batchCountText, lacksBank, needsManualSettlement, transferCounts } from './transfer'
import { SentenceLines, WholeSentence } from './unconfirmed-bulk'
import { UnsyncedRewards } from './unsynced-rewards'

/** 今読んだ締めの台帳。show は、読んだこの台帳をそのまま画面に出す（期間から取り直さない）。 */
export type ReadLedger = { ledger: AffiliateSettlementResume; show: () => void }

/**
 * 締めを送った後の知らせ。1文ずつ並べ、言葉の途中で割らない。
 * lost は返事が途切れた時、refused は断られた時、tooMany は件数が多すぎて断られた時、
 * debitLeft は差し引いた分をもう一度返す必要があって断られた時（left は人数とその額）、
 * unsynced は取り消しか承認の反映が終わっていない成果があって断られた時（left は件数と、画面から直せない件数と、直せる成果の友だちの名前）、
 * earlier は、その前に送った締めが済んだか分からないまま断られた時（この間は「何も締めていない」と言わない）、
 * duplicate は前に送った締めが済んでいた時（result はその締めの中身。今の対象とは額も件数も違うことがある）。
 */
type DebitLeft = { affiliateCount: number; amount: number }
type UnsyncedLeft = NonNullable<AffiliateAccountSettlementPreview['unsyncedRewards']>
/** 押し直しても通らない断り。もう押す物が無いので、窓は［閉じる］だけにする。 */
type Stopped = { reason: 'tooMany'; earlier: boolean } | { reason: 'debitLeft'; earlier: boolean; left: DebitLeft | null }
  | { reason: 'unsynced'; earlier: boolean; left: UnsyncedLeft | null }
type Rereading =
  | { reason: 'lost'; stage: 'reading' }
  | { reason: 'refused'; stage: 'reading'; earlier: boolean }
  | Stopped & { stage: 'reading' }
  | { reason: 'duplicate'; stage: 'reading'; result: AffiliateAccountSettlementResult; sent: HeldClose }
type CloseCheck =
  | Rereading
  | { reason: 'unreadable'; stage: 'unreadable'; target: Rereading }
  | { reason: 'lost'; stage: 'open' }
  | { reason: 'refused'; stage: 'open'; earlier: boolean }
  | Stopped & { stage: 'open' }
  | { reason: 'duplicate'; stage: 'other'; result: AffiliateAccountSettlementResult; other: AffiliateSettlementResume }

const isStopped = <T extends { reason: string }>(about: T | null): about is T & Stopped => about?.reason === 'tooMany' || about?.reason === 'debitLeft' || about?.reason === 'unsynced'

/** 反映が終わっていない成果があって締められない理由と、その直し方。画面から直せない分は、直せるとは言わない。 */
export function unsyncedReason(): string[] {
  return ['取り消しか承認の反映が終わっていない成果があるため、', 'まだ締められません。']
}
export function unsyncedFix(left: UnsyncedLeft | null): string[] {
  if (!left) return ['残っている件数を読めませんでした。', 'ページを読み直して確かめてください。']
  const fixable = left.count - left.unfixableCount
  const more = fixable - left.friendNames.length
  const names = left.friendNames.length === 0 ? [] : [`対象：${left.friendNames.join('、')}${more > 0 ? ` ほか ${formatNumber(more)} 件` : ''}`]
  return [
    ...(fixable > 0 ? [
      `成果承認から直せるのは ${formatNumber(fixable)} 件です。`, ...names,
      '「成果承認」のタブの「よく使う絞り込み」で、', '「認めなかった」か「認めた」を選びます。',
      'その成果の「…」から［残りの処理をやり直す］を押してください。',
    ] : []),
    ...(left.unfixableCount > 0
      ? [`${fixable > 0 ? 'ほかの' : '残りの'} ${formatNumber(left.unfixableCount)} 件は、この画面からは直せません。`, '運営へお問い合わせください。']
      : ['終わると締められます。']),
  ]
}

function stoppedReason(about: Stopped): string[] {
  if (about.reason === 'tooMany') return ['成果が多すぎて、一度に締められません。']
  if (about.reason === 'unsynced') return unsyncedReason()
  return [
    '差し引いた分を、もう一度返す必要がある人がいるため、', 'まだ締められません。',
    ...(about.left ? [`対象は ${formatNumber(about.left.affiliateCount)} 人、${formatYen(about.left.amount)} です。`] : []),
  ]
}

function closeCheckSentences(check: CloseCheck, left: boolean): string[] {
  const about = check.stage === 'unreadable' ? check.target : check
  if (about.reason === 'duplicate') {
    const heading = `前に送った操作で、締めてありました（${closedSummary(about.result)}）。`
    if (about.stage === 'other') return [heading, `同じ期間に、別の締め（${closedSummary(about.other)}）もあります。`, OTHER_CLOSE_STATEMENTS]
    return check.stage === 'reading'
      ? [heading, '締めた記録を読み出しています。']
      : [heading, '締めた記録を、まだ読み出せていません。', '少し待って、読み直してください。']
  }
  const lost = about.reason === 'lost'
  const earlier = !lost && about.earlier
  const heading = lost ? ['期間を締められたか、確認できませんでした。']
    : isStopped(about) ? [...stoppedReason(about), earlier ? EARLIER_UNSURE : '何も締めていません。']
      : earlier ? ['締める内容が変わったため、今の送信は通りませんでした。', EARLIER_UNSURE] : ['締める成果か差し引きが変わったため、締めていません。']
  if (check.stage === 'reading') return [...heading, '今の状態を読み直しています。']
  if (check.stage === 'unreadable') return [...heading, '今の状態も読み直せませんでした。', '通信を確かめて、読み直してください。']
  /* 記録が無くても、送った締めが後から届くことがある。締めていないとは言い切らない。 */
  if (lost) return [...heading, '締めた記録は、まだ見つかりません。', '少し待って、読み直してください。', 'もう一度［締める］を押しても、二重には締めません。']
  const wait = earlier ? ['少し待って、読み直してください。'] : []
  if (isStopped(about)) return [...heading, ...wait, ...(about.reason === 'unsynced' ? [] : ['担当へ連絡してください。'])]
  if (!left) return [...heading, '今、締められる成果はありません。', ...wait]
  return [...heading, '今の内容に替えました。', '確かめてから、もう一度［締める］を押してください。', ...(earlier ? ['押しても、二重には締めません。'] : [])]
}

const EARLIER_UNSURE = '前に送った締めが済んだかは、まだ確認できません。'

export const OTHER_CLOSE_STATEMENTS = '前の締めの明細は、その人の「確定した支払い」から出せます。'

/** 今の送信では締めていないと、サーバーが言い切った時の番号。前に送った締めが後から済むことは、この番号では否定できない。 */
const NOT_CLOSED_CODES = new Set(['VERSION_CONFLICT', 'NOTHING_TO_CLOSE', 'IDEMPOTENCY_CONFLICT', 'TOO_MANY_TO_CLOSE', 'DEDUCTION_LEFT', 'REWARD_SYNC_LEFT'])

function debitLeftOf(data: unknown): DebitLeft | null {
  const left = data as { affiliateCount?: unknown; amount?: unknown } | null | undefined
  return typeof left?.affiliateCount === 'number' && typeof left.amount === 'number' ? { affiliateCount: left.affiliateCount, amount: left.amount } : null
}

function unsyncedLeftOf(data: unknown): UnsyncedLeft | null {
  const left = data as { count?: unknown; unfixableCount?: unknown; friendNames?: unknown } | null | undefined
  if (typeof left?.count !== 'number' || typeof left.unfixableCount !== 'number') return null
  return { count: left.count, unfixableCount: left.unfixableCount, friendNames: Array.isArray(left.friendNames) ? left.friendNames.filter((name): name is string => typeof name === 'string') : [] }
}

/** 締める物があるか。成果が無くても、返す分だけで締められる。 */
export const hasCloseTargets = (preview: Pick<AffiliateAccountSettlementPreview, 'conversionCount' | 'totalReturned'>) =>
  preview.conversionCount > 0 || (preview.totalReturned ?? 0) > 0
/** 払う額の内訳。差し引きも返す分も無ければ、元の報酬だけになる。 */
export const amountBreakdown = (input: { gross: number; deduction: number; returned: number }, deductionWord: string) => [
  `元の報酬 ${formatYen(input.gross)}`,
  ...(input.deduction > 0 ? [`− ${deductionWord} ${formatYen(input.deduction)}`] : []),
  ...(input.returned > 0 ? [`＋ 返す分 ${formatYen(input.returned)}`] : []),
].join(' ')

export const closedSummary = (result: Pick<AffiliateAccountSettlementResult, 'totalAmount' | 'conversionCount'>) =>
  `${formatYen(result.totalAmount)}・${formatNumber(result.conversionCount)} 件`

/*
 * 支払いのタブの窓。
 * - 期間を締める（確かめ）：★V8-B （520幅）。締めの口・合言葉（冪等キー）・0円で外れた成果の
 *   知らせは app/affiliates/payment-tab.tsx の SettlementCloseDialog と同じ。見た目だけ絵どおりに
 *   （対象・合計・振込先が未登録の人の知らせ・やめる／締める）。払う相手ごとの内訳は表のタブに出ている。
 * - 銀行用 CSV の本人確認：PayoutStepUpDialog を写した（。この担当の板ではない）。
 */

export function SettlementCloseDialog({
  preview,
  accountId,
  onClose,
  onClosed,
  onFoundClosed,
  readLedger,
  onPreview,
  onSent,
  onUnsyncedChanged,
}: {
  preview: AffiliateAccountSettlementPreview | null
  accountId: string
  onClose: () => void
  onClosed: (result: AffiliateAccountSettlementResult) => void
  /** 締め済みだと分かり、その台帳を画面に出した時。duplicate は、前に送った締めそのものだった時。 */
  onFoundClosed: (reason: 'lost' | 'refused' | 'duplicate', ledger: AffiliateSettlementResume) => void
  /** この期間の台帳を新しく読む。無ければ null、読めなければ例外。 */
  readLedger: (period: { periodFrom: string; periodTo: string }) => Promise<ReadLedger | null>
  /** 読み直した今の対象。窓と一覧の額を同じにする。 */
  onPreview: (preview: AffiliateAccountSettlementPreview) => void
  /** 送った締めの結果が、分かった・分からないのどちらかに変わった時。後ろの一覧の状態も描き直す。 */
  onSent: () => void
  /** 止めている成果の残りの処理が済んだ時に呼ぶ。後ろの見込みを読み直させる。 */
  onUnsyncedChanged: () => void
}) {
  const saveErrors = useSaveFormErrors()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [check, setCheck] = useState<CloseCheck | null>(null)
  /* 今開いている窓の番号。店・期間・窓が替わった後に届いた返事は、番号が違うので画面に出さない。 */
  const opened = useRef(0)
  const account = useRef(accountId)
  account.current = accountId
  /* 返事や照合を待つ間に店を替えていたら、前の店の結果は画面に入れず、短い知らせだけにする。
     締めたと言うのは、送った締めへの返事で分かった時だけ。後から読んだ台帳は別の締めかもしれないので、成立の証拠にしない。 */
  const tellLeftAccount = (closed: boolean) => {
    if (account.current === accountId) return
    if (closed) notifyToast('切り替え前の店の期間を締めました。その店に戻ると続けられます。', { tone: 'info' })
    else notifyToast('切り替え前の店の締めが済んだか、確認できていません。その店に戻って確かめてください。', { tone: 'error' })
  }
  const periodKey = preview ? `${preview.periodFrom} ${preview.periodTo}` : ''
  const scope = preview ? `${accountId} ${periodKey}` : ''

  useEffect(() => {
    if (!scope) return
    setBusy(false)
    setError('')
    const [periodFrom, periodTo] = periodKey.split(' ')
    setCheck(readHeldClose(accountId, { periodFrom, periodTo })?.unsure ? { reason: 'lost', stage: 'open' } : null)
    return () => { opened.current += 1 }
  }, [accountId, periodKey, scope])

  const excludedZero = preview?.excludedZeroAmount ?? null
  const missing = preview?.affiliates.filter(lacksBank) ?? []
  const manualPayees = preview?.affiliates.filter(needsManualSettlement) ?? []
  const manualAmount = manualPayees.reduce((sum, item) => sum + item.amount, 0)
  const counts = preview ? transferCounts(preview.affiliates) : null

  /*
   * 締まったと分からない時は、台帳を読んで示す。取得中の読み取りは送る前の物かもしれないので使わない。
   * 今の対象に替えるのは、サーバーが締めていないと答えた時だけ。結果が分からない間は、送った時の額を出したままにする。
   */
  const readAgain = async (target: Rereading) => {
    if (!preview) return
    const turn = opened.current
    const period = { periodFrom: preview.periodFrom, periodTo: preview.periodTo }
    setBusy(true)
    setCheck(target)
    try {
      const [found, latest] = await Promise.all([
        readLedger(period),
        target.reason === 'refused' ? api.affiliates.settlementPreview(accountId, period) : null,
      ])
      if (opened.current !== turn) { tellLeftAccount(target.reason === 'duplicate'); return }
      if (target.reason === 'duplicate') {
        if (!found) throw new Error('closed settlement not readable yet')
        replaceHeldClose(accountId, period, target.sent, null)
        found.show()
        if (found.ledger.settlementId !== target.result.settlementId) {
          setCheck({ reason: 'duplicate', stage: 'other', result: target.result, other: found.ledger })
          return
        }
      } else if (found) found.show()
      if (found) {
        onFoundClosed(target.reason === 'duplicate' ? 'duplicate' : target.reason === 'lost' || target.earlier ? 'lost' : 'refused', found.ledger)
        onClose()
        return
      }
      if (target.reason === 'refused') {
        if (!latest?.success || !Array.isArray(latest.data.affiliates)) throw new Error('settlement preview unavailable')
        onPreview(latest.data)
        setCheck({ ...target, stage: 'open' })
      } else if (isStopped(target)) setCheck({ ...target, stage: 'open' })
      else setCheck({ reason: 'lost', stage: 'open' })
    } catch {
      if (opened.current === turn) setCheck({ reason: 'unreadable', stage: 'unreadable', target })
      else tellLeftAccount(target.reason === 'duplicate')
    } finally {
      if (opened.current === turn) setBusy(false)
    }
  }

  const closeSettlement = async () => {
    if (!preview || busy) return
    const turn = opened.current
    const period = { periodFrom: preview.periodFrom, periodTo: preview.periodTo }
    const { sent, before } = beginClose(accountId, period)
    /* 結果を控えへ写す。後から送った締めがあれば、控えは変わらない。 */
    const settle = (next: HeldClose | null) => { replaceHeldClose(accountId, period, sent, next) }
    setBusy(true)
    setError('')
    setCheck(null)
    try {
      const response = await api.affiliates.closeSettlement({
        lineAccountId: accountId,
        ...period,
        expectedPreviewVersion: preview.previewVersion,
      }, sent.key)
      /* 窓が替わった後に届いた返事では、画面も控えも変えない。開き直して送っても、同じ締めの中身が返る。 */
      if (opened.current !== turn) { tellLeftAccount(response.success); return }
      if (!response.success) throw new Error(response.error)
      if (response.data.kind === 'duplicate') {
        await readAgain({ reason: 'duplicate', stage: 'reading', result: response.data, sent })
        return
      }
      settle(null)
      onClosed(response.data)
      onClose()
    } catch (cause) {
      if (opened.current !== turn) { tellLeftAccount(false); return }
      const code = isApiErrorInstance(cause) ? cause.code ?? '' : ''
      if (NOT_CLOSED_CODES.has(code)) {
        /* 鍵が別の内容で使われていた時だけ、前の送信はもう済みようが無い。ほかの断りでは、前の分からなさを残す。 */
        const earlier = code !== 'IDEMPOTENCY_CONFLICT' && (before?.unsure ?? false)
        settle(code === 'IDEMPOTENCY_CONFLICT' ? null : { ...sent, unsure: earlier })
        const stopped: Stopped | null = code === 'TOO_MANY_TO_CLOSE' ? { reason: 'tooMany', earlier }
          : code === 'DEDUCTION_LEFT' ? { reason: 'debitLeft', earlier, left: debitLeftOf(isApiErrorInstance(cause) ? cause.data : null) }
            : code === 'REWARD_SYNC_LEFT' ? { reason: 'unsynced', earlier, left: unsyncedLeftOf(isApiErrorInstance(cause) ? cause.data : null) } : null
        if (!stopped) await readAgain({ reason: 'refused', stage: 'reading', earlier })
        else if (earlier) await readAgain({ ...stopped, stage: 'reading' })
        else setCheck({ ...stopped, stage: 'open' })
        return
      }
      if (isUncertainFailure(cause)) {
        await readAgain({ reason: 'lost', stage: 'reading' })
        return
      }
      /* ほかの断りは、その前に送った締めが済んだかまでは分からない。 */
      const stillUnsure = before?.unsure ?? false
      settle({ ...sent, unsure: stillUnsure })
      if (stillUnsure) setCheck({ reason: 'lost', stage: 'open' })
      if (!saveErrors.capture(cause)) setError(describeApiFailure(cause, '締め処理'))
    } finally {
      if (opened.current === turn) {
        onSent()
        setBusy(false)
      }
    }
  }

  const about = check?.stage === 'unreadable' ? check.target : check
  const duplicate = about?.reason === 'duplicate' ? about.result : null
  const unreadable = check?.stage === 'unreadable'
  /* もう押す物が無い時は［閉じる］だけにする。 */
  const finished = duplicate !== null || isStopped(about)
  const reread: Rereading | null = check?.stage === 'unreadable' ? check.target
    : check?.stage !== 'open' ? null
      : check.reason === 'lost' ? { reason: 'lost', stage: 'reading' } : check.earlier ? { ...check, stage: 'reading' } : null

  return (
    <SaveErrorScope errors={saveErrors}><Dialog
      open={Boolean(preview)}
      designNode="usDpO"
      designWidth={520}
      confirmation
      designHeaderPadding="29px 24px 0"
      designHeaderHeight={52}
      title={!preview ? '期間を締めますか？' : duplicate ? `${periodText(preview)} は締めてあります` : `${periodText(preview)} を締めますか？`}
      busy={busy}
      error={error}
      onCancel={onClose}
    >
      {preview ? (
        <div className={styles.closeBody}>
          {/* 絵 usDpO：説明・対象・合計・注意・ボタンを間 12 で縦に並べる。ボタンは窓の帯ではなく本文の続き（真ん中）。 */}
          <p className={styles.closeDesc}>{duplicate ? 'この期間に認めた成果の金額は、締めた時の額で固定されています。' : '締めると、この期間に認めた成果の金額が固定されます。'}締めたあとに成果を取り消すと、次の支払いで差し引きます。</p>
          {check ? (
            <Notice
              tone="warn"
              role="alert"
              action={reread ? (
                <Button type="button" onClick={() => { void readAgain(reread) }} disabled={busy}>今の状態を読み直す</Button>
              ) : undefined}
            >
              <SentenceLines sentences={closeCheckSentences(check, hasCloseTargets(preview))} />
              {check.stage === 'open' && check.reason === 'unsynced'
                ? <UnsyncedRewards key={accountId} accountId={accountId} show="rewards" fallback={unsyncedFix(check.left)} onChanged={onUnsyncedChanged} /> : null}
            </Notice>
          ) : null}
          <dl className={styles.closeLines}>
            <div><dt>対象</dt><dd>{duplicate ? `${formatNumber(duplicate.conversionCount)} 件` : `${formatNumber(preview.affiliates.length)} 人・${formatNumber(preview.conversionCount)} 件`}{!duplicate && counts ? <span className={styles.closeSub}>{counts}</span> : null}</dd></div>
            <div>
              <dt>合計</dt>
              <dd>
                {formatYen((duplicate ?? preview).totalAmount)}
                {!duplicate && ((preview.totalDeduction ?? 0) > 0 || (preview.totalReturned ?? 0) > 0) ? (
                  <span className={styles.closeSub}>{amountBreakdown({
                    gross: preview.totalAmount + (preview.totalDeduction ?? 0) - (preview.totalReturned ?? 0),
                    deduction: preview.totalDeduction ?? 0, returned: preview.totalReturned ?? 0,
                  }, '取消の差し引き')}</span>
                ) : null}
              </dd>
            </div>
          </dl>
          {!duplicate && manualPayees.length > 0 ? (
            <Notice tone="warn" role="note" icon={<CircleHelp size={16} aria-hidden="true" />}>
              <span>
                {`削除済みの紹介者が ${formatNumber(manualPayees.length)} 件（${formatYen(manualAmount)}）含まれています。`}
                <WholeSentence>{`口座の情報を消したため自動では振り込めません。振込用CSV（${formatYen(preview.totalAmount - manualAmount)}）から外れるので、締めたあとに手で精算してください。`}</WholeSentence>
              </span>
            </Notice>
          ) : null}
          {!duplicate && missing.length > 0 ? (
            <Notice tone="warn" role="note" icon={<CircleHelp size={16} aria-hidden="true" />}>
              <span>
                {`振込先が未登録の人が ${formatNumber(missing.length)} 人います（${missing.slice(0, 3).map((item) => `${item.affiliateName} ${formatYen(item.amount)}`).join('・')}${missing.length > 3 ? ` ほか${formatNumber(missing.length - 3)} 人` : ''}）。`}
                <WholeSentence>締めても、登録されるまで振り込めません。</WholeSentence>
              </span>
            </Notice>
          ) : null}
          {!duplicate && excludedZero && excludedZero.count > 0 ? (
            <div className={styles.closeExcluded}>
              <p>{`報酬が0円の成果 ${formatNumber(excludedZero.count)} 件は、支払えないため今回の締め対象から外れています。`}</p>
              <ul>
                {excludedZero.rows.map((row) => (
                  <li key={row.conversionEventId}>{`${row.affiliateName}（${row.code}）・${formatDate(row.approvedAt)}に承認・${formatYen(row.rewardAmount)}`}</li>
                ))}
              </ul>
              {excludedZero.count > excludedZero.rows.length ? <p>{`ほか ${formatNumber(excludedZero.count - excludedZero.rows.length)} 件`}</p> : null}
            </div>
          ) : null}
          <div className={styles.closeFooter}>
            {finished ? <Button type="button" onClick={onClose} disabled={busy}>閉じる</Button> : <>
              <Button type="button" onClick={onClose} disabled={busy}>やめる</Button>
              <Button
                type="button"
                variant="primary"
                onClick={() => { if (hasCloseTargets(preview)) void closeSettlement() }}
                disabled={busy || !hasCloseTargets(preview) || unreadable}
                title={unreadable ? '今の状態を読み直すと押せます' : undefined}
                busy={busy}
                busyLabel="締めています"
              >
                <Lock size={16} aria-hidden="true" />
                締める
              </Button>
            </>}
          </div>
        </div>
      ) : null}
    </Dialog></SaveErrorScope>
  )
}

export type PayoutBatchSummary = Pick<
  AffiliatePayoutBatch,
  'id' | 'state' | 'lineCount' | 'payeeCount' | 'version' | 'totalAmount' | 'excludedDeletedCount' | 'excludedDeletedAmount' | 'csvPayeeCount' | 'csvAmount'
>

/** 同じ締めにもう振込データがあって断られた時の、その振込データ。別の理由の断りなら null。 */
export function existingPayoutBatch(cause: unknown, code: 'PAYOUT_BATCH_ALREADY_EXISTS' | 'PAYOUT_SETTLEMENT_ALREADY_EXPORTED'): PayoutBatchSummary | null {
  if (!isApiErrorInstance(cause) || cause.code !== code) return null
  const batch = (cause.data as { batch?: Partial<PayoutBatchSummary> } | undefined)?.batch
  return batch && typeof batch.id === 'string' && typeof batch.state === 'string' ? batch as PayoutBatchSummary : null
}

export const payoutBatchText = (batch: PayoutBatchSummary) => `${batchCountText({...batch,payeeCount:batch.csvPayeeCount ?? batch.payeeCount})}・${formatYen(batch.csvAmount ?? batch.totalAmount)}`

const UNSURE_EXPORT = {
  exported: '銀行用CSVは書き出し済みですが、ファイルをまだ受け取っていません。もう一度本人確認をすると、同じファイルを受け取れます。振込データは増えません。',
  open: '銀行用CSVを書き出せたか、確認できませんでした。いま読み直したところ、まだ書き出されていません。もう一度押しても、二重には書き出しません。',
  reading: '銀行用CSVを書き出せたか、確認できていません。今の状態を読み直しています。',
  unreadable: '銀行用CSVを書き出せたか、確認できませんでした。今の状態も読み直せませんでした。',
} as const

export function PayoutStepUpDialog({
  batch,
  accountId,
  period,
  onClose,
  onExported,
  onFoundExported,
  onAlreadyExported,
  accountName = accountId,
}: {
  accountName?: string
  batch: PayoutBatchSummary | null
  accountId: string
  period: { periodFrom: string; periodTo: string; settlementId?: string }
  onClose: () => void
  /** 振り込む人がいない時は null。銀行用のファイルは無い。 */
  onExported: (downloadUrl: string | null, exported?: PayoutBatchSummary) => void
  /** 返事は途切れたが、今の状態は書き出し済みの時。ファイルはまだ受け取っていない。 */
  onFoundExported: (batch: PayoutBatchSummary) => void
  /** 同じ締めの別の振込データが、先に書き出されていた時。 */
  onAlreadyExported?: (batch: PayoutBatchSummary) => void
}) {
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [held, setHeld] = useState({ key: '', version: 0 })
  /* 書き出せたか分からない時に、読み直して分かった今の状態。 */
  const [unsure, setUnsure] = useState<keyof typeof UNSURE_EXPORT | null>(null)
  /* 書き出し済みかどうかを読めていない間は、書き出しを送らせない。 */
  const unread = unsure === 'reading' || unsure === 'unreadable'
  const readTurn = useRef(0)
  /* いま窓に出している振込データ。返事を待つ間に店を替えた時、前の店の結果を今の画面に入れない。 */
  const shown = useRef({ batch, accountId })
  shown.current = { batch, accountId }
  /* 先に書き出されていた別の振込データ。ある間は、この窓から書き出させない。 */
  const [blocked, setBlocked] = useState<PayoutBatchSummary | null>(null)
  /* 二段階認証を使っている人は6桁、無い人はパスワードで確認する。6桁の人も「パスワードで本人確認」に切り替えられる。 */
  const stepUpMethod = readSessionSnapshot()?.stepUpMethod ?? 'totp'
  const [preferPassword, setPreferPassword] = useState(false)
  const usePassword = stepUpMethod === 'password' || (stepUpMethod === 'totp' && preferPassword)
  const ready = usePassword ? code.length > 0 : /^\d{6}$/.test(code)

  useEffect(() => {
    if (!batch) return
    setCode('')
    setError('')
    setPreferPassword(false)
    setBlocked(null)
    /*
     * 送った書き出しの控えが残っていれば、同じ鍵と同じ版で続ける。
     * 送れたか分からないまま閉じた窓かもしれないので、まず今の状態を読み、読めるまで書き出しを送らせない。
     */
    const pending = readHeldPayoutExport(batch.id)
    setHeld(pending ?? { key: crypto.randomUUID(), version: batch.version })
    setUnsure(pending ? 'reading' : null)
    if (pending) void readExported(batch)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 窓を開いた時だけ始める
  }, [batch])

  /* 書き出し済みかを確かめる。読むだけで、書き出しは送らない。 */
  const readExported = async (mine: PayoutBatchSummary) => {
    const turn = ++readTurn.current
    const stillShown = () => readTurn.current === turn && shown.current.batch?.id === mine.id && shown.current.accountId === accountId
    try {
      invalidateApiReads('/api/affiliate-settlements')
      const current = await api.affiliates.settlementCurrent(accountId, period)
      if (!stillShown()) return
      const found = current.success ? current.data?.batch : null
      if (found?.id !== mine.id) throw new Error('payout batch not found')
      /* 振り込む人がいないと確かめられた。受け取るファイルは無いので、この振込データの控えだけを外す。 */
      if (hasNoPayoutFile(found)) {
        releasePayoutExport(mine.id)
        onFoundExported(found)
        notifyToast(NO_PAYOUT_FILE)
        onClose()
        return
      }
      const pending = readHeldPayoutExport(mine.id)
      /* 控えの版と違う振込データは書き出されていないので、控えの鍵では送れない。今の版で送る。 */
      if (found.state === 'created' && pending && pending.version !== found.version) {
        releasePayoutExport(mine.id)
        setHeld({ key: crypto.randomUUID(), version: found.version })
      }
      setUnsure(found.state === 'created' ? 'open' : 'exported')
      if (found.state !== 'created') onFoundExported(found)
    } catch {
      if (stillShown()) setUnsure('unreadable')
    }
  }

  const checkAgain = async () => {
    if (!batch || busy) return
    setBusy(true)
    try { await readExported(batch) } finally { setBusy(false) }
  }

  const exportCsv = async () => {
    if (!batch || !ready || busy || blocked || unread || stepUpMethod === 'none') return
    const mine = batch
    const staffId = readStaffIdentity()?.id
    const stillShown = () => mounted.current && shown.current.batch === mine && shown.current.accountId === accountId && readStaffIdentity()?.id === staffId
    const previous = readHeldPayoutExport(mine.id)
    let sent = false
    setBusy(true)
    setError('')
    try {
      const verified = await api.affiliates.payoutStepUp({ method: usePassword ? 'password' : 'totp', value: code })
      if (!verified.success) throw new Error(verified.error)
      if (!stillShown() || staffId !== readStaffIdentity()?.id) return
      holdPayoutExport(mine.id, { ...held, context: {
        accountId, settlementId: period.settlementId ?? '', ...period,
        totalAmount: mine.totalAmount, payeeCount: mine.payeeCount ?? 0,
      } })
      sent = true
      const exported = await api.affiliates.exportPayoutBatch(mine.id, { lineAccountId: accountId, expectedVersion: held.version }, verified.data.token, held.key)
      if (!exported.success) throw new Error(exported.error)
      if (!stillShown()) {
        announceAwayPayout(accountName, exported.data.downloadUrl === null ? 'empty' : 'success')
        return
      }
      releasePayoutExport(mine.id)
      onExported(exported.data.downloadUrl, exported.data)
      onClose()
    } catch (cause) {
      const uncertain = isUncertainFailure(cause)
      const refused = sent && isApiErrorInstance(cause) && [400, 401, 403, 404, 409, 422, 428, 429].includes(cause.status)
      /* 404・409は、控えの鍵が書き出した時の鍵ではない返事。書き出し済みでも、この控えでは受け取れない。 */
      const receivable = Boolean(previous) && isApiErrorInstance(cause) && ![404, 409].includes(cause.status)
      const reconciled = refused ? await reconcilePayoutExport(accountId, period, mine.id, receivable) : null
      if (!stillShown()) {
        if (sent && uncertain) announceAwayPayout(accountName, 'uncertain')
        return
      }
      const exported = existingPayoutBatch(cause, 'PAYOUT_SETTLEMENT_ALREADY_EXPORTED') ?? (isApiErrorInstance(cause) && cause.status === 409 && reconciled?.state !== 'created' ? reconciled : null)
      if (exported) {
        setUnsure(null)
        setBlocked(exported)
        onAlreadyExported?.(exported)
      } else if (sent && uncertain) {
        /* 6桁コードは1回しか使えない。 */
        if (!usePassword) setCode('')
        await readExported(mine)
      } else if (uncertain) {
        setError('本人確認の返事がありませんでした。銀行用CSVはまだ書き出していません。もう一度お試しください。')
      } else setError(describeApiFailure(cause, sent ? 'CSVの出力' : '本人確認'))
    } finally {
      setBusy(false)
    }
  }

  const summary = batch ? `書き出す振込：${payoutBatchText(batch)}` : undefined

  return (
    <Dialog
      open={Boolean(batch)}
      designNode="CVz5d"
      designWidth={520}
      confirmation
      designHeaderPadding="29px 24px 0"
      designHeaderHeight={52}
      title={blocked ? 'この振込データは書き出していません' : '本人確認をしてください'}
      busy={busy}
      error={stepUpMethod === 'none' ? 'この操作には二段階認証またはパスワードの設定が必要です。' : error}
      onCancel={onClose}
    >
      {/* 絵 CVz5d：説明・6桁の欄・切り替えのリンク・ボタン（本文の続き・真ん中）を間 12 で縦に並べる。 */}
      <div className={styles.closeBody}>
        {blocked ? (
          <Notice tone="warn" role="alert" message={`この締めの別の振込データ（${payoutBatchText(blocked)}）が、先に書き出されています。二重の振込を防ぐために止めました。`} />
        ) : (
          <>
            {unsure ? (
              <Notice
                tone="warn"
                role="alert"
                message={UNSURE_EXPORT[unsure]}
                action={unsure === 'unreadable' ? <Button type="button" onClick={() => { void checkAgain() }} disabled={busy}>今の状態を読み直す</Button> : undefined}
              />
            ) : null}
            <p className={styles.closeDesc} title={summary}>
              {usePassword
                ? '銀行用 CSV には口座情報が入ります。パスワードで本人確認したときだけ書き出せます。ファイルは 15 分で期限切れになります。'
                : '銀行用 CSV には口座情報が入ります。認証アプリの 6 桁コードで本人確認したときだけ書き出せます。ファイルは 15 分で期限切れになります。'}
            </p>
            {usePassword ? <p className={styles.closeDesc}>{whosePassword()}</p> : null}
            <p className={styles.closeDesc}>口座は、振込データを作った時の内容です。あとから口座を直した人がいても、反映されません。</p>
            {batch ? (
              <dl className={styles.closeLines}>
                <div><dt>振込用CSV</dt><dd>{payoutBatchText(batch)}</dd></div>
                {(batch.excludedDeletedCount ?? 0) > 0 ? (
                  <>
                    <div><dt>CSVから外した分</dt><dd>{`削除済みの紹介者 ${formatNumber(batch.excludedDeletedCount!)} 件・${formatYen(batch.excludedDeletedAmount ?? 0)}`}</dd></div>
                    <div><dt>締めの合計</dt><dd>{formatYen(batch.totalAmount + (batch.excludedDeletedAmount ?? 0))}</dd></div>
                  </>
                ) : null}
              </dl>
            ) : null}
            {batch?.state === 'exported' ? <Notice tone="warn" message="前のCSVで振込済みの人がいる場合は、銀行で二重に振り込まないよう確かめてください。" /> : null}
            {batch && (batch.excludedDeletedCount ?? 0) > 0 ? (
              <Notice
                tone="warn"
                role="note"
                message={`削除済みの紹介者 ${formatNumber(batch.excludedDeletedCount!)} 件（${formatYen(batch.excludedDeletedAmount ?? 0)}）は、口座の情報を消したため自動では振り込めません。振込用CSVから外しているので、手で精算してください。`}
              />
            ) : null}
          </>
        )}
        {blocked ? null : usePassword ? (
          <Field label="パスワード" htmlFor="affiliate-payout-step-up"><SaveErrorField names={["code"]}><SharedTextField
              id="affiliate-payout-step-up"
              type="password"
              value={code}
              onChange={(event) => setCode(event.target.value)}
              autoFocus
              autoComplete="current-password"
            /></SaveErrorField></Field>
        ) : stepUpMethod === 'totp' ? (
          <SaveErrorField names={["code"]}><OtpInput
            id="affiliate-payout-step-up"
            visualLabel="認証コード（6桁）"
            label="認証アプリの6桁コード"
            value={code}
            onChange={setCode}
            invalid={Boolean(error)}
            disabled={busy}
            autoFocus
          /></SaveErrorField>
        ) : null}
        {stepUpMethod === 'totp' && !blocked ? (
          <p className={styles.stepSwitch}>
            {usePassword ? '認証アプリが使えるときは ' : '認証アプリが使えないときは '}
            <button type="button" className={styles.linkButton} onClick={() => { setPreferPassword((current) => !current); setCode(''); setError('') }}>
              {usePassword ? '6 桁コードで本人確認' : 'パスワードで本人確認'}
            </button>
          </p>
        ) : null}
        <div className={styles.closeFooter}>
          <Button type="button" onClick={onClose} disabled={busy}>{blocked ? '閉じる' : 'やめる'}</Button>
          {stepUpMethod !== 'none' && !blocked ? (
            <Button type="button" variant="primary" title={summary} onClick={() => { void exportCsv() }} disabled={busy || !ready || unread} busy={busy} busyLabel="確認しています">
              <Download size={16} aria-hidden="true" />
              {unsure === 'exported' ? '確認して受け取る' : '確認して書き出す'}
            </Button>
          ) : null}
        </div>
      </div>
    </Dialog>
  )
}

export type StatementIssueTarget = {
  affiliateId: string
  affiliateName: string
  code: string
  amount: number
}

export type StatementConfirmSnapshot = {
  accountId: string
  accountName: string
  accountGeneration: number
  settlementId: string
  expectedVersion: number
  period: { periodFrom: string; periodTo: string }
  filtered: boolean
  targets: StatementIssueTarget[]
}

export function BulkStatementConfirmDialog({
  snapshot,
  busy,
  stale,
  error,
  onClose,
  onConfirm,
}: {
  snapshot: StatementConfirmSnapshot | null
  busy: boolean
  stale: boolean
  error: string
  onClose: () => void
  onConfirm: () => void
}) {
  const targets = snapshot?.targets ?? []
  const totalAmount = targets.reduce((sum, item) => sum + item.amount, 0)
  const staleReason = stale ? '店または締めの状態が変わりました。窓を閉じて対象を確かめ直してください。' : undefined

  return (
    <ConfirmDialog
      open={Boolean(snapshot)}
      title={snapshot?.filtered
        ? `条件に合う未発行の ${formatNumber(targets.length)} 人に支払明細を発行しますか？`
        : `${formatNumber(targets.length)} 人に支払明細を発行しますか？`}
      description="発行すると、支払明細が LINE で本人へ届きます。送った通知は取り消せません。"
      confirmLabel="支払明細を発行する"
      confirmIcon={<FileText size={16} aria-hidden="true" />}
      cancelLabel="キャンセル"
      busy={busy}
      busyLabel="発行中…"
      confirmDisabled={stale || targets.length === 0}
      confirmDisabledReason={staleReason}
      error={error || undefined}
      onConfirm={onConfirm}
      onCancel={onClose}
    >
      {snapshot ? (
        <div className={`${styles.bulkBody} ${styles.noticeStack}`}>
          <OperationTargetSummary accounts={[{ id: snapshot.accountId, name: snapshot.accountName }]} />
          <dl className={styles.closeLines}>
            <div>
              <dt>対象</dt>
              <dd>
                {snapshot.filtered ? `条件に合う未発行の ${formatNumber(targets.length)} 人` : `${formatNumber(targets.length)} 人`}
                {snapshot.filtered ? <span className={styles.closeSub}>締めた台帳のうち現在の検索・絞り込み条件に合う未発行分</span> : null}
              </dd>
            </div>
            <div>
              <dt>合計額</dt>
              <dd>{formatYen(totalAmount)}</dd>
            </div>
          </dl>
          <ul className={styles.bulkTargetList}>
            {targets.map((item) => (
              <li key={item.affiliateId}>{`${item.affiliateName}（${formatYen(item.amount)}）`}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </ConfirmDialog>
  )
}
