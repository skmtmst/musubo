import { classifyApiFailure, describeApiFailure, isApiErrorInstance, japaneseDetailOf } from '@/components/shared/api-error-message'
import { ApiError } from '@/lib/api/transport/errors'
import { IdempotencyKeyStore } from '@/lib/idempotency-key-store'

/*
 * 複製の送信。写す手順はサーバーが1回で行い、画面は「何を・どの名前で」だけを送る。
 *
 * 返事が届かなかった時は、作れたかどうかが画面からは分からない。操作の鍵を持ち続け、
 * 同じ複製をもう一度送るとサーバーが前に作った物を返す（2つにならない）。
 * 画面を移っても鍵が残るよう、置き場は画面の外に1つだけ持つ。
 */
const keys = new IdempotencyKeyStore()

/** 作れたかどうかが分からない失敗。断られたことが確かな 4xx は含めない。 */
export function isDuplicateUnconfirmed(error: unknown): boolean {
  return !isApiErrorInstance(error) || error.status >= 500 || error.status === 408
}

/** signature は「何を・どの名前で」を表す文字。同じ間は同じ鍵を送る。 */
export async function requestDuplicate<T>(
  signature: string,
  send: (idempotencyKey: string) => Promise<{ success: true; data: T } | { success: false; error: string }>,
): Promise<T> {
  try {
    const result = await send(keys.get(signature))
    if (!result.success) throw new ApiError(422, result.error)
    keys.clear(signature)
    return result.data
  } catch (error) {
    if (!isDuplicateUnconfirmed(error)) keys.clear(signature)
    throw error
  }
}

/** name は作る物の呼び名、place は作れたかを確かめる場所。 */
export function describeDuplicateFailure(error: unknown, name: string, place = '一覧'): string {
  if (isDuplicateUnconfirmed(error)) {
    return `${name}を作れたか確認できませんでした。${place}を確かめて、無ければもう一度複製してください。`
  }
  return (classifyApiFailure(error) !== 'rateLimited' && japaneseDetailOf(error)) || describeApiFailure(error, '複製')
}

/** 元のフォルダが使えず未分類に入れた時は、作れたことと一緒に伝える。 */
export const duplicatedMessage = (message: string, folderCleared: boolean): string =>
  folderCleared ? `${message}。元のフォルダが使えないため、未分類に入れました` : message
