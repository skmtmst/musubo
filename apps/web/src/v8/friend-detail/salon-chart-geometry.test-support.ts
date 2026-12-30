export interface SiblingBoxSample {
  label: string
  left: number
  top: number
  right: number
  bottom: number
}

export interface ZeroGapFinding {
  direction: 'horizontal' | 'vertical'
  gap: number
  first: string
  second: string
}

/**
 * 同じ親コンテナ内の兄弟要素（block / flex / grid を問わず、文字の行と箱・箱と箱・ボタン同士を含む）の
 * 縦方向・横方向のすき間0（くっつき）を検出する。
 */
export function findSiblingZeroGaps(
  siblings: readonly SiblingBoxSample[],
  minGapPx: number = 4,
): ZeroGapFinding[] {
  const findings: ZeroGapFinding[] = []
  for (let i = 0; i < siblings.length; i += 1) {
    const a = siblings[i]!
    const widthA = a.right - a.left
    const heightA = a.bottom - a.top
    if (widthA <= 1 || heightA <= 1) continue

    for (let j = i + 1; j < siblings.length; j += 1) {
      const b = siblings[j]!
      const widthB = b.right - b.left
      const heightB = b.bottom - b.top
      if (widthB <= 1 || heightB <= 1) continue

      const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
      const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left)

      if (overlapY > 6) {
        const hDist = Math.max(a.left - b.right, b.left - a.right)
        if (hDist >= -0.5 && hDist < minGapPx) {
          findings.push({
            direction: 'horizontal',
            gap: Number(hDist.toFixed(2)),
            first: a.label,
            second: b.label,
          })
        }
      }

      if (overlapX > 6) {
        const vDist = Math.max(a.top - b.bottom, b.top - a.bottom)
        if (vDist >= -0.5 && vDist < minGapPx) {
          findings.push({
            direction: 'vertical',
            gap: Number(vDist.toFixed(2)),
            first: a.label,
            second: b.label,
          })
        }
      }
    }
  }
  return findings
}
