'use client'
import { whosePassword } from '@/components/shared/step-up-dialog'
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
import { holdPayoutExport, readHeldPayoutExport, releasePayoutExport } from './payout-export-memory'
import { WholeSentence } from './unconfirmed-bulk'
/** 締めの返事を確認できない時の知らせ。1文ずつ並べ、言葉の途中で割らない。 */
const UNSURE_CLOSE = {
  reading: ['今の状態を読み直しています。'],
  open: ['読み直したところ、まだ締められていません。', 'もう一度［締める］を押せます。', '二重には締めません。'],
  unreadable: ['今の状態も読み直せませんでした。', '通信を確かめて、読み直してください。'],
} as const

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
}: {
  preview: AffiliateAccountSettlementPreview | null
  accountId: string
  onClose: () => void
  onClosed: (result: AffiliateAccountSettlementResult) => void
  /** 返事が途切れた後の読み直しで、締め済みだと分かった時。 */
  onFoundClosed: () => void
}) {
  const saveErrors = useSaveFormErrors()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [idempotencyKey, setIdempotencyKey] = useState('')
  const [unsure, setUnsure] = useState<'reading' | 'open' | 'unreadable' | null>(null)
  /* いま窓に出している締め。返事を待つ間に店を替えた時、前の店の結果を今の画面に入れない。 */
  const shown = useRef(preview)
  shown.current = preview

  useEffect(() => {
    if (!preview) return
    setError('')
    setUnsure(null)
    setIdempotencyKey(crypto.randomUUID())
  }, [preview])

  const excludedZero = preview?.excludedZeroAmount ?? null
  const missing = preview?.affiliates.filter((item) => !item.bankProfileRegistered) ?? []

  /* 締められたか確認できない時は、台帳を読んで今の状態を示す。取得中の読み取りは送る前の台帳かもしれないので使わない。 */
  const readClosed = async () => {
    if (!preview) return
    setBusy(true)
    setUnsure('reading')
    try {
      invalidateApiReads('/api/affiliate-settlements')
      const current = await api.affiliates.settlementCurrent(accountId, { periodFrom: preview.periodFrom, periodTo: preview.periodTo })
      if (shown.current !== preview) return
      if (!current.success) throw new Error(current.error)
      if (current.data) {
        onFoundClosed()
        onClose()
      } else {
        setUnsure('open')
      }
    } catch {
      if (shown.current === preview) setUnsure('unreadable')
    } finally {
      setBusy(false)
    }
  }

  const closeSettlement = async () => {
    if (!preview || busy) return
    setBusy(true)
    setError('')
    setUnsure(null)
    try {
      const response = await api.affiliates.closeSettlement({
        lineAccountId: accountId,
        periodFrom: preview.periodFrom,
        periodTo: preview.periodTo,
        expectedPreviewVersion: preview.previewVersion,
      }, idempotencyKey)
      if (!response.success) throw new Error(response.error)
      if (shown.current !== preview) {
        notifyToast('切り替え前の店の期間を締めました。その店に戻ると続けられます。', { tone: 'info' })
        return
      }
      onClosed(response.data)
      onClose()
    } catch (cause) {
      if (shown.current !== preview) {
        notifyToast('切り替え前の店の締めが済んだか、確認できていません。その店に戻って確かめてください。', { tone: 'error' })
        return
      }
      if (isUncertainFailure(cause)) {
        await readClosed()
        return
      }
      const fieldFailure = saveErrors.capture(cause);

      if (!fieldFailure) {
      setError(describeApiFailure(cause, '締め処理')) }
    } finally {
      setBusy(false)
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
          {unsure ? (
            <Notice
              tone="warn"
              role="alert"
              action={unsure === 'unreadable' ? (
                <Button type="button" onClick={() => { void readClosed() }} disabled={busy}>今の状態を読み直す</Button>
              ) : undefined}
            >
              {['期間を締められたか、確認できませんでした。', ...UNSURE_CLOSE[unsure]].map((sentence) => <WholeSentence key={sentence}>{sentence}</WholeSentence>)}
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
              disabled={busy || !preview.conversionCount || unsure === 'unreadable'}
              title={unsure === 'unreadable' ? '今の状態を読み直すと押せます' : undefined}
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

export type PayoutBatchSummary = Pick<AffiliatePayoutBatch, 'id' | 'state' | 'lineCount' | 'version' | 'totalAmount'>

/** 同じ締めにもう振込データがあって断られた時の、その振込データ。別の理由の断りなら null。 */
export function existingPayoutBatch(cause: unknown, code: 'PAYOUT_BATCH_ALREADY_EXISTS' | 'PAYOUT_SETTLEMENT_ALREADY_EXPORTED'): PayoutBatchSummary | null {
  if (!isApiErrorInstance(cause) || cause.code !== code) return null
  const batch = (cause.data as { batch?: Partial<PayoutBatchSummary> } | undefined)?.batch
  return batch && typeof batch.id === 'string' && typeof batch.state === 'string' ? batch as PayoutBatchSummary : null
}

export const payoutBatchText = (batch: PayoutBatchSummary) => `${formatNumber(batch.lineCount)} 件・${formatYen(batch.totalAmount)}`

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
}: {
  batch: PayoutBatchSummary | null
  accountId: string
  period: { periodFrom: string; periodTo: string }
  onClose: () => void
  onExported: (downloadUrl: string) => void
  /** 返事は途切れたが、今の状態は書き出し済みの時。ファイルはまだ受け取っていない。 */
  onFoundExported: (batch: PayoutBatchSummary) => void
  /** 同じ締めの別の振込データが、先に書き出されていた時。 */
  onAlreadyExported?: (batch: PayoutBatchSummary) => void
}) {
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
    const stillShown = () => shown.current.batch === mine && shown.current.accountId === accountId
    let sent = false
    setBusy(true)
    setError('')
    try {
      const verified = await api.affiliates.payoutStepUp({ method: usePassword ? 'password' : 'totp', value: code })
      if (!verified.success) throw new Error(verified.error)
      if (!stillShown()) return
      holdPayoutExport(mine.id, held)
      sent = true
      const exported = await api.affiliates.exportPayoutBatch(mine.id, { lineAccountId: accountId, expectedVersion: held.version }, verified.data.token, held.key)
      if (!exported.success) throw new Error(exported.error)
      if (!stillShown()) {
        notifyToast('切り替え前の店の銀行用CSVを書き出しました。ファイルは、その店に戻ると受け取れます。', { tone: 'info' })
        return
      }
      releasePayoutExport(mine.id)
      onExported(exported.data.downloadUrl)
      onClose()
    } catch (cause) {
      const uncertain = isUncertainFailure(cause)
      /* 断られた書き出しは、同じ鍵で送り直しても受け取れない。 */
      if (sent && !uncertain && isApiErrorInstance(cause) && [404, 409].includes(cause.status)) releasePayoutExport(mine.id)
      if (!stillShown()) {
        if (sent && uncertain) notifyToast('切り替え前の店の銀行用CSVを書き出せたか、確認できていません。その店に戻って確かめてください。', { tone: 'error' })
        return
      }
      const exported = existingPayoutBatch(cause, 'PAYOUT_SETTLEMENT_ALREADY_EXPORTED')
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

  const summary = batch ? `書き出す中身：${payoutBatchText(batch)}` : undefined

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
