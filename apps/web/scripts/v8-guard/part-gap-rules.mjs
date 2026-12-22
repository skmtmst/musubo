/**
 * 縦に続く部品の間の決まり（scanPartGaps の結果に当てる）。
 * 狭すぎ：お知らせ・数の帯が関わる組は 12px 未満で失敗（影が隣に食い込む）。
 * 空きすぎ：お知らせが関わる組は 12px を超えたら失敗（続くお知らせ同士・お知らせと次の部品は 12）。
 * 題のすぐ下のお知らせは、題の下の余白（TITLE_TO_NOTICE）を超えたら失敗。
 */
export const PART_GAP = 12
/** 題（h1）の下端から、すぐ下のお知らせまで。全画面の実測でいちばん多い値（見出しの下の余白）。 */
export const TITLE_TO_NOTICE = 999

export function partGapProblems(pairs, tolerance = 1) {
  const out = []
  for (const p of pairs) {
    const label = `${p.gap}px（${p.upperWhat} → ${p.lowerWhat}）`
    if (p.upper === 'title') {
      if (p.lower === 'notice' && p.gap > TITLE_TO_NOTICE + tolerance) out.push(`空きすぎ ${label}`)
      continue
    }
    const notice = p.upper === 'notice' || p.lower === 'notice'
    const band = p.upper === 'band' || p.lower === 'band'
    if ((notice || band) && p.gap < PART_GAP - tolerance) out.push(`狭すぎ ${label}`)
    else if (notice && p.gap > PART_GAP + tolerance) out.push(`空きすぎ ${label}`)
  }
  return out
}
