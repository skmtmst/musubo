/** 表の最大に対する濃さの段。0は地の色、4だけ白い字。 */
export function heatmapLevel(count: number | null, max: number) {
  if (!count || !max) return 0
  const strength = count / max
  return strength > .75 ? 4 : strength > .5 ? 3 : strength > .25 ? 2 : 1
}
