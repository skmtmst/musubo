export interface Box {
  left: number
  top: number
  right: number
  bottom: number
}

export function boxesTouch(a: Box, b: Box): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
}

/**
 * 押す物に重ならない高さを、下から順に探す。どこにも無ければ null（はしへ引っこむ）。
 * 画面の一番下の「保存する」や、行の右の「…」を隠さないため。
 */
export function findFreeLift(home: Box, obstacles: readonly Box[], { highest, step }: { highest: number; step: number }): number | null {
  for (let lift = 0; lift <= highest; lift += step) {
    const raised = { ...home, top: home.top - lift, bottom: home.bottom - lift }
    if (!obstacles.some((obstacle) => boxesTouch(raised, obstacle))) return lift
  }
  return null
}
