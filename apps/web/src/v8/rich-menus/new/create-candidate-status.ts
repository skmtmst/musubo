import { pruneStaleAreaTags, pruneStaleAreaTemplates } from '@/components/rich-menus/action-drafts'
import { isForbidden } from '@/components/shared/api-error-message'
import type { Area } from '@/components/rich-menus/area-types'

export type CandidateKind = 'tags' | 'templates' | 'forms' | 'trackedLinks'
export type CandidateKindStatus = 'loading' | 'ready' | 'error' | 'forbidden'

export const LOADING_KIND_STATUS: Record<CandidateKind, CandidateKindStatus> = { tags: 'loading', templates: 'loading', forms: 'loading', trackedLinks: 'loading' }

/** 1つの読み込みが終わった時に、ほかの読み込みを待たずに結果を渡す。元の約束はそのまま返す。 */
export function onSettled<T>(request: Promise<T>, apply: (res: PromiseSettledResult<T>) => void): Promise<T> {
  void Promise.allSettled([request]).then(([res]) => apply(res))
  return request
}

/** 候補の読み込み結果を、選ぶ欄へ渡す状態に変える。 */
export function candidateStatusOf(res: PromiseSettledResult<{ success: boolean }>): CandidateKindStatus {
  return res.status === 'fulfilled' && res.value.success ? 'ready' : res.status === 'rejected' && isForbidden(res.reason) ? 'forbidden' : 'error'
}

/** 候補を最後まで読めて、今のアカウントに無いと分かった選択だけを数える。値は外さない。 */
export function staleCandidateReasonOf(
  pages: { id: string; areas: Area[] }[],
  scope: { tags: Set<string> | null; templates: Set<string> | null },
): string {
  const drafts = Object.fromEntries(pages.map((page) => [page.id, page.areas]))
  let count = 0
  if (scope.tags) count += pruneStaleAreaTags(drafts, scope.tags).removed
  if (scope.templates) count += pruneStaleAreaTemplates(drafts, scope.templates).removed
  return count ? `選んでいた候補のうち${count}件は、今のアカウントにありません。選び直してください。` : ''
}
