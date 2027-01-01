/** 共通の濃淡表と同じ4段階で、数字と面の読みやすさを保つ。 */
export function crossCellColors(value: number, maximum: number) {
  const strength = maximum > 0 ? value / maximum : 0
  const level = strength > 0.75 ? 100 : strength > 0.5 ? 55 : strength > 0.25 ? 28 : 12
  return {
    strong: level === 100,
    backgroundColor: value > 0 ? `color-mix(in srgb, var(--color-accent) ${level}%, var(--color-canvas))` : undefined,
  }
}
