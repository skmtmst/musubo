/** 数の文言に付く単位の正本。下の isKpiNumberText の直書きと中身は同じ。 */
export const KPI_COUNT_UNITS = 'B|KB|MB|GB|TB|KiB|MiB|GiB|TiB|kg|g|mile|人|名|件|通目|通|組|回|円|枠|席|社|個|枚|マス|時間|分|秒|日|月|年'

/** : 数字・金額・割合・時間だけ。状態や名称は札へ。 */
export function isKpiNumberText(text: string): boolean {
  if (text.trim() === '—') return true
  // 版の番号（v3・v2.6.4）は値として数の場所に出す。「—」と札に分けない。
  if (/^v\d+(?:\.\d+)*$/.test(text.trim())) return true
  const parts = text.trim().split(/\s*→\s*/u)
  if (parts.length > 2) return false
  return parts.every(part => /^[+−\-¥￥$€£]?\s*\d[\d,.:/\s%％+−\-¥￥$€£]*?(?:(?:B|KB|MB|GB|TB|KiB|MiB|GiB|TiB|kg|g|mile|人|名|件|通目|通|組|回|円|枠|席|社|個|枚|マス|時間|分|秒|日|月|年)[\d,.:/\s]*)*$/.test(part))
}

/**
 * 14：数の帯の文言が数値ゼロか（0・0件・¥0・0%など）。単位は上の正本に、
 * 0の数え方だけに付く「頭・匹・台・ヶ月・マイル」を足す。日付・状態の言葉と
 * 範囲（〜以上）は対象外。
 */
export function isZeroNumberText(text: string): boolean {
  const stripped = text.replace(/[\s,¥￥%％]/g, '')
  const m = /^[+-]?0+(\.0+)?(.*)$/.exec(stripped)
  if (!m) return false
  const rest = m[2] ?? ''
  return rest === '' || new RegExp(`^(?:${KPI_COUNT_UNITS}|頭|匹|台|ヶ月|マイル)$`).test(rest)
}

/** 帯の数を縮める計算に使う字数。数字にはさまれた細い区切りだけ詰め、二値の区切りや他の文字は従来の1字基準を保つ。 */
export function kpiFitChars(text: string): number {
  let total = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    const narrow = (ch === '.' || ch === ',' || ch === ':' || ch === '/' || ch === ' ')
      && i > 0 && i + 1 < text.length
      && text[i - 1]! >= '0' && text[i - 1]! <= '9'
      && text[i + 1]! >= '0' && text[i + 1]! <= '9'
    total += narrow ? 0.45 : 1
  }
  return Math.max(1, Math.round(total * 100) / 100)
}

/** 帯の数を縮める計算に使う単位の幅（px、数字と単位の隙間2pxを含む）。 */
export function kpiFitUnitPx(unit: string): number {
  let width = 2
  for (const ch of unit) width += /[0-9]/.test(ch) ? 8 : /[.,:/ ]/.test(ch) ? 6 : 12
  return width
}

/**
 * 増減の札を同じ行に置くか次の行へ送るか（flex-basis）に使う安全側の字数（1字＝34px×0.62＝21.08px 基準）。
 * 使う書体（Inter 34px/500 tabular-nums）の実幅を下回らないよう、文字種ごとの上限と余裕で数える。
 */
export function kpiRowChars(text: string): number {
  let total = 0
  for (const ch of text) {
    if (ch === '.' || ch === ',' || ch === ' ') total += 0.45
    else if (ch === ':' || ch === '/') total += 0.65
    else if (ch === '→' || ch === '%' || ch === '@' || ch === 'M' || ch === 'W' || ch === 'm' || ch === 'w' || (ch.charCodeAt(0) > 0x7f && !/[¥−–±]/.test(ch))) total += 1.72
    else if (ch >= 'A' && ch <= 'Z') total += 1.25
    else total += 1.03
  }
  return Math.max(1, Math.round(total * 100) / 100)
}

/** 増減の札の折り返し判定（flex-basis）に使う安全側の単位幅（px、隙間2px＋余裕1pxを含む）。 */
export function kpiRowUnitPx(unit: string): number {
  let width = 3
  for (const ch of unit) {
    if (ch >= '0' && ch <= '9') width += 8
    else if (ch === '.' || ch === ',' || ch === ':' || ch === '/' || ch === ' ') width += 6
    else if (ch === '→' || ch === 'W') width += 13
    else width += 12
  }
  return width
}
