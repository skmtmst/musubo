'use client'
import { describeApiFailure, isApiErrorInstance } from '@/components/shared/api-error-message'
import { useEffect, useRef, useState } from 'react'
import { CircleHelp, Download, FileText, Lock } from 'lucide-react'
import {
  api,
  type AffiliateAccountSettlementPreview,
  type AffiliateAccountSettlementResult,
  type AffiliatePayoutBatch,
} from '@/lib/api'
import { formatNumber } from '@/lib/format'
import { invalidateApiReads } from '@/lib/api/transport/read-cache'
import { isUncertainFailure } from './uncertain-failure'
import { forgetCloseKey, heldCloseKey } from './settlement-close-memory'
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
import { WholeSentence } from './unconfirmed-bulk'

/**
 * 締めを送った後、締まったと分からなかった時の知らせ。lost は返事が途切れた時、refused は断られて何も締めていない時。
 * 1文ずつ並べ、言葉の途中で割らない。
 */
type CloseCheck = { reason: 'lost' | 'refused'; stage: 'reading' | 'open' | 'unreadable' }
const CLOSE_CHECK_HEADING = {
  lost: '期間を締められたか、確認できませんでした。',
  refused: '締める成果か差し引きが変わったため、締めていません。',
} as const

function closeCheckSentences({ reason, stage }: CloseCheck, left: number): string[] {
  const heading = CLOSE_CHECK_HEADING[reason]
  if (stage === 'reading') return [heading, '今の状態を読み直しています。']
  if (stage === 'unreadable') return [heading, '今の状態も読み直せませんでした。', '通信を確かめて、読み直してください。']
  if (left === 0) return [heading, '今、締められる成果はありません。']
  return reason === 'lost'
    ? [heading, '読み直したところ、まだ締められていません。', 'もう一度［締める］を押せます。', '二重には締めません。']
    : [heading, '今の内容に替えました。', '確かめてから、もう一度［締める］を押してください。']
}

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
  onPreview,
}: {
  preview: AffiliateAccountSettlementPreview | null
  accountId: string
  onClose: () => void
  onClosed: (result: AffiliateAccountSettlementResult) => void
  /** 送った後の読み直しで、締め済みだと分かった時。 */
  onFoundClosed: (reason: CloseCheck['reason']) => void
  /** 読み直した今の対象。窓と一覧の額を同じにする。 */
  onPreview: (preview: AffiliateAccountSettlementPreview) => void
}) {
  const saveErrors = useSaveFormErrors()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [check, setCheck] = useState<CloseCheck | null>(null)
  /* 今開いている窓の番号。店・期間・窓が替わった後に届いた返事は、番号が違うので画面に出さない。 */
  const opened = useRef(0)
  const scope = preview ? `${accountId}:${preview.periodFrom}:${preview.periodTo}` : ''

  useEffect(() => {
    if (!scope) return
    setBusy(false)
    setError('')
    setCheck(null)
    return () => { opened.current += 1 }
  }, [scope])

  const excludedZero = preview?.excludedZeroAmount ?? null
  const missing = preview?.affiliates.filter((item) => !item.bankProfileRegistered) ?? []

  /* 締まったと分からない時は、台帳と今の対象を読んで示す。取得中の読み取りは送る前の物かもしれないので使わない。 */
  const readAgain = async (reason: CloseCheck['reason']) => {
    if (!preview) return
    const turn = opened.current
    const period = { periodFrom: preview.periodFrom, periodTo: preview.periodTo }
    setBusy(true)
    setCheck({ reason, stage: 'reading' })
    try {
      invalidateApiReads('/api/affiliate-settlements')
      const [current, latest] = await Promise.all([
        api.affiliates.settlementCurrent(accountId, period),
        api.affiliates.settlementPreview(accountId, period),
      ])
      if (opened.current !== turn) return
      if (!current.success) throw new Error(current.error)
      if (current.data) {
        forgetCloseKey(accountId, period, heldCloseKey(accountId, period))
        onFoundClosed(reason)
        onClose()
        return
      }
      if (!latest.success || !Array.isArray(latest.data.affiliates)) throw new Error('settlement preview unavailable')
      onPreview(latest.data)
      setCheck({ reason, stage: 'open' })
    } catch {
      if (opened.current === turn) setCheck({ reason, stage: 'unreadable' })
    } finally {
      if (opened.current === turn) setBusy(false)
    }
  }

  const closeSettlement = async () => {
    if (!preview || busy) return
    const turn = opened.current
    const period = { periodFrom: preview.periodFrom, periodTo: preview.periodTo }
    const key = heldCloseKey(accountId, period)
    setBusy(true)
    setError('')
    setCheck(null)
    try {
      const response = await api.affiliates.closeSettlement({
        lineAccountId: accountId,
        ...period,
        expectedPreviewVersion: preview.previewVersion,
      }, key)
      if (!response.success) throw new Error(response.error)
      forgetCloseKey(accountId, period, key)
      if (opened.current !== turn) return
      onClosed(response.data)
      onClose()
    } catch (cause) {
      const refused = isApiErrorInstance(cause) && cause.status === 409
      if (refused && cause.code === 'IDEMPOTENCY_CONFLICT') forgetCloseKey(accountId, period, key)
      if (opened.current !== turn) return
      if (refused || isUncertainFailure(cause)) {
        await readAgain(refused ? 'refused' : 'lost')
        return
      }
      if (!saveErrors.capture(cause)) setError(describeApiFailure(cause, '締め処理'))
    } finally {
      if (opened.current === turn) setBusy(false)
    }
  }

  return (
    <SaveErrorScope errors={saveErrors}><Dialog
      open={Boolean(preview)}
      designNode="usDpO"
      designWidth={520}
      confirmation
      designHeaderPadding="29px 24px 0"
      designHeaderHeight={52}
      title={preview ? `${periodText(preview)} を締めますか？` : '期間を締めますか？'}
      busy={busy}
      error={error}
      onCancel={onClose}
    >
      {preview ? (
        <div className={styles.closeBody}>
          {/* 絵 usDpO：説明・対象・合計・注意・ボタンを間 12 で縦に並べる。ボタンは窓の帯ではなく本文の続き（真ん中）。 */}
          <p className={styles.closeDesc}>締めると、この期間に認めた成果の金額が固定されます。締めたあとに成果を取り消すと、次の支払いで差し引きます。</p>
          {check ? (
            <Notice
              tone="warn"
              role="alert"
              action={check.stage === 'unreadable' ? (
                <Button type="button" onClick={() => { void readAgain(check.reason) }} disabled={busy}>今の状態を読み直す</Button>
              ) : undefined}
            >
              {closeCheckSentences(check, preview.conversionCount).map((sentence) => <WholeSentence key={sentence}>{sentence}</WholeSentence>)}
            </Notice>
          ) : null}
          <dl className={styles.closeLines}>
            <div><dt>対象</dt><dd>{`${formatNumber(preview.affiliates.length)} 人・${formatNumber(preview.conversionCount)} 件`}</dd></div>
            <div>
              <dt>合計</dt>
              <dd>
                {formatYen(preview.totalAmount)}
                {(preview.totalDeduction ?? 0) > 0 ? (
                  <span className={styles.closeSub}>{`元の報酬 ${formatYen(preview.totalAmount + (preview.totalDeduction ?? 0))} − 取消の差し引き ${formatYen(preview.totalDeduction ?? 0)}`}</span>
                ) : null}
              </dd>
            </div>
          </dl>
          {missing.length > 0 ? (
            <Notice tone="warn" role="note" icon={<CircleHelp size={16} aria-hidden="true" />}>
              <span>
                {`振込先が未登録の人が ${formatNumber(missing.length)} 人います（${missing.slice(0, 3).map((item) => `${item.affiliateName} ${formatYen(item.amount)}`).join('・')}${missing.length > 3 ? ` ほか${formatNumber(missing.length - 3)} 人` : ''}）。`}
                <WholeSentence>締めても、登録されるまで振り込めません。</WholeSentence>
              </span>
            </Notice>
          ) : null}
          {excludedZero && excludedZero.count > 0 ? (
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
            <Button type="button" onClick={onClose} disabled={busy}>やめる</Button>
            <Button
              type="button"
              variant="primary"
              onClick={() => { if (preview.conversionCount) void closeSettlement() }}
              disabled={busy || !preview.conversionCount || check?.stage === 'unreadable'}
              title={check?.stage === 'unreadable' ? '今の状態を読み直すと押せます' : undefined}
              busy={busy}
              busyLabel="締めています"
            >
              <Lock size={16} aria-hidden="true" />
              締める
            </Button>
          </div>
        </div>
      ) : null}
    </Dialog></SaveErrorScope>
  )
}

export function PayoutStepUpDialog({
  batch,
  accountId,
  onClose,
  onExported,
}: {
  batch: Pick<AffiliatePayoutBatch, 'id' | 'state' | 'lineCount' | 'version' | 'totalAmount'> | null
  accountId: string
  onClose: () => void
  onExported: (downloadUrl: string) => void
}) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [exportKey, setExportKey] = useState('')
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
    setExportKey(crypto.randomUUID())
  }, [batch])

  const exportCsv = async () => {
    if (!batch || !ready || busy || stepUpMethod === 'none') return
    setBusy(true)
    setError('')
    try {
      const verified = await api.affiliates.payoutStepUp({ method: usePassword ? 'password' : 'totp', value: code })
      if (!verified.success) throw new Error(verified.error)
      const exported = await api.affiliates.exportPayoutBatch(batch.id, { lineAccountId: accountId, expectedVersion: batch.version }, verified.data.token, exportKey)
      if (!exported.success) throw new Error(exported.error)
      onExported(exported.data.downloadUrl)
      onClose()
    } catch (cause) {
      setError(describeApiFailure(cause, 'CSVの出力'))
    } finally {
      setBusy(false)
    }
  }

  const summary = batch ? `書き出す中身：${formatNumber(batch.lineCount)} 件・${formatYen(batch.totalAmount)}` : undefined

  return (
    <Dialog
      open={Boolean(batch)}
      designNode="CVz5d"
      designWidth={520}
      confirmation
      designHeaderPadding="29px 24px 0"
      designHeaderHeight={52}
      title="本人確認をしてください"
      busy={busy}
      error={stepUpMethod === 'none' ? 'この操作には二段階認証またはパスワードの設定が必要です。' : error}
      onCancel={onClose}
    >
      {/* 絵 CVz5d：説明・6桁の欄・切り替えのリンク・ボタン（本文の続き・真ん中）を間 12 で縦に並べる。 */}
      <div className={styles.closeBody}>
        <p className={styles.closeDesc} title={summary}>
          {usePassword
            ? '銀行用 CSV には口座情報が入ります。パスワードで本人確認したときだけ書き出せます。ファイルは 15 分で期限切れになります。'
            : '銀行用 CSV には口座情報が入ります。認証アプリの 6 桁コードで本人確認したときだけ書き出せます。ファイルは 15 分で期限切れになります。'}
        </p>
        {usePassword ? (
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
        {stepUpMethod === 'totp' ? (
          <p className={styles.stepSwitch}>
            {usePassword ? '認証アプリが使えるときは ' : '認証アプリが使えないときは '}
            <button type="button" className={styles.linkButton} onClick={() => { setPreferPassword((current) => !current); setCode(''); setError('') }}>
              {usePassword ? '6 桁コードで本人確認' : 'パスワードで本人確認'}
            </button>
          </p>
        ) : null}
        <div className={styles.closeFooter}>
          <Button type="button" onClick={onClose} disabled={busy}>やめる</Button>
          {stepUpMethod !== 'none' ? (
            <Button type="button" variant="primary" title={summary} onClick={() => { void exportCsv() }} disabled={busy || !ready} busy={busy} busyLabel="確認しています">
              <Download size={16} aria-hidden="true" />
              確認して書き出す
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
