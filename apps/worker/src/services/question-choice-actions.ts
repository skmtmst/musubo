import { validateTemplateMessage } from './template-message-validation.js'
import { checkAutomatedEventBookingConfig } from './event-questions.js'
import { collectQuestionResources, findOtherTenantResource, getTemplateById, scenarioResourceMissingMessage, validateScenarioActionReferences, type InheritedAction } from '@line-crm/db'
import { questionActionsError, type QuestionChoiceAction } from '@line-crm/shared'
import { isScenarioActionComplete } from '../features/scenarios/scenario-actions/index.js'
import { validateAutoReplyOperatorAction, type AutoReplyExecutionAction } from '../features/auto-replies/auto-reply-operator-action/index.js'
import { validateActionConfig } from '../routes/scenarios-definition.js'
import { parseQuestion, type ScenarioQuestion } from '../features/scenarios/scenario-question/index.js'

export interface QuestionActionsIssue {
  message: string
  status: 400 | 422
  code?: string
  fields?: Record<string, string>
}

export function questionActionRow(action: QuestionChoiceAction, id: string, scenarioId: string): AutoReplyExecutionAction {
  return { id, scenario_id: scenarioId, hook: 'choice_selected', step_id: null, choice_index: null,
    sort_order: 0, action_type: action.actionType, config_json: JSON.stringify(action.config), condition_json: null, repeat_on_refire: 1 }
}

/** 保存済みの質問の選択肢に入っているアクション。保管済みの項目を保ってよいかの根拠に使う。 */
export function questionInheritedActions(raw: string | null | undefined): InheritedAction[] {
  return (parseQuestion(raw)?.choices ?? []).flatMap((choice) => choice.actions ?? [])
}

/** 質問JSONに含む処理の検査と版ごとの固定を行い、HTTP応答用の詳細（400欄別理由または422）を返す。 */
export async function prepareQuestionActionsDetail(
  db: D1Database,
  question: ScenarioQuestion | null,
  accountId: string | null,
  pin = true,
  fieldPrefix = 'question',
  inheritedActions?: () => Promise<InheritedAction[]>,
): Promise<QuestionActionsIssue | null> {
  const fail422 = (message: string): QuestionActionsIssue => ({ message, status: 422 })
  if (!question) return null
  // 保存の時は、無い物も別の統括の物と同じ結果にする。保存した後で消えた物は、押された時にその処理だけを飛ばす。
  const unusable = await findOtherTenantResource(db, accountId, collectQuestionResources(question), { includeMissing: pin })
  if (unusable) return fail422(scenarioResourceMissingMessage(unusable))
  for (const [choiceIndex, choice] of (question?.choices ?? []).entries()) {
    const bad = questionActionsError(choice.actions)
    if (bad) return fail422(bad)
    if (choice.behavior !== 'action') continue
    if (!choice.actions?.length) return fail422(`選択肢${choiceIndex + 1}の押したあとに行うことを追加してください`)
    if (!accountId) return fail422('押したあとに行うことの対象アカウントを選んでください')
    for (const [actionIndex, action] of choice.actions.entries()) {
      const config = action.config
      if (action.actionType === 'tag' && config.tagIds !== undefined
        && (!Array.isArray(config.tagIds) || config.tagIds.some(id => typeof id !== 'string' || !id.trim()))) return fail422('操作するタグを選び直してください')
      if (action.actionType === 'common_var' && (config.value === undefined || String(config.value).trim() === '' || !Number.isFinite(Number(config.value)))) return fail422('共通情報に加減算する数値を入力してください')
      if (action.actionType === 'reminder' && config.op !== undefined && !['start', 'stop', 'cancel'].includes(String(config.op))) return fail422('リマインダの操作を選び直してください')
      if (action.actionType === 'send_message') {
        if (typeof config.content !== 'string' || !config.content.trim()) return fail422('送信する本文を入力してください')
        const message = validateTemplateMessage('text', config.content)
        if (!message.ok) return fail422(message.error)
        // この口はテキスト送信。別の参照や画像の送信へ読み替えない。
        action.config = { content: config.content }
      }
      const row = questionActionRow(action, 'validation', '')
      if (action.actionType === 'notify_staff') {
        const error = await validateAutoReplyOperatorAction(db, row, accountId, true)
        if (error) return fail422(error)
      } else {
        const shape = validateActionConfig(action.actionType, action.config)
        if (!shape.ok) return fail422(shape.error)
        if (!isScenarioActionComplete(action.actionType, action.config)) return fail422('押したあとに行うことの設定を最後まで入力してください')
        const ref = await validateScenarioActionReferences(db, accountId, action.actionType, action.config, inheritedActions)
        if (!ref.ok) return fail422(ref.issue.message)
        if (action.actionType === 'event_booking') {
          const eventAnswers = await checkAutomatedEventBookingConfig(
            db,
            action.config,
            `${fieldPrefix}.choices.${choiceIndex}.actions.${actionIndex}.config`,
          )
          if (!eventAnswers.ok) {
            return {
              message: eventAnswers.message,
              status: 400,
              code: eventAnswers.code,
              fields: { [fieldPrefix]: eventAnswers.message, ...eventAnswers.fields },
            }
          }
        }
        if (action.actionType === 'send_template') {
          if (pin) {
            const template = await getTemplateById(db, String(action.config.templateId))
            if (!template || !template.published_at || Number(template.published_version) < 1 || template.message_bubbles_json || template.question_json) return fail422('公開済みの1通のメッセージテンプレートを選んでください')
            action.config = { ...action.config, _templateSnapshot: { messageType: template.message_type, content: template.message_content } }
          } else if (!validTemplateSnapshot(action.config._templateSnapshot)) return fail422('送るテンプレートを選び直して保存してください')
        }
      }
    }
  }
  return null
}

/** 保存先を増やさず、質問JSONに含む処理と送信する本文を版ごとに固定する。 */
export async function prepareQuestionActions(db: D1Database, question: ScenarioQuestion | null, accountId: string | null, pin = true): Promise<string | null> {
  return (await prepareQuestionActionsDetail(db, question, accountId, pin))?.message ?? null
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
