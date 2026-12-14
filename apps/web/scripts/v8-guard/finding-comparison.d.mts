/** 計測結果の比較口。規則ごとの測定項目は実行時に閉じて検証する。 */
export interface Finding {
  kind: string
  target: string
  text: string
  measure: Record<string, unknown>
  comparisonKey?: string | null
  comparisonAmbiguous?: boolean
  targetIdentity?: string
  other?: string
}
export interface ComparisonResult {
  failures: Finding[]
  allowed: Finding[]
  existing: Finding[]
  fixed: Finding[]
  needsReview: (Finding & { base: Finding })[]
  baseFindings?: Finding[]
}
export function assess(findings: Finding[]): ComparisonResult
export function assessAgainstBase(findings: Finding[], baseFindings: Finding[], scope?: { route: string; width: number }): ComparisonResult
