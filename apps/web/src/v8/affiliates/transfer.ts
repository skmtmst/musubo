import { formatNumber } from '@/lib/format'

type Payee = { transferRequired?: boolean; bankProfileRegistered?: boolean }

/** 振り込む物があるか。決めるのはサーバーだけで、画面では額から決めない。印が無い古い返事は、振込ありとして扱う。 */
export const hasTransfer = (item: Payee) => item.transferRequired !== false
/** 振込があるのに、振込先が無い人か。0円の人には登録を求めない。 */
export const lacksBank = (item: Payee) => hasTransfer(item) && !item.bankProfileRegistered

/** 振込が無い人がいる時だけ出す、人数の内訳。 */
export function transferCounts(items: Payee[]): string | null {
  const paid = items.filter(hasTransfer).length
  return paid === items.length ? null : `振込あり ${formatNumber(paid)} 人・振込なし ${formatNumber(items.length - paid)} 人`
}

/** 振込データの数。人数が分からない返事では「人」と言わず、行の数だけを出す。 */
export const batchCountText = (batch: { payeeCount?: number; lineCount: number }) =>
  batch.payeeCount === undefined ? `明細 ${formatNumber(batch.lineCount)} 行` : `${formatNumber(batch.payeeCount)} 人`

export const NO_PAYOUT_FILE = '振込する人はいません。銀行用のファイルはありません。'
/** 振り込む人が0人だと、サーバーの返事で確かな振込データか。人数が分からない返事と、0人なのに額がある返事は含めない。 */
export const hasNoPayoutFile = (batch: { payeeCount?: number; totalAmount: number } | null) => batch?.payeeCount === 0 && batch.totalAmount === 0
