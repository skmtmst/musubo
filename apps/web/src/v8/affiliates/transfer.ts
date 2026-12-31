import { formatNumber } from '@/lib/format'

type Payee = { transferRequired?: boolean; bankProfileRegistered?: boolean; code?: string | null; payoutStatus?: 'received'|'paid'|'failed' }

export const DELETED_AFFILIATE_CODE_PREFIX = 'deleted-affiliate:'

/** 個人情報を消去済みの削除済みの紹介者か。口座情報も消去済みのため、自動振込の対象から除外する。 */
export const isDeletedAffiliate = (item: { code?: string | null; payoutStatus?: 'received'|'paid'|'failed' } | null | undefined) =>
  Boolean(item?.code?.startsWith(DELETED_AFFILIATE_CODE_PREFIX))

/** 振り込む物があるか。決めるのはサーバーだけで、画面では額から決めない。印が無い古い返事は、振込ありとして扱う。 */
export const hasTransfer = (item: Payee) => item.transferRequired !== false
/** 銀行用CSVで自動振込する対象か。削除済みの紹介者は手で精算するため含めない。 */
export const hasAutomaticTransfer = (item: Payee) => hasTransfer(item) && !isDeletedAffiliate(item)
/** 口座情報を消去済みのため自動では振り込めず、手で精算する必要がある削除済みの紹介者か。 */
export const needsManualSettlement = (item: Payee) => hasTransfer(item) && isDeletedAffiliate(item) && item.payoutStatus !== 'received' && item.payoutStatus !== 'paid'
/** 振込があるのに、振込先が無い人か。0円の人と削除済みの紹介者には登録を求めない。 */
export const lacksBank = (item: Payee) => hasAutomaticTransfer(item) && !item.bankProfileRegistered

/** 振込が無い人・手で精算する削除済みの紹介者がいる時に出す、人数の内訳。 */
export function transferCounts(items: Payee[]): string | null {
  const auto = items.filter(hasAutomaticTransfer).length
  const manual = items.filter(needsManualSettlement).length
  const received=items.filter(item=>hasTransfer(item)&&isDeletedAffiliate(item)&&item.payoutStatus==='received').length
  const paid=items.filter(item=>hasTransfer(item)&&isDeletedAffiliate(item)&&item.payoutStatus==='paid').length
  const zero = items.length - auto - manual - received - paid
  if(auto===items.length)return null
  return [`振込あり ${formatNumber(auto)} 人`,
    ...(manual>0?[`手で精算 ${formatNumber(manual)} 人`]:[]),
    ...(received>0?[`振込確認 ${formatNumber(received)} 人`]:[]),
    ...(paid>0?[`支払済み ${formatNumber(paid)} 人`]:[]),
    ...(zero>0?[`振込なし ${formatNumber(zero)} 人`]:[])].join('・')
}

/** 振込データの数。人数が分からない返事では「人」と言わず、行の数だけを出す。 */
export const batchCountText = (batch: { payeeCount?: number; lineCount: number }) =>
  batch.payeeCount === undefined ? `明細 ${formatNumber(batch.lineCount)} 行` : `${formatNumber(batch.payeeCount)} 人`

export const NO_PAYOUT_FILE = '振込する人はいません。銀行用のファイルはありません。'
export const MANUAL_ONLY_PAYOUT_REASON = '削除済みの紹介者は口座の情報を消したため、自動では振り込めません。手で精算してください。'
/** 振り込む人が0人だと、サーバーの返事で確かな振込データか。人数が分からない返事と、0人なのに額がある返事は含めない。 */
export const hasNoPayoutFile = (batch: { payeeCount?: number; totalAmount: number } | null) => batch?.payeeCount === 0 && batch.totalAmount === 0
