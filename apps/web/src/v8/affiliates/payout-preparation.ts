import { api } from '@/lib/api'
import { describeApiFailure, isApiErrorInstance } from '@/components/shared/api-error-message'
import { invalidateApiReads } from '@/lib/api/transport/read-cache'
import { formatNumber } from '@/lib/format'
import { formatYen } from './display'
import { existingPayoutBatch, payoutBatchText, type PayoutBatchSummary } from './payment-dialogs'
import { isUncertainFailure } from './uncertain-failure'
import { lacksBank, hasNoPayoutFile, NO_PAYOUT_FILE } from './transfer'
import { notifyToast } from '@/components/shared/toast'

type Failure = { kind: 'existing'; batch: PayoutBatchSummary }
  | { kind: 'recovered'; batch: PayoutBatchSummary }
  | { kind: 'uncertain' } | { kind: 'error'; message: string }

/** 今月と過去の締めで、振込準備の断り・通信断を同じように扱う。 */
export async function payoutPreparationFailure(cause: unknown, accountId: string,
  period: { periodFrom: string; periodTo: string; settlementId?: string }): Promise<Failure> {
  const existing = existingPayoutBatch(cause, 'PAYOUT_BATCH_ALREADY_EXISTS')
  if (existing) return { kind: 'existing', batch: existing }
  if (isApiErrorInstance(cause) && cause.code === 'PAYOUT_AMOUNT_MISMATCH') {
    return { kind: 'error', message: '締めの金額と振込データの金額が合いません。書き出しは止めています。運営へお問い合わせください。' }
  }
  if (isApiErrorInstance(cause) && cause.code === 'NOTHING_TO_TRANSFER') {
    return { kind: 'error', message: cause.message }
  }
  const bankMissing = isApiErrorInstance(cause) && (cause.code === 'PAYOUT_BANK_MISSING' || cause.message.includes('振込先が未登録'))
  if (bankMissing || isUncertainFailure(cause)) {
    invalidateApiReads('/api/affiliate-settlements')
    const current = await api.affiliates.settlementCurrent(accountId, period).catch(() => null)
    if (bankMissing) {
      const names = current?.success ? current.data?.affiliates?.filter(lacksBank).map(item => item.affiliateName) ?? [] : []
      return { kind: 'error', message: `振込先が未登録です${names.length ? `（${names.join('、')}）` : '。対象の名前を読み直せませんでした'}。本人に振込先を登録してもらってから、CSVを作ってください。` }
    }
    const batch = current?.success ? current.data?.batch : null
    return batch ? { kind: 'recovered', batch } : { kind: 'uncertain' }
  }
  return { kind: 'error', message: describeApiFailure(cause, '振込先の確認') }
}

export const PAYOUT_UNSURE = '振込データを作れたか、確認できませんでした。もう一度押しても、二重には作りません。'
export function existingPayoutMessage(batch: PayoutBatchSummary): string {
  if (hasNoPayoutFile(batch)) return NO_PAYOUT_FILE
  const excludedNote = (batch.excludedDeletedCount ?? 0) > 0
    ? `（削除済みの紹介者 ${formatNumber(batch.excludedDeletedCount!)} 件・${formatYen(batch.excludedDeletedAmount ?? 0)} は振込用CSVから外しています）`
    : ''
  return batch.state === 'created'
    ? `この締めの振込データはすでにあります（${payoutBatchText(batch)}）${excludedNote}。新しくは作っていません。`
    : `この締めの振込データはすでにあり、書き出し済みです（${payoutBatchText(batch)}）${excludedNote}。二重の振込を防ぐため、もう1つは書き出せません。`
}
export function downloadPayout(downloadUrl: string | null) {
  if (downloadUrl === null) { notifyToast(NO_PAYOUT_FILE); return }
  const anchor = document.createElement('a')
  anchor.href = `${process.env.NEXT_PUBLIC_API_URL ?? ''}${downloadUrl}`
  anchor.download = ''
  anchor.click()
  notifyToast('銀行用CSVを書き出しました。ファイルは15分で期限切れになります。')
}
