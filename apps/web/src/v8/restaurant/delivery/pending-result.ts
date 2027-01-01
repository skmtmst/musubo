import { ApiError } from '@/lib/api'
import { knownValue } from '@/lib/known-value'
import type { DeliveryPendingAction, DeliveryPendingResult } from '@/lib/restaurant-delivery-api'

/*
 * 「配達サービスへ送ったが、通ったか分からない」注文（確認待ち）の言葉と見分け方。
 * 一覧・詳細・まとめて受け付け・結果を記録する窓で同じ物を使う。
 */

const ACTION_WORDS: Record<DeliveryPendingAction, string> = {
  accept: '受け付け',
  reject: '断る操作',
  ready: '準備完了',
  handed_over: '受け渡し済み',
  cancel: 'キャンセル',
}

/** 通っていた時に、注文がどうなるか。 */
const APPLIED_RESULTS: Record<DeliveryPendingAction, string> = {
  accept: '注文を「調理中」に進めます。',
  reject: '注文を断った状態にします。',
  ready: '注文を「準備完了」に進めます。',
  handed_over: '注文を「受け渡し済み」に進めます。',
  cancel: '注文をキャンセルした状態にします。',
}

export function pendingActionWord(action: DeliveryPendingAction): string {
  return knownValue(ACTION_WORDS, action, '操作')
}

export function appliedResultText(action: DeliveryPendingAction): string {
  return knownValue(APPLIED_RESULTS, action, '注文を、その操作の後の状態へ進めます。')
}

export function isPendingSending(pending: DeliveryPendingResult | null | undefined): boolean {
  return pending?.state === 'in_progress'
}

export const PENDING_EXCLUDED_REASON = '前に送った結果が確認待ちです。注文の詳細で結果を記録すると、操作できるようになります'
export const PENDING_SENDING_REASON = '配達サービスへ送信中です。少し待ってから確かめてください'

export function pendingBlockReason(pending: DeliveryPendingResult): string {
  return isPendingSending(pending) ? PENDING_SENDING_REASON : PENDING_EXCLUDED_REASON
}

/** 前からの確認待ちのため、サーバーが送らずに止めた返事か（今送って分からなくなった時は false）。 */
export function isAlreadyPendingError(err: unknown): boolean {
  if (!(err instanceof ApiError) || err.code !== 'delivery_result_unknown') return false
  const data = err.data
  return Boolean(data && typeof data === 'object' && (data as { alreadyPending?: unknown }).alreadyPending === true)
}

/** 結果が分からない・送信中のため、一覧と詳細を読み直して印を出すべき失敗か。 */
export function leavesPendingResult(err: unknown): boolean {
  return err instanceof ApiError && (err.code === 'delivery_result_unknown' || err.code === 'delivery_order_in_progress')
}
