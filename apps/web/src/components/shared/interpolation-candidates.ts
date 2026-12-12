import type { InterpolationCandidate, InterpolationCategory, InterpolationCandidatesRequest, InterpolationCandidatesResponse } from '@line-crm/shared'
import type { InsertTokenSpec } from './insert-tokens'

export const INTERPOLATION_CATEGORY_LABELS: Record<InterpolationCategory, string> = {
  name: '名前', friend_field: '友だち情報', common_var: '共通情報', form_answer: '回答フォームの答え',
  reservation: '予約の情報', date: '配信日・日数', store: 'お店の情報', special: 'その他',
}

/** 順番だけ違う配布先は同じ範囲。店・媒体・利用先が違う候補は共有しない。 */
export function interpolationScopeKey(request: InterpolationCandidatesRequest): string {
  return JSON.stringify([request.accountId, request.surface, request.media, [...new Set(request.targetAccountIds ?? [request.accountId])].sort()])
}
export function interpolationResponseMatches(request: InterpolationCandidatesRequest, response: InterpolationCandidatesResponse): boolean {
  return interpolationScopeKey(request) === interpolationScopeKey(response)
}
export function interpolationBlockedReason(candidate: InterpolationCandidate): string | null {
  if (candidate.disabledReason) return candidate.disabledReason.message.trim() || 'この項目は、この利用先では差し込めません。'
  if (candidate.type === 'attachment') return '画像・PDF・本人確認書類は文字として差し込めません。添付する欄から選んでください。'
  if (!candidate.token.trim()) return '差し込みの定義が正しくありません。読み直してください。'
  return null
}

/** 保存文字は変更せず、既存の本文欄へ名前付きの札として渡す。 */
export function interpolationTokenSpecs(candidates: readonly InterpolationCandidate[]): InsertTokenSpec[] {
  const icons = { name: 'user', friend_field: 'idcard', common_var: 'braces', form_answer: 'idcard', reservation: 'calendar', date: 'calendar', store: 'store', special: 'braces' } as const
  return candidates.filter(candidate => candidate.token.trim()).map(candidate => ({ token: candidate.token, label: candidate.label,
    hint: interpolationBlockedReason(candidate) ?? `${candidate.label}に置き換わります${candidate.example ? `（見本：${candidate.example}）` : ''}`,
    icon: icons[candidate.category], unknown: Boolean(interpolationBlockedReason(candidate)),
  }))
}

export function validInterpolationOffset(value: string): boolean { return /^\d{1,3}$/.test(value) }
export function validInterpolationDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
}
