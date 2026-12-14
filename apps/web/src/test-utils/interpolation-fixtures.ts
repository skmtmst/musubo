import type { InterpolationCandidate, InterpolationCandidatesRequest, InterpolationCandidatesResponse } from '@line-crm/shared'

type Entry = Pick<InterpolationCandidate, 'token' | 'label' | 'category'>

/** 実際の候補APIと同じ所属・利用先を返し、画面の選択と保存を試す。 */
export function interpolationFixture(request: InterpolationCandidatesRequest, entries: readonly Entry[] = [{ token: '{{name}}', label: '名前', category: 'name' }]) {
  const data: InterpolationCandidatesResponse = {
    ...request, targetAccountIds: request.targetAccountIds ?? [request.accountId],
    capabilities: { dateOffset: true, daysUntil: true },
    candidates: entries.map(entry => ({ ...entry, id: `${request.accountId}:${entry.token}`, type: 'text',
      source: { kind: entry.category === 'friend_field' ? 'friend_field' : entry.category === 'reservation' ? 'reservation' : 'builtin', accountId: request.accountId },
      disabledReason: null, example: '見本の値', perRecipient: true })),
  }
  return { success: true as const, data }
}
