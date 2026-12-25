import type { Option } from './action-option-types'
'use client'
import type { ActionLookupStatuses, ActionTargetOption } from '../scenarios/action-editor'
import type { CandidateStatus } from '../shared/action-target-heading'

export type ActionOptionStatuses = ActionLookupStatuses & { notificationRules?: CandidateStatus }

export interface ActionOptions {
  templates?: ActionTargetOption[]
  reminders?: ActionTargetOption[]
  events?: ActionTargetOption[]
  targetsLoading?: boolean
  /** 種類ごとの候補を読む状態（選んだ対象の言い方に使う）。 */
  statuses?: ActionOptionStatuses
  targetsError?: string
  retryTargets?: () => void
  notificationRules?: Array<Option & {version:number}>
  tags: Option[]
  fields: Option[]
  marks: Option[]
  scenarios: Option[]
  vars: { varKey: string; name: string; status?: 'active' | 'archived' }[]
}
