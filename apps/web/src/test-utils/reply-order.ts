/*
 * 同じ操作を2回送り、返事が前後して届く時の場面の表。
 * 締め・差し引き・期限の延長など、控えを持つ窓の試験で同じ表を使う。
 * 決まりは2つ：画面は、後から送った操作の返事だけで決まる。
 * 後の操作が断られても、先の操作が済んだかは分からないので、分からないことを控えと画面に残す。
 */
export const REPLY_KINDS = ['成功', '409', '大きさで断られる', '503', '時間切れ'] as const
export type ReplyKind = (typeof REPLY_KINDS)[number]
export const REPLY_ARRIVALS = ['1回目が、2回目を送る前に着く', '1回目が先に着く', '2回目が先に着く'] as const
export const WINDOW_CHANGES = ['窓を開け直す', '画面を読み込む'] as const

export const REPLY_ORDER_CASES = WINDOW_CHANGES.flatMap((change) => REPLY_ARRIVALS.flatMap((arrival) =>
  REPLY_KINDS.flatMap((first) => REPLY_KINDS.map((second) => ({ change, arrival, first, second })))))

/** 前の窓で始まった照合の読み取りが、遅れて返る時の場面。first は前の窓の送信、second は今の窓の送信の結果。 */
export const OLD_READ_ARRIVALS = ['2回目を送る前に返る', '新しい照合より先に返る', '新しい照合の後に返る'] as const
export const OLD_READ_CASES = WINDOW_CHANGES.flatMap((change) => OLD_READ_ARRIVALS.flatMap((arrival) =>
  (['409', '503'] as const).flatMap((first) => (['成立したのに途切れる', '409', '大きさで断られる'] as const).map((second) => ({ change, arrival, first, second })))))

/** 送った順に返事を溜め、好きな順に返す。make が投げた時は、返事が無かったことにする。 */
export function heldReplies() {
  const waiting: Array<{ resolve: (response: Response) => void; reject: (cause: unknown) => void }> = []
  return {
    sent: () => waiting.length,
    ask: () => new Promise<Response>((resolve, reject) => { waiting.push({ resolve, reject }) }),
    async reply(index: number, make: () => Response) {
      try { waiting[index]!.resolve(make()) } catch (cause) { waiting[index]!.reject(cause) }
      await new Promise((resolve) => setTimeout(resolve, 5))
    },
  }
}

/** 返事が無いまま、待つ時間が切れた。 */
export function timeOut(): never {
  throw new DOMException('timed out', 'TimeoutError')
}
