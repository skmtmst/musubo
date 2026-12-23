/** 質問の選択肢に保存する、共通の「押したあとに行うこと」。 */
export type QuestionChoiceAction = {
  actionType: 'tag' | 'friend_field' | 'support_mark' | 'scenario' | 'common_var' | 'send_message' | 'send_template' | 'reminder' | 'event_booking' | 'notify_staff'
  config: Record<string, unknown>
  onFailure: 'stop' | 'continue'
}
export const QUESTION_ACTION_TYPES = ['tag', 'friend_field', 'support_mark', 'scenario', 'common_var', 'send_message', 'send_template', 'reminder', 'event_booking', 'notify_staff'] as const
export function questionActionsError(value: unknown): string | null {
  if (value === undefined) return null
  if (!Array.isArray(value) || value.length > 100) return '押したあとに行うことは100件以内で設定してください'
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)
      || !QUESTION_ACTION_TYPES.includes(item.actionType)
      || !item.config || typeof item.config !== 'object' || Array.isArray(item.config)
      || !['stop', 'continue'].includes(item.onFailure)) return '押したあとに行うことの設定を確認してください'
  }
  return null
}
