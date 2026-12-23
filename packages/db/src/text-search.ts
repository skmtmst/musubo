/*
 * 検索語・条件の言葉を SQL で探す部品。`?` には検索語をそのまま渡す（% や _ を逃がさない）。
 *
 * LIKE / GLOB は使わない。D1 は模様が50バイトを超えると断り、日本語17文字以上の検索が
 * 500 になるため。見えない文字 NUL の後ろも探す点のほかは、意味は LIKE と同じで、英字だけ大小を区別せず、値が NULL なら NULL になる。
 * % と _ は文字として探す。空の検索語は NULL 以外の全部に当たる。
 */

/** 言葉を含む。 */
export function containsText(expr: string): string {
  return `instr(lower(${expr}), lower(?)) > 0`;
}

/** 言葉を含まない。 */
export function excludesText(expr: string): string {
  return `instr(lower(${expr}), lower(?)) = 0`;
}

/** 言葉で始まる。索引は使わないので、索引で速くしている前方一致には使わない。 */
export function startsWithText(expr: string): string {
  return `instr(lower(${expr}), lower(?)) = 1`;
}

/** 言葉と同じ。 */
export function equalsText(expr: string): string {
  return `lower(${expr}) = lower(?)`;
}
