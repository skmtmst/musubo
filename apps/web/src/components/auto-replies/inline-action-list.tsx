'use client'

import type { ActionOptions } from './action-options'
export type { ActionOptions } from './action-options'

import { useEffect, useState } from 'react'
import { ApiError } from '@/lib/api'
import type { CandidateStatus } from '@/components/shared/action-target-heading'
import type { ActionOptionStatuses } from './action-options'

import { type InlineAction } from './draft-fields'
import { useAccount } from '@/contexts/account-context'

import InlineActionRowsV8 from './inline-action-rows-v8'
import { scenarioReferenceData } from '@/components/scenarios/scenario-reference-data'
import { isListResult } from '@/components/shared/list-result'

/**
 * アクションで選ぶものを読む。
 *
 * 片方が落ちても残りは出す。1つ取れないせいで設定そのものができなくなるより、
 * 選べるものだけでも出すほうがよい。
 */
export function useActionOptions(): ActionOptions {
  const { selectedAccountId } = useAccount()
  const [options, setOptions] = useState<ActionOptions>({
    tags: [],
    fields: [],
    marks: [],
    scenarios: [],
    vars: [],
    targetsLoading: true,
    statuses: { tags: 'loading', fields: 'loading', marks: 'loading', scenarios: 'loading', vars: 'loading', templates: 'loading', reminders: 'loading', events: 'loading', notificationRules: 'loading' },
  })

  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    if (!selectedAccountId) {
      setOptions({ tags: [], fields: [], marks: [], scenarios: [], vars: [] })
      return () => { cancelled = true }
    }
    setOptions({ tags: [], fields: [], marks: [], scenarios: [], vars: [], templates: [], reminders: [], events: [], notificationRules: [], targetsLoading: true,
      statuses: { tags: 'loading', fields: 'loading', marks: 'loading', scenarios: 'loading', vars: 'loading', templates: 'loading', reminders: 'loading', events: 'loading', notificationRules: 'loading' } })
    const featureOff = (error: unknown) => error instanceof ApiError && error.code === 'FEATURE_DISABLED'
    /* 種類ごとに届いた順で出す。1つの失敗・機能を使っていない種類が、ほかの種類を巻き込まない。 */
    const settle = <T,>(kind: keyof ActionOptionStatuses, request: () => Promise<{ success: true; data: T } | { success: false; error: string }>, apply: (data: T) => Partial<ActionOptions>) => {
      void Promise.resolve().then(request).then((response) => {
        if (cancelled) return
        /* 成功の印があっても一覧の形でない返事は、読めなかった時と同じく失敗にする。 */
        const listed = kind === 'notificationRules' ? response.success && Array.isArray((response.data as { items?: unknown } | null)?.items) : isListResult(response)
        const status: CandidateStatus = listed ? 'ready' : !response.success && response.error === 'feature_disabled' ? 'off' : 'error'
        const loaded = listed && response.success ? apply(response.data) : {}
        setOptions((now) => finish({ ...now, ...loaded, statuses: { ...now.statuses, [kind]: status } }))
      }).catch((error: unknown) => {
        if (cancelled) return
        setOptions((now) => finish({ ...now, statuses: { ...now.statuses, [kind]: featureOff(error) ? 'off' : 'error' } }))
      })
    }
    const finish = (next: ActionOptions): ActionOptions => {
      const values = Object.values(next.statuses ?? {})
      return { ...next, targetsLoading: values.some((value) => value === 'loading'),
        targetsError: values.some((value) => value === 'error') ? '選ぶ候補の一部を読み込めませんでした。' : undefined }
    }
    // タグ・シナリオの候補は今のアカウントだけにする（別のアカウントの候補を混ぜない）。
    settle('tags', () => scenarioReferenceData.latestTags(selectedAccountId), (data) => ({ tags: data.map((t) => ({ ...t, id: t.id, name: t.name, status: t.status === 'archived' ? 'archived' as const : 'active' as const })) }))
    settle('fields', () => scenarioReferenceData.friendFields(selectedAccountId), (data) => ({ fields: data.map((f) => ({ ...f, id: f.id, name: f.name, status: f.status === 'archived' ? 'archived' as const : 'active' as const })) }))
    settle('marks', () => scenarioReferenceData.supportMarks(selectedAccountId), (data) => ({ marks: data.map((m) => ({ id: m.id, name: m.name, color: m.color, status: m.archivedAt ? 'archived' as const : 'active' as const })) }))
    settle('scenarios', () => scenarioReferenceData.latestScenarios(selectedAccountId), (data) => ({ scenarios: data.map((s) => ({ ...s, id: s.id, name: s.name })) }))
    settle('vars', () => scenarioReferenceData.commonVars(selectedAccountId), (data) => ({ vars: data.map((v) => ({ varKey: v.varKey, name: v.name })) }))
    settle('notificationRules', () => scenarioReferenceData.notificationRules(selectedAccountId), (data) => ({
      notificationRules: data.items.filter((r) => r.isActive && r.status === 'published').map((r) => ({ id: r.id, name: r.name, version: r.version ?? 1 })) }))
    settle('templates', () => scenarioReferenceData.templates(selectedAccountId), (data) => ({ templates: data.map((t) => ({ ...t, id: t.id, name: t.name })) }))
    settle('reminders', () => scenarioReferenceData.reminders(selectedAccountId), (data) => ({ reminders: data.map((t) => ({ ...t, id: t.id, name: t.name })) }))
    settle('events', () => scenarioReferenceData.events(selectedAccountId), (data) => ({ events: data.map((t) => ({ ...t, id: t.id, name: t.name })) }))
    return () => {
      cancelled = true
    }
  }, [selectedAccountId, attempt])

  return { ... options, retryTargets: () => { scenarioReferenceData.forgetLookups(selectedAccountId); setAttempt(value => value + 1) } }
}

type Props = {
  actions: InlineAction[]
  onChange: (next: InlineAction[]) => void
} & ActionOptions

/** 既存の呼び出し口も、 の共通の行で描く。 */

export default function InlineActionList(props: Props) {
  return <InlineActionRowsV8 { ...props}
            />}
