import type { ScenarioAction, ScenarioDraftActionV6 } from '@/lib/api'

/** 既存の操作は設定を保ち、送信・予約は共通の動作名へ写す。 */
export function toDraftActions(actions: ScenarioAction[]): ScenarioDraftActionV6[] {
  return actions.flatMap<ScenarioDraftActionV6>((action, actionIndex) => {
    const config = (action.config ?? {}) as Record<string, unknown>
    const common = {
      hook: action.hook,
      stepId: action.stepId,
      choiceKey: action.choiceIndex === null ? null : String(action.choiceIndex),
      condition: action.condition,
      onFailure: 'stop' as const,
    }
    if (['tag', 'friend_field', 'support_mark', 'scenario', 'common_var'].includes(action.actionType)) {
      return [{ ...common, id: action.id, type: action.actionType, params: config, sortOrder: actionIndex * 10 }]
    }
    if (action.actionType === 'send_message' && typeof config.content === 'string' && config.content.trim()) {
      return [{ ...common, id: action.id, type: 'send_message', params: { content: config.content }, sortOrder: actionIndex * 10 }]
    }
    if (action.actionType === 'send_template' && typeof config.templateId === 'string' && config.templateId) {
      return [{ ...common, id: action.id, type: 'send_message', params: { templateId: config.templateId }, sortOrder: actionIndex * 10 }]
    }
    if (action.actionType === 'reminder' && typeof config.reminderId === 'string' && config.reminderId) {
      return [{ ...common, id: action.id, type: config.op === 'stop' || config.op === 'cancel' ? 'stop_reminder' : 'start_reminder', params: { ...config, reminderId: config.reminderId }, sortOrder: actionIndex * 10 }]
    }
    if (action.actionType === 'event_booking' && typeof config.eventId === 'string' && config.eventId) {
      return [{ ...common, id: action.id, type: 'event_booking', params: config, sortOrder: actionIndex * 10 }]
    }
    return []
  })
}

