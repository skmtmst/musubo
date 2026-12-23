/**
 * 予約に付いた文の表示。店だけが見る「店内メモ」とは別の、お客さまのご要望・取り込み元からの備考を扱う。
 * 手動で入れたウォークインの予約は、先頭の印で来店の経路を見分ける。印だけを外して本文を見せる。
 * 「ウォークインで…」のような普通の文は印とみなさない。
 */
const WALK_IN_MARK = /^ウォークイン(?:（予約なしの来店）[：:]?|[：:]|$)/

export function reservationRemark(source: string, note: string | null | undefined): { label: 'ご要望' | '備考'; text: string } | null {
  const text = (note ?? '').trim().replace(WALK_IN_MARK, '').trim()
  return text ? { label: source === 'line' ? 'ご要望' : '備考', text } : null
}
