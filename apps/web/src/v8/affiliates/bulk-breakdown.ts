import { formatNumber } from '@/lib/format'

/** まとめて操作の内訳。0 の項目は出さず、残っている物をすぐ読めるようにする。 */
export function bulkBreakdown(entries: ReadonlyArray<readonly [label: string, count: number]>, unit: string): string {
  return entries.filter(([, count]) => count > 0).map(([label, count]) => `${label} ${formatNumber(count)} ${unit}`).join('／')
}
