import type { HqBroadcastInput } from '@line-crm/shared'

/** 保存済みの本文と入力だけを比較する。送信や離脱の条件には使わない。 */
export function hasUnsavedHqBroadcastInput(input: Omit<HqBroadcastInput, 'requestId'>, saved: HqBroadcastInput | null | undefined): boolean {
  // 古い応答に保存内容が無いときも、保存場所の案内で編集画面を壊さない。
  if (!saved) return false
  const fields = ['title', 'messageType', 'messageContent', 'messageBubblesJson', 'accountIds', 'accountTagIds', 'excludedAccountIds', 'audience', 'targetType', 'segmentConditions', 'savedSearchId', 'excludedTagIds', 'folderId', 'internalMemo', 'scheduledAt']
  const pick = (value: Omit<HqBroadcastInput, 'requestId'>) => Object.fromEntries(fields.map(key => [key, value[key as keyof typeof value]]))
  const normalize = (value: unknown): unknown => {
    if (value === null || value === '' || value === undefined) return undefined
    if (Array.isArray(value)) return value.length ? value.map(normalize) : undefined
    if (typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'requestId').sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key,
      ['accountIds', 'accountTagIds', 'excludedAccountIds', 'excludedTagIds'].includes(key) && Array.isArray(item) ? normalize([...item].sort()) : normalize(item),
    ]))
  }
  return JSON.stringify(normalize(pick(input))) !== JSON.stringify(normalize(pick(saved)))
}
