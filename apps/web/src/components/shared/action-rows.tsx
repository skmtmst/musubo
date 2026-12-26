'use client'

import { Bell } from 'lucide-react'
import { ActionConfigEditor, ACTION_KINDS } from '@/components/scenarios/action-editor'
import ActionList, { type ActionChoice } from '@/components/shared/action-list'
import { EntityPickerField } from '@/components/shared/entity-picker'
import type { EntityKind } from '@/components/shared/entity-picker-sources'
import Notice from '@/components/shared/notice'
import Select from '@/components/shared/select'
import { supportMarkPill } from '@/components/shared/status-pill'
import Button from '@/components/shared/button'
import { useAccount } from '@/contexts/account-context'
import { useFeatureVisibility } from '@/lib/use-feature-visibility'
import { actionIncompleteReason } from '@/components/auto-replies/action-completeness'
import { newActionKey, type InlineAction } from '@/components/auto-replies/draft-fields'
import type { ActionOptions, ActionOptionStatuses } from '../auto-replies/action-options'
import { actionChoiceAvailability, actionTargetHeading, actionTargetState } from './action-target-heading'
import styles from './action-rows.module.css'

/*
 * ★V8 自動応答の作る③「返したあとに行うこと」（絵 「処理」の行）。
 * 1つの処理を1行で見せる：並べ替えの印・番号・何をするか「だれに・どれを」・失敗したら・…。
 * 中身の編集は「…」→「設定を変える」で行の下に開く（いつも開いておかない）。
 * 動き（足す・消す・並べ替え・失敗したときの動き・中身の編集）は InlineActionList と同じ。
 */

type Props = { actions: InlineAction[]; onChange: (next: InlineAction[]) => void; disabled?: boolean; lockedReason?: string } & ActionOptions

const cfg = (a: InlineAction) => (a.config ?? {}) as Record<string, unknown>

export function actionRowTitle(a: InlineAction, o: ActionOptions): string {
  const c = cfg(a)
  const one = (kind: keyof ActionOptionStatuses, id: unknown, list: readonly { id: string; name: string; status?: string }[] | undefined) =>
    [actionTargetState(id, typeof id === 'string' ? list?.find((x) => x.id === id) : undefined, o.statuses?.[kind])]
  const heading = (verb: string, noun: string, kind: keyof ActionOptionStatuses, id: unknown, list: readonly { id: string; name: string; status?: string }[] | undefined) =>
    actionTargetHeading({ verb, noun, entries: one(kind, id, list) })
  switch (a.actionType) {
    case 'notify_staff':
      return heading('担当者へ知らせる', '担当者通知', 'notificationRules', c.notificationRuleId, o.notificationRules)
    case 'support_mark':
      /* 外すのは markId が null の時だけ。空文字・未設定は選ばれていない。 */
      return c.markId === null ? '対応マークを外す' : heading('対応マークを付ける', '対応マーク', 'marks', c.markId, o.marks)
    case 'tag': {
      const ids = Array.isArray(c.tagIds) ? c.tagIds : []
      return actionTargetHeading({ verb: c.op === 'remove' ? 'タグを外す' : 'タグを付ける', noun: 'タグ', entries: ids.map((id) => one('tags', id, o.tags)[0]) })
    }
    case 'scenario':
      return heading(c.op === 'stop' ? 'シナリオを止める' : 'シナリオを始める', 'シナリオ', 'scenarios', c.scenarioId, o.scenarios)
    case 'friend_field':
      return heading('友だち情報を変える', '友だち情報欄', 'fields', c.fieldId, o.fields)
    case 'common_var':
      return heading('共通情報を変える', '共通情報', 'vars', c.varKey, o.vars.map((v) => ({ id: v.varKey, name: v.name, status: v.status })))
    case 'send_template': return heading('テンプレートを送る', 'テンプレート', 'templates', c.templateId, o.templates)
    case 'reminder': return heading('リマインダを始める', 'リマインダ', 'reminders', c.reminderId, o.reminders)
    case 'event_booking': return heading('イベントに予約する', 'イベント', 'events', c.eventId, o.events)
    case 'send_message': return String(c.content || 'テキストを送る')
    default:
      return ACTION_KINDS.find((k) => k.type === a.actionType)?.label ?? a.actionType
  }
}

