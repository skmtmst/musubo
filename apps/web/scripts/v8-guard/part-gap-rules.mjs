/**
 * 縦に続く部品の間の決まり（scanPartGaps の結果に当てる）。
 * 狭すぎ：お知らせ・数の帯が関わる組は 12px 未満で失敗（影が隣に食い込む）。
 * 空きすぎ：お知らせが関わる組は 12px を超えたら失敗（続くお知らせ同士・お知らせと次の部品は 12）。
 * 題のすぐ下のお知らせは、TITLE_TO_NOTICE_MIN〜TITLE_TO_NOTICE（12〜24）の外なら失敗（狭すぎも空きすぎも）。
 */
export const PART_GAP = 12
/** 題（h1）の下端から、すぐ下のお知らせまでの上限。全画面でそろえた値（見出しの下の余白 24）。 */
export const TITLE_TO_NOTICE = 24
/** 同じく下限。お知らせ同士・部品の間と同じ 12 より詰めない。 */
export const TITLE_TO_NOTICE_MIN = PART_GAP

export function partGapProblems(pairs, tolerance = 1) {
  const out = []
  for (const p of pairs) {
    const label = `${p.gap}px（${p.upperWhat} → ${p.lowerWhat}）`
    if (p.upper === 'title') {
      if (p.lower === 'notice' && p.gap > TITLE_TO_NOTICE + tolerance) out.push(`空きすぎ ${label}`)
      else if (p.lower === 'notice' && p.gap < TITLE_TO_NOTICE_MIN - tolerance) out.push(`狭すぎ ${label}`)
      continue
    }
    const notice = p.upper === 'notice' || p.lower === 'notice'
    const band = p.upper === 'band' || p.lower === 'band'
    if ((notice || band) && p.gap < PART_GAP - tolerance) out.push(`狭すぎ ${label}`)
    else if (notice && p.gap > PART_GAP + tolerance) out.push(`空きすぎ ${label}`)
  }
  return out
}
