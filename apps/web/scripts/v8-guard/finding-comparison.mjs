/** 同条件の本線と比較する。識別不能・悪化・未知の測定変更は通さない。 */
export const assess = findings => ({ failures: [...findings], allowed: [], existing: [], fixed: [], needsReview: [] })
const HASH_PATTERN = /__[0-9A-Za-z]{4,8}/g
const fingerprint = ({ comparisonKey, comparisonAmbiguous, targetIdentity, target, ...detail }) =>
  JSON.stringify([targetIdentity || target, detail]).replace(HASH_PATTERN, '__HASH')

// 測っている量そのものの向きを定義する。未知の項目を黙って捨てない。
const NO_WORSE = {
  'shadow-clip': ['left', 'right', 'top', 'bottom'],
  'scroll-window-clip': ['left', 'right', 'top', 'bottom'],
  boxclip: ['excess'],
  'card-control-overflow': ['left', 'right'],
  'heading-primary-count': ['count'],
  'heading-secondary-count': ['count'],
  // 文字が切れているのに、ほかの列へ配れる未使用幅が残っている量。
  'table-unused-space': ['spare'],
}
const noWorse = (head, base) => {
  const fields = Object.hasOwn(NO_WORSE, head.kind) ? NO_WORSE[head.kind] : null
  return fields && [head.measure, base.measure].every(m => m && Object.keys(m).length === fields.length
    && fields.every(k => Number.isFinite(m[k]) && m[k] >= 0))
    && fields.every(k => head.measure[k] <= base.measure[k])
}
const stableKey = (finding, scope) => {
  if (!scope?.route || !Number.isFinite(scope.width) || typeof finding.comparisonKey !== 'string' || !finding.comparisonKey) return null
  return JSON.stringify([scope.route, scope.width, finding.kind, finding.comparisonKey])
}
const groupByKey = (findings, scope) => {
  const groups = new Map()
  for (const finding of findings) {
    const key = stableKey(finding, scope)
    if (key) groups.set(key, [...(groups.get(key) ?? []), finding])
  }
  return groups
}
export function assessAgainstBase(findings, baseFindings, scope) {
  if (process.env.V8_GUARD_NEW_ONLY === '0') return { ...assess(findings), baseFindings }
  // 完全一致を取り除く前に数える。曖昧な鍵が後から一意になってはいけない。
  const headKeys = groupByKey(findings, scope), baseKeys = groupByKey(baseFindings, scope)
  const remaining = new Set(baseFindings.map((_, i) => i))
  const existing = [], failures = []
  const ambiguous = finding => {
    if (finding.comparisonAmbiguous) return true
    if (!Object.hasOwn(finding, 'comparisonKey')) return false // 古いJSONは完全一致のみ。
    const key = stableKey(finding, scope)
    return key && ((headKeys.get(key)?.length ?? 0) > 1 || (baseKeys.get(key)?.length ?? 0) > 1)
  }
  for (const finding of findings) {
    // 従来の完全一致は鍵の曖昧さと無関係に保つ。移動・改善の推測だけを止める。
    let at = [...remaining].find(i => (!finding.comparisonKey || !baseFindings[i].comparisonKey || finding.comparisonKey === baseFindings[i].comparisonKey) && fingerprint(finding) === fingerprint(baseFindings[i])) ?? -1
    if (at < 0 && !ambiguous(finding)) {
      if (Object.hasOwn(NO_WORSE, finding.kind)) {
        const key = stableKey(finding, scope)
        const base = key && baseKeys.get(key)?.length === 1 ? baseKeys.get(key)[0] : null
        // DOMで確かめた同じ対象だけを比較。別の説明や補足値の変化も通さない。
        if (base && !ambiguous(base) && headKeys.get(key)?.length === 1 && noWorse(finding, base)) {
          const detail = ({ target, targetIdentity, comparisonKey, comparisonAmbiguous, measure, other, ...rest }) =>
            ['shadow-clip', 'scroll-window-clip', 'boxclip', 'card-control-overflow'].includes(finding.kind) ? rest : { ...rest, other }
          if (JSON.stringify(detail(finding)) === JSON.stringify(detail(base))) {
            at = [...remaining].find(i => baseFindings[i] === base) ?? -1
          }
        }
      }
    }
    if (at >= 0) { existing.push(finding); remaining.delete(at) }
    else failures.push(finding)
  }
  const leftover = [...remaining].map(i => baseFindings[i])
  const needsReview = [], kept = []
  for (const finding of failures) {
    const at = leftover.findIndex(base => base.kind === finding.kind)
    if (at < 0) kept.push(finding)
    else needsReview.push({ ...finding, base: leftover.splice(at, 1)[0] })
  }
  return { failures: kept, allowed: [], existing, fixed: leftover, needsReview, baseFindings }
}