export default function InlineActionRowsV8({ actions, onChange, disabled, lockedReason, ...options }: Props) {
  const { selectedAccountId } = useAccount()
  const visibility = useFeatureVisibility(selectedAccountId)
  const choices: ActionChoice<InlineAction>[] = [
    { id: 'notify_staff', label: '担当者へ知らせる', ...actionChoiceAvailability('担当者通知', options.statuses?.notificationRules), make: () => ({ key: newActionKey(), actionType: 'notify_staff', config: {}, onFailure: 'continue' }),
      picker: { title: '担当者通知を選ぶ', items: options.notificationRules ?? [], apply: (action, ids) => ({ ...action, config: { notificationRuleId: ids[0], notificationRuleVersion: options.notificationRules?.find(r => r.id === ids[0])?.version ?? 0 } }) } },
    ...ACTION_KINDS.filter(kind => !kind.feature || visibility.enabled(kind.feature)).map(kind => {
      const target = kind.type === 'tag' ? { items: options.tags.filter(row => row.status !== 'archived'), key: 'tagIds', label: 'タグ', kind: 'tag' as EntityKind, multiple: true, lookup: 'tags' as const }
        : kind.type === 'support_mark' ? { items: options.marks.filter(row => row.status !== 'archived').map((m) => ({ ...m, pill: supportMarkPill(m) })), key: 'markId', label: '対応マーク', kind: undefined, lookup: 'marks' as const }
        : kind.type === 'common_var' ? { items: options.vars.map(row => ({ ...row, id: row.varKey })), key: 'varKey', label: '共通情報', kind: 'common_var' as EntityKind, lookup: 'vars' as const }
        : kind.type === 'friend_field' ? { items: options.fields, key: 'fieldId', label: '友だち情報欄', kind: 'friend_field' as EntityKind, lookup: 'fields' as const }
        : kind.type === 'scenario' ? { items: options.scenarios, key: 'scenarioId', label: 'シナリオ', kind: 'scenario' as EntityKind, lookup: 'scenarios' as const }
        : kind.type === 'send_template' ? { items: options.templates ?? [], key: 'templateId', label: 'テンプレート', kind: 'template' as EntityKind, lookup: 'templates' as const }
        : kind.type === 'reminder' ? { items: options.reminders ?? [], key: 'reminderId', label: 'リマインダ', kind: 'reminder' as EntityKind, lookup: 'reminders' as const }
        : kind.type === 'event_booking' ? { items: options.events ?? [], key: 'eventId', label: 'イベント', kind: 'event' as EntityKind, lookup: 'events' as const } : null
      return { id: kind.type, label: kind.label, icon: kind.icon, ...(target ? actionChoiceAvailability(target.label, options.statuses?.[target.lookup]) : {}),
        make: (): InlineAction => ({ key: newActionKey(), actionType: kind.type, config: kind.make(), onFailure: 'continue' }),
        picker: target ? { title: `${target.label}を選ぶ`, kind: target.kind, accountId: selectedAccountId, items: target.items, multiple: target.multiple,
          apply: (action: InlineAction, ids: string[]) => ({ ...action, config: { ...cfg(action), [target.key]: target.multiple ? ids : ids[0] } }) } : undefined,
      }
    }),
  ]
  return <>
    {options.targetsError ? <Notice tone="danger" message={options.targetsError} action={options.retryTargets ? <Button onClick={options.retryTargets}>もう一度読み込む</Button> : undefined} /> : null}
    <ActionList value={actions} onChange={onChange} disabled={disabled} lockedReason={lockedReason} choices={choices} idOf={action => action.key}
      titleOf={action => actionRowTitle(action, options)} kindOf={action => action.actionType === 'notify_staff' ? '担当者へ知らせる' : ACTION_KINDS.find(kind => kind.type === action.actionType)?.label ?? '行うこと'} iconOf={action => action.actionType === 'notify_staff' ? Bell : ACTION_KINDS.find(kind => kind.type === action.actionType)?.icon}
      renderHint={action => { const reason = actionIncompleteReason(action.actionType, action.config); return reason ? <p className={styles.reason}>未完成 — {reason}</p> : null }}
      renderExtra={action => actionIncompleteReason(action.actionType, action.config) ? <span className={styles.incomplete}>未完成</span> : null}
      renderEditor={(action, update, index) => <>
        <div className={styles.notify}>
          <span className={styles.failLabel}>失敗したら</span>
          <Select className={styles.failSelect} value={action.onFailure} aria-label={`${index + 1}つ目の失敗したときの動き`}
            onChange={value => update({ ...action, onFailure: value === 'stop' ? 'stop' : 'continue' })}
            options={[{ value: 'continue', label: '次へ進む' }, { value: 'stop', label: 'ここで止める' }]} />
        </div>
        {action.actionType === 'notify_staff' ? <div className={styles.notify}>
        <EntityPickerField label="通知先" noun="担当者通知" value={String(cfg(action).notificationRuleId ?? '')} items={options.notificationRules ?? []} candidatesStatus={options.statuses?.notificationRules === 'off' ? undefined : options.statuses?.notificationRules}
          onChange={id => update({ ...action, config: { ...cfg(action), notificationRuleId: id, notificationRuleVersion: options.notificationRules?.find(r => r.id === id)?.version ?? 0 } })} />
        <textarea aria-label="通知の本文" maxLength={2000} className={styles.notifyText} value={String(cfg(action).message ?? '')}
          onChange={event => update({ ...action, config: { ...cfg(action), message: event.target.value } })} />
      </div> : <ActionConfigEditor
        action={{ id: action.key, scenarioId: '', hook: 'step_sent', stepId: null, choiceIndex: null, sortOrder: index, actionType: action.actionType, config: action.config, condition: null, repeatOnRefire: true }}
        tags={options.tags} fields={options.fields} marks={options.marks} scenarios={options.scenarios} vars={options.vars}
        templates={options.templates} reminders={options.reminders} events={options.events} targetsLoading={options.targetsLoading} statuses={options.statuses}
        onChange={config => update({ ...action, config })} />}</>} />
  </>
}
