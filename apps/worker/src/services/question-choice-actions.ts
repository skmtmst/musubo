import { validateTemplateMessage } from './template-message-validation.js'
import { checkAutomatedEventBookingConfig } from './event-questions.js'
import { getTemplateById, validateScenarioActionReferences } from '@line-crm/db'
import { questionActionsError, type QuestionChoiceAction } from '@line-crm/shared'
import { isScenarioActionComplete } from '../features/scenarios/scenario-actions/index.js'
import { validateAutoReplyOperatorAction, type AutoReplyExecutionAction } from '../features/auto-replies/auto-reply-operator-action/index.js'
import { validateActionConfig } from '../routes/scenarios-definition.js'
import type { ScenarioQuestion } from '../features/scenarios/scenario-question/index.js'

export function questionActionRow(action: QuestionChoiceAction, id: string, scenarioId: string): AutoReplyExecutionAction {
  return { id, scenario_id: scenarioId, hook: 'choice_selected', step_id: null, choice_index: null,
    sort_order: 0, action_type: action.actionType, config_json: JSON.stringify(action.config), condition_json: null, repeat_on_refire: 1 }
}
/** 保存先を増やさず、質問JSONに含む処理と送信する本文を版ごとに固定する。 */
export async function prepareQuestionActions(db: D1Database, question: ScenarioQuestion | null, accountId: string | null, pin = true): Promise<string | null> {
  for (const [choiceIndex, choice] of (question?.choices ?? []).entries()) {
    const bad = questionActionsError(choice.actions)
    if (bad) return bad
    if (choice.behavior !== 'action') continue
    if (!choice.actions?.length) return `選択肢${choiceIndex + 1}の押したあとに行うことを追加してください`
    if (!accountId) return '押したあとに行うことの対象アカウントを選んでください'
    for (const action of choice.actions) {
      const config = action.config
      if (action.actionType === 'tag' && config.tagIds !== undefined
        && (!Array.isArray(config.tagIds) || config.tagIds.some(id => typeof id !== 'string' || !id.trim()))) return '操作するタグを選び直してください'
      if (action.actionType === 'common_var' && (config.value === undefined || String(config.value).trim() === '' || !Number.isFinite(Number(config.value)))) return '共通情報に加減算する数値を入力してください'
      if (action.actionType === 'reminder' && config.op !== undefined && !['start', 'stop', 'cancel'].includes(String(config.op))) return 'リマインダの操作を選び直してください'
      if (action.actionType === 'send_message') {
        if (typeof config.content !== 'string' || !config.content.trim()) return '送信する本文を入力してください'
        const message = validateTemplateMessage('text', config.content)
        if (!message.ok) return message.error
        // この口はテキスト送信。別の参照や画像の送信へ読み替えない。
        action.config = { content: config.content }
      }
      const row = questionActionRow(action, 'validation', '')
      if (action.actionType === 'notify_staff') {
        const error = await validateAutoReplyOperatorAction(db, row, accountId, true)
        if (error) return error
      } else {
        const shape = validateActionConfig(action.actionType, action.config)
        if (!shape.ok) return shape.error
        if (!isScenarioActionComplete(action.actionType, action.config)) return '押したあとに行うことの設定を最後まで入力してください'
        const ref = await validateScenarioActionReferences(db, accountId, action.actionType, action.config)
        if (!ref.ok) return ref.issue.message
        if (action.actionType === 'event_booking') {
          const eventAnswers = await checkAutomatedEventBookingConfig(db, action.config, 'config')
          if (!eventAnswers.ok) return eventAnswers.message
        }
        if (action.actionType === 'send_template') {
          if (pin) {
            const template = await getTemplateById(db, String(action.config.templateId))
            if (!template || !template.published_at || Number(template.published_version) < 1 || template.message_bubbles_json || template.question_json) return '公開済みの1通のメッセージテンプレートを選んでください'
            action.config = { ...action.config, _templateSnapshot: { messageType: template.message_type, content: template.message_content } }
          } else if (!validTemplateSnapshot(action.config._templateSnapshot)) return '送るテンプレートを選び直して保存してください'
        }
      }
    }
  }
  return null
}
function validTemplateSnapshot(value: unknown): value is { messageType: string; content: string } {
  return Boolean(value && typeof value === 'object' && 'messageType' in value && typeof value.messageType === 'string' && 'content' in value && typeof value.content === 'string')
}
export function questionRuntimeRow(action: QuestionChoiceAction, id: string, scenarioId: string): AutoReplyExecutionAction {
  const row = questionActionRow(action, id, scenarioId)
  if (action.actionType === 'send_template') {
    const snapshot = action.config._templateSnapshot
    if (!validTemplateSnapshot(snapshot)) throw new Error('question_template_snapshot_missing')
    row.action_type = 'send_message'
    row.config_json = JSON.stringify(snapshot)
  }
  return row
}
