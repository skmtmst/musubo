import type { ActionDraft } from './action-draft'
import type { SegmentCondition } from '@/lib/segment-condition'
import { missingInputsReason } from '@/lib/required-input-reason'
import { hasUnknownCondition, UNKNOWN_CONDITION_REASON } from './draft-conditions'
import { b244Requirements, isEditableTextSendMessage } from './draft-model'
import { normalizeFriendIds, normalizeWeekdays } from './trigger-helpers'
import { parseAutomationWait } from '@line-crm/shared'

export interface AutomationInputProblem {
  target: string
  message: string
  actionKey?: number
}

export function missingAutomationInputsReason({
  name,
  isDraft,
  eventType,
  triggerConfig,
  conditionUnreadable = false,
  actions,
  forPublish = true,
}: {
  name: string
  isDraft: boolean
  eventType: string
  triggerConfig: Record<string, unknown>
  conditionUnreadable?: boolean
  actions: ActionDraft[]
  forPublish?: boolean
}): string | null {
  const inputs: Array<{ label: string; value: string | boolean }> = [
    { label: isDraft ? 'ルール名' : '名前', value: name },
  ]
  if (forPublish && eventType === 'tag_change') {
    inputs.push({ label: 'きっかけのタグ', value: String(triggerConfig.tagId ?? '') })
  }
  if (conditionUnreadable) {
    inputs.push({ label: 'だれに動かすかの条件', value: false })
  }
  if (eventType === 'datetime') {
    inputs.push({ label: '実行日時', value: String(triggerConfig.at ?? '') })
  }
  if (eventType === 'daily' || eventType === 'weekly') {
    inputs.push({ label: '実行時刻', value: String(triggerConfig.time ?? '') })
  }
  if (eventType === 'weekly') {
    inputs.push({ label: '曜日', value: normalizeWeekdays(triggerConfig.weekdays).length > 0 })
  }
  if (eventType === 'datetime' || eventType === 'daily' || eventType === 'weekly') {
    inputs.push({ label: '対象の友だち', value: normalizeFriendIds(triggerConfig.friendIds).length > 0 })
  }
  inputs.push({ label: 'すること', value: actions.length > 0 })
  const seenMissingActions = new Set<string>()
  const pushMissingAction = (label: string, present: string | boolean) => {
    const missing = typeof present === 'string' ? !present.trim() : !present
    if (!missing || seenMissingActions.has(label)) return
    seenMissingActions.add(label)
    inputs.push({ label, value: false })
  }
  for (const row of actions) {
    if (row.type === 'wait') {
      if (row.kept?.mode === 'next_day') {
        pushMissingAction('翌日の時刻', String(row.kept.sendAtTime ?? ''))
      } else if (row.kept !== undefined) {
        const rawWait = row.kept.durationMinutes ?? row.kept.minutes
        if (rawWait === '' || rawWait === 0 || rawWait == null) {
          pushMissingAction('待つ時間', false)
        }
      }
    }
    if (forPublish && row.type === 'add_tag') pushMissingAction('付けるタグ', Boolean(row.tagId))
    if (row.type === 'start_scenario') pushMissingAction('始めるシナリオ', Boolean(row.scenarioId))
    if (row.type === 'common_action') pushMissingAction('使う共通アクション', Boolean(row.commonActionId))
    if (row.type === 'send_message') {
      if (isEditableTextSendMessage(row)) {
        pushMissingAction('送る文面', row.message)
      } else {
        pushMissingAction(
          'メッセージ設定',
          Boolean(String(row.kept?.content ?? row.kept?.templateId ?? row.kept?.template_id ?? '').trim()),
        )
      }
    }
    if (row.type === 'notify_staff') {
      pushMissingAction(
        '担当へ知らせる設定',
        Boolean(String(row.kept?.notificationRuleId ?? '').trim() && String(row.kept?.message ?? '').trim()),
      )
    }
  }
  return missingInputsReason(inputs)
}

