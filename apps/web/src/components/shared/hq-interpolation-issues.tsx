'use client'
import Notice from './notice'
import Button from './button'
import { useHqInterpolation } from './hq-interpolation-context'
import { interpolationBlockedReason, validInterpolationDate, validInterpolationOffset } from './interpolation-candidates'
import { canonicalHqInsertText } from './hq-insert-syntax'

export function HqInterpolationIssues({ value }: { value: string }) {
  const scope = useHqInterpolation()
  if (!scope) return null
  const text = canonicalHqInsertText(value)
  const tokens = [...text.matchAll(/\{\{[^{}\n]+\}\}/g)].map(([token]) => token)
  const { state, candidates, capabilities, reload } = scope.interpolation.catalog
  if (!tokens.length || state === 'idle') return null
  if (state === 'failed') return <Notice tone="warn" action={<Button variant="text" size="inline" onClick={reload}>読み直す</Button>}>差し込みの対応を確認できませんでした。</Notice>
  if (state === 'loading') return <p className="text-body" role="status">差し込みの対応を確認しています…</p>
  const reasons = new Set<string>()
  for (const token of tokens) {
    const candidate = candidates.find(item => canonicalHqInsertText(item.token) === token)
    if (candidate) { const reason = interpolationBlockedReason(candidate); if (reason) reasons.add(`${candidate.label}：${reason}`); continue }
    if (capabilities.dateOffset && token === '{{date}}') continue
    const offset = /^\{\{date\+(\d+)\}\}$/.exec(token)?.[1]
    if (capabilities.dateOffset && offset !== undefined && validInterpolationOffset(offset)) continue
    const date = /^\{\{days_until:([^{}]+)\}\}$/.exec(token)?.[1]
    if (capabilities.daysUntil && date !== undefined && validInterpolationDate(date)) continue
    reasons.add('この配布先には登録されていない差し込みがあります。項目を選び直してください。')
  }
  return reasons.size ? <Notice tone="warn"><ul>{[...reasons].map(reason => <li key={reason}>{reason}</li>)}</ul></Notice> : null
}
