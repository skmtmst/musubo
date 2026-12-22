/**
 * 予約メモの表示。手動で入れたウォークインの予約は、メモの先頭の印で来店の経路を見分ける。
 * 印だけを外して本文を見せる。「ウォークインで…」のような普通の文は印とみなさない。
 */
const WALK_IN_MARK = /^ウォークイン(?:（予約なしの来店）[：:]?|[：:]|$)/

export function reservationMemo(note: string | null | undefined): string {
  return (note ?? '').trim().replace(WALK_IN_MARK, '').trim()
}