/** 下書きでは未選択のタグを残せるが、公開前には必ず選ぶ。 */
export function validateAutomationInput({ name, eventType, triggerConfig, conditionUnreadable, condition, actions, forPublish = true }: {
  name: string
  eventType: string
  triggerConfig: Record<string, unknown>
  conditionUnreadable: boolean
  condition?: SegmentCondition | null
  actions: ActionDraft[]
  forPublish?: boolean
}): AutomationInputProblem | null {
    const invalid = (target: string, message: string, actionKey?: number) => {
      return { target, message, actionKey }
    }
    if ((b244Requirements.name.check(name) !== null)) return invalid('v8-rule-name', 'ルール名を入力してください')
    if (forPublish && eventType === 'tag_change' && !String(triggerConfig.tagId ?? '').trim()) return invalid('v8-trigger-tag', 'きっかけのタグを選んでください')
    /*
     * 古い形で保存された条件を読めなかった下書きは、付け直すまで保存させない。
     * そのまま保存すると、読めなかった条件が黙って消えて全員へ届くルールに
     * 変わってしまう（AUTOMATION-04）。
     */
    if (conditionUnreadable) {
      return invalid('v8-repair-condition', '保存されていた「だれに」の条件を付け直してください（読めない古い形のままでは保存できません）')
    }
    if (forPublish && hasUnknownCondition(condition)) return invalid('v8-target-label', UNKNOWN_CONDITION_REASON)
    // 時刻・日時のきっかけは対象の友だちが必須（サーバの検証と同じ条件）。
    if (eventType === 'datetime' && !String(triggerConfig.at ?? '').trim()) return invalid('v8-trigger-at', '実行日時を入力してください')
    if ((eventType === 'daily' || eventType === 'weekly') && !String(triggerConfig.time ?? '').trim()) return invalid('v8-trigger-time', '実行時刻を入力してください')
    if (eventType === 'weekly' && normalizeWeekdays(triggerConfig.weekdays).length === 0) return invalid('au-weekday-first', '曜日を1つ以上選んでください')
    if ((eventType === 'datetime' || eventType === 'daily' || eventType === 'weekly')
      && normalizeFriendIds(triggerConfig.friendIds).length === 0) return invalid('au-friend-search', '対象の友だちを選んでください')
    if (actions.length === 0) return invalid('v8-add-action', 'することを1つ以上決めてください')
    for (const row of actions) {
      if (row.type === 'wait' && !parseAutomationWait(row.kept ?? { durationMinutes: 5 })) return invalid(`v8-wait-${row.key}`, '待つ時間は5分単位、翌日の時刻は時と分で指定してください', row.key)
      if (forPublish && row.type === 'add_tag' && !row.tagId) return invalid(`v8-tag-${row.key}`, '付けるタグを選んでください', row.key)
      if (row.type === 'start_scenario' && !row.scenarioId) return invalid(`v8-scenario-${row.key}`, '始めるシナリオを選んでください', row.key)
      if (row.type === 'common_action' && !row.commonActionId) return invalid(`v8-common-action-${row.key}`, '使う共通アクションを選んでください', row.key)
      if (row.type === 'send_message') {
        if (isEditableTextSendMessage(row)) {
          if (b244Requirements.row_message.check(row.message) !== null) {
            return invalid(`v8-message-${row.key}`, '送る文面を入力してください', row.key)
          }
        } else if (!String(row.kept?.content ?? row.kept?.templateId ?? row.kept?.template_id ?? '').trim()) {
          return invalid(`v8-action-${row.key}`, 'メッセージの中身が読めません。することを選び直してください', row.key)
        }
      }
      if (row.type === 'notify_staff'
        && (!String(row.kept?.notificationRuleId ?? '').trim() || !String(row.kept?.message ?? '').trim())) {
        return invalid(`v8-action-${row.key}`, '担当へ知らせる中身が読めません。することを選び直してください', row.key)
      }
    }
    return null
}
