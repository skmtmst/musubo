// @vitest-environment happy-dom
import React, { useRef, useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyMessageKindState } from '@/components/scenarios/message-kind-fields'
import type { InsertTextFieldHandle } from '@/components/shared/insert-text-field'
import { useFormErrors } from '@/lib/use-form-errors'
import { emptyStepForm, type StepFormState } from './detail-model'
import { ScenarioStepForm } from './scenario-step-form'

vi.mock('@/lib/use-insert-token-names', () => ({
  useInsertTokenNames: () => [],
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: 'account-a',
    selectedAccount: { id: 'account-a', name: '本店' },
    accounts: [{ id: 'account-a', name: '本店' }],
    loading: false,
  }),
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function Harness({
  initialOrder = 2,
  initialMessageType = 'text',
  initialMessageContent = 'こんにちは',
  stepSaving = false,
  onSave = vi.fn(async () => {}),
  onClearDraft = vi.fn(),
  onClose = vi.fn(),
  onStepFormChange,
}: {
  initialMessageType?: StepFormState['messageType']
  initialMessageContent?: string
  initialOrder?: number
  stepSaving?: boolean
  onSave?: () => Promise<void>
  onClearDraft?: () => void
  onClose?: () => void
  onStepFormChange?: (next: StepFormState) => void
}) {
  const [stepForm, setStepFormState] = useState<StepFormState>(() => ({
    ...emptyStepForm(initialOrder),
    messageType: initialMessageType,
    messageContent: initialMessageContent,
  }))
  const [kindState, setKindState] = useState(emptyMessageKindState)
  const stepFields = useFormErrors()
  const stepBodyRef = useRef<HTMLTextAreaElement | InsertTextFieldHandle | null>(null)

  const setStepForm: React.Dispatch<React.SetStateAction<StepFormState>> = (updater) => {
    setStepFormState((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater
      onStepFormChange?.(next)
      return next
    })
  }

  return (
    <ScenarioStepForm
      editingStepId={null}
      stepDraft={{
        pendingAgo: null,
        conflictAgo: null,
        label: null,
        clear: onClearDraft,
        overwrite: vi.fn(),
        restore: vi.fn(),
        loadLatest: vi.fn(),
      } as unknown as Parameters<typeof ScenarioStepForm>[0]['stepDraft']}
      restoreStepDraft={vi.fn()}
      loadLatestStepDraft={vi.fn()}
      stepForm={stepForm}
      setStepForm={setStepForm}
      stepFields={stepFields}
      deliveryMode="absolute_time"
      scenario={null}
      setActionTarget={vi.fn()}
      templates={[]}
      folderAccountId="account-a"
      kindState={kindState}
      setKindState={setKindState}
      stepBodyRef={stepBodyRef}
      setStepTargetOpen={vi.fn()}
      tags={[]}
      stepError=""
      handleSaveStep={onSave}
      stepSaving={stepSaving}
      closeStepForm={onClose}
      accountName="本店"
      stepFormPreview={{ offsetDays: 0, offsetHours: 0, offsetMinutes: 0 }}
    />
  )
}

describe('ScenarioStepForm のステップ順序入力と保存中キャンセル制御', () => {
  it('ステップ順序を空にしても 0 に跳ねず、押せる保存で知らせて送らない。形が違う時は押せず、1以上の整数を入れ直すと保存できる', async () => {
    const onSave = vi.fn(async () => {})
    const onStepFormChange = vi.fn()
    render(<Harness initialOrder={2} onSave={onSave} onStepFormChange={onStepFormChange} />)

    const orderInput = screen.getByLabelText('ステップ順序') as HTMLInputElement
    const saveButton = screen.getByRole('button', { name: '追加する' }) as HTMLButtonElement
    const missingLine = () => document.querySelector('[role="alert"][data-missing-input]')

    fireEvent.change(orderInput, { target: { value: '' } })

    expect(orderInput.value).toBe('')
    expect(onStepFormChange).not.toHaveBeenCalled()
    expect(screen.getByText('ステップ順序は1以上の整数で入力してください。')).not.toBeNull()
    // 空は押せる（案 A）。押すと送らずに「保存できません。」を出し、赤い順序の欄へ移る。
    expect(saveButton.disabled).toBe(false)
    expect(missingLine()).toBeNull()
    act(() => { saveButton.focus() })
    await act(async () => { fireEvent.click(saveButton) })
    expect(onSave).not.toHaveBeenCalled()
    expect(missingLine()?.textContent).toBe('保存できません。ステップ順序を入れてください。')
    expect(saveButton.closest('[data-button-row]')).not.toBeNull()
    expect(missingLine()?.parentElement).toBe(saveButton.closest('[data-button-row]'))
    expect(orderInput.getAttribute('aria-invalid')).toBe('true')
    await waitFor(() => expect(document.activeElement).toBe(orderInput))

    // 入れてあって形だけ違う（0）は、今までどおり押せない形と理由のまま。
    fireEvent.change(orderInput, { target: { value: '0' } })
    expect(onStepFormChange).not.toHaveBeenCalled()
    expect(saveButton.disabled).toBe(true)
    expect(missingLine()).toBeNull()
    fireEvent.click(saveButton)
    expect(onSave).not.toHaveBeenCalled()

    fireEvent.change(orderInput, { target: { value: '3' } })
    expect(orderInput.value).toBe('3')
    expect(onStepFormChange).toHaveBeenLastCalledWith(expect.objectContaining({ stepOrder: 3 }))
    expect(saveButton.disabled).toBe(false)

    fireEvent.click(saveButton)
    expect(onSave).toHaveBeenCalledTimes(1)
  })

  it('保存中はキャンセルを押せず、下書き削除もフォーム終了も起きない', () => {
    const onClearDraft = vi.fn()
    const onClose = vi.fn()
    render(<Harness stepSaving onClearDraft={onClearDraft} onClose={onClose} />)

    const cancelButton = screen.getByRole('button', { name: 'キャンセル' }) as HTMLButtonElement
    expect(cancelButton.disabled).toBe(true)

    fireEvent.click(cancelButton)

    expect(onClearDraft).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })
})

 it('Flexの右の見本にはJSONではなく要約を出す', () => {
  const content = JSON.stringify({ type: 'bubble', body: { type: 'text', text: '冬のおすすめ' }, footer: { type: 'button', action: { type: 'message', label: '見る', text: '詳細' } } })
  render(<Harness initialMessageType="flex" initialMessageContent={content} />)
  expect(screen.getAllByText('カード：冬のおすすめ・ボタン1つ').length).toBeGreaterThan(0)
})
