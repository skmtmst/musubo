// @vitest-environment happy-dom
/* 通の保存をサーバーが本文の理由で断った時、どの形の通でも、開いている欄の下に理由の全文を出す。 */
import React, { useRef, useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { StaffMember } from '@line-crm/shared'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { emptyMessageKindState } from '@/components/scenarios/message-kind-fields'
import { SaveErrorScope } from '@/components/shared/save-form-errors'
import { ApiError } from '@/lib/api'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import { useFormErrors } from '@/lib/use-form-errors'

const updateStep = vi.hoisted(() => vi.fn())
vi.mock('@/lib/use-insert-token-names', () => ({ useInsertTokenNames: () => [] }))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: { id: 'account-a', name: '本店' }, accounts: [{ id: 'account-a', name: '本店' }], loading: false }),
}))
vi.mock('@/v8/scenarios', async () => await import('@/v8/scenarios/write-access'))
vi.mock('./step-validation', () => ({ validateScenarioStep: () => null }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, scenarios: { ...actual.api.scenarios, updateStep } } }
})

import { useSaveFormErrors } from '@/components/shared/save-form-errors'
import { emptyStepForm, type StepFormState } from './detail-model'
import { ScenarioStepForm } from './scenario-step-form'
import { useScenarioStepActions } from './use-scenario-step-actions'

const reason = '「予約する」のリンク（名前）は、人によって変わる値が入ったまま押されたときの追加処理が付いているため、送れません。かっこの中の値か、追加処理のどちらかを外してください。'
const generic = /入力内容に不備があります/
type FormProps = Parameters<typeof ScenarioStepForm>[0]
type ActionProps = Parameters<typeof useScenarioStepActions>[0]

function Harness({ initial }: { initial: Partial<StepFormState> }) {
  const [stepForm, setStepForm] = useState<StepFormState>(() => ({ ...emptyStepForm(1), ...initial }))
  const [kindState, setKindState] = useState(emptyMessageKindState)
  const [stepError, setStepError] = useState('')
  const stepFields = useFormErrors()
  for (const key of ['question', 'content', 'template', 'time'] as const) stepFields.define(key, key, () => null)
  const saveErrors = useSaveFormErrors()
  const noop = () => {}
  const actions = useScenarioStepActions({
    scenario: { id: 'sc-1', lineAccountId: 'account-a', steps: [] }, id: 'sc-1', stepForm, setStepForm, kindState, setKindState,
    editingStepId: 'step-1', deliveryMode: 'absolute_time', sortedSteps: [], insertAfter: null, templates: [],
    saveErrors, stepFields, stepDraft: { clear: noop }, setStepError,
    failStep: (key: 'question' | 'content' | 'template' | 'time', message: string) => { setStepError(''); stepFields.fail(key, message) },
    setStepSaving: noop, setShowStepForm: noop, setEditingStepId: noop, setInsertAfter: noop, setStepFormNonce: noop,
    setDuplicatingStepId: noop, setDeletingStepId: noop, setDeleteStepError: noop, setDeleteStepTarget: noop, setError: noop,
    loadScenario: async () => {}, reloadStats: noop,
  } as unknown as ActionProps)
  return (
    <SaveErrorScope errors={actions.saveErrors}>
      <ScenarioStepForm {...{
        editingStepId: 'step-1', stepDraft: { pendingAgo: null, conflictAgo: null, label: null }, restoreStepDraft: noop, loadLatestStepDraft: noop,
        stepForm, setStepForm, stepFields, deliveryMode: 'absolute_time', scenario: null, setActionTarget: noop, templates: [], folderAccountId: 'account-a',
        kindState, setKindState, stepBodyRef: useRef(null), setStepTargetOpen: noop, tags: [], stepError, handleSaveStep: actions.handleSaveStep,
        stepSaving: false, closeStepForm: noop, accountName: '本店', stepFormPreview: { offsetDays: 0, offsetHours: 0, offsetMinutes: 0 },
      } as unknown as FormProps} />
    </SaveErrorScope>
  )
}

const refuse = (fields: Record<string, string>) => updateStep.mockRejectedValue(new ApiError(422, '保存できません', undefined, undefined, undefined, undefined, fields))
const save = () => fireEvent.click(screen.getByRole('button', { name: '更新' }))

beforeEach(() => {
  updateStep.mockReset()
  rememberStaffIdentity({ id: 'person', role: 'owner', permissionKeys: [] } as unknown as StaffMember)
})
afterEach(() => { cleanup(); forgetStaffIdentity() })

it.each([
  ['文字', { messageType: 'text', messageContent: '本文' }],
  ['カルーセル', { messageType: 'carousel', templateId: 'tpl-1', messageContent: '[]' }],
  ['カード', { messageType: 'flex', messageContent: '{}' }],
  ['位置情報', { messageType: 'location', messageContent: '{}' }],
  ['テンプレート', { inputMode: 'template', templateId: 'tpl-1', messageContent: '本文' }],
] as Array<[string, Partial<StepFormState>]>)('%sの通：断られた理由の全文を1回だけ出し、別の原因の文を出さない', async (_name, initial) => {
  refuse({ messageContent: reason })
  render(<Harness initial={initial} />)
  save()
  await waitFor(() => expect(screen.getAllByText(reason)).toHaveLength(1))
  expect(screen.queryByText(generic)).toBeNull()
})

it('知らない欄の理由も一緒に返った時は、全体の知らせを残す', async () => {
  refuse({ messageContent: reason, unknownField: '別の理由' })
  render(<Harness initial={{ messageType: 'carousel', templateId: 'tpl-1', messageContent: '[]' }} />)
  save()
  expect(await screen.findByText(generic)).toBeTruthy()
})
